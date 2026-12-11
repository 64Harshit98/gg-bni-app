import { db } from '../lib/Firebase';
import { doc, runTransaction, DocumentReference, getDoc, type Transaction, type DocumentSnapshot } from 'firebase/firestore';

/**
 * Returns Indian Financial Year string for internal tracking only.
 * Not shown in the invoice number — just used to detect year change.
 */
export const getFinancialYear = (date: Date = new Date()): string => {
    const year = date.getFullYear();
    const month = date.getMonth(); // Jan=0 ... Apr=3
    if (month >= 3) {
        return `${year}-${String(year + 1).slice(-2)}`; // Apr-Dec
    } else {
        return `${year - 1}-${String(year).slice(-2)}`; // Jan-Mar
    }
};
/** Registry doc id. Year is part of the key, so INV-1 of last year never blocks INV-1 of this year. */
export const toRegistryKey = (invoiceNumber: string) =>
    encodeURIComponent(`${getFinancialYear()}_${invoiceNumber}`);

/** First number >= start that has no registry doc yet (i.e. not used by any bill). */
export const firstFreeNumber = async (
    companyId: string,
    registryCollection: 'salesInvoiceRegistry' | 'purchaseInvoiceRegistry',
    prefix: string,
    start: number,
): Promise<number> => {
    let candidate = start;
    for (let i = 0; i < 500; i++) {
        const snap = await getDoc(
            doc(db, 'companies', companyId, registryCollection, toRegistryKey(`${prefix}-${candidate}`))
        );
        if (!snap.exists()) return candidate;
        candidate++;
    }
    return candidate;
};
interface CounterData {
    currentNumber: number;
    financialYear: string;
}

/**
 * Next number from a counter doc. New financial year -> back to 1.
 * Old counters that never stored financialYear are treated as the current year
 * (so nothing resets by surprise the first time after this change).
 */
export const nextNumberFromCounter = (data: any, fy: string = getFinancialYear()): number => {
    if (!data) return 1;
    if (data.financialYear === undefined) return data.currentNumber || 1;
    return data.financialYear === fy ? (data.currentNumber || 1) : 1;
};
/**
 * Generates the next invoice number for a specific company.
 * @param companyId The ID of the company to get the counter for.
 */
export const peekNextInvoiceNumber = async (companyId: string): Promise<string> => {
    if (!companyId) throw new Error("A valid companyId must be provided.");

    const settingsRef = doc(db, 'companies', companyId, 'settings', 'sales-settings');
    const counterRef = doc(db, 'companies', companyId, 'counters', 'invoiceCounter');

    const [settingsSnap, counterSnap] = await Promise.all([
        getDoc(settingsRef),
        getDoc(counterRef)
    ]);

    const prefix = settingsSnap.exists() ? (settingsSnap.data().voucherPrefix || 'INV') : 'INV';
    //const currentFY = getFinancialYear();

    // Same rule as the Sales save transaction: the counter simply holds the next
    // number. (The save never writes financialYear, so resetting here made the box
    // show INV-1 while the real next number was different.)
    const counterNumber = counterSnap.exists() ? (counterSnap.data().currentNumber || 1) : 1;
    // Never suggest a number that is already used (e.g. one typed manually earlier)
    const nextNumber = await firstFreeNumber(companyId, 'salesInvoiceRegistry', prefix, counterNumber);

    return `${prefix}-${nextNumber}`;
};

// 2. WRITE: Use this inside your handleSavePayment logic
export const incrementInvoiceCounter = async (companyId: string) => {
    const counterRef = doc(db, 'companies', companyId, 'counters', 'invoiceCounter');
    const currentFY = getFinancialYear();

    await runTransaction(db, async (transaction) => {
        const counterDoc = await transaction.get(counterRef);

        let nextNumber = 1;
        if (counterDoc.exists()) {
            const data = counterDoc.data() as CounterData;
            nextNumber = data.financialYear === currentFY ? (data.currentNumber || 1) : 1;
        }

        // merge:false zaroori hai warna purani financialYear field reh sakti hai
        transaction.set(
            counterRef,
            { currentNumber: nextNumber + 1, financialYear: currentFY },
            { merge: false }
        );
    });
};

/**
 * Generates the next purchase invoice number for a specific company.
 * @param companyId The ID of the company to get the counter for.
 */
