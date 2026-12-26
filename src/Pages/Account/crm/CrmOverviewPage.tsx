// CRM dashboard for Sellar admins: today's numbers, where leads come from, how fast
// Sellar replies, the pipeline, and how callers and partners are doing.
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  BadgeIndianRupee, CalendarClock, Clock3, Flame, Funnel as FunnelIcon, Handshake, Headset, Hourglass, Inbox, Layers, Lock, MapPin,
  Sparkles, Store, TrendingUp, UserX,
} from 'lucide-react';
import { ROUTES } from '../../../constants/routes.constants';
import { OWNER_COLOR, SOURCE_LABEL, STAGE_META, TEMP_META, dueState, holdDaysLeft, isOpen, money, moneyShort } from '../../../lib/crm/format';
import { useLeads, useStaff } from '../../../lib/crm/hooks';
import {
  AGE_LABELS, REPLY_LABELS, ageing, bySource, callerBoard, daily, funnel, monthToDate, partnerBoard, replyTimes,
} from '../../../lib/crm/stats';
import { OPEN_STAGES, TEMPERATURES } from '../../../lib/crm/types';
import { ENDING_DAYS, stageTotals } from '../../../lib/crm/views';
import { BarList, ChartCard, Columns, Funnel, Split, StatTile } from '../../Crm/charts';
import { ErrorState, Segmented, SkeletonRows, cx } from '../../Crm/ui';
import { useCrmKind } from './CrmLeadsPage';

type OwnerF = 'all' | 'sellar' | 'agent';
const OWNER_OPTS = [{ key: 'all' as const, label: 'All leads' }, { key: 'sellar' as const, label: "Sellar's" }, { key: 'agent' as const, label: "Partners'" }];
const ARRIVAL_SERIES = [
  { name: 'Came to Sellar', color: OWNER_COLOR.sellar },
  { name: 'Added by partners', color: OWNER_COLOR.agent },
];
// One blue, light to dark: older or slower is darker.
const RAMP = ['#84b9f3', '#5a9cf0', '#3b7ff5', '#155dfc', '#0b3fb5'];
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '0%');
const minutes = (m: number | null) => (m === null ? 'No replies yet' : m < 60 ? `${Math.round(m)} min` : m < 1440 ? `${(m / 60).toFixed(1)} h` : `${(m / 1440).toFixed(1)} days`);
const leadsLink = (view: string) => `${ROUTES.CRM_LEADS}?view=${view}`;

