// Building blocks shared by the partner and Sellar CRM screens.
// SELLAR tokens: bg-canvas, border-line, bg-sunken, shadow-card/float, blue-600, slate inks, rounded-sm.
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle, CheckCircle2, Clock, Flame, Lock, Snowflake, Sun, X, type LucideIcon,
} from 'lucide-react';
import { STAGE_META, TEMP_META, dueState, holdDaysLeft, payDaysLeft, whenText } from '../../lib/crm/format';
import type { BoardStage, Lead, Temperature } from '../../lib/crm/types';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

export const inputCls =
  'w-full h-10 rounded-sm border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-500 outline-none focus-visible:border-blue-600 focus-visible:ring-2 focus-visible:ring-blue-600/20 disabled:bg-sunken disabled:text-slate-500';
export const labelCls = 'mb-1 block text-xs font-medium text-slate-600';

type BtnKind = 'primary' | 'secondary' | 'ghost' | 'danger';
const BTN: Record<BtnKind, string> = {
  primary: 'bg-blue-600 text-white hover:bg-blue-700 border border-blue-600',
  secondary: 'bg-white text-slate-800 border border-slate-300 hover:bg-sunken',
  ghost: 'text-slate-700 hover:bg-sunken border border-transparent',
  danger: 'bg-white text-red-700 border border-red-200 hover:bg-red-50',
};
export const btnCls = (kind: BtnKind = 'secondary', size: 'sm' | 'md' = 'md') => cx(
  'inline-flex touch-manipulation items-center justify-center gap-1.5 rounded-sm font-medium whitespace-nowrap transition-colors [-webkit-tap-highlight-color:transparent] active:translate-y-px motion-reduce:active:translate-y-0',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/40 disabled:opacity-50 disabled:pointer-events-none',
  size === 'sm' ? 'h-8 px-2.5 text-xs' : 'h-10 px-3.5 text-sm',
  BTN[kind],
);

export const Btn = ({ kind = 'secondary', size = 'md', className, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: BtnKind; size?: 'sm' | 'md' }) => (
  <button type="button" {...p} className={cx(btnCls(kind, size), className)} />
);

export const StageChip = ({ stage, className }: { stage: BoardStage; className?: string }) => {
  const m = STAGE_META[stage];
  return (
    <span className={cx('inline-flex h-6 items-center gap-1.5 rounded-sm px-2 text-xs font-medium whitespace-nowrap text-slate-800', className)}
      style={{ background: m.strong }}>
      <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: m.color }} aria-hidden />
      {m.label}
      {m.system && <Lock size={10} className="text-slate-500" aria-hidden />}
    </span>
  );
};

const TEMP_ICON: Record<Temperature, LucideIcon> = { hot: Flame, warm: Sun, cold: Snowflake };
export const TempBadge = ({ t, className }: { t: Temperature; className?: string }) => {
  const Icon = TEMP_ICON[t];
  return (
    <span className={cx('inline-flex h-6 items-center gap-1 rounded-sm px-1.5 text-xs font-medium', TEMP_META[t].pill, className)}>
      <Icon size={13} aria-hidden /> {TEMP_META[t].label}
    </span>
  );
};

/** Hold or pay chip: "9 days", "2 days" (red), "6 days to pay", "Yours". */
export function holdInfo(l: Lead, now = new Date()): { text: string; cls: string; title: string } | null {
  if (l.system?.paidAt) return { text: 'Paid', cls: 'bg-green-100 text-green-800', title: 'Paid shop' };
  const pay = payDaysLeft(l, now);
  if (pay !== null) return { text: `${pay} ${pay === 1 ? 'day' : 'days'} to pay`, cls: 'bg-amber-50 text-amber-800', title: 'Signed up, reserved until they pay' };
  const d = holdDaysLeft(l, now);
  if (d === null) return null;
  return {
    text: `${d} ${d === 1 ? 'day' : 'days'}`,
    cls: d <= 3 ? 'bg-red-50 text-red-700' : 'bg-fuchsia-50 text-fuchsia-800',
    title: `Held for ${l.hold?.agentName || 'partner'} until ${l.hold?.until?.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`,
  };
}

