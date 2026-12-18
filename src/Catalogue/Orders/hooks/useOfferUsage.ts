import { useEffect, useState } from 'react';
import { doc, getDocFromServer } from 'firebase/firestore';
import { db } from '../../../lib/Firebase';
import type { StoreOffer } from '../../../Catalogue/Orders/hooks/offers';

/** How many times this customer (by phone) has used each per-customer-limited offer. */
export const useOfferUsage = (companyId: string | null, phone: string, offers: StoreOffer[] | null | undefined) => {
    const [used, setUsed] = useState<Record<string, number>>({});
    const ids = (offers ?? []).filter((o) => o.perCustomerLimit > 0).map((o) => o.id).join('|');
    const p = (phone || '').replace(/\D/g, '').slice(-10);

    useEffect(() => {
        if (!companyId || p.length !== 10 || !ids) { setUsed({}); return; }
        let live = true;
        Promise.all(ids.split('|').map(async (id) => {
            try {
                const snap = await getDocFromServer(doc(db, 'companies', companyId, 'offerUsage', `${id}_${p}`));
                return [id, snap.exists() ? Number(snap.data().count || 0) : 0] as const;
            } catch {
                return [id, 0] as const; // read fail: offer dikhega, par server limit phir bhi rokega
            }
        })).then((entries) => { if (live) setUsed(Object.fromEntries(entries)); });
        return () => { live = false; };
    }, [companyId, p, ids]);

    return used;
};