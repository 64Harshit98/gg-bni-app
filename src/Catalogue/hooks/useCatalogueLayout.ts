import { useEffect, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../../lib/Firebase';

/** 'simple' | 'detailed' from catalogue-sales-settings. Missing doc or field means 'detailed'. */
export const useCatalogueLayout = (companyId?: string | null): 'simple' | 'detailed' => {
  const [layout, setLayout] = useState<'simple' | 'detailed'>('detailed');
  useEffect(() => {
    if (!companyId) return;
    return onSnapshot(
      doc(db, 'companies', companyId, 'settings', 'catalogue-sales-settings'),
      (snap) => setLayout(snap.data()?.catalogueLayout === 'simple' ? 'simple' : 'detailed'),
      (err) => console.error('useCatalogueLayout: failed to listen', err)
    );
  }, [companyId]);
  return layout;
};