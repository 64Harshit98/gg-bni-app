import { useState } from 'react';
import {
    collection,
    doc,
    increment as firebaseIncrement,
    runTransaction,
    serverTimestamp,
    type Transaction,
} from 'firebase/firestore';
import { db } from '../../../../lib/Firebase';
import { clearPurchaseReportCache } from '../../../Reports/PurchaseReportComponents/purchaseReportCache';
import { clearStockTransferCache } from '../../../Reports/stockTransferCache';
import type { Item } from '../../../../constants/models';
import { roundQty } from '../../../../constants/models';
import { State } from '../../../../enums';
import { ROUTES } from '../../../../constants/routes.constants';
import { getFinancialYear, peekNextPurchaseNumber, toRegistryKey } from '../../../../UseComponents/InvoiceCounter';
import type { PaymentCompletionData } from '../../../../Components/PaymentDrawer';
import { SHOP_ID } from '../../../hooks/useStockTransfer';
import type { Godown } from '../../../hooks/useStockTransfer';
import type { GodownSplit } from '../../../../Components/PurchaseGodownAssign';
import { formatPurchaseItemsForDB } from '../purchase.calculations';
import { SUPPLIER_PRICE_BOOK_COLLECTION, getPartyDocId } from '../../../../constants/customerSource';
import { entriesFromPurchase, pickNewerEntries } from '../purchasePriceBook';
import type { RateAudit } from './useSupplierPriceAlert';
import { omitKeys } from '../../../../lib/omitKeys';
import { CART_ONLY_SUPPLIER_KEYS } from '../../../utils/customerPricing';
import type { Purchase, PurchaseDocumentData, PurchaseItem, TaxOption } from '../purchase.types';
import {
    itemDocFromPurchaseLine,
    newItemDocs,
    newItemTempIds,
    remapNewItemIds,
    reserveNewItemIdsInTxn,
    validateNewItemLines,
    writeNewItemsInTxn,
} from '../../../../lib/quickAddItems';
import { rememberScanAliases } from '../../../../lib/scanAliases';
import { notify, inr } from '../../../../lib/notify';
import { trimHistoryToPaymentMethods, type BillPayment } from '../../../../lib/billPayments';

// Moved verbatim from Purchase.tsx (was a module-level helper above the
// component, L34-38). Removes all undefined values from an object before
// sending to Firestore.
const isPlainObject = (v: unknown): v is Record<string, any> =>
    v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;

const sanitizeForFirestore = <T>(value: T): T => {
    if (Array.isArray(value)) {
        return value.filter(v => v !== undefined).map(v => sanitizeForFirestore(v)) as unknown as T;
    }
    if (isPlainObject(value)) {
        return Object.fromEntries(
            Object.entries(value)
                .filter(([, v]) => v !== undefined)
                .map(([k, v]) => [k, sanitizeForFirestore(v)])
        ) as T;
    }
    return value;
};

// Called after a save fails with INVOICE_NUMBER_TAKEN — walks the counter
// forward past whichever numbers are already registered, so the next save
// attempt doesn't hit the same collision again.
const advancePurchaseCounterPastDuplicates = async (companyId: string): Promise<string> => {
    const counterRef = doc(db, 'companies', companyId, 'counters', 'purchaseCounter');
    const settingsRef = doc(db, 'companies', companyId, 'settings', 'purchase-settings');

    return runTransaction(db, async (transaction) => {
        const [counterDoc, settingsDoc] = await Promise.all([
            transaction.get(counterRef),
            transaction.get(settingsRef),
        ]);

        const prefix = settingsDoc.exists() ? (settingsDoc.data().voucherPrefix || 'PUR') : 'PUR';
        const currentFY = getFinancialYear();
        const counterData = counterDoc.exists() ? counterDoc.data() : null;
        let candidate = (counterData && counterData.financialYear === currentFY) ? (counterData.currentNumber || 1) : 1;

        const MAX_ATTEMPTS = 500;
        for (let i = 0; i < MAX_ATTEMPTS; i++) {
            const registryRef = doc(db, 'companies', companyId, 'purchaseInvoiceRegistry', toRegistryKey(`${prefix}-${candidate}`));
            const registrySnap = await transaction.get(registryRef);
            if (!registrySnap.exists()) break;
            candidate++;
        }

        transaction.set(counterRef, { currentNumber: candidate, financialYear: currentFY }, { merge: true });
        return `${prefix}-${candidate}`;
    });
};

