import React, { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  LayoutGrid, Building2, LineChart, MessageSquare, Ticket,
  Users, Tag, MessageCircle, Menu, X, Receipt, BellRing, Gift, Database,
  Contact, Headset, PanelLeftClose, PanelLeftOpen, LogOut, ChartColumn,
  Handshake, Store, Wallet, Settings2,
} from 'lucide-react';
import { signOut } from 'firebase/auth';
import { auth } from '../lib/Firebase';
import { useSellarRole } from '../lib/crm/hooks';
import { useAuth } from '../context/auth-context';
import { ROUTES } from '../constants/routes.constants';
import { isSuperAdmin } from '../constants/superAdmin';
import PageLoader from '../Components/PageLoader';
import { companyStatus, loadCompanies, loadOpenAlertCount, loadTicketSummary } from '../Pages/Account/superAdmin/data';

/** staff: callers and CRM admins see it too. crmAdmin: CRM admins see it too. */
type NavItem = { label: string; to: string; icon: React.ElementType; end?: boolean; staff?: boolean; crmAdmin?: boolean };

const NAV_GROUPS: { title?: string; items: NavItem[] }[] = [
  {
    items: [{ label: 'Dashboard', to: ROUTES.SUPER_ADMINHUB, icon: LayoutGrid, end: true }],
  },
  {
    title: 'Customers',
    items: [
      { label: 'Companies', to: ROUTES.SUPER_ADMIN, icon: Building2 },
      { label: 'Usage Activity', to: ROUTES.SUPER_ADMIN_BILLING, icon: Receipt },
      { label: 'Firestore Usage', to: ROUTES.SUPER_ADMIN_USAGE, icon: Database },
    ],
  },
  {
    title: 'Sellar Saathi CRM',
    items: [
      { label: 'CRM dashboard', to: ROUTES.CRM_OVERVIEW, icon: ChartColumn, crmAdmin: true },
      { label: 'Leads', to: ROUTES.CRM_LEADS, icon: Contact, staff: true },
      { label: 'Sales team', to: ROUTES.CRM_TEAM, icon: Headset },
    ],
  },
  {
    title: 'Sellar Saathi money',
    items: [
      { label: 'Partners and KYC', to: ROUTES.SAATHI_PARTNERS, icon: Handshake },
      { label: 'Shops and ownership', to: ROUTES.SAATHI_SHOPS, icon: Store },
      { label: 'Payouts', to: ROUTES.SAATHI_PAYOUTS, icon: Wallet },
      { label: 'Saathi settings', to: ROUTES.SAATHI_SETTINGS, icon: Settings2 },
    ],
  },
  {
    title: 'Sales',
    items: [
      { label: 'Alerts & Flags', to: ROUTES.SUPER_ADMIN_ALERTS, icon: BellRing },
      { label: 'App Signups', to: ROUTES.APP_LEADS, icon: LineChart },
      { label: 'Website Enquiries', to: ROUTES.WEBSITE_QUERY, icon: MessageSquare },
      { label: 'Agents & Partners', to: ROUTES.AGENT_DASHBOARD, icon: Users },
      { label: 'Coupons', to: ROUTES.SUPER_ADMIN_COUPONS, icon: Tag },
    ],
  },
  {
    title: 'Support',
    items: [{ label: 'Support Tickets', to: ROUTES.SUPPORT_TICKET, icon: Ticket }],
  },
  {
    title: 'Settings',
    items: [
      { label: 'WhatsApp Setup', to: ROUTES.SUPER_ADMIN_WHATSAPP, icon: MessageCircle },
      { label: 'Free Plan Move', to: ROUTES.SUPER_ADMIN_FREE_PLAN, icon: Gift },
    ],
  },
];

// What each sidebar count means, and its colour.
const BADGES: Record<string, { title: string; cls: string }> = {
  [ROUTES.SUPER_ADMIN]: { title: 'Plans expiring within 7 days', cls: 'bg-amber-100 text-amber-800' },
  [ROUTES.SUPPORT_TICKET]: { title: 'Open tickets', cls: 'bg-red-100 text-red-700' },
  [ROUTES.SUPER_ADMIN_ALERTS]: { title: 'Shops for Sellar to call', cls: 'bg-red-100 text-red-700' },
};

const COLLAPSE_KEY = 'superAdmin:sidebarCollapsed';