export const HoldChip = ({ lead, className }: { lead: Lead; className?: string }) => {
  const h = holdInfo(lead);
  if (!h) return null;
  return (
    <span title={h.title} className={cx('inline-flex h-6 items-center gap-1 rounded-sm px-2 text-xs font-medium tabular-nums whitespace-nowrap', h.cls, className)}>
      <Lock size={11} aria-hidden /> {h.text}
    </span>
  );
};

/** Ring showing how much of the 15-day hold is left. */
export const HoldRing = ({ lead, size = 44 }: { lead: Lead; size?: number }) => {
  const left = holdDaysLeft(lead);
  if (left === null || !lead.hold?.startedAt || !lead.hold.until) return null;
  const total = Math.max(1, Math.round((lead.hold.until.getTime() - lead.hold.startedAt.getTime()) / 86_400_000));
  const r = size / 2 - 3;
  const c = 2 * Math.PI * r;
  const frac = Math.min(1, left / total);
  const color = left <= 3 ? '#d5000c' : '#c4009a';
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} role="img" aria-label={`${left} of ${total} hold days left`}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#eef2ff" strokeWidth={4} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={4} strokeLinecap="round" strokeDasharray={`${c * frac} ${c}`} />
      </svg>
      <span className="absolute inset-0 flex flex-col items-center justify-center leading-none">
        <span className="text-sm font-semibold tabular-nums text-slate-900">{left}</span>
        <span className="text-[9px] text-slate-500">days</span>
      </span>
    </div>
  );
};

export const NextStep = ({ lead, className }: { lead: Lead; className?: string }) => {
  if (!lead.followUpAt) return <span className={cx('text-xs text-slate-500', className)}>No next step</span>;
  const due = dueState(lead);
  const late = due === 'overdue';
  return (
    <span className={cx('inline-flex min-w-0 items-center gap-1 text-xs tabular-nums', late ? 'text-red-700 font-medium' : 'text-slate-600', className)}>
      {late ? <AlertTriangle size={12} className="shrink-0" aria-hidden /> : <Clock size={12} className="shrink-0" aria-hidden />}
      <span className="truncate">{lead.nextStep || 'Follow up'}, {whenText(lead.followUpAt)}{late ? ', overdue' : ''}</span>
    </span>
  );
};

const AVATAR = ['bg-teal-700', 'bg-violet-600', 'bg-amber-700', 'bg-blue-600', 'bg-fuchsia-700'];
export const Avatar = ({ name, size = 24 }: { name: string; size?: number }) => {
  const i = [...name].reduce((s, ch) => s + ch.charCodeAt(0), 0) % AVATAR.length;
  const ini = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?';
  return (
    <span title={name} className={cx('inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white', AVATAR[i])}
      style={{ width: size, height: size, fontSize: size * 0.42 }}>{ini}</span>
  );
};

// ─── Panels and dialogs ───────────────────────────────────────

// Open modals, innermost last: only the top one answers Esc and Tab.
const modalStack: object[] = [];
const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

/**
 * Focus handling for a modal: moves focus in (keeps an autoFocus field's focus),
 * keeps Tab inside, closes on Esc, and gives focus back to the opener on close.
 * A key event an inner control already handled (defaultPrevented) is left alone.
 */
export function useModal<T extends HTMLElement>(open: boolean, onClose: () => void) {
  const ref = useRef<T>(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useEffect(() => {
    if (!open) return;
    const me = {};
    modalStack.push(me);
    const box = ref.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (box && !box.contains(document.activeElement)) box.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || modalStack[modalStack.length - 1] !== me || !box) return;
      if (e.key === 'Escape') { e.preventDefault(); close.current(); return; }
      if (e.key !== 'Tab') return;
      const items = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);
      if (!items.length) { e.preventDefault(); box.focus(); return; }
      const first = items[0], last = items[items.length - 1], cur = document.activeElement;
      if (!box.contains(cur)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && (cur === first || cur === box)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && cur === last) { e.preventDefault(); first.focus(); }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      modalStack.splice(modalStack.indexOf(me), 1);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open]);
  return ref;
}

