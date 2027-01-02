import { Permissions, PLANS } from '../enums';
import { Cata_Permissions } from '../Catalogue/enum/cata_permissions.enum';
import type { UpgradeFeature } from '../constants/upgradeFeatures';

const PRO_EXCLUDED_PERMISSIONS: Permissions[] = [
    Permissions.ViewCatalogue
];

// Enterprise Lite (free): enough to bill, keep udhaar and take orders.
// Reports, purchases/stock/expenses, staff, labels, add-ons and the
// "top" dashboard cards are paid. Edits, returns and settling stay open.
const LITE_PERMISSIONS: Permissions[] = [
    Permissions.ViewDashboard,
    Permissions.ViewSalescard,
    Permissions.ViewPaymentmethods,
    Permissions.ViewHidebutton,
    Permissions.ViewAccount,
    Permissions.ManageEditProfile,
    Permissions.ViewCatalogue,
    Permissions.CreateSales,
    Permissions.CreateSalesReturn,
    Permissions.ViewTransactions,
    Permissions.EditTransactions,
    Permissions.DeleteTransactions,
    Permissions.ViewEditReturn,
    Permissions.AllowDueBilling,
    Permissions.ChangeViewtype,
    Permissions.RoundingOff,
    Permissions.ItemwiseDiscount,
    Permissions.LockDiscountPrice,
    Permissions.AllownegativeStock,
    Permissions.ManageItems,
    Permissions.EditItems,
    Permissions.ManageItemGroup,
    Permissions.ManageItemSetting,
    Permissions.ManageSalesSetting,
    // Bill size only; logo and terms are locked inside the page on Lite.
    Permissions.ManageBillSetting,
];

// Catalogue permissions on Lite. Other plans keep every catalogue permission
// (the catalogue module itself is gated by AppGuard's requiredPlans).
const LITE_CATALOGUE_PERMISSIONS: Cata_Permissions[] = [
    Cata_Permissions.ViewCatalogueDashboard,
    Cata_Permissions.ViewCatalogueAccounts,
    Cata_Permissions.ViewCatalogueOrders,
    Cata_Permissions.ViewOrdersReturn,
    Cata_Permissions.ManageItems,
    Cata_Permissions.EditItems,
    Cata_Permissions.ManageItemGroup,
    Cata_Permissions.ManageEditProfile,
    Cata_Permissions.ManageMasters,
    Cata_Permissions.ManageSalesSettings,
    Cata_Permissions.ManageBillSettings,
    Cata_Permissions.ManageItemSettings,
    Cata_Permissions.ViewShop,
    Cata_Permissions.ViewShopItems,
    Cata_Permissions.ViewCatalogueHidebutton,
    Cata_Permissions.ViewEditButton,
    Cata_Permissions.ViewNotification,
];

export const normalizePlan = (rawPlan: string | undefined | null): PLANS => {
    if (!rawPlan) return PLANS.POS_BASIC;

    const normalized = rawPlan.toLowerCase().trim();

    // 1. DIRECT MAPPING FOR LEGACY STRINGS
    if (normalized === 'basic') return PLANS.POS_BASIC;
    if (normalized === 'pro') return PLANS.POS_PRO;

    // Fix for your Enterprise issue:
    // If DB says "enterprise" but Enum says "pos_enterprise" or similar
    if (normalized === 'enterprise') return PLANS.ENTERPRISE;
    if (normalized === 'enterprise_lite' || normalized === 'free') return PLANS.ENTERPRISE_LITE;

    // 2. CHECK AGAINST ENUM VALUES
    const planValues = Object.values(PLANS) as string[];
    if (planValues.includes(normalized)) {
        return normalized as PLANS;
    }

    return PLANS.POS_BASIC;
};

export const PACK_LIMITS: Record<PLANS, Permissions[]> = {
    [PLANS.POS_BASIC]: [
        Permissions.ViewDashboard,
        Permissions.ViewSalescard,
        Permissions.ViewAccount,
        Permissions.ManageEditProfile,
        Permissions.CreateSales,
        Permissions.ViewTransactions,
        Permissions.ViewHidebutton,
        Permissions.ViewFilter,
        Permissions.ViewSalesbarchart,
        Permissions.ViewPaymentmethods,
        Permissions.ViewReports,
        Permissions.ViewSalesReport,
        Permissions.ViewExpenseReport,
        Permissions.ViewUserReport,
        Permissions.CreateUsers,
        Permissions.ManageUsers,
        Permissions.ViewAttendance,
        Permissions.ManageSalesSetting,
        Permissions.AllowDueBilling,
        // Permissions.ManageLoyaltyPoints,
        // Permissions.OverrideLoyaltyPoints,
    ],
    [PLANS.CALC_CATALOG]: [
        Permissions.ViewDashboard,
        Permissions.ViewSalescard,
        Permissions.ManageEditProfile,
        Permissions.ViewAccount,
        Permissions.CreateSales,
        Permissions.ViewTransactions,
        Permissions.ViewHidebutton,
        Permissions.ViewFilter,
        Permissions.ViewSalesbarchart,
        Permissions.ViewPaymentmethods,
        Permissions.ViewReports,
        Permissions.ViewSalesReport,
        Permissions.ViewExpenseReport,
        Permissions.CreateUsers,
        Permissions.ViewCatalogue,
        Permissions.ManageBillSetting,
        Permissions.ManageUsers,
        Permissions.ViewAttendance,
        Permissions.ManageSalesSetting,
        Permissions.AllowDueBilling,
        Permissions.ManageLoyaltyPoints,
        Permissions.OverrideLoyaltyPoints,
    ],
    [PLANS.POS_PRO]: Object.values(Permissions).filter(
        (p) => !PRO_EXCLUDED_PERMISSIONS.includes(p)
    ),
    [PLANS.CATALOGUE_PRO]: [],
    [PLANS.ENTERPRISE]: Object.values(Permissions),
    [PLANS.ENTERPRISE_LITE]: LITE_PERMISSIONS,
};

