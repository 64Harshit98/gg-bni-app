// Small charts for the CRM dashboards: plain HTML and SVG on SELLAR tokens.
// Thin marks, one axis, 2px gaps, a legend for 2+ series, hover tooltips, and a table view on every card.
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Table2, type LucideIcon } from 'lucide-react';
import type { Bucket } from '../../lib/crm/stats';
import { cx } from './ui';

export interface Series { name: string; color: string }

/** Accent colours for dashboard tiles and cards: a solid for icons and edges, a tint for fills. */
export const TONES = {
  blue: { solid: '#155dfc', tint: '#e8efff' },
  cyan: { solid: '#0e7490', tint: '#ddf2f7' },
  violet: { solid: '#7c3aed', tint: '#efe7fd' },
  magenta: { solid: '#c4009a', tint: '#fae3f4' },
  amber: { solid: '#b45309', tint: '#fdf0d5' },
  red: { solid: '#dc2626', tint: '#fbe4e4' },
  emerald: { solid: '#047857', tint: '#daf0e8' },
  green: { solid: '#4d7c0f', tint: '#e8f3da' },
} as const;
export type Tone = keyof typeof TONES;

/** Coloured number tile: icon on a solid square, tinted card, optional trend line. */
export function StatTile({ icon: Icon, label, value, hint, tone, spark, href, alert }: {
  icon: LucideIcon; label: string; value: ReactNode; hint?: string; tone: Tone; spark?: number[]; href?: string;
  /** Shows the hint in red, for overdue and the like. */
  alert?: boolean;
}) {
  const t = TONES[tone];
  const body = (
    <>
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-sm text-white" style={{ background: t.solid }}>
          <Icon size={16} aria-hidden />
        </span>
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-slate-700">{label}</span>
      </div>
      <div className="mt-2 flex items-end justify-between gap-2">
        <span className="text-2xl font-semibold tabular-nums text-slate-900">{value}</span>
        {spark && <Spark values={spark} color={t.solid} label={`${label}, last 14 days`} />}
      </div>
      {hint && <p className={cx('mt-0.5 truncate text-xs', alert ? 'font-semibold text-red-700' : 'text-slate-600')}>{hint}</p>}
    </>
  );
  const cls = 'block min-w-0 rounded-sm border border-t-4 border-line p-3 shadow-card';
  const style = { background: t.tint, borderTopColor: t.solid };
  return href
    ? <Link to={href} style={style} className={cx(cls, 'transition-shadow hover:shadow-float')}>{body}</Link>
    : <div style={style} className={cls}>{body}</div>;
}

export function Legend({ series }: { series: Series[] }) {
  if (series.length < 2) return null;
  return (
    <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600">
      {series.map((s) => (
        <li key={s.name} className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-[2px]" style={{ background: s.color }} aria-hidden />{s.name}
        </li>
      ))}
    </ul>
  );
}

