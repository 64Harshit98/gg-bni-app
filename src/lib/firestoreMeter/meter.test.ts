import { beforeEach, describe, expect, it, vi } from 'vitest';

// Fake SDK: just enough surface for meteredFirestore's wrappers.
const sdk = vi.hoisted(() => ({
  getDoc: vi.fn(),
  getDocs: vi.fn(),
  getCountFromServer: vi.fn(),
  onSnapshot: vi.fn(),
  setDoc: vi.fn(),
  deleteDoc: vi.fn(),
  writeBatch: vi.fn(),
  runTransaction: vi.fn(),
  query: vi.fn(),
}));
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...sdk,
}));

import * as m from './meteredFirestore';
import { attributePath, peekMeter, resetMeterForTests, screenOf, setMeterActor } from './meter';

describe('screenOf', () => {
  it('keeps app routes and cuts them at the first record id', () => {
    expect(screenOf('/sales')).toBe('/sales');
    expect(screenOf('/reports/Item-Report')).toBe('/reports/item-report');
    expect(screenOf('/journal/invoice/INV20241203001')).toBe('/journal/invoice/:id');
    expect(screenOf('/')).toBe('/');
  });

  it('labels the public storefront and bill pages', () => {
    expect(screenOf('/', true)).toBe('storefront');
    expect(screenOf('/catalogue/Ab3dEf6hIj9kLm2nOp4q')).toBe('storefront /catalogue');
    expect(screenOf('/checkout/Ab3dEf6hIj9kLm2nOp4q')).toBe('storefront /checkout');
    expect(screenOf('/Ab3dEf6hIj9kLm2nOp4q/shirts/blue-tee')).toBe('storefront /category');
    expect(screenOf('/download-bill/Ab3dEf6hIj9kLm2nOp4q/INV001')).toBe('bill download');
  });
});

const docRef = (path: string) => ({ type: 'document', path, firestore: {} });
const collRef = (path: string) => ({ type: 'collection', path, firestore: {} });
const meta = (fromCache = false, hasPendingWrites = false) => ({ fromCache, hasPendingWrites });

const totals = (companyId: string) => {
  const b = peekMeter().find((x) => x.companyId === companyId);
  return b ? { ...b.total, byCollection: b.byCollection } : { r: 0, w: 0, d: 0, byCollection: {} };
};

beforeEach(() => {
  resetMeterForTests();
  Object.values(sdk).forEach((fn) => fn.mockReset());
});

describe('attributePath', () => {
  it('takes the company from the path and drops doc ids', () => {
    expect(attributePath('companies/c1/sales/s1/payments/p1')).toEqual({ companyId: 'c1', collection: 'sales/payments' });
    expect(attributePath('companies/c1')).toEqual({ companyId: 'c1', collection: 'companies' });
  });

  it('falls back to the signed-in company outside companies/', () => {
    setMeterActor({ companyId: 'mine' });
    expect(attributePath('leads/l1')).toEqual({ companyId: 'mine', collection: 'leads' });
    expect(attributePath('**/sales')).toEqual({ companyId: 'mine', collection: '*/sales' });
  });

  it('bills platform actors to _platform even on a shop path', () => {
    setMeterActor({ companyId: 'mine', platform: true });
    expect(attributePath('companies/other/items/i1').companyId).toBe('_platform');
  });
});

describe('one-shot reads', () => {
  it('getDoc: 1 read from server, 0 from cache', async () => {
    sdk.getDoc.mockResolvedValueOnce({ metadata: meta() }).mockResolvedValueOnce({ metadata: meta(true) });
    await m.getDoc(docRef('companies/c1/settings/bill') as never);
    await m.getDoc(docRef('companies/c1/settings/bill') as never);
    expect(totals('c1').r).toBe(1);
  });

  it('getDocs: size reads, and an empty result still costs 1', async () => {
    sdk.getDocs
      .mockResolvedValueOnce({ size: 40, metadata: meta() })
      .mockResolvedValueOnce({ size: 0, metadata: meta() });
    await m.getDocs(collRef('companies/c1/items') as never);
    await m.getDocs(collRef('companies/c1/items') as never);
    expect(totals('c1').r).toBe(41);
  });

  it('query() remembers the base path', async () => {
    const q = { type: 'query', firestore: {} };
    sdk.query.mockReturnValue(q);
    sdk.getDocs.mockResolvedValue({ size: 3, metadata: meta() });
    await m.getDocs(m.query(collRef('companies/c2/sales') as never));
    expect(totals('c2')).toMatchObject({ r: 3, byCollection: { sales: { r: 3, w: 0, d: 0 } } });
  });

  it('count: 1 read per 1000 entries, minimum 1', async () => {
    sdk.getCountFromServer
      .mockResolvedValueOnce({ data: () => ({ count: 2500 }) })
      .mockResolvedValueOnce({ data: () => ({ count: 0 }) });
    await m.getCountFromServer(collRef('companies/c1/sales') as never);
    await m.getCountFromServer(collRef('companies/c1/sales') as never);
    expect(totals('c1').r).toBe(4);
  });
});