// 1. READ ONLY: Use this for the useEffect/Frontend display
export const peekNextPurchaseNumber = async (companyId: string): Promise<string> => {
    const settingsRef = doc(db, 'companies', companyId, 'settings', 'purchase-settings');
    const counterRef = doc(db, 'companies', companyId, 'counters', 'purchaseCounter');

    const [settingsSnap, counterSnap] = await Promise.all([
        getDoc(settingsRef),
        getDoc(counterRef)
    ]);

    const prefix = settingsSnap.exists() ? (settingsSnap.data().voucherPrefix || 'PUR') : 'PUR';
    const currentFY = getFinancialYear();

        const counterNumber = nextNumberFromCounter(counterSnap.exists() ? counterSnap.data() : null, currentFY);
    const nextNumber = await firstFreeNumber(companyId, 'purchaseInvoiceRegistry', prefix, counterNumber);

    return `${prefix}-${nextNumber}`;
};

// 2. WRITE: Use this inside your handleSavePayment logic
export const incrementPurchaseCounter = async (companyId: string) => {
    const counterRef = doc(db, 'companies', companyId, 'counters', 'purchaseCounter');
    const currentFY = getFinancialYear();

    await runTransaction(db, async (transaction) => {
        const counterDoc = await transaction.get(counterRef);

        let nextNumber = 1;
        if (counterDoc.exists()) {
            const data = counterDoc.data() as CounterData;
            nextNumber = data.financialYear === currentFY ? (data.currentNumber || 1) : 1;
        }

        transaction.set(
            counterRef,
            { currentNumber: nextNumber + 1, financialYear: currentFY },
            { merge: false }
        );
    });
};
export const OrderInvoiceNumber = async (companyId: string): Promise<string> => {
    if (!companyId) {
        throw new Error("A valid companyId must be provided.");
    }

    // --- FIX: Use the multi-tenant path ---
    // Note: Your original path was 'counter' (singular), I've kept it here.
    // You may want to standardize on 'counters' (plural).
    const counterRef: DocumentReference = doc(db, 'companies', companyId, 'counters', 'orderInvoice');
    const currentFY = getFinancialYear();

    try {
        const newNumber = await runTransaction(db, async (transaction) => {
            const counterDoc = await transaction.get(counterRef);
            let nextNumber = 1001;

            if (counterDoc.exists()) {
                const data = counterDoc.data() as CounterData;
                if (data.financialYear === currentFY) {
                    const current = data.currentNumber || 1000;
                    nextNumber = current + 1;
                }
                // FY badal gaya to nextNumber 1001 hi rahega (reset)
            }

            transaction.set(
                counterRef,
                { currentNumber: nextNumber, financialYear: currentFY },
                { merge: false }
            );
            return nextNumber;
        });

        const paddedNumber = String(newNumber).padStart(4, '0');
        // --- FIX: Recommend changing prefix to distinguish from sales invoices ---
        return `ORD-${paddedNumber}`; // e.g., ORD-1001

    } catch (error) {
        console.error("Error generating order invoice number:", error);
        throw new Error("Could not generate a new order invoice number.");
    }
};

// One registry doc per order number. Checkout AND the Orders page (upcoming -> confirmed)
// must both take their number through reserveOrderNumberInTxn so a number is never reused.
export const orderRegistryRef = (companyId: string, invoice: string) =>
    doc(db, 'companies', companyId, 'orderInvoiceRegistry', encodeURIComponent(invoice));

/**
 * Call INSIDE a transaction, after the settings read and before any write.
 * Walks forward from the counter past every number already in the registry.
 * Caller must then: transaction.set(registryRef, {...}) and
 * transaction.update(settingsRef, { currentVoucherNumber: nextCounter }).
 */
export const reserveOrderNumberInTxn = async (
    transaction: Transaction,
    companyId: string,
    settingsSnap: DocumentSnapshot,
) => {
    const data = settingsSnap.exists() ? settingsSnap.data() : {};
    const prefix: string = data.voucherPrefix || 'SLS-';
    let candidate: number = data.currentVoucherNumber || 1001;

    let invoice = `${prefix}${candidate}`;
    let registryRef = orderRegistryRef(companyId, invoice);
    for (let i = 0; i < 500; i++) {
        invoice = `${prefix}${candidate}`;
        registryRef = orderRegistryRef(companyId, invoice);
        const snap = await transaction.get(registryRef);
        if (!snap.exists()) break;
        candidate++;
    }
    return { invoice, registryRef, nextCounter: candidate + 1 };
};