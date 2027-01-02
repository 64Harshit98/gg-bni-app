import { db } from './Firebase';
import {
  collection,
  addDoc,
  setDoc,
  getDocs,
  doc,
  updateDoc,
  deleteDoc, // Still used for non-sync items like groups
  query,
  where,
  getDoc,
  serverTimestamp,
  writeBatch,
  getCountFromServer,
  onSnapshot,
  Timestamp,
  type DocumentData
} from 'firebase/firestore';
import { del, get, set, update } from 'idb-keyval';
import type { Item, ItemGroup } from '../constants/models';
import { Role, type User } from '../Role/permission';
import { createWriteQueue, type ItemUpdate, type WriteProgress, type WriteQueue, type WriteResult } from './itemWriteQueue';

// One write queue per company for the whole session, not per getFirestoreOperations
// call: that object is rebuilt on every auth token refresh, and a bulk write
// still running has to keep going and stay on screen across it.
const itemWriteQueues = new Map<string, WriteQueue>();

export const getItemWriteQueue = (companyId: string): WriteQueue => {
  let queue = itemWriteQueues.get(companyId);
  if (!queue) {
    const itemsRef = collection(doc(db, 'companies', companyId), 'items');
    queue = createWriteQueue({
      commit: async (updates) => {
        const batch = writeBatch(db);
        updates.forEach(({ id, patch }) =>
          batch.update(doc(itemsRef, id), { ...patch, updatedAt: serverTimestamp() }));
        await batch.commit();
      },
    });
    itemWriteQueues.set(companyId, queue);
  }
  return queue;
};

// Firestore here keeps unsent writes in memory only: closing the tab mid-way
// loses them, so the browser asks first while any are waiting.
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (event) => {
    if ([...itemWriteQueues.values()].some((q) => q.pendingCount() > 0)) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
}

// A Firestore Timestamp in memory, a plain { seconds } once it has been through IndexedDB
const toMillis = (value: any): number => value?.toMillis?.() ?? (value?.seconds ?? 0) * 1000;

// A sync time is kept as the exact server timestamp, { seconds, nanoseconds }.
// Stored in milliseconds, a `> syncTime` query would match the newest docs
// again (their sub-millisecond part is past it), re-reading them on every sync:
// every item a sale's batch updated, which all share one commit timestamp.
// Older versions stored an ISO string; that still reads.
type ExactTime = { seconds: number; nanoseconds: number };
type SyncTime = string | ExactTime;

const toExact = (time: SyncTime): ExactTime => {
  if (typeof time !== 'string') return time;
  const ms = Date.parse(time);
  const seconds = Math.floor(ms / 1000);
  return { seconds, nanoseconds: (ms - seconds * 1000) * 1e6 };
};

const isAfter = (a: ExactTime, b: ExactTime) =>
  a.seconds !== b.seconds ? a.seconds > b.seconds : a.nanoseconds > b.nanoseconds;

// The newest server timestamp among `values`; null, legacy numbers and the null
// of a write the server hasn't confirmed yet are skipped.
const newestTime = (values: unknown[]): ExactTime | null => {
  let newest: ExactTime | null = null;
  for (const v of values) {
    const t = v as Partial<ExactTime> | null;
    if (typeof t?.seconds !== 'number' || typeof t?.nanoseconds !== 'number') continue;
    const exact = { seconds: t.seconds, nanoseconds: t.nanoseconds };
    if (!newest || isAfter(exact, newest)) newest = exact;
  }
  return newest;
};

const after = (field: string, time: SyncTime) => {
  const { seconds, nanoseconds } = toExact(time);
  return where(field, '>', new Timestamp(seconds, nanoseconds));
};

// How often a device compares its cached item count with the server's, and how
// long it waits after a full re-download before it may start another one.
const COUNT_CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const RESYNC_AT_MOST_EVERY_MS = 7 * 24 * 60 * 60 * 1000;
// Items the cache may lack before it counts as broken: ones created while the check runs
const COUNT_TOLERANCE = 3;

