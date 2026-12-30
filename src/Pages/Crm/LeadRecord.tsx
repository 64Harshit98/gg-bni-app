// One lead: header, quick actions, stage, activity composer, timeline, tasks,
// details and (for admins) ownership. Used as the partner's lead page and as
// the side panel on the Sellar leads workspace.
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useBlocker } from 'react-router-dom';
import {
  ArrowRightLeft, CalendarClock, ClipboardList, Eye, Footprints, Handshake, History, Link2, Lock,
  MessageCircle, NotebookPen, Phone, Plus, Send, Trash2, UserRound, Users, X, type LucideIcon,
} from 'lucide-react';
import { handOverShop } from '../../lib/saathi/api';
import { collection, getDocs } from 'firebase/firestore';
import { db } from '../../lib/Firebase';
import { crmApi } from '../../lib/crm/api';
import {
  ACTIVITY_LABEL, MET_AT_LABEL, OUTCOME_LABEL, PLAN_META, PLAN_PRICE, SOURCE_LABEL, STAGE_META,
  agoText, boardStage, dueState, money, othersOn, othersText, phoneDisplay, signupLink, telLink, waLink, whenText,
} from '../../lib/crm/format';
import { useActivities, useStaff, useTasks } from '../../lib/crm/hooks';
import {
  MET_AT, OPEN_STAGES, OUTCOMES, PLANS, TEMPERATURES, type Activity, type ActivityType, type Lead, type MetAt,
  type Outcome, type Plan, type Stage, type Temperature, type ViewerKind,
} from '../../lib/crm/types';
import {
  Avatar, Btn, ConfirmDialog, Dialog, LeadChip, Segmented, StageChip, TempBadge, btnCls, cx, inputCls, labelCls,
} from './ui';
import GiveToPartnerDialog from './GiveToPartnerDialog';

type Toast = (text: string, tone?: 'ok' | 'err') => void;

const ACT_ICON: Record<ActivityType, LucideIcon> = {
  call: Phone, whatsapp: MessageCircle, visit: Footprints, note: NotebookPen, created: Plus, edit: NotebookPen,
  stage: ArrowRightLeft, task: ClipboardList, assign: UserRound, hold: Lock, owner: ArrowRightLeft, system: Eye,
};

const toLocalInput = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const at = (daysAhead: number, h: number) => { const d = new Date(); d.setDate(d.getDate() + daysAhead); d.setHours(h, 0, 0, 0); return d; };
const PRESETS: { label: string; make: () => Date }[] = [
  { label: 'In 2 hours', make: () => { const d = new Date(Date.now() + 2 * 3600_000); d.setMinutes(0, 0, 0); return d; } },
  { label: 'Tomorrow, 11 am', make: () => at(1, 11) },
  { label: 'In 3 days', make: () => at(3, 11) },
  { label: 'Next week', make: () => at(7, 11) },
];

// ─── Header and quick actions ──────────────────────────────────

function Header({ lead, onClose, menu, titleAs: Title = 'h2' }: { lead: Lead; onClose?: () => void; menu?: ReactNode; titleAs?: 'h1' | 'h2' }) {
  return (
    <header className="flex items-start gap-3 border-b border-line px-5 py-4">
      <div className="min-w-0 flex-1">
        <Title className="truncate text-lg font-semibold text-slate-900">{lead.businessName}</Title>
        <p className="truncate text-sm text-slate-500">
          {[lead.name, phoneDisplay(lead.phone10)].filter(Boolean).join(' · ')}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <StageChip stage={boardStage(lead)} />
          <TempBadge t={lead.temperature} />
          <LeadChip lead={lead} />
          {lead.interestPlan && <span className="text-xs text-slate-600 tabular-nums">{PLAN_META[lead.interestPlan].label} {money(lead.expectedValue)}</span>}
        </div>
        {othersOn(lead) > 0 && !lead.system?.signedUpAt && (
          <p className="mt-2 flex items-center gap-1.5 text-xs text-slate-600">
            <Users size={13} aria-hidden className="shrink-0" />{othersText(othersOn(lead))} The shop's partner is the one whose code it signs up with.
          </p>
        )}
      </div>
      {menu}
      {onClose && (
        <button type="button" onClick={onClose} aria-label="Close" className="rounded-sm p-2.5 text-slate-500 hover:bg-sunken md:p-1.5"><X size={18} /></button>
      )}
    </header>
  );
}

/**
 * "Send to Sellar": a partner gives a lead, or a shop that signed up but hasn't paid, to
 * Sellar's team. It leaves his leads (greyed in Released), and if it buys a plan within
 * 12 months he gets ₹1,000 (₹200 for Calci). saathiHandOverShop works out the reward.
 */
