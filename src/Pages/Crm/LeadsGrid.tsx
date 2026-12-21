// Leads grid, Excel style: row numbers, frozen Lead column, a cell cursor with a
// cell bar above (like Excel's formula bar), sortable headers, hideable columns,
// conditional fills and a sticky totals footer.
//
// Editing works like a spreadsheet: type on a cell to replace it, Enter or F2 to
// edit, Delete to clear, Ctrl+V to paste down a column, Ctrl+Z / Ctrl+Y to undo and
// redo. Changes show at once and are saved in the background; a failed save puts
// the cell back and says why. The rules for each column live in lib/crm/gridEdit.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowDown, ArrowUp, ChevronDown, Columns3, Lock, Redo2, Undo2 } from 'lucide-react';
import { crmApi } from '../../lib/crm/api';
import {
  MET_AT_LABEL, OWNER_COLOR, PLAN_META, SOURCE_LABEL, STAGE_META, TEMP_META, agoText, boardStage, dueState,
  holdDaysLeft, isOpen, money, phoneDisplay, whenText,
} from '../../lib/crm/format';
import { EDIT, applyPatch, beforeOf, pasteValues, realChanges, undoable, type Choice, type Patch } from '../../lib/crm/gridEdit';
import type { Lead } from '../../lib/crm/types';
import { holdInfo, TempBadge, cx, useDismiss } from './ui';

type Toast = (text: string, tone?: 'ok' | 'err') => void;

export interface Col {
  key: string;
  label: string;
  width: number;
  /** Plain text: the cell bar, copy and sort use it. */
  text: (l: Lead) => string;
  render?: (l: Lead) => ReactNode;
  sort?: (l: Lead) => number | string;
  align?: 'right';
  /** Why the cell can't be edited for this lead, or null if it can. */
  lockWhy?: (l: Lead) => string | null;
  fill?: (l: Lead) => string | undefined;
}

const sysLock = (l: Lead) => (l.system?.signedUpAt ? 'Sellar sets the stage once the shop signs up' : null);

export const COLS: Record<string, Col> = {
  person: { key: 'person', label: "Owner's name", width: 150, text: (l) => l.name, sort: (l) => l.name.toLowerCase() || 'z' },
  stage: {
    key: 'stage', label: 'Stage', width: 140, lockWhy: sysLock,
    text: (l) => STAGE_META[boardStage(l)].label,
    render: (l) => {
      const m = STAGE_META[boardStage(l)];
      return (
        <span className="flex items-center gap-1.5 truncate text-xs font-medium text-slate-800">
          <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: m.color }} aria-hidden />{m.label}
          {m.system && <Lock size={10} className="shrink-0 text-slate-500" aria-hidden />}
        </span>
      );
    },
    fill: (l) => STAGE_META[boardStage(l)].strong,
    sort: (l) => ['new', 'contacted', 'interested', 'demo', 'ready', 'signed_up', 'paid', 'not_interested', 'lost'].indexOf(boardStage(l)),
  },
  temperature: {
    key: 'temperature', label: 'Temp', width: 100,
    text: (l) => TEMP_META[l.temperature].label, render: (l) => <TempBadge t={l.temperature} />,
    sort: (l) => ['hot', 'warm', 'cold'].indexOf(l.temperature),
  },
  plan: {
    key: 'plan', label: 'Plan', width: 120,
    text: (l) => (l.interestPlan ? PLAN_META[l.interestPlan].label : ''), sort: (l) => l.interestPlan || 'z',
  },
  value: {
    key: 'value', label: 'Value', width: 100, align: 'right',
    text: (l) => (l.expectedValue ? money(l.expectedValue) : ''), sort: (l) => l.expectedValue,
  },
  next: {
    key: 'next', label: 'Next step', width: 220, lockWhy: () => 'Set the next step from the lead: log a call or add a task',
    text: (l) => (l.followUpAt ? `${l.nextStep || 'Follow up'}, ${whenText(l.followUpAt)}` : ''),
    render: (l) => l.followUpAt ? (
      <span className={cx('truncate', dueState(l) === 'overdue' && 'font-medium text-red-800')}>
        {l.nextStep || 'Follow up'}, {whenText(l.followUpAt)}
      </span>
    ) : <span className="text-slate-500">None</span>,
    sort: (l) => l.followUpAt?.getTime() ?? Infinity,
    fill: (l) => (isOpen(l) && dueState(l) === 'overdue' ? '#fcd9dd' : undefined),
  },
  hold: {
    key: 'hold', label: 'Hold', width: 112, lockWhy: () => 'Sellar sets holds: 15 days from when the lead was added',
    text: (l) => holdInfo(l)?.text || '',
    render: (l) => { const h = holdInfo(l); return h ? <span className={cx('inline-flex h-6 items-center gap-1 rounded-sm px-1.5 text-xs font-medium', h.cls)}><Lock size={10} aria-hidden />{h.text}</span> : null; },
    sort: (l) => holdDaysLeft(l) ?? 999,
    fill: (l) => ((holdDaysLeft(l) ?? 99) <= 3 ? '#fde4b4' : undefined),
  },
  last: {
    key: 'last', label: 'Last touch', width: 112, lockWhy: () => 'Updates by itself when you log a call or note',
    text: (l) => agoText(l.lastActivityAt), sort: (l) => -(l.lastActivityAt?.getTime() ?? 0),
  },
  metAt: { key: 'metAt', label: 'Met at', width: 120, text: (l) => (l.metAt ? MET_AT_LABEL[l.metAt] : ''), sort: (l) => l.metAt || 'z' },
  city: { key: 'city', label: 'City', width: 110, text: (l) => l.city, sort: (l) => l.city.toLowerCase() || 'z' },
  pincode: { key: 'pincode', label: 'Pincode', width: 92, text: (l) => l.pincode || '', sort: (l) => l.pincode || 'z' },
  tags: {
    key: 'tags', label: 'Tags', width: 150, text: (l) => l.tags.join(', '),
    render: (l) => <span className="flex gap-1 overflow-hidden">{l.tags.map((t) => <span key={t} className="rounded-sm bg-sunken px-1.5 text-xs text-slate-600">{t}</span>)}</span>,
  },
  email: { key: 'email', label: 'Email', width: 180, text: (l) => l.email || '', sort: (l) => l.email || 'z' },
  gstin: {
    key: 'gstin', label: 'GSTIN', width: 150, text: (l) => l.gstin || '', sort: (l) => l.gstin || 'z',
    lockWhy: (l) => (l.gstin ? "A GSTIN can't change once it's set. Ask Sellar." : null),
  },
  phone: {
    key: 'phone', label: 'Phone', width: 120, lockWhy: () => "The number can't change. Add it as a new lead instead.",
    text: (l) => phoneDisplay(l.phone10), sort: (l) => l.phone10,
  },
  owner: {
    key: 'owner', label: 'Held by', width: 130, lockWhy: () => 'Change who holds it from the lead panel',
    text: (l) => (l.owner.type === 'agent' ? l.owner.agentName || 'Partner' : 'Sellar'),
    render: (l) => l.owner.type === 'agent'
      ? <OwnerTag kind="agent" name={l.owner.agentName || 'Partner'} />
      : <OwnerTag kind="sellar" name="Sellar" />,
    sort: (l) => (l.owner.type === 'agent' ? l.owner.agentName || '' : ' '),
  },
  assigned: {
    key: 'assigned', label: 'Assigned', width: 120, lockWhy: () => 'Assign from the lead panel, or tick rows and use Assign',
    text: (l) => l.assignedTo?.name || (l.owner.type === 'sellar' ? 'Unassigned' : ''), sort: (l) => l.assignedTo?.name || 'z',
  },
  source: { key: 'source', label: 'Source', width: 120, lockWhy: () => 'Set when the lead arrived', text: (l) => SOURCE_LABEL[l.source], sort: (l) => l.source },
  arrived: {
    key: 'arrived', label: 'Arrived', width: 104, lockWhy: () => 'Set when the lead arrived',
    text: (l) => l.arrivedAt?.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) || '', sort: (l) => -(l.arrivedAt?.getTime() ?? 0),
  },
};