export default function CrmOverviewPage() {
  const { kind, ready } = useCrmKind();
  const isAdmin = kind === 'admin';
  const { data: all, loading, error } = useLeads(isAdmin ? { kind: 'all' } : null);
  const staff = useStaff(isAdmin);
  const [owner, setOwner] = useState<OwnerF>('all');

  const leads = useMemo(() => (owner === 'all' ? all : all.filter((l) => l.owner.type === owner)), [all, owner]);
  const s = useMemo(() => {
    const now = new Date();
    const open = leads.filter((l) => isOpen(l));
    const arrivals = daily(leads, (l) => l.arrivedAt || l.createdAt, 30, now, 2, (l) => (l.source === 'agent' ? 1 : 0));
    const newDaily = arrivals.map((b) => b.values[0]! + b.values[1]!);
    return {
      arrivals,
      newToday: newDaily[newDaily.length - 1]!,
      newYesterday: newDaily[newDaily.length - 2]!,
      newSpark: newDaily.slice(-14),
      unassigned: open.filter((l) => l.owner.type === 'sellar' && !l.assignedTo).length,
      dueToday: open.filter((l) => dueState(l, now) === 'today').length,
      overdue: open.filter((l) => dueState(l, now) === 'overdue').length,
      holds: open.filter((l) => l.hold?.status === 'active').length,
      ending: open.filter((l) => (holdDaysLeft(l, now) ?? 99) <= ENDING_DAYS).length,
      signed: monthToDate(leads.map((l) => l.system?.signedUpAt ?? null), now),
      signedSpark: daily(leads, (l) => l.system?.signedUpAt ?? null, 14, now).map((b) => b.values[0]!),
      paid: monthToDate(leads.map((l) => l.system?.paidAt ?? null), now),
      paidSpark: daily(leads, (l) => l.system?.paidAt ?? null, 14, now).map((b) => b.values[0]!),
      stages: stageTotals(leads, OPEN_STAGES),
      age: ageing(leads, now),
      reply: replyTimes(leads),
      sources: bySource(leads),
      temps: TEMPERATURES.map((t) => ({ label: TEMP_META[t].label, value: open.filter((l) => l.temperature === t).length, color: TEMP_META[t].color })),
      funnelSellar: funnel(leads.filter((l) => l.owner.type === 'sellar')),
      funnelAgent: funnel(leads.filter((l) => l.owner.type === 'agent')),
      callers: callerBoard(leads, staff.data, now),
      partners: partnerBoard(all, now).slice(0, 12),
    };
  }, [leads, all, staff.data]);

  if (ready && !isAdmin) return <ErrorState text="Only Sellar admins can see the CRM dashboard." />;

  return (
    <div className="mx-auto w-full max-w-7xl space-y-4 p-4 md:p-8">
      <div className="flex flex-wrap items-end gap-3">
        <div className="mr-auto">
          <h1 className="text-xl font-semibold text-slate-900">CRM dashboard</h1>
          <p className="text-sm text-slate-500">Sellar Saathi leads, live. {new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}</p>
        </div>
        <Segmented label="Whose leads" value={owner} options={OWNER_OPTS} onChange={setOwner} />
      </div>

      {error ? <ErrorState text={error} onRetry={() => window.location.reload()} /> : loading || !ready ? <SkeletonRows rows={6} /> : (
        <>
          {/* KPI strip */}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <StatTile tone="blue" icon={Sparkles} label="New today" value={s.newToday} hint={`${s.newYesterday} yesterday`} spark={s.newSpark} href={leadsLink('open')} />
            <StatTile tone="amber" icon={UserX} label="Unassigned" value={s.unassigned} hint="Sellar's, no caller yet" href={leadsLink('unassigned')} />
            <StatTile tone="red" icon={CalendarClock} label="Due today" value={s.dueToday} hint={`${s.overdue} overdue`} alert={s.overdue > 0} href={leadsLink('overdue')} />
            <StatTile tone="magenta" icon={Lock} label="Partner holds" value={s.holds} hint={`${s.ending} end in ${ENDING_DAYS} days`} href={leadsLink('ending')} />
            <StatTile tone="emerald" icon={Store} label="Signed up this month" value={s.signed.now} hint={delta(s.signed)} spark={s.signedSpark} href={leadsLink('signed_not_paid')} />
            <StatTile tone="green" icon={BadgeIndianRupee} label="Paid this month" value={s.paid.now} hint={delta(s.paid)} spark={s.paidSpark} />
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <ChartCard tone="blue" icon={TrendingUp} className="lg:col-span-2" title="Leads arriving" note="Last 30 days" series={owner === 'all' ? ARRIVAL_SERIES : undefined}
              table={{ head: ['Day', 'Came to Sellar', 'By partners'], rows: s.arrivals.map((b) => [b.label, b.values[0]!, b.values[1]!]) }}>
              <Columns buckets={s.arrivals} series={ARRIVAL_SERIES} height={160} />
            </ChartCard>
            <ChartCard tone="magenta" icon={FunnelIcon} title="From lead to paid" note="% kept from the step before"
              table={{ head: ['Step', "Sellar's", "Partners'"], rows: s.funnelSellar.map((f, i) => [f.label, f.value, s.funnelAgent[i]!.value]) }}>
              <div className="space-y-4">
                {owner !== 'agent' && <div><p className="mb-1.5 text-xs font-medium text-slate-600">Sellar's leads</p><Funnel steps={s.funnelSellar} color={OWNER_COLOR.sellar} /></div>}
                {owner !== 'sellar' && <div><p className="mb-1.5 text-xs font-medium text-slate-600">Partners' leads</p><Funnel steps={s.funnelAgent} color={OWNER_COLOR.agent} /></div>}
              </div>
            </ChartCard>
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <ChartCard tone="violet" icon={Layers} title="Open leads by stage" note={`${moneyShort(s.stages.reduce((n, t) => n + t.value, 0))} in all`}
              table={{ head: ['Stage', 'Leads', 'Value'], rows: s.stages.map((t) => [STAGE_META[t.stage].label, t.count, money(t.value)]) }}>
              <BarList rows={s.stages.map((t) => ({
                label: STAGE_META[t.stage].label, value: t.count, color: STAGE_META[t.stage].color, right: `${t.count} · ${moneyShort(t.value)}`,
                href: `${ROUTES.CRM_LEADS}?view=open&layout=board`,
              }))} />
            </ChartCard>
            <ChartCard tone="cyan" icon={Hourglass} title="How old open leads are" note="Days since they arrived"
              table={{ head: ['Age', 'Leads'], rows: AGE_LABELS.map((a, i) => [a, s.age[i]!]) }}>
              <BarList labelWidth={96} rows={AGE_LABELS.map((a, i) => ({ label: a, value: s.age[i]!, color: RAMP[i]! }))} />
            </ChartCard>
            <ChartCard tone="red" icon={Flame} title="Open leads by temperature">
              <Split parts={s.temps} />
              <p className="mt-4 text-xs text-slate-500">Hot leads should be called first. Set the temperature from the lead or the table.</p>
            </ChartCard>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <ChartCard tone="amber" icon={Clock3} title="First reply to leads that came to Sellar" note="From arrival to the first call or message"
              table={{ head: ['Time to reply', 'Leads'], rows: REPLY_LABELS.map((r, i) => [r, s.reply.buckets[i]!]) }}>
              <div className="mb-4 flex flex-wrap gap-6">
                <div><p className="text-2xl font-semibold tabular-nums text-slate-900">{minutes(s.reply.median)}</p><p className="text-xs text-slate-500">Typical reply time</p></div>
                <div><p className="text-2xl font-semibold tabular-nums text-slate-900">{s.reply.withinHour === null ? 'None' : `${Math.round(s.reply.withinHour * 100)}%`}</p><p className="text-xs text-slate-500">Replied within an hour</p></div>
                <div><p className={cx('text-2xl font-semibold tabular-nums', s.reply.buckets[5] ? 'text-red-700' : 'text-slate-900')}>{s.reply.buckets[5]}</p><p className="text-xs text-slate-500">Open, never called</p></div>
              </div>
              <BarList labelWidth={104} rows={REPLY_LABELS.map((r, i) => ({ label: r, value: s.reply.buckets[i]!, color: i === 5 ? '#94a3b8' : RAMP[i]! }))} />
            </ChartCard>
            <ChartCard tone="blue" icon={MapPin} title="Where leads come from" table={{
              head: ['Source', 'Leads', 'Signed up', 'Paid', 'Paid %'],
              rows: s.sources.map((r) => [SOURCE_LABEL[r.source], r.leads, r.signed, r.paid, pct(r.paid, r.leads)]),
            }}>
              <SimpleTable head={['Source', 'Leads', 'Signed up', 'Paid', 'Paid %']} empty="No leads yet."
                rows={s.sources.map((r) => [
                  <span key="s" className="flex items-center gap-2"><span className="h-2 w-2 rounded-full" style={{ background: r.source === 'agent' ? OWNER_COLOR.agent : OWNER_COLOR.sellar }} aria-hidden />{SOURCE_LABEL[r.source]}</span>,
                  r.leads, r.signed, r.paid, pct(r.paid, r.leads),
                ])} />
            </ChartCard>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <ChartCard tone="cyan" icon={Headset} title="Callers" note="Sellar's leads assigned to each caller" action={<Link to={ROUTES.CRM_TEAM} className="text-xs font-medium text-blue-700 hover:underline">Sales team</Link>}>
              <SimpleTable head={['Caller', 'Open', 'Due today', 'Overdue', 'Worked today', 'Signed up']} empty="No callers yet. Add them under Sales team."
                rows={s.callers.map((c) => [c.name, c.open, c.due, <span key="o" className={cx(c.overdue > 0 && 'font-semibold text-red-700')}>{c.overdue}</span>, c.touchedToday, c.signed])} />
            </ChartCard>
            <ChartCard tone="magenta" icon={Handshake} title="Partners" note="Most paid shops first; all partners' leads, whatever the filter">
              <SimpleTable head={['Partner', 'Leads', 'Added 30d', 'Holds', 'Lapsed', 'Signed', 'Paid']} empty="No partner leads yet."
                rows={s.partners.map((p) => [p.name, p.leads, p.added30, p.activeHolds,
                  <span key="l" className={cx(p.lapsed > 0 && 'text-amber-800')}>{p.lapsed}</span>, p.signed, <span key="p" className="font-semibold">{p.paid}</span>])} />
            </ChartCard>
          </div>
        </>
      )}
    </div>
  );
}

function delta(m: { now: number; before: number }) {
  const d = m.now - m.before;
  return d === 0 ? 'Same as last month so far' : `${d > 0 ? '+' : ''}${d} on last month so far`;
}

function SimpleTable({ head, rows, empty }: { head: string[]; rows: React.ReactNode[][]; empty: string }) {
  if (!rows.length) return <div className="flex items-center gap-2 py-6 text-sm text-slate-500"><Inbox size={16} aria-hidden />{empty}</div>;
  return (
    <div className="-mx-4 overflow-x-auto">
      <table className="w-full min-w-[460px] text-sm">
        <thead className="bg-sunken text-left text-xs font-semibold text-slate-600">
          <tr>{head.map((h, i) => <th key={h} scope="col" className={cx('px-4 py-2', i > 0 && 'text-right')}>{h}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((r, i) => (
            <tr key={i}>{r.map((c, j) => <td key={j} className={cx('px-4 py-2', j > 0 ? 'text-right tabular-nums text-slate-700' : 'max-w-[200px] truncate font-medium text-slate-900')}>{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