function SendToSellar({ lead, toast, className }: { lead: Lead; toast: Toast; className?: string }) {
  const [open, setOpen] = useState(false);
  const signed = lead.system?.signedUpAt;
  return (
    <>
      <button type="button" className={cx(btnCls('secondary'), className)} onClick={() => setOpen(true)}>
        <Send size={15} aria-hidden />Send to Sellar
      </button>
      <ConfirmDialog open={open} onClose={() => setOpen(false)} title="Send to Sellar"
        body={<>
          <p>{signed
            ? `${lead.businessName} signed up on ${signed.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} but hasn't paid.`
            : `${lead.businessName} goes to Sellar's team.`} Sellar's team takes it from here.</p>
          <p>If it buys a plan within 12 months, you get <b>₹1,000</b> (<b>₹200</b> for a Calci plan).</p>
          <p className="font-medium text-red-700">It leaves your {signed ? 'shops and ' : ''}leads, and you can't take it back.</p>
        </>}
        confirmLabel="Send to Sellar"
        onConfirm={async () => {
          const r = await handOverShop(lead.id);
          toast(`Sent to Sellar. You get ₹${r.reward.toLocaleString('en-IN')} (₹${r.rewardCalci.toLocaleString('en-IN')} for Calci) if it pays within ${r.months} months.`);
        }} />
    </>
  );
}

