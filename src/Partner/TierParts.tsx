// Tier look and reward progress for partners: badge, medal, the always-on reward strip,
// the tier card and the two reward meters.
import { Link } from 'react-router-dom';
import { Award, CalendarClock, Check, ChevronRight, Gem, Gift, Lock, Store, TrendingUp, Users } from 'lucide-react';
import { ROUTES } from '../constants/routes.constants';
import { LEAD_REWARDS_FROM, quarterOf, type Meter, type Tier } from '../lib/saathi/tiers';
import { cx } from '../Pages/Crm/ui';
import type { PartnerProgress } from './partnerData';

const pctText = (r: number) => `${Math.round(r * 100)}%`;
const shops = (n: number) => `${n} ${n === 1 ? 'shop' : 'shops'}`;

export function TierMedal({ tier, size = 40 }: { tier: Tier; size?: number }) {
  const Icon = tier.name === 'Diamond' ? Gem : Award;
  return (
    <span className="flex shrink-0 items-center justify-center rounded-full text-white ring-2 ring-white/70"
      style={{ width: size, height: size, background: `linear-gradient(145deg, ${tier.theme.accent}, ${tier.theme.solid})` }} aria-hidden>
      <Icon size={size * 0.5} strokeWidth={2} />
    </span>
  );
}

export function TierBadge({ tier, className }: { tier: Tier; className?: string }) {
  return (
    <span className={cx('inline-flex h-7 items-center gap-1.5 rounded-full border pl-1 pr-2.5 text-xs font-semibold', className)}
      style={{ background: tier.theme.tint, color: tier.theme.ink, borderColor: tier.theme.accent }}>
      <TierMedal tier={tier} size={20} />{tier.name} partner
    </span>
  );
}

/** The next reward in one line: shop meter first, as it moves with every paid shop. */
function nextReward(p: PartnerProgress): { text: string; meter: Meter } {
  const m = p.shopMeter;
  if (m.next === null) return { text: `${shops(m.count)} sold`, meter: m };
  return { text: m.left === 1 ? `1 more paid shop to the ${m.next}-shop prize` : `${m.left} more paid shops to the ${m.next}-shop prize`, meter: m };
}

function Bar({ pct, color, track = '#ffffff', className }: { pct: number; color: string; track?: string; className?: string }) {
  return (
    <div className={cx('h-2 overflow-hidden rounded-full', className)} style={{ background: track }}
      role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct * 100)}>
      <div className="h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none" style={{ width: pctText(pct), background: color }} />
    </div>
  );
}

/** Always on screen: a strip on phones (top of every page), a card in the desktop sidebar. */
export function RewardStrip({ progress, variant }: { progress: PartnerProgress; variant: 'phone' | 'sidebar' }) {
  const t = progress.standing.tier;
  const r = nextReward(progress);
  const href = `${ROUTES.PARTNER_HOME}#rewards`;
  if (progress.loading) return variant === 'phone' ? <div className="h-12 shrink-0 animate-pulse bg-sunken motion-reduce:animate-none md:hidden" /> : null;
  if (variant === 'phone') {
    return (
      <Link to={href} className="flex h-12 shrink-0 items-center gap-2.5 border-b px-3 md:hidden" style={{ background: t.theme.tint, borderColor: t.theme.accent }}
        aria-label={`${t.name} partner. ${r.text}. Open rewards`}>
        <TierMedal tier={t} size={28} />
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 truncate text-xs font-semibold" style={{ color: t.theme.ink }}>
            {t.name}<span className="font-normal text-slate-600">· {r.text}</span>
          </p>
          <Bar pct={r.meter.pct} color={t.theme.solid} className="mt-1 h-1.5" />
        </div>
        <span className="shrink-0 text-xs font-semibold tabular-nums" style={{ color: t.theme.ink }}>{r.meter.count}/{r.meter.next ?? r.meter.count}</span>
        <ChevronRight size={16} className="shrink-0 text-slate-500" aria-hidden />
      </Link>
    );
  }
  return (
    <Link to={href} className="mx-3 mb-2 block rounded-sm border p-3 hover:shadow-card" style={{ background: t.theme.tint, borderColor: t.theme.accent }}>
      <div className="flex items-center gap-2">
        <TierMedal tier={t} size={32} />
        <div className="min-w-0">
          <p className="text-sm font-semibold" style={{ color: t.theme.ink }}>{t.name} partner</p>
          <p className="text-[11px] text-slate-600">{Math.round(t.renewal * 100)}% on renewals</p>
        </div>
      </div>
      <p className="mt-2.5 flex items-center gap-1 text-xs font-medium text-slate-700"><Gift size={13} aria-hidden />{r.text}</p>
      <Bar pct={r.meter.pct} color={t.theme.solid} className="mt-1.5" />
      {progress.standing.next && (
        <>
          <p className="mt-2.5 text-xs font-medium text-slate-700">To {progress.standing.next.name}: {pctText(progress.standing.pct)}</p>
          <Bar pct={progress.standing.pct} color={progress.standing.next.theme.solid} className="mt-1.5" />
        </>
      )}
    </Link>
  );
}

