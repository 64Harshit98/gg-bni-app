// Partner Dashboard: money to withdraw, this month's line, partner code, today's work, then charts: stages, funnel,
// leads per week, earnings per month, leads other partners have too, and temperature.
import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight, BadgeIndianRupee, CalendarCheck, Flame, Funnel as FunnelIcon, History, Layers, TrendingUp, UserPlus, Users, Store, Wallet,
} from 'lucide-react';
import { ROUTES } from '../constants/routes.constants';
import { ACTIVITY_LABEL, OWNER_COLOR, STAGE_META, TEMP_META, agoText, isOpen, money, moneyShort, othersOn } from '../lib/crm/format';
import { funnel, monthlySum, weekly } from '../lib/crm/stats';
import { BarList, ChartCard, Columns, Funnel, Split, StatTile } from '../Pages/Crm/charts';
import { OPEN_STAGES, TEMPERATURES, type Lead } from '../lib/crm/types';
import { stageTotals, todayPlan, type TodayGroup } from '../lib/crm/views';
import { ErrorState, SkeletonRows, cx, useToast } from '../Pages/Crm/ui';
import { usePartnerOutlet } from './partnerData';
import { RewardMeters, TierBadge, TierCard } from './TierParts';
import { CodeBox, WithdrawButton } from './WalletParts';

const ADDED_SERIES = [{ name: 'Added by you', color: OWNER_COLOR.agent }, { name: 'From Sellar', color: OWNER_COLOR.sellar }];
/** Open leads by how many other partners have the same shop. */
const SHARED_LABELS = ['Only you', '1 other partner', '2 or more'];
const SHARED_COLORS = ['#047857', '#f59e0b', '#dc2626'];
const GROUP_COLOR: Record<TodayGroup, string> = {
  overdue: '#dc2626', today: '#f59e0b', given: '#155dfc', new: '#5a9cf0', pay: '#047857',
};
const leadHref = (l: Pick<Lead, 'id'>) => ROUTES.PARTNER_LEAD.replace(':leadId', l.id);

