import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  increment,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { useAuth } from '../../context/auth-context';
import { db } from '../../lib/Firebase';
import { formatDateForInput, type ReturnEntry } from '../../Pages/Reports/SalesReportComponents/salesReport.utils';
import { mapReturnHistory } from '../../Pages/Reports/SalesReportComponents/salesReportCache';
import { loadAliases, resolvePhone, groupPhones, type AliasMap } from '../../Pages/Reports/CustomerReportComponents/customerAliases';
// Deleting orders changes what the catalogue P&L cache holds.
import { clearCatalogueOrdersRangeCache } from './useCataloguepnlreport';
import { clearOpeningBalanceCache } from '../../Pages/Reports/CustomerReportComponents/customerReportCache';
import { loyaltyAccountRef, loyaltyLedgerCol } from '../../lib/loyalty';
import { CUSTOMER_REMARKS_COLLECTION, CUSTOMER_PRICING_COLLECTION } from '../../constants/customerSource';
import { PARTY_ADDED_EVENT } from '../../Components/AddPartyModal';
import { buildBillPaymentHistory, reconcileBillDue } from '../../lib/billPayments';

export const normalizePartyNumber = (num?: string): string => {
  if (!num) return '';
  const digits = num.toString().replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
};

/* ---------- TYPES (same names/shape the POS PartyLedger page uses) ---------- */
export interface PaymentRecord {
  amount: number;
  method: string;
  date: string;
  timestamp?: number;
  chequeNumber?: string;
  chequeDate?: string;
}

export interface OpeningBalance {
  id: string;
  partyName: string;
  partyNumber: string;
  partyType: 'Customer' | 'Supplier';
  amount: number;
  dueAmount: number;
  balanceType?: 'due' | 'advance'; // 'due' = they owe you, 'advance' = you owe them
  note?: string;
  address?: string;
  gstNumber?: string;
  createdAt: number;
  paymentHistory: PaymentRecord[];
}

export interface BulkOpeningBalanceRow {
  partyName: string;
  partyNumber: string;
  partyType: 'Customer' | 'Supplier';
  amount: number;
  balanceType: 'due' | 'advance';
  note?: string;
  address?: string;
  gstNumber?: string;
  date?: number;
  rowNumber?: number; // Excel row, used in error reports
}

// One failed row in a bulk import
export interface BulkImportFailure {
  row: number;
  name: string;
  number: string;
  kind: string;   // short label, used for the summary chips
  reason: string; // full explanation
}

export interface LedgerTransaction {
  id: string;
  /** Order id for orders; undefined for opening balances. */
  invoiceNumber?: string;
  partyName: string;
  partyNumber: string;
  totalAmount: number;
  dueAmount: number;
  paymentHistory: PaymentRecord[];
  createdAt: number;
  type: 'sale';
  isOpeningBalance?: boolean;
  balanceType?: 'due' | 'advance';
  note?: string;
  items?: any[];
  paymentMethods?: Record<string, number>;
  /** Returns / exchanges / credit notes against this order. */
  returnHistory?: ReturnEntry[];
}

export interface PartySummary {
  partyName: string;
  partyNumber: string;
  partyType: 'Customer';
  totalBilled: number;
  totalDue: number;
  totalTransactions: number;
  transactions: LedgerTransaction[];
  /** Primary + merged numbers. Merge nahi hai to sirf [partyNumber]. */
  phones?: string[];
  address?: string;
  gstNumber?: string;
  email?: string;
  alternateNumber?: string;
}

interface MasterRecord {
  name: string;
  number: string;
  createdAt?: number;
  address?: string;
  gstNumber?: string;
  email?: string;
  alternateNumber?: string;
  nameEdited?: boolean;
}

