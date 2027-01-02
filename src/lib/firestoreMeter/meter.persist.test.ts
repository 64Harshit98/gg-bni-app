import { afterEach, describe, expect, it, vi } from 'vitest';

// Local backup of unsent counts: a new tab must pick up the counts of tabs that
// are gone (lock released) and leave live tabs' counts alone.

const bucket = (companyId: string, r: number) => ({
  companyId,
  day: '2026-12-01',
  total: { r, w: 0, d: 0 },
  byCollection: { items: { r, w: 0, d: 0 } },
  byHour: { '10': { r, w: 0, d: 0 } },
});

const setup = () => {
  const store = new Map<string, string>();
  const localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  // Object.keys(localStorage) must list the stored keys, like the real one.
  const ls = new Proxy(localStorage, {
    ownKeys: () => [...store.keys()],
    getOwnPropertyDescriptor: (_t, k) =>
      store.has(String(k)) ? { enumerable: true, configurable: true, value: store.get(String(k)) } : undefined,
  });

  const held = new Set<string>(['fsMeter:livetab']);
  const locks = {
    request: (name: string, cb: () => Promise<unknown>) => {
      held.add(name);
      return cb().finally(() => { if (name === 'fsMeter:recover') held.delete(name); });
    },
    query: async () => ({ held: [...held].map((name) => ({ name })), pending: [] }),
  };

  vi.stubGlobal('localStorage', ls);
  vi.stubGlobal('navigator', { locks });
  vi.stubGlobal('window', { addEventListener: () => {} });
  vi.stubGlobal('document', { addEventListener: () => {}, visibilityState: 'visible' });
  return { store };
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.resetModules();
});

describe('meter local backup', () => {
  it('recovers dead tabs, skips live ones, and backs up its own counts', async () => {
    vi.useFakeTimers();
    const { store } = setup();
    store.set('fsMeter:deadtab', JSON.stringify([bucket('c1', 40)]));
    store.set('fsMeter:livetab', JSON.stringify([bucket('c1', 999)]));
    store.set('unrelated', 'x');

    const meter = await import('./meter');
    meter.record('companies/c1/items/a', 'r', 2); // first record starts the meter
    await vi.waitFor(() => expect(store.has('fsMeter:deadtab')).toBe(false));

    // Recovered counts keep their original day; today's live read is separate.
    const c1 = meter.peekMeter().filter((b) => b.companyId === 'c1');
    expect(c1.find((b) => b.day === '2026-12-01')?.total.r).toBe(40); // not the live tab's 999
    expect(c1.reduce((s, b) => s + b.total.r, 0)).toBe(42);
    expect(store.has('fsMeter:livetab')).toBe(true);
    expect(store.get('unrelated')).toBe('x');

    meter.persistNow();
    const own = [...store.keys()].filter((k) => k.startsWith('fsMeter:') && k !== 'fsMeter:livetab');
    expect(own).toHaveLength(1);
    const saved = JSON.parse(store.get(own[0])!) as { total: { r: number } }[];
    expect(saved.reduce((s, b) => s + b.total.r, 0)).toBe(42);
  });
});
