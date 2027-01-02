import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getFirestoreOperations } from './ItemsFirebase';
import type { Item } from '../constants/models';

// In-memory stand-ins for Firestore and IndexedDB. Values going into the fake
// IndexedDB are cloned, so timestamps lose their methods just like the real one.
const fake = vi.hoisted(() => {
  // Nanosecond precision, like the real one: toMillis can have a fraction
  class FakeTimestamp {
    seconds: number;
    nanoseconds: number;
    constructor(seconds: number, nanoseconds = 0) { this.seconds = seconds; this.nanoseconds = nanoseconds; }
    static fromMillis(ms: number) {
      const seconds = Math.floor(ms / 1000);
      return new FakeTimestamp(seconds, (ms - seconds * 1000) * 1e6);
    }
    toMillis() { return this.seconds * 1000 + this.nanoseconds / 1e6; }
  }
  // Docs the server has sent: what Firestore bills reads for
  const served = { docs: 0 };
  const server: Record<string, Map<string, any>> = { items: new Map(), deletedItems: new Map() };
  const listeners = new Set<{ q: any; cb: (snapshot: any) => void }>();
  const idb = new Map<string, any>();
  // The SDK's own document cache: ids other queries already loaded this session.
  // A listener raises these at once, marked fromCache, before the server answers.
  const sdkCache = new Set<string>();
  const network = { online: true };
  // full: writes fail (QuotaExceededError); broken: reads fail too
  const storage = { full: false, broken: false };

  const millis = (v: any) => (v instanceof Date ? v.getTime() : v?.toMillis?.() ?? 0);
  const matches = (data: any, f: any) => (f.op === '==' ? data[f.field] === f.value : millis(data[f.field]) > millis(f.value));
  const run = (q: any, fromCache = false) => {
    const docs = Array.from(server[q.name].entries())
      .filter(([id]) => !fromCache || sdkCache.has(id))
      .filter(([, data]) => (q.filters ?? []).every((f: any) => matches(data, f)))
      .map(([id, data]) => ({ id, data: () => data, metadata: { hasPendingWrites: false } }));
    return {
      docs,
      empty: docs.length === 0,
      size: docs.length,
      metadata: { fromCache, hasPendingWrites: false },
      // Every doc reported as added: re-merging an unchanged doc is harmless
      docChanges: () => docs.map((doc) => ({ type: 'added', doc })),
    };
  };
  const fromServer = (q: any) => {
    const result = run(q);
    served.docs += result.size;
    return result;
  };
  const notify = () => listeners.forEach((l) => l.cb(fromServer(l.q)));
  return { FakeTimestamp, served, server, listeners, idb, sdkCache, network, storage, run, fromServer, notify };
});

vi.mock('./Firebase', () => ({ db: {} }));

vi.mock('idb-keyval', () => {
  const failRead = () => { if (fake.storage.broken) throw new DOMException('Internal error opening backing store', 'UnknownError'); };
  const failWrite = () => {
    failRead();
    if (fake.storage.full) throw new DOMException('Quota exceeded', 'QuotaExceededError');
  };
  return {
    get: async (key: string) => { failRead(); return structuredClone(fake.idb.get(key)); },
    set: async (key: string, value: any) => { failWrite(); fake.idb.set(key, structuredClone(value)); },
    del: async (key: string) => { failWrite(); fake.idb.delete(key); },
    update: async (key: string, updater: (old: any) => any) => {
      failWrite();
      fake.idb.set(key, structuredClone(updater(structuredClone(fake.idb.get(key)))));
    },
  };
});