/** Menus and popovers: close on Esc or a press outside `ref`. */
export function useDismiss(ref: React.RefObject<HTMLElement | null>, open: boolean, onClose: () => void) {
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) close.current(); };
    // On document, so it runs before a modal's window listener and stops that panel closing too.
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); close.current(); } };
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key); };
  }, [open, ref]);
}

/** Desktop: panel on the right. Phone: bottom sheet. */
export const SidePanel = ({ open, onClose, label, children, width = 436 }: {
  open: boolean; onClose: () => void; label: string; children: ReactNode; width?: number;
}) => {
  const ref = useModal<HTMLElement>(open, onClose);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[8500]" role="dialog" aria-modal="true" aria-label={label}>
      <div className="absolute inset-0 bg-slate-950/40 md:bg-slate-950/15" onClick={onClose} />
      <aside ref={ref} tabIndex={-1} style={{ ['--w' as string]: `${width}px` }}
        className="absolute inset-x-0 bottom-0 flex max-h-[92dvh] flex-col overflow-hidden rounded-t-sm bg-white pb-[env(safe-area-inset-bottom)] shadow-float outline-none overscroll-contain md:inset-y-0 md:left-auto md:right-0 md:max-h-none md:w-[var(--w)] md:rounded-none md:border-l md:border-line md:pb-0">
        <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-slate-300 md:hidden" />
        {children}
      </aside>
    </div>
  );
};

/** Bottom sheet on phones, centred dialog on desktop. */
export const Dialog = ({ open, onClose, title, children, footer, wide }: {
  open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean;
}) => {
  const ref = useModal<HTMLDivElement>(open, onClose);
  const titleId = useId();
  if (!open) return null;
  // Portalled to <body>: a dialog opened from a hidden tab or a clipped container still shows.
  return createPortal(
    <div className="fixed inset-0 z-[9000] flex items-end justify-center md:items-center" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <div className="absolute inset-0 bg-slate-950/40" onClick={onClose} />
      <div ref={ref} tabIndex={-1} className={cx('relative flex max-h-[92dvh] w-full flex-col rounded-t-sm bg-white shadow-float outline-none md:rounded-sm', !footer && 'pb-[env(safe-area-inset-bottom)] md:pb-0', wide ? 'md:max-w-2xl' : 'md:max-w-md')}>
        <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-slate-300 md:hidden" />
        <header className="flex items-center gap-2 border-b border-line px-5 py-3.5">
          <h2 id={titleId} className="flex-1 text-base font-semibold text-slate-900">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-sm p-2.5 text-slate-500 hover:bg-sunken md:p-1.5"><X size={18} /></button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">{children}</div>
        {footer && <footer className="flex justify-end gap-2 border-t border-line px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
};

/** Confirm for destructive actions, with an optional required reason. */
export const ConfirmDialog = ({ open, onClose, title, body, confirmLabel, reasonLabel, reasonPlaceholder, onConfirm }: {
  open: boolean; onClose: () => void; title: string; body: ReactNode; confirmLabel: string;
  reasonLabel?: string; reasonPlaceholder?: string; onConfirm: (reason: string) => Promise<void>;
}) => {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => { if (open) { setReason(''); setErr(''); setBusy(false); } }, [open]);
  const go = async () => {
    if (reasonLabel && !reason.trim()) { setErr('Say why, so the team knows later.'); return; }
    setBusy(true); setErr('');
    try { await onConfirm(reason.trim()); onClose(); } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <Dialog open={open} onClose={onClose} title={title} footer={<>
      <Btn onClick={onClose}>Cancel</Btn>
      <Btn kind="danger" onClick={go} disabled={busy}>{busy ? 'Working…' : confirmLabel}</Btn>
    </>}>
      <div className="space-y-3 text-sm text-slate-700">
        {body}
        {reasonLabel && (
          <div>
            <label htmlFor="crm-reason" className={labelCls}>{reasonLabel}</label>
            <input id="crm-reason" name="reason" autoComplete="off" className={inputCls} value={reason}
              placeholder={reasonPlaceholder} onChange={(e) => setReason(e.target.value)} autoFocus />
          </div>
        )}
        {err && <p role="alert" className="text-sm text-red-700">{err}</p>}
      </div>
    </Dialog>
  );
};

// ─── Toast ────────────────────────────────────────────────────

export function useToast() {
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null);
  const t = useRef<number>(0);
  const show = useCallback((text: string, tone: 'ok' | 'err' = 'ok') => {
    window.clearTimeout(t.current);
    setToast({ text, tone });
    t.current = window.setTimeout(() => setToast(null), 3500);
  }, []);
  const node = toast ? (
    <div role="status" aria-live="polite" className="fixed bottom-[calc(5rem+env(safe-area-inset-bottom))] left-1/2 z-[9500] -translate-x-1/2 md:bottom-6">
      <div className={cx('flex items-center gap-2 rounded-sm px-4 py-2.5 text-sm text-white shadow-float', toast.tone === 'ok' ? 'bg-slate-900' : 'bg-red-700')}>
        {toast.tone === 'ok' ? <CheckCircle2 size={16} aria-hidden /> : <AlertTriangle size={16} aria-hidden />}
        {toast.text}
      </div>
    </div>
  ) : null;
  return { show, node };
}

