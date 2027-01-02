import { describe, it, expect, vi } from 'vitest';
import { createWriteQueue, type ItemUpdate } from './itemWriteQueue';

const ids = (n: number, prefix = 'i') => Array.from({ length: n }, (_, k) => `${prefix}${k}`);
const live = (list: string[], isListed = true): ItemUpdate[] => list.map((id) => ({ id, patch: { isListed } }));
const fail = (code: string) => Object.assign(new Error(code), { code });

// A commit that records each batch; `gate` holds batches until released
const recorder = (opts: { failIds?: Set<string>; failCode?: string } = {}) => {
  const batches: ItemUpdate[][] = [];
  const commit = vi.fn(async (updates: ItemUpdate[]) => {
    batches.push(updates);
    if (opts.failIds && updates.some((u) => opts.failIds!.has(u.id))) throw fail(opts.failCode ?? 'not-found');
  });
  return { batches, commit };
};

describe('item write queue', () => {
  it('writes 8,000 updates as 20 batches of 400, not 8,000 writes', async () => {
    const { batches, commit } = recorder();
    const queue = createWriteQueue({ commit });
    const result = await queue.enqueue(live(ids(8000)));
    expect(commit).toHaveBeenCalledTimes(20);
    expect(batches.every((b) => b.length === 400)).toBe(true);
    expect(result.committed).toHaveLength(8000);
    expect(result.failed).toEqual([]);
  });

  it('reports progress after each batch', async () => {
    const { commit } = recorder();
    const queue = createWriteQueue({ commit, chunkSize: 400 });
    const seen: number[] = [];
    await queue.enqueue(live(ids(1000)), (p) => seen.push(p.done));
    expect(seen[seen.length - 1]).toBe(1000);
    expect(seen).toContain(400);
    expect(seen).toContain(800);
  });

  it('shows queued changes on screen before they are written', () => {
    let release!: () => void;
    const queue = createWriteQueue({ commit: () => new Promise<void>((r) => { release = r; }) });
    const items = [{ id: 'a', isListed: false }, { id: 'b', isListed: false }];
    void queue.enqueue(live(['a']));
    expect(queue.overlay(items)).toEqual([{ id: 'a', isListed: true }, { id: 'b', isListed: false }]);
    expect(queue.pendingCount()).toBe(1);
    release();
  });

  it('returns the same list when nothing is pending, so pages do not re-render', () => {
    const queue = createWriteQueue({ commit: async () => { } });
    const items = [{ id: 'a' }];
    expect(queue.overlay(items)).toBe(items);
  });

  it('merges an item queued twice into one write, the later value winning', async () => {
    let release!: () => void;
    const batches: ItemUpdate[][] = [];
    const queue = createWriteQueue({
      chunkSize: 2,
      commit: (u) => { batches.push(u); return batches.length === 1 ? new Promise<void>((r) => { release = r; }) : Promise.resolve(); },
    });
    // a, b go out first; c is queued twice while they're being written
    const first = queue.enqueue(live(['a', 'b', 'c']));
    const second = queue.enqueue(live(['c'], false));
    release();
    await Promise.all([first, second]);
    expect(batches).toEqual([
      [{ id: 'a', patch: { isListed: true } }, { id: 'b', patch: { isListed: true } }],
      [{ id: 'c', patch: { isListed: false } }],
    ]);
  });

  it('writes an item again when it is queued while its first write is in flight', async () => {
    let release!: () => void;
    const batches: ItemUpdate[][] = [];
    const queue = createWriteQueue({
      commit: (u) => { batches.push(u); return batches.length === 1 ? new Promise<void>((r) => { release = r; }) : Promise.resolve(); },
    });
    const on = queue.enqueue(live(['a']));
    const off = queue.enqueue(live(['a'], false));
    expect(queue.overlay([{ id: 'a', isListed: true }])[0].isListed).toBe(false);
    release();
    expect((await on).committed).toEqual(['a']);
    expect((await off).committed).toEqual(['a']);
    expect(batches.map((b) => b[0].patch.isListed)).toEqual([true, false]);
  });

  it('puts an item back when its write fails', async () => {
    const queue = createWriteQueue({ commit: async () => { throw fail('permission-denied'); }, chunkSize: 1 });
    const result = await queue.enqueue(live(['a']));
    expect(result.failed).toEqual(['a']);
    expect(queue.overlay([{ id: 'a', isListed: false }])[0].isListed).toBe(false);
  });

  it('keeps one deleted item from failing the rest of its batch', async () => {
    const { commit } = recorder({ failIds: new Set(['i137']) });
    const queue = createWriteQueue({ commit });
    const result = await queue.enqueue(live(ids(400)));
    expect(result.failed).toEqual(['i137']);
    expect(result.committed).toHaveLength(399);
    // Halving to find one bad write in 400 takes about log2(400) extra commits
    expect(commit.mock.calls.length).toBeLessThan(25);
  });

  it('tries a batch again after a network error', async () => {
    let calls = 0;
    const queue = createWriteQueue({
      sleep: async () => { },
      commit: async () => { if (++calls < 3) throw fail('unavailable'); },
    });
    const result = await queue.enqueue(live(['a']));
    expect(calls).toBe(3);
    expect(result.committed).toEqual(['a']);
  });

  it('gives up after the retries and fails the batch whole', async () => {
    const queue = createWriteQueue({ retries: 2, sleep: async () => { }, commit: async () => { throw fail('unavailable'); } });
    const result = await queue.enqueue(live(['a', 'b']));
    expect(result.failed.sort()).toEqual(['a', 'b']);
  });

  it('keeps a written change on screen until the listener brings it back', async () => {
    const queue = createWriteQueue({ commit: async () => { } });
    const stale = [{ id: 'a', isListed: false }];
    queue.reconcile(stale);
    await queue.enqueue(live(['a']));
    // Written, but the listener has not sent the new value yet
    expect(queue.overlay(stale)[0].isListed).toBe(true);
    const fresh = [{ id: 'a', isListed: true }];
    queue.reconcile(fresh);
    expect(queue.overlay(fresh)).toBe(fresh);
  });

  it('lets a confirmed change go after the echo timeout', async () => {
    let time = 0;
    const queue = createWriteQueue({ commit: async () => { }, now: () => time, echoTimeoutMs: 1000 });
    const stale = [{ id: 'a', isListed: false }];
    queue.reconcile(stale);
    await queue.enqueue(live(['a']));
    time = 5000;
    queue.reconcile(stale);
    expect(queue.overlay(stale)).toBe(stale);
  });

  it('tells subscribers when what it shows changes', async () => {
    const queue = createWriteQueue({ commit: async () => { } });
    const listener = vi.fn();
    const unsubscribe = queue.subscribe(listener);
    await queue.enqueue(live(['a']));
    expect(listener).toHaveBeenCalled();
    unsubscribe();
    listener.mockClear();
    await queue.enqueue(live(['b']));
    expect(listener).not.toHaveBeenCalled();
  });
});
