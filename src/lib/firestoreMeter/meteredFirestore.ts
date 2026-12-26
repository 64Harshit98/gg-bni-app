// Drop-in replacement for 'firebase/firestore'. The Vite plugin in
// vite.config.ts resolves every app import of 'firebase/firestore' to this
// file (except imports from inside src/lib/firestoreMeter/, which get the real
// module). Everything is re-exported unchanged; only the calls Firestore bills
// for are wrapped, and they report to meter.ts. Signatures are identical.
//
// What counts, following Firestore's billing rules:
//   getDoc / getDocFromServer         1 read (a missing doc still costs 1), not when fromCache
//   getDocs / getDocsFromServer       max(1, size) reads (an empty result still costs 1), not when fromCache
//   onSnapshot                        first server snapshot: whole result (min 1); after that,
//                                     added + modified docs; cache-only and local-write snapshots skipped
//   getCountFromServer / Aggregate    1 read per 1000 index entries (min 1)
//   runTransaction                    tx.get reads per attempt; writes only for the attempt that commits
//   setDoc / updateDoc / addDoc       1 write once the server accepts it
//   deleteDoc                         1 delete
//   writeBatch                        its set/update/delete ops, once commit() succeeds
//
// Known gaps (the daily reconcile against Cloud Monitoring's project total
// will show their size): a listener that was disconnected for more than 30
// minutes is billed a full re-read but only reports the changes, and the
// first-snapshot rule overcounts when two listeners share one query.

import * as fs from 'firebase/firestore';
import { currentScreen, noteFirestore, record, type MeterKind } from './meter';

export * from 'firebase/firestore';

type AnyFn = (...args: unknown[]) => unknown;
type Snap = fs.DocumentSnapshot | fs.QuerySnapshot;

// query() results carry no public path, so remember what each was built from.
const queryPaths = new WeakMap<object, string>();

const pathOf = (target: unknown): string => {
  if (!target || typeof target !== 'object') return '?';
  const known = queryPaths.get(target);
  if (known) return known;
  const t = target as {
    path?: unknown;
    _query?: { collectionGroup?: string | null; path?: { canonicalString?: () => string } };
  };
  if (typeof t.path === 'string') return t.path; // DocumentReference / CollectionReference
  // Fallback for queries we didn't build (e.g. withConverter): SDK internals.
  const iq = t._query;
  if (iq?.collectionGroup) return `**/${iq.collectionGroup}`;
  return iq?.path?.canonicalString?.() ?? '?';
};

// `source` is the screen captured when the call STARTED — by the time a read
// resolves the user may have navigated elsewhere.
const track = (target: unknown, kind: MeterKind, n: number, source: string) => {
  try {
    noteFirestore((target as { firestore?: fs.Firestore })?.firestore);
    record(pathOf(target), kind, n, source);
  } catch {
    // Metering must never break a real Firestore call.
  }
};

// ---------------------------------------------------------------- queries

export const query = ((base: object, ...constraints: unknown[]) => {
  const q = (fs.query as unknown as AnyFn)(base, ...constraints) as object;
  queryPaths.set(q, pathOf(base));
  return q;
}) as typeof fs.query;

export const collectionGroup = ((db: fs.Firestore, collectionId: string) => {
  const q = fs.collectionGroup(db, collectionId);
  queryPaths.set(q, `**/${collectionId}`);
  return q;
}) as typeof fs.collectionGroup;

// ---------------------------------------------------------------- one-shot reads

const docRead =
  (real: AnyFn, checkCache: boolean) =>
  (ref: unknown) => {
    const source = currentScreen();
    return (real(ref) as Promise<fs.DocumentSnapshot>).then((snap) => {
      if (!checkCache || !snap.metadata.fromCache) track(ref, 'r', 1, source);
      return snap;
    });
  };

const queryRead =
  (real: AnyFn, checkCache: boolean) =>
  (q: unknown) => {
    const source = currentScreen();
    return (real(q) as Promise<fs.QuerySnapshot>).then((snap) => {
      if (!checkCache || !snap.metadata.fromCache) track(q, 'r', Math.max(1, snap.size), source);
      return snap;
    });
  };

export const getDoc = docRead(fs.getDoc as AnyFn, true) as typeof fs.getDoc;
export const getDocFromServer = docRead(fs.getDocFromServer as AnyFn, false) as typeof fs.getDocFromServer;
export const getDocs = queryRead(fs.getDocs as AnyFn, true) as typeof fs.getDocs;
export const getDocsFromServer = queryRead(fs.getDocsFromServer as AnyFn, false) as typeof fs.getDocsFromServer;

const aggregateReads = (count: unknown) =>
  typeof count === 'number' ? Math.max(1, Math.ceil(count / 1000)) : 1;

export const getCountFromServer = ((q: fs.Query) => {
  const source = currentScreen();
  return fs.getCountFromServer(q).then((res) => {
    track(q, 'r', aggregateReads(res.data().count), source);
    return res;
  });
}) as typeof fs.getCountFromServer;

export const getAggregateFromServer = ((q: fs.Query, spec: fs.AggregateSpec) => {
  const source = currentScreen();
  return fs.getAggregateFromServer(q, spec).then((res) => {
    // sum/avg are billed like count, but only a count tells us how many
    // index entries were scanned; without one, charge the minimum.
    const countKey = Object.keys(spec).find((k) => spec[k]?.aggregateType === 'count');
    const data = res.data() as Record<string, unknown>;
    track(q, 'r', aggregateReads(countKey ? data[countKey] : undefined), source);
    return res;
  });
}) as typeof fs.getAggregateFromServer;

// ---------------------------------------------------------------- listeners

