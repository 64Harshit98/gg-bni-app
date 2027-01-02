import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { FiCalendar } from 'react-icons/fi';
import CustomRangePopover from '../../Catalogue/Orders/components/CustomRangePopover'; // path apne project ke hisaab se badlo
import useUserReport from './UserReportComponents/useUserReport';
import BackButton from '../../Components/BackButton';
import { type UserReportTheme, blueTheme } from './UserReportComponents/userReportTheme';

// ─── Theme comes from props (see UserReportComponents/userReportTheme.ts) ─────
const cardCls = (t: UserReportTheme) => `bg-white border ${t.border} rounded-sm shadow-sm`;
// const controlCls = (t: UserReportTheme) =>
//   `w-full h-10 px-3 text-sm bg-white border border-slate-400 rounded-sm outline-none focus:ring-2 ${t.ringFocus} focus:ring-offset-1`;
const OVERLINE = 'text-[11px] uppercase tracking-wider font-medium text-slate-500';

// ─── Tiny icon helper (Lucide-style outline, 1.75 stroke) ──────────────────────
const Icon: React.FC<{ d: string | string[]; size?: number; className?: string }> = ({
  d, size = 20, className = '',
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.75}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    className={`flex-shrink-0 ${className}`}
  >
    {(Array.isArray(d) ? d : [d]).map((p, i) => (
      <path key={i} d={p} />
    ))}
  </svg>
);

const ICONS = {
  rupee: ['M6 4h12', 'M6 9h12', 'M9 4c5 0 7 2.5 7 5s-2 5-7 5h-1l8 6'],
  receipt: ['M5 3v18l2-1.5L9 21l2-1.5L13 21l2-1.5L17 21l2-1.5V3l-2 1.5L15 3l-2 1.5L11 3 9 4.5 7 3 5 4.5z', 'M9 8h6', 'M9 12h6'],
  trend: ['M3 17l6-6 4 4 8-8', 'M15 7h6v6'],
  box: ['M21 8l-9-5-9 5v8l9 5 9-5z', 'M3 8l9 5 9-5', 'M12 13v8'],
  lock: ['M5 11h14v10H5z', 'M8 11V7a4 4 0 018 0v4'],
  chart: ['M4 20V10', 'M10 20V4', 'M16 20v-7', 'M22 20H2'],
  warn: ['M12 3l10 18H2z', 'M12 10v4', 'M12 17.5v.01'],
  calendar: ['M4 6h16v14H4z', 'M4 10h16', 'M8 3v4', 'M16 3v4'],
};

// ─── Donut Chart ───────────────────────────────────────────────────────────────
const DonutChart: React.FC<{ cash: number; upi: number; card: number; total: number; theme: UserReportTheme }> = ({
  cash, upi, card, total, theme: t,
}) => {
  if (total === 0) {
    return (
      <svg width={140} height={140} viewBox="0 0 140 140" className="flex-shrink-0">
        <circle cx={70} cy={70} r={52} fill="none" className={t.strokeTrack} strokeWidth={20} />
        <circle cx={70} cy={70} r={40} className="fill-white" />
        <text x={70} y={75} textAnchor="middle" className="fill-slate-500 font-sans" fontSize={12}>No data</text>
      </svg>
    );
  }
  const r = 52;
  const circ = 2 * Math.PI * r;
  const cardArc = (card / total) * circ;
  const upiArc = (upi / total) * circ;
  const cashArc = (cash / total) * circ;
  return (
    <svg width={140} height={140} viewBox="0 0 140 140" className="flex-shrink-0">
      <circle cx={70} cy={70} r={r} fill="none" className={t.strokePrimary} strokeWidth={20}
        strokeDasharray={`${cardArc} ${circ - cardArc}`} strokeDashoffset={0}
        transform="rotate(-90 70 70)" />
      <circle cx={70} cy={70} r={r} fill="none" className={t.strokeAccent} strokeWidth={20}
        strokeDasharray={`${upiArc} ${circ - upiArc}`} strokeDashoffset={-cardArc}
        transform="rotate(-90 70 70)" />
      <circle cx={70} cy={70} r={r} fill="none" className={t.strokeLight} strokeWidth={20}
        strokeDasharray={`${cashArc} ${circ - cashArc}`} strokeDashoffset={-(cardArc + upiArc)}
        transform="rotate(-90 70 70)" />
      <circle cx={70} cy={70} r={40} className="fill-white" />
      <text x={70} y={66} textAnchor="middle" className="fill-slate-500 font-sans" fontSize={9} letterSpacing={1}>NET REV</text>
      <text x={70} y={83} textAnchor="middle" className="fill-slate-900 font-sans font-semibold" fontSize={15}>
        ₹{(total / 1000).toFixed(1)}k
      </text>
    </svg>
  );
};