export const getFirestoreOperations = (companyId: string) => {
  if (!companyId) {
    throw new Error("A valid companyId must be provided to initialize Firestore operations.");
  }

  const companyRef = doc(db, 'companies', companyId);
  const itemGroupRef = collection(companyRef, 'itemGroups');
  const itemRef = collection(companyRef, 'items');
  const usersRef = collection(companyRef, 'users');

  const STORE_KEY = `pos_items_${companyId}`;
  const TIME_KEY = `pos_sync_time_${companyId}`;
  const DELETED_TIME_KEY = `pos_deleted_sync_time_${companyId}`;
  const COUNT_CHECK_KEY = `pos_items_count_check_${companyId}`;

  const itemsChangedSince = (syncTime?: SyncTime) =>
    syncTime ? query(itemRef, after('updatedAt', syncTime)) : query(itemRef);

  // The sync time only moves on a result the server confirmed, and only to the
  // newest updatedAt in it. A cache-only result can be part of the collection
  // (whatever other queries happened to load), and stamping the device clock on
  // one made later syncs skip every item it lacked. Item writes all use
  // serverTimestamp(), and a confirmed snapshot holds every commit up to its read
  // time, so nothing at or before the newest updatedAt in it is still unseen.
  const advanceSyncTime = async (docs: { data: () => DocumentData; metadata: { hasPendingWrites: boolean } }[]) => {
    if (docs.length === 0) return;
    const newest = newestTime(docs.filter(d => !d.metadata.hasPendingWrites).map(d => d.data().updatedAt));
    await update<SyncTime | undefined>(TIME_KEY, (current) => {
      // Items written before updatedAt existed: fall back to the device clock, once
      if (!newest) return current ?? new Date().toISOString();
      return current && !isAfter(newest, toExact(current)) ? current : newest;
    });
  };

  // Several listeners can open at once; one count check is enough
  let countCheckRunning = false;

  // True when the cache holds clearly fewer items than the server: a device
  // whose sync time moved past items it never received only asks for changes
  // since then, so without this it would stay short for good.
  const cacheIsShort = async (): Promise<boolean> => {
    if (countCheckRunning) return false;
    countCheckRunning = true;
    const now = Date.now();
    try {
      const last = (await get<{ checkedAt?: number; resyncedAt?: number }>(COUNT_CHECK_KEY)) ?? {};
      if (now - (last.checkedAt ?? 0) < COUNT_CHECK_EVERY_MS) return false;
      // Still short soon after a full re-download: another one would not help
      if (now - (last.resyncedAt ?? 0) < RESYNC_AT_MOST_EVERY_MS) return false;
      const [all, softDeleted, cached] = await Promise.all([
        getCountFromServer(itemRef),
        getCountFromServer(query(itemRef, where('isDeleted', '==', true))),
        get<Item[]>(STORE_KEY),
      ]);
      const missing = all.data().count - softDeleted.data().count - (cached?.length ?? 0);
      const short = missing > COUNT_TOLERANCE;
      await set(COUNT_CHECK_KEY, { checkedAt: now, resyncedAt: short ? now : last.resyncedAt });
      if (short) console.warn(`Item cache is missing ${missing} items, downloading them all again`);
      return short;
    } catch (e) {
      console.error("Item count check failed", e);
      return false;
    } finally {
      countCheckRunning = false;
    }
  };

  // Tombstones newer than the last one applied. With none applied yet this reads
  // them all once, which also clears items an earlier delete left in the cache.
  const tombstonesQuery = (lastDeletedTime?: SyncTime) => {
    const deletedRef = collection(companyRef, 'deletedItems');
    return lastDeletedTime ? query(deletedRef, after('deletedAt', lastDeletedTime)) : query(deletedRef);
  };

  // Merges into the cache as one IndexedDB transaction, so the items listener,
  // the tombstone listener and syncItems can't overwrite each other's changes.
  const mergeIntoCache = async (docs: { id: string; data: () => unknown }[]): Promise<Item[]> => {
    let mergedItems: Item[] = [];
    await update<Item[]>(STORE_KEY, (cached = []) => {
      const itemMap = new Map(cached.map(i => [i.id, i]));
      docs.forEach(doc => {
        const newItem = { id: doc.id, ...(doc.data() as Item) };
        if (newItem.isDeleted) {
          itemMap.delete(newItem.id);
        } else {
          itemMap.set(newItem.id, newItem);
        }
      });
      mergedItems = Array.from(itemMap.values());
      return mergedItems;
    });
    return mergedItems;
  };

  // Removes tombstoned items from the cache. Barcodes are item ids, so an item
  // updated after its tombstone was added back under the same id and stays.
  // `fromServer`: the same rule as the items sync time, a cache-only result may
  // be missing older tombstones, so it must not move the deletes sync time.
  const withoutTombstoned = (items: Item[], tombstones: { id: string; data: () => DocumentData }[]) => {
    // deletedAt is null on this device until the server confirms the delete
    const deletedAtById = new Map(tombstones.map(t => [t.id, toMillis(t.data().deletedAt) || Infinity]));
    return items.filter(item => {
      const deletedAt = deletedAtById.get(item.id!);
      return deletedAt === undefined || toMillis(item.updatedAt) > deletedAt;
    });
  };

  const applyTombstones = async (tombstones: { id: string; data: () => DocumentData }[], fromServer: boolean) => {
    let remaining: Item[] = [];
    let removed = false;
    await update<Item[]>(STORE_KEY, (cached = []) => {
      remaining = withoutTombstoned(cached, tombstones);
      removed = remaining.length !== cached.length;
      return remaining;
    });

    const newest = newestTime(tombstones.map(t => t.data().deletedAt));
    if (fromServer && newest) await set(DELETED_TIME_KEY, newest);
    return { remaining, removed };
  };

  return {
    listenToItems: (onData: (items: Item[]) => void) => {
      let cancelled = false;
      let unsubscribeItems = () => { };
      let unsubscribeDeletes = () => { };
      // Bumped when the items listener is replaced, so a callback of the old
      // one still running can't move the sync time the new one depends on.
      let generation = 0;

      // The list on screen, kept here as well as in IndexedDB. When the browser
      // can't save the cache (storage full, list too big, broken IndexedDB),
      // items the server sent still reach the screen instead of the screen
      // staying on whatever was saved before.
      let shown = new Map<string, Item>();
      // Set once a cache write or read fails: from then on IndexedDB lacks items
      // this listener has seen, so it must not move the sync time past them.
      let cacheFailed = false;
      const show = (items: Item[]) => {
        shown = new Map(items.map(i => [i.id!, i]));
        onData(items.filter(i => !i.isDeleted));
      };
      const showWithoutCache = (docs: { id: string; data: () => unknown }[]) => {
        docs.forEach(d => {
          const item = { id: d.id, ...(d.data() as Item) };
          if (item.isDeleted) shown.delete(item.id);
          else shown.set(item.id, item);
        });
        show([...shown.values()]);
      };

      const listenForItems = (syncTime?: SyncTime) => {
        const myGeneration = ++generation;
        const isCurrent = () => !cancelled && myGeneration === generation;
        // A full download has nothing to check against yet
        let countChecked = !syncTime;

        // Snapshots can come far faster than they can be saved: a bulk write's
        // batches, a big sale. Each used to rewrite the whole cached list and
        // re-render every page, all of them at once, which froze a tab on a
        // large catalogue. Changes now pile up here (latest version of each
        // item) and one pass at a time saves everything that came in meanwhile.
        const pending = new Map<string, { id: string; data: () => DocumentData }>();
        // docs of the newest snapshot the server confirmed and the sync time hasn't used yet
        let confirmedDocs: { data: () => DocumentData; metadata: { hasPendingWrites: boolean } }[] | null = null;
        let draining = false;

        const saveChanged = async (changed: { id: string; data: () => DocumentData }[]) => {
          if (cacheFailed) return showWithoutCache(changed);
          try {
            show(await mergeIntoCache(changed));
          } catch (e) {
            cacheFailed = true;
            console.error(`Couldn't save ${changed.length} items on this device (${(e as Error)?.name}); showing them unsaved`, e);
            showWithoutCache(changed);
          }
        };

        const drain = async () => {
          if (draining) return;
          draining = true;
          try {
            while (isCurrent()) {
              if (pending.size) {
                const changed = [...pending.values()];
                pending.clear();
                await saveChanged(changed);
                // What came in meanwhile is saved before the sync time moves past it
                continue;
              }

              const confirmed = confirmedDocs;
              confirmedDocs = null;
              if (!confirmed || cacheFailed) return;
              await advanceSyncTime(confirmed);
              if (pending.size || confirmedDocs) continue;

              if (countChecked) return;
              countChecked = true;
              if (!(await cacheIsShort())) continue;
              if (!isCurrent()) return;

              // Drop the sync time first, so a download cut short starts over next
              // time. Retire this listener before that, so its snapshots still
              // being handled can't write the sync time back.
              generation++;
              unsubscribeItems();
              await del(TIME_KEY);
              if (!cancelled) listenForItems();
              return;
            }
          } finally {
            draining = false;
          }
        };

        // includeMetadataChanges: without it, a cache-only first result that the
        // server then confirms unchanged raises no second snapshot, and the
        // sync time and count check below would never get a confirmed one.
        unsubscribeItems = onSnapshot(itemsChangedSince(syncTime), { includeMetadataChanges: true }, (snapshot) => {
          // docChanges, not docs: a snapshot carries the whole result, which is
          // every item while downloading them all, on each later change too.
          snapshot.docChanges().forEach(c => { if (c.type !== 'removed') pending.set(c.doc.id, c.doc); });
          if (!snapshot.metadata.fromCache) confirmedDocs = snapshot.docs;
          void drain();
        }, (error) => {
          console.error("Live Sync Error:", error);
        });
      };

      (async () => {
        let lastSyncTime: SyncTime | undefined;
        let lastDeletedTime: SyncTime | undefined;
        try {
          show((await get<Item[]>(STORE_KEY)) || []);
          lastSyncTime = await get<SyncTime>(TIME_KEY);
          lastDeletedTime = await get<SyncTime>(DELETED_TIME_KEY);
        } catch (e) {
          // IndexedDB unreadable: download everything and keep it in memory only
          console.error("Couldn't read the item cache on this device; downloading all items", e);
          cacheFailed = true;
          lastSyncTime = undefined;
          lastDeletedTime = undefined;
        }
        if (cancelled) return;

        listenForItems(lastSyncTime);

        // A hard-deleted item never shows up in the updatedAt query above,
        // so deletes only reach the cache through their tombstones.
        unsubscribeDeletes = onSnapshot(tombstonesQuery(lastDeletedTime), async (snapshot) => {
          if (snapshot.empty) return;

          const dropFromScreen = () => {
            const remaining = withoutTombstoned([...shown.values()], snapshot.docs);
            if (remaining.length !== shown.size) show(remaining);
          };
          // The cache lacks items the screen has: filter the screen's list, not the cache
          if (cacheFailed) return dropFromScreen();
          try {
            const { remaining, removed } = await applyTombstones(snapshot.docs, !snapshot.metadata.fromCache);
            if (cacheFailed) dropFromScreen();
            else if (removed) show(remaining);
          } catch (e) {
            cacheFailed = true;
            console.error("Couldn't save deletes on this device; applying them unsaved", e);
            dropFromScreen();
          }
        }, (error) => {
          console.error("Live Delete Sync Error:", error);
        });
      })();

      return () => {
        cancelled = true;
        unsubscribeItems();
        unsubscribeDeletes();
      };
    },


    syncItems: async (): Promise<Item[]> => {
      const lastSyncTime = await get<SyncTime>(TIME_KEY);
      const lastDeletedTime = await get<SyncTime>(DELETED_TIME_KEY);

      // Fetch new/updated items
      const itemsSnapshot = await getDocs(itemsChangedSince(lastSyncTime));

      // Fetch tombstones for anything deleted since the last one applied
      const deletedSnapshot = await getDocs(tombstonesQuery(lastDeletedTime));

      await mergeIntoCache(itemsSnapshot.docs);
      const { remaining } = await applyTombstones(deletedSnapshot.docs, !deletedSnapshot.metadata.fromCache);
      // Offline, getDocs answers from the cache, which may hold only part of the collection
      if (!itemsSnapshot.metadata.fromCache) await advanceSyncTime(itemsSnapshot.docs);

      return remaining;
    },


    createItem: async (
      item: Omit<Item, 'id' | 'createdAt' | 'updatedAt' | 'companyId'>,
      customId?: string
    ): Promise<string> => {
      const payload = {
        ...item,
        companyId,
        isDeleted: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      };

      if (customId) {
        await setDoc(doc(itemRef, customId), payload);
        return customId;
      } else {
        const docRef = await addDoc(itemRef, payload);
        return docRef.id;
      }
    },

    updateItem: async (id: string, updates: Partial<Omit<Item, 'id' | 'createdAt' | 'companyId'>>): Promise<void> => {
      const docRef = doc(itemRef, id);
      await updateDoc(docRef, {
        ...updates,
        updatedAt: serverTimestamp()
      });
    },

    // For changing many items at once: batched, merged and shown at once on
    // every page (see itemWriteQueue.ts). Resolves when all are written; the
    // ones that couldn't be come back in `failed`, already put back on screen.
    bulkUpdateItems: (
      updates: { id: string; patch: Partial<Omit<Item, 'id' | 'createdAt' | 'companyId'>> }[],
      onProgress?: (progress: WriteProgress) => void
    ): Promise<WriteResult> => getItemWriteQueue(companyId).enqueue(updates as ItemUpdate[], onProgress),

    deleteItem: async (id: string): Promise<void> => {
      const docRef = doc(itemRef, id);
      const tombstoneRef = doc(collection(companyRef, 'deletedItems'), id);

      const batch = writeBatch(db);

      // 1. Hard delete the actual item
      batch.delete(docRef);

      // 2. Log the deletion time so offline devices can catch up
      batch.set(tombstoneRef, { deletedAt: serverTimestamp() });

      await batch.commit();

      // 3. Drop it from this device's cache now, without waiting on the listener
      await update<Item[]>(STORE_KEY, (cached = []) => cached.filter(item => item.id !== id));
    },


    getItemByBarcode: async (barcode: string): Promise<Item | null> => {
      const q = query(itemRef, where('barcode', '==', barcode), where('isDeleted', '==', false));
      const querySnapshot = await getDocs(q);
      if (!querySnapshot.empty) {
        const doc = querySnapshot.docs[0];
        return { id: doc.id, ...(doc.data() as Item) };
      }
      return null;
    },

    getBusinessInfo: async () => {
      const docRef = doc(db, 'companies', companyId, 'business_info', companyId);
      const docSnap = await getDoc(docRef);

      if (docSnap.exists()) {
        const data = docSnap.data();
        const addressParts = [data.streetAddress, data.city, data.state, data.postalCode].filter(Boolean).join(' ');
        const finalAddress = addressParts || data.address || "Address not available";

        return {
          name: (data.businessName as string) || "Company Name",
          address: finalAddress,
          state: (data.state as string) || "",
          phoneNumber: (data.phoneNumber as string) || "",
          accountHolderName: (data.accountHolderName as string) || "",
          accountNumber: (data.accountNumber as string) || "",
          ifscCode: (data.ifscCode as string) || "",
          bankName: (data.bankName as string) || "",
          email: (data.email as string) || "",
          gstin: (data.gstin as string) || "",
          msmeNumber: (data.msmeUdyamNumber as string) || "",
          panNumber: (data.panNumber as string) || "",
        };
      } else {
        return { name: "", address: "", phoneNumber: "", email: "", gstin: "" };
      }
    },


    getDistinctItemGroupsFromItems: async (): Promise<ItemGroup[]> => {
      const snapshot = await getDocs(itemGroupRef);
      return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as ItemGroup));
    },

    createItemGroup: async (itemGroup: Omit<ItemGroup, 'id' | 'createdAt' | 'updatedAt' | 'companyId'>): Promise<string> => {
      const docRef = await addDoc(itemGroupRef, {
        ...itemGroup,
        companyId,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
      return docRef.id;
    },

    getItemGroups: async (): Promise<ItemGroup[]> => {
      const snapshot = await getDocs(itemGroupRef);
      return snapshot.docs.map((doc) => ({ id: doc.id, ...(doc.data() as ItemGroup) }));
    },

    getItemGroupById: async (id: string): Promise<ItemGroup | null> => {
      const docRef = doc(itemGroupRef, id);
      const docSnap = await getDoc(docRef);
      return docSnap.exists() ? { id: docSnap.id, ...(docSnap.data() as ItemGroup) } : null;
    },

    updateItemGroup: async (id: string, updates: Partial<Omit<ItemGroup, 'id' | 'createdAt' | 'companyId'>>): Promise<void> => {
      const docRef = doc(itemGroupRef, id);
      await updateDoc(docRef, { ...updates, updatedAt: serverTimestamp() });
    },

    deleteItemGroup: async (id: string): Promise<void> => {
      const docRef = doc(itemGroupRef, id);
      await deleteDoc(docRef);
    },

    updateGroupAndSyncItems: async (group: ItemGroup, newName: string): Promise<void> => {
      const { id, name: oldName } = group;
      if (!id) throw new Error("Group ID is missing.");

      const groupDocRef = doc(itemGroupRef, id);
      const batch = writeBatch(db);

      batch.update(groupDocRef, { name: newName, updatedAt: serverTimestamp() });

      const itemsQuery = query(itemRef, where('itemGroupId', '==', oldName));
      const itemsSnapshot = await getDocs(itemsQuery);

      itemsSnapshot.forEach(itemDoc => {
        batch.update(itemDoc.ref, { itemGroupId: newName, updatedAt: serverTimestamp() });
      });

      await batch.commit();
    },

    deleteItemGroupIfUnused: async (group: ItemGroup): Promise<void> => {
      const { id, name } = group;
      if (!id) throw new Error("Group ID is missing.");

      const itemsQuery = query(itemRef, where('itemGroupId', '==', name), where('isDeleted', '==', false));
      const countSnapshot = await getCountFromServer(itemsQuery);

      if (countSnapshot.data().count > 0) {
        throw new Error(`Cannot delete. This group is used by ${countSnapshot.data().count} item(s).`);
      }

      const groupDocRef = doc(itemGroupRef, id);
      await deleteDoc(groupDocRef);
    },


    getSalesmen: async (): Promise<User[]> => {
      const q = query(usersRef, where("role", "==", Role.Salesman));
      const snapshot = await getDocs(q);
      return snapshot.docs.map(doc => ({ uid: doc.id, ...doc.data() })) as User[];
    },

    getWorkers: async (): Promise<User[]> => {
      const q = query(usersRef, where("role", "in", [Role.Salesman, Role.Manager]));
      const snapshot = await getDocs(q);
      return snapshot.docs.map(doc => ({ uid: doc.id, ...doc.data() })) as User[];
    },
  };
};


export const getItemsByCompany = async (companyId: string): Promise<Item[]> => {
  try {
    const itemsRef = collection(db, 'companies', companyId, 'items');
    const q = query(itemsRef, where('isListed', '==', true));
    const snapshot = await getDocs(q);

    return snapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    })) as Item[];
  } catch (error) {
    console.error("Error fetching items:", error);
    throw new Error("Failed to fetch items for this catalogue.");
  }
};

export const getItemGroupsByCompany = async (companyId: string): Promise<ItemGroup[]> => {
  try {
    const groupsRef = collection(db, 'companies', companyId, 'itemGroups');
    const q = query(groupsRef);
    const snapshot = await getDocs(q);

    return snapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    })) as ItemGroup[];
  } catch (error) {
    console.error("Error fetching groups:", error);
    throw new Error("Failed to fetch categories.");
  }
};