/** Dashboard: where the partner stands, what the tier gives, and what the next one needs. */
export function TierCard({ progress }: { progress: PartnerProgress }) {
  const { tier, next, sales, active, silverThisMonth, ready } = progress.standing;
  const q = quarterOf(new Date());
  return (
    <section aria-label="Your tier" className="overflow-hidden rounded-sm border shadow-card" style={{ borderColor: tier.theme.accent }}>
      <div className="flex items-center gap-3 p-4 text-white" style={{ background: `linear-gradient(120deg, ${tier.theme.solid} 0%, ${tier.theme.solid} 60%, ${tier.theme.mid} 100%)` }}>
        <TierMedal tier={tier} size={52} />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium text-white/80">Your tier</p>
          <h2 className="text-2xl font-semibold">{tier.name}</h2>
        </div>
        <div className="text-right">
          <p className="text-2xl font-semibold tabular-nums">{Math.round(tier.renewal * 100)}%</p>
          <p className="text-xs text-white/80">on renewals</p>
        </div>
      </div>
      <div className="space-y-4 p-4" style={{ background: tier.theme.tint }}>
        <ul className="grid gap-2 text-sm sm:grid-cols-3">
          <Perk icon={TrendingUp} on text={`${Math.round(tier.renewal * 100)}% commission on renewals`} />
          <Perk icon={Users} on={tier.leads > 0} text={tier.leads ? `${tier.leads} Sellar leads a month` : 'Sellar leads from Gold'} />
          <Perk icon={Store} on={tier.handovers} text={tier.handovers ? "Sellar's lapsed shops handed to you" : 'Shop handovers from Gold'} />
        </ul>

        {next ? (
          <div className="rounded-sm border border-white bg-white/80 p-3">
            <div className="flex flex-wrap items-baseline gap-2">
              <p className="flex-1 text-sm font-semibold text-slate-900">
                {ready ? `You've done enough for ${next.name}` : `Next: ${next.name}`}
              </p>
              <p className="flex items-center gap-1 text-xs text-slate-600"><CalendarClock size={13} aria-hidden />
                Checked {q.end.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}, {q.daysLeft} days left
              </p>
            </div>
            <p className="mt-0.5 text-xs text-slate-600">
              {next.name} pays {Math.round(next.renewal * 100)}% on renewals{next.leads ? ` and gives ${next.leads} Sellar leads a month` : ''}. You need both:
            </p>
            <div className="mt-3 space-y-3">
              {sales && <GoalRow goal={sales} color={next.theme.solid} hint={`${next.sales} a month, counted over the quarter`} />}
              {active && <GoalRow goal={active} color={next.theme.solid} hint="Shops with a paid plan running" />}
              {silverThisMonth && silverThisMonth.left > 0 && (
                <p className="rounded-sm bg-sunken px-2.5 py-2 text-xs text-slate-700">
                  Shortcut to Silver: make {silverThisMonth.left} more paid {silverThisMonth.left === 1 ? 'sale' : 'sales'} this month ({silverThisMonth.have} of {silverThisMonth.need}) and keep 10 shops active.
                </p>
              )}
            </div>
          </div>
        ) : (
          <p className="rounded-sm bg-white/80 p-3 text-sm font-medium text-slate-800">Diamond is the top tier. Keep your sales and active shops up to stay here.</p>
        )}
        <p className="text-[11px] text-slate-600">
          Tiers move up on the last day of each quarter. Moving down needs two weak quarters in a row. Sales count new POS, Catalogue and Enterprise shops; not Calci, offers, add-ons or renewals.
        </p>
      </div>
    </section>
  );
}

