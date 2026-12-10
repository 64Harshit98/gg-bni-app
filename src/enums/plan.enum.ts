export enum PLANS {
    POS_BASIC = 'pos_basic',
    POS_PRO = 'pos_pro',
    CATALOGUE_PRO = 'catalogue_pro',
    CALC_CATALOG = 'calc_catalog',
    ENTERPRISE = 'enterprise',
    // Free forever: a small POS + Catalogue for shops that have never paid.
    // Limits live in src/constants/freePlan.ts.
    ENTERPRISE_LITE = 'enterprise_lite'
}