function QuickActions({ lead, partnerCode, isOwner, toast }: { lead: Lead; partnerCode?: string; isOwner: boolean; toast: Toast }) {
  const link = partnerCode ? signupLink(partnerCode) : '';
  // Any lead of his that hasn't paid can go to Sellar. A shop that signed up doesn't need the link any more.
  const canSend = isOwner && !lead.system?.paidAt;
  const showLink = !!link && !lead.system?.signedUpAt;
  const waText = link
    ? `Namaste ${lead.name || ''}, here is your Sellar sign-up link: ${link}`
    : `Namaste ${lead.name || ''}, this is about Sellar billing for ${lead.businessName}.`;
  const copy = async () => {
    try { await navigator.clipboard.writeText(link); toast('Sign-up link copied'); } catch { toast("Couldn't copy. Long-press the link instead.", 'err'); }
  };
  return (
    <div className={cx('grid gap-2 border-b border-line px-5 py-3', canSend && showLink ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3')}>
      <a className={btnCls('secondary')} href={telLink(lead.phone10)}><Phone size={15} aria-hidden />Call</a>
      <a className={btnCls('secondary')} href={waLink(lead.phone10, waText)} target="_blank" rel="noopener noreferrer"><MessageCircle size={15} aria-hidden />WhatsApp</a>
      {showLink && <button type="button" className={btnCls('secondary')} onClick={copy}><Link2 size={15} aria-hidden />Sign-up link</button>}
      {canSend && <SendToSellar lead={lead} toast={toast} />}
      {!showLink && !canSend && <span />}
    </div>
  );
}

// ─── Stage ─────────────────────────────────────────────────────

function StageBar({ lead, editable, toast }: { lead: Lead; editable: boolean; toast: Toast }) {
  const [lostOpen, setLostOpen] = useState(false);
  const cur = boardStage(lead);
  const locked = !!lead.system?.signedUpAt;
  const set = async (s: Stage) => {
    if (s === lead.stage) return;
    try { await crmApi.setStage(lead.id, s); toast(`Moved to ${STAGE_META[s].label}`); } catch (e) { toast((e as Error).message, 'err'); }
  };
  return (
    <div className="border-b border-line px-5 py-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-slate-500">Stage</span>
        {editable && !locked && lead.stage !== 'lost' && (
          <button type="button" className="text-xs text-red-700 hover:underline" onClick={() => setLostOpen(true)}>Mark lost</button>
        )}
      </div>
      <div className="mt-2 flex gap-1 overflow-x-auto pb-1" role="group" aria-label="Stage">
        {OPEN_STAGES.map((s) => (
          <button key={s} type="button" disabled={!editable || locked} onClick={() => set(s)} aria-pressed={cur === s}
            className={cx('h-10 shrink-0 rounded-sm border px-2.5 text-xs font-medium md:h-8',
              cur === s ? 'border-blue-600 bg-blue-50 text-blue-700' : 'border-line bg-white text-slate-600 hover:bg-sunken',
              (!editable || locked) && 'cursor-default opacity-60 hover:bg-white')}>
            {STAGE_META[s].label}
          </button>
        ))}
        {(['signed_up', 'paid'] as const).map((s) => (
          <span key={s} title="Sellar sets this when the shop signs up or pays"
            className={cx('inline-flex h-10 shrink-0 items-center gap-1 rounded-sm border px-2.5 text-xs font-medium md:h-8',
              cur === s ? 'border-emerald-600 bg-emerald-50 text-emerald-700' : 'border-dashed border-slate-300 text-slate-500')}>
            <Lock size={11} aria-hidden />{STAGE_META[s].label}
          </span>
        ))}
      </div>
      {(lead.stage === 'lost' || lead.stage === 'not_interested') && (
        <p className="mt-1 text-xs text-slate-500">{STAGE_META[lead.stage].label}{lead.lostReason ? `: ${lead.lostReason}` : ''}</p>
      )}
      <ConfirmDialog open={lostOpen} onClose={() => setLostOpen(false)} title="Mark as lost"
        body={<p>{lead.businessName} leaves your open leads and moves to the Lost view. You can reopen it from there by picking a stage.</p>}
        confirmLabel="Mark lost" reasonLabel="Why was it lost?" reasonPlaceholder="Bought another billing app…"
        onConfirm={async (reason) => { await crmApi.setStage(lead.id, 'lost', reason); toast('Marked as lost'); }} />
    </div>
  );
}

// ─── Composer ──────────────────────────────────────────────────

type LogType = 'call' | 'whatsapp' | 'visit' | 'note';
const LOG_TYPES: { key: LogType; label: string; icon: LucideIcon }[] = [
  { key: 'call', label: 'Call', icon: Phone }, { key: 'whatsapp', label: 'WhatsApp', icon: MessageCircle },
  { key: 'visit', label: 'Visit', icon: Footprints }, { key: 'note', label: 'Note', icon: NotebookPen },
];

/** Log a call, message, visit or note, with an optional next step. Also used by the partner's Today page. */
export function Composer({ lead, toast, onSaved, saveLabel = 'Save', autoFocus, nextDefault = false }: {
  lead: Lead; toast: Toast; onSaved?: () => void; saveLabel?: string; autoFocus?: boolean;
  /** Open the next-step fields from the start. */
  nextDefault?: boolean;
}) {
  const [type, setType] = useState<LogType>('call');
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [text, setText] = useState('');
  const [nextOn, setNextOn] = useState(nextDefault);
  const [nextTitle, setNextTitle] = useState('Call back');
  const [nextAt, setNextAt] = useState(() => toLocalInput(at(1, 11)));
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!text.trim() && !outcome) { toast('Pick what happened or write a note.', 'err'); return; }
    setBusy(true);
    try {
      await crmApi.logActivity({
        leadId: lead.id, type, outcome: type === 'note' ? null : outcome, text: text.trim(),
        next: nextOn ? { title: nextTitle.trim() || 'Follow up', dueAt: new Date(nextAt).toISOString() } : null,
      });
      setText(''); setOutcome(null); setNextOn(nextDefault);
      toast('Saved');
      onSaved?.();
    } catch (e) { toast((e as Error).message, 'err'); }
    setBusy(false);
  };

  return (
    <div className="rounded-sm border border-line bg-white">
      <div className="flex border-b border-line" role="tablist" aria-label="What did you do">
        {LOG_TYPES.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={type === t.key} onClick={() => { setType(t.key); if (t.key === 'note') setOutcome(null); }}
            className={cx('flex h-10 flex-1 items-center justify-center gap-1.5 border-b-2 text-xs font-medium',
              type === t.key ? 'border-blue-600 text-blue-700' : 'border-transparent text-slate-600 hover:bg-sunken')}>
            <t.icon size={14} aria-hidden />{t.label}
          </button>
        ))}
      </div>
      <div className="space-y-3 p-3">
        {type !== 'note' && (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="What happened">
            {OUTCOMES.map((o) => (
              <button key={o} type="button" aria-pressed={outcome === o} onClick={() => setOutcome(outcome === o ? null : o)}
                className={cx('h-9 rounded-sm border px-2.5 text-xs md:h-7 md:px-2',
                  outcome === o ? 'border-blue-600 bg-blue-50 font-medium text-blue-700' : 'border-line text-slate-600 hover:bg-sunken')}>
                {OUTCOME_LABEL[o]}
              </button>
            ))}
          </div>
        )}
        <label htmlFor={`log-${lead.id}`} className="sr-only">Note</label>
        <textarea id={`log-${lead.id}`} name="note" rows={2} value={text} autoFocus={autoFocus} onChange={(e) => setText(e.target.value)}
          className={cx(inputCls, 'h-auto py-2')} placeholder={type === 'note' ? 'Owner is Mahesh, decides after Diwali stock…' : 'Busy in the shop, call after 4…'} />
        <div className="flex items-center gap-2">
          <input id={`next-${lead.id}`} type="checkbox" checked={nextOn} onChange={(e) => setNextOn(e.target.checked)} className="h-4 w-4 accent-blue-600" />
          <label htmlFor={`next-${lead.id}`} className="text-sm text-slate-700">Set the next step</label>
        </div>
        {nextOn && (
          <div className="space-y-2 rounded-sm bg-sunken p-2.5">
            <div className="flex flex-wrap gap-1.5">
              {PRESETS.map((p) => (
                <button key={p.label} type="button" onClick={() => setNextAt(toLocalInput(p.make()))}
                  className="h-9 rounded-sm border border-line bg-white px-2.5 text-xs text-slate-700 hover:border-blue-600 md:h-7 md:px-2">{p.label}</button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input aria-label="Next step" name="nextStep" autoComplete="off" className={inputCls} value={nextTitle} onChange={(e) => setNextTitle(e.target.value)} placeholder="Call back…" />
              <input aria-label="When" name="followUpAt" type="datetime-local" className={cx(inputCls, 'tabular-nums')} value={nextAt} onChange={(e) => setNextAt(e.target.value)} />
            </div>
          </div>
        )}
        <div className="flex justify-end">
          <Btn kind="primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : saveLabel}</Btn>
        </div>
      </div>
    </div>
  );
}

// ─── Timeline ──────────────────────────────────────────────────

const FILTERS: { key: 'all' | 'talk' | 'system'; label: string }[] = [
  { key: 'all', label: 'All' }, { key: 'talk', label: 'Calls and notes' }, { key: 'system', label: 'Changes' },
];

function Timeline({ leadId }: { leadId: string }) {
  const { data, loading, error } = useActivities(leadId);
  const [f, setF] = useState<'all' | 'talk' | 'system'>('all');
  const list = data.filter((a) => f === 'all' || (f === 'talk') === ['call', 'whatsapp', 'visit', 'note'].includes(a.type));
  return (
    <section aria-label="Activity">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900"><History size={15} aria-hidden />Activity</h3>
        <Segmented label="Show" value={f} options={FILTERS} onChange={setF} />
      </div>
      {loading && <p className="py-4 text-sm text-slate-500">Loading…</p>}
      {error && <p className="py-4 text-sm text-red-700">{error}</p>}
      {!loading && !list.length && <p className="py-4 text-sm text-slate-500">Nothing here yet.</p>}
      <ol className="relative space-y-3 border-l border-line pl-4">
        {list.map((a) => <TimelineItem key={a.id} a={a} />)}
      </ol>
    </section>
  );
}

function TimelineItem({ a }: { a: Activity }) {
  const Icon = ACT_ICON[a.type] || Eye;
  const talk = ['call', 'whatsapp', 'visit', 'note'].includes(a.type);
  return (
    <li className="relative">
      <span className={cx('absolute -left-[26px] top-0.5 flex h-5 w-5 items-center justify-center rounded-full border bg-white',
        talk ? 'border-blue-200 text-blue-600' : 'border-line text-slate-500')}>
        <Icon size={11} aria-hidden />
      </span>
      <p className="text-xs text-slate-500">
        <span className="font-medium text-slate-700">{ACTIVITY_LABEL[a.type]}</span>
        {a.by && <> by {a.by.name}</>} <span title={a.at?.toLocaleString('en-IN')}>{agoText(a.at)}</span>
      </p>
      {a.text && <p className="mt-0.5 whitespace-pre-wrap break-words text-sm text-slate-800">{a.text}</p>}
    </li>
  );
}

// ─── Tasks ─────────────────────────────────────────────────────

function Tasks({ lead, editable, toast }: { lead: Lead; editable: boolean; toast: Toast }) {
  const { data } = useTasks(lead.id);
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [due, setDue] = useState(() => toLocalInput(at(1, 11)));
  const sorted = useMemo(() => [...data].sort((a, b) => Number(a.done) - Number(b.done) || (a.dueAt?.getTime() ?? 0) - (b.dueAt?.getTime() ?? 0)), [data]);
  const run = async (p: Parameters<typeof crmApi.saveTask>[0], ok?: string) => {
    try { await crmApi.saveTask(p); if (ok) toast(ok); } catch (e) { toast((e as Error).message, 'err'); }
  };
  return (
    <section aria-label="Tasks">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900"><CalendarClock size={15} aria-hidden />Tasks</h3>
        {editable && <Btn size="sm" kind="ghost" onClick={() => setAdding((x) => !x)}><Plus size={14} aria-hidden />Add task</Btn>}
      </div>
      {adding && (
        <form className="mb-3 grid grid-cols-[1fr_auto] gap-2 rounded-sm bg-sunken p-2.5" onSubmit={async (e) => {
          e.preventDefault();
          if (!title.trim()) return;
          await run({ leadId: lead.id, title: title.trim(), dueAt: new Date(due).toISOString() }, 'Task added');
          setTitle(''); setAdding(false);
        }}>
          <input aria-label="Task" name="task" autoComplete="off" className={cx(inputCls, 'col-span-2')} placeholder="Show the POS demo…" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
          <input aria-label="Due" name="dueAt" type="datetime-local" className={cx(inputCls, 'tabular-nums')} value={due} onChange={(e) => setDue(e.target.value)} />
          <Btn kind="primary" type="submit">Add</Btn>
        </form>
      )}
      {!sorted.length && !adding && <p className="text-sm text-slate-500">No tasks. Add one so this lead shows up on the right day.</p>}
      <ul className="divide-y divide-line rounded-sm border border-line bg-white">
        {sorted.map((t) => {
          const late = !t.done && dueState({ followUpAt: t.dueAt }) === 'overdue';
          return (
            <li key={t.id} className="flex items-center gap-1 pr-3">
              <label className={cx('flex min-w-0 flex-1 items-center gap-3 py-2.5 pl-3', editable && 'cursor-pointer')}>
                <input type="checkbox" name="done" checked={t.done} disabled={!editable}
                  onChange={(e) => run({ leadId: lead.id, taskId: t.id, done: e.target.checked }, e.target.checked ? 'Done' : undefined)}
                  className="h-4 w-4 shrink-0 accent-blue-600" />
                <span className="min-w-0 flex-1">
                  <span className={cx('block truncate text-sm', t.done ? 'text-slate-500 line-through' : 'text-slate-900')}>{t.title}</span>
                  <span className={cx('block text-xs tabular-nums', late ? 'font-medium text-red-700' : 'text-slate-500')}>{whenText(t.dueAt)}{late ? ', overdue' : ''}</span>
                </span>
              </label>
              {editable && (
                <button type="button" aria-label={`Remove task ${t.title}`} onClick={() => run({ leadId: lead.id, taskId: t.id, remove: true })}
                  className="rounded-sm p-2.5 text-slate-500 hover:bg-sunken hover:text-red-700 md:p-1"><Trash2 size={14} /></button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ─── Details ───────────────────────────────────────────────────

/** Unsaved edits: ask before leaving the lead in the app, and let the browser ask on reload or tab close. */
function useUnsavedGuard(dirty: boolean) {
  const blocker = useBlocker(({ currentLocation: a, nextLocation: b }) => dirty && (a.pathname !== b.pathname || a.search !== b.search));
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  useEffect(() => { if (!dirty && blocker.state === 'blocked') blocker.reset(); }, [dirty, blocker]);
  return blocker;
}

function Details({ lead, editable, toast }: { lead: Lead; editable: boolean; toast: Toast }) {
  const init = () => ({
    businessName: lead.businessName, name: lead.name, city: lead.city, pincode: lead.pincode || '', email: lead.email || '',
    gstin: lead.gstin || '', temperature: lead.temperature, interestPlan: (lead.interestPlan || '') as Plan | '',
    expectedValue: String(lead.expectedValue || ''), metAt: (lead.metAt || '') as MetAt | '', tags: lead.tags.join(', '),
  });
  const [f, setF] = useState(init);
  const [busy, setBusy] = useState(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setF(init()), [lead.id, lead.updatedAt?.getTime()]);
  const dirty = editable && JSON.stringify(f) !== JSON.stringify(init());
  const blocker = useUnsavedGuard(dirty);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const save = async () => {
    setBusy(true);
    try {
      const r = await crmApi.updateLead(lead.id, {
        businessName: f.businessName, name: f.name, city: f.city, pincode: f.pincode, email: f.email,
        ...(f.gstin && !lead.gstin ? { gstin: f.gstin } : {}), temperature: f.temperature, interestPlan: f.interestPlan || null,
        expectedValue: Number(f.expectedValue) || 0, metAt: f.metAt || null,
        tags: f.tags.split(',').map((t) => t.trim()).filter(Boolean),
      });
      toast(r.changed ? 'Saved' : 'Nothing changed');
    } catch (e) { toast((e as Error).message, 'err'); }
    setBusy(false);
  };
  const ro = !editable;
  const field = (id: string, label: string, node: ReactNode) => (
    <div><label htmlFor={`${id}-${lead.id}`} className={labelCls}>{label}</label>{node}</div>
  );
  return (
    <section aria-label="Details" className="space-y-3">
      <Dialog open={blocker.state === 'blocked'} onClose={() => blocker.reset?.()} title="Discard your changes?" footer={<>
        <Btn onClick={() => blocker.reset?.()}>Keep editing</Btn>
        <Btn kind="danger" onClick={() => blocker.proceed?.()}>Discard changes</Btn>
      </>}>
        <p className="text-sm text-slate-700">You changed the details of {lead.businessName} and haven't saved them.</p>
      </Dialog>
      <div className="grid grid-cols-2 gap-3">
        {field('d-biz', 'Shop name', <input id={`d-biz-${lead.id}`} name="organization" autoComplete="organization" disabled={ro} className={inputCls} value={f.businessName} onChange={(e) => set('businessName', e.target.value)} />)}
        {field('d-name', "Owner's name", <input id={`d-name-${lead.id}`} name="name" autoComplete="name" disabled={ro} className={inputCls} value={f.name} onChange={(e) => set('name', e.target.value)} />)}
        {field('d-city', 'City', <input id={`d-city-${lead.id}`} name="city" autoComplete="address-level2" disabled={ro} className={inputCls} value={f.city} onChange={(e) => set('city', e.target.value)} />)}
        {field('d-pin', 'Pincode', <input id={`d-pin-${lead.id}`} name="postal-code" inputMode="numeric" maxLength={6} disabled={ro} className={cx(inputCls, 'tabular-nums')} value={f.pincode} onChange={(e) => set('pincode', e.target.value.replace(/\D/g, ''))} />)}
        {field('d-email', 'Email', <input id={`d-email-${lead.id}`} name="email" type="email" autoComplete="email" spellCheck={false} disabled={ro} className={inputCls} value={f.email} placeholder="owner@shop.in…" onChange={(e) => set('email', e.target.value)} />)}
        {field('d-gst', 'GSTIN', <input id={`d-gst-${lead.id}`} name="gstin" spellCheck={false} autoCapitalize="characters" disabled={ro || !!lead.gstin} className={cx(inputCls, 'uppercase')} value={f.gstin} placeholder="08ABCDE1234F1Z5…" onChange={(e) => set('gstin', e.target.value)} />)}
        {field('d-plan', 'Plan they want', (
          <select id={`d-plan-${lead.id}`} name="interestPlan" disabled={ro} className={cx(inputCls, 'bg-white text-slate-900')} value={f.interestPlan}
            onChange={(e) => { const p = e.target.value as Plan | ''; setF((x) => ({ ...x, interestPlan: p, expectedValue: p ? String(PLAN_PRICE[p]) : x.expectedValue })); }}>
            <option value="">Not sure yet</option>
            {PLANS.map((p) => <option key={p} value={p}>{PLAN_META[p].label}</option>)}
          </select>
        ))}
        {field('d-val', 'Value, ₹', <input id={`d-val-${lead.id}`} name="expectedValue" inputMode="numeric" disabled={ro} className={cx(inputCls, 'tabular-nums')} value={f.expectedValue} onChange={(e) => set('expectedValue', e.target.value.replace(/\D/g, ''))} />)}
        {field('d-met', 'Where you met', (
          <select id={`d-met-${lead.id}`} name="metAt" disabled={ro} className={cx(inputCls, 'bg-white text-slate-900')} value={f.metAt} onChange={(e) => set('metAt', e.target.value as MetAt)}>
            <option value="">Not set</option>
            {MET_AT.map((m) => <option key={m} value={m}>{MET_AT_LABEL[m]}</option>)}
          </select>
        ))}
        <div>
          <span className={labelCls}>How keen</span>
          <div className="flex gap-1">
            {TEMPERATURES.map((t: Temperature) => (
              <button key={t} type="button" disabled={ro} aria-pressed={f.temperature === t} onClick={() => set('temperature', t)}
                className={cx('h-10 flex-1 rounded-sm border text-xs', f.temperature === t ? 'border-blue-600 bg-blue-50' : 'border-line hover:bg-sunken')}>
                <TempBadge t={t} />
              </button>
            ))}
          </div>
        </div>
      </div>
      {field('d-tags', 'Tags, separated by commas', <input id={`d-tags-${lead.id}`} name="tags" autoComplete="off" disabled={ro} className={inputCls} value={f.tags} placeholder="expo, wholesale…" onChange={(e) => set('tags', e.target.value)} />)}
      {editable && (
        <div className="flex justify-end gap-2">
          {dirty && <Btn onClick={() => setF(init())}>Undo changes</Btn>}
          <Btn kind="primary" onClick={save} disabled={!dirty || busy}>{busy ? 'Saving…' : 'Save details'}</Btn>
        </div>
      )}
    </section>
  );
}

// ─── Ownership (admin) ─────────────────────────────────────────

function Ownership({ lead, kind, toast }: { lead: Lead; kind: ViewerKind; toast: Toast }) {
  const isAdmin = kind === 'admin';
  const staff = useStaff(isAdmin);
  const [ownerOpen, setOwnerOpen] = useState(false);
  const [giveOpen, setGiveOpen] = useState(false);
  const callers = staff.data.filter((s) => s.active);
  const row = (k: string, v: ReactNode) => (
    <div className="flex justify-between gap-3 py-1.5 text-sm"><dt className="text-slate-500">{k}</dt><dd className="min-w-0 text-right text-slate-900">{v}</dd></div>
  );
  return (
    <section aria-label="Owner" className="space-y-2">
      <dl className="divide-y divide-line rounded-sm border border-line bg-white px-3">
        {row('Owner', lead.owner.type === 'agent' ? <span className="inline-flex items-center gap-1.5"><Avatar name={lead.owner.agentName || 'P'} size={18} />{lead.owner.agentName}</span> : 'Sellar')}
        {lead.given && lead.owner.type === 'agent' && row('Given by', `${lead.given.byName}${lead.given.at ? `, ${lead.given.at.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}` : ''}${lead.given.worked ? '' : ', not worked yet'}`)}
        {row('Source', `${SOURCE_LABEL[lead.source]}${lead.sourceDetail ? `, ${lead.sourceDetail}` : ''}`)}
        {row('Arrived', <span className="tabular-nums">{lead.arrivedAt?.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span>)}
        {lead.sentToSellar && lead.owner.type === 'sellar' && row('Sent by', `${lead.sentToSellar.agentName}${lead.sentToSellar.at ? `, ${lead.sentToSellar.at.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}` : ''}`)}
        {othersOn(lead) > 0 && row('Other partners', <span className="tabular-nums">{othersOn(lead)}</span>)}
        {lead.firstResponseAt && lead.arrivedAt && row('First reply', <span className="tabular-nums">{Math.max(0, Math.round((lead.firstResponseAt.getTime() - lead.arrivedAt.getTime()) / 60000))} min</span>)}
        {lead.owner.type === 'sellar' && row('Assigned to', isAdmin ? (
          <select aria-label="Assign to" className="h-8 rounded-sm border border-slate-300 bg-white px-2 text-sm text-slate-900" value={lead.assignedTo?.uid || ''}
            onChange={async (e) => {
              try { await crmApi.assignLeads([lead.id], e.target.value || null); toast('Assigned'); } catch (er) { toast((er as Error).message, 'err'); }
            }}>
            <option value="">Nobody</option>
            {callers.map((c) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
          </select>
        ) : lead.assignedTo?.name || 'Nobody')}
      </dl>
      {isAdmin && (
        <div className="flex flex-wrap gap-2">
          {lead.owner.type === 'sellar' && !lead.system?.signedUpAt && (
            <Btn size="sm" onClick={() => setGiveOpen(true)}><Handshake size={14} aria-hidden />Give to partner…</Btn>
          )}
          <Btn size="sm" onClick={() => setOwnerOpen(true)}><ArrowRightLeft size={14} aria-hidden />Change owner…</Btn>
        </div>
      )}
      <GiveToPartnerDialog open={giveOpen} onClose={() => setGiveOpen(false)} leadIds={[lead.id]} what={lead.businessName}
        cities={[lead.city]} onDone={(msg) => toast(msg)} />
      <ChangeOwnerDialog open={ownerOpen} onClose={() => setOwnerOpen(false)} lead={lead} toast={toast} />
    </section>
  );
}

function ChangeOwnerDialog({ open, onClose, lead, toast }: { open: boolean; onClose: () => void; lead: Lead; toast: Toast }) {
  const [partners, setPartners] = useState<{ id: string; name: string; city: string }[]>([]);
  const [to, setTo] = useState('sellar');
  const [q, setQ] = useState('');
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setTo('sellar'); setReason(''); setErr(''); setQ('');
    getDocs(collection(db, 'agents'))
      .then((s) => setPartners(s.docs.map((d) => ({ id: d.id, name: d.data().name || 'Partner', city: d.data().address?.city || d.data().city || '' }))
        .sort((a, b) => a.name.localeCompare(b.name))))
      .catch(() => setErr("Couldn't load partners."));
  }, [open]);
  const shown = partners.filter((p) => !q || `${p.name} ${p.city}`.toLowerCase().includes(q.toLowerCase())).slice(0, 50);
  const go = async () => {
    if (!reason.trim()) { setErr('Say why the owner is changing.'); return; }
    setBusy(true); setErr('');
    try { await crmApi.changeOwner(lead.id, to, reason.trim()); toast('Owner changed'); onClose(); } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <Dialog open={open} onClose={onClose} title={`Change owner of ${lead.businessName}`} footer={<>
      <Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" onClick={go} disabled={busy}>{busy ? 'Saving…' : 'Change owner'}</Btn>
    </>}>
      <div className="space-y-3">
        <p className="text-sm text-slate-600">Now: {lead.owner.type === 'agent' ? lead.owner.agentName : 'Sellar'}. A partner sees it as "From Sellar". Logged in the audit trail.</p>
        <input aria-label="Find partner" name="partnerSearch" type="search" autoComplete="off" className={inputCls} placeholder="Find a partner by name or city…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="max-h-56 overflow-y-auto rounded-sm border border-line">
          {[{ id: 'sellar', name: 'Sellar', city: "Sellar's own leads" }, ...shown].map((p) => (
            <label key={p.id} className={cx('flex cursor-pointer items-center gap-2 px-3 py-2 text-sm hover:bg-sunken', to === p.id && 'bg-blue-50')}>
              <input type="radio" name="owner" value={p.id} checked={to === p.id} onChange={() => setTo(p.id)} className="accent-blue-600" />
              <span className="flex-1">{p.name}</span><span className="text-xs text-slate-500">{p.city}</span>
            </label>
          ))}
        </div>
        <div>
          <label htmlFor="owner-reason" className={labelCls}>Reason</label>
          <input id="owner-reason" name="reason" autoComplete="off" className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Sana met the owner first, see the call log…" />
        </div>
        {err && <p role="alert" className="text-sm text-red-700">{err}</p>}
      </div>
    </Dialog>
  );
}

// ─── The record ────────────────────────────────────────────────

function useMediaQuery(q: string) {
  const [m, setM] = useState(() => typeof window !== 'undefined' && window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [q]);
  return m;
}

export type RecordTab = 'activity' | 'tasks' | 'details';
const TABS: { key: RecordTab; label: string }[] = [{ key: 'activity', label: 'Activity' }, { key: 'tasks', label: 'Tasks' }, { key: 'details', label: 'Details' }];

export default function LeadRecord({ lead, kind, uid, partnerCode, toast, onClose, wide, titleAs }: {
  lead: Lead; kind: ViewerKind; uid: string; partnerCode?: string; toast: Toast; onClose?: () => void;
  /** h1 when the record is the page, h2 inside a panel. */
  titleAs?: 'h1' | 'h2';
  /** Three columns on large screens (the partner's full page). */
  wide?: boolean;
}) {
  const [tab, setTab] = useState<RecordTab>('activity');
  const lg = useMediaQuery('(min-width: 1024px)');
  const threeCol = wide && lg;
  // A partner works every lead of his own (no holds); callers work Sellar's leads.
  const editable = kind === 'admin' || kind === 'caller'
    ? !(kind === 'caller' && lead.owner.type !== 'sellar')
    : lead.owner.agentId === uid;

  const timeline = <><Composer lead={lead} toast={toast} /><Timeline leadId={lead.id} /></>;
  const tasks = <Tasks lead={lead} editable={editable} toast={toast} />;
  const details = <>{kind !== 'agent' && <Ownership lead={lead} kind={kind} toast={toast} />}<Details lead={lead} editable={editable} toast={toast} /></>;

  return (
    <div className="flex h-full min-h-0 flex-col bg-white">
      <Header lead={lead} onClose={onClose} titleAs={titleAs} />
      {!editable && kind === 'agent' && (
        <p className="flex items-center gap-2 border-b border-line bg-amber-50 px-5 py-2 text-xs text-amber-800"><Lock size={13} aria-hidden />This lead is now Sellar's, so it's read-only.</p>
      )}
      <QuickActions lead={lead} partnerCode={kind === 'agent' ? partnerCode : undefined}
        isOwner={kind === 'agent' && lead.owner.agentId === uid} toast={toast} />
      <StageBar lead={lead} editable={editable} toast={toast} />
      {threeCol ? (
        <div className="grid min-h-0 flex-1 gap-5 overflow-y-auto p-5 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="space-y-5">{editable && timeline}{!editable && <Timeline leadId={lead.id} />}</div>
          <div className="space-y-6">{tasks}{details}</div>
        </div>
      ) : (
        <>
          <div className="flex border-b border-line px-3" role="tablist" aria-label="Lead sections">
            {TABS.map((t) => (
              <button key={t.key} type="button" role="tab" id={`tab-${t.key}-${lead.id}`} aria-controls={`panel-${t.key}-${lead.id}`}
                aria-selected={tab === t.key} onClick={() => setTab(t.key)}
                className={cx('h-11 px-3 text-sm font-medium md:h-10', tab === t.key ? 'border-b-2 border-blue-600 text-blue-700' : 'text-slate-600 hover:text-slate-900')}>
                {t.label}{t.key === 'tasks' && lead.openTasks ? <span className="ml-1 tabular-nums text-xs text-slate-500">{lead.openTasks}</span> : null}
              </button>
            ))}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5">
            {/* All three stay mounted so switching tabs keeps a half-written note or unsaved details. */}
            {([['activity', editable ? timeline : <Timeline leadId={lead.id} />], ['tasks', tasks], ['details', details]] as const).map(([k, node]) => (
              <div key={k} role="tabpanel" id={`panel-${k}-${lead.id}`} aria-labelledby={`tab-${k}-${lead.id}`} hidden={tab !== k} className="space-y-5">{node}</div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

