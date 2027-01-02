import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ImportedVoucher } from './import.types';

// In-memory Firestore: docs by full path. doc() splits segments on "/" and rejects an
// odd count, like the real SDK, so a name such as "M/S Sharma" fails the same way.
type Data = Record<string, unknown>;
type Ref = { path: string };

const fake = vi.hoisted(() => {
  const docs = new Map<string, Data>();
  let autoId = 0;
  const pathOf = (segments: string[]) => {
    const parts = segments.join('/').split('/');
    return { parts, path: parts.join('/') };
  };
  return { docs, nextId: () => `auto${++autoId}`, pathOf };
});

vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, ...segments: string[]) => ({ path: fake.pathOf(segments).path }),
  doc: (first: unknown, ...segments: string[]) => {
    const parent = (first as Partial<Ref> | null)?.path;
    if (typeof parent === 'string' && segments.length === 0) {
      return { path: `${parent}/${fake.nextId()}` }; // doc(collectionRef): auto id
    }
    const { parts, path } = fake.pathOf(segments);
    if (parts.length % 2 !== 0) throw new Error(`Invalid document reference: ${path}`);
    return { path };
  },
  getDoc: async (ref: Ref) => ({
    exists: () => fake.docs.has(ref.path),
    data: () => fake.docs.get(ref.path),
  }),
  setDoc: async (ref: Ref, data: Data, opts?: { merge?: boolean }) => {
    fake.docs.set(ref.path, opts?.merge ? { ...(fake.docs.get(ref.path) ?? {}), ...data } : data);
  },
  runTransaction: async (
    _db: unknown,
    fn: (tx: { get: (ref: Ref) => Promise<{ exists: () => boolean; data: () => Data | undefined }>; set: (ref: Ref, data: Data) => void }) => Promise<void>,
  ) => fn({
    get: async (ref) => ({ exists: () => fake.docs.has(ref.path), data: () => fake.docs.get(ref.path) }),
    set: (ref, data) => { fake.docs.set(ref.path, data); },
  }),
  serverTimestamp: () => 'serverTimestamp',
  Timestamp: { fromDate: (d: Date) => ({ millis: d.getTime() }) },
  writeBatch: () => ({ set: () => {}, commit: async () => {} }),
}));
vi.mock('../../../lib/Firebase', () => ({ db: {} }));
vi.mock('../../../UseComponents/InvoiceCounter', () => ({
  getFinancialYear: () => '2026-27',
  nextNumberFromCounter: () => 1,
}));
vi.mock('../../Reports/SalesReportComponents/salesReportCache', () => ({ clearSalesReportCache: () => {} }));
vi.mock('../../Reports/PurchaseReportComponents/purchaseReportCache', () => ({ clearPurchaseReportCache: () => {} }));
vi.mock('../../../Pages/Reports/ExpenseReport/expenseRangeCache', () => ({
  clearExpenseRangeCache: () => {}, EXPENSE_CATEGORIES: [], EXPENSE_PAID_FROM: ['Cash'],
}));

import { writeVouchers } from './importWriter';

const CID = 'c1';
const ctx = { companyId: CID, uid: 'u1', userName: 'Tester', batchId: 'imp_test' };

let invoiceNo = 0;
const bill = (over: Partial<ImportedVoucher>): ImportedVoucher => ({
  groupKey: `g${++invoiceNo}`, entity: 'purchase', invoiceNumber: `P-${invoiceNo}`,
  date: new Date('2026-05-10'), partyName: '', partyNumber: '',
  taxType: 'exclusive', billDiscount: 0, roundOff: 0,
  subtotal: 100, totalDiscount: 0, taxableAmount: 100, taxAmount: 0, totalAmount: 100,
  paid: { cash: 100, upi: 0, card: 0 }, due: 0, lines: [], sourceRows: [invoiceNo],
  ...over,
});
const partyDoc = (col: 'customers' | 'suppliers', id: string) => fake.docs.get(`companies/${CID}/${col}/${id}`);
const partyIds = (col: 'customers' | 'suppliers') =>
  [...fake.docs.keys()].filter(p => p.startsWith(`companies/${CID}/${col}/`)).map(p => p.split('/').pop());

describe('writeVouchers: party records for search suggestions', () => {
  beforeEach(() => { fake.docs.clear(); });

  it('creates a record for a party with no mobile, keyed by name like the live save', async () => {
    const res = await writeVouchers([bill({ partyName: '  RAJESH TRADERS ' })], ctx);

    expect(res.saved).toBe(1);
    expect(partyDoc('suppliers', 'RAJESH TRADERS')).toMatchObject({ name: 'RAJESH TRADERS', number: '', partyType: 'Supplier' });
  });

  it('still keys a party with a mobile by the mobile', async () => {
    await writeVouchers([bill({ entity: 'sales', partyName: 'Asha', partyNumber: '9876543210' })], ctx);

    expect(partyIds('customers')).toEqual(['9876543210']);
    expect(partyDoc('customers', '9876543210')).toMatchObject({ name: 'Asha', number: '9876543210' });
  });

  it('makes one record per name whatever the casing, using the first spelling and earliest bill', async () => {
    await writeVouchers([
      bill({ partyName: 'Gupta Steel', date: new Date('2026-06-01') }),
      bill({ partyName: 'GUPTA STEEL', date: new Date('2026-04-15') }),
    ], ctx);

    expect(partyIds('suppliers')).toEqual(['Gupta Steel']);
    expect(partyDoc('suppliers', 'Gupta Steel')?.createdAt).toEqual({ millis: new Date('2026-04-15').getTime() });
  });

  it('saves a name with "/" (M/S …) instead of failing on the path separator', async () => {
    await writeVouchers([bill({ partyName: 'M/S Sharma & Sons' })], ctx);

    expect(partyIds('suppliers')).toEqual(['M%2FS Sharma & Sons']);
    expect(partyDoc('suppliers', 'M%2FS Sharma & Sons')?.name).toBe('M/S Sharma & Sons');
  });

  it('never overwrites an existing party', async () => {
    fake.docs.set(`companies/${CID}/suppliers/Gupta Steel`, { name: 'Gupta Steel', number: '', address: 'Old Rd', createdAt: 'kept' });

    await writeVouchers([bill({ partyName: 'Gupta Steel', partyAddress: 'New Rd' })], ctx);

    expect(partyDoc('suppliers', 'Gupta Steel')).toEqual({ name: 'Gupta Steel', number: '', address: 'Old Rd', createdAt: 'kept' });
  });

  it('skips a bill with neither name nor mobile', async () => {
    await writeVouchers([bill({})], ctx);

    expect(partyIds('suppliers')).toEqual([]);
  });
});
