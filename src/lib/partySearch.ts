import { collection, getDocs, limit, query, where, type DocumentData } from 'firebase/firestore';
import { db } from './Firebase';

export interface PartyHit {
    id: string;                     // customers/suppliers doc id (phone, else name)
    name: string;
    number: string;
    data: DocumentData;             // the raw doc, for callers that need more fields
}

/**
 * Prefix search on companies/{cid}/{customers|suppliers} by name or number — the
 * same query the billing screens and PaymentDrawer use. Firestore ranges are
 * case-sensitive, so names are tried as typed, lower-case, capitalised and
 * UPPER-CASE (imported sheets often keep party names in capitals).
 * Returns at most `max` parties per spelling tried.
 */
export const searchParties = async (
    companyId: string,
    collectionName: 'customers' | 'suppliers',
    term: string,
    field: 'name' | 'number',
    max = 5
): Promise<PartyHit[]> => {
    const t = term.trim();
    if (!companyId || t.length < 2) return [];

    const ref = collection(db, 'companies', companyId, collectionName);
    const lower = t.toLowerCase();
    const cap = lower.charAt(0).toUpperCase() + lower.slice(1);
    const variants = field === 'name' ? Array.from(new Set([lower, cap, t, t.toUpperCase()])) : [t];

    const snaps = await Promise.all(variants.map(v =>
        getDocs(query(ref, where(field, '>=', v), where(field, '<=', v + ''), limit(max)))
    ));

    const map = new Map<string, PartyHit>();
    snaps.forEach(snap => snap.forEach(d => {
        if (map.has(d.id)) return;
        const data = d.data();
        // Name-only parties are keyed by name, so the doc id is only a usable
        // fallback number when it is actually a phone (legacy phone-keyed docs).
        const idAsPhone = /^\d{10}$/.test(d.id) ? d.id : '';
        map.set(d.id, { id: d.id, name: data.name || '', number: data.number || idAsPhone, data });
    }));
    return Array.from(map.values());
};