// ─── Efficiency Ring ───────────────────────────────────────────────────────────
const EfficiencyRing: React.FC<{ score: number; na?: boolean; theme: UserReportTheme }> = ({ score: rawScore, na, theme: t }) => {
  const score = na ? 0 : rawScore;
  const r = 52;
  const circ = 2 * Math.PI * r;
  const offset = circ - (score / 100) * circ;
  return (
    <svg width={140} height={140} viewBox="0 0 140 140">
      <circle cx={70} cy={70} r={r} fill="none" className={t.strokeTrack} strokeWidth={12} />
      <circle cx={70} cy={70} r={r} fill="none" className={t.strokePrimary} strokeWidth={12}
        strokeDasharray={circ} strokeDashoffset={offset}
        strokeLinecap="round" transform="rotate(-90 70 70)" />
      <text x={70} y={68} textAnchor="middle" className="fill-slate-900 font-sans font-semibold" fontSize={30}>{na ? '—' : score}</text>
      <text x={70} y={85} textAnchor="middle" className="fill-slate-500 font-sans" fontSize={10} letterSpacing={1}>OUT OF 100</text>
    </svg>
  );
};

// ─── KPI tile ──────────────────────────────────────────────────────────────────
const KpiTile: React.FC<{
  title: string;
  value: string;
  icon: string[];
  chip: string; // tailwind bg + text classes for the icon chip
  theme: UserReportTheme;
}> = ({ title, value, icon, chip, theme: t }) => (
  <div className={`${cardCls(t)} p-4`}>
    <div className="flex items-center gap-2">
      <span className={`w-8 h-8 rounded-full flex items-center justify-center ${chip}`}>
        <Icon d={icon} size={16} />
      </span>
      <p className="text-xs text-slate-600 font-medium truncate">{title}</p>
    </div>
    <p className="mt-3 text-2xl leading-8 font-semibold text-slate-900 tabular-nums truncate">{value}</p>
  </div>
);

// ─── Empty / No-data state ────────────────────────────────────────────────────
const EmptyState: React.FC<{ theme: UserReportTheme }> = ({ theme: t }) => (
  <div className={`${cardCls(t)} p-10 text-center mb-3`}>
    <span className={`mx-auto w-14 h-14 rounded-full ${t.soft} ${t.primaryText} flex items-center justify-center`}>
      <Icon d={ICONS.chart} size={28} />
    </span>
    <p className="mt-3 font-semibold text-slate-900">No data for this period</p>
    <p className="text-sm text-slate-600 mt-1">Select a date range and press Apply to load the report.</p>
  </div>
);