export const getPackPermissions = (packName: string): Permissions[] => {
    const validPlan = normalizePlan(packName);
    return PACK_LIMITS[validPlan];
};

/** Catalogue permissions the plan allows; every plan but Lite allows all. */
export const getPackCataloguePermissions = (packName: string): Cata_Permissions[] =>
    normalizePlan(packName) === PLANS.ENTERPRISE_LITE
        ? LITE_CATALOGUE_PERMISSIONS
        : Object.values(Cata_Permissions);

// --- Free plan upgrade moments ----------------------------------------------
// A permission the free plan leaves out becomes an upgrade button instead of
// vanishing. Only permissions listed here do; the rest stay hidden.
// ViewAttendance is not here: the check-in card is for staff, and the owner
// doesn't get it on a paid plan either (EXCLUDED_OWNER_PERMISSIONS).
const UPGRADE_BY_PERMISSION: Partial<Record<string, UpgradeFeature>> = {
    [Permissions.ViewReports]: 'reports', [Permissions.ViewItemReport]: 'reports', [Permissions.ViewSalesReport]: 'reports',
    [Permissions.ViewPurchaseReport]: 'reports', [Permissions.ViewPNLReport]: 'reports', [Permissions.ViewItemSoldReport]: 'reports',
    [Permissions.ViewCustomerReport]: 'reports', [Permissions.ViewPartyLedger]: 'reports', [Permissions.ViewTaxReport]: 'reports',
    [Permissions.ViewDownloadPDF]: 'reports',
    [Permissions.CreatePurchase]: 'purchases', [Permissions.CreatePurchaseReturn]: 'purchases',
    [Permissions.ViewPurchaseTransactions]: 'purchases', [Permissions.ManagePurchaseSetting]: 'purchases',
    [Permissions.Viewrestockcard]: 'stock', [Permissions.ViewRestockReport]: 'stock', [Permissions.ViewStockTransferReport]: 'stock',
    [Permissions.ViewExpenseReport]: 'expenses',
    [Permissions.PrintQR]: 'labels', [Permissions.ManageBarcodeSetting]: 'labels',
    [Permissions.CreateUsers]: 'staff', [Permissions.ManageUsers]: 'staff',
    [Permissions.SetPermissions]: 'staff', [Permissions.SalesmanwiseBilling]: 'staff', [Permissions.ViewTopSalesperson]: 'dashboard',
    [Permissions.ViewTopSoldItems]: 'dashboard', [Permissions.ViewTopCustomers]: 'dashboard',
    [Permissions.ViewSalesbarchart]: 'dashboard', [Permissions.ViewFilter]: 'dashboard',
    [Permissions.ViewAddons]: 'addons',
    [Permissions.ManageLoyaltyPoints]: 'loyalty', [Permissions.OverrideLoyaltyPoints]: 'loyalty',
    [Permissions.ManageCustomerPricing]: 'pricing', [Permissions.OverrideCustomerDiscount]: 'pricing',
    [Cata_Permissions.ManageStorePage]: 'storeDesign',
    [Cata_Permissions.ViewCatalogueRequests]: 'requests',
    [Cata_Permissions.ViewReports]: 'catalogueReports', [Cata_Permissions.ViewItemReport]: 'catalogueReports',
    [Cata_Permissions.ViewPartyLedger]: 'catalogueReports', [Cata_Permissions.ViewItemSoldReport]: 'catalogueReports',
    [Cata_Permissions.ViewSalesReport]: 'catalogueReports', [Cata_Permissions.ViewPNLReport]: 'catalogueReports',
    [Cata_Permissions.ViewCustomerReport]: 'catalogueReports', [Cata_Permissions.ViewUserReport]: 'catalogueReports',
    [Cata_Permissions.ViewTaxReport]: 'catalogueReports', [Cata_Permissions.ViewStockTransferReport]: 'stock',
    [Cata_Permissions.ViewRestockReport]: 'stock', [Cata_Permissions.ViewExpenseReport]: 'expenses',
    [Cata_Permissions.ManageUserSettings]: 'staff', [Cata_Permissions.ManagePermissions]: 'staff',
    [Cata_Permissions.ViewTopSoldItems]: 'dashboard', [Cata_Permissions.ViewCatalogueSalesbarchart]: 'dashboard',
    [Cata_Permissions.ViewCatalogueFilter]: 'dashboard',
    [Cata_Permissions.ManageCustomerPricing]: 'pricing', [Cata_Permissions.ManageLoyaltyPoints]: 'loyalty',
};

/**
 * The upgrade a permission needs on this plan, or null when the plan allows it
 * (or when it is hidden for another reason, such as the user's role).
 */
export const planLockedFeature = (
    plan: string | null | undefined,
    permission: Permissions | Cata_Permissions,
    isCataloguePermission: boolean,
): UpgradeFeature | null => {
    if (normalizePlan(plan) !== PLANS.ENTERPRISE_LITE) return null;
    const allowed = isCataloguePermission
        ? LITE_CATALOGUE_PERMISSIONS.includes(permission as Cata_Permissions)
        : LITE_PERMISSIONS.includes(permission as Permissions);
    if (allowed) return null;
    return UPGRADE_BY_PERMISSION[permission] ?? null;
};
