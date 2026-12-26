import { useState } from 'react';
import {
  doc,
  getDoc,
  type DocumentData,
  runTransaction,
  increment,
} from 'firebase/firestore';
import { db } from '../../../lib/Firebase';
import { clearSalesReportCache } from '../../Reports/SalesReportComponents/salesReportCache';
import { clearPurchaseReportCache } from '../../Reports/PurchaseReportComponents/purchaseReportCache';
import { loadAliases, groupPhones, loadGroupCredit, deductGroupCredit } from '../../Reports/CustomerReportComponents/customerAliases';
import { useOptionalLoyaltySettings } from '../../../context/SettingsContext';
import {
  LOYALTY_PAYMENT_KEY,
  calcMaxSettleRedeemPoints,
  fetchLoyaltyAccount,
  normalizeLoyaltyPhone,
  planSettleRedeem,
  pointsToRupees,
  readLoyaltyInTxn,
  readSaleLoyalty,
  writeLoyaltyInTxn,
} from '../../../lib/loyalty';
import type { Invoice } from '../journal.types';
import { notify, inr } from '../../../lib/notify';

interface UseInvoicePaymentParams {
  currentUser: any;
}

/** The customer whose points a sale uses: the one already on its loyalty block, else its party number. */
const salePointsPhone = (sale: { loyalty?: unknown; partyNumber?: unknown }) =>
  readSaleLoyalty(sale)?.phone || normalizeLoyaltyPhone(String(sale.partyNumber ?? ''));

