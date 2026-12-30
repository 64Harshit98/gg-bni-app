// Pipeline board, Jira style: a column per stage with count and ₹ value,
// optional swimlanes, drag a card or press M on it to move it.
// Signed up and Paid are Sellar's columns: cards there can't be moved.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown, ChevronRight, Lock } from 'lucide-react';
import { crmApi } from '../../lib/crm/api';
import { PLAN_META, STAGE_META, boardStage, dueState, money, moneyShort } from '../../lib/crm/format';
import { OPEN_STAGES, type BoardStage, type Lead, type Stage } from '../../lib/crm/types';
import { stageTotals } from '../../lib/crm/views';
import { Avatar, Dialog, LeadChip, NextStep, TempBadge, cx } from './ui';

type Toast = (text: string, tone?: 'ok' | 'err') => void;

export interface Lane { key: string; label: string; test: (l: Lead) => boolean }

/** A move shown before the server confirms it. */
interface Pending { stage: Stage; ver: number; saving: boolean }

export default function LeadsBoard({ leads: live, stages, hrefOf, canMove, toast, lanes, showAssignee, wipLimits }: {
  leads: Lead[];
  stages: readonly BoardStage[];
  /** Where a card links to, so it opens in a new tab with Ctrl or Cmd too. */
  hrefOf: (l: Lead) => string;
  canMove: (l: Lead) => boolean;
  toast: Toast;
  lanes?: Lane[];
  showAssignee?: boolean;
  /** Column warning when a stage holds more than this many cards. */
  wipLimits?: Partial<Record<BoardStage, number>>;
}) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [moving, setMoving] = useState<Lead | null>(null);
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  // Cards move as soon as they're dropped; the live data catches up after the save.
  const [pending, setPending] = useState<Record<string, Pending>>({});
  const ver = useRef(0);
  const leads = useMemo(
    () => (Object.keys(pending).length ? live.map((l) => (pending[l.id] ? { ...l, stage: pending[l.id].stage } : l)) : live),
    [live, pending],
  );
  // Drop a pending move once the live lead shows it.
  useEffect(() => {
    setPending((p) => {
      const done = live.filter((l) => p[l.id] && !p[l.id].saving && l.stage === p[l.id].stage);
      if (!done.length) return p;
      const next = { ...p };
      for (const l of done) delete next[l.id];
      return next;
    });
  }, [live]);
  const totals = useMemo(() => stageTotals(leads, stages), [leads, stages]);
  const laneList: Lane[] = lanes?.length ? lanes : [{ key: 'all', label: '', test: () => true }];

  const move = async (l: Lead, to: Stage) => {
    setMoving(null);
    if (l.stage === to) return;
    const v = ++ver.current;
    setPending((p) => ({ ...p, [l.id]: { stage: to, ver: v, saving: true } }));
    const settle = (keep: boolean) => setPending((p) => {
      if (p[l.id]?.ver !== v) return p; // a later move of the same card owns it now
      const next = { ...p };
      if (keep) next[l.id] = { ...p[l.id], saving: false }; else delete next[l.id];
      return next;
    });
    try {
      await crmApi.setStage(l.id, to);
      // Keep showing the move until the live data has it, but not forever.
      settle(true);
      setTimeout(() => settle(false), 8000);
    } catch (e) {
      settle(false);
      toast(`Couldn't move ${l.businessName}: ${(e as Error).message}`, 'err');
    }
  };

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <div className="inline-flex min-w-full flex-col gap-0 p-4">
        {/* Column headers */}
        <div className="sticky top-0 z-[1] flex gap-3 bg-canvas pb-2">
          {totals.map((t) => {
            const m = STAGE_META[t.stage];
            const limit = wipLimits?.[t.stage];
            const overLimit = !!limit && t.count > limit;
            return (
              <div key={t.stage} className="w-[264px] shrink-0 rounded-sm border border-t-4 border-line px-3 py-2" style={{ borderTopColor: m.color, background: m.strong }}>
                <div className="flex items-center gap-1.5">
                  {m.system && <Lock size={12} className="text-slate-500" aria-label="Set by Sellar" />}
                  <span className="text-sm font-semibold text-slate-900">{m.label}</span>
                  <span className={cx('ml-auto rounded-sm px-1.5 text-xs tabular-nums', overLimit ? 'bg-red-50 font-medium text-red-700' : 'text-slate-700')}
                    style={overLimit ? undefined : { background: '#ffffffb3' }}
                    title={limit ? `Limit ${limit}` : undefined}>
                    {t.count}{limit ? ` / ${limit}` : ''}
                  </span>
                </div>
                <div className="text-xs tabular-nums text-slate-500">{t.stage === 'signed_up' ? 'Not paid yet' : moneyShort(t.value)}</div>
              </div>
            );
          })}
        </div>

        {laneList.map((lane) => {
          const laneLeads = leads.filter(lane.test);
          const isClosed = closed[lane.key];
          return (
            <section key={lane.key} aria-label={lane.label || 'Board'}>
              {lane.label && (
                <button type="button" onClick={() => setClosed((c) => ({ ...c, [lane.key]: !c[lane.key] }))}
                  className="sticky left-4 my-2 inline-flex items-center gap-1.5 text-sm font-semibold text-slate-800" aria-expanded={!isClosed}>
                  {isClosed ? <ChevronRight size={16} aria-hidden /> : <ChevronDown size={16} aria-hidden />}
                  {lane.label}<span className="font-normal tabular-nums text-slate-500">{laneLeads.length}</span>
                </button>
              )}
              {!isClosed && (
                <div className="flex gap-3">
                  {stages.map((s) => {
                    const cards = laneLeads.filter((l) => boardStage(l) === s);
                    const system = !!STAGE_META[s].system;
                    const dropKey = `${lane.key}:${s}`;
                    return (
                      <div key={s}
                        onDragOver={(e) => { if (!system && dragId) { e.preventDefault(); setOver(dropKey); } }}
                        onDragLeave={() => setOver((o) => (o === dropKey ? null : o))}
                        onDrop={(e) => {
                          e.preventDefault(); setOver(null);
                          const l = leads.find((x) => x.id === dragId);
                          setDragId(null);
                          if (l && !system) void move(l, s as Stage);
                        }}
                        className={cx('flex min-h-24 w-[264px] shrink-0 flex-col gap-2 rounded-sm p-1.5',
                          over === dropKey ? 'bg-blue-50 ring-2 ring-blue-600/30' : system ? 'bg-slate-100/60' : 'bg-sunken')}>
                        {cards.map((l) => (
                          <Card key={l.id} lead={l} draggable={canMove(l)} showAssignee={showAssignee} saving={!!pending[l.id]?.saving}
                            href={hrefOf(l)} onDragStart={() => setDragId(l.id)} onDragEnd={() => { setDragId(null); setOver(null); }}
                            onMoveKey={() => canMove(l) && setMoving(l)} />
                        ))}
                        {!cards.length && <p className="px-2 py-3 text-center text-xs text-slate-500">{system ? 'Set by Sellar' : 'Drop a card here'}</p>}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
      </div>

      <Dialog open={!!moving} onClose={() => setMoving(null)} title={moving ? `Move ${moving.businessName}` : ''}>
        <div className="grid gap-1">
          {[...OPEN_STAGES, 'not_interested' as Stage].map((s) => (
            <button key={s} type="button" onClick={() => moving && move(moving, s)}
              className={cx('flex h-11 items-center justify-between rounded-sm px-3 text-left text-sm hover:bg-sunken',
                moving?.stage === s ? 'font-medium text-blue-700' : s === 'not_interested' ? 'text-red-700' : 'text-slate-800')}>
              {STAGE_META[s].label}{moving?.stage === s && <span className="text-xs text-slate-500">Now here</span>}
            </button>
          ))}
        </div>
      </Dialog>
    </div>
  );
}

function Card({ lead, draggable, href, onDragStart, onDragEnd, onMoveKey, showAssignee, saving }: {
  lead: Lead; draggable: boolean; href: string; onDragStart: () => void; onDragEnd: () => void; onMoveKey: () => void; showAssignee?: boolean; saving?: boolean;
}) {
  const late = dueState(lead) === 'overdue';
  return (
    <Link to={href} draggable={draggable}
      onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', lead.id); onDragStart(); }} onDragEnd={onDragEnd}
      onKeyDown={(e) => {
        if (e.key.toLowerCase() === 'm' && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); onMoveKey(); }
      }}
      aria-keyshortcuts={draggable ? 'M' : undefined}
      aria-description={saving ? 'Saving the move' : draggable ? 'Press M to move to another stage' : undefined}
      aria-busy={saving || undefined}
      style={{ borderLeftColor: STAGE_META[boardStage(lead)].color, background: STAGE_META[boardStage(lead)].tint }}
      className={cx('block select-none rounded-sm border border-l-4 p-3 text-left shadow-card transition-shadow [-webkit-tap-highlight-color:transparent] hover:shadow-float focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600',
        late ? 'border-red-200' : 'border-line', draggable && 'active:cursor-grabbing', saving && 'opacity-70')}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-slate-900">{lead.businessName}</p>
          <p className="truncate text-xs text-slate-500">{[lead.name, lead.city].filter(Boolean).join(', ')}</p>
        </div>
        {saving ? <span className="shrink-0 text-[11px] text-slate-500">Saving…</span> : <LeadChip lead={lead} />}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <TempBadge t={lead.temperature} />
        {lead.given && !lead.given.worked && lead.owner.type === 'agent' && (
          <span className="rounded-sm bg-blue-600 px-1.5 text-[11px] font-medium text-white" title={`Given by ${lead.given.byName}, not called yet`}>From Sellar</span>
        )}
        {lead.interestPlan && <span className="text-xs tabular-nums text-slate-600">{PLAN_META[lead.interestPlan].label} {money(lead.expectedValue)}</span>}
      </div>
      <div className="mt-2 flex items-center gap-2 border-t border-line pt-2">
        <NextStep lead={lead} className="flex-1" />
        {showAssignee && (lead.owner.type === 'agent'
          ? <span className="rounded-sm bg-fuchsia-50 px-1.5 text-[11px] font-medium text-fuchsia-800" title={`Partner: ${lead.owner.agentName}`}>{lead.owner.agentName?.split(' ')[0]}</span>
          : lead.assignedTo ? <Avatar name={lead.assignedTo.name} size={20} /> : <span className="text-[11px] text-slate-500">Unassigned</span>)}
      </div>
    </Link>
  );
}
