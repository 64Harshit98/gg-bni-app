import { useNavigate } from 'react-router';
import { useAuth } from '../../context/auth-context';
import { useState, useEffect } from 'react';
import { State } from '../../enums';
import { formatDateForInput, getPresetRange } from '../../Pages/Reports/SalesReportComponents/salesReport.utils';
import { collection, onSnapshot, query, where, Timestamp, limit } from 'firebase/firestore';
import { db } from '../../lib/Firebase';
import { type Sale } from '../../Pages/Reports/CustomerReportComponents/customerReport.utils';
import { mapReturnHistory } from '../../Pages/Reports/SalesReportComponents/salesReportCache';
import { loadAliases, type AliasMap } from '../../Pages/Reports/CustomerReportComponents/customerAliases';

export default function useCustomerReport() {
  const navigate = useNavigate();
  const { currentUser, loading: authLoading } = useAuth();

  const [sales, setSales] = useState<Sale[]>([]);
  // Merged numbers (secondary -> primary)
  const [aliases, setAliases] = useState<AliasMap>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [datePreset, setDatePreset] = useState('fy');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [appliedFilters, setAppliedFilters] = useState({ start: '', end: '' });

  const [isListVisible, setIsListVisible] = useState(false);
  const [isDownloadModalOpen, setIsDownloadModalOpen] = useState(false);
  const [feedbackModal, setFeedbackModal] = useState({
    isOpen: false,
    type: State.INFO,
    message: '',
  });

  useEffect(() => {
    // Default: current financial year (1 Apr → today)
    const range = getPresetRange('fy')!;

    setStartDate(formatDateForInput(range.start));
    setEndDate(formatDateForInput(range.end));
    setAppliedFilters({
      start: range.start.toISOString(),
      end: range.end.toISOString(),
    });
  }, []);

  useEffect(() => {
    const companyId = currentUser?.companyId;
    if (!companyId) return;
    let cancelled = false;
    loadAliases(companyId, false)
      .then((map) => { if (!cancelled) setAliases(map); })
      .catch((err) => console.error('Failed to load customer aliases', err));
    return () => { cancelled = true; };
  }, [currentUser?.companyId]);

  useEffect(() => {
    if (!currentUser?.companyId) {
      setLoading(false);
      return;
    }

    const ordersRef = collection(db, 'companies', currentUser.companyId, 'Orders');
    const obRef = collection(db, 'companies', currentUser.companyId, 'openingBalances');

    // Safety caps — this report filters client-side by the selected date range,
    // so without a limit a company with years of orders would re-download the
    // entire collection on every live update.
    const q = query(ordersRef, where('status', '!=', 'Upcoming'), limit(5000));
    const obQ = query(obRef, limit(5000));

    const unsubscribeSales = onSnapshot(
      q,
      (snapshot) => {
        setSales(prev => {
          const obEntries = prev.filter((s: any) => s.isOpeningBalance === true);
          const salesEntries = snapshot.docs.map((doc) => {
            const data = doc.data();
            const total = Number(data.totalAmount || 0);
            const paid = Number(data.paidAmount || 0);
            return {
              id: doc.id,
              invoiceNumber: String(data.orderId ?? data.invoiceNumber ?? data.orderNumber ?? doc.id),
              partyName:
                data.userName ||
                data.billingDetails?.name ||
                data.shippingDetails?.name ||
                'N/A',
              partyNumber: (
                data.userLoginPhone ||
                data.billingDetails?.phone ||
                data.shippingDetails?.phone ||
                'N/A'
              ).toString(),
              totalAmount: total,
              dueAmount: Math.max(0, total - paid),
              creditNoteAmount: 0,
              createdAt:
                data.createdAt instanceof Timestamp
                  ? data.createdAt.toDate()
                  : new Date(),
              returnHistory: mapReturnHistory(data.returnHistory),
              // Cancelled orders earn no item points
              itemPointsTotal: data.status === 'Cancelled' ? 0 : Number(data.itemPointsTotal) || 0,
              isOpeningBalance: false,
            };
          });
          return [...salesEntries, ...obEntries];
        });
        setLoading(false);
      },
      () => {
        setError('Failed to fetch customer data.');
        setLoading(false);
      },
    );

    const unsubscribeOB = onSnapshot(
      obQ,
      (snapshot) => {
        setSales(prev => {
          const salesEntries = prev.filter((s: any) => s.isOpeningBalance !== true);
          const obEntries = snapshot.docs
            .filter(doc => {
              const data = doc.data();
              return (data.balanceType ?? 'due') === 'due'
                && data.partyType === 'Customer'
                && data.source === 'catalogue';  // ← ADD THIS
            })
            .map(doc => {
              const data = doc.data();
              return {
                id: doc.id,
                partyName: data.partyName || 'N/A',
                partyNumber: data.partyNumber || 'N/A',
                totalAmount: Number(data.amount || 0),
                dueAmount: Number(data.dueAmount ?? data.amount ?? 0),
                creditNoteAmount: 0,
                createdAt:
                  data.createdAt instanceof Timestamp
                    ? data.createdAt.toDate()
                    : new Date(),
                isOpeningBalance: true,
              };
            });
          return [...salesEntries, ...obEntries];
        });
      },
      () => { }
    );

    return () => {
      unsubscribeSales();
      unsubscribeOB();
    };
  }, [currentUser?.companyId]);

  return {
    navigate,
    sales,
    loading,
    error,
    authLoading,
    datePreset,
    setDatePreset,
    startDate,
    endDate,
    appliedFilters,
    setAppliedFilters,
    isListVisible,
    setIsListVisible,
    isDownloadModalOpen,
    setIsDownloadModalOpen,
    feedbackModal,
    setFeedbackModal,
    currentUser,
    setStartDate,
    setEndDate,
    aliases,
    setAliases,
  };
}