/** Card with a title, an optional legend and a switch to a plain table of the same numbers. */
export function ChartCard({ title, note, series, table, action, className, children, icon: Icon, tone }: {
  title: string; note?: ReactNode; series?: Series[]; action?: ReactNode; className?: string;
  /** Colour edge and icon chip in the header. */
  icon?: LucideIcon; tone?: Tone;
  table?: { head: string[]; rows: (string | number)[][] };
  children: ReactNode;
}) {
  const [asTable, setAsTable] = useState(false);
  return (
    <section aria-label={title} className={cx('min-w-0 rounded-sm border border-line bg-white p-4 shadow-card', tone && 'border-t-4', className)}
      style={tone ? { borderTopColor: TONES[tone].solid } : undefined}>
      <div className="flex items-start gap-2">
        {Icon && tone && (
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-sm" style={{ background: TONES[tone].tint, color: TONES[tone].solid }}>
            <Icon size={16} aria-hidden />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
          {note && <p className="text-xs text-slate-500">{note}</p>}
        </div>
        {action}
        {table && (
          <button type="button" onClick={() => setAsTable((v) => !v)} aria-pressed={asTable} title={asTable ? 'Show chart' : 'Show as table'}
            className={cx('inline-flex h-7 items-center gap-1 rounded-sm px-2 text-xs font-medium', asTable ? 'bg-blue-50 text-blue-700' : 'text-slate-500 hover:bg-sunken')}>
            <Table2 size={13} aria-hidden />Table
          </button>
        )}
      </div>
      {series && !asTable && <div className="mt-2"><Legend series={series} /></div>}
      <div className="mt-3">
        {asTable && table ? (
          <div className="max-h-72 overflow-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-sunken text-left text-slate-600">
                <tr>{table.head.map((h, i) => <th key={h} scope="col" className={cx('px-2 py-1.5 font-semibold', i > 0 && 'text-right')}>{h}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-line">
                {table.rows.map((r, i) => (
                  <tr key={i}>{r.map((c, j) => <td key={j} className={cx('px-2 py-1.5', j > 0 ? 'text-right tabular-nums' : 'text-slate-700')}>{c}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : children}
      </div>
    </section>
  );
}

/** Columns over time; several series stack. Hover or focus a column for its numbers. */
export function Columns({ buckets, series, format = String, height = 140, labelEvery }: {
  buckets: Bucket[]; series: Series[]; format?: (n: number) => string; height?: number; labelEvery?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const totals = buckets.map((b) => b.values.reduce((s, v) => s + v, 0));
  const max = Math.max(1, ...totals);
  const every = labelEvery ?? Math.max(1, Math.ceil(buckets.length / 8));
  return (
    <div className="relative" onMouseLeave={() => setHover(null)}>
      <div className="flex">
        <div className="relative mr-1 w-9 shrink-0 text-right text-[11px] tabular-nums text-slate-500" style={{ height }}>
          <span className="absolute right-0 top-0 -translate-y-1/2">{format(max)}</span>
          <span className="absolute bottom-0 right-0 translate-y-1/2">0</span>
        </div>
        <div className="relative flex flex-1 items-end gap-[2px] border-b border-slate-300" style={{ height }}>
          <div className="pointer-events-none absolute inset-x-0 top-0 border-t border-dashed border-line" aria-hidden />
          {hover !== null && buckets[hover] && (
            <div className="pointer-events-none absolute top-0 z-10 min-w-[120px] rounded-sm border border-line bg-white px-2.5 py-2 text-xs shadow-float"
              style={{ left: `${((hover + 0.5) / buckets.length) * 100}%`, transform: `translateX(${hover > buckets.length / 2 ? 'calc(-100% - 8px)' : '8px'})` }}>
              <p className="font-medium text-slate-900">{buckets[hover]!.label}</p>
              {series.map((s, k) => (
                <p key={s.name} className="mt-0.5 flex items-center gap-1.5 text-slate-600">
                  <span className="h-2 w-2 rounded-[2px]" style={{ background: s.color }} aria-hidden />
                  <span className="flex-1">{s.name}</span><span className="font-semibold tabular-nums text-slate-900">{format(buckets[hover]!.values[k] || 0)}</span>
                </p>
              ))}
              {series.length > 1 && <p className="mt-1 border-t border-line pt-1 text-right font-semibold tabular-nums text-slate-900">{format(totals[hover]!)}</p>}
            </div>
          )}
          {buckets.map((b, i) => (
            <div key={i} tabIndex={0} role="img"
              aria-label={`${b.label}: ${series.map((s, k) => `${s.name} ${format(b.values[k] || 0)}`).join(', ')}`}
              onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
              className="group relative flex h-full flex-1 cursor-default flex-col justify-end outline-none">
              <div className={cx('flex flex-col-reverse overflow-hidden rounded-t-[4px]', hover === i && 'brightness-95')}
                style={{ height: `${(totals[i]! / max) * 100}%` }}>
                {series.map((s, k) => {
                  const v = b.values[k] || 0;
                  if (!v) return null;
                  return <div key={s.name} style={{ height: `${(v / totals[i]!) * 100}%`, background: s.color }} className="w-full border-b-2 border-white first:border-b-0" />;
                })}
              </div>
              <div className="absolute inset-0 group-focus-visible:ring-2 group-focus-visible:ring-blue-600/40" aria-hidden />
            </div>
          ))}
        </div>
      </div>
      <div className="ml-10 mt-1 flex gap-[2px]">
        {buckets.map((b, i) => (
          <span key={i} className="flex-1 truncate text-center text-[10px] text-slate-500">{i % every === 0 || i === buckets.length - 1 ? b.label : ''}</span>
        ))}
      </div>
    </div>
  );
}

export interface BarRow { label: string; value: number; color: string; right?: string; href?: string; hint?: string }

/** Horizontal bars with the label left and the number right. */
export function BarList({ rows, labelWidth = 104 }: { rows: BarRow[]; labelWidth?: number }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="space-y-2">
      {rows.map((r) => (
        <li key={r.label} className="grid items-center gap-3 text-sm" style={{ gridTemplateColumns: `${labelWidth}px 1fr auto` }} title={r.hint}>
          {r.href ? <Link to={r.href} className="truncate text-slate-700 hover:underline">{r.label}</Link> : <span className="truncate text-slate-700">{r.label}</span>}
          <div className="h-3 rounded-sm bg-sunken">
            <div className="h-full rounded-r-[4px]" style={{ width: `${(r.value / max) * 100}%`, minWidth: r.value ? 3 : 0, background: r.color }} />
          </div>
          <span className="min-w-[3rem] text-right text-xs tabular-nums text-slate-600">{r.right ?? <span className="font-semibold text-slate-900">{r.value}</span>}</span>
        </li>
      ))}
    </ul>
  );
}

/** Steps narrowing left to right of the first; shows the share kept from the step before. */
export function Funnel({ steps, color }: { steps: { label: string; value: number }[]; color: string }) {
  const first = Math.max(1, steps[0]?.value || 0);
  return (
    <ol className="space-y-2">
      {steps.map((s, i) => {
        const prev = i ? steps[i - 1]!.value : 0;
        const kept = i && prev ? Math.round((s.value / prev) * 100) : null;
        return (
          <li key={s.label} className="grid grid-cols-[76px_1fr_auto] items-center gap-3 text-sm">
            <span className="truncate text-slate-700">{s.label}</span>
            <div className="h-6 rounded-sm bg-sunken">
              <div className="flex h-full items-center rounded-r-[4px] px-2 text-xs font-semibold tabular-nums text-white"
                style={{ width: `${Math.max(s.value ? 6 : 0, (s.value / first) * 100)}%`, background: color, opacity: 1 - i * 0.14 }}>
                {s.value / first > 0.18 ? s.value : ''}
              </div>
            </div>
            <span className="w-16 text-right text-xs tabular-nums text-slate-600">
              {s.value / first <= 0.18 && <span className="mr-1 font-semibold text-slate-900">{s.value}</span>}
              {kept !== null ? `${kept}%` : ''}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** One bar split into parts, with the parts named and counted underneath. */
export function Split({ parts }: { parts: { label: string; value: number; color: string }[] }) {
  const total = parts.reduce((s, p) => s + p.value, 0);
  if (!total) return <p className="text-sm text-slate-500">Nothing yet.</p>;
  return (
    <div>
      <div className="flex h-3 gap-[2px] overflow-hidden rounded-sm" role="img"
        aria-label={parts.map((p) => `${p.label} ${p.value}`).join(', ')}>
        {parts.filter((p) => p.value).map((p) => (
          <div key={p.label} style={{ width: `${(p.value / total) * 100}%`, background: p.color }} title={`${p.label}: ${p.value}`} />
        ))}
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
        {parts.map((p) => (
          <li key={p.label} className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-[2px]" style={{ background: p.color }} aria-hidden />
            {p.label} <span className="font-semibold tabular-nums text-slate-900">{p.value}</span>
            <span className="tabular-nums">({Math.round((p.value / total) * 100)}%)</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Tiny trend line for a KPI tile. */
export function Spark({ values, color = '#155dfc', label }: { values: number[]; color?: string; label: string }) {
  if (values.length < 2) return null;
  const w = 88;
  const h = 26;
  const max = Math.max(1, ...values);
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * w},${h - 2 - (v / max) * (h - 4)}`).join(' ');
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={label} className="shrink-0 overflow-visible">
      <polyline points={pts} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}