vi.mock('firebase/firestore', () => ({
  collection: (_parent: any, name: string) => ({ name }),
  doc: (parent: any, ...path: string[]) => ({ name: parent?.name, id: path[path.length - 1] }),
  query: (ref: any, ...filters: any[]) => ({ name: ref.name, filters }),
  where: (field: string, op: string, value: any) => ({ field, op, value }),
  Timestamp: fake.FakeTimestamp,
  serverTimestamp: () => fake.FakeTimestamp.fromMillis(Date.now()),
  // Offline, getDocs answers from the SDK cache instead of failing
  getDocs: async (q: any) => (fake.network.online ? fake.fromServer(q) : fake.run(q, true)),
  getCountFromServer: async (q: any) => {
    if (!fake.network.online) throw new Error('offline');
    const { size } = fake.run(q);
    return { data: () => ({ count: size }) };
  },
  // onSnapshot(q, cb) or onSnapshot(q, options, cb)
  onSnapshot: (q: any, ...args: any[]) => {
    const cb = args.find((a) => typeof a === 'function');
    const cached = fake.run(q, true);
    if (!cached.empty) cb(cached);
    // Offline the server never answers; this listener only gets what's cached
    if (!fake.network.online) return () => { };
    const listener = { q, cb };
    fake.listeners.add(listener);
    cb(fake.fromServer(q));
    return () => fake.listeners.delete(listener);
  },
  writeBatch: () => {
    const writes: (() => void)[] = [];
    return {
      delete: (ref: any) => writes.push(() => fake.server[ref.name].delete(ref.id)),
      set: (ref: any, data: any) => writes.push(() => fake.server[ref.name].set(ref.id, data)),
      update: (ref: any, data: any) => writes.push(() => fake.server[ref.name].set(ref.id, { ...fake.server[ref.name].get(ref.id), ...data })),
      commit: async () => { writes.forEach((w) => w()); fake.notify(); },
    };
  },
}));

const COMPANY = 'c1';
const ITEMS_KEY = `pos_items_${COMPANY}`;
const SYNC_KEY = `pos_sync_time_${COMPANY}`;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const later = () => vi.setSystemTime(Date.now() + 60_000);
const stamp = () => fake.FakeTimestamp.fromMillis(Date.now());

const putOnServer = (id: string) => {
  fake.server.items.set(id, { name: id, isDeleted: false, updatedAt: stamp() });
  later();
};

// Opens the app on a device: subscribes, waits for the sync, returns the latest list.
const open = async () => {
  const seen: Item[][] = [];
  const close = getFirestoreOperations(COMPANY).listenToItems((items) => seen.push(items));
  await settle();
  await settle();
  const ids = () => seen[seen.length - 1].map((i) => i.id).sort();
  return { close, ids, seen };
};

// A delete made from some other device, while this one is closed
const deleteElsewhere = (id: string) => {
  fake.server.items.delete(id);
  fake.server.deletedItems.set(id, { deletedAt: stamp() });
  later();
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 3, 10, 0));
  vi.spyOn(console, 'log').mockImplementation(() => { });
  fake.server.items.clear();
  fake.server.deletedItems.clear();
  fake.listeners.clear();
  fake.idb.clear();
  fake.sdkCache.clear();
  fake.network.online = true;
  fake.served.docs = 0;
  fake.storage.full = false;
  fake.storage.broken = false;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('item cache and deletes', () => {
  it('keeps a deleted item gone after a reload', async () => {
    putOnServer('a');
    putOnServer('b');
    const first = await open();
    later();

    await getFirestoreOperations(COMPANY).deleteItem('a');
    await settle();
    expect(first.ids()).toEqual(['b']);
    first.close();
    later();

    const reloaded = await open();
    expect(reloaded.ids()).toEqual(['b']);
    expect(reloaded.seen[0].map((i) => i.id)).toEqual(['b']);
    reloaded.close();
  });

  it('picks up an item deleted on another device while this one was closed', async () => {
    putOnServer('a');
    putOnServer('b');
    const first = await open();
    first.close();
    later();

    deleteElsewhere('a');

    const reopened = await open();
    expect(reopened.ids()).toEqual(['b']);
    reopened.close();
  });

  it('clears items that an earlier delete left behind in the cache', async () => {
    putOnServer('b');
    deleteElsewhere('ghost');
    // The state a device is in today: the deleted item cached, the sync time past the delete
    const cached = { id: 'ghost', name: 'ghost', updatedAt: { seconds: 0 } };
    fake.idb.set(ITEMS_KEY, [cached, { id: 'b', name: 'b', updatedAt: { seconds: 0 } }]);
    fake.idb.set(SYNC_KEY, new Date().toISOString());
    later();

    const opened = await open();
    expect(opened.ids()).toEqual(['b']);
    opened.close();
  });

  it('keeps an item re-added under the same barcode after its delete', async () => {
    putOnServer('a');
    const first = await open();
    first.close();
    later();

    deleteElsewhere('a');
    putOnServer('a');

    const reopened = await open();
    expect(reopened.ids()).toEqual(['a']);
    reopened.close();

    const reloaded = await open();
    expect(reloaded.ids()).toEqual(['a']);
    reloaded.close();
  });

  it('does not re-send the list when a delete changes nothing', async () => {
    putOnServer('a');
    const first = await open();
    first.close();
    later();

    deleteElsewhere('never-cached');

    const reopened = await open();
    expect(reopened.seen).toHaveLength(1);
    expect(reopened.ids()).toEqual(['a']);
    reopened.close();
  });

  it('stops listening once closed, even if closed while still loading', async () => {
    putOnServer('a');
    const close = getFirestoreOperations(COMPANY).listenToItems(() => { });
    close();
    await settle();
    await settle();
    expect(fake.listeners.size).toBe(0);
  });

  it('syncItems removes deleted items and does not bring them back later', async () => {
    putOnServer('a');
    putOnServer('b');
    const ops = getFirestoreOperations(COMPANY);
    expect((await ops.syncItems()).map((i) => i.id).sort()).toEqual(['a', 'b']);
    later();

    deleteElsewhere('a');
    expect((await ops.syncItems()).map((i) => i.id)).toEqual(['b']);
    later();

    const opened = await open();
    expect(opened.ids()).toEqual(['b']);
    opened.close();
  });
});

