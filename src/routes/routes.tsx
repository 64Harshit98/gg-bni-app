import { lazy, Suspense } from 'react';
import { createBrowserRouter, Navigate, RouterProvider } from 'react-router-dom';
import MainLayout from '../app/MainLayout';
import CatalogueLayout from '../app/CatalougeLayout';
import SuperAdminLayout from '../app/SuperAdminLayout';
import { ROUTES } from '../constants/routes.constants';
import { Permissions } from '../enums';
import PermissionWrapper from '../context/PermissionWrapper';
import { RequireSubscription } from '../UseComponents/RequiredSubscription';
import Loading from '../Pages/Loading/Loading';
import GlobalError from '../Components/GlobalError';
import { AppRegistry } from './AppRegistry';
import AppGuard from '../guards/AppGuard';
import RootLayout from './RootLayout';

// --- PUBLIC ROUTE IMPORTS ---
const Landing = lazy(() => import('../Pages/Auth/Landing'));
const Signup = lazy(() => import('../Pages/Auth/Signup'));
const BusInfo = lazy(() => import('../Pages/Auth/BusInfo'));
const ForgotPasswordPage = lazy(() => import('../Pages/Auth/ForgotPassword'));
const ResetPasswordPage = lazy(() => import('../Pages/Auth/ResetPassword'));
const DownloadBill = lazy(() => import('../Pages/Auth/DownloadBill'));
const SubscriptionPage = lazy(() => import('../Pages/Account/SubscriptionPage'));
const PaymentReturnPage = lazy(() => import('../Pages/Account/PaymentReturnPage'));
const DataExport = lazy(() => import('../Pages/Account/DataExport'));
const SuperAdminCompanies = lazy(() => import('../Pages/Account/SuperAdmin'));
const SuperAdminBillingActivity = lazy(() => import('../Pages/Account/SuperAdminBillingActivity'));
const SuperAdminUsage = lazy(() => import('../Pages/Account/SuperAdminUsage'));
const SuperAdminCoupons = lazy(() => import('../Pages/Account/SuperAdminCoupons'));
const SuperAdminWhatsapp = lazy(() => import('../Pages/Account/SuperAdminWhatsapp'));
const SuperAdminAlerts = lazy(() => import('../Pages/Account/SuperAdminAlerts'));
const SuperAdminFreePlan = lazy(() => import('../Pages/Account/SuperAdminFreePlan'));
// Customer-facing storefront: the Store page is the home; a category page also shows single products
const StorePage = lazy(() => import('../Catalogue/storefront/StorePage'));
const CategoryPage = lazy(() => import('../Catalogue/storefront/CategoryPage'));
const CartPage = lazy(() => import('../Catalogue/CheckOut'));
const UnauthorizedPage = lazy(() => import('../Pages/Unauthorized'));
const SuperAdminHub = lazy(() => import('../Pages/Account/SuperAdminHub'))
const WebsiteLeads = lazy(() => import('../Pages/Account/WebsiteLeads'))
const SuperAdminSupportTicket = lazy(() => import('../Pages/Account/SuperAdminSupportTicket'))
const LeadPage = lazy(() => import('../Pages/Account/LeadPage'))
const AgentSignup = lazy(() => import('../Pages/Auth/AgentSignup'))
const AgentDashboard = lazy(() => import('../Pages/Account/AgentDashboard'))
const PartnerShell = lazy(() => import('../Partner/PartnerShell'))
const PartnerLeadsPage = lazy(() => import('../Partner/crm/PartnerLeadsPage'))
const PartnerLeadPage = lazy(() => import('../Partner/crm/PartnerLeadPage'))
const PartnerHomePage = lazy(() => import('../Partner/PartnerHomePage'))
const PartnerTodayPage = lazy(() => import('../Partner/PartnerTodayPage'))
const PartnerAccountPage = lazy(() => import('../Partner/PartnerAccountPage'))
const PartnerShopsPage = lazy(() => import('../Partner/PartnerShopsPage'))
const PartnerEarningsPage = lazy(() => import('../Partner/PartnerEarningsPage'))
const PartnerWelcomePage = lazy(() => import('../Partner/PartnerWelcomePage'))
const CrmLeadsPage = lazy(() => import('../Pages/Account/crm/CrmLeadsPage'))
const CrmTeamPage = lazy(() => import('../Pages/Account/crm/CrmTeamPage'))
const CrmOverviewPage = lazy(() => import('../Pages/Account/crm/CrmOverviewPage'))
const SaathiPartnersPage = lazy(() => import('../Pages/Account/saathi/SaathiPartnersPage'))
const SaathiShopsPage = lazy(() => import('../Pages/Account/saathi/SaathiShopsPage'))
const SaathiPayoutsPage = lazy(() => import('../Pages/Account/saathi/SaathiPayoutsPage'))
const SaathiSettingsPage = lazy(() => import('../Pages/Account/saathi/SaathiSettingsPage'))