interface UsePurchasePaymentParams {
    currentUser: any;
    purchaseSettings: any;
    // Typed loosely (not react-router's NavigateFunction) since this file
    // doesn't otherwise depend on react-router-dom.
    navigate: (path: any, opts?: any) => void;
    items: PurchaseItem[];
    setItems: React.Dispatch<React.SetStateAction<PurchaseItem[]>>;
    availableItems: Item[];
    setAvailableItems: React.Dispatch<React.SetStateAction<Item[]>>;
    invoiceNumber: string;
    setInvoiceNumber: (n: string) => void;
    // true only when the user typed/changed the bill number themselves
    isInvoiceNumberManuallyEdited: React.MutableRefObject<boolean>;
    invoiceDate: string;
    billTaxType: TaxOption;
    editModeData: Purchase | null;
    purchaseIdToEdit: string | undefined;
    subtotal: number;
    taxableAmount: number;
    taxAmount: number;
    roundingOffAmount: number;
    finalAmount: number;
    totalDiscount: number;
    setModal: (modal: { message: string; type: State } | null) => void;
    // From usePurchaseGodownAssignment — see the cross-hook-dependency note in
    // that hook for why isDrawerOpen/isGodownAssignOpen live there instead of
    // here.
    godowns: Godown[];
    setIsGodownAssignOpen: (open: boolean) => void;
    setIsDrawerOpen: (open: boolean) => void;
    godownAssignments: Record<string, GodownSplit[]>;
    setGodownAssignments: React.Dispatch<React.SetStateAction<Record<string, GodownSplit[]>>>;
    // Supplier rate-change alert: audit fields to store on each line, valid only for
    // the supplier the rates were compared against.
    rateAudit?: { supplierId: string; forLine: (line: PurchaseItem) => RateAudit | null };
    // Purchase bill print: save ke baad bill data yahan set hota hai (sirf jab enablePurchasePrint ON ho)
    setSavedPurchaseData?: (d: { id: string; number: string; invoiceData: any } | null) => void;
}

