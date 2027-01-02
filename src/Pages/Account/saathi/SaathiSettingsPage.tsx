// Super admin: Saathi rules (versioned: a new version applies to sales paid from its start;
// older sales keep theirs), the go-live migration (dry run first) and running jobs now.
import { useEffect, useMemo, useState } from 'react';
import { Play, Save, ScrollText } from 'lucide-react';
import { money } from '../../../lib/crm/format';
import { getConfig, runJob, runMigration, saveConfig, type MigrateStep, type SaathiJob } from '../../../lib/saathi/api';
import { PLAN_IDS, PLAN_NAME } from '../../../lib/saathi/money';
import { Btn, ConfirmDialog, ErrorState, SkeletonRows, cx, inputCls, labelCls, useToast } from '../../Crm/ui';
import { PageHead, SuperOnly } from './parts';

type Cfg = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const META_KEYS = ['version', 'effectiveFrom', 'savedBy', 'savedByName', 'savedAt'];
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const pct = (n: number) => `${Math.round(n * 1000) / 10}%`;

export default function SaathiSettingsPage() {
  return <SuperOnly><Settings /></SuperOnly>;
}

function Settings() {
  const [versions, setVersions] = useState<Cfg[] | null>(null);
  const [live, setLive] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [baseVersion, setBaseVersion] = useState(0);
  const [text, setText] = useState('');
  const [from, setFrom] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmSave, setConfirmSave] = useState(false);
  const toast = useToast();

  const load = () => getConfig().then((r) => {
    setVersions(r.versions);
    setLive(r.live);
    setBaseVersion((b) => b || r.live);
  }).catch((e) => setError((e as Error).message));
  useEffect(() => { void load(); }, []);

  const shown = useMemo(() => versions?.find((v) => v.version === live) || null, [versions, live]);
  useEffect(() => {
    const base = versions?.find((v) => v.version === baseVersion);
    if (!base) return;
    const body = Object.fromEntries(Object.entries(base).filter(([k]) => !META_KEYS.includes(k)));
    setText(JSON.stringify(body, null, 2));
  }, [versions, baseVersion]);
  const upcoming = (versions || []).filter((v) => new Date(v.effectiveFrom).getTime() > Date.now());

  const parsed = useMemo(() => { try { return { ok: true as const, v: JSON.parse(text) as Cfg }; } catch (e) { return { ok: false as const, msg: (e as Error).message }; } }, [text]);
  const save = async () => {
    if (!parsed.ok) throw new Error(`The rules aren't valid JSON: ${parsed.msg}`);
    const r = await saveConfig(parsed.v, from ? new Date(from).toISOString() : '');
    toast.show(`Saved version ${r.version}, from ${when(r.effectiveFrom)}`);
    setFrom('');
    await load();
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 md:p-8">
      <PageHead title="Saathi settings" note="Commission rules and prices. Each sale keeps the rules that were in force the day it was paid." />
      {error ? <ErrorState text={error} onRetry={() => { setError(null); void load(); }} /> : !versions || !shown ? <SkeletonRows rows={6} /> : (
        <>
          <section aria-label="Rules in force" className="space-y-3 rounded-sm border border-line bg-white p-4 shadow-card">
            <div className="flex flex-wrap items-baseline gap-2">
              <h2 className="mr-auto text-sm font-semibold text-slate-900">In force now: version {shown.version}</h2>
              <p className="text-xs text-slate-500">From {when(shown.effectiveFrom)}{shown.savedByName ? `, saved by ${shown.savedByName}` : ', built in'}</p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-slate-500">
                  <tr><th scope="col" className="py-1 pr-3 font-medium">Plan, before GST</th>{PLAN_IDS.map((id) => <th key={id} scope="col" className="py-1 pr-3 text-right font-medium">{PLAN_NAME[id]}</th>)}</tr>
                </thead>
                <tbody className="divide-y divide-line tabular-nums">
                  <tr><td className="py-1.5 pr-3 text-slate-600">1 year</td>{PLAN_IDS.map((id) => <td key={id} className="py-1.5 pr-3 text-right">{money(shown.prices['1y'][id])}</td>)}</tr>
                  <tr><td className="py-1.5 pr-3 text-slate-600">3 years</td>{PLAN_IDS.map((id) => <td key={id} className="py-1.5 pr-3 text-right">{money(shown.prices['3y'][id])}</td>)}</tr>
                  <tr><td className="py-1.5 pr-3 text-slate-600">3-year commission</td>{PLAN_IDS.map((id) => <td key={id} className="py-1.5 pr-3 text-right">{money(shown.threeYear[id])}</td>)}</tr>
                </tbody>
              </table>
            </div>
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
              <Fact k="Monthly line" v={`${money(shown.line.agent)} agents, ${money(shown.line.agency)} agencies`} />
              <Fact k="Under / over the line" v={`${pct(shown.line.underRate)}; price minus ${money(shown.line.overCut)}`} />
              <Fact k="Split" v={`${pct(shown.split.main)} now, rest on renewal (+${shown.split.graceDays} days)`} />
              <Fact k="Renewal rates" v={Object.entries(shown.renewalRates).map(([t, r]) => `${t} ${pct(r as number)}`).join(', ')} />
              <Fact k="Calci 1 year" v={money(shown.calciOneYear)} />
              <Fact k="Recruit share" v={`${money(shown.recruit.flat)} a sale for ${shown.recruit.months} months`} />
              <Fact k="Referral partner" v={`${money(shown.referralFlat)} a paid shop`} />
              <Fact k="Sellar lead" v={`${pct(shown.sellarLeadRate ?? 0.5)} of the plan, outside the line`} />
              <Fact k="Send to Sellar" v={`${money(shown.handoverFlat ?? 1000)} (${money(shown.handoverCalci ?? 200)} Calci) if it pays within ${shown.handoverMonths ?? 12} months`} />
              <Fact k="Payouts" v={`min ${money(shown.payout.min)}, automatic over ${money(shown.payout.autoAbove)}`} />
              <Fact k="GST / TDS" v={`${pct(shown.gstRate)} GST; TDS ${shown.tds.enabled ? pct(shown.tds.rate) : 'off'}`} />
            </dl>
            {upcoming.length > 0 && (
              <p className="rounded-sm bg-blue-50 px-3 py-2 text-xs text-blue-900">
                Coming: {upcoming.map((v) => `version ${v.version} from ${when(v.effectiveFrom)}`).join('; ')}. A version applies until the next one starts,
                so a change you save now stops on that date unless you save it into a later version too.
              </p>
            )}
          </section>

          <section aria-label="New version" className="space-y-3 rounded-sm border border-line bg-white p-4 shadow-card">
            <h2 className="text-sm font-semibold text-slate-900">Save a new version</h2>
            <div className="grid gap-3 sm:grid-cols-[200px_260px_1fr] sm:items-end">
              <div>
                <label htmlFor="cfg-base" className={labelCls}>Start from version</label>
                <select id="cfg-base" className={cx(inputCls, 'bg-white text-slate-900')} value={baseVersion} onChange={(e) => setBaseVersion(Number(e.target.value))}>
                  {versions.map((v) => <option key={v.version} value={v.version}>Version {v.version}, from {new Date(v.effectiveFrom).toLocaleDateString('en-IN')}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="cfg-from" className={labelCls}>Applies to sales paid from</label>
                <input id="cfg-from" type="datetime-local" className={inputCls} value={from} onChange={(e) => setFrom(e.target.value)} />
              </div>
              <p className="text-xs text-slate-500">Leave the date empty for "from now". It can't be in the past.</p>
            </div>
            <div>
              <label htmlFor="cfg-json" className={labelCls}>Rules (rupees before GST; rates as 0.5 for 50%)</label>
              <textarea id="cfg-json" spellCheck={false} className={cx(inputCls, 'h-80 py-2 font-mono text-xs leading-5')} value={text} onChange={(e) => setText(e.target.value)} />
              {!parsed.ok && <p role="alert" className="mt-1 text-xs text-red-700">Not valid JSON: {parsed.msg}</p>}
            </div>
            <Btn kind="primary" disabled={busy || !parsed.ok} onClick={() => setConfirmSave(true)}><Save size={16} aria-hidden />Save as a new version</Btn>
          </section>
        </>
      )}

      <Migration toast={toast.show} />
      <Jobs toast={toast.show} />

      <ConfirmDialog open={confirmSave} onClose={() => setConfirmSave(false)} title="Save new rules" confirmLabel="Save version"
        body={<p>Sales paid {from ? `from ${when(new Date(from).toISOString())}` : 'from now'} use these rules. Sales already made keep theirs.</p>}
        onConfirm={async () => { setBusy(true); try { await save(); } finally { setBusy(false); } }} />
      {toast.node}
    </div>
  );
}

const Fact = ({ k, v }: { k: string; v: string }) => (
  <div className="min-w-0"><dt className="text-xs text-slate-500">{k}</dt><dd className="text-slate-900">{v}</dd></div>
);

const STEPS: { step: MigrateStep; title: string; text: string }[] = [
  { step: 'partners', title: '1. Partners', text: 'Kind, status, KYC and GST defaults; partner codes; the unpaid balance as an opening line.' },
  { step: 'companies', title: '2. Shops', text: 'Owner from the sign-up code, ever paid, the current plan period, and a lead for every shop.' },
  { step: 'manualLeads', title: '3. Partner leads', text: 'Old partner leads into the CRM, one per partner and number. No holds: the shop\'s partner is set by the code it signs up with.' },
];

function Migration({ toast }: { toast: (t: string, tone?: 'ok' | 'err') => void }) {
  const [busy, setBusy] = useState<string>('');
  const [result, setResult] = useState<{ label: string; data: unknown } | null>(null);
  const [confirm, setConfirm] = useState<MigrateStep | null>(null);
  const go = async (step: MigrateStep, dryRun: boolean) => {
    setBusy(`${step}${dryRun}`);
    try {
      const r = await runMigration(step, dryRun);
      setResult({ label: `${step}, ${dryRun ? 'dry run' : 'done'}`, data: r });
      if (!dryRun) toast(`Migration step "${step}" done`);
    } catch (e) { toast((e as Error).message, 'err'); }
    setBusy('');
  };
  return (
    <section aria-label="Go-live migration" className="space-y-3 rounded-sm border border-line bg-white p-4 shadow-card">
      <div>
        <h2 className="text-sm font-semibold text-slate-900">Go-live migration</h2>
        <p className="text-xs text-slate-500">Run in order. Each step is safe to run again. Do a dry run first and check the counts.</p>
      </div>
      <ul className="divide-y divide-line">
        {STEPS.map((s) => (
          <li key={s.step} className="flex flex-wrap items-center gap-3 py-2.5">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-slate-900">{s.title}</p>
              <p className="text-xs text-slate-500">{s.text}</p>
            </div>
            <Btn size="sm" disabled={!!busy} onClick={() => go(s.step, true)}><ScrollText size={13} aria-hidden />{busy === `${s.step}true` ? 'Checking…' : 'Dry run'}</Btn>
            <Btn size="sm" kind="primary" disabled={!!busy} onClick={() => setConfirm(s.step)}><Play size={13} aria-hidden />{busy === `${s.step}false` ? 'Running…' : 'Run'}</Btn>
          </li>
        ))}
      </ul>
      {result && (
        <div>
          <p className="mb-1 text-xs font-medium text-slate-600">Result: {result.label}</p>
          <pre className="max-h-80 overflow-auto rounded-sm bg-slate-900 p-3 text-xs leading-5 text-slate-100">{JSON.stringify(result.data, null, 2)}</pre>
        </div>
      )}
      <ConfirmDialog open={!!confirm} onClose={() => setConfirm(null)} title="Run this migration step" confirmLabel="Run it"
        body={<p>This writes to live data. Did the dry run look right?</p>}
        onConfirm={async () => { const s = confirm!; setConfirm(null); await go(s, false); }} />
    </section>
  );
}

const JOBS: { job: SaathiJob; label: string; text: string }[] = [
  { job: 'daily', label: 'Daily', text: 'This week → available, bonuses due, locked lines (runs 00:45 every night).' },
  { job: 'friday', label: 'Friday payouts', text: 'Automatic payouts for partners over ₹1 lakh (runs Friday 10:00).' },
  { job: 'monthly', label: 'Month start', text: 'Partner status for the new month (runs on the 1st at 01:00).' },
];

function Jobs({ toast }: { toast: (t: string, tone?: 'ok' | 'err') => void }) {
  const [busy, setBusy] = useState('');
  const [out, setOut] = useState<unknown>(null);
  const [saleId, setSaleId] = useState('');
  const [companyId, setCompanyId] = useState('');
  const go = async (job: SaathiJob, extra: { saleId?: string; companyId?: string } = {}) => {
    setBusy(job);
    try { setOut(await runJob(job, extra)); toast(`Ran ${job}`); } catch (e) { toast((e as Error).message, 'err'); }
    setBusy('');
  };
  return (
    <section aria-label="Jobs" className="space-y-3 rounded-sm border border-line bg-white p-4 shadow-card">
      <div>
        <h2 className="text-sm font-semibold text-slate-900">Run a job now</h2>
        <p className="text-xs text-slate-500">They run on their own schedule. Use these to check on staging, or to catch up.</p>
      </div>
      <ul className="divide-y divide-line">
        {JOBS.map((j) => (
          <li key={j.job} className="flex items-center gap-3 py-2">
            <div className="min-w-0 flex-1"><p className="text-sm font-medium text-slate-900">{j.label}</p><p className="text-xs text-slate-500">{j.text}</p></div>
            <Btn size="sm" disabled={!!busy} onClick={() => go(j.job)}>{busy === j.job ? 'Running…' : 'Run'}</Btn>
          </li>
        ))}
      </ul>
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="flex items-end gap-2">
          <div className="flex-1">
            <label htmlFor="job-sale" className={labelCls}>Process one sale</label>
            <input id="job-sale" spellCheck={false} className={cx(inputCls, 'font-mono')} value={saleId} onChange={(e) => setSaleId(e.target.value.trim())} placeholder="po_S1ABC…" />
          </div>
          <Btn disabled={!!busy || !saleId} onClick={() => go('process', { saleId })}>Process</Btn>
        </div>
        <div className="flex items-end gap-2">
          <div className="flex-1">
            <label htmlFor="job-company" className={labelCls}>Set a shop's owner again</label>
            <input id="job-company" spellCheck={false} className={cx(inputCls, 'font-mono')} value={companyId} onChange={(e) => setCompanyId(e.target.value.trim())} placeholder="Company ID…" />
          </div>
          <Btn disabled={!!busy || !companyId} onClick={() => go('assignOwner', { companyId })}>Run</Btn>
        </div>
      </div>
      {out !== null && <pre className="max-h-64 overflow-auto rounded-sm bg-slate-900 p-3 text-xs leading-5 text-slate-100">{JSON.stringify(out, null, 2)}</pre>}
    </section>
  );
}