/* ---------- MAPPERS ---------- */
// Catalogue `Orders` doc -> ledger entry. Fields as used by the old page:
// userName / userLoginPhone / billingDetails / shippingDetails, orderId, totalAmount, paidAmount, paymentHistory.
const mapOrder = (snap: QueryDocumentSnapshot): LedgerTransaction | null => {
  const data = snap.data();
  if (data.status === 'Upcoming') return null; // old query excluded these

  const createdAt = data.createdAt instanceof Timestamp ? data.createdAt.toMillis() : Date.now();
  const total = Number(data.totalAmount || 0);
  const paid = Number(data.paidAmount || 0);

  const name = data.userName || data.billingDetails?.name || data.shippingDetails?.name || 'Unknown';
  const rawNumber = data.userLoginPhone || data.billingDetails?.phone || data.shippingDetails?.phone || '';

  // Settlements + up-front payments in paymentMethods that the history doesn't have yet
  // (pehle sirf khali history par hi rebuild hota tha, to settle hue order ka up-front payment chhoot jata tha).
  const history = buildBillPaymentHistory(data.paymentHistory, data.paymentMethods, createdAt) as PaymentRecord[];
  // paidAmount is the order's own running total; whatever of it is still not in the history
  // (old orders with no paymentMethods) goes in as one up-front payment, so the statement balances.
  const inHistory = history.reduce((s, p) => s + (Number(p.amount) || 0), 0);
  if (paid - inHistory > 0.01) {
    history.unshift({ amount: Math.round((paid - inHistory) * 100) / 100, method: '', date: new Date(createdAt).toISOString(), timestamp: createdAt });
  }

  return {
    id: snap.id,
    invoiceNumber: data.orderId,
    partyName: name,
    partyNumber: normalizePartyNumber(rawNumber),
    totalAmount: total,
    // Capped at what the history leaves unpaid, so Settle matches the statement's balance
    dueAmount: reconcileBillDue(total - paid, total, history),
    paymentHistory: history,
    createdAt,
    type: 'sale',
    items: data.items || [],
    paymentMethods: data.paymentMethods || {},
    returnHistory: mapReturnHistory(data.returnHistory),
  };
};

const mapOpeningBalance = (snap: QueryDocumentSnapshot): OpeningBalance => {
  const data = snap.data();
  return {
    id: snap.id,
    partyName: data.partyName || 'Unknown',
    partyNumber: data.partyNumber || '',
    partyType: data.partyType || 'Customer',
    amount: data.amount || 0,
    dueAmount: data.dueAmount ?? data.amount ?? 0,
    balanceType: data.balanceType || 'due',
    note: data.note || '',
    address: data.address || '',
    gstNumber: data.gstNumber || '',
    createdAt: data.createdAt instanceof Timestamp ? data.createdAt.toMillis() : Date.now(),
    paymentHistory: data.paymentHistory || [],
  };
};

