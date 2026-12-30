import { doc, getDoc, increment, runTransaction } from 'firebase/firestore';
import { db } from './Firebase';
import { deductGroupCredit, groupPhones, resolvePhone, type AliasMap } from '../Pages/Reports/CustomerReportComponents/customerAliases';

export type SettleCollection = 'sales' | 'purchases' | 'Orders' | 'openingBalances';
type Splits = Record<string, number>;

// stored method name -> PaymentModal method value
const METHODS: Record<string, string> = {
    cash: 'cash', upi: 'upi', card: 'card', pdc: 'PDC',
    credit: 'Credit Note', creditnote: 'Credit Note', debit: 'Debit Note', debitnote: 'Debit Note',
};
const kindOf = (m: string) => (m || '').toLowerCase().replace(/[\s_]+/g, '');
const keyOf = (m: string) => METHODS[kindOf(m || 'cash')];
const round = (n: number) => Math.round(n * 100) / 100;
const sum = (s: Splits) => round(Object.values(s).reduce((a, b) => a + b, 0));
const noteUsed = (s: Splits) => (s['Credit Note'] || 0) + (s['Debit Note'] || 0);
const millisOf = (v: any) => v?.toMillis?.() ?? Date.now();
const historySum = (history: any[], key: string) =>
    history.filter((h) => keyOf(h.method) === key).reduce((s, h) => s + (Number(h.amount) || 0), 0);

export function getPaidSplits(data: any, coll: SettleCollection): Splits {
    const splits: Splits = {};
    const add = (method: string, amount: unknown) => {
        const key = keyOf(method);
        const n = Number(amount) || 0;
        if (key && n > 0) splits[key] = round((splits[key] || 0) + n);
    };
    const history: any[] = data.paymentHistory || [];

    if (coll === 'sales' || coll === 'purchases') {
        Object.entries(data.paymentMethods || {}).forEach(([m, a]) => add(m, a));
        return splits;
    }
    history.forEach((h) => add(h.method, h.amount));
    if (coll === 'Orders') {
        // paid at order time but not present in history
        let missing = round(Number(data.paidAmount || 0) - history.reduce((s, h) => s + (Number(h.amount) || 0), 0));
        Object.entries(data.paymentMethods || {}).forEach(([m, a]) => {
            const key = keyOf(m);
            if (!key || missing <= 0) return;
            const extra = Math.min(missing, Math.max(0, Number(a) - historySum(history, key)));
            add(m, extra);
            missing = round(missing - extra);
        });
        if (missing > 0.01) add('cash', missing);
    }
    return splits;
}

const dueOf = (data: any, coll: SettleCollection) => {
    if (coll === 'openingBalances') return Number(data.dueAmount ?? data.amount ?? 0);
    if (coll === 'Orders') return Math.max(0, Number(data.totalAmount || 0) - Number(data.paidAmount || 0));
    return Number(data.paymentMethods?.due ?? data.dueAmount ?? 0);
};

/** Values used to prefill the modal. */
export async function loadEditSettlement(companyId: string, coll: SettleCollection, docId: string) {
    const snap = await getDoc(doc(db, 'companies', companyId, coll, docId));
    if (!snap.exists()) throw new Error('Record not found.');
    const data = snap.data();
    const splits = getPaidSplits(data, coll);
    const history: any[] = data.paymentHistory || [];
    const pdc = history.find((h) => keyOf(h.method) === 'PDC');
    const times = history.map((h) => Date.parse(h.date)).filter(Boolean);
    const d = new Date(times.length ? Math.max(...times) : millisOf(data.createdAt));
    const pad = (n: number) => String(n).padStart(2, '0');

    return {
        splits,
        total: round(dueOf(data, coll) + sum(splits)),
        date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
        chequeNumber: pdc?.chequeNumber || '',
        chequeDate: pdc?.chequeDate || '',
        usedCredit: noteUsed(splits),
    };
}

interface SaveArgs {
    companyId: string;
    collectionName: SettleCollection;
    docId: string;
    splits: Splits;
    paymentDate: string;
    chequeNumber?: string;
    chequeDate?: string;
    aliases: AliasMap;
    userId: string;
    adjustDueBalance?: boolean; // POS opening balances only
}