export const AGENT_COLS = ['person', 'stage', 'temperature', 'plan', 'value', 'next', 'hold', 'last', 'metAt', 'city', 'pincode', 'tags', 'email', 'gstin'];
export const ADMIN_COLS = ['owner', 'assigned', 'person', 'stage', 'temperature', 'plan', 'value', 'next', 'hold', 'last', 'source', 'phone', 'city', 'pincode', 'arrived', 'tags', 'email', 'gstin'];

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const NAME_W = 236;
/** Above this many rows only the rows on screen (plus OVERSCAN either side) are drawn. */
const VIRTUAL_FROM = 100;
const OVERSCAN = 10;
const UNDO_LIMIT = 50;

type Item = { leadId: string; before: Patch; after: Patch };
type Entry = { label: string; items: Item[] };
type Move = 'down' | 'right' | 'left' | null;

/** Runs `fn` over `list`, `n` at a time. */
async function pool<T>(list: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (i < list.length) await fn(list[i++]); }));
}

export default function LeadsGrid({ leads, columns, storageKey, hrefOf, canEdit, toast, selectable, selected, onSelect, empty }: {
  leads: Lead[];
  columns: string[];
  storageKey: string;
  /** Where a lead's name links to, so Ctrl or Cmd click opens it in a new tab. */
  hrefOf: (l: Lead) => string;
  canEdit: (l: Lead) => boolean;
  toast: Toast;
  selectable?: boolean;
  selected?: Set<string>;
  onSelect?: (ids: Set<string>) => void;
  empty?: ReactNode;
}) {
  const [hidden, setHidden] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem(`${storageKey}:hidden`) || '[]'); } catch { return []; }
  });
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 }>({ key: 'next', dir: 1 });
  const [cur, setCur] = useState<{ r: number; c: number }>({ r: 0, c: 0 });
  /** Open editor; `seed` is the key that started it (typing replaces the cell). */
  const [editing, setEditing] = useState<{ seed?: string } | null>(null);
  const [colMenu, setColMenu] = useState(false);
  const colMenuRef = useRef<HTMLDivElement>(null);
  useDismiss(colMenuRef, colMenu, () => setColMenu(false));
  const wrap = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLTableSectionElement>(null);
  const footRef = useRef<HTMLTableSectionElement>(null);
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const navigate = useNavigate();
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(600);
  const [rowH, setRowH] = useState(41);

  // Edits waiting for the server, shown in the grid meanwhile: leadId → fields.
  const [pending, setPending] = useState<Record<string, { patch: Patch; ver: number }>>({});
  const [saving, setSaving] = useState(0);
  const ver = useRef(0);
  const undoStack = useRef<Entry[]>([]);
  const redoStack = useRef<Entry[]>([]);
  const [, setStacks] = useState(0);
  const bumpStacks = () => setStacks((n) => n + 1);

  useEffect(() => { localStorage.setItem(`${storageKey}:hidden`, JSON.stringify(hidden)); }, [hidden, storageKey]);

  // A pending edit goes once the live data shows it.
  useEffect(() => {
    setPending((p) => {
      let changed = false;
      const n = { ...p };
      for (const l of leads) if (n[l.id] && !realChanges(n[l.id].patch, l)) { delete n[l.id]; changed = true; }
      return changed ? n : p;
    });
  }, [leads]);

  const view = useMemo(() => leads.map((l) => (pending[l.id] ? applyPatch(l, pending[l.id].patch) : l)), [leads, pending]);

  const cols = useMemo(() => columns.filter((k) => !hidden.includes(k)).map((k) => COLS[k]).filter(Boolean), [columns, hidden]);
  // Column 0 is the frozen Lead column; editing it edits the shop name.
  // The owner's name only rides along in the Lead column when its own column is hidden.
  const personShown = cols.some((cl) => cl.key === 'person');
  const allCols: Col[] = useMemo(() => [{
    key: 'lead', label: 'Lead', width: NAME_W, text: (l: Lead) => `${l.businessName}${l.name && !personShown ? `, ${l.name}` : ''}`,
    sort: (l: Lead) => l.businessName.toLowerCase(),
  }, ...cols], [cols, personShown]);

  const rows = useMemo(() => {
    const col = allCols.find((c) => c.key === sort.key) || COLS.next;
    const key = col.sort || col.text;
    return [...view].sort((a, b) => {
      const x = key(a); const y = key(b);
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir;
    });
  }, [view, allCols, sort]);

  // Row window: everything for short lists, only what is on screen for long ones.
  const virtual = rows.length > VIRTUAL_FROM;
  const headH = headRef.current?.offsetHeight ?? 37;
  const footH = footRef.current?.offsetHeight ?? 37;
  const start = virtual ? Math.max(0, Math.floor((scrollTop - headH) / rowH) - OVERSCAN) : 0;
  const end = virtual ? Math.min(rows.length, Math.ceil((scrollTop + viewH) / rowH) + OVERSCAN) : rows.length;

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewH(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Measure a real row once, in case the font or zoom makes it taller than 41px.
  useLayoutEffect(() => {
    const h = bodyRef.current?.querySelector<HTMLElement>('tr[data-row]')?.offsetHeight;
    if (h && h !== rowH) setRowH(h);
  }, [rows.length > 0, rowH]); // eslint-disable-line react-hooks/exhaustive-deps

  const r = Math.min(cur.r, Math.max(0, rows.length - 1));
  const c = Math.min(cur.c, allCols.length - 1);
  const lead = rows[r];
  const col = allCols[c];

  const lockOf = useCallback((l: Lead, cl: Col): string | null => {
    if (!EDIT[cl.key]) return cl.lockWhy?.(l) ?? 'Not editable here';
    if (!canEdit(l)) return "Read-only: you can't change this lead";
    return cl.lockWhy?.(l) ?? null;
  }, [canEdit]);
  const lockWhy = lead && col ? lockOf(lead, col) : null;
  const spec = col ? EDIT[col.key] : undefined;
  const editable = !!lead && !!spec && !lockWhy;

  // Keep the cursor cell in view. Rows are placed by arithmetic, so this works
  // for a row that isn't drawn yet, and it keeps the row clear of the sticky header and totals.
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const top = headH + r * rowH;
    if (top < el.scrollTop + headH) el.scrollTop = top - headH;
    else if (top + rowH > el.scrollTop + el.clientHeight - footH) el.scrollTop = top + rowH - el.clientHeight + footH;
    const id = window.requestAnimationFrame(() => {
      el.querySelector<HTMLElement>(`[data-cell="${r}:${c}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
    return () => window.cancelAnimationFrame(id);
  }, [r, c]); // eslint-disable-line react-hooks/exhaustive-deps

  // ─── Saving, undo and redo ───────────────────────────────────

  /** Shows the patches at once, saves them, and puts a cell back if its save fails. */
  const apply = async (list: { leadId: string; patch: Patch }[]): Promise<string[]> => {
    const v = ++ver.current;
    setPending((p) => {
      const n = { ...p };
      for (const { leadId, patch } of list) n[leadId] = { patch: { ...(n[leadId]?.patch || {}), ...patch }, ver: v };
      return n;
    });
    setSaving((s) => s + 1);
    const failed: string[] = [];
    await pool(list, 3, async ({ leadId, patch }) => {
      try { await crmApi.updateLead(leadId, patch); } catch (e) {
        failed.push((e as Error).message);
        setPending((p) => { const n = { ...p }; delete n[leadId]; return n; });
      }
    });
    setSaving((s) => s - 1);
    // Safety net if the live update never matches (e.g. the server tidied the value).
    window.setTimeout(() => setPending((p) => {
      const n = { ...p };
      let changed = false;
      for (const { leadId } of list) if (n[leadId]?.ver === v) { delete n[leadId]; changed = true; }
      return changed ? n : p;
    }), 4000);
    return failed;
  };

  const record = async (label: string, items: Item[]) => {
    if (!items.length) return;
    const entry: Entry = { label, items: items.filter((i) => undoable(i.after)) };
    if (entry.items.length) {
      undoStack.current = [...undoStack.current.slice(-(UNDO_LIMIT - 1)), entry];
      redoStack.current = [];
      bumpStacks();
    }
    const failed = await apply(items.map((i) => ({ leadId: i.leadId, patch: i.after })));
    if (failed.length) {
      undoStack.current = undoStack.current.filter((e) => e !== entry);
      bumpStacks();
      toast(items.length > 1 ? `${failed.length} of ${items.length} not saved: ${failed[0]}` : failed[0], 'err');
    }
  };

  const edit = (l: Lead, raw: string, cl: Col): string | null => {
    const s = EDIT[cl.key];
    const p = s.patch(raw, l);
    if (typeof p === 'string') return p;
    const change = realChanges(p, l);
    if (change) void record(`${cl.label}, ${l.businessName}`, [{ leadId: l.id, before: beforeOf(change, l), after: change }]);
    return null;
  };

  const undo = async () => {
    const e = undoStack.current.pop();
    if (!e) { toast('Nothing to undo'); return; }
    redoStack.current.push(e); bumpStacks();
    const failed = await apply(e.items.map((i) => ({ leadId: i.leadId, patch: i.before })));
    toast(failed.length ? `Couldn't undo: ${failed[0]}` : `Undone: ${e.label}`, failed.length ? 'err' : 'ok');
  };
  const redo = async () => {
    const e = redoStack.current.pop();
    if (!e) { toast('Nothing to redo'); return; }
    undoStack.current.push(e); bumpStacks();
    const failed = await apply(e.items.map((i) => ({ leadId: i.leadId, patch: i.after })));
    toast(failed.length ? `Couldn't redo: ${failed[0]}` : `Redone: ${e.label}`, failed.length ? 'err' : 'ok');
  };

  // ─── Keyboard, paste and clear ───────────────────────────────

  const focusGrid = () => wrap.current?.focus({ preventScroll: true });
  const moveBy = (dr: number, dc: number) => setCur({ r: Math.max(0, Math.min(rows.length - 1, r + dr)), c: Math.max(0, Math.min(allCols.length - 1, c + dc)) });

  const startEdit = (seed?: string) => {
    if (!lead || !col) return;
    if (lockWhy) { toast(lockWhy, 'err'); return; }
    if (spec) setEditing({ seed });
  };

  const clearCell = () => {
    if (!lead || !col) return;
    if (lockWhy) { toast(lockWhy, 'err'); return; }
    if (!spec?.clear) { toast(`${col.label} can't be empty.`, 'err'); return; }
    const change = realChanges(spec.clear, lead);
    if (change) void record(`Clear ${col.label}, ${lead.businessName}`, [{ leadId: lead.id, before: beforeOf(change, lead), after: change }]);
  };

  // Paste one value, or a column of values down from the cursor (from Excel or Sheets).
  const onPaste = (e: React.ClipboardEvent) => {
    if (editing || !lead || !col) return;
    const values = pasteValues(e.clipboardData.getData('text/plain'));
    if (!values.length) return;
    e.preventDefault();
    if (!EDIT[col.key]) { toast(lockWhy || "This column can't be edited.", 'err'); return; }
    const items: Item[] = [];
    let locked = 0; let firstErr = '';
    values.forEach((raw, i) => {
      const l = rows[r + i];
      if (!l) return;
      if (lockOf(l, col)) { locked++; return; }
      const p = EDIT[col.key].patch(raw, l);
      if (typeof p === 'string') { firstErr = firstErr || `Row ${r + i + 1}: ${p}`; return; }
      const change = realChanges(p, l);
      if (change) items.push({ leadId: l.id, before: beforeOf(change, l), after: change });
    });
    if (items.length) void record(items.length === 1 ? `${col.label}, ${rows[r].businessName}` : `Paste into ${col.label} (${items.length} cells)`, items);
    const skipped = [locked && `${locked} locked`, firstErr].filter(Boolean).join('. ');
    if (skipped) toast(`${items.length} pasted. Skipped: ${skipped}`, 'err');
    else if (items.length > 1) toast(`${items.length} cells pasted. Ctrl+Z undoes it.`);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (editing) return;
    const mod = e.ctrlKey || e.metaKey;
    const go = (dr: number, dc: number) => { e.preventDefault(); moveBy(dr, dc); };
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); void (e.shiftKey ? redo() : undo()); return; }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); void redo(); return; }
    if (mod && e.key.toLowerCase() === 'c' && lead) {
      e.preventDefault();
      void navigator.clipboard?.writeText(col.text(lead)).then(() => toast('Copied'));
      return;
    }
    switch (e.key) {
      case 'ArrowDown': return go(1, 0);
      case 'ArrowUp': return go(-1, 0);
      case 'ArrowRight': return go(0, 1);
      case 'ArrowLeft': return go(0, -1);
      case 'Tab': return go(0, e.shiftKey ? -1 : 1);
      case 'Home': return go(0, -c);
      case 'End': return go(0, allCols.length - 1 - c);
      case 'PageDown': return go(Math.max(1, Math.floor(viewH / rowH) - 2), 0);
      case 'PageUp': return go(-Math.max(1, Math.floor(viewH / rowH) - 2), 0);
      case 'Enter':
        e.preventDefault();
        if (!lead) return;
        if (col.key === 'lead' && !e.shiftKey) navigate(hrefOf(lead));
        else startEdit();
        return;
      case 'F2': e.preventDefault(); startEdit(); return;
      case 'Delete': case 'Backspace': e.preventDefault(); clearCell(); return;
      case ' ':
        if (selectable && lead && onSelect && selected) {
          e.preventDefault();
          const n = new Set(selected); if (n.has(lead.id)) n.delete(lead.id); else n.add(lead.id); onSelect(n);
          return;
        }
    }
    // Typing on a cell starts editing it with that character, like Excel.
    if (e.key.length === 1 && !mod && !e.altKey) { e.preventDefault(); startEdit(e.key); }
  };

  const commit = (raw: string, move: Move) => {
    if (!lead || !col) return;
    const err = edit(lead, raw, col);
    if (err) {
      toast(err, 'err');
      if (move) { setEditing({ seed: raw }); return; } // Enter/Tab: stay and fix it.
    }
    setEditing(null);
    if (move === 'down') moveBy(1, 0);
    else if (move === 'right') moveBy(0, 1);
    else if (move === 'left') moveBy(0, -1);
    focusGrid();
  };
  const cancel = () => { setEditing(null); focusGrid(); };

  const allSel = selectable && rows.length > 0 && rows.every((x) => selected?.has(x.id));
  const totals = useMemo(() => ({
    value: rows.reduce((s, l) => s + (isOpen(l) ? l.expectedValue : 0), 0),
    overdue: rows.filter((l) => isOpen(l) && dueState(l) === 'overdue').length,
    ending: rows.filter((l) => (holdDaysLeft(l) ?? 99) <= 3).length,
    hot: rows.filter((l) => isOpen(l) && l.temperature === 'hot').length,
  }), [rows]);

  const gutter = selectable ? 76 : 44;
  const lastUndo = undoStack.current[undoStack.current.length - 1];
  const lastRedo = redoStack.current[redoStack.current.length - 1];
  const barBtn = 'inline-flex h-8 items-center gap-1.5 rounded-sm border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-sunken disabled:opacity-40 disabled:hover:bg-white';

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Cell bar */}
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-white px-3 text-sm">
        <span className="w-12 shrink-0 rounded-sm border border-line bg-sunken px-1.5 py-0.5 text-center font-mono text-xs text-slate-700">
          {lead ? `${LETTERS[c] ?? c}${r + 1}` : '–'}
        </span>
        <span className="hidden shrink-0 text-xs text-slate-500 sm:inline">{lead ? `${lead.businessName} › ${col.key === 'lead' ? 'Shop name' : col.label}` : 'No rows'}</span>
        <span className="min-w-0 flex-1 truncate font-medium text-slate-900">
          {lead ? (col.key === 'lead' ? lead.businessName : col.text(lead)) || <span className="font-normal text-slate-500">Empty</span> : ''}
        </span>
        {lead && lockWhy && <span className="hidden shrink-0 items-center gap-1 rounded-sm bg-sunken px-2 py-0.5 text-xs text-slate-600 lg:inline-flex"><Lock size={11} aria-hidden />{lockWhy}</span>}
        {lead && editable && !editing && <span className="hidden shrink-0 text-xs text-slate-500 lg:inline">{col.key === 'lead' ? 'Enter opens, F2 edits' : 'Type or press Enter to edit'}</span>}
        <span aria-live="polite" className="shrink-0 text-xs text-slate-500">{saving > 0 ? 'Saving…' : ''}</span>
        <button type="button" className={barBtn} onClick={() => void undo()} disabled={!lastUndo}
          title={lastUndo ? `Undo: ${lastUndo.label} (Ctrl+Z)` : 'Nothing to undo'} aria-label={lastUndo ? `Undo ${lastUndo.label}` : 'Undo'}>
          <Undo2 size={14} aria-hidden /><span className="hidden md:inline">Undo</span>
        </button>
        <button type="button" className={barBtn} onClick={() => void redo()} disabled={!lastRedo}
          title={lastRedo ? `Redo: ${lastRedo.label} (Ctrl+Y)` : 'Nothing to redo'} aria-label={lastRedo ? `Redo ${lastRedo.label}` : 'Redo'}>
          <Redo2 size={14} aria-hidden /><span className="hidden md:inline">Redo</span>
        </button>
        <div ref={colMenuRef} className="relative">
          <button type="button" onClick={() => setColMenu((m) => !m)} aria-expanded={colMenu} aria-controls="crm-grid-cols" className={barBtn}>
            <Columns3 size={14} aria-hidden /><span className="hidden md:inline">Columns</span>
          </button>
          {colMenu && (
            <div id="crm-grid-cols" className="absolute right-0 top-9 z-40 max-h-80 w-52 overflow-y-auto rounded-sm border border-line bg-white py-1 shadow-float">
              {columns.map((k) => (
                <label key={k} className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm hover:bg-sunken">
                  <input type="checkbox" name="columns" value={k} className="accent-blue-600" checked={!hidden.includes(k)}
                    onChange={() => setHidden((h) => (h.includes(k) ? h.filter((x) => x !== k) : [...h, k]))} />
                  {COLS[k]?.label}
                </label>
              ))}
            </div>
          )}
        </div>
      </div>

      <div ref={wrap} tabIndex={0} onKeyDown={onKey} onPaste={onPaste} role="grid" aria-rowcount={rows.length + 1} aria-label="Leads"
        onScroll={(e) => { if (virtual) setScrollTop(e.currentTarget.scrollTop); }}
        className="relative min-h-0 flex-1 overflow-auto bg-white outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600/30">
        <table className="border-separate border-spacing-0 text-sm" style={{ minWidth: '100%' }}>
          <thead ref={headRef}>
            <tr aria-rowindex={1}>
              <th className="sticky left-0 top-0 z-30 h-9 border-b border-r border-line bg-sunken" style={{ width: gutter, minWidth: gutter }}>
                {selectable && (
                  <input type="checkbox" aria-label="Select all" className="accent-blue-600" checked={!!allSel}
                    onChange={() => onSelect?.(allSel ? new Set() : new Set(rows.map((x) => x.id)))} />
                )}
              </th>
              {allCols.map((cl, i) => {
                const sorted = sort.key === cl.key;
                return (
                  <th key={cl.key} scope="col" aria-sort={sorted ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}
                    className={cx('top-0 z-20 h-9 border-b border-r border-line bg-sunken px-2 text-left text-xs font-semibold text-slate-600', i === 0 ? 'sticky z-30 shadow-[2px_0_0_0_#dfe6fb]' : 'sticky')}
                    style={{ width: cl.width, minWidth: cl.width, left: i === 0 ? gutter : undefined }}>
                    <button type="button" onClick={() => setSort((s) => ({ key: cl.key, dir: s.key === cl.key ? (s.dir === 1 ? -1 : 1) : 1 }))}
                      className={cx('flex w-full items-center gap-1 hover:text-slate-900', cl.align === 'right' && 'justify-end')}>
                      <span className="font-mono text-[10px] font-normal text-slate-500">{LETTERS[i]}</span>
                      {cl.label}
                      {!EDIT[cl.key] && cl.key !== 'lead' && <Lock size={10} className="text-slate-400" aria-label="Not editable" />}
                      {sorted && (sort.dir === 1 ? <ArrowUp size={12} aria-hidden /> : <ArrowDown size={12} aria-hidden />)}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody ref={bodyRef}>
            {start > 0 && <tr aria-hidden><td colSpan={allCols.length + 1} style={{ height: start * rowH, padding: 0 }} /></tr>}
            {rows.slice(start, end).map((l, i) => {
              const ri = start + i;
              const sel = selected?.has(l.id);
              const rowCur = ri === r;
              const isPending = !!pending[l.id];
              // The whole row wears its stage colour; a ticked row turns blue.
              const rowTint = STAGE_META[boardStage(l)].tint;
              return (
                <tr key={l.id} data-row aria-rowindex={ri + 2}>
                  <td className={cx('sticky left-0 z-10 h-10 border-b border-r border-line px-1.5 text-center text-xs tabular-nums', rowCur ? 'font-semibold text-blue-700' : 'text-slate-600')}
                    style={{ width: gutter, minWidth: gutter, background: sel ? '#d6e4ff' : rowTint, boxShadow: `inset 5px 0 0 ${STAGE_META[boardStage(l)].color}` }}
                    title={STAGE_META[boardStage(l)].label}>
                    <span className="flex items-center justify-center gap-2">
                      {selectable && (
                        <input type="checkbox" aria-label={`Select ${l.businessName}`} className="accent-blue-600" checked={!!sel}
                          onChange={() => { const n = new Set(selected); if (n.has(l.id)) n.delete(l.id); else n.add(l.id); onSelect?.(n); }} />
                      )}
                      {ri + 1}
                    </span>
                  </td>
                  {allCols.map((cl, ci) => {
                    const isCur = rowCur && ci === c;
                    const fill = cl.fill?.(l);
                    const s = EDIT[cl.key];
                    const editingHere = isCur && !!editing && !!s;
                    const canEditCell = !!s && !lockOf(l, cl);
                    return (
                      <td key={cl.key} data-cell={`${ri}:${ci}`} role="gridcell" aria-selected={isCur} aria-readonly={!canEditCell}
                        onClick={() => {
                          if (editingHere) return; // clicks inside the open editor
                          // A second click on the cursor cell opens a dropdown cell, like Sheets.
                          if (isCur && !editing && s?.type === 'choice' && canEditCell) { setEditing({}); return; }
                          setCur({ r: ri, c: ci }); setEditing(null); focusGrid();
                        }}
                        onDoubleClick={() => {
                          if (editingHere) return;
                          if (ci === 0) { navigate(hrefOf(l)); return; }
                          setCur({ r: ri, c: ci });
                          if (canEditCell) setEditing({});
                          else if (s || cl.lockWhy) toast(lockOf(l, cl) || '', 'err');
                        }}
                        className={cx('h-10 max-w-0 border-b border-r border-line px-2', ci === 0 ? 'sticky z-10 shadow-[2px_0_0_0_#dfe6fb]' : 'relative',
                          cl.align === 'right' && 'text-right tabular-nums', isPending && 'text-slate-500')}
                        style={{
                          width: cl.width, minWidth: cl.width, left: ci === 0 ? gutter : undefined,
                          background: isCur ? '#ffffff' : sel ? '#d6e4ff' : fill || rowTint,
                          boxShadow: isCur ? 'inset 0 0 0 2px #155dfc' : undefined,
                        }}>
                        {editingHere && s.type !== 'choice' ? (
                          <TextEditor initial={s.get(l)} seed={editing?.seed} numeric={s.type === 'number'} label={cl.key === 'lead' ? 'Shop name' : cl.label}
                            onCommit={commit} onCancel={cancel} />
                        ) : (
                          <>
                            {ci === 0 ? (
                              <Link to={hrefOf(l)} tabIndex={-1} onClick={(e) => { e.stopPropagation(); setCur({ r: ri, c: 0 }); }}
                                className="block w-full truncate text-left">
                                <span className="font-medium text-slate-900 hover:text-blue-700 hover:underline">{l.businessName}</span>
                                {l.name && !personShown && <span className="text-slate-500">, {l.name}</span>}
                              </Link>
                            ) : (
                              <div className={cx('flex min-w-0 items-center truncate', isCur && s?.type === 'choice' && canEditCell && 'pr-5')}>
                                {cl.render ? cl.render(l) : cl.text(l)}
                              </div>
                            )}
                            {isCur && s?.type === 'choice' && canEditCell && (
                              <button type="button" tabIndex={-1} aria-label={`Change ${cl.label}`}
                                onClick={(e) => { e.stopPropagation(); setEditing({}); }}
                                className="absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-sm text-slate-500 hover:bg-blue-100 hover:text-blue-700">
                                <ChevronDown size={14} />
                              </button>
                            )}
                            {editingHere && s.type === 'choice' && (
                              <ChoiceList anchor={`[data-cell="${ri}:${ci}"]`} root={wrap} options={s.options!} value={s.get(l)} seed={editing?.seed}
                                label={cl.label} onPick={(v) => commit(v, null)} onCancel={cancel}
                                note={cl.key === 'stage' ? 'Signed up and Paid are set by Sellar when the shop signs up or pays.' : undefined} />
                            )}
                          </>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
            {end < rows.length && <tr aria-hidden><td colSpan={allCols.length + 1} style={{ height: (rows.length - end) * rowH, padding: 0 }} /></tr>}
          </tbody>
          {rows.length > 0 && (
            <tfoot ref={footRef}>
              <tr>
                <td className="sticky bottom-0 left-0 z-30 h-9 border-r border-t border-line bg-sunken" style={{ width: gutter }} />
                {allCols.map((cl, i) => {
                  const v = cl.key === 'lead' ? `${rows.length} ${rows.length === 1 ? 'lead' : 'leads'}`
                    : cl.key === 'value' ? money(totals.value)
                      : cl.key === 'next' && totals.overdue ? `${totals.overdue} overdue`
                        : cl.key === 'hold' && totals.ending ? `${totals.ending} ending`
                          : cl.key === 'temperature' && totals.hot ? `${totals.hot} hot` : '';
                  return (
                    <td key={cl.key} className={cx('sticky bottom-0 z-20 h-9 border-r border-t border-line bg-sunken px-2 text-xs font-semibold text-slate-700', i === 0 && 'z-30', cl.align === 'right' && 'text-right tabular-nums')}
                      style={{ left: i === 0 ? gutter : undefined }}>{v}</td>
                  );
                })}
              </tr>
            </tfoot>
          )}
        </table>
        {!rows.length && empty}
      </div>
      <p className="hidden shrink-0 border-t border-line bg-white px-3 py-1.5 text-xs text-slate-500 md:block">
        Type to replace a cell, Enter or F2 to edit it, Delete to clear. Enter saves and moves down, Esc cancels.
        Ctrl+Z undoes, Ctrl+Y redoes. Ctrl+C copies a cell, Ctrl+V pastes down a column.{selectable ? ' Space selects the row.' : ''}
      </p>
    </div>
  );
}

/** In-cell text editor. Enter saves and moves down, Tab saves and moves sideways, Esc cancels, clicking away saves. */
function TextEditor({ initial, seed, numeric, label, onCommit, onCancel }: {
  initial: string; seed?: string; numeric?: boolean; label: string; onCommit: (v: string, move: Move) => void; onCancel: () => void;
}) {
  const [v, setV] = useState(seed ?? initial);
  const done = useRef(false);
  const ref = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const finish = (move: Move) => { if (done.current) return; done.current = true; onCommit(v, move); };
  return (
    <input ref={ref} value={v} aria-label={label} name={label} autoComplete="off" spellCheck={false} inputMode={numeric ? 'numeric' : undefined}
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { e.preventDefault(); finish('down'); }
        else if (e.key === 'Tab') { e.preventDefault(); finish(e.shiftKey ? 'left' : 'right'); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done.current = true; onCancel(); }
      }}
      onBlur={() => finish(null)}
      className={cx('absolute inset-0 h-full w-full bg-white px-2 text-sm text-slate-900 outline-none ring-2 ring-inset ring-blue-600', numeric && 'text-right tabular-nums')} />
  );
}

/** Dropdown for Stage, Temp, Plan and Met at: arrows or a letter to move, Enter or click to pick, Esc to cancel. */
function ChoiceList({ anchor, root, options, value, seed, label, note, onPick, onCancel }: {
  anchor: string; root: React.RefObject<HTMLDivElement | null>; options: Choice[]; value: string; seed?: string; label: string;
  /** A line under the choices, e.g. why some stages aren't here. */
  note?: string;
  onPick: (v: string) => void; onCancel: () => void;
}) {
  const startAt = () => {
    if (seed) {
      const s = seed.toLowerCase();
      const hit = options.findIndex((o) => o.label.toLowerCase().startsWith(s));
      if (hit >= 0) return hit;
    }
    return Math.max(0, options.findIndex((o) => o.v === value));
  };
  const [active, setActive] = useState(startAt);
  const [pos, setPos] = useState<React.CSSProperties | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const id = `crm-choice-${label.replace(/\W/g, '')}`;

  useLayoutEffect(() => {
    const cell = root.current?.querySelector<HTMLElement>(anchor);
    if (!cell) { onCancel(); return; }
    const rect = cell.getBoundingClientRect();
    const height = Math.min(options.length * 36 + 8 + (note ? 56 : 0), 336);
    const below = rect.bottom + height + 8 < window.innerHeight;
    setPos({ left: rect.left, minWidth: Math.max(rect.width, 180), ...(below ? { top: rect.bottom + 2 } : { bottom: window.innerHeight - rect.top + 2 }) });
    listRef.current?.focus({ preventScroll: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Scrolling the grid or pressing outside closes it, like a native dropdown.
  useEffect(() => {
    const away = (e: Event) => { if (!boxRef.current?.contains(e.target as Node)) onCancel(); };
    const el = root.current;
    document.addEventListener('pointerdown', away);
    el?.addEventListener('scroll', onCancel);
    return () => { document.removeEventListener('pointerdown', away); el?.removeEventListener('scroll', onCancel); };
  }, [onCancel, root]);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`#${id}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active, id]);

  const onKey = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(options.length - 1, a + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    else if (e.key === 'Home') { e.preventDefault(); setActive(0); }
    else if (e.key === 'End') { e.preventDefault(); setActive(options.length - 1); }
    else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); onPick(options[active].label); }
    else if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
    else if (e.key.length === 1) {
      const k = e.key.toLowerCase();
      const n = options.length;
      for (let step = 1; step <= n; step++) {
        const i = (active + step) % n;
        if (options[i].label.toLowerCase().startsWith(k)) { setActive(i); break; }
      }
    }
  };

  if (!pos) return null;
  return createPortal(
    <div ref={boxRef} className="fixed z-[9600] flex max-h-[336px] flex-col rounded-sm border border-line bg-white text-sm shadow-float" style={pos}>
    <ul ref={listRef} role="listbox" tabIndex={-1} aria-label={label} aria-activedescendant={`${id}-${active}`} onKeyDown={onKey}
      aria-describedby={note ? `${id}-note` : undefined}
      className="min-h-0 overflow-y-auto py-1 outline-none">
      {options.map((o, i) => (
        <li key={o.v || 'none'} id={`${id}-${i}`} role="option" aria-selected={o.v === value}
          onPointerDown={(e) => e.preventDefault()} onClick={(e) => { e.stopPropagation(); onPick(o.label); }} onMouseEnter={() => setActive(i)}
          className={cx('flex h-9 cursor-pointer items-center justify-between gap-4 px-3',
            i === active ? 'bg-blue-50 text-blue-800' : 'text-slate-800', o.v === value && 'font-medium', !o.v && 'text-slate-500')}>
          <span>{o.label}</span>
          <span className="text-xs tabular-nums text-slate-500">{o.v === value ? 'Now' : o.hint}</span>
        </li>
      ))}
    </ul>
    {note && (
      <p id={`${id}-note`} onPointerDown={(e) => e.preventDefault()}
        className="flex max-w-[240px] gap-1.5 border-t border-line bg-sunken px-3 py-2 text-xs text-slate-600">
        <Lock size={12} className="mt-0.5 shrink-0" aria-hidden />{note}
      </p>
    )}
    </div>,
    document.body,
  );
}

function OwnerTag({ kind, name }: { kind: 'sellar' | 'agent'; name: string }) {
  return (
    <span className={cx('inline-flex max-w-full items-center gap-1.5 truncate rounded-sm px-1.5 text-xs font-medium',
      kind === 'agent' ? 'bg-fuchsia-50 text-fuchsia-900' : 'bg-blue-50 text-blue-900')}>
      <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: OWNER_COLOR[kind] }} aria-hidden />
      <span className="truncate">{name}</span>
    </span>
  );
}