const WALanding = lazy(() => import('../Pages/Additional/Whatsapp/WALanding'));
const WAChooseProvider = lazy(() => import('../Pages/Additional/Whatsapp/WAChooseProvider'));
const WAOfficialSetup = lazy(() => import('../Pages/Additional/Whatsapp/WAOfficialSetup'));
const WhatsappMessageLog = lazy(() => import('../Pages/Additional/Whatsapp/WhatsappMessageLog'));
const WAPlan = lazy(() => import('../Pages/Additional/Whatsapp/WAPlan'));
const WADetails = lazy(() => import('../Pages/Additional/Whatsapp/WADetails'));
const WAVerification = lazy(() => import('../Pages/Additional/Whatsapp/WAVerification'));

const generateDynamicRoutes = (layoutType: 'MAIN' | 'CATALOGUE') => {
  return AppRegistry.filter((app) => app.layout === layoutType).map((app) => ({
    element: <AppGuard requiredPlans={app.requiredPlans} />,
    children: app.routes.map((route) => ({
      index: route.isIndex,
      path: route.isIndex ? undefined : route.path,
      element: <route.component />,
      handle: { requiredPermission: route.permission, litePermission: route.litePermission },
    })),
  }));
};

// Main-domain (app.sellar.in) router only. Merchant subdomains
// (<sub>.sellar.in) boot the separate, lightweight StorefrontApp instead —
// see src/main.tsx and src/routes/storefrontRoutes.tsx.
const router = createBrowserRouter(
    [
      {
        path: '/',
        errorElement: <GlobalError />,
        element: <RootLayout />,
        children: [

          // --- 1. LEGACY PUBLIC ROUTES (Completely outside permissions!) ---
          { path: 'catalogue/:companyId', element: <StorePage />, handle: { isPublic: true } },
          { path: ':companyId/:groupId', element: <CategoryPage />, handle: { isPublic: true } },
          { path: ':companyId/:groupId/:itemSlug', element: <CategoryPage />, handle: { isPublic: true } },
          { path: 'checkout/:companyId', element: <CartPage />, handle: { isPublic: true } },


          // --- 2. PROTECTED ADMIN APP ---
          {
            element: <PermissionWrapper />, // <-- Permissions only wrap these children!
            children: [
              { path: ROUTES.LANDING, element: <Landing />, handle: { isPublic: true } },
              { path: '/download-bill/:companyId/:invoiceId', element: <DownloadBill />, handle: { isPublic: true } },
              { path: ROUTES.SIGNUP, element: <Signup />, handle: { isPublic: true } },
              { path: ROUTES.BUSINESS_INFO, element: <BusInfo />, handle: { isPublic: true } },
              { path: ROUTES.FORGOT_PASSWORD, element: <ForgotPasswordPage />, handle: { isPublic: true } },
              { path: ROUTES.RESET_PASSWORD, element: <ResetPasswordPage />, handle: { isPublic: true } },
              { path: ROUTES.SUBSCRIPTION_PAGE, element: <SubscriptionPage />, handle: { isPublic: false } },
              { path: ROUTES.SUBSCRIPTION_PAYMENT_RETURN, element: <PaymentReturnPage />, handle: { isPublic: false } },
              // Outside RequireSubscription: export stays open when a paid plan has ended.
              { path: ROUTES.DATA_EXPORT, element: <DataExport />, handle: { isPublic: false } },

              // SUPER ADMIN — one shell + access guard for every page
              {
                element: <SuperAdminLayout />,
                children: [
                  { path: ROUTES.SUPER_ADMINHUB, element: <SuperAdminHub /> },
                  { path: ROUTES.SUPER_ADMIN, element: <SuperAdminCompanies /> },
                  { path: ROUTES.SUPER_ADMIN_BILLING, element: <SuperAdminBillingActivity /> },
                  { path: ROUTES.SUPER_ADMIN_USAGE, element: <SuperAdminUsage /> },
                  { path: ROUTES.APP_LEADS, element: <LeadPage /> },
                  { path: ROUTES.WEBSITE_QUERY, element: <WebsiteLeads /> },
                  { path: ROUTES.SUPPORT_TICKET, element: <SuperAdminSupportTicket /> },
                  { path: ROUTES.AGENT_DASHBOARD, element: <AgentDashboard /> },
                  { path: ROUTES.SUPER_ADMIN_COUPONS, element: <SuperAdminCoupons /> },
                  { path: ROUTES.SUPER_ADMIN_WHATSAPP, element: <SuperAdminWhatsapp /> },
                  { path: ROUTES.SUPER_ADMIN_ALERTS, element: <SuperAdminAlerts /> },
                  { path: ROUTES.SUPER_ADMIN_FREE_PLAN, element: <SuperAdminFreePlan /> },
                  { path: ROUTES.CRM_OVERVIEW, element: <CrmOverviewPage /> },
                  { path: ROUTES.CRM_LEADS, element: <CrmLeadsPage /> },
                  { path: ROUTES.CRM_TEAM, element: <CrmTeamPage /> },
                  { path: ROUTES.SAATHI_PARTNERS, element: <SaathiPartnersPage /> },
                  { path: ROUTES.SAATHI_SHOPS, element: <SaathiShopsPage /> },
                  { path: ROUTES.SAATHI_PAYOUTS, element: <SaathiPayoutsPage /> },
                  { path: ROUTES.SAATHI_SETTINGS, element: <SaathiSettingsPage /> },
                ],
              },
              // SELLAR SAATHI partner area (phone-first shell, partners only)
              {
                element: <PartnerShell />,
                children: [
                  { path: ROUTES.PARTNER_HOME, element: <PartnerHomePage /> },
                  { path: ROUTES.PARTNER_TODAY, element: <PartnerTodayPage /> },
                  { path: ROUTES.PARTNER_LEADS, element: <PartnerLeadsPage /> },
                  { path: ROUTES.PARTNER_LEAD, element: <PartnerLeadPage /> },
                  { path: ROUTES.PARTNER_ACCOUNT, element: <PartnerAccountPage /> },
                  { path: ROUTES.PARTNER_SHOPS, element: <PartnerShopsPage /> },
                  { path: ROUTES.PARTNER_EARNINGS, element: <PartnerEarningsPage /> },
                  { path: ROUTES.PARTNER_WELCOME, element: <PartnerWelcomePage /> },
                  // Old address of the partner dashboard.
                  { path: ROUTES.PARTNER_DASHBOARD, element: <Navigate to={ROUTES.PARTNER_HOME} replace /> },
                ],
              },
              {
                children: [
                  { path: ROUTES.WHATSAPP_LANDING, element: <WALanding />, handle: { isPublic: false, litePermission: Permissions.ViewAddons } },
                  { path: ROUTES.WHATSAPP_CHOOSE, element: <WAChooseProvider />, handle: { isPublic: false, litePermission: Permissions.ViewAddons } },
                  { path: ROUTES.WHATSAPP_OFFICIAL_SETUP, element: <WAOfficialSetup />, handle: { isPublic: false, litePermission: Permissions.ViewAddons } },
                  { path: ROUTES.WHATSAPP_MESSAGE_LOG, element: <WhatsappMessageLog />, handle: { isPublic: false, litePermission: Permissions.ViewAddons } },
                  { path: ROUTES.WHATSAPP_PLAN, element: <WAPlan />, handle: { isPublic: false, litePermission: Permissions.ViewAddons } },
                  { path: ROUTES.WHATSAPP_DETAILS, element: <WADetails />, handle: { isPublic: false, litePermission: Permissions.ViewAddons } },
                  { path: ROUTES.WHATSAPP_VERIFICATION, element: <WAVerification />, handle: { isPublic: false, litePermission: Permissions.ViewAddons } },
                ],
              },
              // 2. PUBLIC/AUTH ROUTES (Standard pathing)
              {
                children: [
                  { path: ROUTES.LANDING, element: <Landing />, handle: { isPublic: true } },
                  { path: '/download-bill/:companyId/:invoiceId', element: <DownloadBill />, handle: { isPublic: true } },
                  { path: ROUTES.SIGNUP, element: <Signup />, handle: { isPublic: true } },
                  { path: ROUTES.BUSINESS_INFO, element: <BusInfo />, handle: { isPublic: true } },
                  { path: ROUTES.FORGOT_PASSWORD, element: <ForgotPasswordPage />, handle: { isPublic: true } },
                  { path: ROUTES.RESET_PASSWORD, element: <ResetPasswordPage />, handle: { isPublic: true } },
                  { path: ROUTES.SUBSCRIPTION_PAGE, element: <SubscriptionPage />, handle: { isPublic: false } },
                  { path: ROUTES.SUBSCRIPTION_PAYMENT_RETURN, element: <PaymentReturnPage />, handle: { isPublic: false } },
                  { path: ROUTES.AGENT_SIGNUP, element: <AgentSignup />, handle: { isPublic: true } },

                  {
                    children: [
                      { path: ROUTES.WHATSAPP_LANDING, element: <WALanding />, handle: { isPublic: false, litePermission: Permissions.ViewAddons } },
                      { path: ROUTES.WHATSAPP_CHOOSE, element: <WAChooseProvider />, handle: { isPublic: false, litePermission: Permissions.ViewAddons } },
                      { path: ROUTES.WHATSAPP_OFFICIAL_SETUP, element: <WAOfficialSetup />, handle: { isPublic: false, litePermission: Permissions.ViewAddons } },
                  { path: ROUTES.WHATSAPP_MESSAGE_LOG, element: <WhatsappMessageLog />, handle: { isPublic: false, litePermission: Permissions.ViewAddons } },
                      { path: ROUTES.WHATSAPP_PLAN, element: <WAPlan />, handle: { isPublic: false, litePermission: Permissions.ViewAddons } },
                      { path: ROUTES.WHATSAPP_DETAILS, element: <WADetails />, handle: { isPublic: false, litePermission: Permissions.ViewAddons } },
                      { path: ROUTES.WHATSAPP_VERIFICATION, element: <WAVerification />, handle: { isPublic: false, litePermission: Permissions.ViewAddons } },
                    ],
                  },
                ],
              },

              // PRIVATE/PROTECTED DASHBOARD ROUTES
              {
                element: <RequireSubscription />,
                children: [
                  { element: <MainLayout />, children: generateDynamicRoutes('MAIN') },
                  { element: <CatalogueLayout />, children: generateDynamicRoutes('CATALOGUE') },
                ],
              },

              { path: ROUTES.UNAUTHORIZED, element: <UnauthorizedPage /> },
            ],
          }
        ],
      }
    ]
);


const AppRouter: React.FC = () => {

  return (
    <Suspense fallback={<Loading />}>
      <RouterProvider router={router} />
    </Suspense>
  );
};

export default AppRouter;