import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import {
  Alert, Btn, Card, CardTitle, EmptyRow, PageHeader, PageShell, RangeTabs, SearchBox, StatCard, inputCls,
} from './superAdmin/ui';
import { downloadCsv, fmtDateTime, loadCompanies, rangeFor, type RangeKey } from './superAdmin/data';
import {
  DEFAULT_RATES, PLATFORM_COMPANY, addDaysKey, clearUsageCache, dayKey, loadUsage, pacificDate, splitSource, topKey, usageCost,
  type CompanyUsage, type DayBasis, type UsageCounts, type UsageLoad, type UsageRates,
} from './superAdmin/usage';

const HOURS = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0'));

// "storefront /catalogue › items"; falls back to the collection for days
// recorded before the per-screen breakdown existed.
const topSourceLabel = (u: CompanyUsage): string => {
  const k = topKey(u.bySource);
  if (k) {
    const { screen, collection } = splitSource(k);
    return `${screen} › ${collection}`;
  }
  return topKey(u.byCollection) ?? '—';
};

// Per-company Firestore reads / writes / deletes, as counted by the app
// (src/lib/firestoreMeter). Counts reach Firestore about every 10 minutes
// and whenever a tab is hidden, so "Today" lags slightly behind real time.

const RANGES: RangeKey[] = ['today', '7d', '30d', 'custom'];
const RATES_KEY = 'superAdminUsageRates';

type SortKey = 'name' | 'r' | 'w' | 'd' | 'cost';

const fmtN = (n: number) => Math.round(n).toLocaleString('en-IN');
const fmtRs = (n: number) =>
  `₹${n.toLocaleString('en-IN', { minimumFractionDigits: n < 100 ? 2 : 0, maximumFractionDigits: n < 100 ? 2 : 0 })}`;

const loadRates = (): UsageRates => {
  try {
    const raw = localStorage.getItem(RATES_KEY);
    if (raw) return { ...DEFAULT_RATES, ...JSON.parse(raw) };
  } catch { /* storage blocked — use defaults */ }
  return DEFAULT_RATES;
};

const saveRates = (r: UsageRates) => {
  try { localStorage.setItem(RATES_KEY, JSON.stringify(r)); } catch { /* ignore */ }
};

const indexLinkFrom = (err: unknown): string | null => {
  const msg = (err as { message?: string })?.message || '';
  return msg.match(/https:\/\/console\.firebase\.google\.com\S+/)?.[0] ?? null;
};

interface Row extends CompanyUsage {
  name: string;
  cost: number;
}

