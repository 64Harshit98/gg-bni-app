import { useState, useEffect, useMemo, useRef } from 'react';
import { SAMPLE_INVOICES } from '../journal.types';
import { useJournalData } from './useJournalData';
import { loadAliases, linkedNumbersForToken, type AliasMap } from '../../Reports/CustomerReportComponents/customerAliases';

interface UseJournalListParams {
  companyId?: string;
  isTutorialActive: boolean;
  /** Free plan: only Today and This month, plus every unpaid bill. */
  isLite?: boolean;
}

// Owns All/Paid/Unpaid tab, Credit/Debit type, date filter, search, and
// expand/collapse state for the journal (transactions) list, and composes
// useJournalData internally.
export const useJournalList = ({ companyId, isTutorialActive, isLite = false }: UseJournalListParams) => {
  const [activeTab, setActiveTab] = useState<'All' | 'Paid' | 'Unpaid'>('All');
  const [activeType, setActiveType] = useState<'Debit' | 'Credit'>('Credit');
  const [searchQuery, setSearchQuery] = useState('');
  const [showSearch, setShowSearch] = useState(false);
  const [activeDateFilter, setActiveDateFilter] = useState<string>('today');
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const filterRef = useRef<HTMLDivElement>(null);

  const [expandedInvoiceId, setExpandedInvoiceId] = useState<string | null>(null);
  const [customStartDate, setCustomStartDate] = useState<string>('');
  const [customEndDate, setCustomEndDate] = useState<string>('');
  const [showCustomPicker, setShowCustomPicker] = useState(false);

  // Computed once here and passed down so useJournalData can enforce the
  // range server-side (where + orderBy on createdAt) instead of fetching a
  // fixed recent-N window and filtering client-side — the latter silently
  // drops in-range invoices once a company has more than that many more
  // recent transactions than the selected range.
  const dateRange = useMemo(() => {
    if (isTutorialActive) return null;

    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const daysAgo = (date: Date, days: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() - days);
    const endOfDay = (date: Date) => {
      const d = new Date(date);
      d.setHours(23, 59, 59, 999);
      return d;
    };

    switch (activeDateFilter) {
      case 'all': return null;
      case 'today': return { start: today, end: endOfDay(today) };
      case 'yesterday': { const y = daysAgo(today, 1); return { start: y, end: endOfDay(y) }; }
      case 'last7': return { start: daysAgo(today, 6), end: endOfDay(today) };
      case 'last15': return { start: daysAgo(today, 14), end: endOfDay(today) };
      case 'last30': return { start: daysAgo(today, 29), end: endOfDay(today) };
      case 'thisMonth': return { start: new Date(today.getFullYear(), today.getMonth(), 1), end: endOfDay(today) };
      case 'custom': {
        if (!customStartDate || !customEndDate) return null;
        const start = new Date(customStartDate);
        start.setHours(0, 0, 0, 0);
        const end = new Date(customEndDate);
        end.setHours(23, 59, 59, 999);
        return { start, end };
      }
      default: return null;
    }
  }, [activeDateFilter, customStartDate, customEndDate, isTutorialActive]);

    // Free plan: unpaid bills from any month stay in the list so udhaar can always be settled
    const { invoices, loading: dataLoading, error } = useJournalData(companyId, dateRange, { includeAllUnpaid: isLite && !isTutorialActive });

  // Merged numbers: ek number search karo to us customer ke saare numbers ke bills aate hain.
  const [aliases, setAliases] = useState<AliasMap>({});
  useEffect(() => {
    if (!companyId) return;
    let cancelled = false;
    loadAliases(companyId)
      .then((map) => { if (!cancelled) setAliases(map); })
      .catch((err) => console.error('Failed to load customer aliases', err));
    return () => { cancelled = true; };
  }, [companyId]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (filterRef.current && !filterRef.current.contains(event.target as Node)) {
        setIsFilterOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Every bill in the period / search / Sales-or-Purchase selection, before the
  // All/Paid/Unpaid tab: the summary strip and the tab counts read this.
  const typeInvoices = useMemo(() => {
    // While the tutorial is active, always show the sample invoices,
    // regardless of date filter / search state, so every tutorial
    // step has real-looking cards to point at.
    if (isTutorialActive) {
      return SAMPLE_INVOICES.filter((invoice) => invoice.type === activeType);
    }
        const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    const linkedCache = new Map<string, Set<string>>();
    const linkedNumbers = (token: string) => {
      let set = linkedCache.get(token);
      if (!set) {
        set = linkedNumbersForToken(aliases, token);
        linkedCache.set(token, set);
      }
      return set;
    };

    return invoices
      .filter((invoice) => {
        if (activeDateFilter === 'all') return true;
        const invoiceDate = invoice.createdAt;
        const daysAgo = (date: Date, days: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() - days);
        switch (activeDateFilter) {
          case 'today': return invoiceDate >= today;
          case 'yesterday': return invoiceDate >= daysAgo(today, 1) && invoiceDate < today;
          case 'last7': return invoiceDate >= daysAgo(today, 6);
          case 'last15': return invoiceDate >= daysAgo(today, 14);
          case 'last30': return invoiceDate >= daysAgo(today, 29);
          case 'custom':
            if (!customStartDate || !customEndDate) return false;
            const start = new Date(customStartDate);
            start.setHours(0, 0, 0, 0);
            const end = new Date(customEndDate);
            end.setHours(23, 59, 59, 999);
            return invoiceDate >= start && invoiceDate <= end;
          default: return true;
        }
      })
      .filter((invoice) => {
        const trimmedQuery = searchQuery.toLowerCase().trim();
        if (!trimmedQuery) return true;
        const searchTokens = trimmedQuery.split(/\s+/);
        return searchTokens.every((token) => {
          const matchesDetails =
            invoice.invoiceNumber.toLowerCase().includes(token) ||
            invoice.partyName.toLowerCase().includes(token) ||
                        (invoice.partyNumber && invoice.partyNumber.includes(token)) ||
            (!!invoice.partyNumber && linkedNumbers(token).has(invoice.partyNumber));
          const matchesItems = invoice.items?.some(item =>
            item.name.toLowerCase().includes(token)
          );
          return matchesDetails || matchesItems;
        });
      })
      .filter((invoice) => invoice.type === activeType);
    }, [invoices, activeType, searchQuery, activeDateFilter, customStartDate, customEndDate, isTutorialActive, aliases]);

  const filteredInvoices = useMemo(
    () => (activeTab === 'All' ? typeInvoices : typeInvoices.filter((invoice) => invoice.status === activeTab)),
    [typeInvoices, activeTab]
  );

  const tabCounts = useMemo(() => {
    const unpaid = typeInvoices.filter((invoice) => invoice.status === 'Unpaid').length;
    return { All: typeInvoices.length, Paid: typeInvoices.length - unpaid, Unpaid: unpaid };
  }, [typeInvoices]);

  const selectedPeriodText = useMemo(() => {
    const options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' };
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const formatDate = (date: Date) => date.toLocaleDateString('en-IN', options);

    switch (activeDateFilter) {
      case 'today': return `Today, ${formatDate(today)}`;
      case 'yesterday': return `Yesterday, ${formatDate(new Date(today.setDate(today.getDate() - 1)))}`;
      case 'last7': return `${formatDate(new Date(today.setDate(today.getDate() - 6)))} - ${formatDate(now)}`;
      case 'last15': return `${formatDate(new Date(today.setDate(today.getDate() - 14)))} - ${formatDate(now)}`;
      case 'last30': return `${formatDate(new Date(today.setDate(today.getDate() - 29)))} - ${formatDate(now)}`;
      case 'thisMonth': return now.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
      case 'custom':
        if (customStartDate && customEndDate) {
          return `${new Date(customStartDate).toLocaleDateString('en-IN', options)} - ${new Date(customEndDate).toLocaleDateString('en-IN', options)}`;
        }
        return 'Select Custom Range';
      default: return 'Selected Period';
    }
  }, [activeDateFilter, customStartDate, customEndDate]);

  const dateFilters = isLite
    ? [
      { label: 'Today', value: 'today' },
      { label: 'This month', value: 'thisMonth' },
    ]
    : [
      { label: 'Today', value: 'today' },
      { label: 'Yesterday', value: 'yesterday' },
      { label: 'Last 7 Days', value: 'last7' },
      { label: 'Last 15 Days', value: 'last15' },
      { label: 'Last 30 Days', value: 'last30' },
      { label: 'Custom Range', value: 'custom' },
    ];

  const handleDateFilterSelect = (value: string) => {
    setActiveDateFilter(value);
    setIsFilterOpen(false);
  };

  const handleInvoiceClick = (invoiceId: string) => {
    setExpandedInvoiceId(prevId => (prevId === invoiceId ? null : invoiceId));
  };

  return {
    invoices,
    dataLoading,
    error,

    activeTab,
    setActiveTab,
    activeType,
    setActiveType,
    searchQuery,
    setSearchQuery,
    showSearch,
    setShowSearch,
    activeDateFilter,
    setActiveDateFilter,
    isFilterOpen,
    setIsFilterOpen,
    filterRef,

    expandedInvoiceId,
    setExpandedInvoiceId,
    customStartDate,
    setCustomStartDate,
    customEndDate,
    setCustomEndDate,
    showCustomPicker,
    setShowCustomPicker,

    typeInvoices,
    filteredInvoices,
    tabCounts,
    selectedPeriodText,
    dateFilters,
    handleDateFilterSelect,
    handleInvoiceClick,
  };
};