const isObserver = (v: unknown): v is { next?: AnyFn; error?: AnyFn; complete?: AnyFn } =>
  !!v &&
  typeof v === 'object' &&
  ['next', 'error', 'complete'].some((k) => typeof (v as Record<string, unknown>)[k] === 'function');

const listenerMeter = (target: unknown) => {
  // Fixed at subscribe time: the listener keeps reading wherever the user goes.
  const source = `live ${currentScreen()}`;
  let synced = false;
  return (snap: Snap) => {
    try {
      if (snap.metadata.fromCache) return;
      if ('docChanges' in snap) {
        const n = synced
          ? snap.docChanges().filter((c) => c.type !== 'removed' && !c.doc.metadata.hasPendingWrites).length
          : Math.max(1, snap.size);
        synced = true;
        track(target, 'r', n, source);
      } else {
        if (snap.metadata.hasPendingWrites) return; // our own local write echo
        synced = true;
        track(snap.ref, 'r', 1, source);
      }
    } catch {
      // never break the listener
    }
  };
};

export const onSnapshot = ((target: unknown, ...rest: unknown[]) => {
  const type = (target as { type?: string } | null)?.type;
  // onSnapshot(firestore, bundleJson, ...) and anything unexpected: pass through.
  if (type !== 'document' && type !== 'query' && type !== 'collection') {
    return (fs.onSnapshot as unknown as AnyFn)(target, ...rest);
  }

  const args = [...rest];
  // Optional SnapshotListenOptions comes first; then either callbacks or an observer.
  const i = args[0] && typeof args[0] === 'object' && !isObserver(args[0]) ? 1 : 0;
  const meter = listenerMeter(target);
  const handler = args[i];

  if (typeof handler === 'function') {
    args[i] = (snap: Snap) => {
      meter(snap);
      return (handler as AnyFn)(snap);
    };
  } else if (isObserver(handler)) {
    args[i] = {
      next: handler.next
        ? (snap: Snap) => {
            meter(snap);
            return handler.next!.call(handler, snap);
          }
        : undefined,
      error: handler.error?.bind(handler),
      complete: handler.complete?.bind(handler),
    };
  }
  return (fs.onSnapshot as unknown as AnyFn)(target, ...args);
}) as typeof fs.onSnapshot;

// ---------------------------------------------------------------- writes

const docWrite =
  (real: AnyFn, kind: MeterKind) =>
  (ref: unknown, ...rest: unknown[]) => {
    const source = currentScreen();
    return (real(ref, ...rest) as Promise<unknown>).then((result) => {
      track(ref, kind, 1, source);
      return result;
    });
  };

export const setDoc = docWrite(fs.setDoc as AnyFn, 'w') as typeof fs.setDoc;
export const updateDoc = docWrite(fs.updateDoc as AnyFn, 'w') as typeof fs.updateDoc;
export const deleteDoc = docWrite(fs.deleteDoc as AnyFn, 'd') as typeof fs.deleteDoc;

export const addDoc = ((ref: fs.CollectionReference, data: fs.WithFieldValue<fs.DocumentData>) => {
  const source = currentScreen();
  return fs.addDoc(ref, data).then((newRef) => {
    track(newRef, 'w', 1, source);
    return newRef;
  });
}) as typeof fs.addDoc;

type Staged = Array<[unknown, MeterKind]>;
const WRITE_METHODS: Record<string, MeterKind> = { set: 'w', update: 'w', delete: 'd' };

// Wraps a Transaction or WriteBatch: set/update/delete are staged and only
// counted once the commit succeeds. Chained calls return the proxy.
const stageWrites = <T extends object>(target: T, staged: Staged, extra: Record<string, AnyFn> = {}): T => {
  const proxy: T = new Proxy(target, {
    get(t, prop) {
      if (typeof prop === 'string' && prop in extra) return extra[prop];
      const value = Reflect.get(t, prop, t);
      if (typeof prop === 'string' && prop in WRITE_METHODS && typeof value === 'function') {
        return (ref: unknown, ...rest: unknown[]) => {
          (value as AnyFn).call(t, ref, ...rest);
          staged.push([ref, WRITE_METHODS[prop]]);
          return proxy;
        };
      }
      return typeof value === 'function' ? (value as AnyFn).bind(t) : value;
    },
  });
  return proxy;
};

const commitStaged = (staged: Staged, source: string) => {
  for (const [ref, kind] of staged) track(ref, kind, 1, source);
};

export const writeBatch = ((db: fs.Firestore) => {
  const source = currentScreen();
  const batch = fs.writeBatch(db);
  const staged: Staged = [];
  return stageWrites(batch, staged, {
    commit: () =>
      batch.commit().then((result) => {
        commitStaged(staged, source);
        return result;
      }),
  });
}) as typeof fs.writeBatch;

export const runTransaction = (<T>(
  db: fs.Firestore,
  updateFunction: (transaction: fs.Transaction) => Promise<T>,
  options?: fs.TransactionOptions,
) => {
  const source = currentScreen();
  let staged: Staged = [];
  return fs
    .runTransaction(
      db,
      (tx) => {
        // Each retry starts over; only the attempt that commits is billed for writes.
        staged = [];
        const attempt = staged;
        return updateFunction(
          stageWrites(tx, attempt, {
            // Reads are billed on every attempt, including ones that get retried.
            get: (ref: unknown) =>
              tx.get(ref as fs.DocumentReference).then((snap) => {
                track(ref, 'r', 1, source);
                return snap;
              }),
          }),
        );
      },
      options,
    )
    .then((result) => {
      commitStaged(staged, source);
      return result;
    });
}) as typeof fs.runTransaction;