describe('item sync time', () => {
  it('does not mark a cache-only partial result as synced', async () => {
    putOnServer('a');
    putOnServer('b');
    putOnServer('c');
    // Another query loaded 'a' earlier this session; the full download never finishes
    fake.sdkCache.add('a');
    fake.network.online = false;

    const first = await open();
    expect(first.ids()).toEqual(['a']);
    first.close();
    expect(fake.idb.get(SYNC_KEY)).toBeUndefined();
    later();

    fake.sdkCache.clear();
    fake.network.online = true;
    const reopened = await open();
    expect(reopened.ids()).toEqual(['a', 'b', 'c']);
    reopened.close();
  });

  it('syncItems offline does not move the sync time', async () => {
    putOnServer('a');
    putOnServer('b');
    fake.sdkCache.add('a');
    fake.network.online = false;

    expect((await getFirestoreOperations(COMPANY).syncItems()).map((i) => i.id)).toEqual(['a']);
    expect(fake.idb.get(SYNC_KEY)).toBeUndefined();

    fake.network.online = true;
    const opened = await open();
    expect(opened.ids()).toEqual(['a', 'b']);
    opened.close();
  });

  it('sets the sync time from the newest item, not the device clock', async () => {
    putOnServer('a');
    const newest = stamp();
    fake.server.items.set('b', { name: 'b', isDeleted: false, updatedAt: newest });
    later();
    later();

    const opened = await open();
    opened.close();
    expect(fake.idb.get(SYNC_KEY)).toEqual({ seconds: newest.seconds, nanoseconds: newest.nanoseconds });
  });

  it('does not re-read the newest items on every sync', async () => {
    // One sale's batch: every item it touched shares a commit timestamp, sub-millisecond part included
    const commit = new fake.FakeTimestamp(Math.floor(Date.now() / 1000), 123_456_789);
    ['a', 'b', 'c'].forEach((id) => fake.server.items.set(id, { name: id, isDeleted: false, updatedAt: commit }));
    fake.server.deletedItems.set('gone', { deletedAt: commit });
    later();
    (await open()).close();

    fake.served.docs = 0;
    const reopened = await open();
    expect(reopened.ids()).toEqual(['a', 'b', 'c']);
    reopened.close();
    await getFirestoreOperations(COMPANY).syncItems();
    expect(fake.served.docs).toBe(0);
  });

  it('still reads a sync time an older version stored as text', async () => {
    putOnServer('a');
    fake.idb.set(ITEMS_KEY, [{ id: 'a', name: 'a', updatedAt: { seconds: 0 } }]);
    fake.idb.set(SYNC_KEY, new Date().toISOString());
    later();
    putOnServer('b');

    const opened = await open();
    expect(opened.ids()).toEqual(['a', 'b']);
    opened.close();
    expect(typeof fake.idb.get(SYNC_KEY)).toBe('object');
  });
});

