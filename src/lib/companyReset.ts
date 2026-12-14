import { db, storage } from './Firebase';
import {
    collection,
    deleteDoc,
    deleteField,
    doc,
    getDocs,
    limit,
    query,
    serverTimestamp,
    setDoc,
    where,
    writeBatch,
} from 'firebase/firestore';
import { deleteObject, listAll, ref } from 'firebase/storage';
import { del } from 'idb-keyval';
import { ROLES } from '../enums';
import { CUSTOMER_REMARKS_COLLECTION } from '../constants/customerSource';
import { clearSalesReportCache } from '../Pages/Reports/SalesReportComponents/salesReportCache';
import { clearPurchaseReportCache } from '../Pages/Reports/PurchaseReportComponents/purchaseReportCache';
import { clearExpenseRangeCache } from '../Pages/Reports/ExpenseReport/expenseRangeCache';
import {
    clearOpeningBalanceCache,
    clearCustomerNameCache,
} from '../Pages/Reports/CustomerReportComponents/customerReportCache';
import { clearAliasCache } from '../Pages/Reports/CustomerReportComponents/customerAliases';
import { clearStockTransferCache } from '../Pages/Reports/stockTransferCache';
import { getDefaultSalesSettings } from '../Pages/Settings/SalesSetting';
import { getDefaultPurchaseSettings } from '../Pages/Settings/Purchasesetting';
import { getDefaultItemSettings } from '../Pages/Settings/ItemSetting';
import { getDefaultCatalogueSalesSettings } from '../Catalogue/Settings/CatalogueSalesSetting';
import { getDefaultLoyaltySettings, LOYALTY_SETTINGS_DOC } from './loyalty';

export type ResetKey =
    | 'sales'
    | 'purchases'
    | 'expenses'
    | 'items'
    | 'parties'
    | 'returns'
    | 'loyalty'
    | 'settings'
    | 'counters';

export interface ResetProgress {
    label: string;
    stepIndex: number;
    stepCount: number;
    deleted: number;
}

export type ResetResult = Partial<Record<ResetKey, number>>;

export const RESET_STEP_LABEL: Record<ResetKey, string> = {
    sales: 'Sales and online orders',
    purchases: 'Purchases',
    expenses: 'Expenses',
    items: 'Items and groups',
    parties: 'Parties and ledger',
    returns: 'Credit and debit note balances',
    loyalty: 'Loyalty points',
    settings: 'Settings',
    counters: 'Bill numbers',
};

// Run in this order. Counters go last so they see the final state.
const ORDER: ResetKey[] = [
    'sales', 'purchases', 'expenses', 'items', 'parties', 'returns', 'loyalty', 'settings', 'counters',
];

const PAGE = 400;

const col = (companyId: string, name: string) => collection(db, 'companies', companyId, name);

/** Deletes every doc of a collection, page by page. With `tombstone`, also logs each delete in deletedItems. */
const deleteCollection = async (
    companyId: string,
    name: string,
    onCount: (n: number) => void,
    tombstone = false,
): Promise<number> => {
    let total = 0;
    // Each item needs 2 writes (delete + tombstone), and a batch holds 500.
    const pageSize = tombstone ? 200 : PAGE;
    for (; ;) {
        const snap = await getDocs(query(col(companyId, name), limit(pageSize)));
        if (snap.empty) break;
        const batch = writeBatch(db);
        snap.docs.forEach((d) => {
            batch.delete(d.ref);
            if (tombstone) {
                batch.set(doc(db, 'companies', companyId, 'deletedItems', d.id), { deletedAt: serverTimestamp() });
            }
        });
        await batch.commit();
        total += snap.size;
        onCount(snap.size);
    }
    return total;
};

/** Sets one numeric field to 0 on every doc where it is not 0. */
const zeroField = async (companyId: string, name: string, field: string, onCount: (n: number) => void) => {
    let total = 0;
    for (; ;) {
        const snap = await getDocs(query(col(companyId, name), where(field, '!=', 0), limit(PAGE)));
        if (snap.empty) break;
        const batch = writeBatch(db);
        snap.docs.forEach((d) => batch.update(d.ref, { [field]: 0 }));
        await batch.commit();
        total += snap.size;
        onCount(snap.size);
    }
    return total;
};

/** Deletes every file under companies/{id}/items. Failures on single files are ignored. */
const deleteItemImages = async (companyId: string): Promise<number> => {
    let removed = 0;
    const walk = async (path: string) => {
        const res = await listAll(ref(storage, path));
        for (const file of res.items) {
            try {
                await deleteObject(file);
                removed++;
            } catch {
                /* already gone or not allowed */
            }
        }
        for (const folder of res.prefixes) await walk(folder.fullPath);
    };
    try {
        await walk(`companies/${companyId}/items`);
    } catch (e) {
        console.error('Item image cleanup failed', e);
    }
    return removed;
};

export interface RunResetParams {
    companyId: string;
    role: string | undefined;
    selected: ResetKey[];
    /** Also delete the item photos from Storage (only used when 'items' is selected). */
    deleteImages?: boolean;
    onProgress?: (p: ResetProgress) => void;
}

