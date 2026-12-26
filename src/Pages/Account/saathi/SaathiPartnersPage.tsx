// Super admin: every Sellar Saathi partner. KYC review queue, tier, kind and status,
// payout details, balances, ledger and payouts per partner.
import { useMemo, useState } from 'react';
import { BadgeCheck, ExternalLink, Search, Users, X } from 'lucide-react';
import { money } from '../../../lib/crm/format';
import { fileUrl, useLedgerFor, usePartners, usePayoutsFor, type AdminPartner } from '../../../lib/saathi/admin';
import { updatePartner, verifyKyc } from '../../../lib/saathi/api';
import { methodText } from '../../../lib/saathi/money';
import { TIERS } from '../../../lib/saathi/tiers';
import { Btn, ConfirmDialog, EmptyState, ErrorState, Segmented, SidePanel, SkeletonRows, cx, inputCls, labelCls, useToast } from '../../Crm/ui';
import { Chip, KYC_CHIP, LedgerTable, PageHead, PayoutChip, STATUS_CHIP, SuperOnly, day, tdCls, thCls } from './parts';

type Filter = 'all' | 'kyc' | 'active' | 'locked' | 'money';
const KIND_LABEL = { agent: 'Agent', agency: 'Agency', referral: 'Referral' } as const;

export default function SaathiPartnersPage() {
  return <SuperOnly><Partners /></SuperOnly>;
}

