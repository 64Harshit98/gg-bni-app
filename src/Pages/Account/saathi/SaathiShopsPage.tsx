// Super admin: shop ownership and sales. Change a shop's owner (logged, with a reason),
// mark offer shops, record payments made outside the app and paid add-ons, and refund
// (reverse) a sale. In-app upgrades are never entered by hand.
import { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Search, Store, Undo2, X } from 'lucide-react';
import { money } from '../../../lib/crm/format';
import { usePartners, useRecentSales, useSalesFor, type AdminSale } from '../../../lib/saathi/admin';
import {
  changeShopOwner, getPrices, markShopPaid, recordAddon, reverseSale, runJob, setOfferShop, type AdminAddon, type PlanPrices,
} from '../../../lib/saathi/api';
import { PLAN_IDS, PLAN_NAME, shopPlanText, type PlanId, type Term } from '../../../lib/saathi/money';
import { invalidateAdminCache, loadCompanies, type AdminCompany } from '../superAdmin/data';
import { Btn, ConfirmDialog, EmptyState, ErrorState, Segmented, SidePanel, SkeletonRows, cx, inputCls, labelCls, useToast } from '../../Crm/ui';
import { Chip, PageHead, SuperOnly, day, tdCls, thCls } from './parts';

type View = 'partner' | 'offer' | 'all' | 'sales';
type Toast = (t: string, tone?: 'ok' | 'err') => void;

export default function SaathiShopsPage() {
  return <SuperOnly><Shops /></SuperOnly>;
}

