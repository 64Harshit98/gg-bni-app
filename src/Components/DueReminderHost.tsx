import React, { useEffect, useState } from 'react';
import { useAuth } from '../context/auth-context';
import { runDueReminders, type DueAlert } from '../lib/dueReminders';
import { DueAlertToast } from './DueAlertToast';

// Rendered inside MainLayout and CatalogueLayout (owner screens only),
// so the customer-facing storefront never mounts it.
export const DueReminderHost: React.FC = () => {
  const { currentUser } = useAuth();
  const [alerts, setAlerts] = useState<DueAlert[]>([]);
  const companyId = currentUser?.companyId;

  useEffect(() => {
    if (!companyId) return;
    let cancelled = false;

    runDueReminders(companyId)
      .then((result) => {
        if (cancelled || !result.length) return;
        const shownKey = `dueToastShown_${companyId}`;
        try {
          if (sessionStorage.getItem(shownKey)) return;
          sessionStorage.setItem(shownKey, '1');
        } catch { /* storage blocked: just show it */ }
        setAlerts(result);
      })
      .catch((err) => console.error('Due reminders failed:', err));

    return () => { cancelled = true; };
  }, [companyId]);

  if (alerts.length === 0) return null;
  return <DueAlertToast alerts={alerts} onClose={() => setAlerts([])} />;
};