function Partners() {
  const partners = usePartners();
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const toast = useToast();

  const counts = useMemo(() => ({
    all: partners.data.length,
    kyc: partners.data.filter((p) => p.kyc.status === 'submitted').length,
    active: partners.data.filter((p) => p.status === 'active').length,
    locked: partners.data.filter((p) => p.status === 'locked' || p.status === 'dormant').length,
    money: partners.data.filter((p) => p.balances.available > 0).length,
  }), [partners.data]);
  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return partners.data
      .filter((p) => filter === 'all' || (filter === 'kyc' && p.kyc.status === 'submitted') || (filter === 'active' && p.status === 'active')
        || (filter === 'locked' && (p.status === 'locked' || p.status === 'dormant')) || (filter === 'money' && p.balances.available > 0))
      .filter((p) => !t || [p.name, p.email, p.phone, p.code, p.city].some((v) => v.toLowerCase().includes(t)))
      .sort((a, b) => (filter === 'kyc' ? (a.kyc.submittedAt?.getTime() ?? 0) - (b.kyc.submittedAt?.getTime() ?? 0) : (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0)));
  }, [partners.data, filter, q]);
  const open = partners.data.find((p) => p.id === openId) || null;
  const nameOf = (id: string | null) => (id ? partners.data.find((p) => p.id === id)?.name || id : '');

  return (
    <div className="mx-auto max-w-7xl space-y-4 p-4 md:p-8">
      <PageHead title="Saathi partners" note="Check KYC, set tier, kind and status. Money changes only through sales and payouts." />
      <div className="flex flex-wrap items-center gap-2">
        <div className="max-w-full overflow-x-auto">
          <Segmented label="Show" value={filter} onChange={setFilter} options={[
            { key: 'all', label: `All ${counts.all}` }, { key: 'kyc', label: `KYC to check ${counts.kyc}` },
            { key: 'active', label: `Active ${counts.active}` }, { key: 'locked', label: `Dormant or locked ${counts.locked}` },
            { key: 'money', label: `Money available ${counts.money}` },
          ]} />
        </div>
        <label className="relative ml-auto w-full sm:w-72">
          <span className="sr-only">Search partners</span>
          <Search size={16} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden />
          <input type="search" name="partner-search" autoComplete="off" className={cx(inputCls, 'pl-8')} placeholder="Name, phone, code or city…" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
      </div>

      {partners.error ? <ErrorState text={partners.error} /> : partners.loading ? <SkeletonRows rows={8} /> : (
        <section aria-label="Partners" className="overflow-hidden rounded-sm border border-line bg-white shadow-card">
          {!list.length ? <EmptyState icon={Users} title="No partners here" body="Try another filter or search." /> : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[900px] text-sm">
                <thead className="bg-sunken">
                  <tr>
                    <th scope="col" className={thCls}>Partner</th>
                    <th scope="col" className={thCls}>Code</th>
                    <th scope="col" className={thCls}>Kind</th>
                    <th scope="col" className={thCls}>Tier</th>
                    <th scope="col" className={thCls}>Status</th>
                    <th scope="col" className={thCls}>KYC</th>
                    <th scope="col" className={cx(thCls, 'text-right')}>Available</th>
                    <th scope="col" className={cx(thCls, 'text-right')}>Earned</th>
                    <th scope="col" className={thCls}>Joined</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {list.map((p) => (
                    <tr key={p.id} className="cursor-pointer hover:bg-sunken/60" onClick={() => setOpenId(p.id)}>
                      <td className={tdCls}>
                        <button type="button" className="block max-w-[240px] text-left" onClick={(e) => { e.stopPropagation(); setOpenId(p.id); }}>
                          <span className="block truncate font-medium text-slate-900">{p.name}</span>
                          <span className="block truncate text-xs text-slate-500">{[p.phone, p.city].filter(Boolean).join(', ')}</span>
                        </button>
                      </td>
                      <td className={cx(tdCls, 'font-mono text-xs')}>{p.code}</td>
                      <td className={tdCls}>{KIND_LABEL[p.kind]}</td>
                      <td className={tdCls}>{p.tier}</td>
                      <td className={tdCls}><Chip cls={STATUS_CHIP[p.status]}>{p.status}</Chip></td>
                      <td className={tdCls}><Chip cls={KYC_CHIP[p.kyc.status].cls}>{KYC_CHIP[p.kyc.status].label}</Chip></td>
                      <td className={cx(tdCls, 'text-right tabular-nums')}>{money(p.balances.available)}</td>
                      <td className={cx(tdCls, 'text-right tabular-nums text-slate-600')}>{money(p.balances.lifetime)}</td>
                      <td className={cx(tdCls, 'whitespace-nowrap tabular-nums text-slate-600')}>{day(p.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <SidePanel open={!!open} onClose={() => setOpenId(null)} label="Partner" width={560}>
        {open && <PartnerPanel p={open} onClose={() => setOpenId(null)} toast={toast.show} recruiter={nameOf(open.recruiterId)} />}
      </SidePanel>
      {toast.node}
    </div>
  );
}

function PartnerPanel({ p, onClose, toast, recruiter }: { p: AdminPartner; onClose: () => void; toast: (t: string, tone?: 'ok' | 'err') => void; recruiter: string }) {
  const ledger = useLedgerFor(p.id);
  const payouts = usePayoutsFor(p.id);
  const [tier, setTier] = useState(p.tier);
  const [kind, setKind] = useState(p.kind);
  const [status, setStatus] = useState(p.status);
  const [busy, setBusy] = useState(false);
  const [reject, setReject] = useState(false);
  const changed = tier !== p.tier || kind !== p.kind || status !== p.status;

  const save = async () => {
    setBusy(true);
    try {
      await updatePartner(p.id, { ...(tier !== p.tier && { tier }), ...(kind !== p.kind && { kind }), ...(status !== p.status && { status }) });
      toast('Partner saved');
    } catch (e) { toast((e as Error).message, 'err'); }
    setBusy(false);
  };
  const approve = async () => {
    setBusy(true);
    try { await verifyKyc(p.id, 'verified'); toast('KYC marked checked. Payouts are open for this partner.'); } catch (e) { toast((e as Error).message, 'err'); }
    setBusy(false);
  };
  const open = async (path: string) => {
    try { window.open(await fileUrl(path), '_blank', 'noopener,noreferrer'); } catch (e) { toast("Couldn't open the file: " + (e as Error).message, 'err'); }
  };

  return (
    <>
      <header className="flex items-start gap-3 border-b border-line px-5 py-4">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-semibold text-slate-900">{p.name}</h2>
          <p className="text-xs text-slate-500">{[p.code, p.phone, p.email].filter(Boolean).join(', ')}</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="rounded-sm p-1.5 text-slate-500 hover:bg-sunken"><X size={18} /></button>
      </header>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4 text-sm">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
          <Item k="City" v={p.city} />
          <Item k="PAN" v={p.panLast4 ? `●●●●●●${p.panLast4}` : ''} />
          <Item k="Payout to" v={p.payoutMethod} />
          <Item k="GST" v={p.gst.registered ? p.gst.gstin : 'Not registered'} />
          <Item k="Recruited by" v={recruiter} />
          <Item k="First paid sale" v={day(p.firstPaidSaleAt)} />
          <Item k="Joined" v={day(p.createdAt)} />
          <Item k="Migrated" v={p.migrated ? 'Yes' : 'Not yet'} />
        </dl>

        <section aria-label="Balances" className="grid grid-cols-3 gap-2">
          {([['Available', p.balances.available], ['This week', p.balances.pending], ['Renewal bonus', p.balances.bonusDue],
            ['Locked', p.balances.locked], ['On its way', p.balances.processing], ['Paid', p.balances.paidTotal]] as const).map(([k, v]) => (
            <div key={k} className="rounded-sm bg-sunken px-2.5 py-2">
              <p className="text-xs text-slate-500">{k}</p>
              <p className="font-semibold tabular-nums text-slate-900">{money(v)}</p>
            </div>
          ))}
        </section>

        <section aria-label="KYC" className="space-y-2">
          <div className="flex items-center gap-2">
            <h3 className="flex-1 text-sm font-semibold text-slate-900">KYC</h3>
            <Chip cls={KYC_CHIP[p.kyc.status].cls}>{KYC_CHIP[p.kyc.status].label}</Chip>
          </div>
          {p.kyc.note && <p className="text-xs text-red-700">Note: {p.kyc.note}</p>}
          {p.kyc.status === 'none' ? <p className="text-slate-500">Not uploaded yet.</p> : (
            <ul className="flex flex-wrap gap-2">
              {(['pan', 'aadhaarFront', 'aadhaarBack', 'agreement'] as const).map((k) => p.kyc.files[k] ? (
                <li key={k}>
                  <Btn size="sm" onClick={() => open(p.kyc.files[k]!)}><ExternalLink size={13} aria-hidden />
                    {k === 'pan' ? 'PAN' : k === 'aadhaarFront' ? 'Aadhaar front' : k === 'aadhaarBack' ? 'Aadhaar back' : 'Agreement'}
                  </Btn>
                </li>
              ) : null)}
              {p.kyc.agreementByEmail && <li className="self-center text-xs text-slate-500">Agreement by email</li>}
            </ul>
          )}
          {p.kyc.status === 'submitted' && (
            <div className="flex gap-2">
              <Btn kind="primary" size="sm" disabled={busy} onClick={approve}><BadgeCheck size={14} aria-hidden />Mark checked</Btn>
              <Btn kind="danger" size="sm" disabled={busy} onClick={() => setReject(true)}>Send back</Btn>
            </div>
          )}
        </section>

        <section aria-label="Settings" className="space-y-2">
          <h3 className="text-sm font-semibold text-slate-900">Tier, kind and status</h3>
          <div className="grid grid-cols-3 gap-2">
            <div>
              <label htmlFor="pp-tier" className={labelCls}>Tier</label>
              <select id="pp-tier" className={cx(inputCls, 'bg-white text-slate-900')} value={tier} onChange={(e) => setTier(e.target.value)}>
                {TIERS.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="pp-kind" className={labelCls}>Kind</label>
              <select id="pp-kind" className={cx(inputCls, 'bg-white text-slate-900')} value={kind} onChange={(e) => setKind(e.target.value as AdminPartner['kind'])}>
                <option value="agent">Agent (₹15,000 line)</option><option value="agency">Agency (₹30,000 line)</option><option value="referral">Referral (₹1,000 a shop)</option>
              </select>
            </div>
            <div>
              <label htmlFor="pp-status" className={labelCls}>Status</label>
              <select id="pp-status" className={cx(inputCls, 'bg-white text-slate-900')} value={status} onChange={(e) => setStatus(e.target.value as AdminPartner['status'])}>
                <option value="active">Active</option><option value="dormant">Dormant</option><option value="locked">Locked</option><option value="removed">Removed</option>
              </select>
            </div>
          </div>
          {status === 'removed' && p.status !== 'removed' && <p className="text-xs text-red-700">Removed partners get nothing from now on; their shops' renewal money goes to Sellar.</p>}
          <Btn kind="primary" size="sm" disabled={!changed || busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</Btn>
        </section>

        <section aria-label="Payouts" className="space-y-1">
          <h3 className="text-sm font-semibold text-slate-900">Payouts</h3>
          {payouts.loading ? <SkeletonRows rows={2} /> : !payouts.data.length ? <p className="text-slate-500">None yet.</p> : (
            <ul className="divide-y divide-line">
              {payouts.data.sort((a, b) => (b.requestedAt?.getTime() ?? 0) - (a.requestedAt?.getTime() ?? 0)).map((x) => (
                <li key={x.id} className="flex items-center gap-2 py-1.5 text-xs">
                  <span className="w-24 tabular-nums text-slate-600">{day(x.requestedAt)}</span>
                  <span className="flex-1 truncate text-slate-700">{methodText(x.method)}{x.utr ? `, UTR ${x.utr}` : ''}</span>
                  <span className="font-semibold tabular-nums">{money(x.net)}</span>
                  <PayoutChip s={x.status} />
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-label="Ledger" className="space-y-1">
          <h3 className="text-sm font-semibold text-slate-900">Ledger</h3>
          {ledger.loading ? <SkeletonRows rows={3} /> : <LedgerTable lines={ledger.data} />}
        </section>
      </div>
      <ConfirmDialog open={reject} onClose={() => setReject(false)} title="Send KYC back" confirmLabel="Send back"
        body={<p>{p.name} sees your note and uploads again.</p>} reasonLabel="What's wrong" reasonPlaceholder="Aadhaar back is blurred…"
        onConfirm={async (reason) => { await verifyKyc(p.id, 'rejected', reason); toast('KYC sent back'); }} />
    </>
  );
}

const Item = ({ k, v }: { k: string; v: string }) => (
  <div className="min-w-0">
    <dt className="text-xs text-slate-500">{k}</dt>
    <dd className={cx('truncate', v ? 'text-slate-900' : 'text-slate-400')}>{v || 'None'}</dd>
  </div>
);
