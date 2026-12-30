import { ROUTES } from './routes.constants';
import type { PaidPack } from './planCatalog';

// Everything a free shop (Enterprise Lite) finds locked. Each locked button
// says what it unlocks and opens the upgrade screen with the plan that
// unlocks it already picked.
export type UpgradeFeature =
    | 'bills' | 'orders' | 'items' | 'liveItems' | 'staff'
    | 'reports' | 'purchases' | 'stock' | 'expenses' | 'labels'
    | 'history' | 'dashboard' | 'billLook' | 'addons' | 'loyalty' | 'pricing' | 'support'
    | 'storeDesign' | 'customLink' | 'requests' | 'cataloguePdf' | 'upcoming' | 'catalogueReports' | 'excel';

export const UPGRADE_FEATURES: Record<UpgradeFeature, { title: string; unlocks: string; pack: PaidPack }> = {
    bills: { title: 'Unlimited bills', unlocks: 'Bill as much as you sell, every month.', pack: 'pos_pro' },
    orders: { title: 'Unlimited orders', unlocks: 'Open every order your customers place.', pack: 'enterprise' },
    items: { title: 'Unlimited items', unlocks: 'Add every item you sell.', pack: 'pos_pro' },
    liveItems: { title: 'Unlimited live products', unlocks: 'Put every product in your store.', pack: 'enterprise' },
    staff: { title: 'Staff logins', unlocks: 'Add staff with their own logins, roles and attendance.', pack: 'pos_pro' },
    reports: { title: 'Reports', unlocks: 'P&L, sales, purchase, item, customer, party ledger and tax reports.', pack: 'pos_pro' },
    purchases: { title: 'Purchases', unlocks: 'Record purchases and upload purchase bills.', pack: 'pos_pro' },
    stock: { title: 'Stock', unlocks: 'Track stock, restock alerts and stock transfers.', pack: 'pos_pro' },
    expenses: { title: 'Expenses', unlocks: 'Record shop expenses.', pack: 'pos_pro' },
    labels: { title: 'Barcode and label printing', unlocks: 'Print barcodes and price labels.', pack: 'pos_pro' },
    history: { title: 'Full bill history', unlocks: 'See every bill from any date, with all filters.', pack: 'pos_pro' },
    dashboard: { title: 'Full dashboard', unlocks: 'Any date range, top items, top customers and salesmen.', pack: 'pos_pro' },
    billLook: { title: 'Your own bill look', unlocks: 'Your logo, your terms, your own columns and rows, and bills without the watermark if you want.', pack: 'pos_pro' },
    addons: { title: 'Add-ons', unlocks: 'WhatsApp messages, chatbot, inventory setup, bill and label design.', pack: 'pos_pro' },
    loyalty: { title: 'Loyalty points', unlocks: 'Reward customers with points on every bill.', pack: 'pos_pro' },
    pricing: { title: 'Customer pricing', unlocks: 'Fixed prices and tiers for regular customers.', pack: 'pos_pro' },
    support: { title: 'Support on WhatsApp', unlocks: 'Chat with the Sellar team, join the support group and get free setup.', pack: 'pos_pro' },
    storeDesign: { title: 'Store design', unlocks: 'Design your store with sections, images and text.', pack: 'enterprise' },
    customLink: { title: 'Your own store link', unlocks: 'A store link with your shop name.', pack: 'enterprise' },
    requests: { title: 'Customer requests', unlocks: 'Bulk pricing, pre-order and out-of-stock requests.', pack: 'enterprise' },
    cataloguePdf: { title: 'Catalogue PDF', unlocks: 'Download your catalogue as a PDF.', pack: 'enterprise' },
    upcoming: { title: 'Upcoming orders', unlocks: 'See carts before customers confirm them.', pack: 'enterprise' },
    catalogueReports: { title: 'Catalogue reports', unlocks: 'Sales, item, customer and P&L reports for your store.', pack: 'enterprise' },
    excel: { title: 'Excel export', unlocks: 'Download reports and GST returns as Excel files for your CA.', pack: 'pos_pro' },
};

export const upgradeHref = (feature?: UpgradeFeature): string =>
    feature ? `${ROUTES.SUBSCRIPTION_PAGE}?from=${feature}` : ROUTES.SUBSCRIPTION_PAGE;

export const isUpgradeFeature = (value: string | null | undefined): value is UpgradeFeature =>
    !!value && value in UPGRADE_FEATURES;
