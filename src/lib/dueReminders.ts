import { collection, getDocs, query, where } from 'firebase/firestore';
import { db } from './Firebase';
import { notify, inr } from './notify';
import { safeGetJSON, safeSetJSON } from './safeStorage';

const THROTTLE_MS = 3 * 60 * 60 * 1000; // run the check at most every 3 hours per device

const dayKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const shiftDay = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return dayKey(d);
};

const daysBetween = (laterYmd: string, earlierYmd: string) =>
  Math.round((new Date(laterYmd).getTime() - new Date(earlierYmd).getTime()) / 86400000);

export type DueStage = 'before' | 'today' | 'late';

export interface DueAlert {
  key: string;
  isSale: boolean;
  party: string;
  invoice: string;
  amount: number;
  stage: DueStage;
  daysLate: number;
}

// Looks at every bill that still has a due amount. Bills whose due date is tomorrow,
// today or already past get a notification (once per day) and are returned for the login toast.
export const runDueReminders = async (companyId: string): Promise<DueAlert[]> => {
  const lastKey = `dueRemindersLast_${companyId}`;
  const cacheKey = `dueAlertsCache_${companyId}`;
  const notifiedKey = `dueNotified_${companyId}`;

  const last = safeGetJSON<number>(lastKey, 0);
  if (Date.now() - last < THROTTLE_MS) return safeGetJSON<DueAlert[]>(cacheKey, []);

  const today = shiftDay(0);
  const tomorrow = shiftDay(1);

  const notified = safeGetJSON<{ day: string; keys: string[] }>(notifiedKey, { day: '', keys: [] });
  const done = new Set<string>(notified.day === today ? notified.keys : []);

  const alerts: DueAlert[] = [];
  const sources: { col: 'sales' | 'purchases'; isSale: boolean }[] = [
    { col: 'sales', isSale: true },
    { col: 'purchases', isSale: false },
  ];

  for (const { col, isSale } of sources) {
    const snap = await getDocs(
      query(collection(db, 'companies', companyId, col), where('paymentMethods.due', '>', 0))
    );

    snap.docs.forEach((d) => {
      const data: any = d.data();
      const dueDate: string | undefined = typeof data.dueDate === 'string' ? data.dueDate : undefined;
      if (!dueDate || dueDate > tomorrow) return; // no date, or not due yet

      const due = Number(data.paymentMethods?.due) || 0;
      if (due <= 0.5) return;

      const stage: DueStage = dueDate === tomorrow ? 'before' : dueDate === today ? 'today' : 'late';
      const daysLate = stage === 'late' ? Math.max(1, daysBetween(today, dueDate)) : 0;
      const party = data.partyName || (isSale ? 'Customer' : 'Supplier');
      const inv = data.invoiceNumber || '-';

      alerts.push({ key: `${col}_${d.id}`, isSale, party, invoice: inv, amount: due, stage, daysLate });

      const doneKey = `${col}_${d.id}_${stage}_${today}`;
      if (done.has(doneKey)) return;
      done.add(doneKey);

      const dayText = `${daysLate} day${daysLate === 1 ? '' : 's'}`;
      const title = isSale
        ? { before: 'Payment due tomorrow', today: 'Payment due today', late: `Payment overdue by ${dayText}` }[stage]
        : { before: 'Supplier payment due tomorrow', today: 'Supplier payment due today', late: `Supplier payment overdue by ${dayText}` }[stage];

      const when = { before: 'is due tomorrow', today: 'is due today', late: `is overdue by ${dayText}` }[stage];
      const message = isSale
        ? `${party} · ${inr(due)} on ${inv} ${when}. Follow up to collect it.`
        : `You need to pay ${party} ${inr(due)} (${inv}) — it ${when}.`;

      notify({
        type: 'DUE_REMINDER',
        category: 'due',
        severity: stage === 'late' ? 'danger' : 'warning',
        title,
        message,
        // Same id every day for a bill and stage, so it updates in place instead of piling up
        dedupeKey: `${col}_${d.id}_${stage}`,
      });
    });
  }

  alerts.sort((a, b) => b.daysLate - a.daysLate);

  safeSetJSON(notifiedKey, { day: today, keys: Array.from(done) });
  safeSetJSON(cacheKey, alerts);
  safeSetJSON(lastKey, Date.now()); // only after both queries worked, so a failure retries next open
  return alerts;
};