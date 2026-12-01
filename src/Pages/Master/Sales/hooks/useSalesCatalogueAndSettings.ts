import { useState, useEffect, useMemo, useRef } from 'react';
import { collection, doc, getDoc, getDocs, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../../../../lib/Firebase';
import type { Item } from '../../../../constants/models';
import type { User } from '../../../../Role/permission';
import { PLAN_ALLOWED_FEATURES } from '../../../Settings/SalesSetting';
import { useCatalogueData } from '../../../../context/CatalogueDataContext';
import { peekNextInvoiceNumber, nextNumberFromCounter } from '../../../../UseComponents/InvoiceCounter';

interface UseSalesCatalogueAndSettingsParams {
    currentUser: any;
    authLoading: boolean;
    dbOperations: any;
    rawSettings: any;
    loadingSettings: boolean;
    isEditMode: boolean;
    invoiceToEdit: any;
}

// Owns the settings/invoice-counter fetch + the page-specific parts of the
// original data-fetch effect. items/workers/itemGroups themselves now come
// from CatalogueDataContext (shared app-wide, one live listener each)
// instead of being fetched here per-page — that shared provider is what
// actually fixes the "stuck on loading" race this hook used to have: this
// hook's own effect no longer stacks 3 sequential Firestore calls behind
// pageIsLoading, so there's much less here for auth-object churn to re-fire
// into an overlapping fetch. See CatalogueDataContext.tsx for the full story.
export const useSalesCatalogueAndSettings = ({
    currentUser,
    authLoading,
    dbOperations: _dbOperations,
    rawSettings,
    loadingSettings,
    isEditMode,
    invoiceToEdit,
}: UseSalesCatalogueAndSettingsParams) => {
    const { items: catalogueItems, itemsLoading, workers, workersLoading, itemGroups, itemGroupsLoading } = useCatalogueData();

    // 👇 2. INSTANTLY ENFORCE PLAN LIMITS 👇
    const salesSettings = useMemo(() => {
        if (!rawSettings) return null;

        // Get the active plan using your exact data structure
        const activePlan = currentUser?.Subscription?.pack?.toLowerCase() || 'pos_basic';
        const allowedFeatures = PLAN_ALLOWED_FEATURES[activePlan] || PLAN_ALLOWED_FEATURES['pos_basic'];

        // If their saved view isn't allowed, force them to the first allowed view (e.g. 'calculator' for basic)
        const validView = allowedFeatures.allowedViews?.includes(rawSettings.salesViewType || 'list')
            ? rawSettings.salesViewType
            : allowedFeatures.allowedViews[0];

        return {
            ...rawSettings,
            salesViewType: validView,
        };
    }, [rawSettings, currentUser?.Subscription?.pack]);

    // --- Active Tax Mode State ---
    // This drives the entire calculation logic now
    const [activeTaxMode, setActiveTaxMode] = useState<'inclusive' | 'exclusive' | 'exempt'>('exclusive');
    const [isExemptBill, setIsExemptBill] = useState<boolean>(() => Boolean(isEditMode && invoiceToEdit?.isExemptBill));

    const [invoiceNumber, setInvoiceNumber] = useState<string>('');
    const isInvoiceNumberManuallyEdited = useRef(false);

    const getTodayString = () => {
        const today = new Date();
        const yyyy = today.getFullYear();
        const mm = String(today.getMonth() + 1).padStart(2, '0');
        const dd = String(today.getDate()).padStart(2, '0');
        return `${yyyy}-${mm}-${dd}`;
    };

    const [invoiceDate, setInvoiceDate] = useState<string>(() => {
        // In edit mode, use the original invoice's date
        if (isEditMode && invoiceToEdit?.createdAt) {
            const original = new Date(invoiceToEdit.createdAt);
            if (!isNaN(original.getTime())) {
                const yyyy = original.getFullYear();
                const mm = String(original.getMonth() + 1).padStart(2, '0');
                const dd = String(original.getDate()).padStart(2, '0');
                return `${yyyy}-${mm}-${dd}`;
            }
        }
        return getTodayString();
    });

    // Auto-refresh invoiceDate when the tab/app becomes visible again — fixes
    // the "phone stayed logged in overnight without a refresh" bug where the
    // date silently stayed on the old day and bills saved with a back-date.
    useEffect(() => {
        if (isEditMode) return; // never override the original invoice's date
        const handleVisibilityChange = () => {
            if (document.visibilityState === 'visible') {
                setInvoiceDate(getTodayString());
            }
        };
        document.addEventListener('visibilitychange', handleVisibilityChange);
        return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
    }, [isEditMode]);

    // Local mirror of the shared catalogue items — kept as real state (not a
    // direct read of context) because callers (useSalesCart, useSalesPayment)
    // need to optimistically mutate it (barcode link, item-edit-drawer save,
    // post-sale stock decrement) ahead of the shared listener echoing the
    // write back. Re-synced from context whenever the shared list updates.
    const [availableItems, setAvailableItems] = useState<Item[]>(catalogueItems);
    useEffect(() => {
        setAvailableItems(catalogueItems);
    }, [catalogueItems]);

    const [error, setError] = useState<string | null>(null);

    const [selectedWorker, setSelectedWorker] = useState<User | null>(null);
    const [settingsDocId, setSettingsDocId] = useState<string | null>(null);

    const itemGroupMap = useMemo(() => {
        const map: Record<string, string> = {};
        itemGroups.forEach((g) => { if (g.id) map[g.id] = g.name || 'Unknown Group'; });
        return map;
    }, [itemGroups]);

    const pageIsLoading = authLoading || loadingSettings || itemsLoading || workersLoading || itemGroupsLoading;

    // Logic: Always pre-select based on settings, but allow override.
    useEffect(() => {
        if (loadingSettings) return;

        if (isEditMode && invoiceToEdit) {
            const editExempt = Boolean(invoiceToEdit.isExemptBill);
            setIsExemptBill(editExempt);
            const savedType = invoiceToEdit.taxType;
            if (editExempt || savedType === 'none') setActiveTaxMode('exempt');
            else if (savedType === 'inclusive' || savedType === 'exclusive') setActiveTaxMode(savedType);
        } else if (salesSettings) {
            // 1. Check session storage first — but only trust it while a bill is
            // actually in progress (cart has items). Settings sync live across tabs
            // (SettingsContext's onSnapshot), but this draft used to be honored
            // unconditionally, so any tab that had ever opened the Sales page (even
            // with an empty cart) would keep re-applying its old tax-mode draft
            // forever and never pick up a setting changed from another tab. Gating
            // on an in-progress cart keeps the "survive an accidental refresh
            // mid-bill" behavior while letting an idle/empty page always follow the
            // live setting.
            const savedTaxMode = sessionStorage.getItem('sales_tax_mode_draft');
            const savedExemptDraft = sessionStorage.getItem('sales_exempt_bill_draft');
            let hasCartItems = false;
            try {
                hasCartItems = JSON.parse(sessionStorage.getItem('sales_cart_draft') || '[]').length > 0;
            } catch {
                hasCartItems = false;
            }
            if (!isEditMode && hasCartItems && savedExemptDraft === 'true' && salesSettings.enableKBilling) {
                setIsExemptBill(true);
                setActiveTaxMode('exempt');
            } else if (
                !isEditMode &&
                hasCartItems &&
                // A K-bill draft's tax mode is 'exempt' only because it was a K bill.
                // If K billing was turned off since, don't carry that over to the
                // regular bill (it would save a GST bill with no tax) — use settings.
                savedExemptDraft !== 'true' &&
                (savedTaxMode === 'inclusive' || savedTaxMode === 'exclusive' || savedTaxMode === 'exempt')
            ) {
                setActiveTaxMode(savedTaxMode);
            }
            // 2. Fallback to pre-select based on Settings
            else if (
                isExemptBill ||
                salesSettings.gstScheme === 'none' ||
                salesSettings.gstScheme === 'composition' ||
                // Calculator view is quick ad-hoc billing (raw amounts typed
                // in, no per-item tax breakdown) — it should never default to
                // Inclusive/Exclusive regardless of the company's GST scheme.
                salesSettings.salesViewType === 'calculator'
            ) {
                setActiveTaxMode('exempt');
            } else {
                setActiveTaxMode(salesSettings.taxType as any || 'exclusive');
            }
        }
    }, [loadingSettings, salesSettings, isEditMode, invoiceToEdit]);

    // "K bill (exempt) series" in Sales settings. Off → no K button, no Alt+K,
    // and new bills always go to the regular series.
    const kBillingEnabled = Boolean(salesSettings?.enableKBilling);

    const handleExemptBillToggle = (nextExempt: boolean) => {
        if (isEditMode) return;
        if (nextExempt && !kBillingEnabled) return;
        setIsExemptBill(nextExempt);
        isInvoiceNumberManuallyEdited.current = false;
        if (nextExempt) {
            setActiveTaxMode('exempt');
        } else if (
            !salesSettings ||
            salesSettings.gstScheme === 'none' ||
            salesSettings.gstScheme === 'composition' ||
            salesSettings.salesViewType === 'calculator'
        ) {
            setActiveTaxMode('exempt');
        } else {
            setActiveTaxMode((salesSettings.taxType as any) || 'exclusive');
        }
    };

    // Setting switched off (e.g. from another tab) while a new bill is in K
    // mode: drop back to the regular series so the bill can't save as a K bill.
    useEffect(() => {
        if (isEditMode || loadingSettings || !salesSettings) return;
        if (!kBillingEnabled && isExemptBill) handleExemptBillToggle(false);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [kBillingEnabled, isExemptBill, isEditMode, loadingSettings, salesSettings]);

    // --- Settings doc id lookup + real-time invoice counter (multi-tab fix) ---
    // Page-specific, unrelated to the shared catalogue data above.
    useEffect(() => {
        const companyId = currentUser?.companyId;
        if (!companyId) return;

        const findSettingsDocId = async () => {
            try {
                const settingsQuery = query(collection(db, 'companies', companyId, 'settings'), where('settingType', '==', 'sales'));
                const settingsSnapshot = await getDocs(settingsQuery);
                if (!settingsSnapshot.empty) setSettingsDocId(settingsSnapshot.docs[0].id);
                setError(null);
            } catch (err) {
                console.error(err);
                setError('Failed to load initial page data.');
            }
        };
        findSettingsDocId();
    }, [currentUser?.companyId]);

    useEffect(() => {
        const companyId = currentUser?.companyId;
        if (!companyId) return;

        let unsubscribeCounter: () => void = () => { };
        // The snapshot callback awaits the settings read, so a callback from the
        // previous series can resolve AFTER the K switch was flipped and stamp the
        // old prefix (e.g. INV-1106 while K is on). Drop any callback whose
        // subscription has already been torn down.
        let active = true;

        if (!isEditMode) {
            const counterDocName = isExemptBill ? 'exemptInvoiceCounter' : 'invoiceCounter';
            const counterRef = doc(db, 'companies', companyId, 'counters', counterDocName);
            const settingsRef = doc(db, 'companies', companyId, 'settings', 'sales-settings');

            unsubscribeCounter = onSnapshot(counterRef, async (docSnap) => {
                if (isInvoiceNumberManuallyEdited.current) return;
                const settingsSnap = await getDoc(settingsRef);
                if (!active || isInvoiceNumberManuallyEdited.current) return;
                const prefix = isExemptBill
                    ? (settingsSnap.exists() ? (settingsSnap.data().exemptVoucherPrefix || 'EXM') : 'EXM')
                    : (settingsSnap.exists() ? (settingsSnap.data().voucherPrefix || 'INV') : 'INV');

                                const nextNum = nextNumberFromCounter(docSnap.exists() ? docSnap.data() : null);
                setInvoiceNumber(`${prefix}-${nextNum}`);
            });
        } else if (invoiceToEdit?.invoiceNumber) {
            // In edit mode, we use the saved number, NOT the live counter
            setInvoiceNumber(invoiceToEdit.invoiceNumber);
        }

        return () => { active = false; unsubscribeCounter(); };
    }, [currentUser?.companyId, isEditMode, invoiceToEdit, isExemptBill]);

    // After the tab was idle the live listener can be stale (dropped connection,
    // another tab/device saved). Re-read the real next number when the user comes
    // back, unless they typed their own number.
    useEffect(() => {
        const companyId = currentUser?.companyId;
        if (!companyId || isEditMode) return;

        const refreshNumber = () => {
            if (document.visibilityState !== 'visible') return;
            if (isInvoiceNumberManuallyEdited.current) return;
            peekNextInvoiceNumber(companyId)
                .then((n) => { if (!isInvoiceNumberManuallyEdited.current) setInvoiceNumber(n); })
                .catch((e) => console.error('Failed to refresh invoice number', e));
        };

        document.addEventListener('visibilitychange', refreshNumber);
        window.addEventListener('focus', refreshNumber);
        return () => {
            document.removeEventListener('visibilitychange', refreshNumber);
            window.removeEventListener('focus', refreshNumber);
        };
    }, [currentUser?.companyId, isEditMode]);

    // --- Default salesman selection — runs once, the first time the shared
    // workers list is ready, same as the old one-shot fetchData used to.
    // Guarded by a ref (not just `workers.length`) because `workers` is now a
    // LIVE list: without the guard, any later edit to a worker elsewhere would
    // re-run this and silently stomp on whatever the user has since chosen.
    const workerDefaultInitialized = useRef(false);
    useEffect(() => {
        if (workersLoading || workerDefaultInitialized.current) return;
        workerDefaultInitialized.current = true;

        if (isEditMode) {
            const originalSalesman = workers.find((u) => u.uid === invoiceToEdit?.salesmanId);
            setSelectedWorker(originalSalesman || null);
        } else {
            const savedSalesmanUid = sessionStorage.getItem('sales_salesman_draft');
            if (savedSalesmanUid) {
                const savedWorker = workers.find((u) => u.uid === savedSalesmanUid);
                setSelectedWorker(savedWorker || null);
            } else {
                const currentUserAsWorker = workers.find((u) => u.uid === currentUser?.uid);
                setSelectedWorker(currentUserAsWorker || null);
            }
        }
    }, [workersLoading, workers, isEditMode, invoiceToEdit, currentUser]);

    useEffect(() => {
        if (!isEditMode && activeTaxMode && !pageIsLoading) {
            // Always mirror the current choice. This used to be written only when
            // the cart already had items, but this effect doesn't re-run when items
            // are added, and the K switch is normally flipped BEFORE scanning the
            // first item. So the draft was never written, and a refresh mid-bill
            // silently dropped K mode: the bill then saved in the regular series.
            // The "stuck on old setting" protection lives in the restore effect
            // above, which only trusts these drafts while the cart has items.
            sessionStorage.setItem('sales_tax_mode_draft', activeTaxMode);
            sessionStorage.setItem('sales_exempt_bill_draft', String(isExemptBill));
        }
    }, [activeTaxMode, isExemptBill, isEditMode, pageIsLoading]);

    useEffect(() => {
        if (!isEditMode && !pageIsLoading) {
            if (selectedWorker) {
                sessionStorage.setItem('sales_salesman_draft', selectedWorker.uid);
            } else {
                sessionStorage.removeItem('sales_salesman_draft');
            }
        }
    }, [selectedWorker, isEditMode, pageIsLoading]);

    return {
        salesSettings,
        activeTaxMode, setActiveTaxMode,
        isExemptBill, setIsExemptBill,
        kBillingEnabled,
        handleExemptBillToggle,
        invoiceNumber, setInvoiceNumber,
        isInvoiceNumberManuallyEdited,
        invoiceDate, setInvoiceDate,
        availableItems, setAvailableItems,
        pageIsLoading,
        error,
        workers,
        selectedWorker, setSelectedWorker,
        settingsDocId,
        itemGroupMap,
    };
};