const SuperAdminUsage: React.FC = () => {
  const [range, setRange] = useState<RangeKey>('today');
  const [custom, setCustom] = useState(() => {
    const today = dayKey(new Date());
    return { from: today, to: today };
  });
  const [usage, setUsage] = useState<CompanyUsage[]>([]);
  const [loadInfo, setLoadInfo] = useState<Omit<UsageLoad, 'rows'> | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ text: string; link: string | null } | null>(null);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'r', desc: true });
  const [expanded, setExpanded] = useState<string | null>(null);
  const [rates, setRates] = useState<UsageRates>(loadRates);
  const [showRates, setShowRates] = useState(false);
  // 'pacific' = the Firebase console's day (midnight Pacific = 1:30 pm IST).
  const [basis, setBasis] = useState<DayBasis>('ist');
  // A bar picked in the all-companies hour chart: rank shops by that hour.
  const [pickedHour, setPickedHour] = useState<string | null>(null);

  const { fromDay, toDay } = useMemo(() => {
    if (basis === 'pacific') {
      const today = pacificDate(new Date());
      if (range === 'custom') return { fromDay: custom.from || today, toDay: custom.to || today };
      const back = range === '7d' ? 6 : range === '30d' ? 29 : 0;
      return { fromDay: addDaysKey(today, -back), toDay: today };
    }
    const r = rangeFor(range, custom);
    return { fromDay: dayKey(new Date(r.start)), toDay: dayKey(new Date(r.end)) };
  }, [range, custom, basis]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [{ rows: u, ...info }, companies] = await Promise.all([
        loadUsage(fromDay, toDay, basis),
        loadCompanies().catch(() => []),
      ]);
      setUsage(u);
      setLoadInfo(info);
      setNames(Object.fromEntries(companies.map(c => [c.id, c.name])));
    } catch (err) {
      console.error('Usage load failed:', err);
      const link = indexLinkFrom(err);
      setError({
        text: link
          ? 'Firestore needs a one-time index on usage.day before this page can load. Open the link, click Save, and refresh in a few minutes.'
          : `Could not load usage: ${(err as Error)?.message || err}`,
        link,
      });
      setUsage([]);
      setLoadInfo(null);
    } finally {
      setLoading(false);
    }
  }, [fromDay, toDay, basis]);

  useEffect(() => { load(); }, [load]);

  const updateRate = (key: keyof UsageRates, value: string) => {
    const next = { ...rates, [key]: Math.max(0, Number(value) || 0) };
    setRates(next);
    saveRates(next);
  };

  const rows: Row[] = useMemo(() => usage.map(u => ({
    ...u,
    name: u.companyId === PLATFORM_COMPANY
      ? 'Platform (super admins & partners)'
      : names[u.companyId] || 'Unknown company',
    cost: usageCost(u.total, rates),
  })), [usage, names, rates]);

  const totals = useMemo(() => {
    const t: UsageCounts = { r: 0, w: 0, d: 0 };
    let last: Date | null = null;
    for (const r of rows) {
      t.r += r.total.r; t.w += r.total.w; t.d += r.total.d;
      if (r.updatedAt && (!last || r.updatedAt > last)) last = r.updatedAt;
    }
    return { ...t, cost: usageCost(t, rates), last };
  }, [rows, rates]);

  // All companies, hour of day (IST, or Pacific in the Firebase view).
  const hourly = useMemo(() => HOURS.map(h => {
    const c: UsageCounts = { r: 0, w: 0, d: 0 };
    const top: { name: string; r: number }[] = [];
    for (const row of rows) {
      const x = row.byHour[h];
      if (!x) continue;
      c.r += x.r; c.w += x.w; c.d += x.d;
      if (x.r) top.push({ name: row.name, r: x.r });
    }
    top.sort((a, b) => b.r - a.r);
    return { h, c, top: top.slice(0, 3) };
  }), [rows]);
  const maxHourly = Math.max(1, ...hourly.map(x => x.c.r));
  const hourZone = basis === 'pacific' ? 'Pacific time' : 'IST';

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q
      ? rows.filter(r => r.name.toLowerCase().includes(q) || r.companyId.toLowerCase().includes(q))
      : rows.slice();
    if (pickedHour) {
      return list.sort((a, b) => (b.byHour[pickedHour]?.r ?? 0) - (a.byHour[pickedHour]?.r ?? 0));
    }
    const val = (r: Row) =>
      sort.key === 'name' ? r.name.toLowerCase()
        : sort.key === 'cost' ? r.cost
          : r.total[sort.key];
    list.sort((a, b) => {
      const x = val(a), y = val(b);
      const c = x < y ? -1 : x > y ? 1 : 0;
      return sort.desc ? -c : c;
    });
    return list;
  }, [rows, search, sort, pickedHour]);

  const requestSort = (key: SortKey) => {
    setPickedHour(null);
    setSort(s => (s.key === key ? { key, desc: !s.desc } : { key, desc: key !== 'name' }));
  };

  const sortMark = (key: SortKey) => (sort.key === key ? (sort.desc ? ' ↓' : ' ↑') : '');

  const exportCsv = () => downloadCsv(
    `firestore-usage_${fromDay}_${toDay}.csv`,
    ['Company', 'Company ID', 'Reads', 'Writes', 'Deletes', 'Est. cost (₹)', 'Share of reads %', 'Top collection', 'Top source'],
    visible.map(r => [
      r.name, r.companyId, r.total.r, r.total.w, r.total.d, r.cost.toFixed(2),
      totals.r ? ((r.total.r / totals.r) * 100).toFixed(1) : '0', topKey(r.byCollection) ?? '', topSourceLabel(r),
    ]),
  );

  const th = 'px-4 py-3 font-semibold cursor-pointer hover:bg-gray-100 whitespace-nowrap';

  return (
    <PageShell wide>
      <PageHeader
        title="Firestore Usage"
        subtitle="Reads, writes and deletes per company, counted by the app. Updates about every 10 minutes."
        actions={(
          <>
            <div className="flex bg-white border border-gray-200 rounded-lg p-1" role="group" aria-label="Day starts at">
              {([['ist', 'IST day'], ['pacific', 'Firebase day']] as const).map(([k, label]) => (
                <button
                  key={k}
                  onClick={() => { setBasis(k); setPickedHour(null); }}
                  title={k === 'pacific' ? 'Same day as the Firebase console: starts at midnight Pacific (1:30 pm IST)' : 'Midnight to midnight IST'}
                  className={`px-3 py-1.5 text-sm font-semibold rounded-md whitespace-nowrap ${basis === k ? 'bg-gray-900 text-white' : 'text-gray-700 hover:bg-gray-50'}`}
                >
                  {label}
                </button>
              ))}
            </div>
            <RangeTabs value={range} options={RANGES} onChange={setRange} custom={custom} onCustomChange={setCustom} />
            <Btn onClick={load} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</Btn>
            <Btn onClick={exportCsv} disabled={visible.length === 0}>Export CSV</Btn>
          </>
        )}
      />

      {basis === 'pacific' && (
        <Alert tone="purple">
          Showing Firebase's day: {fromDay === toDay ? fromDay : `${fromDay} → ${toDay}`} from midnight Pacific
          (1:30 pm IST), the same window as the Firebase console's usage page. Totals and hours are exact;
          the collection and screen breakdowns cover the whole IST days around it.
          {!!loadInfo?.missingUtcDocs && (
            <> {loadInfo.missingUtcDocs} company-day{loadInfo.missingUtcDocs === 1 ? ' was' : 's were'} recorded
              before hourly UTC data existed and {loadInfo.missingUtcDocs === 1 ? 'is' : 'are'} left out.</>
          )}
        </Alert>
      )}

      {error && (
        <Alert
          tone={error.link ? 'amber' : 'red'}
          action={error.link && (
            <a href={error.link} target="_blank" rel="noreferrer"
              className="px-3 py-1.5 text-sm font-semibold rounded-lg whitespace-nowrap text-white bg-blue-600 hover:bg-blue-700">
              Create index
            </a>
          )}
        >
          {error.text}
        </Alert>
      )}

      <section className="grid grid-cols-2 lg:grid-cols-5 gap-3 mb-4">
        <StatCard dot="bg-blue-600" label="Reads" value={fmtN(totals.r)} />
        <StatCard dot="bg-emerald-500" label="Writes" value={fmtN(totals.w)} />
        <StatCard dot="bg-red-400" label="Deletes" value={fmtN(totals.d)} />
        <StatCard
          dot="bg-amber-500"
          label="Est. cost"
          value={fmtRs(totals.cost)}
          info="Counts × the rates below. The free daily quota is not subtracted."
          sub={<button className="text-blue-600 hover:underline" onClick={() => setShowRates(s => !s)}>{showRates ? 'Hide rates' : 'Edit rates'}</button>}
        />
        <StatCard
          dot="bg-gray-400"
          label="Companies"
          value={fmtN(rows.length)}
          sub={totals.last ? `Last update ${fmtDateTime(totals.last)}` : undefined}
        />
      </section>

      <Card className="p-4 mb-4">
        <CardTitle
          title="Reads by hour — all companies"
          sub={`${hourZone}. Click a bar to rank the companies by that hour's reads.`}
          right={pickedHour && (
            <Btn size="sm" onClick={() => setPickedHour(null)}>Clear {pickedHour}:00</Btn>
          )}
        />
        <div className="flex items-end gap-[3px] h-32">
          {hourly.map(({ h, c, top }) => {
            const picked = pickedHour === h;
            return (
              <button
                key={h}
                onClick={() => setPickedHour(picked ? null : h)}
                className="group flex-1 h-full flex items-end rounded-t focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                aria-label={`${h}:00, ${fmtN(c.r)} reads`}
                aria-pressed={picked}
                title={`${h}:00 — ${fmtN(c.r)} reads, ${fmtN(c.w)} writes${top.length ? `\n${top.map(t => `${t.name}: ${fmtN(t.r)}`).join('\n')}` : ''}`}
              >
                <div
                  className={`w-full rounded-t transition-colors ${picked ? 'bg-amber-500' : 'bg-blue-500 group-hover:bg-blue-600'}`}
                  style={{ height: `${(c.r / maxHourly) * 100}%`, minHeight: c.r ? 2 : 0 }}
                />
              </button>
            );
          })}
        </div>
        <div className="flex justify-between text-[10px] text-gray-400 mt-1">
          <span>00</span><span>06</span><span>12</span><span>18</span><span>23</span>
        </div>
      </Card>

      {showRates && (
        <Card className="p-4 mb-4">
          <CardTitle
            title="Cost rates"
            sub="₹ per 1 lakh operations. The starting values are Firestore's standard list prices — set them to the asia-south2 prices from Cloud Billing → Pricing (Firestore SKUs). Saved in this browser."
          />
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {([['read', 'Reads'], ['write', 'Writes'], ['del', 'Deletes']] as const).map(([k, label]) => (
              <label key={k} className="block">
                <span className="block text-sm font-semibold text-gray-800 mb-1">{label} (₹ / lakh)</span>
                <input type="number" min={0} step="0.01" value={rates[k]} onChange={e => updateRate(k, e.target.value)} className={inputCls} />
              </label>
            ))}
          </div>
          <div className="mt-3">
            <Btn size="sm" onClick={() => { setRates(DEFAULT_RATES); saveRates(DEFAULT_RATES); }}>Reset to defaults</Btn>
          </div>
        </Card>
      )}

      <Card className="overflow-hidden">
        <div className="px-4 py-3 border-b border-gray-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <h2 className="text-lg font-medium text-gray-900">
            By company
            <span className="ml-2 text-sm text-gray-400">{visible.length !== rows.length ? `${visible.length} of ${rows.length}` : rows.length}</span>
          </h2>
          <SearchBox value={search} onChange={setSearch} placeholder="Search company or ID…" className="w-full sm:w-72" />
        </div>

        {/* Desktop table */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-gray-50 text-gray-500 text-xs uppercase tracking-wider border-b border-gray-200 select-none">
                <th className={th} onClick={() => requestSort('name')}>Company{sortMark('name')}</th>
                <th className={`${th} text-right`} onClick={() => requestSort('r')}>Reads{sortMark('r')}</th>
                <th className={`${th} text-right`} onClick={() => requestSort('w')}>Writes{sortMark('w')}</th>
                <th className={`${th} text-right`} onClick={() => requestSort('d')}>Deletes{sortMark('d')}</th>
                <th className={`${th} text-right`} onClick={() => requestSort('cost')}>Est. cost{sortMark('cost')}</th>
                {pickedHour && <th className="px-4 py-3 font-semibold text-right whitespace-nowrap text-amber-700">At {pickedHour}:00 ↓</th>}
                <th className="px-4 py-3 font-semibold">Share of reads</th>
                <th className="px-4 py-3 font-semibold">Top source</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-sm">
              {visible.map(r => {
                const open = expanded === r.companyId;
                const share = totals.r ? (r.total.r / totals.r) * 100 : 0;
                return (
                  <React.Fragment key={r.companyId}>
                    <tr className={`cursor-pointer hover:bg-gray-50 ${open ? 'bg-blue-50/40' : ''}`} onClick={() => setExpanded(open ? null : r.companyId)}>
                      <td className="px-4 py-3">
                        <div className="flex items-start gap-1.5">
                          {open ? <ChevronDown className="w-4 h-4 mt-0.5 text-gray-400 shrink-0" /> : <ChevronRight className="w-4 h-4 mt-0.5 text-gray-400 shrink-0" />}
                          <div className="min-w-0">
                            <div className="font-semibold text-gray-900">{r.name}</div>
                            <div className="text-[11px] text-gray-400 font-mono">{r.companyId}</div>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right font-semibold tabular-nums">{fmtN(r.total.r)}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{fmtN(r.total.w)}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{fmtN(r.total.d)}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{fmtRs(r.cost)}</td>
                      {pickedHour && (
                        <td className="px-4 py-3 text-right tabular-nums font-semibold text-amber-700">{fmtN(r.byHour[pickedHour]?.r ?? 0)}</td>
                      )}
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 w-24 rounded-full bg-gray-100 overflow-hidden">
                            <div className="h-full bg-blue-600" style={{ width: `${share}%` }} />
                          </div>
                          <span className="text-xs text-gray-500 tabular-nums">{share.toFixed(1)}%</span>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-gray-600 font-mono text-xs">{topSourceLabel(r)}</td>
                    </tr>
                    {open && (
                      <tr>
                        <td colSpan={pickedHour ? 8 : 7} className="px-4 py-4 bg-gray-50/60">
                          <UsageDetail row={r} hourZone={hourZone} />
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Mobile cards */}
        <div className="md:hidden divide-y divide-gray-100">
          {visible.map(r => {
            const open = expanded === r.companyId;
            return (
              <div key={r.companyId} className="px-4 py-3">
                <button className="w-full text-left" onClick={() => setExpanded(open ? null : r.companyId)}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-gray-900 truncate">{r.name}</div>
                      <div className="text-[11px] text-gray-400 font-mono truncate">{r.companyId}</div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="font-semibold tabular-nums">{fmtN(r.total.r)} <span className="text-xs font-normal text-gray-500">reads</span></div>
                      <div className="text-xs text-gray-500 tabular-nums">{fmtN(r.total.w)} writes · {fmtRs(r.cost)}</div>
                    </div>
                  </div>
                </button>
                {open && <div className="mt-3"><UsageDetail row={r} hourZone={hourZone} /></div>}
              </div>
            );
          })}
        </div>

        {!loading && visible.length === 0 && !error && (
          <EmptyRow>
            {rows.length === 0
              ? 'No usage recorded for this range yet. Counts appear once the updated app is deployed and used.'
              : 'No companies match your search.'}
          </EmptyRow>
        )}
        {loading && rows.length === 0 && <EmptyRow>Loading usage…</EmptyRow>}

        {loadInfo && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs text-gray-500 border-t border-gray-100">
            <span>
              {loadInfo.cachedDays} day{loadInfo.cachedDays === 1 ? '' : 's'} from this device
              {' · '}
              {loadInfo.fetchedDays} day{loadInfo.fetchedDays === 1 ? '' : 's'} from Firestore ({fmtN(loadInfo.docsRead)} reads)
              <span className="hidden sm:inline"> · today and yesterday are always re-read, older days are kept on this device</span>
            </span>
            <button
              className="font-semibold text-blue-600 hover:underline"
              onClick={async () => { await clearUsageCache(); load(); }}
              disabled={loading}
            >
              Clear saved data &amp; reload
            </button>
          </div>
        )}
      </Card>
    </PageShell>
  );
};

// Expanded row: which collections and which hours the counts came from.
const UsageDetail: React.FC<{ row: Row; hourZone: string }> = ({ row, hourZone }) => {
  const collections = Object.entries(row.byCollection)
    .sort(([, a], [, b]) => b.r - a.r || (b.w + b.d) - (a.w + a.d));
  const hours = Array.from({ length: 24 }, (_, h) => {
    const key = String(h).padStart(2, '0');
    return { key, c: row.byHour[key] ?? { r: 0, w: 0, d: 0 } };
  });
  const maxHour = Math.max(1, ...hours.map(h => h.c.r));
  const days = Object.entries(row.byDay).sort(([a], [b]) => b.localeCompare(a));
  const sources = Object.entries(row.bySource)
    .map(([key, c]) => ({ ...splitSource(key), c }))
    .sort((a, b) => b.c.r - a.c.r || (b.c.w + b.c.d) - (a.c.w + a.c.d));
  const maxSource = Math.max(1, ...sources.map(s => s.c.r));

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="lg:col-span-2 bg-white border border-gray-200 rounded-lg overflow-hidden">
        <div className="px-3 py-2 border-b border-gray-100">
          <p className="text-xs font-bold uppercase tracking-wider text-gray-500">By screen</p>
          <p className="text-[11px] text-gray-400 mt-0.5">
            Which screen made the reads. "live X" is a live listener opened on screen X — it keeps reading changes while the app stays open.
            "storefront" is customers on the shop's catalogue.
          </p>
        </div>
        {sources.length === 0 ? (
          <p className="px-3 py-4 text-sm text-gray-400">No per-screen data for this range yet — it is recorded from the latest app version on.</p>
        ) : (
          <div className="max-h-80 overflow-y-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-white">
                <tr className="text-xs text-gray-500">
                  <th className="px-3 py-1.5 text-left font-semibold">Screen</th>
                  <th className="px-3 py-1.5 text-left font-semibold">Collection</th>
                  <th className="px-3 py-1.5 text-right font-semibold">Reads</th>
                  <th className="px-3 py-1.5 text-right font-semibold hidden sm:table-cell">Writes</th>
                  <th className="px-3 py-1.5 text-right font-semibold hidden sm:table-cell">Deletes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {sources.map(s => (
                  <tr key={`${s.screen}|${s.collection}`}>
                    <td className="px-3 py-1.5 text-gray-800 break-all">
                      {s.screen.startsWith('storefront') && <span className="inline-block w-1.5 h-1.5 rounded-full bg-violet-500 mr-1.5 align-middle" />}
                      {s.screen.startsWith('live ') && <span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-500 mr-1.5 align-middle" />}
                      {s.screen}
                    </td>
                    <td className="px-3 py-1.5 font-mono text-xs text-gray-600 break-all">{s.collection}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">
                      <div className="flex items-center justify-end gap-2">
                        <div className="hidden md:block h-1.5 w-20 rounded-full bg-gray-100 overflow-hidden">
                          <div className="h-full bg-blue-500" style={{ width: `${(s.c.r / maxSource) * 100}%` }} />
                        </div>
                        {fmtN(s.c.r)}
                      </div>
                    </td>
                    <td className="px-3 py-1.5 text-right tabular-nums hidden sm:table-cell">{fmtN(s.c.w)}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums hidden sm:table-cell">{fmtN(s.c.d)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="bg-white border border-gray-200 rounded-lg overflow-hidden">
        <p className="px-3 py-2 text-xs font-bold uppercase tracking-wider text-gray-500 border-b border-gray-100">By collection</p>
        <div className="max-h-72 overflow-y-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-white">
              <tr className="text-xs text-gray-500">
                <th className="px-3 py-1.5 text-left font-semibold">Collection</th>
                <th className="px-3 py-1.5 text-right font-semibold">Reads</th>
                <th className="px-3 py-1.5 text-right font-semibold">Writes</th>
                <th className="px-3 py-1.5 text-right font-semibold">Deletes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {collections.map(([name, c]) => (
                <tr key={name}>
                  <td className="px-3 py-1.5 font-mono text-xs text-gray-700 break-all">{name}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{fmtN(c.r)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{fmtN(c.w)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{fmtN(c.d)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="space-y-4">
        <div className="bg-white border border-gray-200 rounded-lg p-3">
          <p className="text-xs font-bold uppercase tracking-wider text-gray-500 mb-2">Reads by hour of day <span className="normal-case font-normal">({hourZone})</span></p>
          <div className="flex items-end gap-[2px] h-24">
            {hours.map(({ key, c }) => (
              <div key={key} className="flex-1 h-full flex items-end" title={`${key}:00 — ${fmtN(c.r)} reads, ${fmtN(c.w)} writes`}>
                <div className="w-full rounded-t bg-blue-500" style={{ height: `${(c.r / maxHour) * 100}%`, minHeight: c.r ? 2 : 0 }} />
              </div>
            ))}
          </div>
          <div className="flex justify-between text-[10px] text-gray-400 mt-1">
            <span>00</span><span>06</span><span>12</span><span>18</span><span>23</span>
          </div>
        </div>

        {days.length > 1 && (
          <div className="bg-white border border-gray-200 rounded-lg overflow-hidden">
            <p className="px-3 py-2 text-xs font-bold uppercase tracking-wider text-gray-500 border-b border-gray-100">By day</p>
            <div className="max-h-48 overflow-y-auto">
              <table className="w-full text-sm">
                <tbody className="divide-y divide-gray-50">
                  {days.map(([day, c]) => (
                    <tr key={day}>
                      <td className="px-3 py-1.5 text-gray-700">{day}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{fmtN(c.r)} <span className="text-gray-400 text-xs">r</span></td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{fmtN(c.w)} <span className="text-gray-400 text-xs">w</span></td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{fmtN(c.d)} <span className="text-gray-400 text-xs">d</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default SuperAdminUsage;
