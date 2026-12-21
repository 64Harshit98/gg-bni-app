// Small pieces shared by the super admin Saathi pages.
import type { ReactNode } from 'react';
import { useAuth } from '../../../context/auth-context';
import { isSuperAdmin } from '../../../constants/superAdmin';
import { LINE_STATUS, LINE_TYPE_LABEL, PAYOUT_STATUS, planText, type Line, type LineStatus, type PayoutStatus } from '../../../lib/saathi/money';
import { money } from '../../../lib/crm/format';
import { ErrorState, cx } from '../../Crm/ui';

export const day = (d: Date | null) => (d ? d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

export function PageHead({ title, note, children }: { title: string; note: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="mr-auto min-w-0">
        <h1 className="text-xl font-semibold text-slate-900">{title}</h1>
        <p className="text-sm text-slate-500">{note}</p>
      </div>
      {children}
    </div>
  );
}

/** Super admins only (not CRM admins or callers). */
export function SuperOnly({ children }: { children: ReactNode }) {
  const { currentUser } = useAuth();
  if (!currentUser || !isSuperAdmin(currentUser.uid)) return <ErrorState text="Only Sellar super admins can open the Saathi money pages." />;
  return <>{children}</>;
}

export const Chip = ({ cls, children }: { cls: string; children: ReactNode }) => (
  <span className={cx('inline-flex h-6 items-center whitespace-nowrap rounded-sm px-2 text-xs font-medium', cls)}>{children}</span>
);

export const LineChip = ({ s }: { s: LineStatus }) => <Chip cls={LINE_STATUS[s]?.cls || 'bg-slate-100 text-slate-700'}>{LINE_STATUS[s]?.label || s}</Chip>;
export const PayoutChip = ({ s }: { s: PayoutStatus }) => <Chip cls={PAYOUT_STATUS[s]?.cls || 'bg-slate-100 text-slate-700'}>{PAYOUT_STATUS[s]?.label || s}</Chip>;

export const KYC_CHIP: Record<string, { label: string; cls: string }> = {
  none: { label: 'No KYC', cls: 'bg-slate-100 text-slate-600' },
  submitted: { label: 'KYC to check', cls: 'bg-amber-50 text-amber-800' },
  verified: { label: 'KYC checked', cls: 'bg-green-50 text-green-800' },
  rejected: { label: 'KYC sent back', cls: 'bg-red-50 text-red-700' },
};

export const STATUS_CHIP: Record<string, string> = {
  active: 'bg-green-50 text-green-800', dormant: 'bg-amber-50 text-amber-800', locked: 'bg-red-50 text-red-700', removed: 'bg-slate-200 text-slate-600',
};

/** Ledger lines as a compact table, for the partner and shop panels. */
export function LedgerTable({ lines, showPartner }: { lines: Line[]; showPartner?: (agentId: string) => string }) {
  if (!lines.length) return <p className="py-3 text-sm text-slate-500">No ledger lines.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead className="text-left text-slate-500">
          <tr>
            <th scope="col" className="py-1.5 pr-2 font-medium">Date</th>
            {showPartner && <th scope="col" className="py-1.5 pr-2 font-medium">Partner</th>}
            <th scope="col" className="py-1.5 pr-2 font-medium">Shop</th>
            <th scope="col" className="py-1.5 pr-2 font-medium">For</th>
            <th scope="col" className="py-1.5 pr-2 text-right font-medium">Amount</th>
            <th scope="col" className="py-1.5 font-medium">Status</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {[...lines].sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0)).map((l) => (
            <tr key={l.id} title={l.note || undefined}>
              <td className="whitespace-nowrap py-1.5 pr-2 tabular-nums text-slate-600">{day(l.createdAt)}</td>
              {showPartner && <td className="max-w-[120px] truncate py-1.5 pr-2 text-slate-700">{showPartner(l.agentId)}</td>}
              <td className="max-w-[140px] truncate py-1.5 pr-2 text-slate-900">{l.companyName || 'Sellar'}</td>
              <td className="py-1.5 pr-2 text-slate-600">
                {LINE_TYPE_LABEL[l.type] || l.type}{l.portion === 'bonus' ? ' (25%)' : l.portion === 'main' ? ' (75%)' : ''}
                {l.plan && <span className="text-slate-400">, {planText(l.plan, l.term)}</span>}
              </td>
              <td className={cx('whitespace-nowrap py-1.5 pr-2 text-right font-semibold tabular-nums', l.amount < 0 ? 'text-red-700' : 'text-slate-900')}>{money(l.amount)}</td>
              <td className="py-1.5"><LineChip s={l.status} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export const thCls = 'px-3 py-2 text-left text-xs font-semibold text-slate-600';
export const tdCls = 'px-3 py-2.5';
