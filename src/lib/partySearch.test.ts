import { describe, it, expect, vi, beforeEach } from 'vitest';

// Records the lower bound of every range query; returns the docs whose field starts with it
// (case-sensitive, like Firestore).
const fake = vi.hoisted(() => ({ docs: [] as { id: string; data: Record<string, string> }[], starts: [] as string[] }));

vi.mock('./Firebase', () => ({ db: {} }));
vi.mock('firebase/firestore', () => ({
  collection: () => ({}),
  where: (field: string, op: string, value: string) => ({ field, op, value }),
  limit: (n: number) => ({ limit: n }),
  query: (_ref: unknown, from: { field: string; value: string }) => from,
  getDocs: async (q: { field: string; value: string }) => {
    fake.starts.push(q.value);
    const hits = fake.docs.filter(d => (d.data[q.field] ?? '').startsWith(q.value));
    return {
      forEach: (cb: (d: { id: string; data: () => Record<string, string> }) => void) =>
        hits.forEach(h => cb({ id: h.id, data: () => h.data })),
    };
  },
}));

import { searchParties } from './partySearch';

describe('searchParties', () => {
  beforeEach(() => { fake.docs = []; fake.starts = []; });

  it('finds a party saved in capitals when the name is typed in lower case', async () => {
    fake.docs = [{ id: 'RAJESH TRADERS', data: { name: 'RAJESH TRADERS', number: '' } }];

    const hits = await searchParties('c1', 'suppliers', 'raj', 'name');

    expect(hits.map(h => h.name)).toEqual(['RAJESH TRADERS']);
    expect(fake.starts.sort()).toEqual(['RAJ', 'Raj', 'raj']);
  });

  it('does not use a name-keyed doc id as the phone number', async () => {
    fake.docs = [{ id: 'Shop 21', data: { name: 'Shop 21', number: '' } }];

    const [hit] = await searchParties('c1', 'customers', 'shop', 'name');

    expect(hit.number).toBe('');
  });

  it('searches numbers as typed only', async () => {
    await searchParties('c1', 'customers', '98765', 'number');

    expect(fake.starts).toEqual(['98765']);
  });
});