// ─── Main Component ────────────────────────────────────────────────────────────
const UserReport: React.FC<{ theme?: UserReportTheme }> = ({ theme: t = blueTheme }) => {
  const navigate = useNavigate();
  const CARD = cardCls(t);

  const {
    currentUser,
    authLoading,
    staffList,
    selectedUserId,
    setSelectedUserId,
    staffLoading,
    datePreset,
    setDatePreset,
    customStartDate,
    setCustomStartDate,
    customEndDate,
    setCustomEndDate,
    appliedFilters,
    setAppliedFilters,
    summary,
    adjustments,
    topItems,
    isLoading,
    error,
    formatDateForInput,
  } = useUserReport();

  const [activeTab, setActiveTab] = useState<'overview' | 'items'>('overview');

  // ── Date filter dropdown (same pattern as Orders page) ────────────────────
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const filterRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onClickOutside = (e: MouseEvent) => {
      if (filterRef.current && !filterRef.current.contains(e.target as Node)) {
        setIsFilterOpen(false);
      }
    };
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, []);

  // ── Default period: This month ────────────────────────────────────────────
  useEffect(() => {
    const today = new Date();
    const start = formatDateForInput(new Date(today.getFullYear(), today.getMonth(), 1));
    const end = formatDateForInput(today);
    setDatePreset('thisMonth');
    setCustomStartDate(start);
    setCustomEndDate(end);
    setAppliedFilters({
      start: new Date(`${start}T00:00:00`).getTime(),
      end: new Date(`${end}T23:59:59.999`).getTime(),
    });
    // sirf pehli baar (mount par) chalana hai
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Owner guard ───────────────────────────────────────────────────────────
  if (authLoading) return <div className="p-8 text-center text-slate-600">Loading...</div>;
  if (!currentUser || currentUser.role !== 'Owner') {
    return (
      <div className={`min-h-screen ${t.page} flex items-center justify-center p-6`}>
        <div className={`${CARD} p-8 text-center max-w-sm`}>
          <span className={`mx-auto w-14 h-14 rounded-full ${t.soft} ${t.primaryText} flex items-center justify-center`}>
            <Icon d={ICONS.lock} size={28} />
          </span>
          <p className="mt-3 font-semibold text-slate-900 text-lg">Access restricted</p>
          <p className="text-sm text-slate-600 mt-1">
            This report is only accessible to the business Owner.
          </p>
          <button
            onClick={() => navigate(-1)}
            className={`mt-5 h-10 px-6 ${t.primaryBg} text-white text-sm font-medium rounded-sm ${t.primaryHover} transition focus:outline-none focus-visible:ring-2 ${t.ringVisible} focus-visible:ring-offset-2`}
          >
            Go back
          </button>
        </div>
      </div>
    );
  }

  if (error) return <div className="p-4 text-center text-red-600">{error}</div>;

  // ── Date filter (Orders-page style) ───────────────────────────────────────
  const DATE_FILTERS = [
    { label: 'Today', value: 'today' },
    { label: 'Yesterday', value: 'yesterday' },
    { label: 'Last 7 days', value: 'last7' },
    { label: 'Last 30 days', value: 'last30' },
    { label: 'This month', value: 'thisMonth' },
    { label: 'Custom range', value: 'custom' },
  ];

  const applyRange = (startStr: string, endStr: string) => {
    // 'T00:00:00' lagane se date local time mein parse hoti hai (UTC shift nahi)
    const start = new Date(`${startStr}T00:00:00`);
    const end = new Date(`${endStr}T23:59:59.999`);
    setAppliedFilters({ start: start.getTime(), end: end.getTime() });
  };

  const handleDateFilterSelect = (value: string) => {
    setDatePreset(value);
    if (value === 'custom') return; // popover dikhega, Apply wahan se hoga

    const start = new Date();
    const end = new Date();
    if (value === 'yesterday') {
      start.setDate(start.getDate() - 1);
      end.setDate(end.getDate() - 1);
    } else if (value === 'last7') {
      start.setDate(start.getDate() - 6);
    } else if (value === 'last30') {
      start.setDate(start.getDate() - 29);
    } else if (value === 'thisMonth') {
      start.setDate(1);
    }
    const s = formatDateForInput(start);
    const e = formatDateForInput(end);
    setCustomStartDate(s);
    setCustomEndDate(e);
    applyRange(s, e);
    setIsFilterOpen(false);
  };

  const handleApplyCustomDate = () => {
    applyRange(customStartDate, customEndDate);
    setIsFilterOpen(false);
  };

  // CustomRangePopover {start, end} object expect karta hai, hook mein alag-alag states hain
  const customDateRange = { start: customStartDate, end: customEndDate };
  const setCustomDateRange = (
    v: { start: string; end: string } | ((p: { start: string; end: string }) => { start: string; end: string }),
  ) => {
    const next = typeof v === 'function' ? v(customDateRange) : v;
    setCustomStartDate(next.start);
    setCustomEndDate(next.end);
  };

  const dateRangeLabel = appliedFilters
    ? `${new Date(appliedFilters.start).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })} – ${new Date(appliedFilters.end).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}`
    : '—';

  const dateDisplay =
    datePreset === 'custom'
      ? dateRangeLabel
      : DATE_FILTERS.find((f) => f.value === datePreset)?.label ?? dateRangeLabel;

  const selectedStaff = staffList.find((s) => s.uid === selectedUserId);

  return (
    <div className={`min-h-screen ${t.page} text-slate-900 p-3 pb-16 md:p-6 md:pb-16 font-sans`}>

      {/* ── HEADER ─────────────────────────────────────────────────────────── */}
      <div className={`relative flex items-center gap-2 pb-3 mb-3 border-b ${t.border}`}>
        <BackButton />
        <div className="absolute inset-x-14 text-center md:static md:inset-auto md:flex-1 md:min-w-0 md:text-left">
          <h1 className="text-xl md:text-2xl leading-8 font-semibold text-slate-900">User report</h1>
          <p className="text-xs text-slate-600 hidden sm:block">Sales, attendance and payments for one staff member</p>
        </div>
      </div>

      {/* ── DATE FILTER ────────────────────────────────────────────────────── */}
      <div className="relative z-[100] flex items-center justify-between gap-2 mb-3">
        <div className="min-w-0">
          <p className={OVERLINE}>Report period</p>
          <p className="text-xs font-medium text-slate-700 truncate tabular-nums">{dateRangeLabel}</p>
        </div>

        <div className="relative flex items-center gap-2" ref={filterRef}>
          <button
            onClick={() => setIsFilterOpen(!isFilterOpen)}
            aria-label="Date range"
            aria-expanded={isFilterOpen}
            className={`h-10 px-4 rounded-sm border ${t.border} flex items-center gap-2 text-sm font-medium whitespace-nowrap transition active:scale-[0.98] ${isFilterOpen ? `${t.soft} ${t.softText}` : 'bg-white text-slate-800 hover:bg-slate-50'
              }`}
          >
            <FiCalendar className="w-4 h-4" />
            {dateDisplay}
          </button>

          {isFilterOpen && (
            <div className={`absolute top-full right-0 mt-2 w-72 max-w-[calc(100vw-2rem)] bg-white rounded-sm shadow-xl z-[1000] border ${t.border} p-2`}>
              <ul className="pb-1">
                {DATE_FILTERS.map((filter) => (
                  <li key={filter.value}>
                    <button
                      onClick={() => handleDateFilterSelect(filter.value)}
                      className={`w-full text-left px-3 py-2 text-sm rounded-sm transition ${datePreset === filter.value
                        ? `${t.soft} ${t.softText} font-semibold`
                        : 'text-slate-700 hover:bg-slate-50'
                        }`}
                    >
                      {filter.label}
                    </button>
                  </li>
                ))}
              </ul>
              {datePreset === 'custom' && (
                <CustomRangePopover
                  start={customDateRange.start}
                  end={customDateRange.end}
                  onChange={setCustomDateRange}
                  onApply={handleApplyCustomDate}
                  onCancel={() => setIsFilterOpen(false)}
                />
              )}
            </div>
          )}
        </div>
      </div>
      {/* ── STAFF SELECTOR ─────────────────────────────────────────────────── */}
      <div className={`${CARD} px-4 py-3 mb-3 flex items-center justify-between gap-3`}>
        <div className="flex items-center gap-3 flex-1 min-w-0">
          <div className={`w-10 h-10 rounded-full ${t.soft} ${t.primaryText} flex items-center justify-center font-semibold text-sm flex-shrink-0`}>
            {selectedStaff
              ? selectedStaff.name.split(' ').map((n) => n[0]).join('').slice(0, 2).toUpperCase()
              : '?'}
          </div>
          <div className="min-w-0">
            <p className="font-semibold text-slate-900 text-sm truncate">
              {selectedStaff?.name ?? 'Select a staff member'}
            </p>
            <p className="text-xs text-slate-500 truncate">
              {selectedStaff?.role ?? '—'}
            </p>
          </div>
        </div>

        {staffLoading ? (
          <p className="text-xs text-slate-500">Loading staff...</p>
        ) : (
          <select
            value={selectedUserId}
            onChange={(e) => setSelectedUserId(e.target.value)}
            className={`h-9 max-w-[55%] text-xs bg-white border border-slate-400 px-2.5 rounded-sm outline-none focus:ring-2 ${t.ringFocus} focus:ring-offset-1 flex-shrink-0`}
          >
            {staffList.map((s) => (
              <option key={s.uid} value={s.uid}>
                {s.name} ({s.role})
              </option>
            ))}
          </select>
        )}
      </div>
      {/* Loading */}
      {isLoading && (
        <div className={`${CARD} p-6 text-center text-slate-600 mb-3`}>
          Loading report data...
        </div>
      )}

      {/* No filters applied yet */}
      {!isLoading && !appliedFilters && <EmptyState theme={t} />}

      {/* Data loaded */}
      {!isLoading && appliedFilters && summary && (
        <>
          {summary.missedCheckouts.length > 0 && (
            <div role="alert" className="bg-red-50 border border-red-200 text-red-700 rounded-sm px-4 py-3 mb-3 text-sm">
              <p className="font-semibold">Missed check-out</p>
              <p>
                No check-out for: {summary.missedCheckouts
                  .map((ms) => new Date(ms).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }))
                  .join(', ')}. Hours are counted only up to shop closing time, where available.
              </p>
            </div>
          )}

          {/* ── KPI TILES ──────────────────────────────────────────────────── */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-3">
            <KpiTile
              theme={t}
              title="Total sales"
              value={`₹${Math.round(summary.totalSales).toLocaleString('en-IN')}`}
              icon={ICONS.rupee}
              chip={`${t.soft} ${t.primaryText}`}
            />
            <KpiTile
              theme={t}
              title="Total orders"
              value={summary.totalOrders.toString()}
              icon={ICONS.receipt}
              chip="bg-green-50 text-green-700"
            />
            <KpiTile
              theme={t}
              title="Avg order value"
              value={`₹${summary.avgOrderValue.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
              icon={ICONS.trend}
              chip="bg-slate-100 text-slate-600"
            />
            <KpiTile
              theme={t}
              title="Items sold"
              value={summary.itemsSold.toString()}
              icon={ICONS.box}
              chip="bg-pink-50 text-pink-700"
            />
          </div>

          {/* Date range strip */}
          <div className={`${t.soft} rounded-sm px-4 py-2.5 mb-3 flex items-center justify-between gap-2`}>
            <p className={`flex items-center gap-2 text-[11px] uppercase tracking-wider font-medium ${t.softText}`}>
              <Icon d={ICONS.calendar} size={14} />
              Showing data for
            </p>
            <p className={`text-xs font-semibold ${t.softText} tabular-nums`}>{dateRangeLabel}</p>
          </div>

          {/* ── TABS (segmented) ───────────────────────────────────────────── */}
          <div className={`${t.sunken} border ${t.border} rounded-sm p-1 mb-3 flex gap-1`}>
            {(['overview', 'items'] as const).map((tab) => (
              <button
                key={tab}
                onClick={() => setActiveTab(tab)}
                aria-pressed={activeTab === tab}
                className={`flex-1 h-9 text-sm rounded-sm transition focus:outline-none focus-visible:ring-2 ${t.ringVisible} ${activeTab === tab
                  ? `bg-white ${t.primaryText} font-semibold shadow-sm`
                  : 'text-slate-600 font-medium hover:text-slate-900'
                  }`}
              >
                {tab === 'overview' ? 'Overview' : 'Top items'}
              </button>
            ))}
          </div>

          {activeTab === 'overview' ? (
            <>
              {/* ROW 1: Efficiency + Attendance */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-3">

                {/* Efficiency */}
                <div className={`${CARD} p-4 flex flex-col items-center text-center`}>
                  <p className={`${OVERLINE} mb-3`}>Staff efficiency rating</p>
                  <EfficiencyRing score={summary.efficiencyScore} na={summary.missedCheckouts.length > 0} theme={t} />
                  <p className="text-slate-900 font-semibold text-lg mt-3">
                    {summary.missedCheckouts.length > 0
                      ? 'Incomplete attendance data'
                      : summary.efficiencyScore >= 90
                        ? 'Excellent performance'
                        : summary.efficiencyScore >= 70
                          ? 'Good performance'
                          : 'Needs improvement'}
                  </p>
                  <p className="text-slate-500 text-xs mt-1">
                    Based on sales output and active time
                  </p>
                  <div className="grid grid-cols-2 gap-2 mt-4 w-full">
                    <div className={`${t.sunken} rounded-sm px-3 py-2.5 text-left`}>
                      <p className={OVERLINE}>Efficiency</p>
                      <p className="text-slate-900 font-semibold text-xl tabular-nums">{summary.missedCheckouts.length > 0 ? '—' : `${summary.efficiencyPct}%`}</p>
                    </div>
                    <div className={`${t.sunken} rounded-sm px-3 py-2.5 text-left`}>
                      <p className={OVERLINE}>Active time</p>
                      <p className="text-slate-900 font-semibold text-xl tabular-nums">{summary.activeTime}</p>
                    </div>
                  </div>
                </div>

                {/* Attendance */}
                <div className={`${CARD} p-4`}>
                  <div className="flex items-center justify-between mb-3">
                    <h2 className="text-base font-semibold text-slate-900">Attendance log</h2>
                    {summary.lateLogin && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium bg-red-50 text-red-600 px-2 py-0.5 rounded-full">
                        <Icon d={ICONS.warn} size={12} />
                        Late login
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      { label: 'Clock in', val: summary.clockIn },
                      { label: 'Clock out', val: summary.clockOut },
                      { label: 'Working hours', val: summary.workingHours },
                      { label: 'Attendance', val: `${summary.attendancePct}%`, highlight: true },
                    ].map((item) => (
                      <div key={item.label} className={`${t.sunken} rounded-sm px-3 py-2.5`}>
                        <p className={OVERLINE}>{item.label}</p>
                        <p className={`font-semibold text-xl mt-0.5 tabular-nums ${item.highlight ? `${t.primaryText}` : 'text-slate-900'}`}>
                          {item.val}
                        </p>
                      </div>
                    ))}
                  </div>

                  {/* Velocity */}
                  <div className={`mt-4 border-t ${t.border} pt-3`}>
                    <h3 className="text-sm font-semibold text-slate-900 mb-2">Daily velocity</h3>
                    <div className="space-y-3">
                      <div>
                        <div className="flex justify-between items-baseline mb-1">
                          <span className={OVERLINE}>Sales / hr</span>
                          <span className="text-sm font-semibold text-slate-900 tabular-nums">{summary.missedCheckouts.length > 0 ? '—' : `₹${summary.salesPerHr.toLocaleString('en-IN')}`}</span>
                        </div>
                        <div className={`h-1.5 ${t.soft} rounded-full overflow-hidden`}>
                          <div
                            className={`h-full ${t.primaryBg} rounded-full`}
                            style={{ width: `${summary.missedCheckouts.length > 0 ? 0 : Math.min(100, (summary.salesPerHr / 1000) * 100)}%` }}
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* ROW 2: Payments */}
              <div className={`${CARD} p-4 mb-3`}>
                <h2 className="text-base font-semibold text-slate-900 mb-3">Payment methods</h2>
                <div className="flex flex-col sm:flex-row items-center gap-4">
                  <DonutChart
                    theme={t}
                    cash={summary.payments.cash}
                    upi={summary.payments.upi}
                    card={summary.payments.card}
                    total={summary.paymentTotal}
                  />
                  <div className="flex flex-col gap-3 flex-1 w-full">
                    {[
                      { label: 'Card', amount: summary.payments.card, dot: t.primaryBg },
                      { label: 'UPI', amount: summary.payments.upi, dot: t.accentBg },
                      { label: 'Cash', amount: summary.payments.cash, dot: t.lightBg },
                    ].map((pm) => {
                      const pct = summary.paymentTotal > 0
                        ? Math.round((pm.amount / summary.paymentTotal) * 100)
                        : 0;
                      return (
                        <div key={pm.label} className="flex items-center gap-2">
                          <span className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${pm.dot}`} />
                          <div className="flex-1">
                            <div className="flex justify-between items-baseline">
                              <span className="text-xs text-slate-600">{pm.label} ({pct}%)</span>
                              <span className="text-sm font-semibold text-slate-900 tabular-nums">
                                ₹{pm.amount.toFixed(2)}
                              </span>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
                <div className={`grid grid-cols-3 gap-2 mt-4 border-t ${t.border} pt-3`}>
                  <div className="text-center">
                    <p className={OVERLINE}>Discounts</p>
                    <p className="font-semibold text-slate-900 mt-0.5 tabular-nums">₹{summary.discounts.toFixed(2)}</p>
                  </div>
                  <div className={`text-center border-x ${t.border}`}>
                    <p className={OVERLINE}>Refunds</p>
                    <p className="font-semibold text-red-600 mt-0.5 tabular-nums">₹{summary.refunds.toFixed(2)}</p>
                  </div>
                  <div className="text-center">
                    <p className={OVERLINE}>Returns</p>
                    <p className="font-semibold text-slate-900 mt-0.5 tabular-nums">{summary.returns} items</p>
                  </div>
                </div>
              </div>
              <div className={`${CARD} p-4 mb-3`}>
                <h2 className="text-base font-semibold text-slate-900 mb-2">Discounts and returns</h2>
                {adjustments.details.length === 0 ? (
                  <p className="text-sm text-slate-500">Nothing in this period.</p>
                ) : (
                  adjustments.details.map((d) => (
                    <div key={d.key} className={`flex justify-between gap-3 py-2 border-b ${t.border} last:border-0`}>
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-900">{d.invoiceNumber} · {d.customer}</p>
                        <p className="text-xs text-slate-500">{d.type}{d.info && ` · ${d.info}`}</p>
                      </div>
                      <p className="text-sm font-semibold tabular-nums">₹{d.amount.toFixed(2)}</p>
                    </div>
                  ))
                )}
              </div>
            </>
          ) : (
            /* ── TOP ITEMS TAB ──────────────────────────────────────────────── */
            <div className={`${CARD} mb-3 overflow-hidden`}>
              <div className={`px-4 py-3 border-b ${t.border} flex items-center justify-between gap-2`}>
                <h2 className="text-base font-semibold text-slate-900">Top selling items</h2>
                <span className={`text-[11px] font-medium ${t.softText} ${t.soft} px-2.5 py-0.5 rounded-full tabular-nums`}>
                  {dateRangeLabel}
                </span>
              </div>

              {topItems.length === 0 ? (
                <p className="p-6 text-center text-slate-500 text-sm">
                  No items sold in this period.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className={`${t.sunken} border-b ${t.border}`}>
                        {['#', 'Item name', 'Qty sold', 'Revenue', 'Avg / item'].map((h) => (
                          <th key={h} className="text-left px-4 py-2.5 text-[11px] text-slate-500 font-semibold tracking-wider uppercase whitespace-nowrap">
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {topItems.map((item, i) => (
                        <tr key={item.name} className={`border-b ${t.border} last:border-0 ${t.rowHover} transition`}>
                          <td className="px-4 py-3 text-slate-500 tabular-nums">{i + 1}</td>
                          <td className="px-4 py-3 font-semibold text-slate-900">{item.name}</td>
                          <td className="px-4 py-3 text-slate-600 tabular-nums">{item.qty}</td>
                          <td className={`px-4 py-3 font-semibold ${t.primaryText} tabular-nums`}>₹{item.revenue.toFixed(2)}</td>
                          <td className="px-4 py-3 text-slate-600 tabular-nums">
                            ₹{item.qty > 0 ? (item.revenue / item.qty).toFixed(2) : '0.00'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className={`${t.sunken} border-t ${t.border}`}>
                        <td colSpan={2} className="px-4 py-3 text-slate-900 font-semibold">Total</td>
                        <td className="px-4 py-3 text-slate-900 font-semibold tabular-nums">
                          {topItems.reduce((a, i) => a + i.qty, 0)}
                        </td>
                        <td className={`px-4 py-3 ${t.primaryText} font-semibold tabular-nums`}>
                          ₹{topItems.reduce((a, i) => a + i.revenue, 0).toFixed(2)}
                        </td>
                        <td />
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </div>
          )}
        </>
      )
      }
    </div >
  );
};

export default UserReport;