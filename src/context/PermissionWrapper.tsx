import { useAuth } from './auth-context';
import AccessDeniedPage from '../Pages/Unauthorized';
import { Navigate, Outlet, useLocation, useMatches } from 'react-router-dom';
import { SELLAR_STAFF_ACCOUNT } from '../constants/accounts';
import { ROUTES } from '../constants/routes.constants';
import { Permissions, PLANS, ROLES } from '../enums';
import { Cata_Permissions } from '../Catalogue/enum/cata_permissions.enum';
import { planLockedFeature } from './Plan';
import { isLitePlan } from '../constants/freePlan';
import UpgradeRequired from '../Components/plan/UpgradeRequired';

interface RouteHandle {
    isPublic?: boolean;
    requiredPermission?: Permissions | Cata_Permissions | null;
    /** Checked instead of requiredPermission on the free plan. */
    litePermission?: Permissions | Cata_Permissions;
}

const PermissionWrapper = () => {
    const { currentUser, hasPermission, hasCataloguePermission } = useAuth();
    const matches = useMatches();
    const { pathname } = useLocation();
    // Sellar's sales team logins have no shop: they only ever see the CRM.
    const isSellarStaff = currentUser?.companyId === SELLAR_STAFF_ACCOUNT;

    const routeConfig = matches[matches.length - 1]?.handle as RouteHandle | undefined;

    // 1. PUBLIC ROUTES: Smart Redirect
    if (routeConfig?.isPublic) {
        if (currentUser) {
            if (isSellarStaff) return <Navigate to={ROUTES.CRM_LEADS} replace />;
            if (currentUser.role === ROLES.AGENT || currentUser.role === ROLES.AGENCY) {
                // Partners start on their Sellar Saathi dashboard.
                return <Navigate to={ROUTES.PARTNER_HOME} replace />;
            }

            const isCatalogueOnly = currentUser.plan === PLANS.CATALOGUE_PRO || currentUser.plan === PLANS.CALC_CATALOG;
            return <Navigate to={isCatalogueOnly ? ROUTES.CHOME : ROUTES.HOME} replace />;
        }
        return <Outlet />;
    }

    // 2. PROTECTED ROUTES: Auth Check
    if (!currentUser) {
        return <Navigate to={ROUTES.LANDING} replace />;
    }

    // Their pages: Leads, plus the CRM dashboard for CRM admins (SuperAdminLayout checks the role).
    if (isSellarStaff && !pathname.startsWith(ROUTES.CRM_LEADS) && !pathname.startsWith(ROUTES.CRM_OVERVIEW)) {
        return <Navigate to={ROUTES.CRM_LEADS} replace />;
    }

    // 3. PROTECTED ROUTES: Permission Check
    const required = (isLitePlan(currentUser.plan) && routeConfig?.litePermission) || routeConfig?.requiredPermission;
    if (required) {

        // Check which domain the permission belongs to
        const isCataloguePerm = Object.values(Cata_Permissions).includes(required as any);

        const isAuthorized = isCataloguePerm
            ? hasCataloguePermission(required as Cata_Permissions)
            : hasPermission(required as Permissions);

        if (!isAuthorized) {
            // Free plan: a paid page offers the upgrade instead of "access denied".
            const lockedFeature = planLockedFeature(currentUser.plan, required, isCataloguePerm);
            if (lockedFeature) return <UpgradeRequired feature={lockedFeature} />;

            // Catalogue-only user (koi POS permission nahi) ne POS route khola
            // -> Access Denied dikhane ki jagah seedha catalogue dashboard pe bhejo
            const isCatalogueOnlyUser =
                !isCataloguePerm &&
                (currentUser.corePermissions?.length ?? 0) === 0 &&
                hasCataloguePermission(Cata_Permissions.ViewCatalogueDashboard);

            if (isCatalogueOnlyUser) {
                return <Navigate to={ROUTES.CHOME} replace />;
            }

            return <AccessDeniedPage />;
        }
    }

    return <Outlet />;
};

export default PermissionWrapper;