// Owns the "settle payment" modal flow — moved verbatim from Journal.tsx
// (was the isModalOpen/selectedInvoice/customerCredit state, openPaymentModal,
// and handleSettlePayment inline in the main Journal component).
export const useInvoicePayment = ({ currentUser }: UseInvoicePaymentParams) => {
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null);
  const [customerCredit, setCustomerCredit] = useState<number>(0);
  const loyaltySettings = useOptionalLoyaltySettings();
  // Customer's points balance for the open sales bill (null = not loaded / not offered)
  const [loyaltyBalance, setLoyaltyBalance] = useState<number | null>(null);

  const openPaymentModal = async (invoice: Invoice) => {
    setSelectedInvoice(invoice);
    setIsModalOpen(true);
    setLoyaltyBalance(null);

    // Points can pay a sales bill's due (Settle payment → Points)
    const pointsPhone = invoice.type === 'Credit' ? salePointsPhone(invoice) : '';
    if (pointsPhone && currentUser?.companyId && loyaltySettings?.enabled && loyaltySettings.redeemEnabled) {
      fetchLoyaltyAccount(db, currentUser.companyId, pointsPhone)
        .then((acc) => setLoyaltyBalance(acc?.balance ?? 0))
        .catch((err) => console.error('Error fetching loyalty points:', err));
    }

    const phone = (invoice.partyNumber || '').replace(/\D/g, '').slice(-10);
    if (phone && currentUser?.companyId) {
      try {
        if (invoice.type === 'Debit') {
          // Purchase invoice → fetch supplier's debitBalance
          const supplierRef = doc(db, 'companies', currentUser.companyId, 'suppliers', phone);
          const snap = await getDoc(supplierRef);
          setCustomerCredit(snap.exists() ? Number(snap.data().debitBalance || 0) : 0);
        } else {
          // Sales invoice → creditBalance of the whole group (merged numbers), not just this number.
          // Merge nahi hai to group sirf ek number ka hota hai, to behaviour pehle jaisa hi rahega.
          const aliases = await loadAliases(currentUser.companyId);
          setCustomerCredit(await loadGroupCredit(currentUser.companyId, aliases, phone));
        }
      } catch (err) {
        console.error('Error fetching balance:', err);
        setCustomerCredit(0);
      }
    } else {
      setCustomerCredit(0);
    }
  };

  const handleSettlePayment = async (
    invoice: any,
    amount: number,
    method: string,
    paymentDate: string,
    chequeNumber?: string,
    chequeDate?: string
  ) => {
    if (!currentUser?.companyId) {
      throw new Error("No company ID found. Cannot settle payment.");
    }

    const companyId = currentUser.companyId;
    const collectionName = invoice.type === 'Credit' ? 'sales' : 'purchases';
    const docRef = doc(db, 'companies', companyId, collectionName, invoice.id);

    if (method === LOYALTY_PAYMENT_KEY) {
      await settleWithPoints(companyId, docRef, invoice, amount, paymentDate);
      clearSalesReportCache(companyId);
      return;
    }

    const normalizedMethod = method.toLowerCase().replace(/\s+/g, '');
    const isCreditNote = normalizedMethod === 'credit' || normalizedMethod === 'creditnote'
      || normalizedMethod === 'debit' || normalizedMethod === 'debitnote';
    const normalizedPhone = (invoice.partyNumber || '').replace(/\D/g, '').slice(-10);

    // Merged numbers: credit note ke liye aliases transaction se pehle load (session cache, extra fetch nahi lagta)
    const aliases = invoice.type === 'Credit' && isCreditNote && normalizedPhone ? await loadAliases(companyId) : {};
    const useGroupCredit = groupPhones(aliases, normalizedPhone).length > 1;

    await runTransaction(db, async (transaction) => {
      const sfDoc = await transaction.get(docRef);
      if (!sfDoc.exists()) throw new Error("Document does not exist!");

      const data = sfDoc.data() as DocumentData;
      const currentPaymentMethods = data.paymentMethods || {};
      const currentDue = currentPaymentMethods.due || 0;
      const currentMethodTotal = currentPaymentMethods[method] || 0;

      const newDue = currentDue - amount;
      if (newDue < 0) throw new Error('Payment exceeds due amount.');

      // ✅ Sirf Firestore update transaction ke andar
      if (isCreditNote && normalizedPhone) {
        if (invoice.type === 'Debit') {

          const supplierRef = doc(db, 'companies', companyId, 'suppliers', normalizedPhone);
          transaction.set(supplierRef, { debitBalance: increment(-amount) }, { merge: true });
        } else if (useGroupCredit) {
          // Merged numbers: primary pehle, phir baaki numbers ke docs se.
          // Yeh is transaction ka pehla write hona chahiye (reads pehle). Yahan se pehle sirf transaction.get(docRef) hua hai, to safe hai.
          await deductGroupCredit(transaction, companyId, aliases, normalizedPhone, amount);
        } else {

          const customerRef = doc(db, 'companies', companyId, 'customers', normalizedPhone);
          transaction.set(customerRef, { creditBalance: increment(-amount) }, { merge: true });
        }
      }

      const newPaymentMethods = {
        ...currentPaymentMethods,
        [method]: currentMethodTotal + amount,
        due: newDue,
      };

      const paymentRecord = {
        amount,
        method,
        date: new Date(paymentDate).toISOString(),
        timestamp: Date.now(),
        chequeNumber: method === 'PDC' ? (chequeNumber || '') : '',
        chequeDate: method === 'PDC' ? (chequeDate || '') : ''
      };

      const currentHistory = data.paymentHistory || [];

      transaction.update(docRef, {
        paymentMethods: newPaymentMethods,
        paymentHistory: [...currentHistory, paymentRecord]
      });

      const isSales = invoice.type === 'Credit';
      const isCashOrUpi = method?.toLowerCase() === 'cash' || method?.toLowerCase() === 'upi';
      const isNowPaid = newDue === 0;

      // Only notify once the invoice is FULLY settled (status: 'PAID', which
      // renders a plain "payment received" message). A partial cash/UPI
      // installment must NOT dispatch status: 'UPCOMING' — that status is
      // shared with the real PDC-cheque reminder flow, whose listener always
      // renders it as "Cheque due soon ... Cheque #<undefined>" regardless of
      // payment method, since a cash/UPI payment never has cheque details.
      if (isSales && isCashOrUpi && isNowPaid) {
        window.dispatchEvent(
          new CustomEvent('pdc_notification', {
            detail: {
              invoiceNumber: invoice.invoiceNumber,
              partyName: invoice.partyName,
              amount: amount,
              createdAt: new Date().toISOString(),
              status: 'PAID',
              method: method
            },
          })
        );
     } else if (isSales && !isNowPaid) {
        // Partial settlement: tell the owner how much is still pending
        notify({
          type: 'SALE_PARTIAL_PAYMENT',
          category: 'due',
          severity: 'warning',
          title: 'Partial payment received',
          message: `${invoice.partyName || 'Customer'} paid ${inr(amount)} on ${invoice.invoiceNumber}. ${inr(newDue)} still due.`,
          dedupeKey: `${docRef.id}_${paymentRecord.timestamp}`,
        });
      }
    });
    if (collectionName === 'sales') clearSalesReportCache(companyId);
    else clearPurchaseReportCache(companyId);

    // ✅ Transaction complete hone ke BAAD React state update karo
    if (isCreditNote && normalizedPhone) {
      setCustomerCredit(prev => Math.max(0, prev - amount));
    }
  };

  // Pays part of a sales bill's due with the customer's points. `amount` is in ₹ and
  // rounds down to whole points. The points, the bill's paymentMethods / due / history
  // and its `loyalty` block are written in one transaction, in the same shape a bill
  // that used points at billing has, so edit / return / delete undo it the same way.
  const settleWithPoints = async (
    companyId: string,
    docRef: ReturnType<typeof doc>,
    invoice: Pick<Invoice, 'type' | 'invoiceNumber' | 'partyName'>,
    amount: number,
    paymentDate: string,
  ) => {
    const settings = loyaltySettings;
    if (invoice.type !== 'Credit' || !settings?.enabled || !settings.redeemEnabled) {
      throw new Error('Loyalty points are turned off.');
    }
    const value = Number(settings.pointValue) || 1;
    const points = Math.floor(amount / value + 1e-9);
    if (points <= 0) throw new Error(`Enter at least ₹${pointsToRupees(1, settings).toFixed(2)} (1 point).`);
    const applied = pointsToRupees(points, settings);

    const balanceAfter = await runTransaction(db, async (transaction) => {
      // Reads first: the bill, then the customer's points
      const sfDoc = await transaction.get(docRef);
      if (!sfDoc.exists()) throw new Error('Document does not exist!');
      const data = sfDoc.data() as DocumentData;
      const phone = salePointsPhone(data);
      if (!phone) throw new Error('This bill has no 10-digit customer phone, so points cannot be used.');
      const account = await readLoyaltyInTxn(transaction, db, companyId, phone);

      const currentPaymentMethods = data.paymentMethods || {};
      const currentDue = Number(currentPaymentMethods.due) || 0;
      const billTotal = Number(data.totalAmount) || 0;
      const prev = readSaleLoyalty(data);
      const maxPoints = calcMaxSettleRedeemPoints(account.balance, billTotal, prev?.redeemed ?? 0, currentDue, settings);
      if (points > maxPoints) {
        throw new Error(`Only ${maxPoints} pts can be used on this bill now.`);
      }

      const { next, changes } = planSettleRedeem(prev, phone, points, applied, billTotal, settings, {
        refId: docRef.id,
        invoiceNumber: data.invoiceNumber || invoice.invoiceNumber || '',
      });
      const balance = writeLoyaltyInTxn(transaction, db, companyId, account, changes, {
        name: data.partyName || invoice.partyName || '',
        actor: { uid: currentUser.uid, name: currentUser.name || '' },
      });

      const newDue = Math.max(0, Math.round((currentDue - applied) * 100) / 100);
      transaction.update(docRef, {
        paymentMethods: {
          ...currentPaymentMethods,
          [LOYALTY_PAYMENT_KEY]: (Number(currentPaymentMethods[LOYALTY_PAYMENT_KEY]) || 0) + applied,
          due: newDue,
        },
        paymentHistory: [...(data.paymentHistory || []), {
          amount: applied,
          method: LOYALTY_PAYMENT_KEY,
          points,
          date: new Date(paymentDate).toISOString(),
          timestamp: Date.now(),
          chequeNumber: '',
          chequeDate: '',
        }],
        loyalty: next,
      });
      return balance;
    });
    setLoyaltyBalance(balanceAfter);
  };

  // What the Settle payment modal needs to offer "Points" on the open sales bill
  const paymentLoyalty = (() => {
    const inv = selectedInvoice;
    if (!inv || inv.type !== 'Credit' || loyaltyBalance === null || !loyaltySettings) return undefined;
    const maxPoints = calcMaxSettleRedeemPoints(
      loyaltyBalance, Number(inv.amount) || 0, readSaleLoyalty(inv)?.redeemed ?? 0, Number(inv.dueAmount) || 0, loyaltySettings,
    );
    if (maxPoints <= 0) return undefined;
    return {
      balance: loyaltyBalance,
      maxPoints,
      maxValue: pointsToRupees(maxPoints, loyaltySettings),
      pointValue: Number(loyaltySettings.pointValue) || 1,
    };
  })();

  return {
    paymentLoyalty,
    customerCredit,
    setCustomerCredit,
    isModalOpen,
    setIsModalOpen,
    selectedInvoice,
    setSelectedInvoice,
    openPaymentModal,
    handleSettlePayment,
  };
};