/* ---------- HOOK ---------- */
export default function useCataloguePartyLedger() {
  const { currentUser, loading: authLoading } = useAuth();
  const companyId = currentUser?.companyId;
  const navState = useLocation().state as
    | { openParty?: string; range?: { start: number; end: number } }
    | null;

  const [orders, setOrders] = useState<LedgerTransaction[]>([]);
  const [openingBalances, setOpeningBalances] = useState<OpeningBalance[]>([]);
  const [customersMaster, setCustomersMaster] = useState<MasterRecord[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const [datePreset, setDatePreset] = useState<string>('last30');
  const [customStartDate, setCustomStartDate] = useState<string>('');
  const [customEndDate, setCustomEndDate] = useState<string>('');
  const [appliedFilters, setAppliedFilters] = useState<{ start: number; end: number } | null>(null);
  const [selectedPartyName, setSelectedPartyName] = useState<string | null>(navState?.openParty ?? null);

  // Default period: last 30 days.
  useEffect(() => {
    let start = new Date();
    start.setDate(start.getDate() - 29);
    start.setHours(0, 0, 0, 0);
    let end = new Date();
    end.setHours(23, 59, 59, 999);
    if (navState?.range) {
      start = new Date(navState.range.start);
      end = new Date(navState.range.end);
      setDatePreset('custom');
    }
    setCustomStartDate(formatDateForInput(start));
    setCustomEndDate(formatDateForInput(end));
    setAppliedFilters({ start: start.getTime(), end: end.getTime() });
  }, []);

  // Orders for the applied period only (was: a live listener on up to 5000 orders).
  // Status is filtered client-side so no composite index is needed.
  useEffect(() => {
    if (authLoading) return;
    if (!companyId || !appliedFilters) {
      setIsLoading(false);
      return;
    }
    let cancelled = false;
    const load = async () => {
      setIsLoading(true);
      setError(null);
      try {
        const q = query(
          collection(db, 'companies', companyId, 'Orders'),
          where('createdAt', '>=', Timestamp.fromMillis(appliedFilters.start)),
          where('createdAt', '<=', Timestamp.fromMillis(appliedFilters.end)),
        );
        const snap = await getDocs(q);
        if (cancelled) return;
        setOrders(snap.docs.map(mapOrder).filter((o): o is LedgerTransaction => o !== null));
      } catch (err) {
        console.error('Error fetching catalogue ledger orders:', err);
        if (!cancelled) setError('Failed to load ledger data.');
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [companyId, authLoading, appliedFilters]);
  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => {
    const reload = () => setReloadKey((k) => k + 1);
    window.addEventListener(PARTY_ADDED_EVENT, reload);
    return () => window.removeEventListener(PARTY_ADDED_EVENT, reload);
  }, []);

  // Opening balances (catalogue only) — not date-bound, loaded once per company.
  useEffect(() => {
    if (authLoading || !companyId) return;
    const fetchOpeningBalances = async () => {
      try {
        const snap = await getDocs(
          query(collection(db, 'companies', companyId, 'openingBalances'), where('source', '==', 'catalogue')),
        );
        setOpeningBalances(snap.docs.map(mapOpeningBalance));

        // Legacy sync (kept from the old page): advance OBs whose credit was never applied.
        const unsynced = snap.docs.filter((d) => {
          const data = d.data();
          return data.balanceType === 'advance' && !data.creditSynced && data.partyType !== 'Supplier';
        });
        for (const obDoc of unsynced) {
          const data = obDoc.data();
          const phone = normalizePartyNumber(data.partyNumber);
          if (!phone) continue;
          try {
            await setDoc(
              doc(db, 'companies', companyId, 'customers', phone),
              {
                number: phone,
                name: data.partyName || '',
                creditBalance: increment(data.dueAmount ?? data.amount ?? 0),
                updatedAt: serverTimestamp(),
              },
              { merge: true },
            );
            await updateDoc(obDoc.ref, { creditSynced: true });
          } catch (e) {
            console.error('Credit sync failed for:', phone, e);
          }
        }
      } catch (err) {
        console.error('Error fetching opening balances:', err);
      }
    };
    fetchOpeningBalances();
  }, [companyId, authLoading, reloadKey]);

  // Customer master list (name / number / createdAt / address / gstNumber).
  useEffect(() => {
    if (authLoading || !companyId) return;
    const fetchCustomers = async () => {
      try {
        const snap = await getDocs(collection(db, 'companies', companyId, 'customers'));
        setCustomersMaster(
          snap.docs.map((d) => {
            const data = d.data();
            return {
              name: data.name || 'Unknown',
              number: data.number || d.id,
              createdAt: data.createdAt instanceof Timestamp ? data.createdAt.toMillis() : undefined,
              address: data.address || '',
              gstNumber: data.gstNumber || '',
              nameEdited: !!data.nameEditedAt,
              email: data.email || '',
              alternateNumber: data.alternateNumber || '',
            };
          }),
        );
      } catch (err) {
        console.error('Error fetching customers master:', err);
      }
    };
    fetchCustomers();
  }, [companyId, authLoading, reloadKey]);

  // Merged numbers (secondary -> primary). Customer report me merge hota hai, yahan sirf read.
  const [aliases, setAliases] = useState<AliasMap>({});
  useEffect(() => {
    if (authLoading || !companyId) return;
    let cancelled = false;
    loadAliases(companyId)
      .then((map) => { if (!cancelled) setAliases(map); })
      .catch((err) => console.error('Failed to load customer aliases', err));
    return () => { cancelled = true; };
  }, [companyId, authLoading]);

  /* ---------- GROUPING ---------- */
  const partySummaries = useMemo(() => {
    const inRange = (t: number) => !!appliedFilters && t >= appliedFilters.start && t <= appliedFilters.end;
    const map = new Map<string, PartySummary>();
    const keyOf = (num: string, name: string) =>
      num || `NO_PHONE_${name.trim().toLowerCase().replace(/\s+/g, '_')}`;

    const ensure = (name: string, rawNumber: string, updateName = true) => {
      // Merged number -> primary number, to ek hi party row banegi
      const number = resolvePhone(aliases, normalizePartyNumber(rawNumber));
      const key = keyOf(number, name);
      let p = map.get(key);
      if (!p) {
        p = {
          partyName: name || 'N/A',
          partyNumber: number,
          partyType: 'Customer',
          totalBilled: 0,
          totalDue: 0,
          totalTransactions: 0,
          transactions: [],
          phones: number ? groupPhones(aliases, number).filter(Boolean) : [],
        };
        map.set(key, p);
      } else if (updateName && name.length > p.partyName.length) {
        p.partyName = name;
      }
      return p;
    };

    // Customers created inside the period show up even with no orders left.
    customersMaster
      .filter((c) => c.createdAt !== undefined && inRange(c.createdAt))
      .forEach((c) => {
        const p = ensure(c.name, c.number, false);
        p.address = p.address || c.address || undefined;
        p.gstNumber = p.gstNumber || c.gstNumber || undefined;
      });

    orders.forEach((t) => {
      const p = ensure(t.partyName, t.partyNumber);
      p.totalBilled += t.totalAmount;
      p.totalDue += t.dueAmount;
      p.totalTransactions += 1;
      p.transactions.push(t);
    });

    openingBalances
      .filter((ob) => inRange(ob.createdAt))
      .forEach((ob) => {
        const p = ensure(ob.partyName, ob.partyNumber, false);
        p.address = p.address || ob.address || undefined;
        p.gstNumber = p.gstNumber || ob.gstNumber || undefined;
        // A zero-amount OB only exists so a new party shows up — no phantom ₹0 entry.
        if (ob.amount <= 0) return;
        const advance = ob.balanceType === 'advance';
        p.transactions.push({
          id: ob.id,
          invoiceNumber: undefined,
          partyName: ob.partyName,
          partyNumber: p.partyNumber,
          totalAmount: ob.amount,
          dueAmount: ob.dueAmount,
          paymentHistory: ob.paymentHistory,
          createdAt: ob.createdAt,
          type: 'sale',
          isOpeningBalance: true,
          balanceType: ob.balanceType ?? 'due',
          note: ob.note,
        });
        if (!advance) {
          p.totalBilled += ob.amount;
          p.totalDue += ob.dueAmount;
        }
      });

    // Details saved on the customer record (edit party) apply to every party.
    const masterByNumber = new Map<string, MasterRecord>();
    customersMaster.forEach((m) => {
      const n = normalizePartyNumber(m.number);
      if (n) masterByNumber.set(n, m);
    });
    const hasName = (name?: string) => !!name && name !== 'N/A' && name !== 'Unknown';
    map.forEach((p) => {
      // Primary pehle, phir linked numbers
      const nums = p.phones?.length ? p.phones : [p.partyNumber];
      const ordered = [p.partyNumber, ...nums.filter((n) => n !== p.partyNumber)];
      ordered.forEach((n) => {
        const m = masterByNumber.get(n);
        if (!m) return;
        if (hasName(m.name) && (m.nameEdited || !hasName(p.partyName))) p.partyName = m.name;
        p.address = p.address || m.address || undefined;
        p.gstNumber = p.gstNumber || m.gstNumber || undefined;
        p.email = p.email || m.email || undefined;
        p.alternateNumber = p.alternateNumber || m.alternateNumber || undefined;
      });
    });

    return Array.from(map.values()).sort((a, b) => a.partyName.localeCompare(b.partyName));
  }, [orders, openingBalances, customersMaster, aliases, appliedFilters]);

  const selectedPartyLedger = useMemo(() => {
    if (!selectedPartyName) return null;
    return (
      partySummaries.find((p) => p.partyNumber && p.partyNumber === selectedPartyName) ||
      partySummaries.find((p) => !!p.phones?.includes(selectedPartyName)) ||
      partySummaries.find((p) => p.partyName === selectedPartyName) ||
      null
    );
  }, [selectedPartyName, partySummaries]);

  /* ---------- LOCAL UPDATES (no refetch after a payment) ---------- */
  const updateTransactionLocally = (orderId: string, amountPaid: number, paymentRecord: PaymentRecord) => {
    setOrders((prev) =>
      prev.map((t) =>
        t.id !== orderId
          ? t
          : {
            ...t,
            dueAmount: Math.max(0, t.dueAmount - amountPaid),
            paymentHistory: [...t.paymentHistory, paymentRecord],
          },
      ),
    );
  };

  const updateOpeningBalanceLocally = (obId: string, amountPaid: number, paymentRecord: PaymentRecord) => {
    setOpeningBalances((prev) =>
      prev.map((ob) =>
        ob.id !== obId
          ? ob
          : {
            ...ob,
            dueAmount: Math.max(0, ob.dueAmount - amountPaid),
            paymentHistory: [...ob.paymentHistory, paymentRecord],
          },
      ),
    );
  };

  /* ---------- OPENING BALANCES ---------- */
  // Credit is applied to the customer first, then the OB is flagged creditSynced so the
  // legacy sync above never applies it a second time.
  const applyAdvanceCredit = async (
    obId: string,
    partyType: 'Customer' | 'Supplier',
    partyName: string,
    partyNumber: string,
    amount: number,
    extra?: { address?: string; gstNumber?: string },
  ) => {
    if (!companyId) return false;
    const phone = normalizePartyNumber(partyNumber);
    if (!phone) return false;
    const collectionName = partyType === 'Customer' ? 'customers' : 'suppliers';
    const balanceField = partyType === 'Customer' ? 'creditBalance' : 'debitBalance';
    await setDoc(
      doc(db, 'companies', companyId, collectionName, phone),
      {
        number: phone,
        name: partyName,
        [balanceField]: increment(amount),
        ...(extra?.address ? { address: extra.address } : {}),
        ...(extra?.gstNumber ? { gstNumber: extra.gstNumber } : {}),
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    );
    await updateDoc(doc(db, 'companies', companyId, 'openingBalances', obId), { creditSynced: true });
    return true;
  };

  const addOpeningBalance = async (
    partyName: string,
    partyNumber: string,
    partyType: 'Customer' | 'Supplier',
    amount: number,
    note?: string,
    balanceType: 'due' | 'advance' = 'due',
  ): Promise<{ ob: OpeningBalance; credit: 'n/a' | 'ok' | 'failed' | 'no_phone' }> => {
    if (!companyId) throw new Error('Company ID not found.');

    const obRef = doc(collection(db, 'companies', companyId, 'openingBalances'));
    await setDoc(obRef, {
      partyName,
      partyNumber,
      partyType,
      amount,
      dueAmount: balanceType === 'due' ? amount : 0,
      balanceType,
      note: note || '',
      paymentHistory: [],
      createdAt: serverTimestamp(),
      source: 'catalogue',
    });

    let credit: 'n/a' | 'ok' | 'failed' | 'no_phone' = 'n/a';
    if (balanceType === 'advance') {
      try {
        credit = (await applyAdvanceCredit(obRef.id, partyType, partyName, partyNumber, amount)) ? 'ok' : 'no_phone';
      } catch (e) {
        console.error('Credit update failed:', e);
        credit = 'failed';
      }
    }

    const localOB: OpeningBalance = {
      id: obRef.id,
      partyName,
      partyNumber,
      partyType,
      amount,
      dueAmount: balanceType === 'due' ? amount : 0,
      balanceType,
      note: note || '',
      createdAt: Date.now(),
      paymentHistory: [],
    };
    setOpeningBalances((prev) => [...prev, localOB]);
    return { ob: localOB, credit };
  };

  const addBulkOpeningBalances = async (
    rows: BulkOpeningBalanceRow[],
    onProgress?: (current: number, total: number) => void,
  ): Promise<{ success: number; failed: number; duplicates: number; failures: BulkImportFailure[] }> => {
    if (!companyId) throw new Error('Company ID not found.');

    let success = 0;
    let failed = 0;
    let duplicates = 0;
    const failures: BulkImportFailure[] = [];
    const newLocalOBs: OpeningBalance[] = [];

    // number -> name, so a number already used by a different party is rejected (also within the file).
    const numberToName = new Map<string, string>();
    partySummaries.forEach((p) => {
      const n = normalizePartyNumber(p.partyNumber);
      if (n) numberToName.set(n, p.partyName.trim());
    });
    openingBalances.forEach((ob) => {
      const n = normalizePartyNumber(ob.partyNumber);
      if (n && !numberToName.has(n)) numberToName.set(n, ob.partyName.trim());
    });

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      try {
        const phone = normalizePartyNumber(row.partyNumber);
        const nameLower = row.partyName.trim().toLowerCase();
        if (phone) {
          const existing = numberToName.get(phone);
          if (existing && existing.toLowerCase() !== nameLower) {
            duplicates++;
            failures.push({
              row: row.rowNumber ?? i + 1,
              name: row.partyName,
              number: row.partyNumber,
              kind: 'Number already used',
              reason: `Number ${row.partyNumber} already belongs to "${existing}". Use the same name or correct the number.`,
            });
            onProgress?.(i + 1, rows.length);
            continue;
          }
          numberToName.set(phone, row.partyName.trim());
        }

        const obRef = doc(collection(db, 'companies', companyId, 'openingBalances'));
        await setDoc(obRef, {
          partyName: row.partyName,
          partyNumber: row.partyNumber,
          partyType: row.partyType,
          amount: row.amount,
          dueAmount: row.balanceType === 'due' ? row.amount : 0,
          balanceType: row.balanceType,
          note: row.note || '',
          address: row.address || '',
          gstNumber: row.gstNumber || '',
          paymentHistory: [],
          createdAt: row.date ? Timestamp.fromMillis(row.date) : Timestamp.now(),
          source: 'catalogue',
        });

        if (row.balanceType === 'advance' && row.amount > 0) {
          await applyAdvanceCredit(obRef.id, row.partyType, row.partyName, row.partyNumber, row.amount, {
            address: row.address,
            gstNumber: row.gstNumber,
          });
        }

        newLocalOBs.push({
          id: obRef.id,
          partyName: row.partyName,
          partyNumber: row.partyNumber,
          partyType: row.partyType,
          amount: row.amount,
          dueAmount: row.balanceType === 'due' ? row.amount : 0,
          balanceType: row.balanceType,
          note: row.note || '',
          address: row.address || '',
          gstNumber: row.gstNumber || '',
          createdAt: row.date || Date.now(),
          paymentHistory: [],
        });
        success++;
      } catch (e) {
        console.error('Failed to import row:', row, e);
        failed++;
        failures.push({
          row: row.rowNumber ?? i + 1,
          name: row.partyName,
          number: row.partyNumber,
          kind: 'Save error',
          reason: `Could not save: ${e instanceof Error ? e.message : 'unknown error'}`,
        });
      }
      onProgress?.(i + 1, rows.length);
    }

    if (newLocalOBs.length > 0) setOpeningBalances((prev) => [...prev, ...newLocalOBs]);
    return { success, failed, duplicates, failures };
  };

  /* ---------- DELETE ---------- */
  const commitDeletes = async (docs: QueryDocumentSnapshot[]) => {
    for (let i = 0; i < docs.length; i += 450) {
      const batch = writeBatch(db);
      docs.slice(i, i + 450).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
  };

  const catalogueObDocs = async (id: string) =>
    (await getDocs(query(collection(db, 'companies', id, 'openingBalances'), where('source', '==', 'catalogue')))).docs;

  // Rare, destructive action: reads all orders once so every phone/name variant is matched.
  const deleteParty = async (party: PartySummary): Promise<{ deleted: number }> => {
    if (!companyId) throw new Error('Company ID not found.');
    if ((party.phones?.length || 0) > 1) {
      throw new Error('This party has merged numbers. Unmerge them in the Customer report first, then delete.');
    }
    const targetPhone = normalizePartyNumber(party.partyNumber);

    const ordersSnap = await getDocs(collection(db, 'companies', companyId, 'Orders'));
    const orderDocs = ordersSnap.docs.filter((d) => {
      const data = d.data();
      const phone = normalizePartyNumber(
        data.userLoginPhone || data.billingDetails?.phone || data.shippingDetails?.phone || '',
      );
      if (targetPhone) return phone === targetPhone;
      const name = data.userName || data.billingDetails?.name || data.shippingDetails?.name || 'Unknown';
      return !phone && name === party.partyName;
    });
    const obDocs = (await catalogueObDocs(companyId)).filter((d) => {
      const data = d.data();
      const phone = normalizePartyNumber(data.partyNumber || '');
      return targetPhone ? phone === targetPhone : data.partyName === party.partyName;
    });

    await commitDeletes([...orderDocs, ...obDocs]);
    clearCatalogueOrdersRangeCache(companyId);

    const orderIds = new Set(orderDocs.map((d) => d.id));
    const obIds = new Set(obDocs.map((d) => d.id));
    setOrders((prev) => prev.filter((t) => !orderIds.has(t.id)));
    setOpeningBalances((prev) => prev.filter((ob) => !obIds.has(ob.id)));
    setSelectedPartyName((prev) => (prev === party.partyNumber || prev === party.partyName ? null : prev));
    return { deleted: orderDocs.length + obDocs.length };
  };

  const deleteAllParties = async (): Promise<{ deleted: number }> => {
    if (!companyId) throw new Error('Company ID not found.');
    const ordersSnap = await getDocs(collection(db, 'companies', companyId, 'Orders'));
    const obDocs = await catalogueObDocs(companyId);
    const all = [...ordersSnap.docs, ...obDocs];
    await commitDeletes(all);
    clearCatalogueOrdersRangeCache(companyId);
    setOrders([]);
    setOpeningBalances([]);
    setSelectedPartyName(null);
    return { deleted: all.length };
  };

  /* ---------- EDIT PARTY ---------- */
  // Name / GSTIN / address live on the customers doc (keyed by 10-digit phone).
  const updatePartyDetails = async (
    party: Pick<PartySummary, 'partyNumber'>,
    details: { name: string; gstNumber: string; address: string },
  ) => {
    const phone = normalizePartyNumber(party.partyNumber);
    if (!companyId || phone.length !== 10) throw new Error('This party has no phone number to save details against.');
    const name = details.name.trim();
    const gstNumber = details.gstNumber.trim().toUpperCase();
    const address = details.address.trim();

    await setDoc(
      doc(db, 'companies', companyId, 'customers', phone),
      { number: phone, gstNumber, address, ...(name ? { name, nameEditedAt: Date.now() } : {}) },
      { merge: true },
    );

    setCustomersMaster((prev) => {
      const patch = { gstNumber, address, ...(name ? { name, nameEdited: true } : {}) };
      const i = prev.findIndex((m) => normalizePartyNumber(m.number) === phone);
      return i >= 0
        ? prev.map((m, idx) => (idx === i ? { ...m, ...patch } : m))
        : [...prev, { name: name || 'Unknown', number: phone, ...patch }];
    });
  };

  // Corrects a wrong phone number: orders + catalogue opening balances + loyalty + customer master.
  // Reads are limited to orders and catalogue opening balances. Resumable: master doc is moved last.
  const changePartyNumber = async (
    party: Pick<PartySummary, 'partyNumber' | 'partyName'>,
    newNumberRaw: string,
  ): Promise<{ updated: number }> => {
    if (!companyId) throw new Error('Company ID not found.');
    const oldNum = normalizePartyNumber(party.partyNumber);
    const newNum = normalizePartyNumber(newNumberRaw);
    if (oldNum.length !== 10) throw new Error('This party has no valid number to correct.');
    if (newNum.length !== 10) throw new Error('Enter a valid 10-digit number.');
    if (oldNum === newNum) throw new Error('New number is the same as the old one.');
    if ([...Object.keys(aliases), ...Object.values(aliases)].some((p) => p === oldNum || p === newNum)) {
      throw new Error('A merged number is involved. Unmerge it in the Customer report first.');
    }

    const custRef = (n: string) => doc(db, 'companies', companyId, 'customers', n);

    // The new number must not belong to a different party.
    const targetSnap = await getDoc(custRef(newNum));
    const targetName = String(targetSnap.data()?.name || '').trim().toLowerCase();
    if (targetSnap.exists() && targetName && targetName !== party.partyName.trim().toLowerCase()) {
      throw new Error(`${newNum} already belongs to "${targetSnap.data()?.name}".`);
    }

    const commitUpdates = async (
      docs: QueryDocumentSnapshot[],
      patchFor: (d: QueryDocumentSnapshot) => Record<string, any>,
    ) => {
      for (let i = 0; i < docs.length; i += 450) {
        const batch = writeBatch(db);
        docs.slice(i, i + 450).forEach((d) => batch.update(d.ref, patchFor(d)));
        await batch.commit();
      }
    };

    // 1. Orders. The party number is the first non-empty of these three fields (same as mapOrder).
    const ordersSnap = await getDocs(collection(db, 'companies', companyId, 'Orders'));
    const orderMatches = ordersSnap.docs.filter((d) => {
      const data = d.data();
      return normalizePartyNumber(data.userLoginPhone || data.billingDetails?.phone || data.shippingDetails?.phone || '') === oldNum;
    });
    await commitUpdates(orderMatches, (d) => {
      const data = d.data();
      const patch: Record<string, any> = {
        previousPartyNumber: data.userLoginPhone || data.billingDetails?.phone || data.shippingDetails?.phone || oldNum,
        numberCorrectedAt: serverTimestamp(),
      };
      if (normalizePartyNumber(data.userLoginPhone) === oldNum) patch.userLoginPhone = newNum;
      if (normalizePartyNumber(data.billingDetails?.phone) === oldNum) patch['billingDetails.phone'] = newNum;
      // Shipping follows only when it was the same as the old number.
      if (normalizePartyNumber(data.shippingDetails?.phone) === oldNum) patch['shippingDetails.phone'] = newNum;
      if (data.loyalty && normalizePartyNumber(data.loyalty.phone) === oldNum) patch['loyalty.phone'] = newNum;
      return patch;
    });

    // 2. Catalogue opening balances only.
    const obSnap = await getDocs(
      query(collection(db, 'companies', companyId, 'openingBalances'), where('source', '==', 'catalogue')),
    );
    const obMatches = obSnap.docs.filter((d) => normalizePartyNumber(d.data().partyNumber) === oldNum);
    await commitUpdates(obMatches, (d) => ({
      partyNumber: newNum,
      previousPartyNumber: d.data().partyNumber || oldNum,
      numberCorrectedAt: serverTimestamp(),
    }));

    clearCatalogueOrdersRangeCache(companyId);
    clearOpeningBalanceCache(companyId);

    // 3. Loyalty: ledger rows first, then the account (merge + delete in one transaction).
    const ledgerSnap = await getDocs(query(loyaltyLedgerCol(db, companyId), where('phone', '==', oldNum)));
    await commitUpdates(ledgerSnap.docs, () => ({ phone: newNum }));
    const oldAccRef = loyaltyAccountRef(db, companyId, oldNum);
    const newAccRef = loyaltyAccountRef(db, companyId, newNum);
    await runTransaction(db, async (tx) => {
      const [oldAcc, newAcc] = await Promise.all([tx.get(oldAccRef), tx.get(newAccRef)]);
      if (!oldAcc.exists()) return;
      const o = oldAcc.data();
      const n = newAcc.exists() ? newAcc.data() : {};
      tx.set(newAccRef, {
        phone: newNum,
        name: n.name || o.name || '',
        balance: (Number(n.balance) || 0) + (Number(o.balance) || 0),
        lifetimeEarned: (Number(n.lifetimeEarned) || 0) + (Number(o.lifetimeEarned) || 0),
        lifetimeRedeemed: (Number(n.lifetimeRedeemed) || 0) + (Number(o.lifetimeRedeemed) || 0),
        updatedAt: serverTimestamp(),
        ...(newAcc.exists() ? {} : { createdAt: o.createdAt ?? serverTimestamp() }),
      }, { merge: true });
      tx.delete(oldAccRef);
    });

    // 4. Customer master doc (doc ID = phone): new doc, balances added, old doc removed.
    const oldCustSnap = await getDoc(custRef(oldNum));
    if (oldCustSnap.exists()) {
      const { creditBalance, debitBalance, dueBalance, createdAt, ...rest } = oldCustSnap.data();
      const payload: Record<string, any> = {
        ...rest,
        number: newNum,
        ...(normalizePartyNumber(rest.shippingNumber) === oldNum ? { shippingNumber: newNum } : {}),
      };
      if (creditBalance) payload.creditBalance = increment(Number(creditBalance));
      if (debitBalance) payload.debitBalance = increment(Number(debitBalance));
      if (dueBalance) payload.dueBalance = increment(Number(dueBalance));
      if (!targetSnap.exists() && createdAt) payload.createdAt = createdAt;
      const batch = writeBatch(db);
      batch.set(custRef(newNum), payload, { merge: true });
      batch.delete(custRef(oldNum));
      await batch.commit();
    }

    // 5. Personal remark (doc ID = phone). If the new number already has one, keep both texts.
    const oldRemarkRef = doc(db, 'companies', companyId, CUSTOMER_REMARKS_COLLECTION, oldNum);
    const oldRemark = await getDoc(oldRemarkRef);
    if (oldRemark.exists()) {
      const newRemarkRef = doc(db, 'companies', companyId, CUSTOMER_REMARKS_COLLECTION, newNum);
      const newRemark = await getDoc(newRemarkRef);
      const o = oldRemark.data();
      const n = newRemark.exists() ? newRemark.data() : {};
      const oldText = String(o.remark || '').trim();
      const newText = String(n.remark || '').trim();
      const merged = !newText ? oldText : (!oldText || newText.includes(oldText)) ? newText : `${newText} · ${oldText}`;
      const batch = writeBatch(db);
      batch.set(newRemarkRef, { ...o, ...n, number: newNum, remark: merged }, { merge: true });
      batch.delete(oldRemarkRef);
      await batch.commit();
    }

    // 6. Customer pricing (discounts / tier). Moved only if the new number has none yet.
    const oldPricingRef = doc(db, 'companies', companyId, CUSTOMER_PRICING_COLLECTION, oldNum);
    const oldPricing = await getDoc(oldPricingRef);
    if (oldPricing.exists()) {
      const newPricingRef = doc(db, 'companies', companyId, CUSTOMER_PRICING_COLLECTION, newNum);
      if (!(await getDoc(newPricingRef)).exists()) {
        const batch = writeBatch(db);
        batch.set(newPricingRef, oldPricing.data());
        batch.delete(oldPricingRef);
        await batch.commit();
      }
    }

    // Local state, so the UI updates without a reload
    setOrders((prev) => prev.map((t) => (normalizePartyNumber(t.partyNumber) === oldNum ? { ...t, partyNumber: newNum } : t)));
    setOpeningBalances((prev) => prev.map((ob) => (normalizePartyNumber(ob.partyNumber) === oldNum ? { ...ob, partyNumber: newNum } : ob)));
    setCustomersMaster((prev) => prev.map((m) => (normalizePartyNumber(m.number) === oldNum ? { ...m, number: newNum } : m)));
    setSelectedPartyName((prev) => (prev && normalizePartyNumber(prev) === oldNum ? newNum : prev));

    return { updated: orderMatches.length + obMatches.length };
  };

  return {
    updatePartyDetails,
    changePartyNumber,
    isLoading,
    authLoading,
    error,
    companyId,
    updateTransactionLocally,
    updateOpeningBalanceLocally,
    refreshLedger: () => {
      if (!companyId) return;
      clearCatalogueOrdersRangeCache(companyId);
      clearOpeningBalanceCache(companyId);
      setAppliedFilters((f) => (f ? { ...f } : f));
      setReloadKey((k) => k + 1);
    },
    addOpeningBalance,
    openingBalances,
    addBulkOpeningBalances,
    deleteParty,
    deleteAllParties,
    datePreset,
    setDatePreset,
    customStartDate,
    setCustomStartDate,
    customEndDate,
    setCustomEndDate,
    appliedFilters,
    setAppliedFilters,
    partySummaries,
    aliases,
    selectedPartyName,
    setSelectedPartyName,
    selectedPartyLedger,
  };
}