function Shops() {
  const [companies, setCompanies] = useState<AdminCompany[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>('partner');
  const [q, setQ] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [prices, setPrices] = useState<PlanPrices | null>(null);
  const toast = useToast();

  const reload = (force = false) => {
    if (force) invalidateAdminCache('companies');
    loadCompanies(force).then(setCompanies).catch((e) => { console.error(e); setError("Couldn't load shops. Try again."); });
  };
  useEffect(() => { reload(); getPrices().then((r) => setPrices(r.prices)).catch(() => undefined); }, []);

  const list = useMemo(() => {
    if (!companies) return [];
    const t = q.trim().toLowerCase();
    return companies
      .filter((c) => !c.isTestAccount)
      .filter((c) => view === 'all' || view === 'sales' || (view === 'partner' && c.saathi.ownerType === 'agent')
        || (view === 'offer' && c.saathi.isOfferShop))
      .filter((c) => !t || [c.name, c.phone, c.ownerName, c.email, c.saathi.agentName, c.id].some((v) => (v || '').toLowerCase().includes(t)))
      .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0))
      .slice(0, 300);
  }, [companies, view, q]);
  const open = companies?.find((c) => c.id === openId) || null;

  return (
    <div className="mx-auto max-w-7xl space-y-4 p-4 md:p-8">
      <PageHead title="Shops and ownership" note="Who owns each shop, payments made outside the app, add-ons and refunds.">
        <Btn size="sm" onClick={() => reload(true)}><RefreshCw size={14} aria-hidden />Refresh</Btn>
      </PageHead>
      <div className="flex flex-wrap items-center gap-2">
        <div className="max-w-full overflow-x-auto">
          <Segmented label="Show" value={view} onChange={setView} options={[
            { key: 'partner', label: 'Partner shops' }, { key: 'offer', label: 'Offer shops' },
            { key: 'all', label: 'All shops' }, { key: 'sales', label: 'Recent sales' },
          ]} />
        </div>
        {view !== 'sales' && (
          <label className="relative ml-auto w-full sm:w-72">
            <span className="sr-only">Search shops</span>
            <Search size={16} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden />
            <input type="search" name="shop-search" autoComplete="off" className={cx(inputCls, 'pl-8')} placeholder="Shop, phone, owner or partner…" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
        )}
      </div>

      {view === 'sales' ? <RecentSales toast={toast.show} onOpenShop={setOpenId} /> : error ? <ErrorState text={error} onRetry={() => reload(true)} /> : !companies ? <SkeletonRows rows={8} /> : (
        <section aria-label="Shops" className="overflow-hidden rounded-sm border border-line bg-white shadow-card">
          {!list.length ? <EmptyState icon={Store} title="No shops here" body="Try another filter or search." /> : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] text-sm">
                <thead className="bg-sunken">
                  <tr>
                    <th scope="col" className={thCls}>Shop</th>
                    <th scope="col" className={thCls}>Plan</th>
                    <th scope="col" className={thCls}>Paid</th>
                    <th scope="col" className={thCls}>Owner</th>
                    <th scope="col" className={thCls}>Expires</th>
                    <th scope="col" className={thCls}>Signed up</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {list.map((c) => (
                    <tr key={c.id} className="cursor-pointer hover:bg-sunken/60" onClick={() => setOpenId(c.id)}>
                      <td className={tdCls}>
                        <button type="button" className="block max-w-[240px] text-left" onClick={(e) => { e.stopPropagation(); setOpenId(c.id); }}>
                          <span className="block truncate font-medium text-slate-900">{c.name}</span>
                          <span className="block truncate text-xs text-slate-500">{[c.ownerName, c.phone].filter(Boolean).join(', ')}</span>
                        </button>
                      </td>
                      <td className={cx(tdCls, 'whitespace-nowrap')}>{shopPlanText(c.pack, c.saathi.planTerm)}{c.saathi.isOfferShop && <span className="ml-1 text-xs text-violet-700">(offer)</span>}</td>
                      <td className={tdCls}>{paidChip(c)}</td>
                      <td className={cx(tdCls, 'max-w-[180px] truncate')}>{c.saathi.ownerType === 'agent' ? c.saathi.agentName || 'Partner' : c.saathi.ownerType === 'sellar' ? 'Sellar' : <span className="text-slate-400">Not set</span>}</td>
                      <td className={cx(tdCls, 'whitespace-nowrap tabular-nums text-slate-600')}>{day(c.expiry)}</td>
                      <td className={cx(tdCls, 'whitespace-nowrap tabular-nums text-slate-600')}>{day(c.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {list.length === 300 && <p className="border-t border-line px-3 py-2 text-xs text-slate-500">Showing the newest 300. Search to find others.</p>}
        </section>
      )}

      <SidePanel open={!!openId} onClose={() => setOpenId(null)} label="Shop" width={560}>
        {openId && <ShopPanel companyId={openId} c={open} prices={prices} toast={toast.show} onClose={() => setOpenId(null)} onChanged={() => reload(true)} />}
      </SidePanel>
      {toast.node}
    </div>
  );
}

function paidChip(c: AdminCompany) {
  const paid = c.saathi.hasPaid === true || (!c.isTrial && c.pack !== 'enterprise_lite' && c.saathi.hasPaid !== false);
  if (paid) return <Chip cls="bg-green-50 text-green-800">Paid</Chip>;
  if (c.saathi.everPaid) return <Chip cls="bg-amber-50 text-amber-800">Lapsed</Chip>;
  return <Chip cls="bg-slate-100 text-slate-600">{c.pack === 'enterprise_lite' ? 'Free plan' : 'Trial'}</Chip>;
}

function ShopPanel({ companyId, c, prices, toast, onClose, onChanged }: {
  companyId: string; c: AdminCompany | null; prices: PlanPrices | null; toast: Toast; onClose: () => void; onChanged: () => void;
}) {
  const sales = useSalesFor(companyId);
  const partners = usePartners();
  const [busy, setBusy] = useState(false);
  // Change owner
  const [to, setTo] = useState<'sellar' | 'agent'>('agent');
  const [agentId, setAgentId] = useState('');
  const [reason, setReason] = useState('');
  // Mark paid
  const [plan, setPlan] = useState<PlanId>('pos_pro');
  const [term, setTerm] = useState<Term>('1y');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  // Add-on
  const [addon, setAddon] = useState<AdminAddon>('inventory');
  const [waPack, setWaPack] = useState('official_10k');
  const [addonAmount, setAddonAmount] = useState('');
  const [reverse, setReverse] = useState<AdminSale | null>(null);

  useEffect(() => { if (prices) setAmount(String(prices[term][plan])); }, [prices, plan, term]);
  const activePartners = useMemo(() => partners.data.filter((p) => p.status === 'active' || p.status === 'dormant').sort((a, b) => a.name.localeCompare(b.name)), [partners.data]);

  const act = async (fn: () => Promise<unknown>, ok: string, after?: () => void) => {
    setBusy(true);
    try { await fn(); toast(ok); after?.(); onChanged(); } catch (e) { toast((e as Error).message, 'err'); }
    setBusy(false);
  };

  return (
    <>
      <header className="flex items-start gap-3 border-b border-line px-5 py-4">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-semibold text-slate-900">{c?.name || companyId}</h2>
          <p className="text-xs text-slate-500">{c ? [shopPlanText(c.pack, c.saathi.planTerm), c.phone, `expires ${day(c.expiry)}`].filter(Boolean).join(', ') : ''}</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="rounded-sm p-1.5 text-slate-500 hover:bg-sunken"><X size={18} /></button>
      </header>
      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-4 text-sm">
        {c && (
          <section aria-label="Owner" className="space-y-2">
            <h3 className="text-sm font-semibold text-slate-900">Owner</h3>
            <p className="text-slate-700">
              {c.saathi.ownerType === 'agent' ? <>Partner: <b>{c.saathi.agentName}</b></> : c.saathi.ownerType === 'sellar' ? 'Sellar' : 'Not set yet'}
            </p>
            <div className="grid grid-cols-[120px_1fr] gap-2">
              <select aria-label="Move to" className={cx(inputCls, 'bg-white text-slate-900')} value={to} onChange={(e) => setTo(e.target.value as 'sellar' | 'agent')}>
                <option value="agent">A partner</option><option value="sellar">Sellar</option>
              </select>
              {to === 'agent' ? (
                <select aria-label="Partner" className={cx(inputCls, 'bg-white text-slate-900')} value={agentId} onChange={(e) => setAgentId(e.target.value)}>
                  <option value="">Pick a partner…</option>
                  {activePartners.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.code}{p.city ? `, ${p.city}` : ''})</option>)}
                </select>
              ) : <span />}
            </div>
            <input aria-label="Reason" name="owner-reason" autoComplete="off" className={inputCls} placeholder="Why: shop says partner Ravi brought them…" value={reason} onChange={(e) => setReason(e.target.value)} />
            <Btn size="sm" kind="primary" disabled={busy || !reason.trim() || (to === 'agent' && !agentId)}
              onClick={() => act(() => changeShopOwner({ companyId, to, agentId: to === 'agent' ? agentId : undefined, reason: reason.trim() }), 'Owner changed and logged', () => setReason(''))}>
              Change owner
            </Btn>
            <label className="flex items-center gap-2 pt-1">
              <input type="checkbox" className="h-4 w-4 accent-blue-600" checked={c.saathi.isOfferShop} disabled={busy}
                onChange={(e) => act(() => setOfferShop(companyId, e.target.checked), e.target.checked ? 'Marked as an offer shop' : 'No longer an offer shop')} />
              <span>Offer shop (₹999 or ₹1,499 paid by 31 Dec): partner gets 50%, outside the line</span>
            </label>
          </section>
        )}

        <section aria-label="Mark paid" className="space-y-2">
          <h3 className="text-sm font-semibold text-slate-900">Record a payment made outside the app</h3>
          <p className="text-xs text-slate-500">New plan or renewal only. Extends the plan and pays the partner like a gateway payment. Upgrades happen in the app.</p>
          <div className="grid grid-cols-3 gap-2">
            <div>
              <label htmlFor="mp-plan" className={labelCls}>Plan</label>
              <select id="mp-plan" className={cx(inputCls, 'bg-white text-slate-900')} value={plan} onChange={(e) => setPlan(e.target.value as PlanId)}>
                {PLAN_IDS.map((id) => <option key={id} value={id}>{PLAN_NAME[id]}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="mp-term" className={labelCls}>Length</label>
              <select id="mp-term" className={cx(inputCls, 'bg-white text-slate-900')} value={term} onChange={(e) => setTerm(e.target.value as Term)}>
                <option value="1y">1 year</option><option value="3y">3 years</option>
              </select>
            </div>
            <div>
              <label htmlFor="mp-amount" className={labelCls}>Paid, before GST</label>
              <input id="mp-amount" name="amount" inputMode="decimal" className={cx(inputCls, 'tabular-nums')} value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} />
            </div>
          </div>
          <input aria-label="Note" name="paid-note" autoComplete="off" className={inputCls} placeholder="UPI ref 4192… or cash at office…" value={note} onChange={(e) => setNote(e.target.value)} />
          <Btn size="sm" kind="primary" disabled={busy || !(Number(amount) > 0)}
            onClick={() => act(() => markShopPaid({ companyId, planId: term === '3y' ? `${plan}:3y` : plan, amount: Number(amount), note: note.trim() || undefined }), 'Payment recorded and plan extended', () => setNote(''))}>
            Record payment
          </Btn>
        </section>

        <section aria-label="Add-on" className="space-y-2">
          <h3 className="text-sm font-semibold text-slate-900">Record a paid add-on</h3>
          <div className="grid grid-cols-[1fr_140px_auto] items-start gap-2 [&>button]:mt-5">
            <div>
              <label htmlFor="ad-kind" className={labelCls}>Add-on</label>
              <select id="ad-kind" className={cx(inputCls, 'bg-white text-slate-900')} value={addon} onChange={(e) => setAddon(e.target.value as AdminAddon)}>
                <option value="inventory">Inventory setup (75% to partner)</option><option value="design">Design (25% to partner)</option>
                <option value="whatsapp_official">WhatsApp on own number</option>
              </select>
              {addon === 'whatsapp_official' && (
                <select aria-label="WhatsApp pack" className={cx(inputCls, 'mt-2 bg-white text-slate-900')} value={waPack} onChange={(e) => setWaPack(e.target.value)}>
                  {WA_PACKS.map((p) => <option key={p.id} value={p.id}>{p.label} (partner gets {money(p.partner)})</option>)}
                </select>
              )}
            </div>
            <div>
              <label htmlFor="ad-amount" className={labelCls}>Paid, before GST</label>
              <input id="ad-amount" name="addon-amount" inputMode="decimal" className={cx(inputCls, 'tabular-nums')} value={addonAmount} onChange={(e) => setAddonAmount(e.target.value.replace(/[^\d.]/g, ''))} placeholder="2000…" />
            </div>
            <Btn kind="primary" disabled={busy || !(Number(addonAmount) > 0)}
              onClick={() => act(() => recordAddon({ companyId, addon, addonPack: addon === 'whatsapp_official' ? waPack : undefined, amount: Number(addonAmount) }), 'Add-on recorded', () => setAddonAmount(''))}>
              Record
            </Btn>
          </div>
        </section>

        <section aria-label="Sales" className="space-y-1">
          <h3 className="text-sm font-semibold text-slate-900">Sales</h3>
          {sales.loading ? <SkeletonRows rows={2} /> : <SalesList sales={sales.data} onReverse={setReverse} toast={toast} />}
        </section>
      </div>
      <ReverseDialog sale={reverse} onClose={() => setReverse(null)} toast={toast} />
    </>
  );
}

function SalesList({ sales, onReverse, toast, onOpenShop }: { sales: AdminSale[]; onReverse: (s: AdminSale) => void; toast: Toast; onOpenShop?: (id: string) => void }) {
  const [busy, setBusy] = useState('');
  if (!sales.length) return <p className="py-2 text-slate-500">No sales.</p>;
  const retry = async (s: AdminSale) => {
    setBusy(s.id);
    try { await runJob('process', { saleId: s.id }); toast('Sale processed'); } catch (e) { toast((e as Error).message, 'err'); }
    setBusy('');
  };
  return (
    <ul className="divide-y divide-line">
      {[...sales].sort((a, b) => (b.paidAt?.getTime() ?? 0) - (a.paidAt?.getTime() ?? 0)).map((s) => (
        <li key={s.id} className="flex flex-wrap items-center gap-2 py-2 text-xs">
          <span className="w-24 tabular-nums text-slate-600">{day(s.paidAt)}</span>
          <span className="min-w-0 flex-1">
            {onOpenShop ? (
              <button type="button" className="block max-w-full truncate text-left font-medium text-blue-700 hover:underline" onClick={() => onOpenShop(s.companyId)}>{s.companyName || s.companyId}</button>
            ) : null}
            <span className="block truncate text-slate-700">
              {s.addon ? `Add-on: ${ADDON_NAME[s.addon] || s.addon.replace(/_/g, ' ')}` : `${saleKind(s)}, ${s.planId ? PLAN_NAME[s.planId as PlanId] || s.planId : ''}${s.term === '3y' ? ', 3 years' : ''}`}, {s.source}
            </span>
          </span>
          <span className="font-semibold tabular-nums">{money(s.base)}</span>
          {s.reversedAt ? <Chip cls="bg-red-50 text-red-700">Refunded</Chip>
            : !s.processedAt ? <Btn size="sm" disabled={busy === s.id} onClick={() => retry(s)}>{busy === s.id ? 'Working…' : 'Process now'}</Btn>
              : <Btn size="sm" kind="danger" onClick={() => onReverse(s)}><Undo2 size={13} aria-hidden />Refund</Btn>}
        </li>
      ))}
    </ul>
  );
}

function RecentSales({ toast, onOpenShop }: { toast: Toast; onOpenShop: (id: string) => void }) {
  const sales = useRecentSales();
  const [reverse, setReverse] = useState<AdminSale | null>(null);
  const waiting = sales.data.filter((s) => !s.processedAt && !s.reversedAt).length;
  return (
    <section aria-label="Recent sales" className="rounded-sm border border-line bg-white p-4 shadow-card">
      {waiting > 0 && <p className="mb-2 rounded-sm bg-amber-50 px-3 py-2 text-sm text-amber-900">{waiting} {waiting === 1 ? 'sale has' : 'sales have'} not been processed. Use Process now, and check the function logs if it fails again.</p>}
      {sales.error ? <ErrorState text={sales.error} /> : sales.loading ? <SkeletonRows rows={6} /> : <SalesList sales={sales.data} onReverse={setReverse} toast={toast} onOpenShop={onOpenShop} />}
      <ReverseDialog sale={reverse} onClose={() => setReverse(null)} toast={toast} />
    </section>
  );
}

function ReverseDialog({ sale, onClose, toast }: { sale: AdminSale | null; onClose: () => void; toast: Toast }) {
  const isPlan = !!sale && !sale.addon && !!sale.planId;
  const [endPlan, setEndPlan] = useState(true);
  useEffect(() => { if (sale) setEndPlan(true); }, [sale]);
  return (
    <ConfirmDialog open={!!sale} onClose={onClose} title="Refund this sale" confirmLabel={isPlan && endPlan ? 'Reverse and end plan' : 'Reverse commission'}
      body={<>
        <p>Every commission line from this sale is reversed. Lines already paid out come off the partner's next payout. This does not refund the shop's money: do that in the bank or gateway first.</p>
        {isPlan && (
          <label className="flex items-start gap-2 rounded-sm bg-sunken px-3 py-2">
            <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-blue-600" checked={endPlan} onChange={(e) => setEndPlan(e.target.checked)} />
            <span><b className="font-medium text-slate-900">End the shop's plan too.</b> If this was its only payment, the shop moves to the free plan. If it paid before, the plan ends today.</span>
          </label>
        )}
      </>}
      reasonLabel="Reason" reasonPlaceholder="Shop paid twice, refunded on 14 Dec…"
      onConfirm={async (reason) => {
        const r = await reverseSale(sale!.id, reason, isPlan && endPlan);
        toast(r.planEnded === 'free' ? 'Sale reversed. The shop is on the free plan now.' : r.planEnded === 'expired' ? 'Sale reversed. The plan ended today.' : 'Sale reversed');
      }} />
  );
}

const ADDON_NAME: Record<string, string> = {
  inventory: 'inventory setup', design: 'design', whatsapp_official: 'WhatsApp on own number', whatsapp_sellar: 'WhatsApp (Sellar number)',
};
const WA_PACKS = [
  { id: 'official_10k', label: '10,000 messages', partner: 500 },
  { id: 'official_25k', label: '25,000 messages', partner: 700 },
  { id: 'official_50k', label: '50,000 messages', partner: 800 },
];
/** Sales recorded as "new" before renewals were labelled count as renewals when the shop had paid before. */
const saleKind = (s: AdminSale) => (s.kind === 'new' && (s.resolvedAs === 'renewal' || s.everPaidBefore) ? 'renewal' : s.kind);