// ─── States ───────────────────────────────────────────────────

export const EmptyState = ({ icon: Icon, title, body, action }: { icon: LucideIcon; title: string; body: string; action?: ReactNode }) => (
  <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
    <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-sm bg-sunken text-blue-600"><Icon size={22} aria-hidden /></span>
    <p className="text-sm font-semibold text-slate-900">{title}</p>
    <p className="mt-1 max-w-sm text-sm text-slate-500">{body}</p>
    {action && <div className="mt-4">{action}</div>}
  </div>
);

export const ErrorState = ({ text, onRetry }: { text: string; onRetry?: () => void }) => (
  <div role="alert" className="m-4 flex items-start gap-3 rounded-sm border border-red-200 bg-red-50 p-4 text-sm text-red-800">
    <AlertTriangle size={18} className="mt-0.5 shrink-0" aria-hidden />
    <p className="flex-1">{text}</p>
    {onRetry && <Btn size="sm" onClick={onRetry}>Try again</Btn>}
  </div>
);

export const SkeletonRows = ({ rows = 6 }: { rows?: number }) => (
  <div className="space-y-2 p-4" aria-busy="true" aria-label="Loading">
    {Array.from({ length: rows }, (_, i) => (
      <div key={i} className="flex animate-pulse motion-reduce:animate-none items-center gap-3 rounded-sm border border-line bg-white p-3">
        <div className="h-8 w-8 rounded-full bg-sunken" />
        <div className="flex-1 space-y-2"><div className="h-3 w-1/3 rounded-sm bg-sunken" /><div className="h-3 w-1/2 rounded-sm bg-sunken" /></div>
        <div className="h-6 w-16 rounded-sm bg-sunken" />
      </div>
    ))}
  </div>
);

export const Segmented = <T extends string>({ value, options, onChange, label }: {
  value: T; options: { key: T; label: string; icon?: LucideIcon }[]; onChange: (v: T) => void; label: string;
}) => (
  <div role="group" aria-label={label} className="inline-flex rounded-sm border border-slate-300 bg-white p-0.5">
    {options.map((o) => (
      <button key={o.key} type="button" aria-pressed={value === o.key} onClick={() => onChange(o.key)}
        className={cx('inline-flex h-8 items-center gap-1.5 rounded-sm px-2.5 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/40',
          value === o.key ? 'bg-blue-50 text-blue-700' : 'text-slate-600 hover:bg-sunken')}>
        {o.icon && <o.icon size={14} aria-hidden />}{o.label}
      </button>
    ))}
  </div>
);