// Shell + access guard for every super-admin page. Pages rendered inside
// this layout can assume a signed-in super admin.
const SuperAdminLayout: React.FC = () => {
  const { currentUser, loading } = useAuth();
  const location = useLocation();
  const [drawerOpen, setDrawerOpen] = useState(false);
  // Desktop sidebar folds to an icon strip; remembered on this device.
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSE_KEY) === '1');
  const toggleCollapsed = () => setCollapsed((c) => { localStorage.setItem(COLLAPSE_KEY, c ? '0' : '1'); return !c; });

  const [badges, setBadges] = useState<Record<string, number>>({});

  // Close the mobile drawer after navigating.
  useEffect(() => { setDrawerOpen(false); }, [location.pathname]);

  // Sidebar counts; the loaders are cached so this doesn't refetch on every page.
  const isAdmin = !!currentUser && isSuperAdmin(currentUser.uid);
  // Sellar's callers and CRM admins (sellarRole claim) get the CRM pages only.
  const { role: sellarRole, ready: roleReady } = useSellarRole();
  const isStaff = !isAdmin && !!sellarRole;
  useEffect(() => {
    if (!isAdmin) return;
    Promise.all([loadCompanies(), loadTicketSummary(), loadOpenAlertCount()]).then(([companies, tickets, alerts]) => {
      setBadges({
        [ROUTES.SUPER_ADMIN_ALERTS]: alerts,
        [ROUTES.SUPER_ADMIN]: companies.filter(c => !c.isTestAccount && companyStatus(c) === 'expiring').length,
        [ROUTES.SUPPORT_TICKET]: tickets.open,
      });
    }).catch(err => console.error('Sidebar badge load failed:', err));
  }, [isAdmin, location.pathname]);

  if (loading || (!isAdmin && !roleReady)) return <div className="min-h-screen bg-gray-100"><PageLoader /></div>;

  const crmPath = location.pathname.startsWith(ROUTES.CRM_LEADS)
    || (sellarRole === 'admin' && location.pathname.startsWith(ROUTES.CRM_OVERVIEW));
  if (!currentUser || !(isAdmin || (isStaff && crmPath))) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-100">
        <div className="text-center">
          <div className="text-5xl mb-3">⛔</div>
          <p className="text-red-500 font-bold text-xl">ACCESS DENIED</p>
        </div>
      </div>
    );
  }

  const initial = (currentUser.name || 'A').trim().charAt(0).toUpperCase();

  const roleLabel = isAdmin ? 'Super admin' : sellarRole === 'admin' ? 'CRM admin' : 'Caller';
  const groups = NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => isAdmin || i.staff || (i.crmAdmin && sellarRole === 'admin')) })).filter((g) => g.items.length);

  /** `mini`: the folded desktop strip, icons only with the names as tooltips. */
  const sidebar = (mini: boolean, canFold: boolean) => (
    <div className="flex flex-col h-full">
      <div className={mini ? 'flex flex-col items-center gap-3 pt-5 pb-4' : 'flex items-start gap-2 px-5 pt-6 pb-5'}>
        {mini ? (
          <p className="text-xl font-semibold text-blue-600 leading-none" aria-label="Sellar super admin">S</p>
        ) : (
          <div className="flex-1 min-w-0">
            <p className="text-2xl font-bold tracking-wide text-blue-600 leading-none">SELLAR</p>
            <p className="text-[11px] font-semibold tracking-[0.15em] text-gray-500 mt-1">SUPER ADMIN</p>
          </div>
        )}
        {canFold && (
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-label={mini ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!mini}
            title={mini ? 'Expand sidebar' : 'Collapse sidebar'}
            className="p-1.5 -mr-1 rounded-md text-gray-500 hover:bg-gray-100 hover:text-gray-800"
          >
            {mini ? <PanelLeftOpen className="w-[18px] h-[18px]" /> : <PanelLeftClose className="w-[18px] h-[18px]" />}
          </button>
        )}
      </div>

      <nav aria-label="Super admin" className={`flex-1 overflow-y-auto overflow-x-hidden ${mini ? 'px-2' : 'px-3'}`}>
        {groups.map((group, gi) => (
          <div key={group.title || gi} className={gi > 0 ? (mini ? 'mt-2 pt-2 border-t border-gray-100' : 'mt-4') : ''}>
            {group.title && !mini && (
              <p className="px-3 pb-1 text-[11px] font-bold uppercase tracking-wider text-gray-500">{group.title}</p>
            )}
            <div className="space-y-1">
              {group.items.map(({ label, to, icon: Icon, end }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={end}
                  title={mini ? (badges[to] ? `${label} (${badges[to]})` : label) : undefined}
                  className={({ isActive }) =>
                    `relative flex items-center rounded-lg text-sm transition-colors ${mini ? 'justify-center h-10' : 'gap-3 px-3 py-2.5'} ${isActive
                      ? 'bg-blue-50 text-blue-700 font-semibold before:absolute before:left-0 before:top-2 before:bottom-2 before:w-1 before:rounded-full before:bg-blue-600'
                      : 'font-medium text-gray-700 hover:bg-gray-100'}`
                  }
                >
                  <Icon className="w-[18px] h-[18px] shrink-0" strokeWidth={1.8} aria-hidden />
                  <span className={mini ? 'sr-only' : 'truncate flex-1'}>{label}</span>
                  {!!badges[to] && (mini ? (
                    <span
                      aria-hidden
                      className={`absolute top-1.5 right-1.5 w-2 h-2 rounded-full ${to === ROUTES.SUPER_ADMIN ? 'bg-amber-500' : 'bg-red-500'}`}
                    />
                  ) : (
                    <span
                      title={BADGES[to]?.title}
                      aria-label={BADGES[to] ? `${badges[to]}: ${BADGES[to].title}` : undefined}
                      className={`text-[11px] font-bold rounded-full min-w-[20px] h-5 px-1.5 flex items-center justify-center ${BADGES[to]?.cls ?? ''}`}
                    >
                      {badges[to]}
                    </span>
                  ))}
                </NavLink>
              ))}
            </div>
          </div>
        ))}
      </nav>

      <div className={mini ? 'm-2 py-2 flex flex-col items-center gap-2' : 'm-3 p-3 rounded-lg bg-gray-50 border border-gray-100 flex items-center gap-3'}
        title={mini ? `${currentUser.name || 'Admin'}, ${roleLabel}` : undefined}>
        <div className="w-9 h-9 rounded-full bg-blue-600 text-white flex items-center justify-center font-semibold shrink-0">
          {initial}
        </div>
        {!mini && (
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-gray-900 truncate">{currentUser.name || 'Admin'}</p>
            <p className="text-xs text-gray-500">{roleLabel}</p>
          </div>
        )}
        <button type="button" onClick={() => void signOut(auth)} aria-label="Log out" title="Log out"
          className="p-1.5 rounded-md text-gray-500 hover:bg-gray-200 hover:text-gray-800 shrink-0">
          <LogOut className="w-[18px] h-[18px]" aria-hidden />
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-gray-100 md:flex">
      {/* Desktop sidebar */}
      <aside className={`hidden md:block shrink-0 bg-white border-r border-gray-200 sticky top-0 h-screen transition-[width] duration-200 motion-reduce:transition-none ${collapsed ? 'w-16' : 'w-60'}`}>
        {sidebar(collapsed, true)}
      </aside>

      {/* Mobile top bar */}
      <div className="md:hidden sticky top-0 z-30 flex items-center gap-3 bg-white border-b border-gray-200 px-4 h-14">
        <button
          onClick={() => setDrawerOpen(true)}
          className="p-1.5 -ml-1.5 rounded-md text-gray-600 hover:bg-gray-100"
          aria-label="Open menu"
        >
          <Menu className="w-5 h-5" />
        </button>
        <p className="text-lg font-semibold tracking-wide text-blue-600">SELLAR</p>
        <p className="text-[10px] font-semibold tracking-[0.15em] text-gray-500 mt-0.5">SUPER ADMIN</p>
      </div>

      {/* Mobile drawer */}
      {drawerOpen && (
        <div className="md:hidden fixed inset-0 z-40">
          <div className="absolute inset-0 bg-black/30" onClick={() => setDrawerOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-64 bg-white shadow-xl">
            <button
              onClick={() => setDrawerOpen(false)}
              className="absolute top-4 right-3 p-1.5 rounded-md text-gray-500 hover:bg-gray-100"
              aria-label="Close menu"
            >
              <X className="w-5 h-5" />
            </button>
            {sidebar(false, false)}
          </aside>
        </div>
      )}

      <main className="flex-1 min-w-0">
        <Outlet />
      </main>
    </div>
  );
};

export default SuperAdminLayout;
