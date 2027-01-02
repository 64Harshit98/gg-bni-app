// A write queue for item updates, so a change to thousands of items at once
// (make a whole catalogue live, move a category's items) can't lock the page.
//
// Writing each item with its own updateDoc made the SDK raise a snapshot per
// write, twice (once applied locally, once confirmed), and every snapshot
// rewrote the whole cached item list in IndexedDB and re-rendered every page:
// 8,000 items froze the tab. Here writes wait in a queue, the same item queued
// twice becomes one write, and they go out as batched writes of CHUNK_SIZE,
// one batch at a time: 8,000 items are 20 commits.
//
// The queue is also what the screen shows: overlay() lays every write not yet
// confirmed (and confirmed but not yet back from the listener) over the items,
// so a change shows at once and a write that fails drops off, which puts the
// item back the way it was.

export type ItemPatch = Record<string, unknown>;
export interface ItemUpdate { id: string; patch: ItemPatch }
export interface WriteProgress { done: number; total: number; failed: number }
export interface WriteResult { committed: string[]; failed: string[] }

export interface WriteQueueOptions {
  // Writes these updates as one atomic batch
  commit: (updates: ItemUpdate[]) => Promise<void>;
  // Firestore allows 500 writes a batch
  chunkSize?: number;
  // Tries after the first, for errors worth trying again (network, overload)
  retries?: number;
  retryDelayMs?: number;
  // How long a confirmed write stays on screen waiting for the listener to bring it back
  echoTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface WriteQueue {
  enqueue: (updates: ItemUpdate[], onProgress?: (progress: WriteProgress) => void) => Promise<WriteResult>;
  overlay: <T extends { id?: string }>(items: T[]) => T[];
  reconcile: (items: { id?: string }[]) => void;
  pendingCount: () => number;
  subscribe: (listener: () => void) => () => void;
}

export const CHUNK_SIZE = 400;

// Firestore error codes a later try can get past. Anything else (permission
// denied, a deleted item's not-found) fails the same way every time.
const RETRYABLE = new Set(['unavailable', 'deadline-exceeded', 'resource-exhausted', 'aborted', 'internal', 'cancelled']);
const isRetryable = (e: unknown) => {
  const code = (e as { code?: string })?.code;
  return code === undefined || RETRYABLE.has(code.replace(/^firestore\//, ''));
};

const sameValue = (a: unknown, b: unknown) =>
  a === b || (typeof a === 'object' && a !== null && JSON.stringify(a) === JSON.stringify(b));

const matchesPatch = (item: Record<string, unknown>, patch: ItemPatch) =>
  Object.keys(patch).every((key) => sameValue(item[key], patch[key]));

interface Entry { patch: ItemPatch; seq: number }
interface Job {
  seq: number;
  waiting: Set<string>;
  total: number;
  committed: string[];
  failed: string[];
  onProgress?: (progress: WriteProgress) => void;
  resolve: (result: WriteResult) => void;
}

export const createWriteQueue = ({
  commit,
  chunkSize = CHUNK_SIZE,
  retries = 3,
  retryDelayMs = 500,
  echoTimeoutMs = 15_000,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => Date.now(),
}: WriteQueueOptions): WriteQueue => {
  // Waiting to go out, oldest first. Queuing an item again merges into its entry.
  const queued = new Map<string, Entry>();
  // In the batch being written now
  const inflight = new Map<string, Entry>();
  // Written, kept on screen until the listener brings the item back with it
  const confirmed = new Map<string, { patch: ItemPatch; at: number }>();
  const jobs = new Set<Job>();
  const listeners = new Set<() => void>();
  let seq = 0;
  let running = false;
  let lastItems = new Map<string, Record<string, unknown>>();
  // The three maps above merged per item, rebuilt when one of them changes
  let shown: Map<string, ItemPatch> | null = null;

  const changed = () => {
    shown = null;
    listeners.forEach((listener) => listener());
  };

  const patchesShown = () => {
    if (shown) return shown;
    shown = new Map();
    for (const source of [confirmed, inflight, queued]) {
      source.forEach(({ patch }, id) => shown!.set(id, { ...shown!.get(id), ...patch }));
    }
    return shown;
  };

  // An item's write is done (written or failed): settle it for every job that
  // asked for it at or before this write. A job that queued the item again
  // later waits for that later write.
  const settle = (id: string, entrySeq: number, ok: boolean) => {
    for (const job of jobs) {
      if (job.seq > entrySeq || !job.waiting.delete(id)) continue;
      (ok ? job.committed : job.failed).push(id);
      job.onProgress?.({ done: job.committed.length + job.failed.length, total: job.total, failed: job.failed.length });
      if (job.waiting.size === 0) {
        jobs.delete(job);
        job.resolve({ committed: job.committed, failed: job.failed });
      }
    }
  };

  const commitWithRetries = async (updates: ItemUpdate[]) => {
    for (let attempt = 0; ; attempt++) {
      try {
        await commit(updates);
        return;
      } catch (e) {
        if (attempt >= retries || !isRetryable(e)) throw e;
        await sleep(retryDelayMs * 2 ** attempt);
      }
    }
  };

  // A batch fails whole when one of its writes can't be made (an item deleted
  // on another device is not-found). Halving it until the bad writes stand
  // alone keeps the rest of the batch from failing with them.
  const writeChunk = async (ids: string[]): Promise<{ ok: string[]; failed: string[] }> => {
    try {
      await commitWithRetries(ids.map((id) => ({ id, patch: inflight.get(id)!.patch })));
      return { ok: ids, failed: [] };
    } catch (e) {
      if (ids.length === 1 || isRetryable(e)) {
        console.error(`Couldn't write ${ids.length} item(s)`, e);
        return { ok: [], failed: ids };
      }
      const half = Math.ceil(ids.length / 2);
      const first = await writeChunk(ids.slice(0, half));
      const second = await writeChunk(ids.slice(half));
      return { ok: [...first.ok, ...second.ok], failed: [...first.failed, ...second.failed] };
    }
  };

  const drain = async () => {
    if (running) return;
    running = true;
    try {
      while (queued.size > 0) {
        const ids: string[] = [];
        for (const [id, entry] of queued) {
          if (ids.length === chunkSize) break;
          ids.push(id);
          inflight.set(id, entry);
        }
        ids.forEach((id) => queued.delete(id));

        const { ok, failed } = await writeChunk(ids);

        const at = now();
        for (const id of ok) {
          const entry = inflight.get(id)!;
          inflight.delete(id);
          const item = lastItems.get(id);
          // Already back from the listener: nothing left to show
          if (!item || !matchesPatch(item, entry.patch)) {
            confirmed.set(id, { patch: { ...confirmed.get(id)?.patch, ...entry.patch }, at });
          }
          settle(id, entry.seq, true);
        }
        for (const id of failed) {
          const entry = inflight.get(id)!;
          inflight.delete(id);
          settle(id, entry.seq, false);
        }
        changed();
      }
    } finally {
      running = false;
    }
  };

  return {
    enqueue: (updates, onProgress) => {
      const valid = updates.filter((u) => u.id);
      if (valid.length === 0) return Promise.resolve({ committed: [], failed: [] });
      const mySeq = ++seq;
      const promise = new Promise<WriteResult>((resolve) => {
        jobs.add({ seq: mySeq, waiting: new Set(valid.map((u) => u.id)), total: new Set(valid.map((u) => u.id)).size, committed: [], failed: [], onProgress, resolve });
      });
      for (const { id, patch } of valid) {
        const existing = queued.get(id);
        queued.set(id, { patch: { ...existing?.patch, ...patch }, seq: mySeq });
      }
      changed();
      void drain();
      return promise;
    },

    overlay: (items) => {
      const patches = patchesShown();
      if (patches.size === 0) return items;
      return items.map((item) => {
        const patch = item.id ? patches.get(item.id) : undefined;
        return patch ? { ...item, ...patch } : item;
      });
    },

    // Called with each list the listener sends: drops confirmed writes the list
    // now carries, and ones it never brought back within echoTimeoutMs.
    reconcile: (items) => {
      lastItems = new Map(items.filter((i) => i.id).map((i) => [i.id!, i as Record<string, unknown>]));
      if (confirmed.size === 0) return;
      const at = now();
      let dropped = false;
      confirmed.forEach(({ patch, at: confirmedAt }, id) => {
        const item = lastItems.get(id);
        if ((item && matchesPatch(item, patch)) || at - confirmedAt > echoTimeoutMs) {
          confirmed.delete(id);
          dropped = true;
        }
      });
      if (dropped) changed();
    },

    pendingCount: () => queued.size + inflight.size,

    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
};
