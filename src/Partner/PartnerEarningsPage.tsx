// Partner Earnings: the amounts, this month's line, every ledger line, payouts
// (with GST, TDS and UTR) and the GST invoice upload. Read-only apart from Withdraw.
import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarClock, FileUp, Gift, History, Lock, ReceiptIndianRupee, Wallet, WalletCards } from 'lucide-react';
import { ROUTES } from '../constants/routes.constants';
import { money } from '../lib/crm/format';
import { attachGstInvoice } from '../lib/saathi/api';
import {
  LINE_STATUS, LINE_TYPE_LABEL, PAYOUT_STATUS, methodText, planText, type Line, type LineStatus, type PayoutRec,
} from '../lib/saathi/money';
import { uploadPartnerFile } from '../lib/saathi/upload';
import { StatTile } from '../Pages/Crm/charts';
import { Btn, EmptyState, ErrorState, Segmented, SkeletonRows, cx, useToast } from '../Pages/Crm/ui';
import { usePartnerOutlet } from './partnerData';
import { WithdrawButton } from './WalletParts';

const day = (d: Date | null) => (d ? d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

type Filter = 'all' | 'available' | 'pending' | 'bonus_due' | 'locked' | 'paid';
const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: 'All' }, { key: 'available', label: 'Available' }, { key: 'pending', label: 'This week' },
  { key: 'bonus_due', label: 'Renewal bonus' }, { key: 'locked', label: 'Locked' }, { key: 'paid', label: 'Paid' },
];
const matches = (f: Filter, s: LineStatus) => f === 'all' || s === f || (f === 'paid' && s === 'processing');

/** What the line is for, in words: "New shop, 75% now" or "Renewal bonus, 25%". */
function forText(l: Line) {
  const t = LINE_TYPE_LABEL[l.type] || l.type;
  if (l.portion === 'main') return `${t}, paid now`;
  if (l.portion === 'bonus') return l.bonusCondition === 'shopActive' ? `${t}, after 12 months` : `${t}, on renewal`;
  return t;
}

/** When a line becomes money, as partners read it. */
function whenText(l: Line) {
  if (l.status === 'pending' && l.availableAt) return `Available ${day(l.availableAt)}`;
  if (l.status === 'bonus_due' && l.bonusDueAt) {
    return l.bonusCondition === 'shopActive' ? `If the shop is active on ${day(l.bonusDueAt)}` : `If the shop renews by ${day(l.bonusDueAt)}`;
  }
  return LINE_STATUS[l.status]?.hint || '';
}

