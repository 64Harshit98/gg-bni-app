// Partner (Sellar Saathi) area: Dashboard, Today, Leads, Shops, Earnings and Account.
// Phone: bottom nav. Desktop: a sidebar. Only signed-in partners (role agent or agency) get in.
// The partner's leads, wallet and shops load once here and reach every page through the outlet context.
import { useMemo } from 'react';
import { NavLink, Navigate, Outlet } from 'react-router-dom';
import { CalendarCheck, IndianRupee, LayoutDashboard, LogOut, Store, UserRound, Users, type LucideIcon } from 'lucide-react';
import { useAuth } from '../context/auth-context';
import { ROUTES } from '../constants/routes.constants';
import { useLeads } from '../lib/crm/hooks';
import { todayPlan } from '../lib/crm/views';
import PageLoader from '../Components/PageLoader';
import { Avatar, cx } from '../Pages/Crm/ui';
import { isPartnerRole, partnerLogOut, partnerProgress, usePartnerShops, usePartnerWallet, type PartnerOutlet, type PartnerProgress } from './partnerData';
import { RewardStrip, TierMedal } from './TierParts';

const NAV: { to: string; label: string; short?: string; icon: LucideIcon; end?: boolean; badge?: boolean }[] = [
  { to: ROUTES.PARTNER_HOME, label: 'Dashboard', short: 'Home', icon: LayoutDashboard, end: true },
  { to: ROUTES.PARTNER_TODAY, label: 'Today', icon: CalendarCheck, badge: true },
  { to: ROUTES.PARTNER_LEADS, label: 'Leads', icon: Users },
  { to: ROUTES.PARTNER_SHOPS, label: 'Shops', icon: Store },
  { to: ROUTES.PARTNER_EARNINGS, label: 'Earnings', icon: IndianRupee },
  { to: ROUTES.PARTNER_ACCOUNT, label: 'Account', icon: UserRound },
];

export default function PartnerShell() {
  const { currentUser, loading } = useAuth();
  const uid = isPartnerRole(currentUser?.role as string) ? currentUser!.uid : '';
  const leads = useLeads(uid ? { kind: 'agent', uid } : null);
  const left = useMemo(() => todayPlan(leads.data).left, [leads.data]);
  const wallet = usePartnerWallet(uid);
  const shops = usePartnerShops(uid);
  const progress = useMemo<PartnerProgress>(() => ({
    ...partnerProgress(wallet.agent?.tier, shops.shops, wallet.lines, wallet.oldCommissions),
    loading: wallet.loading || shops.loading,
  }), [wallet.agent?.tier, wallet.lines, wallet.oldCommissions, wallet.loading, shops.shops, shops.loading]);
  const outlet = useMemo<PartnerOutlet>(() => ({ uid, leads, wallet, shops, progress }), [uid, leads, wallet, shops, progress]);

  if (loading) return <div className="min-h-dvh bg-canvas"><PageLoader /></div>;
  if (!currentUser) return <Navigate to={ROUTES.LANDING} replace />;
  if (!uid) return <Navigate to={ROUTES.UNAUTHORIZED} replace />;

  const badge = (n: { badge?: boolean }) => (n.badge && left > 0 ? left : 0);
  const name = currentUser.name || 'Partner';

  return (
    <div className="flex h-dvh bg-canvas font-sans text-slate-900">
      <aside className="hidden w-[232px] shrink-0 flex-col border-r border-line bg-white md:flex">
        <div className="px-5 pb-5 pt-6 leading-none">
          <p className="text-2xl font-semibold tracking-wide text-blue-600">SELLAR</p>
          <p className="mt-1 text-[11px] font-semibold tracking-[0.15em] text-slate-500">SAATHI</p>
        </div>
        <nav aria-label="Partner" className="flex-1 space-y-1 px-3">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end}
              className={({ isActive }) => cx('flex h-10 items-center gap-3 rounded-sm px-3 text-sm font-medium',
                isActive ? 'bg-blue-50 text-blue-700' : 'text-slate-700 hover:bg-sunken')}>
              <n.icon size={18} strokeWidth={1.8} aria-hidden />
              <span className="flex-1">{n.label}</span>
              {badge(n) > 0 && (
                <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1.5 text-[11px] font-semibold tabular-nums text-white"
                  aria-label={`${badge(n)} left today`}>{badge(n)}</span>
              )}
            </NavLink>
          ))}
        </nav>
        <RewardStrip progress={progress} variant="sidebar" />
        <div className="m-3 mt-0 flex items-center gap-3 rounded-sm bg-sunken p-3">
          <span className="relative">
            <Avatar name={name} size={32} />
            <span className="absolute -bottom-1 -right-1"><TierMedal tier={progress.standing.tier} size={16} /></span>
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-slate-900">{name}</p>
            <p className="text-xs text-slate-500">{progress.standing.tier.name} partner</p>
          </div>
          <button type="button" onClick={partnerLogOut} aria-label="Log out" title="Log out"
            className="rounded-sm p-1.5 text-slate-500 hover:bg-white hover:text-slate-800">
            <LogOut size={18} aria-hidden />
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Phones: tier and next reward on every page. */}
        <RewardStrip progress={progress} variant="phone" />
        {/* Dashboard, Today and Account scroll here; the leads pages scroll inside themselves. */}
        <main className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <Outlet context={outlet} />
        </main>
        <nav aria-label="Partner" className="grid shrink-0 grid-cols-6 border-t border-line bg-white pb-[env(safe-area-inset-bottom)] md:hidden">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end}
              className={({ isActive }) => cx('relative flex h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-medium',
                isActive ? 'text-blue-700' : 'text-slate-500')}>
              <span className="relative">
                <n.icon size={20} aria-hidden />
                {badge(n) > 0 && (
                  <span className="absolute -right-2.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-semibold tabular-nums text-white"
                    aria-label={`${badge(n)} left today`}>{badge(n)}</span>
                )}
              </span>
              {n.short || n.label}
            </NavLink>
          ))}
        </nav>
      </div>
    </div>
  );
}
