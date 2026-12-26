import React from 'react';
import { useNavigate } from 'react-router-dom';
import { FiSearch, FiX, FiChevronRight, FiMessageSquare, FiCalendar, FiFilter, FiLock } from 'react-icons/fi';
import { upgradeHref } from '../../../constants/upgradeFeatures';
import { IconFilter } from '../../../constants/Icons';
import { TutorialStep } from '../../../Components/TutorialStep';
//import NotificationBell from '../../../Components/NotificationBell';
//import ShowWrapper from '../../../context/ShowWrapper';
//import { Cata_Permissions } from '../../enum/cata_permissions.enum';
import type { OrderStatus } from '../orders.types';
import CustomRangePopover from './CustomRangePopover'; // path apne hisaab se

type PaymentFilter = 'all' | 'unpaid' | 'paid';

interface PaymentSwitchProps {
    value: PaymentFilter;
    onChange: (f: PaymentFilter) => void;
    counts: Record<PaymentFilter, number>;
    className?: string;
}

// All / Unpaid n / Paid n
export const PaymentSwitch: React.FC<PaymentSwitchProps> = ({ value, onChange, counts, className = '' }) => (
    <div role="group" aria-label="Filter by payment" className={`grid grid-cols-3 gap-0.5 p-[3px] bg-[#fff8f2] rounded-sm border border-[#f6e1d0] ${className}`}>
        {(['all', 'unpaid', 'paid'] as const).map((f) => (
            <button
                key={f}
                type="button"
                aria-pressed={value === f}
                onClick={() => onChange(f)}
                className={`h-7 px-2 text-xs font-medium capitalize whitespace-nowrap rounded-sm transition ${value === f
                    ? 'bg-[#c2410c] text-white shadow-sm'
                    : 'text-slate-600 hover:bg-white'}`}
            >
                {f} {counts[f]}
            </button>
        ))}
    </div>
);

interface OrderListFiltersProps {
    // tutorial
    tutorialStep: number;
    next: (n: number) => void;
    skip: () => void;
    setTutorialRef: (index: number) => (el: HTMLElement | null) => void;

    // search
    showSearch: boolean;
    setShowSearch: (v: boolean) => void;
    searchQuery: string;
    setSearchQuery: (v: string) => void;

    // date filter
    dateDisplay: string;
    isFilterOpen: boolean;
    setIsFilterOpen: (v: boolean) => void;
    filterRef: React.RefObject<HTMLDivElement | null>;
    dateFilters: { label: string; value: string }[];
    activeDateFilter: string;
    handleDateFilterSelect: (value: string) => void;
    customDateRange: { start: string; end: string };
    setCustomDateRange: React.Dispatch<React.SetStateAction<{ start: string; end: string }>>;
    handleApplyCustomDate: () => void;
    /** Free plan: Custom range is a locked row that opens the upgrade screen (same as Transactions). */
    customRangeLocked?: boolean;

    // customer requests nav
    pendingRequestCount: number;
    onRequestsClick: () => void;

    // status stepper
    orderStatuses: OrderStatus[];
    activeStatusTab: OrderStatus;
    setActiveStatusTab: (status: OrderStatus) => void;
    statusCounts: Record<string, number>;

    // payment filter (Completed tab only on mobile; desktop shows it on the list card)
    paymentFilter: PaymentFilter;
    setPaymentFilter: (f: PaymentFilter) => void;
    paymentCounts: Record<PaymentFilter, number>;

    // desktop (>=1024px) uses the SELLAR left-aligned page header
    isDesktop: boolean;
}

// UI-only: short "what to do here" hint under each stage name
const STAGE_HINTS: Record<string, string> = {
    Upcoming: 'New — confirm them',
    Confirmed: 'Pack and send',
    Packed: 'Ready to hand over',
    Completed: 'Delivered',
};

// UI-only: outlined 40px icon button used in the mobile header (search / filter)
const MOBILE_ICON_BTN = 'w-10 h-10 rounded-sm border border-[#f6e1d0] bg-white grid place-items-center text-slate-700 hover:bg-[#fff8f2] active:scale-95 transition';