export default function PartnerEarningsPage() {
  const { uid, wallet } = usePartnerOutlet();
  const toast = useToast();
  const [filter, setFilter] = useState<Filter>('all');
  const a = wallet.agent;
  const b = a?.balances;
  const lines = useMemo(() => wallet.lines.filter((l) => matches(filter, l.status)), [wallet.lines, filter]);
  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: wallet.lines.length, available: 0, pending: 0, bonus_due: 0, locked: 0, paid: 0 };
    for (const l of wallet.lines) for (const f of FILTERS) if (f.key !== 'all' && matches(f.key, l.status)) c[f.key]++;
    return c;
  }, [wallet.lines]);
  const needsInvoice = wallet.payouts.filter((p) => p.status === 'awaiting_invoice');

  if (wallet.loading) return <div className="mx-auto w-full max-w-5xl p-4 md:p-8"><SkeletonRows rows={5} /></div>;
  if (wallet.error) return <ErrorState text={wallet.error} onRetry={() => window.location.reload()} />;

  return (
    <div className="mx-auto w-full max-w-5xl space-y-4 p-4 md:p-8">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-xl font-semibold text-slate-900">Earnings</h1>
        <WithdrawButton wallet={wallet} toast={toast.show} />
      </div>
      {wallet.block && !wallet.openPayout && (
        <p className="rounded-sm border border-line bg-white px-3 py-2 text-sm text-slate-700">
          {wallet.block}{' '}
          {(a?.kyc.status !== 'verified' || !a?.payoutMethod) && <Link to={ROUTES.PARTNER_ACCOUNT} className="font-medium text-blue-700 hover:underline">Open Account</Link>}
        </p>
      )}

      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <StatTile tone="blue" icon={Wallet} label="Available" value={money(b?.available || 0)} hint="You can withdraw this now" />
        <StatTile tone="amber" icon={CalendarClock} label="This week" value={money(b?.pending || 0)} hint="Ready after Friday" />
        <StatTile tone="violet" icon={Gift} label="Renewal bonus" value={money(b?.bonusDue || 0)} hint="Due when your shops renew" />
        <StatTile tone="emerald" icon={WalletCards} label="Paid so far" value={money(b?.paidTotal || 0)} hint={`${money(b?.lifetime || 0)} earned in all`} />
      </div>
      {(b?.locked || 0) > 0 && (
        <div className="flex items-start gap-3 rounded-sm border border-line bg-white p-3 text-sm text-slate-700 shadow-card">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-sm bg-slate-700 text-white"><Lock size={16} aria-hidden /></span>
          <p>
            <span className="font-semibold tabular-nums text-slate-900">{money(b!.locked)} locked.</span>{' '}
            Renewal money waits while you had no own paid sale the month before. Your next sale unlocks it; after 6 months it lapses.
          </p>
        </div>
      )}

      <section aria-label="This month's line" className="rounded-sm border border-line bg-white p-4 shadow-card">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <h2 className="text-sm font-semibold text-slate-900">This month's line</h2>
          <p className="ml-auto text-sm tabular-nums text-slate-700">
            <span className="font-semibold text-slate-900">{money(Math.min(wallet.line.used, wallet.line.amount))}</span> of {money(wallet.line.amount)} done
          </p>
        </div>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-sunken" role="progressbar" aria-label="This month's line"
          aria-valuemin={0} aria-valuemax={wallet.line.amount} aria-valuenow={Math.min(wallet.line.used, wallet.line.amount)}>
          <div className="h-full rounded-full bg-blue-600" style={{ width: `${Math.min(1, wallet.line.used / (wallet.line.amount || 1)) * 100}%` }} />
        </div>
        <p className="mt-2 text-xs text-slate-600">
          New 1-year POS, Catalogue and Enterprise sales count here. Up to the line you earn 50%; past it, the price minus ₹500.
          3-year plans, Calci, offers and add-ons are paid outside the line. 75% is paid now, 25% when the shop renews.
        </p>
      </section>

      {needsInvoice.map((p) => <InvoiceCard key={p.id} p={p} uid={uid} toast={toast.show} />)}

      <section aria-label="Earnings" className="overflow-hidden rounded-sm border border-line bg-white shadow-card">
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
          <h2 className="mr-auto text-sm font-semibold text-slate-900">Every commission</h2>
          <div className="-mx-1 max-w-full overflow-x-auto px-1">
            <Segmented label="Show" value={filter} onChange={setFilter}
              options={FILTERS.map((f) => ({ key: f.key, label: counts[f.key] ? `${f.label} ${counts[f.key]}` : f.label }))} />
          </div>
        </div>
        {!wallet.lines.length ? (
          <EmptyState icon={ReceiptIndianRupee} title="No earnings yet" body="When a shop you brought pays for Sellar, your commission shows here the same day." />
        ) : !lines.length ? (
          <p className="px-4 py-8 text-center text-sm text-slate-500">Nothing here. Pick another filter.</p>
        ) : (
          <>
            <ul className="divide-y divide-line md:hidden">
              {lines.map((l) => (
                <li key={l.id} className="flex items-start gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-slate-900">{l.companyName || LINE_TYPE_LABEL[l.type]}</p>
                    <p className="truncate text-xs text-slate-600">{[forText(l), planText(l.plan, l.term)].filter(Boolean).join(', ')}</p>
                    <p className="text-xs text-slate-500">{day(l.createdAt)}. {whenText(l)}</p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className={cx('text-sm font-semibold tabular-nums', l.amount < 0 ? 'text-red-700' : 'text-slate-900')}>{money(l.amount)}</p>
                    <StatusChip s={l.status} />
                  </div>
                </li>
              ))}
            </ul>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-sm">
                <thead className="bg-sunken text-left text-xs font-semibold text-slate-600">
                  <tr>
                    <th scope="col" className="px-4 py-2">Date</th>
                    <th scope="col" className="px-4 py-2">Shop</th>
                    <th scope="col" className="px-4 py-2">Plan</th>
                    <th scope="col" className="px-4 py-2">For</th>
                    <th scope="col" className="px-4 py-2 text-right">Amount</th>
                    <th scope="col" className="px-4 py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {lines.map((l) => (
                    <tr key={l.id} title={l.note || undefined}>
                      <td className="whitespace-nowrap px-4 py-2.5 tabular-nums text-slate-600">{day(l.createdAt)}</td>
                      <td className="max-w-[200px] truncate px-4 py-2.5 font-medium text-slate-900">{l.companyName || 'Sellar'}</td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-slate-600">{planText(l.plan, l.term)}</td>
                      <td className="px-4 py-2.5 text-slate-600">{forText(l)}</td>
                      <td className={cx('whitespace-nowrap px-4 py-2.5 text-right font-semibold tabular-nums', l.amount < 0 ? 'text-red-700' : 'text-slate-900')}>{money(l.amount)}</td>
                      <td className="px-4 py-2.5">
                        <StatusChip s={l.status} />
                        <p className="mt-0.5 text-xs text-slate-500">{whenText(l)}</p>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      <section aria-label="Payouts" className="overflow-hidden rounded-sm border border-line bg-white shadow-card">
        <div className="flex flex-wrap items-baseline gap-2 border-b border-line px-4 py-3">
          <h2 className="flex-1 text-sm font-semibold text-slate-900">Payouts</h2>
          <p className="text-sm tabular-nums text-slate-500">{money(b?.paidTotal || 0)} paid</p>
        </div>
        {!wallet.payouts.length ? (
          <EmptyState icon={Wallet} title="No payouts yet" body="Withdraw once you have ₹500 available. Payouts go out every Friday, each with its UTR number." />
        ) : (
          <>
          <ul className="divide-y divide-line md:hidden">
            {wallet.payouts.map((p) => (
              <li key={p.id} className="flex items-start gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium tabular-nums text-slate-900">You get {money(p.net)}</p>
                  <p className="truncate text-xs tabular-nums text-slate-600">
                    {[`Earnings ${money(p.gross)}`, p.gst ? `GST +${money(p.gst)}` : '', p.tds ? `TDS −${money(p.tds)}` : ''].filter(Boolean).join(', ')}
                  </p>
                  <p className="truncate text-xs text-slate-500">
                    {day(p.requestedAt)}{p.auto ? ' (auto)' : ''}. {p.utr ? <span className="font-mono">UTR {p.utr}</span> : 'Not sent yet'}
                  </p>
                  {p.status === 'rejected' && p.note && <p className="mt-0.5 text-xs text-red-700">{p.note}</p>}
                  {!p.gstClaimable && <p className="mt-0.5 text-xs text-slate-500">GST taken back</p>}
                </div>
                <span className={cx('inline-flex h-6 shrink-0 items-center rounded-sm px-2 text-xs font-medium', PAYOUT_STATUS[p.status]?.cls)}>{PAYOUT_STATUS[p.status]?.label || p.status}</span>
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[680px] text-sm">
              <thead className="bg-sunken text-left text-xs font-semibold text-slate-600">
                <tr>
                  <th scope="col" className="px-4 py-2">Asked on</th>
                  <th scope="col" className="px-4 py-2 text-right">Earnings</th>
                  <th scope="col" className="px-4 py-2 text-right">GST</th>
                  <th scope="col" className="px-4 py-2 text-right">TDS</th>
                  <th scope="col" className="px-4 py-2 text-right">You get</th>
                  <th scope="col" className="px-4 py-2">Sent to</th>
                  <th scope="col" className="px-4 py-2">UTR</th>
                  <th scope="col" className="px-4 py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {wallet.payouts.map((p) => (
                  <tr key={p.id}>
                    <td className="whitespace-nowrap px-4 py-2.5 tabular-nums text-slate-600">{day(p.requestedAt)}{p.auto && <span className="ml-1 text-xs text-slate-500">(auto)</span>}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-slate-900">{money(p.gross)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-slate-600">{p.gst ? `+${money(p.gst)}` : '₹0'}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-slate-600">{p.tds ? `−${money(p.tds)}` : '₹0'}</td>
                    <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-slate-900">{money(p.net)}</td>
                    <td className="max-w-[180px] truncate px-4 py-2.5 font-mono text-xs text-slate-700">{methodText(p.method)}</td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-700">{p.utr || <span className="font-sans text-slate-500">Not sent yet</span>}</td>
                    <td className="px-4 py-2.5">
                      <span className={cx('inline-flex h-6 items-center rounded-sm px-2 text-xs font-medium', PAYOUT_STATUS[p.status]?.cls)}>{PAYOUT_STATUS[p.status]?.label || p.status}</span>
                      {p.status === 'rejected' && p.note && <p className="mt-0.5 max-w-[220px] text-xs text-red-700">{p.note}</p>}
                      {!p.gstClaimable && <p className="mt-0.5 text-xs text-slate-500">GST taken back</p>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </>
        )}
      </section>

      {(wallet.oldCommissions.length > 0 || wallet.oldPayouts.length > 0) && (
        <details className="rounded-sm border border-line bg-white shadow-card">
          <summary className="flex cursor-pointer items-center gap-2 px-4 py-3 text-sm font-semibold text-slate-900">
            <History size={16} aria-hidden />Earnings before Sellar Saathi
          </summary>
          <div className="space-y-3 border-t border-line px-4 py-3 text-sm">
            <p className="text-xs text-slate-600">Your unpaid balance from the old system moved over as "Balance before Saathi" above. This is the history only.</p>
            {wallet.oldCommissions.length > 0 && (
              <ul className="divide-y divide-line">
                {wallet.oldCommissions.map((c) => (
                  <li key={c.id} className="flex items-center gap-3 py-2">
                    <span className="w-24 shrink-0 tabular-nums text-slate-600">{day(c.date)}</span>
                    <span className="min-w-0 flex-1 truncate text-slate-900">{c.companyName} <span className="text-slate-500">({c.type})</span></span>
                    <span className="font-semibold tabular-nums text-slate-900">{money(c.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
            {wallet.oldPayouts.length > 0 && (
              <ul className="divide-y divide-line">
                {wallet.oldPayouts.map((p) => (
                  <li key={p.id} className="flex items-center gap-3 py-2">
                    <span className="w-24 shrink-0 tabular-nums text-slate-600">{day(p.date)}</span>
                    <span className="min-w-0 flex-1 truncate text-slate-700">Payout to <span className="font-mono text-xs">{p.upiId}</span>{p.utr ? `, UTR ${p.utr}` : ''}</span>
                    <span className="font-semibold tabular-nums text-slate-900">{money(p.amount)}</span>
                    <span className="w-16 text-right text-xs text-slate-500">{p.status === 'paid' ? 'Paid' : p.status}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </details>
      )}
      {toast.node}
    </div>
  );
}

function StatusChip({ s }: { s: LineStatus }) {
  const m = LINE_STATUS[s];
  return <span className={cx('inline-flex h-6 items-center rounded-sm px-2 text-xs font-medium', m?.cls || 'bg-slate-100 text-slate-700')}>{m?.label || s}</span>;
}

/** GST-registered partners upload a tax invoice for each payout before Sellar sends it. */
function InvoiceCard({ p, uid, toast }: { p: PayoutRec; uid: string; toast: (t: string, tone?: 'ok' | 'err') => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const pick = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true); setErr('');
    try {
      const path = await uploadPartnerFile('partnerInvoices', uid, `payout-${p.id}`, f);
      await attachGstInvoice(p.id, path);
      toast('Invoice uploaded. Sellar sends this payout on Friday.');
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
    if (input.current) input.current.value = '';
  };
  return (
    <section aria-label="GST invoice needed" className="rounded-sm border border-t-4 border-line border-t-amber-500 bg-amber-50 p-4 shadow-card">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1 text-sm text-slate-800">
          <p className="font-semibold text-slate-900">Upload your GST invoice for {money(p.net)}</p>
          <p className="mt-0.5">
            Bill Sellar {money(p.gross)} plus 18% GST of {money(p.gst)}. Sellar sends the payout once the invoice is here.
          </p>
        </div>
        <input ref={input} type="file" accept="image/*,application/pdf" className="sr-only" id={`inv-${p.id}`}
          onChange={(e) => void pick(e.target.files?.[0])} />
        <Btn kind="primary" disabled={busy} onClick={() => input.current?.click()}>
          <FileUp size={16} aria-hidden />{busy ? 'Uploading…' : 'Upload invoice'}
        </Btn>
      </div>
      {err && <p role="alert" className="mt-2 text-sm text-red-700">{err}</p>}
    </section>
  );
}