export async function saveEditedSettlement({
    companyId, collectionName: coll, docId, splits, paymentDate, chequeNumber, chequeDate,
    aliases, userId, adjustDueBalance,
}: SaveArgs): Promise<{ creditDelta: number }> {
    const ref = doc(db, 'companies', companyId, coll, docId);

    return runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists()) throw new Error('Record not found.');
        const data = snap.data();
        

        const before = getPaidSplits(data, coll);
        const after: Splits = Object.fromEntries(Object.entries(splits).filter(([, v]) => v > 0));
        const history: any[] = data.paymentHistory || [];
        const oldPdc = history.find((h) => keyOf(h.method) === 'PDC');
        const changed = Object.keys({ ...before, ...after }).filter((k) =>
            (before[k] || 0) !== (after[k] || 0) ||
            (k === 'PDC' && (oldPdc?.chequeNumber !== chequeNumber || oldPdc?.chequeDate !== chequeDate)),
        );
        if (!changed.length) return { creditDelta: 0 };

               const diff = round(sum(after) - sum(before));
        const billTotal = Number(data.totalAmount || 0);
        // Orders: after a return, paid can be more than the total
        const currentDue = coll === 'Orders' ? billTotal - Number(data.paidAmount || 0) : dueOf(data, coll);
        const newDue = round(currentDue - diff);
        if (diff > 0 && newDue < -0.01) throw new Error('Payment is more than the bill amount.');

        // Returned items must not come back as due
        const hasReturn = coll !== 'openingBalances' && !!data.returnHistory?.length;
        if (hasReturn && diff < 0 && newDue > billTotal + 0.01) {
            throw new Error(`After return, due cannot be more than ₹${billTotal}.`);
        }

        // History: keep unchanged methods, rewrite changed ones
        const newHistory = history.filter((h) => !changed.includes(keyOf(h.method)));
        Object.entries(after).forEach(([key, amount]) => {
            const missing = round(amount - historySum(newHistory, key));
            if (missing <= 0.01) return;
            const date = changed.includes(key) ? paymentDate : new Date(millisOf(data.createdAt)).toISOString();
            newHistory.push({
                amount: missing,
                method: key === 'PDC' ? 'PDC' : key.toLowerCase(),
                date,
                timestamp: Date.parse(date),
                ...(key === 'PDC' && { chequeNumber: chequeNumber || '', chequeDate: chequeDate || '' }),
            });
        });

        const patch: Record<string, any> = {
            paymentHistory: newHistory,
            paymentEdits: [...(data.paymentEdits || []), { before, after, editedAt: Date.now(), editedBy: userId }],
        };

        if (coll === 'openingBalances') {
            patch.dueAmount = Math.max(0, newDue);
        } else {
            if (coll === 'Orders') {
                patch.paidAmount = round(Number(data.paidAmount || 0) + diff);
                patch.updatedAt = new Date();
            } else {
                patch.dueAmount = Math.max(0, newDue);
            }
            if (coll !== 'Orders' || data.paymentMethods) {
                const methods: Record<string, any> = { ...(data.paymentMethods || {}) };
                changed.forEach((key) => {
                    const oldKeys = Object.keys(methods).filter((m) => keyOf(m) === key);
                    oldKeys.forEach((m) => delete methods[m]);
                    if (after[key]) methods[oldKeys[0] || key.toLowerCase()] = after[key];
                });
                if (coll !== 'Orders' || 'due' in methods) methods.due = Math.max(0, newDue);
                patch.paymentMethods = methods;
            }
        }

        // Credit / debit note balance
        const isSupplier = coll === 'purchases' || (coll === 'openingBalances' && data.partyType === 'Supplier');
        const creditDelta = round(noteUsed(after) - noteUsed(before));
        const phone = String(
            data.partyNumber || data.userLoginPhone || data.billingDetails?.phone || data.shippingDetails?.phone || '',
        ).replace(/\D/g, '').slice(-10);
        const useGroup = !isSupplier && creditDelta > 0 && !!phone && groupPhones(aliases, phone).length > 1;

        // has its own reads, so it must run before any write
        if (useGroup) await deductGroupCredit(tx, companyId, aliases, phone, creditDelta);

        tx.update(ref, patch);

        if (creditDelta && phone && !useGroup) {
            const partyRef = doc(db, 'companies', companyId, isSupplier ? 'suppliers' : 'customers',
                isSupplier ? phone : resolvePhone(aliases, phone));
            tx.set(partyRef, { [isSupplier ? 'debitBalance' : 'creditBalance']: increment(-creditDelta) }, { merge: true });
        }

        const rawNumber = String(data.partyNumber || '').trim();
        if (coll === 'openingBalances' && adjustDueBalance && diff && rawNumber.length >= 3) {
            const partyColl = data.partyType === 'Supplier' ? 'suppliers' : 'customers';
            tx.set(doc(db, 'companies', companyId, partyColl, rawNumber), { dueBalance: increment(-diff) }, { merge: true });
        }

        return { creditDelta };
    });
}