export default function PartnerHomePage() {
  const { leads, wallet, progress } = usePartnerOutlet();
  const tier = progress.standing.tier;
  const toast = useToast();
  const a = wallet.agent;
  const list = leads.data;

  const plan = useMemo(() => todayPlan(list), [list]);
  const open = useMemo(() => stageTotals(list, OPEN_STAGES), [list]);
  const month = useMemo(() => {
    const now = new Date();
    const inMonth = (d: Date | null) => !!d && d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
    return {
      label: now.toLocaleDateString('en-IN', { month: 'long' }),
      added: list.filter((l) => inMonth(l.createdAt)).length,
      signed: list.filter((l) => inMonth(l.system?.signedUpAt ?? null)).length,
      paid: list.filter((l) => inMonth(l.system?.paidAt ?? null)).length,
    };
  }, [list]);
  const charts = useMemo(() => {
    const now = new Date();
    return {
      weeks: weekly(list, (l) => l.createdAt, 8, now, 2, (l) => (l.source === 'agent' ? 0 : 1)),
      funnel: funnel(list),
      shared: list.filter((l) => isOpen(l)).reduce((out, l) => { out[Math.min(2, othersOn(l))]! += 1; return out; }, [0, 0, 0]),
      temps: TEMPERATURES.map((t) => ({ label: TEMP_META[t].label, value: list.filter((l) => isOpen(l) && l.temperature === t).length, color: TEMP_META[t].color })),
    };
  }, [list]);
  const earned = useMemo(() => [
    ...wallet.lines.filter((l) => l.type !== 'opening_balance' && l.status !== 'reversed' && l.status !== 'forfeited')
      .map((l) => ({ date: l.createdAt, amount: l.amount })),
    ...wallet.oldCommissions.map((c) => ({ date: c.date, amount: c.amount })),
  ], [wallet.lines, wallet.oldCommissions]);
  const earnings = useMemo(() => monthlySum(earned, (c) => c.date, (c) => c.amount, 6, new Date()), [earned]);
  const b = a?.balances;
  const recent = useMemo(() => [...list].filter((l) => l.lastActivityAt)
    .sort((x, y) => y.lastActivityAt!.getTime() - x.lastActivityAt!.getTime()).slice(0, 6), [list]);

  const first = (a?.name || '').split(/\s+/)[0];
  const total = plan.left + plan.done.length;

  return (
    <div className="mx-auto w-full max-w-6xl space-y-4 p-4 md:p-8">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-semibold text-slate-900">{first ? `Hello, ${first}` : 'Dashboard'}</h1>
          {!progress.loading && <TierBadge tier={tier} />}
        </div>
        <p className="text-sm text-slate-500">{new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}</p>
      </div>

      {wallet.error && <ErrorState text={wallet.error} onRetry={() => window.location.reload()} />}

      <div className="grid gap-4 lg:grid-cols-[1.35fr_1fr]">
        {/* Earnings */}
        <section aria-label="Earnings" className="rounded-sm p-4 text-white shadow-card md:p-5"
          style={{ background: `linear-gradient(125deg, ${tier.theme.solid} 0%, ${tier.theme.solid} 55%, ${tier.theme.mid} 100%)` }}>
          {wallet.loading ? <div className="h-28 animate-pulse rounded-sm bg-white/20 motion-reduce:animate-none" /> : (
            <>
              <div className="flex flex-wrap items-end gap-3">
                <div className="mr-auto">
                  <p className="flex items-center gap-1.5 text-xs font-medium text-white/80"><Wallet size={14} aria-hidden />Available to withdraw</p>
                  <p className="text-4xl font-semibold tabular-nums">{money(b?.available || 0)}</p>
                </div>
                <WithdrawButton wallet={wallet} toast={toast.show} className="border-white! bg-white! hover:bg-white/90! disabled:opacity-70" style={{ color: tier.theme.solid }} />
              </div>
              {wallet.block && <p className="mt-1 text-xs text-white/80">{wallet.block}</p>}
              <dl className="mt-4 grid grid-cols-3 gap-2">
                <Figure label="This week" value={money(b?.pending || 0)} hint="Ready after Friday" />
                <Figure label="Renewal bonus" value={money(b?.bonusDue || 0)} hint="Due when your shops renew" />
                <Figure label="Paid so far" value={money(b?.paidTotal || 0)} hint="Sent to you" />
              </dl>
              {(b?.locked || 0) > 0 && (
                <p className="mt-2 rounded-sm bg-white/15 px-2.5 py-1.5 text-xs text-white">
                  <span className="font-semibold tabular-nums">{money(b!.locked)}</span> locked: renewals while you had no own sale last month. Your next sale unlocks it.
                </p>
              )}
              <LineBar used={wallet.line.used} amount={wallet.line.amount} />
              <Link to={ROUTES.PARTNER_EARNINGS} className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-white underline-offset-2 hover:underline">
                Earnings and payouts<ArrowRight size={14} aria-hidden />
              </Link>
            </>
          )}
        </section>

        <div className="space-y-4">
          <CodeBox code={a?.code || ''} toast={toast.show} className="border-t-4 border-t-violet-600 bg-violet-50!" />

          {/* Today */}
          <section aria-label="Today" className={cx('rounded-sm border border-t-4 border-line p-4 shadow-card',
            plan.left ? 'border-t-amber-500 bg-amber-50' : 'border-t-emerald-600 bg-emerald-50')}>
            <div className="flex items-center gap-2">
              <span className={cx('flex h-8 w-8 items-center justify-center rounded-sm text-white', plan.left ? 'bg-amber-600' : 'bg-emerald-700')}>
                <CalendarCheck size={16} aria-hidden />
              </span>
              <h2 className="flex-1 text-sm font-semibold text-slate-900">Today</h2>
              <Link to={ROUTES.PARTNER_TODAY} className="inline-flex items-center gap-1 text-sm font-medium text-blue-700 hover:underline">
                Open<ArrowRight size={14} aria-hidden />
              </Link>
            </div>
            {leads.loading ? <div className="mt-3 h-10 animate-pulse rounded-sm bg-sunken motion-reduce:animate-none" /> : total === 0 ? (
              <p className="mt-2 text-sm text-slate-500">Nothing due today. Add leads or set follow-ups to fill your day.</p>
            ) : (
              <>
                <p className="mt-2 text-sm text-slate-700">
                  <span className="text-lg font-semibold tabular-nums text-slate-900">{plan.left}</span> left of <span className="tabular-nums">{total}</span> today
                </p>
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-white" aria-hidden>
                  <div className="h-full rounded-full bg-emerald-600" style={{ width: `${total ? (plan.done.length / total) * 100 : 0}%` }} />
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {plan.groups.filter((g) => g.leads.length).map((g) => (
                    <Link key={g.key} to={`${ROUTES.PARTNER_TODAY}#${g.key}`}
                      className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-line bg-white px-2.5 text-xs font-medium text-slate-800 hover:shadow-card">
                      <span className="h-2 w-2 rounded-full" style={{ background: GROUP_COLOR[g.key] }} aria-hidden />
                      {g.label}<span className="font-semibold tabular-nums">{g.leads.length}</span>
                    </Link>
                  ))}
                </div>
              </>
            )}
          </section>
        </div>
      </div>

      {!progress.loading && (
        <div className="grid gap-4 lg:grid-cols-2">
          <TierCard progress={progress} />
          <RewardMeters progress={progress} />
        </div>
      )}

      {leads.error ? <ErrorState text={leads.error} /> : leads.loading ? <SkeletonRows rows={3} /> : (
        <>
          <div className="grid gap-4 lg:grid-cols-2">
            <ChartCard tone="violet" icon={Layers} title="Open leads by stage" note={`${moneyShort(open.reduce((s, t) => s + t.value, 0))} in all`}
              table={{ head: ['Stage', 'Leads', 'Value'], rows: open.map((t) => [STAGE_META[t.stage].label, t.count, money(t.value)]) }}>
              {open.every((t) => !t.count)
                ? <p className="text-sm text-slate-500">No open leads. Add the shops you meet from Leads.</p>
                : <BarList rows={open.map((t) => ({
                  label: STAGE_META[t.stage].label, value: t.count, color: STAGE_META[t.stage].color,
                  href: `${ROUTES.PARTNER_LEADS}?view=all&layout=board`,
                  right: `${t.count} · ${moneyShort(t.value)}`, hint: `${t.count} ${t.count === 1 ? 'lead' : 'leads'}, ${money(t.value)}`,
                }))} />}
            </ChartCard>
            <ChartCard tone="blue" icon={FunnelIcon} title="From lead to paid" note="All your leads; the % is how many made it from the step before"
              table={{ head: ['Step', 'Leads'], rows: charts.funnel.map((f) => [f.label, f.value]) }}>
              <Funnel steps={charts.funnel} color={OWNER_COLOR.sellar} />
            </ChartCard>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <ChartCard tone="magenta" icon={TrendingUp} title="Leads added per week" note="Last 8 weeks" series={ADDED_SERIES}
              table={{ head: ['Week of', 'By you', 'From Sellar'], rows: charts.weeks.map((b) => [b.label, b.values[0]!, b.values[1]!]) }}>
              <Columns buckets={charts.weeks} series={ADDED_SERIES} />
            </ChartCard>
            <ChartCard tone="emerald" icon={BadgeIndianRupee} title="Earnings per month" note="Last 6 months, every commission"
              table={{ head: ['Month', 'Earned'], rows: earnings.map((b) => [b.label, money(b.values[0]!)]) }}>
              {earned.length
                ? <Columns buckets={earnings} series={[{ name: 'Earned', color: '#047857' }]} format={moneyShort} />
                : <p className="text-sm text-slate-500">No earnings yet. When a shop you brought pays, it shows here.</p>}
            </ChartCard>
          </div>

          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            <ChartCard tone="amber" icon={Users} title="Shared with other partners" note="Your open leads. The shop goes to whoever's code it signs up with."
              table={{ head: ['Other partners', 'Leads'], rows: SHARED_LABELS.map((h, i) => [h, charts.shared[i]!]) }}>
              <BarList labelWidth={110} rows={SHARED_LABELS.map((h, i) => ({ label: h, value: charts.shared[i]!, color: SHARED_COLORS[i]! }))} />
              {charts.shared[1]! + charts.shared[2]! > 0 && (
                <Link to={ROUTES.PARTNER_LEADS} className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-amber-800 hover:underline">
                  Get them signed up with your code first<ArrowRight size={14} aria-hidden />
                </Link>
              )}
            </ChartCard>
            <ChartCard tone="red" icon={Flame} title="Open leads by temperature">
              <Split parts={charts.temps} />
            </ChartCard>
            <section aria-label={`This month, ${month.label}`} className="space-y-2">
              <h2 className="text-sm font-semibold text-slate-900">{month.label} so far</h2>
              <div className="grid grid-cols-3 gap-2 lg:grid-cols-1">
                <StatTile tone="blue" icon={UserPlus} label="Leads added" value={month.added} hint="By you" />
                <StatTile tone="emerald" icon={Store} label="Signed up" value={month.signed} hint="Shops" />
                <StatTile tone="green" icon={BadgeIndianRupee} label="Paid" value={month.paid} hint="Shops" />
              </div>
            </section>
          </div>

          {/* Recent activity, desktop only */}
          <section aria-label="Recent activity" className="hidden rounded-sm border border-line bg-white p-4 shadow-card md:block">
            <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900"><History size={15} aria-hidden />Recent activity</h2>
            {!recent.length ? <p className="mt-2 text-sm text-slate-500">Nothing yet.</p> : (
              <ul className="mt-2 grid gap-x-6 divide-y divide-line lg:grid-cols-2 lg:divide-y-0">
                {recent.map((l) => (
                  <li key={l.id} className="lg:border-b lg:border-line">
                    <Link to={leadHref(l)} className="flex items-center gap-2 py-2 text-sm hover:bg-sunken/60">
                      <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: STAGE_META[l.system?.paidAt ? 'paid' : l.system?.signedUpAt ? 'signed_up' : l.stage].color }} aria-hidden />
                      <span className="min-w-0 flex-1 truncate font-medium text-slate-900">{l.businessName}</span>
                      <span className="shrink-0 text-xs text-slate-500">
                        {l.lastActivityType ? ACTIVITY_LABEL[l.lastActivityType] : ''}, {agoText(l.lastActivityAt)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
      {toast.node}
    </div>
  );
}

/** This month's commission line: 50% on sales under it, price minus ₹500 over it. */
function LineBar({ used, amount }: { used: number; amount: number }) {
  const pct = amount ? Math.min(1, used / amount) : 0;
  const over = Math.max(0, used - amount);
  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
        <p className="font-medium">This month's line</p>
        <p className="ml-auto tabular-nums text-white/90">{money(Math.min(used, amount))} of {money(amount)} done</p>
      </div>
      <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-white/25" role="progressbar" aria-label="This month's line"
        aria-valuemin={0} aria-valuemax={amount} aria-valuenow={Math.min(used, amount)}>
        <div className="h-full rounded-full bg-white" style={{ width: `${pct * 100}%` }} />
      </div>
      <p className="mt-1 text-xs text-white/80">
        {over > 0
          ? `Past the line by ${money(over)}: new 1-year sales now pay the price minus ₹500.`
          : 'New 1-year sales pay 50% up to the line, then the price minus ₹500.'}
      </p>
    </div>
  );
}

function Figure({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="min-w-0 rounded-sm bg-white/15 px-2.5 py-2">
      <dt className="truncate text-xs text-white/80">{label}</dt>
      <dd className="truncate text-base font-semibold tabular-nums">{value}</dd>
      <dd className="hidden truncate text-[11px] text-white/80 sm:block">{hint}</dd>
    </div>
  );
}