describe('onSnapshot', () => {
  it('query listener: full result first, then added+modified only', () => {
    m.onSnapshot(collRef('companies/c1/items') as never, () => {});
    const next = sdk.onSnapshot.mock.calls[0][1] as (s: unknown) => void;
    const change = (type: string, pending = false) => ({ type, doc: { metadata: meta(false, pending) } });

    next({ size: 5, metadata: meta(true), docChanges: () => [] }); // cache: free
    next({ size: 5, metadata: meta(), docChanges: () => [] }); // first server snapshot: 5
    next({
      size: 5,
      metadata: meta(),
      docChanges: () => [change('modified'), change('added'), change('removed'), change('modified', true)],
    }); // 2
    expect(totals('c1').r).toBe(7);
    // Listener reads are labelled 'live <screen it was opened on>' (no window in tests).
    expect(peekMeter()[0].bySource).toEqual({ 'live background|items': { r: 7, w: 0, d: 0 } });
  });

  it('doc listener with observer + options: skips local-write echoes', () => {
    const seen: unknown[] = [];
    const ref = docRef('companies/c1/settings/bill');
    m.onSnapshot(ref as never, { includeMetadataChanges: false }, { next: (s) => seen.push(s) });
    const observer = sdk.onSnapshot.mock.calls[0][2] as { next: (s: unknown) => void };

    observer.next({ ref, metadata: meta() });
    observer.next({ ref, metadata: meta(false, true) });
    observer.next({ ref, metadata: meta() });
    expect(totals('c1').r).toBe(2);
    expect(seen).toHaveLength(3); // the app's handler still sees everything
  });
});

describe('writes', () => {
  it('setDoc counts on success only; deleteDoc counts as a delete', async () => {
    sdk.setDoc.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
    sdk.deleteDoc.mockResolvedValueOnce(undefined);
    await m.setDoc(docRef('companies/c1/items/a') as never, {});
    await expect(m.setDoc(docRef('companies/c1/items/b') as never, {})).rejects.toThrow();
    await m.deleteDoc(docRef('companies/c1/items/a') as never);
    expect(totals('c1')).toMatchObject({ w: 1, d: 1 });
  });

  it('writeBatch: staged ops count when commit succeeds, chaining still works', async () => {
    const real = { set: vi.fn(), update: vi.fn(), delete: vi.fn(), commit: vi.fn().mockResolvedValue(undefined) };
    sdk.writeBatch.mockReturnValue(real);
    const batch = m.writeBatch({} as never);
    batch.set(docRef('companies/c1/items/a') as never, {}).update(docRef('companies/c1/items/b') as never, {});
    batch.delete(docRef('companies/c1/items/c') as never);
    expect(totals('c1').w).toBe(0);
    await batch.commit();
    expect(totals('c1')).toMatchObject({ w: 2, d: 1 });
    expect(real.set).toHaveBeenCalledOnce();
  });

  it('runTransaction: reads from every attempt, writes from the committed one', async () => {
    const tx = {
      get: vi.fn().mockResolvedValue({}),
      set: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    };
    // Simulate one contention retry: the SDK calls the update function twice.
    sdk.runTransaction.mockImplementation(async (_db, fn) => {
      await fn(tx);
      return fn(tx);
    });
    const ref = docRef('companies/c1/counters/inv');
    await m.runTransaction({} as never, async (t) => {
      await t.get(ref as never);
      t.update(ref as never, {});
    });
    expect(totals('c1')).toMatchObject({ r: 2, w: 1 });
  });
});