export const runCompanyReset = async ({
    companyId,
    role,
    selected,
    deleteImages = false,
    onProgress,
}: RunResetParams): Promise<ResetResult> => {
    if (!companyId) throw new Error('Company not found.');
    if (role !== ROLES.OWNER) throw new Error('Only the owner can reset the company.');

    const steps = ORDER.filter((k) => selected.includes(k));
    if (steps.length === 0) throw new Error('Nothing selected to reset.');

    const has = (k: ResetKey) => steps.includes(k);
    const result: ResetResult = {};

    for (let i = 0; i < steps.length; i++) {
        const key = steps[i];
        let deleted = 0;
        const count = (n: number) => {
            deleted += n;
            onProgress?.({ label: RESET_STEP_LABEL[key], stepIndex: i, stepCount: steps.length, deleted });
        };
        onProgress?.({ label: RESET_STEP_LABEL[key], stepIndex: i, stepCount: steps.length, deleted: 0 });

        switch (key) {
            case 'sales':
                await deleteCollection(companyId, 'sales', count);
                await deleteCollection(companyId, 'Orders', count);
                await deleteCollection(companyId, 'orderInvoiceRegistry', count);
                await clearSalesReportCache(companyId);
                break;

            case 'purchases':
                await deleteCollection(companyId, 'purchases', count);
                await clearPurchaseReportCache(companyId);
                break;

            case 'expenses':
                await deleteCollection(companyId, 'expenses', count);
                await deleteCollection(companyId, 'catalogue_expenses', count);
                await clearExpenseRangeCache(companyId, 'pos');
                await clearExpenseRangeCache(companyId, 'catalogue');
                break;

            case 'items':
                await deleteCollection(companyId, 'items', count, true);
                await deleteCollection(companyId, 'itemGroups', count);
                await deleteCollection(companyId, 'addOnTemplates', count);
                // Godown stock lives on the items, so godowns and transfer history go with them
                await deleteCollection(companyId, 'godowns', count);
                await deleteCollection(companyId, 'stockTransfers', count);
                await clearStockTransferCache(companyId);
                if (deleteImages) count(await deleteItemImages(companyId));
                // This device's offline item cache, so deleted items don't come back from it
                await del(`pos_items_${companyId}`);
                await del(`pos_sync_time_${companyId}`);
                await del(`pos_deleted_sync_time_${companyId}`);
                break;

            case 'parties':
                await deleteCollection(companyId, 'customers', count);
                await deleteCollection(companyId, 'suppliers', count);
                await deleteCollection(companyId, 'openingBalances', count);
                await deleteCollection(companyId, CUSTOMER_REMARKS_COLLECTION, count);
                await deleteCollection(companyId, 'customerPricing', count);
                await deleteCollection(companyId, 'customerTiers', count);
                await deleteCollection(companyId, 'supplierPricing', count);
                await deleteCollection(companyId, 'supplierPriceBook', count);
                await deleteCollection(companyId, 'customerAliases', count);
                clearAliasCache(companyId);
                clearCustomerNameCache(companyId);
                await clearOpeningBalanceCache(companyId);
                break;
            case 'returns':
                // Returns themselves live inside each bill. Here only the balances go to 0.
                await zeroField(companyId, 'customers', 'creditBalance', count);
                await zeroField(companyId, 'suppliers', 'debitBalance', count);
                break;

            case 'loyalty':
                await deleteCollection(companyId, 'loyaltyAccounts', count);
                await deleteCollection(companyId, 'loyaltyLedger', count);
                break;

            case 'settings': {
                const settings = (id: string) => doc(db, 'companies', companyId, 'settings', id);
                await setDoc(settings('sales-settings'), getDefaultSalesSettings(companyId));
                await setDoc(settings('purchase-settings'), getDefaultPurchaseSettings(companyId));
                await setDoc(settings('item-settings'), getDefaultItemSettings(companyId));
                await setDoc(settings('catalogue-sales-settings'), getDefaultCatalogueSalesSettings(companyId));
                await setDoc(settings(LOYALTY_SETTINGS_DOC), getDefaultLoyaltySettings(companyId));
                count(5);
                break;
            }

            case 'counters': {
                const counter = (id: string) => doc(db, 'companies', companyId, 'counters', id);
                // A counter is reset only together with the data it numbers, so numbers can't clash.
                if (has('sales')) {
                    await deleteDoc(counter('invoiceCounter'));
                    await deleteDoc(counter('orderInvoice'));
                    // Online order number lives in the catalogue sales settings
                    await setDoc(
                        doc(db, 'companies', companyId, 'settings', 'catalogue-sales-settings'),
                        { currentVoucherNumber: deleteField() },
                        { merge: true },
                    );
                    count(3);
                }
                if (has('purchases')) {
                    await deleteDoc(counter('purchaseCounter'));
                    count(1);
                }
                if (has('items')) {
                    await deleteDoc(counter('items'));
                    count(1);
                }
                break;
            }
        }

        result[key] = deleted;
    }

    return result;
};