export const OrderListFilters: React.FC<OrderListFiltersProps> = ({
    tutorialStep,
    next,
    skip,
    setTutorialRef,
    showSearch,
    setShowSearch,
    searchQuery,
    setSearchQuery,
    dateDisplay,
    isFilterOpen,
    setIsFilterOpen,
    filterRef,
    dateFilters,
    activeDateFilter,
    handleDateFilterSelect,
    customDateRange,
    setCustomDateRange,
    handleApplyCustomDate,
    customRangeLocked = false,
    pendingRequestCount,
    onRequestsClick,
    orderStatuses,
    activeStatusTab,
    setActiveStatusTab,
    statusCounts,
    paymentFilter,
    setPaymentFilter,
    paymentCounts,
    isDesktop,
}) => {
    const navigate = useNavigate();
    const activeIdx = Math.max(0, orderStatuses.indexOf(activeStatusTab));
    // The connector runs from the first circle's centre to the last one's.
    const halfCol = `${100 / (orderStatuses.length * 2)}%`;
    // Shared by mobile + desktop headers
    const dateDropdown = isFilterOpen && (
        <div className="absolute top-full right-0 mt-2 w-72 max-w-[calc(100vw-2rem)] bg-white rounded-sm shadow-xl z-[1000] border border-[#f6e1d0] p-2">
            <ul className="pb-1">
                {dateFilters.map((filter) => (
                    <li key={filter.value}>
                        {customRangeLocked && filter.value === 'custom' ? (
                            <button
                                onClick={() => { setIsFilterOpen(false); navigate(upgradeHref('history')); }}
                                title="Custom range: upgrade to unlock"
                                className="w-full flex items-center justify-between gap-2 text-left px-3 py-2 text-sm rounded-sm text-slate-500 opacity-80 hover:bg-[#fff8f2] transition"
                            >
                                {filter.label} · Upgrade
                                <FiLock className="w-3.5 h-3.5 shrink-0" />
                            </button>
                        ) : (
                            <button
                                onClick={() => handleDateFilterSelect(filter.value)}
                                className={`w-full text-left px-3 py-2 text-sm rounded-sm transition ${activeDateFilter === filter.value
                                    ? 'bg-[#ffedd5] text-[#9a3412] font-semibold'
                                    : 'text-slate-700 hover:bg-[#fff8f2]'}`}
                            >
                                {filter.label}
                            </button>
                        )}
                    </li>
                ))}
            </ul>
            {activeDateFilter === 'custom' && !customRangeLocked && (
                <CustomRangePopover
                    start={customDateRange.start}
                    end={customDateRange.end}
                    onChange={setCustomDateRange}
                    onApply={handleApplyCustomDate}
                    onCancel={() => setIsFilterOpen(false)}
                />
            )}
        </div>
    );

    return (
        <>
            {isDesktop ? (
                /* ───────── DESKTOP PAGE HEADER (SELLAR: title left, search + date range + Filter right); scrolls away with the page ───────── */
                <div className="bg-[#fff5ec] relative z-[100] px-6 h-[72px] flex items-center">
                    <div className="flex items-center gap-4 w-full">
                        <div className="min-w-0">
                            <h1 className="text-2xl font-semibold tracking-tight text-slate-900 leading-8">Orders</h1>
                            <TutorialStep
                                step={2}
                                currentStep={tutorialStep}
                                text="This shows the date range currently applied to your orders."
                                onNext={() => next(3)}
                                onSkip={skip}
                            >
                                <p className="text-[13px] text-slate-600 leading-5 truncate">
                                    Catalogue orders · {dateDisplay}
                                </p>
                            </TutorialStep>
                        </div>

                        <div className="ml-auto flex items-center gap-2">
                            <TutorialStep
                                step={1}
                                currentStep={tutorialStep}
                                text="Search orders by name, order ID, or phone."
                                onNext={() => next(2)}
                                onSkip={skip}
                            >
                                <label className="flex items-center gap-2 w-[280px] h-10 px-3 bg-white border border-[#f6e1d0] rounded-sm text-slate-400 focus-within:border-[#ea580c] focus-within:ring-2 focus-within:ring-[#ea580c]/20 transition">
                                    <FiSearch className="w-4 h-4 shrink-0" />
                                    <input
                                        type="text"
                                        placeholder="Search name, phone or order no."
                                        className="flex-1 min-w-0 bg-transparent outline-none text-sm text-slate-800 placeholder:text-slate-400"
                                        value={searchQuery}
                                        onChange={(e) => setSearchQuery(e.target.value)}
                                    />
                                </label>
                            </TutorialStep>

                            {/* Date range chip + Filter button (both open the same date-filter dropdown) */}
                            <div className="relative flex items-center gap-2" ref={filterRef}>
                                <button
                                    onClick={() => setIsFilterOpen(!isFilterOpen)}
                                    aria-label="Date range"
                                    className="h-10 px-4 rounded-sm border border-[#f6e1d0] bg-white text-slate-800 hover:bg-[#fff8f2] flex items-center gap-2 text-sm font-medium whitespace-nowrap transition active:scale-[0.98]"
                                >
                                    <FiCalendar className="w-4 h-4" />
                                    {dateDisplay}
                                </button>

                                <TutorialStep
                                    step={3}
                                    currentStep={tutorialStep}
                                    text="Use this filter to quickly jump to Today, Last 7 Days, Last 30 Days, and more."
                                    onNext={() => next(4)}
                                    onSkip={skip}
                                >
                                    <button
                                        onClick={() => setIsFilterOpen(!isFilterOpen)}
                                        aria-label="Filter by date"
                                        className={`h-10 px-4 rounded-sm border border-[#f6e1d0] flex items-center gap-2 text-sm font-medium whitespace-nowrap transition active:scale-[0.98] ${isFilterOpen
                                            ? 'bg-[#ffedd5] text-[#9a3412]'
                                            : 'bg-white text-slate-800 hover:bg-[#fff8f2]'}`}
                                    >
                                        <FiFilter className="w-4 h-4" />
                                        Filter
                                    </button>
                                </TutorialStep>
                                {dateDropdown}
                            </div>
                        </div>
                    </div>
                </div>
            ) : (
                /* ───────── MOBILE PAGE HEADER (fixed 72px so the stage bar can stick right under it) ─────────
                   SELLAR: title + date range left-aligned, outlined Search + Filter buttons on the right */
                <div className="bg-[#fff5ec] sticky top-0 z-[100] px-4 md:px-6 h-[72px] flex items-center">
                    <div className="flex items-center w-full gap-2">
                        {/* Left: Title / search input + date range */}
                        <div className="flex-1 min-w-0 flex flex-col items-start justify-center">
                            {showSearch ? (
                                <input
                                    type="text"
                                    placeholder="Search name, phone or order no."
                                    className="w-full h-9 px-3 text-sm text-slate-800 bg-white border border-[#f6e1d0] rounded-sm placeholder:text-slate-400 focus:border-[#ea580c] focus:ring-2 focus:ring-[#ea580c]/20 outline-none transition"
                                    value={searchQuery}
                                    onChange={(e) => setSearchQuery(e.target.value)}
                                    autoFocus
                                />
                            ) : (
                                <h1 className="text-xl md:text-2xl font-semibold tracking-tight text-slate-900 leading-7">Orders</h1>
                            )}

                            <TutorialStep
                                step={2}
                                currentStep={tutorialStep}
                                text="This shows the date range currently applied to your orders."
                                onNext={() => next(3)}
                                onSkip={skip}
                            >
                                <div className="mt-0.5">
                                    <span className="text-xs font-medium text-slate-500">
                                        {dateDisplay}
                                    </span>
                                </div>
                            </TutorialStep>
                        </div>

                        {/* Right: Search */}
                        <TutorialStep
                            step={1}
                            currentStep={tutorialStep}
                            text="Tap the search icon to find orders by name, order ID, or phone."
                            onNext={() => next(2)}
                            onSkip={skip}
                        >
                            <button
                                onClick={() => setShowSearch(!showSearch)}
                                aria-label={showSearch ? 'Close search' : 'Search orders'}
                                className={MOBILE_ICON_BTN}
                            >
                                {showSearch ? <FiX className="w-5 h-5" /> : <FiSearch className="w-5 h-5" />}
                            </button>
                        </TutorialStep>

                        {/* Right: Filter */}
                        {/* <ShowWrapper requiredPermission={Cata_Permissions.ViewNotification}>
                        <div className="hidden sm:flex items-center justify-center border border-slate-300 rounded-sm bg-gray-100 shadow-sm">
                            <NotificationBell />
                        </div>
                    </ShowWrapper> */}
                        {/* //<CataShowWrapper permission={Cata_Permissions.ViewFilterbutton}> */}
                        <div className="relative" ref={filterRef}>
                            <TutorialStep
                                step={3}
                                currentStep={tutorialStep}
                                text="Use this filter to quickly jump to Today, Last 7 Days, Last 30 Days, and more."
                                onNext={() => next(4)}
                                onSkip={skip}
                            >
                                <button
                                    onClick={() => setIsFilterOpen(!isFilterOpen)}
                                    aria-label="Filter by date"
                                    className={`${MOBILE_ICON_BTN} cursor-pointer ${isFilterOpen ? '!bg-[#ffedd5] text-[#c2410c]' : ''}`}
                                >
                                    <IconFilter />
                                </button>
                            </TutorialStep>

                            {dateDropdown}
                        </div>
                        {/* </CataShowWrapper> */}
                    </div>
                </div>
            )}

            {/* ───────── CUSTOMER REQUESTS CARD (scrolls away) ───────── */}
            <div className="px-3 md:px-6 pt-3 bg-[#fff5ec]">
                <div
                    onClick={onRequestsClick}
                    role="button"
                    className="flex items-center gap-3 rounded-sm cursor-pointer bg-white border border-[#f6e1d0] px-3 py-2.5 sm:px-4 sm:py-3 shadow-sm hover:bg-[#fff8f2] active:scale-[0.995] transition"
                >
                    {/* mobile: plain small icon · tablet/desktop: tinted icon box */}
                    <FiMessageSquare className="sm:hidden w-4 h-4 shrink-0 text-slate-600" />
                    <span className="hidden sm:grid w-9 h-9 rounded-sm place-items-center bg-[#ffedd5] text-[#9a3412] shrink-0">
                        <FiMessageSquare className="w-[18px] h-[18px]" />
                    </span>
                    <div className="flex-1 min-w-0">
                        <div className="text-[13px] sm:text-sm font-semibold text-slate-900">
                            {pendingRequestCount} customer request{pendingRequestCount === 1 ? '' : 's'}
                        </div>
                        <div className="hidden sm:block text-xs text-slate-500 truncate">
                            Items customers asked for that aren’t in your catalogue
                        </div>
                    </div>
                    <span className="sm:hidden text-xs font-medium text-[#c2410c]">View</span>
                    <span className="hidden sm:inline-flex items-center gap-1 text-xs font-semibold text-[#9a3412] border border-[#f6e1d0] rounded-sm px-2.5 py-1.5 bg-white">
                        View requests <FiChevronRight className="w-3.5 h-3.5" />
                    </span>
                </div>
            </div>

            {/* ───────── STAGE TABS (sticky under the header on mobile) ───────── */}
            <div className="sticky top-[72px] z-[50] bg-[#fff5ec] px-3 md:px-6 pt-2 pb-2 lg:pt-3 lg:static">
                <TutorialStep
                    step={4}
                    currentStep={tutorialStep}
                    text="Track your order here — from Upcoming to Confirmed, Packed, and Completed."
                    onNext={() => next(5)}
                    onSkip={skip}
                >
                    <div ref={setTutorialRef(4) as any}>
                        {/* ===== MOBILE + TABLET: stepper timeline (no scroll, all 4 visible) ===== */}
                        <div className="lg:hidden bg-white border border-[#f6e1d0] rounded-sm px-2 pt-3 pb-2.5 md:px-4 md:pt-4 md:pb-3">
                            <div className="relative">
                                {/* connector track: pehle circle ke center se aakhri circle ke center tak (12.5% = 1 column ka aadha) */}
                                <div className="absolute top-[13px] md:top-[15px] h-0.5 bg-[#f6e1d0]" style={{ left: halfCol, right: halfCol }} aria-hidden="true">
                                    <div
                                        className="h-full bg-[#c2410c] transition-[width] duration-300"
                                        style={{ width: `${(activeIdx / Math.max(orderStatuses.length - 1, 1)) * 100}%` }}
                                    />
                                </div>

                                <div className="relative z-10 grid" style={{ gridTemplateColumns: `repeat(${orderStatuses.length}, minmax(0, 1fr))` }}>
                                    {orderStatuses.map((status, i) => {
                                        const isActive = i === activeIdx;
                                        const count = statusCounts[status] || 0;
                                        const isHot = status === 'Upcoming' && count > 0;

                                        return (
                                            <button
                                                key={status}
                                                type="button"
                                                aria-pressed={isActive}
                                                onClick={() => setActiveStatusTab(status)}
                                                className="flex flex-col items-center gap-1.5 min-w-0 active:scale-95 transition"
                                            >
                                                {/* circle with count (line ab upar track se aati hai, to overlap nahi hoga) */}
                                                <span
                                                    className={`relative z-10 w-7 h-7 md:w-8 md:h-8 rounded-full grid place-items-center text-xs md:text-sm font-semibold ring-4 ring-white transition ${isActive
                                                        ? 'bg-[#c2410c] text-white scale-110 shadow-sm'
                                                        : isHot
                                                            ? 'bg-[#f97316] text-white'
                                                            : i < activeIdx
                                                                ? 'bg-[#ffedd5] text-[#9a3412] border border-[#c2410c]'
                                                                : 'bg-[#fff8f2] text-slate-600 border border-[#f6e1d0]'
                                                        }`}
                                                >
                                                    {count}
                                                </span>

                                                {/* label */}
                                                <span
                                                    className={`w-full text-center truncate text-[11px] md:text-xs leading-4 ${isActive ? 'font-semibold text-[#9a3412]' : 'font-medium text-slate-600'
                                                        }`}
                                                >
                                                    {status}
                                                </span>

                                                {/* active underline */}
                                                <span className={`h-0.5 w-6 rounded-full transition ${isActive ? 'bg-[#c2410c]' : 'bg-transparent'}`} />
                                            </button>
                                        );
                                    })}
                                </div>   {/* grid */}
                            </div>       {/* relative wrapper */}
                        </div>           {/* card */}

                        {/* ===== DESKTOP ONLY (>=1024px): 4 cards with hint ===== */}
                        <div className="hidden lg:grid lg:gap-2" style={{ gridTemplateColumns: `repeat(${orderStatuses.length}, minmax(0, 1fr))` }}>
                            {orderStatuses.map((status) => {
                                const isActive = status === activeStatusTab;
                                const count = statusCounts[status] || 0;
                                const isHot = status === 'Upcoming' && count > 0;

                                return (
                                    <button
                                        key={status}
                                        type="button"
                                        aria-pressed={isActive}
                                        onClick={() => setActiveStatusTab(status)}
                                        className={`min-w-0 flex items-center gap-3 rounded-sm text-left px-3 py-2.5 transition active:scale-[0.98] ${isActive
                                            ? 'bg-[#ffedd5] border-2 border-[#c2410c] px-[11px] py-[9px]'
                                            : 'bg-white border border-[#f6e1d0] hover:bg-[#fff8f2]'}`}
                                    >
                                        <span
                                            className={`shrink-0 w-9 h-9 rounded-full grid place-items-center text-sm font-semibold ${isActive
                                                ? 'bg-[#c2410c] text-white'
                                                : isHot
                                                    ? 'bg-[#f97316] text-white'
                                                    : 'bg-[#fff8f2] text-slate-600'}`}
                                        >
                                            {count}
                                        </span>
                                        <span className="min-w-0">
                                            <span className={`block truncate text-[13px] font-semibold ${isActive ? 'text-[#9a3412]' : 'text-slate-800'}`}>
                                                {status}
                                            </span>
                                            <span className="block truncate text-[11px] text-slate-500">
                                                {STAGE_HINTS[status] ?? ''}
                                            </span>
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                </TutorialStep>

                {/* Payment filter — sits inside the sticky block so no magic top offset is needed.
                    Same stages as desktop: every stage except Upcoming (not confirmed yet, nothing to pay). */}
                {!isDesktop && activeStatusTab !== 'Upcoming' && (
                    <PaymentSwitch
                        value={paymentFilter}
                        onChange={setPaymentFilter}
                        counts={paymentCounts}
                        className="mt-2 w-full bg-white md:max-w-sm"
                    />
                )}
            </div>
        </>
    );
};