function Perk({ icon: Icon, on, text }: { icon: typeof Award; on: boolean; text: string }) {
  return (
    <li className={cx('flex items-center gap-2 rounded-sm bg-white/80 px-2.5 py-2', !on && 'text-slate-500')}>
      {on ? <Icon size={15} className="shrink-0 text-emerald-700" aria-hidden /> : <Lock size={14} className="shrink-0 text-slate-400" aria-hidden />}
      <span className="min-w-0 text-xs font-medium">{text}</span>
    </li>
  );
}

function GoalRow({ goal, color, hint }: { goal: { label: string; have: number; need: number; pct: number; left: number }; color: string; hint: string }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="font-medium text-slate-800">{goal.label}</span>
        <span className="tabular-nums text-slate-700">
          {goal.left === 0 ? <span className="inline-flex items-center gap-1 font-semibold text-emerald-700"><Check size={13} aria-hidden />Done</span> : <><span className="font-semibold text-slate-900">{goal.have}</span> of {goal.need}</>}
        </span>
      </div>
      <Bar pct={goal.pct} color={color} track="#e5e9f2" className="mt-1" />
      <p className="mt-0.5 text-[11px] text-slate-500">{goal.left ? `${goal.left} to go. ` : ''}{hint}</p>
    </div>
  );
}

/** Two lifetime meters with their prize stops. */
export function RewardMeters({ progress }: { progress: PartnerProgress }) {
  const t = progress.standing.tier;
  return (
    <section id="rewards" aria-label="Rewards" className="scroll-mt-4 rounded-sm border border-t-4 border-line bg-white p-4 shadow-card" style={{ borderTopColor: t.theme.accent }}>
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-sm text-white" style={{ background: t.theme.solid }}><Gift size={16} aria-hidden /></span>
        <div className="flex-1">
          <h2 className="text-sm font-semibold text-slate-900">Rewards</h2>
          <p className="text-xs text-slate-500">A prize at every stop. Prizes are checked by Sellar before they are sent.</p>
        </div>
      </div>
      <div className="mt-4 grid gap-5 md:grid-cols-2">
        <MeterBlock title="Shop meter" what="Paid shops, all time" m={progress.shopMeter} color={t.theme.solid}
          note={`Calci and offer sales don't count. Sellar leads are part of the prize from ${LEAD_REWARDS_FROM} shops.`} />
        <MeterBlock title="Active meter" what="Shops active now" m={progress.activeMeter} color={t.theme.mid}
          note="Counted on the 1st of each month. Until shop activity checks start, a shop counts while its paid plan runs." />
      </div>
    </section>
  );
}

function MeterBlock({ title, what, m, color, note }: { title: string; what: string; m: Meter; color: string; note: string }) {
  // Show a window of stops around where the partner is.
  const i = m.next === null ? m.stops.length - 1 : m.stops.indexOf(m.next);
  const from = Math.max(0, i - 2);
  const win = m.stops.slice(from, from + 5);
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-sm font-semibold text-slate-900">{title}</p>
        <p className="text-xs text-slate-500">{what}</p>
      </div>
      <p className="mt-1 text-3xl font-semibold tabular-nums text-slate-900">{m.count}</p>
      <p className="text-xs text-slate-600">{m.next === null ? 'Every stop reached' : `${m.left} more to the ${m.next} stop`}</p>
      <Bar pct={m.pct} color={color} track="#eef1f6" className="mt-2 h-2.5" />
      <ol className="mt-2 flex justify-between gap-1" aria-label={`${title} stops`}>
        {win.map((s) => {
          const done = m.count >= s;
          const isNext = s === m.next;
          return (
            <li key={s} className="flex flex-col items-center gap-0.5">
              <span className={cx('flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-[10px] font-semibold tabular-nums',
                done ? 'text-white' : isNext ? 'border-2 bg-white text-slate-900' : 'border border-line bg-white text-slate-500')}
                style={done ? { background: color } : isNext ? { borderColor: color } : undefined}>
                {done ? <Check size={12} aria-hidden /> : s}
              </span>
              <span className={cx('text-[10px] tabular-nums', isNext ? 'font-semibold text-slate-900' : 'text-slate-500')}>{done ? s : isNext ? 'Next' : ''}</span>
            </li>
          );
        })}
      </ol>
      <p className="mt-2 text-[11px] text-slate-500">{note}</p>
    </div>
  );
}
