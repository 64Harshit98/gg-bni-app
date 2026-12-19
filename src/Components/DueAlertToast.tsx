import React from 'react';
import { X, Clock } from 'lucide-react';
import { inr } from '../lib/notify';
import type { DueAlert } from '../lib/dueReminders';

interface Props {
  alerts: DueAlert[];
  onClose: () => void;
}

const MAX_SHOWN = 5;

const label = (a: DueAlert) =>
  a.stage === 'late'
    ? `Overdue by ${a.daysLate} day${a.daysLate === 1 ? '' : 's'}`
    : a.stage === 'today' ? 'Due today' : 'Due tomorrow';

export const DueAlertToast: React.FC<Props> = ({ alerts, onClose }) => {
  if (alerts.length === 0) return null;
  const overdue = alerts.filter((a) => a.stage === 'late').length;
  const shown = alerts.slice(0, MAX_SHOWN);
  const more = alerts.length - shown.length;

  return (
    <div
      role="alert"
      className="fixed right-3 top-3 z-[9998] w-[calc(100vw-1.5rem)] max-w-sm rounded-md border border-red-200 bg-white shadow-xl"
    >
      <div className="flex items-start gap-2.5 border-b border-red-100 bg-red-50 px-3.5 py-3 rounded-t-md">
        <span className="mt-0.5 text-red-600"><Clock size={18} /></span>
        <div className="min-w-0 flex-1">
          <b className="block text-sm text-gray-900">Payments need attention</b>
          <span className="text-xs text-gray-600">
            {overdue > 0 ? `${overdue} overdue · ` : ''}{alerts.length} total
          </span>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-gray-500 hover:bg-red-100">
          <X size={16} />
        </button>
      </div>

      <ul className="m-0 max-h-72 list-none overflow-y-auto p-0">
        {shown.map((a) => (
          <li key={a.key} className="flex items-center justify-between gap-3 border-b border-gray-100 px-3.5 py-2.5 last:border-b-0">
            <div className="min-w-0">
              <div className="truncate text-sm font-medium text-gray-900">{a.party}</div>
              <div className={`text-xs ${a.stage === 'late' ? 'font-semibold text-red-600' : 'text-amber-700'}`}>
                {label(a)} · {a.invoice}
              </div>
            </div>
            <div className="text-right">
              <b className="block text-sm tabular-nums text-gray-900">{inr(a.amount)}</b>
              <span className="text-[11px] text-gray-500">{a.isSale ? 'to collect' : 'to pay'}</span>
            </div>
          </li>
        ))}
      </ul>
      {more > 0 && <div className="px-3.5 py-2 text-xs text-gray-500">+ {more} more in notifications</div>}
    </div>
  );
};