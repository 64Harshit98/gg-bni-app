import { useEffect, useState } from 'react';
import { collection, getDocs, query, where } from 'firebase/firestore';
import { db } from '../../lib/Firebase';
import { PARTY_ADDED_EVENT } from '../../Components/AddPartyModal';

const last10 = (v: unknown) => String(v ?? '').replace(/\D/g, '').slice(-10);

/** Main phone -> alternate number, for customers that have one. Used only for search. */
export function useAlternateNumbers(companyId?: string) {
    const [map, setMap] = useState<Record<string, string>>({});

    useEffect(() => {
        if (!companyId) return;
        let cancelled = false;
        const load = () =>
            getDocs(query(collection(db, 'companies', companyId, 'customers'), where('alternateNumber', '>', '')))
                .then((snap) => {
                    if (cancelled) return;
                    setMap(Object.fromEntries(
                        snap.docs.map((d) => [last10(d.data().number || d.id), last10(d.data().alternateNumber)]),
                    ));
                })
                .catch((err) => console.error('Failed to load alternate numbers', err));
        load();
        window.addEventListener(PARTY_ADDED_EVENT, load);
        return () => {
            cancelled = true;
            window.removeEventListener(PARTY_ADDED_EVENT, load);
        };
    }, [companyId]);

    return map;
}