// Owns the payment-drawer flow — moved verbatim from Purchase.tsx:
// handleProceedToPayment (the MRP/invoice-number validation gate that also
// decides whether to route through the godown-assign modal first),
// getParsedInvoiceDate, handleSavePurchase, createNewPurchase (the Firestore
// transaction for a brand-new purchase — money-critical), updateExistingPurchase
// (the Firestore transaction for edit-mode saves — money-critical), and
// showSuccessModal. The QR/print-preview state (showPrintQrModal,
// handleNavigateToQrPage, handleCloseQrModal) is folded in here too, rather
// than into usePurchaseCart or its own hook — it's populated by
// createNewPurchase (right after a successful save, when
// enableBarcodePrinting is on) and only read by two tiny handlers that both
// just need `navigate`, which this hook already has. Purchase.tsx has no
// `isSaving`-equivalent guard around handleSavePurchase (unlike Sales.tsx) —
// preserved as-is, not added.
export const usePurchasePayment = ({
    currentUser,
    purchaseSettings,
    navigate,
    items,
    setItems,
    availableItems,
    setAvailableItems,
    invoiceNumber,
    setInvoiceNumber,
    isInvoiceNumberManuallyEdited,
    invoiceDate,
    billTaxType,
    editModeData,
    purchaseIdToEdit,
    subtotal,
    taxableAmount,
    taxAmount,
    roundingOffAmount,
    finalAmount,
    totalDiscount,
    setModal,
    godowns,
    setIsGodownAssignOpen,
    setIsDrawerOpen,
    godownAssignments,
    setGodownAssignments,
    rateAudit,
    setSavedPurchaseData,
}: UsePurchasePaymentParams) => {
    const [showPrintQrModal, setShowPrintQrModal] = useState<PurchaseItem[] | null>(null);

    const handleProceedToPayment = () => {
        if (items.length === 0) {
            setModal({ message: 'Please add items to purchase.', type: State.ERROR });
            return;
        }
        if (items.some(i => !(Number(i.quantity) > 0))) {
            setModal({ message: 'Quantity must be greater than 0.', type: State.ERROR });
            return;
        }
        if (purchaseSettings?.inputMRP) {
            const missingMrpItem = items.find(item => (item.mrp === undefined || item.mrp === null || item.mrp <= 0));
            if (missingMrpItem) {
                setModal({ message: `Cannot proceed: MRP is required but missing or invalid for "${missingMrpItem.name}". Please input MRP for all items.`, type: State.ERROR });
                return;
            }
        }
        // Quick-added items: need a name + rate, and must not already be in the catalogue
        const newItemError = validateNewItemLines(
            items,
            availableItems.map(a => a.name),
            (l) => Number(l.purchasePrice) || 0,
            availableItems.map(a => a.barcode || a.id || ''),
        );
        if (newItemError) {
            setModal({ message: newItemError, type: State.ERROR });
            return;
        }
        if (!invoiceNumber.trim()) {
            setModal({ message: "Invoice Number is required.", type: State.ERROR });
            return;
        }
        if (purchaseSettings?.enableGodownAssignment) {
            setIsGodownAssignOpen(true);
        } else {
            setIsDrawerOpen(true);
        }
    };

    const getParsedInvoiceDate = () => {
        try {
            if (!invoiceDate) return new Date();

            const parts = invoiceDate.split('-'); // [YYYY, MM, DD]

            if (parts.length === 3) {
                const year = parseInt(parts[0], 10);
                const month = parseInt(parts[1], 10) - 1; // Months are 0-indexed in JS
                const day = parseInt(parts[2], 10);

                // 1. Get the exact current time right now (e.g., 2:45:30 PM)
                const finalDate = new Date();

                // 2. Inject ONLY the Year, Month, and Day from the calendar input
                finalDate.setFullYear(year);
                finalDate.setMonth(month);
                finalDate.setDate(day);

                // Result: The user's selected date + the exact current time!
                return finalDate;
            }
        } catch (e) {
            console.error("Date parsing error", e);
        }
        return new Date(); // Safe fallback
    };

    const handleSavePurchase = async (completionData: PaymentCompletionData) => {
        if (!currentUser?.companyId) {
            setModal({ message: 'User or company information missing.', type: State.ERROR });
            return;
        }
        if (purchaseSettings?.requireSupplierName && !completionData.partyName.trim()) { setModal({ message: 'Supplier name is required.', type: State.ERROR }); setIsDrawerOpen(true); return; }
        if (purchaseSettings?.requireSupplierMobile && !completionData.partyNumber.trim()) { setModal({ message: 'Supplier mobile is required.', type: State.ERROR }); setIsDrawerOpen(true); return; }

        const taxType = billTaxType;

        const finalTaxType = taxType;
        const gstScheme = taxType === 'exempt' ? 'none' : 'regular';

        const savedSupplierId = getPartyDocId(completionData.partyName, completionData.partyNumber);
        const formattedItemsForDB = formatPurchaseItemsForDB(items, finalTaxType).map((fi, idx) => {
            const rest = omitKeys(fi, ['rateReviewedFor', 'scannedName', 'scanSuggestionId', ...CART_ONLY_SUPPLIER_KEYS]);
            const audit = rateAudit && rateAudit.supplierId === savedSupplierId && items[idx]
                ? rateAudit.forLine(items[idx])
                : null;
            return (audit ? { ...rest, ...audit } : rest) as PurchaseItem;
        });

        if (editModeData && purchaseIdToEdit) {
            await updateExistingPurchase(purchaseIdToEdit, completionData, formattedItemsForDB, gstScheme, finalTaxType);
        } else {
            await createNewPurchase(completionData, formattedItemsForDB, gstScheme, finalTaxType);
        }
    };

    // Quick-added items: inside the save transaction, swap their temp ids for real
    // barcodes (reads only - call before any write) and get the writer for the item docs.
    const reserveAndRemapNewItems = async (transaction: Transaction, companyId: string, formattedItemsForDB: PurchaseItem[]) => {
        const reservation = await reserveNewItemIdsInTxn(transaction, db, companyId, newItemTempIds(items));
        const docs = newItemDocs(items, reservation.idMap, itemDocFromPurchaseLine);
        return {
            idMap: reservation.idMap,
            dbLines: remapNewItemIds(formattedItemsForDB, reservation.idMap),
            cartLines: remapNewItemIds(items, reservation.idMap),
            created: docs.map(d => ({
                ...d.data, id: d.barcode, barcode: d.data.barcode || d.barcode, stock: 0, unit: 'pcs', unitMultiplier: 1,
                moq: 1, restockQuantity: 0, amount: 0, itemGroupId: '', isDeleted: false,
            } as unknown as Item)),
            // Creates the items (stock 0) - call after every read, before the stock updates
            writeNewItems: () => writeNewItemsInTxn(transaction, db, companyId, docs, reservation.nextSequence),
        };
    };

    const createNewPurchase = async (
        completionData: PaymentCompletionData,
        formattedItemsForDB: PurchaseItem[],
        gstScheme: 'regular' | 'composition' | 'none',
        finalTaxType: 'inclusive' | 'exclusive' | 'exempt'
    ) => {
        if (!currentUser?.companyId) return;
        const companyId = currentUser.companyId;
        const typedInvoiceNumber = invoiceNumber.trim();

        try {
            const manualDiscount = completionData.discount || 0;
            const expensesTotal = (completionData.expenses ?? []).reduce((s, e) => s + (Number(e.amount) || 0), 0);
            const finalTotalAmount = Math.max(0, finalAmount - manualDiscount + expensesTotal);
            let finalInvoiceNumber = '';
            let quickIdMap = new Map<string, string>();
            let createdItems: Item[] = [];
            let savedPurchaseForPrint: any = null;

            await runTransaction(db, async (transaction) => {
                // Counter peek + uniqueness check + increment + document write all
                // happen inside this ONE transaction now (previously the counter
                // peek/increment were two separate, disconnected calls that both
                // completed before this transaction even started — so two tabs
                // saving around the same time could each peek the same suggested
                // number and both bake it into their purchase doc, since neither
                // the increment nor this write ever re-checked what was actually
                // saved). The registry doc's ID IS the invoice number, so a second
                // transaction racing to use the same number — auto-suggested OR
                // hand-typed — always loses this get()+exists() check once the
                // first transaction commits, instead of silently duplicating it.
                const counterRef = doc(db, 'companies', companyId, 'counters', 'purchaseCounter');
                const settingsRef = doc(db, 'companies', companyId, 'settings', 'purchase-settings');
                const [counterDoc, settingsDoc] = await Promise.all([
                    transaction.get(counterRef),
                    transaction.get(settingsRef),
                ]);

                const prefix = settingsDoc.exists() ? (settingsDoc.data().voucherPrefix || 'PUR') : 'PUR';
                const currentFY = getFinancialYear();
                let nextNumber = 1;
                if (counterDoc.exists()) {
                    const counterData = counterDoc.data();
                    nextNumber = counterData.financialYear === currentFY ? (counterData.currentNumber || 1) : 1;
                }
                // If the user did NOT type the number themselves, never trust the number on
                // screen (it can be stale after idle time). Take the next free number from
                // the database, skipping any already-used ones.
                // If the user DID type it, use exactly that and fail if it's taken.
                const manuallyTyped = isInvoiceNumberManuallyEdited.current && !!typedInvoiceNumber;
                let counterNext: number | null = null;
                let registryRef = doc(db, 'companies', companyId, 'purchaseInvoiceRegistry', 'placeholder');

                // Walk forward from `start` past numbers that already have a registry doc
                const skipUsed = async (start: number) => {
                    let c = start;
                    for (let i = 0; i < 500; i++) {
                        const s = await transaction.get(
                            doc(db, 'companies', companyId, 'purchaseInvoiceRegistry', toRegistryKey(`${prefix}-${c}`))
                        );
                        if (!s.exists()) break;
                        c++;
                    }
                    return c;
                };

                if (manuallyTyped) {
                    finalInvoiceNumber = typedInvoiceNumber;
                    registryRef = doc(db, 'companies', companyId, 'purchaseInvoiceRegistry', toRegistryKey(finalInvoiceNumber));
                    const registrySnap = await transaction.get(registryRef);
                    if (registrySnap.exists()) {
                        throw new Error(`INVOICE_NUMBER_TAKEN:${finalInvoiceNumber}`);
                    }
                    // Typed number happens to be the suggested one -> move the counter on, past used numbers
                    if (typedInvoiceNumber === `${prefix}-${nextNumber}`) counterNext = await skipUsed(nextNumber + 1);
                } else {
                    let candidate = nextNumber;
                    for (let i = 0; i < 500; i++) {
                        finalInvoiceNumber = `${prefix}-${candidate}`;
                        registryRef = doc(db, 'companies', companyId, 'purchaseInvoiceRegistry', toRegistryKey(finalInvoiceNumber));
                        const snap = await transaction.get(registryRef);
                        if (!snap.exists()) break;
                        candidate++;
                    }
                    // Next suggestion must not be a number typed by hand earlier
                    counterNext = await skipUsed(candidate + 1);
                }

                if (!finalInvoiceNumber) {
                    throw new Error('EMPTY_INVOICE_NUMBER');
                }

                // Supplier price book (last rate per item) — a record of what was paid,
                // never a price change. Read now: all transaction reads go before writes.
                const supplierBookId = getPartyDocId(completionData.partyName, completionData.partyNumber);
                const bookRef = supplierBookId
                    ? doc(db, 'companies', companyId, SUPPLIER_PRICE_BOOK_COLLECTION, supplierBookId)
                    : null;
                const bookSnap = bookRef ? await transaction.get(bookRef) : null;

                // Quick-added items: reserve barcodes now (still in the read phase)
                const quick = await reserveAndRemapNewItems(transaction, companyId, formattedItemsForDB);
                const dbLines = quick.dbLines;
                const cartLines = quick.cartLines;
                quickIdMap = quick.idMap;
                createdItems = quick.created;

                const purchaseDate = getParsedInvoiceDate();
                const purchaseData: Omit<PurchaseDocumentData, 'id'> = {
                    userId: currentUser.uid,
                    partyName: completionData.partyName.trim(),
                    partyNumber: completionData.partyNumber.trim(),
                    partyAddress: completionData.partyAddress || '',
                    partyGstin: completionData.partyGST || '',
                    invoiceNumber: finalInvoiceNumber,
                    items: dbLines,
                    subtotal: subtotal,
                    totalDiscount: totalDiscount,
                    taxableAmount: taxableAmount,
                    taxAmount: taxAmount,
                    gstScheme: gstScheme,
                    taxType: finalTaxType,
                    roundingOff: roundingOffAmount,
                    manualDiscount: manualDiscount,
                    expenses: completionData.expenses ?? [],
                    extraExpenseAmount: expensesTotal,
                    narration: completionData.narration || '',
                    transportDetails: completionData.transportDetails,
                    totalAmount: finalTotalAmount,
                    paymentMethods: completionData.paymentDetails,
                    createdAt: purchaseDate,
                    companyId: companyId,
                    voucherName: purchaseSettings?.voucherName ?? 'Purchase',
                    ...(completionData.dueDate ? { dueDate: completionData.dueDate } : {}),
                };

                const newPurchaseRef = doc(collection(db, 'companies', companyId, 'purchases'));
                transaction.set(newPurchaseRef, sanitizeForFirestore(purchaseData));
                savedPurchaseForPrint = { ...purchaseData, id: newPurchaseRef.id };
                transaction.set(registryRef, { purchaseId: newPurchaseRef.id, createdAt: serverTimestamp() });

                if (bookRef) {
                    const incoming = entriesFromPurchase(dbLines, {
                        taxType: finalTaxType,
                        date: purchaseDate.getTime(),
                        invoiceNumber: finalInvoiceNumber,
                        purchaseId: newPurchaseRef.id,
                    });
                    const toWrite = pickNewerEntries(bookSnap?.exists() ? bookSnap.data().items : undefined, incoming);
                    if (Object.keys(toWrite).length > 0) {
                        transaction.set(bookRef, {
                            supplierName: completionData.partyName.trim(),
                            supplierNumber: completionData.partyNumber.trim(),
                            updatedAt: serverTimestamp(),
                            items: toWrite,
                        }, { merge: true });
                    }
                }

                if (counterNext !== null) {
                    transaction.set(counterRef, { currentNumber: counterNext, financialYear: currentFY }, { merge: false });
                }

                // Group by (productId, destination) — the same cart line can itself
                // be split across multiple destinations, and the same product can
                // appear as multiple cart lines — so aggregate per destination
                // across every split of every line, not just per product.
                quick.writeNewItems();

                const perProductUpdates = new Map<string, { shopQty: number; godownQty: Map<string, number> }>();
                cartLines.forEach(cartItem => {
                    const pid = cartItem.productId || cartItem.id;
                    const baseQty = roundQty((cartItem.quantity || 1) * (cartItem.tierQuantity || 1));
                    const splits = godownAssignments[cartItem.id];
                    const rows: GodownSplit[] = (splits && splits.length > 0)
                        ? splits
                        : [{ godownId: SHOP_ID, quantity: baseQty }];

                    if (!perProductUpdates.has(pid)) {
                        perProductUpdates.set(pid, { shopQty: 0, godownQty: new Map() });
                    }
                    const entry = perProductUpdates.get(pid)!;

                    rows.forEach(({ godownId, quantity }) => {
                        if (!quantity) return;
                        if (godownId === SHOP_ID) {
                            entry.shopQty += quantity;
                        } else {
                            entry.godownQty.set(godownId, (entry.godownQty.get(godownId) || 0) + quantity);
                        }
                    });
                });

                perProductUpdates.forEach((upd, pid) => {
                    const itemRef = doc(db, "companies", companyId, "items", pid);
                    const updatePayload: Record<string, any> = { updatedAt: serverTimestamp() };

                    if (upd.shopQty > 0) {
                        updatePayload.stock = firebaseIncrement(roundQty(upd.shopQty));
                    }
                    upd.godownQty.forEach((qty, godownId) => {
                        updatePayload[`godownStock.${godownId}`] = firebaseIncrement(roundQty(qty));
                    });
                    transaction.update(itemRef, updatePayload);

                    const matchedItem = dbLines.find(i => i.id === pid);

                    if (upd.shopQty > 0) {
                        const transferRef = doc(collection(db, 'companies', companyId, 'stockTransfers'));
                        transaction.set(transferRef, {
                            itemId: pid,
                            itemName: matchedItem?.name || '',
                            quantity: upd.shopQty,
                            type: 'purchase-in',
                            toGodownId: SHOP_ID,
                            toGodownName: 'Shop',
                            date: getParsedInvoiceDate().getTime(),
                            refInvoice: finalInvoiceNumber,
                            createdAt: Date.now(),
                        });
                    }

                    upd.godownQty.forEach((qty, godownId) => {
                        const godown = godowns.find(g => g.id === godownId);
                        const transferRef = doc(collection(db, 'companies', companyId, 'stockTransfers'));
                        transaction.set(transferRef, {
                            itemId: pid,
                            itemName: matchedItem?.name || '',
                            quantity: qty,
                            type: 'purchase-in',
                            toGodownId: godownId,
                            toGodownName: godown?.name || '',
                            date: getParsedInvoiceDate().getTime(),
                            refInvoice: finalInvoiceNumber,
                            createdAt: Date.now(),
                        });
                    });
                });
            });
            isInvoiceNumberManuallyEdited.current = false;
            clearPurchaseReportCache(companyId);
            clearStockTransferCache(companyId);
            setAvailableItems(prev => prev.map(item => {
                const shopDelta = items
                    .filter(i => (i.productId || i.id) === item.id)
                    .reduce((sum, i) => {
                        const baseQty = (i.quantity || 1) * (i.tierQuantity || 1);
                        const splits = godownAssignments[i.id];
                        const rows: GodownSplit[] = (splits && splits.length > 0)
                            ? splits
                            : [{ godownId: SHOP_ID, quantity: baseQty }];
                        const shopQty = rows
                            .filter(r => r.godownId === SHOP_ID)
                            .reduce((s, r) => s + (r.quantity || 0), 0);
                        return sum + shopQty;
                    }, 0);
                if (shopDelta === 0) return item;
                return { ...item, stock: roundQty((item.stock || 0) + shopDelta) };
            }));
            if (createdItems.length > 0) {
                // New items are in the catalogue now - next bill finds them straight away
                const cartNow = remapNewItemIds(items, quickIdMap);
                const shopQtyOf = (pid: string) => cartNow
                    .filter(i => i.productId === pid)
                    .reduce((sum, i) => {
                        const baseQty = (i.quantity || 1) * (i.tierQuantity || 1);
                        const splits = godownAssignments[i.id];
                        if (!splits || splits.length === 0) return sum + baseQty;
                        return sum + splits.filter(r => r.godownId === SHOP_ID).reduce((s, r) => s + (r.quantity || 0), 0);
                    }, 0);
                const fresh = createdItems.map(it => ({ ...it, stock: shopQtyOf(it.id!) }));
                setAvailableItems(prev => [...prev.filter(p => !fresh.some(f => f.id === p.id)), ...fresh]);
            }
            setIsDrawerOpen(false);
            setGodownAssignments({});
            // New lines now point at their real items (matters for "copy voucher" + barcode printing)
            const savedItemsCopy = remapNewItemIds([...items], quickIdMap);
            // Next bill from this supplier links these scanned names on its own
            rememberScanAliases(companyId, savedItemsCopy
                .filter(i => i.scannedName)
                .map(i => ({ billName: i.scannedName, itemId: i.productId })));
            localStorage.removeItem(`purchase_cart_draft_${currentUser?.companyId}`);

            if (!purchaseSettings?.copyVoucherAfterSaving) {
                setItems([]);
                const nextNum = await peekNextPurchaseNumber(companyId);
                setInvoiceNumber(nextNum);
            } else if (quickIdMap.size > 0) {
                setItems(prev => remapNewItemIds(prev, quickIdMap));
            }
            const wantsPrint = !!savedPurchaseForPrint && !!setSavedPurchaseData;
            if (wantsPrint) {
                // Ek hi "Purchase saved" popup: Print / Share / Barcode
                setSavedPurchaseData!({
                    id: savedPurchaseForPrint.id,
                    number: finalInvoiceNumber,
                    invoiceData: savedPurchaseForPrint,
                });
                if (purchaseSettings?.enableBarcodePrinting) setShowPrintQrModal(savedItemsCopy);
            } else if (purchaseSettings?.enableBarcodePrinting) {
                setShowPrintQrModal(savedItemsCopy);
            } else {
                setModal({ message: `Purchase #${finalInvoiceNumber} saved!`, type: State.SUCCESS });
                setTimeout(() => { setModal(null); }, 1500);
            }
        } catch (err: any) {
            console.error('Error saving purchase:', err?.code, err?.message);
            if (typeof err?.message === 'string' && err.message.startsWith('INVOICE_NUMBER_TAKEN:')) {
                const takenNumber = err.message.split(':')[1];
                try {
                    const nextNum = await advancePurchaseCounterPastDuplicates(companyId);
                    isInvoiceNumberManuallyEdited.current = false;
                    setInvoiceNumber(nextNum);
                } catch (advanceErr) {
                    console.error("Failed to advance purchase counter:", advanceErr);
                }
                setModal({ message: `Invoice number ${takenNumber} is repeating. Moved to the next available number — please save again.`, type: State.ERROR });
            } else if (err?.message === 'EMPTY_INVOICE_NUMBER') {
                setModal({ message: 'Please enter an invoice number.', type: State.ERROR });
            } else if (err?.code === 'unavailable' || err?.message?.includes('network-request-failed')) {
                setModal({ message: 'Network lost during save. Please check your connection and try again.', type: State.ERROR });
            } else if (err?.message?.includes('undefined') || err?.message?.includes('invalid data')) {
                setModal({ message: 'Save failed due to invalid data. Please refresh and try again.', type: State.ERROR });
            } else if (err?.code === 'permission-denied') {
                setModal({ message: 'You do not have permission to complete this action.', type: State.ERROR });
            } else if (err?.code === 'aborted') {
                setModal({ message: 'Transaction conflict. Please try again.', type: State.ERROR });
            } else {
                setModal({ message: 'Failed to save purchase. Please try again.', type: State.ERROR });
            }
        }
    };

    const updateExistingPurchase = async (
        purchaseId: string,
        completionData: PaymentCompletionData,
        formattedItemsForDB: PurchaseItem[],
        gstScheme: 'regular' | 'composition' | 'none',
        finalTaxType: 'inclusive' | 'exclusive' | 'exempt'
    ) => {
        if (!editModeData || !currentUser?.companyId) return;
        const companyId = currentUser.companyId;

        try {
            const manualDiscount = completionData.discount || 0;
            const expensesTotal = (completionData.expenses ?? []).reduce((s, e) => s + (Number(e.amount) || 0), 0);
            const finalTotalAmount = Math.max(0, finalAmount - manualDiscount + expensesTotal);
            let editCreatedItems: Item[] = [];
            let editDbLines: PurchaseItem[] = formattedItemsForDB;

            await runTransaction(db, async (transaction) => {
                const purchaseRef = doc(db, 'companies', companyId, 'purchases', purchaseId);
                const purchaseDoc = await transaction.get(purchaseRef);
                if (!purchaseDoc.exists()) throw new Error("Purchase not found.");

                // Supplier price book — read before any write (see createNewPurchase)
                const supplierBookId = getPartyDocId(completionData.partyName, completionData.partyNumber);
                const bookRef = supplierBookId
                    ? doc(db, 'companies', companyId, SUPPLIER_PRICE_BOOK_COLLECTION, supplierBookId)
                    : null;
                const bookSnap = bookRef ? await transaction.get(bookRef) : null;

                // Quick-added items: reserve barcodes now (still in the read phase)
                const quick = await reserveAndRemapNewItems(transaction, companyId, formattedItemsForDB);
                const dbLines = quick.dbLines;
                editCreatedItems = quick.created;
                editDbLines = dbLines;

                const originalItemsMap = new Map(
                    (purchaseDoc.data().items as PurchaseItem[] || []).map(item =>
                        [item.id, (item.quantity || 1) * (item.tierQuantity || 1)]  // 👈 CHANGED
                    )
                );
                const currentItemsMap = new Map(
                    dbLines.map(item =>
                        [item.id, (item.quantity || 1) * (item.tierQuantity || 1)]  // 👈 CHANGED
                    )
                );
                const allItemIds = new Set([...originalItemsMap.keys(), ...currentItemsMap.keys()]);

                const finalInvoiceNumber = invoiceNumber.trim();
                if (!finalInvoiceNumber) {
                    throw new Error('EMPTY_INVOICE_NUMBER');
                }
                // Only touch the registry if the number actually changed during this
                // edit — re-saving with the same number it already owns must not
                // trip the "already taken" check against itself.
                if (finalInvoiceNumber !== purchaseDoc.data().invoiceNumber) {
                    const registryRef = doc(db, 'companies', companyId, 'purchaseInvoiceRegistry', toRegistryKey(finalInvoiceNumber));
                    const registrySnap = await transaction.get(registryRef);
                    if (registrySnap.exists()) {
                        throw new Error(`INVOICE_NUMBER_TAKEN:${finalInvoiceNumber}`);
                    }
                    transaction.set(registryRef, { purchaseId, createdAt: serverTimestamp() });
                }

                quick.writeNewItems();

                allItemIds.forEach(id => {
                    const oldQty = originalItemsMap.get(id) || 0;
                    const newQty = currentItemsMap.get(id) || 0;
                    const difference = roundQty(newQty - oldQty);

                    if (difference !== 0) {
                        const itemRef = doc(db, 'companies', companyId, 'items', id);
                        transaction.update(itemRef, {
                            stock: firebaseIncrement(difference)
                        });
                    }
                });

                const editedDate = getParsedInvoiceDate();

                // The edit replaces paymentMethods. Keep paymentHistory and dueAmount in step with it,
                // or the Party Ledger shows the bill as paid (from the history) and due (from paymentMethods) at once.
                const newPaymentMethods = completionData.paymentDetails || {};
                const oldHistory = (purchaseDoc.data().paymentHistory || []) as BillPayment[];
                const trimmedHistory = trimHistoryToPaymentMethods(oldHistory, newPaymentMethods);

                const updatedPurchaseData: Partial<PurchaseDocumentData> & { paymentHistory?: BillPayment[]; dueAmount?: number } = {
                    partyName: completionData.partyName.trim(),
                    partyNumber: completionData.partyNumber.trim(),
                    partyAddress: completionData.partyAddress || '',
                    partyGstin: completionData.partyGST || '',
                    invoiceNumber: finalInvoiceNumber,
                    items: dbLines,
                    subtotal: subtotal,
                    totalDiscount: totalDiscount,
                    taxableAmount: taxableAmount,
                    taxAmount: taxAmount,
                    gstScheme: gstScheme,
                    taxType: finalTaxType,
                    roundingOff: roundingOffAmount,
                    manualDiscount: manualDiscount,
                    expenses: completionData.expenses ?? [],
                    extraExpenseAmount: expensesTotal,
                    narration: completionData.narration || '',
                    transportDetails: completionData.transportDetails,
                    totalAmount: finalTotalAmount,
                    paymentMethods: newPaymentMethods,
                    dueAmount: Math.max(0, Number(newPaymentMethods.due) || 0),
                    ...(trimmedHistory !== oldHistory ? { paymentHistory: trimmedHistory } : {}),
                    updatedAt: serverTimestamp(),
                    createdAt: editedDate,
                    ...(completionData.dueDate ? { dueDate: completionData.dueDate } : {}),
                };

                transaction.update(purchaseRef, sanitizeForFirestore(updatedPurchaseData));

                if (bookRef) {
                    const incoming = entriesFromPurchase(dbLines, {
                        taxType: finalTaxType,
                        date: editedDate.getTime(),
                        invoiceNumber: finalInvoiceNumber,
                        purchaseId,
                    });
                    const toWrite = pickNewerEntries(bookSnap?.exists() ? bookSnap.data().items : undefined, incoming);
                    if (Object.keys(toWrite).length > 0) {
                        transaction.set(bookRef, {
                            supplierName: completionData.partyName.trim(),
                            supplierNumber: completionData.partyNumber.trim(),
                            updatedAt: serverTimestamp(),
                            items: toWrite,
                        }, { merge: true });
                    }
                }
            });
            // ✅ FIX: Update local inventory immediately for edit mode
            setAvailableItems(prev => prev.map(item => {
                const oldQty = ((editModeData?.items || []) as PurchaseItem[])
                    .filter(i => (i.productId || i.id) === item.id)
                    .reduce((sum, i) => sum + (i.quantity || 1), 0);
                const newQty = editDbLines
                    .filter(i => i.id === item.id)
                    .reduce((sum, i) => sum + (i.quantity || 1), 0);
                const delta = roundQty(newQty - oldQty);
                if (delta === 0) return item;
                return { ...item, stock: roundQty((item.stock || 0) + delta) };
            }));
            if (editCreatedItems.length > 0) {
                const fresh = editCreatedItems.map(it => ({
                    ...it,
                    stock: editDbLines.filter(i => i.id === it.id).reduce((s, i) => s + (i.quantity || 1) * (i.tierQuantity || 1), 0),
                }));
                setAvailableItems(prev => [...prev.filter(p => !fresh.some(f => f.id === p.id)), ...fresh]);
            }

            clearPurchaseReportCache(companyId);
            clearStockTransferCache(companyId);
            notify({
                type: 'PURCHASE_EDITED',
                category: 'sale',
                severity: 'info',
                title: 'Purchase bill edited',
                message: `${invoiceNumber.trim()} was edited by ${currentUser.name || 'a user'}. New total ${inr(finalTotalAmount)}.`,
                dedupeKey: `${purchaseId}_${Date.now()}`,
            });
            showSuccessModal('Purchase updated successfully!', ROUTES.JOURNAL);
        } catch (err: any) {
            console.error('Error updating purchase:', err?.code, err?.message);
            if (typeof err?.message === 'string' && err.message.startsWith('INVOICE_NUMBER_TAKEN:')) {
                const takenNumber = err.message.split(':')[1];
                setModal({ message: `Invoice number ${takenNumber} is already in use. Please choose a different number.`, type: State.ERROR });
            } else if (err?.message === 'EMPTY_INVOICE_NUMBER') {
                setModal({ message: 'Please enter an invoice number.', type: State.ERROR });
            } else if (err?.code === 'unavailable' || err?.message?.includes('network-request-failed')) {
                setModal({ message: 'Network lost during update. Please check your connection and try again.', type: State.ERROR });
            } else if (err?.message?.includes('undefined') || err?.message?.includes('invalid data')) {
                setModal({ message: 'Update failed due to invalid data. Please refresh and try again.', type: State.ERROR });
            } else if (err?.code === 'permission-denied') {
                setModal({ message: 'You do not have permission to complete this action.', type: State.ERROR });
            } else if (err?.code === 'aborted') {
                setModal({ message: 'Transaction conflict. Please try again.', type: State.ERROR });
            } else {
                setModal({ message: 'Failed to update purchase. Please try again.', type: State.ERROR });
            }
        }
    };

    const showSuccessModal = (message: string, navigateTo?: string) => {
        localStorage.removeItem('purchase_cart_draft');
        setIsDrawerOpen(false);
        setModal({ message, type: State.SUCCESS });
        setTimeout(() => {
            setModal(null);
            if (navigateTo) {
                navigate(navigateTo);
            } else if (!purchaseSettings?.copyVoucherAfterSaving) {
                setItems([]);
            }
        }, 1500);
    };

    const handleNavigateToQrPage = () => {
        if (showPrintQrModal) {
            const itemsForPrint = showPrintQrModal.map((item: PurchaseItem) => ({
                ...item,
                id: item.productId || item.id,
                purchasePrice: Number(item.purchasePrice || 0) // Ensure number for QR print
            }));
            navigate(ROUTES.PRINTQR, { state: { prefilledItems: itemsForPrint } });
            setShowPrintQrModal(null);
        }
    };

    const handleCloseQrModal = () => { setShowPrintQrModal(null); };

    return {
        showPrintQrModal, setShowPrintQrModal,
        handleProceedToPayment,
        getParsedInvoiceDate,
        handleSavePurchase,
        createNewPurchase,
        updateExistingPurchase,
        showSuccessModal,
        handleNavigateToQrPage,
        handleCloseQrModal,
    };
};
