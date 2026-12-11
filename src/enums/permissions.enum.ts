export enum Permissions {

    // Dashboard
    ViewDashboard = 'ViewDashboard',
    ViewHidebutton = 'ViewHidebutton',
    ViewAccount = 'ViewAccount',
    ViewFilter = 'ViewFilter',
    ViewSalescard = 'ViewSalescard',
    ViewSalesbarchart = 'ViewSalesbarchart',
    ViewPaymentmethods = 'ViewPaymentmethods',
    ViewTopSoldItems = 'ViewTopSoldItems',
    ViewTopSalesperson = 'ViewTopSalesperson',
    ViewTopCustomers = 'ViewTopCustomers',
    ViewAttendance = 'ViewAttendance',
    Viewrestockcard = 'Viewrestockcard',
    ViewCatalogue = 'ViewCatalogue',
    // Transactions
    ViewTransactions = 'ViewTransactions',
    EditTransactions = 'EditTransactions',       // Transactions page: edit bill (nested under ViewTransactions)
    DeleteTransactions = 'DeleteTransactions',   // Transactions page: delete bill (nested under ViewTransactions)
    ViewPurchaseTransactions = 'ViewPurchaseTransactions',
    ViewFilterbutton = 'ViewFilterbutton',
    ViewEditReturn = 'ViewEditReturn',
    // Reports
    ViewReports = 'ViewReports',
    ViewItemReport = 'ViewItemReport',
    ViewSalesReport = 'ViewSalesReport',
    ViewPurchaseReport = 'ViewPurchaseReport',
    ViewPNLReport = 'ViewPNLReport',
    ViewItemSoldReport = 'ViewItemSoldReport',
    ViewRestockReport = 'ViewRestockReport',
    ViewCustomerReport = 'ViewCustomerReport',
    ViewExpenseReport = 'ViewExpenseReport',
    ViewPartyLedger = 'ViewPartyLedger',
    ViewTaxReport = 'ViewTaxReport',
       ViewStockTransferReport = 'ViewStockTransferReport',
    ViewUserReport = 'ViewUserReport',
    ViewDownloadPDF = 'ViewDownloadPDF',
    // Settings
    ChangeViewtype = 'ChangeViewtype',
    SalesmanwiseBilling = 'SalesmanwiseBilling',
    RoundingOff = 'RoundingOff',
    ItemwiseDiscount = 'ItemwiseDiscount',
    LockDiscountPrice = 'Lockdiscountprice',
    AllownegativeStock = 'AllownegativeStock',
    AllowDueBilling = 'AllowDueBilling',
    // Core Actions
    CreateSales = 'CreateSales',
    CreateSalesReturn = 'CreateSalesReturn',
    CreatePurchase = 'CreatePurchase',
    PurchaseTaxtype = 'PurchaseTaxtype',
    CreatePurchaseReturn = 'CreatePurchaseReturn',
    PrintQR = 'PrintQR',
    // Inventory & User Management
    ManageItemGroup = 'ManageItemGroup',
    ManageItems = 'ManageItems',       // sirf Add item page
    EditItems = 'EditItems',           // Manage items page ka edit/delete + cart edit icons
    ManageUsers = 'ManageUsers',
    ManageEditProfile = 'ManageEditProfile',
    CreateUsers = 'CreateUsers',
    // General Access
    SetPermissions = 'SetPermissions',
    HiddenProFeatures = 'HiddenProFeatures',
    ViewAddons = 'ViewAddons',
    ViewPartnerDashboard = 'ViewPartnerDashboard',
    // Masters / Settings Page
    ManageSalesSetting = 'ManageSalesSetting',
    ManagePurchaseSetting = 'ManagePurchaseSetting',
    ManageItemSetting = 'ManageItemSetting',
    ManageBillSetting = 'ManageBillSetting',
    ManageBarcodeSetting = 'ManageBarcodeSetting',
    // Customer pricing (owner-grantable)
    ManageCustomerPricing = 'ManageCustomerPricing',
    OverrideCustomerDiscount = 'OverrideCustomerDiscount',
    // Loyalty points (owner-grantable). Everyone can SEE and REDEEM points;
    // these two gate CHANGING them.
    ManageLoyaltyPoints = 'ManageLoyaltyPoints',       // loyalty settings + manual add/remove
    OverrideLoyaltyPoints = 'OverrideLoyaltyPoints',   // edit the auto-earned points on a bill

}
