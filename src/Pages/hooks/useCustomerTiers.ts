import { useEffect, useMemo, useState } from 'react';
import { collection, onSnapshot } from 'firebase/firestore';
import { db } from '../../lib/Firebase';
import type { CustomerTier } from '../../constants/models';
import { CUSTOMER_TIERS_COLLECTION } from '../../constants/customerSource';

/** Live list of the company's customer tiers (Gold / Silver …), sorted by name. */
export const useCustomerTiers = (companyId: string | undefined, enabled = true) => {
    const [tiers, setTiers] = useState<CustomerTier[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(false);

    useEffect(() => {
        if (!companyId || !enabled) { setTiers([]); setLoading(false); return; }
        setLoading(true);
        return onSnapshot(
            collection(db, 'companies', companyId, CUSTOMER_TIERS_COLLECTION),
            snap => {
                setTiers(snap.docs
                    .map(d => ({ ...(d.data() as CustomerTier), id: d.id }))
                    .sort((a, b) => (a.name || '').localeCompare(b.name || '')));
                setError(false);
                setLoading(false);
            },
            err => { console.error('Customer tiers load failed', err); setError(true); setLoading(false); }
        );
    }, [companyId, enabled]);

    const tierById = useMemo(() => new Map(tiers.map(t => [t.id, t])), [tiers]);
    return { tiers, tierById, loading, error };
};