describe('when the browser cannot save items', () => {
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => { }); });

  it('still shows every item the server sent when storage is full', async () => {
    putOnServer('a');
    (await open()).close();
    const syncedTo = fake.idb.get(SYNC_KEY);
    putOnServer('b');
    putOnServer('c');
    fake.storage.full = true;

    const opened = await open();
    expect(opened.ids()).toEqual(['a', 'b', 'c']);
    opened.close();
    // The cache lacks b and c, so the next sync must still ask for them
    expect(fake.idb.get(SYNC_KEY)).toEqual(syncedTo);

    fake.storage.full = false;
    const later_ = await open();
    expect(later_.ids()).toEqual(['a', 'b', 'c']);
    later_.close();
  });

  it('applies deletes to the items on screen when storage is full', async () => {
    putOnServer('a');
    (await open()).close();
    putOnServer('b');
    fake.storage.full = true;

    const opened = await open();
    expect(opened.ids()).toEqual(['a', 'b']);
    await getFirestoreOperations(COMPANY).deleteItem('b').catch(() => { });
    deleteElsewhere('b');
    fake.notify();
    await settle();
    expect(opened.ids()).toEqual(['a']);
    opened.close();
  });

  it('downloads and shows every item when IndexedDB cannot be read', async () => {
    putOnServer('a');
    putOnServer('b');
    fake.storage.broken = true;

    const opened = await open();
    expect(opened.ids()).toEqual(['a', 'b']);
    opened.close();
  });
});

describe('item count check', () => {
  const ids = Array.from({ length: 10 }, (_, i) => `item${i}`);

  // The state of a device the old sync left short: a few items cached, the sync time past the rest
  const leaveCacheShort = () => {
    fake.idb.set(ITEMS_KEY, ids.slice(0, 2).map((id) => ({ id, name: id, updatedAt: { seconds: 0 } })));
    fake.idb.set(SYNC_KEY, new Date().toISOString());
    later();
  };

  it('downloads everything again when the cache is missing items', async () => {
    ids.forEach(putOnServer);
    leaveCacheShort();

    const opened = await open();
    expect(opened.ids()).toEqual([...ids].sort());
    opened.close();

    const reloaded = await open();
    expect(reloaded.ids()).toEqual([...ids].sort());
    reloaded.close();
  });

  it('does not count soft-deleted items as missing', async () => {
    putOnServer('a');
    ids.forEach((id) => fake.server.items.set(id, { name: id, isDeleted: true, updatedAt: stamp() }));
    later();
    const first = await open();
    first.close();
    vi.setSystemTime(Date.now() + 7 * 60 * 60 * 1000);

    const reopened = await open();
    expect(reopened.ids()).toEqual(['a']);
    const check = fake.idb.get(`pos_items_count_check_${COMPANY}`);
    expect(check.checkedAt).toBeDefined();
    expect(check.resyncedAt).toBeUndefined();
    reopened.close();
  });

  it('does not download everything again soon after it already did', async () => {
    ids.forEach(putOnServer);
    leaveCacheShort();
    (await open()).close();

    // Still short a day later, for a reason another download would not fix
    vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000);
    leaveCacheShort();
    const reopened = await open();
    expect(reopened.ids()).toEqual(ids.slice(0, 2));
    reopened.close();
  });
});

describe('many item changes at once', () => {
  it('saves a burst of snapshots in a pass or two, not one full rewrite each', async () => {
    ['a', 'b', 'c'].forEach(putOnServer);
    const opened = await open();
    const before = opened.seen.length;

    // 50 snapshots in a row, as a bulk write's batches raise them
    for (let n = 0; n < 50; n++) {
      fake.server.items.set('a', { name: `a${n}`, isDeleted: false, updatedAt: stamp() });
      later();
      fake.notify();
    }
    await settle();
    await settle();

    expect(opened.seen.length - before).toBeLessThanOrEqual(2);
    const last = opened.seen[opened.seen.length - 1];
    expect(last.find((i) => i.id === 'a')?.name).toBe('a49');
    expect(fake.idb.get(ITEMS_KEY).find((i: Item) => i.id === 'a').name).toBe('a49');
    opened.close();
  });

  it('writes a bulk update in batches and the listener brings every item back', async () => {
    const ids = Array.from({ length: 900 }, (_, k) => `i${k}`);
    ids.forEach((id) => fake.server.items.set(id, { name: id, isDeleted: false, isListed: false, updatedAt: stamp() }));
    later();
    const opened = await open();

    const result = await getFirestoreOperations(COMPANY).bulkUpdateItems(ids.map((id) => ({ id, patch: { isListed: true } })));
    await settle();
    await settle();

    expect(result.committed).toHaveLength(900);
    const last = opened.seen[opened.seen.length - 1];
    expect(last.filter((i) => i.isListed).length).toBe(900);
    opened.close();
  });
});
