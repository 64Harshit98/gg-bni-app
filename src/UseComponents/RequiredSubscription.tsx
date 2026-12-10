import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../context/auth-context';
import { ROUTES } from '../constants/routes.constants';
import { PLANS, ROLES } from '../enums';
import StaffLockedScreen from '../Components/plan/StaffLockedScreen';
import RenewLockScreen from '../Components/plan/RenewLockScreen';

export const RequireSubscription = () => {
    const { currentUser, loading } = useAuth();
    const location = useLocation();

    if (loading) return null;

    const subData = (currentUser as any)?.subscription || (currentUser as any)?.Subscription || currentUser;
    const isPlanActive = subData?.validity === 'active' || subData?.isActive === true;

    // 1. Group the plans so we know exactly WHO this user is
    const isLite = currentUser?.plan === PLANS.ENTERPRISE_LITE;
    const isCatalogueOnly =
        currentUser?.plan === PLANS.CATALOGUE_PRO;
    const isPosOrEnterprise =
        currentUser?.plan === PLANS.ENTERPRISE ||
        currentUser?.plan === PLANS.POS_PRO ||
        currentUser?.plan === PLANS.POS_BASIC || currentUser?.plan === PLANS.CALC_CATALOG ||
        isLite;

    // Free plan is owner only: staff logins are locked until the shop upgrades.
    if (isLite && currentUser?.role !== ROLES.OWNER) {
        return <StaffLockedScreen />;
    }

    // 2. Validate if they have ANY active plan
    const hasActivePlan = isPlanActive && (isPosOrEnterprise || isCatalogueOnly);

    // 3. A paid plan has ended: everything locks except export (and renewing).
    if (!hasActivePlan) {
        if (currentUser?.companyId && currentUser.companyId !== 'PARTNER_ACCOUNT' && (isPosOrEnterprise || isCatalogueOnly)) {
            return <RenewLockScreen companyId={currentUser.companyId} pack={String(currentUser.plan)} />;
        }
        if (location.pathname !== ROUTES.SUBSCRIPTION_PAGE) {
            return <Navigate to={ROUTES.SUBSCRIPTION_PAGE} replace />;
        }
    }

    // 4. SMART ROUTING: Auto-Redirect based on Plan type
    if (hasActivePlan) {
        // Scenario A: They are on the subscription page but have an active plan
        if (location.pathname === ROUTES.SUBSCRIPTION_PAGE) {
            if (isCatalogueOnly) {
                return <Navigate to={ROUTES.CHOME} replace />; // Send to Catalogue
            }
            return <Navigate to="/" replace />; // Send to POS
        }

        // Scenario B: Catalogue user tries to load the POS Main Dashboard ("/")
        if (isCatalogueOnly && location.pathname === '/') {
            return <Navigate to={ROUTES.CHOME} replace />;
        }
    }

    return <Outlet />;
};
