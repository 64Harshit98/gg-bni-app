// Partner "Today": who to call, message or visit today, in order. Tick a lead to log
// what happened; on desktop the log sits beside the list with "Save and next".
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Check, CheckCircle2, ChevronDown, ExternalLink, MessageCircle, Phone, PartyPopper } from 'lucide-react';
import { ROUTES } from '../constants/routes.constants';
import { agoText, boardStage, daysSinceSignup, othersOn, phoneDisplay, telLink, timeOf, waLink, whenText } from '../lib/crm/format';
import { useActivities } from '../lib/crm/hooks';
import type { Lead } from '../lib/crm/types';
import { todayPlan, type TodayGroup } from '../lib/crm/views';
import { Composer } from '../Pages/Crm/LeadRecord';
import { EmptyState, ErrorState, SidePanel, SkeletonRows, StageChip, cx, useToast } from '../Pages/Crm/ui';
import { usePartnerOutlet } from './partnerData';

const leadHref = (l: Pick<Lead, 'id'>) => ROUTES.PARTNER_LEAD.replace(':leadId', l.id);
const isDesktop = () => window.matchMedia('(min-width: 768px)').matches;
const FIRST_SHOWN = 10;

function reason(l: Lead, g: TodayGroup, now: Date): string {
  const step = l.nextStep || 'Follow up';
  switch (g) {
    case 'overdue': return `${step}, was due ${whenText(l.followUpAt, now).replace(/^Yesterday/, 'yesterday')}`;
    case 'today': return `${step}, ${l.followUpAt ? timeOf(l.followUpAt) : 'today'}`;
    case 'given': return `Given to you by Sellar ${agoText(l.given?.at ?? null, now)}`;
    case 'new': {
      const others = othersOn(l);
      return `Added ${agoText(l.createdAt, now)}, not called yet${others ? `. ${others} other ${others === 1 ? 'partner has' : 'partners have'} it too` : ''}`;
    }
    case 'pay': {
      const d = daysSinceSignup(l, now) ?? 0;
      return `Signed up ${d === 0 ? 'today' : `${d} ${d === 1 ? 'day' : 'days'} ago`}, not paid yet`;
    }
  }
}

export default function PartnerTodayPage() {
  const { leads } = usePartnerOutlet();
  const toast = useToast();
  const nav = useNavigate();
  const { hash } = useLocation();
  const now = new Date();
  const plan = useMemo(() => todayPlan(leads.data), [leads.data]);
  const flat = useMemo(() => plan.groups.flatMap((g) => g.leads), [plan]);
  const [sel, setSel] = useState<string | null>(null);
  const [sheet, setSheet] = useState<string | null>(null);
  const [more, setMore] = useState<Record<string, boolean>>({});
  const [showDone, setShowDone] = useState(false);

  // Desktop: keep a lead picked in the side panel.
  const selected = flat.find((l) => l.id === sel) || flat[0] || null;
  const sheetLead = leads.data.find((l) => l.id === sheet) || null;
  const total = plan.left + plan.done.length;

  // Dashboard links land on a group.
  useEffect(() => {
    if (!hash || leads.loading) return;
    document.getElementById(`today-${hash.slice(1)}`)?.scrollIntoView({ block: 'start' });
  }, [hash, leads.loading]);

  const next = (id: string) => {
    const i = flat.findIndex((l) => l.id === id);
    const n = flat.slice(i + 1).concat(flat.slice(0, Math.max(0, i))).find((l) => l.id !== id);
    setSel(n?.id ?? null);
  };
  const tick = (l: Lead) => (isDesktop() ? setSel(l.id) : setSheet(l.id));
  const open = (l: Lead) => (isDesktop() ? setSel(l.id) : nav(leadHref(l)));

  return (
    <div className="flex min-h-0 flex-1">
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl p-4 md:p-8">
          <h1 className="text-xl font-semibold text-slate-900">Today</h1>
          <p className="text-sm text-slate-500">{now.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}</p>

          {total > 0 && (
            <div className="mt-4 rounded-sm border border-line bg-white p-3 shadow-card">
              <p className="text-sm text-slate-700">
                <span className="font-semibold tabular-nums text-slate-900">{plan.done.length}</span> of <span className="tabular-nums">{total}</span> done
              </p>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-sunken" role="progressbar" aria-label="Done today"
                aria-valuemin={0} aria-valuemax={total} aria-valuenow={plan.done.length}>
                <div className="h-full rounded-full bg-blue-600 transition-[width] motion-reduce:transition-none" style={{ width: `${(plan.done.length / total) * 100}%` }} />
              </div>
            </div>
          )}

          {leads.error ? <ErrorState text={leads.error} onRetry={() => window.location.reload()} />
            : leads.loading ? <SkeletonRows rows={5} />
              : plan.left === 0 ? (
                <EmptyState icon={PartyPopper} title={plan.done.length ? 'All done for today' : 'Nothing due today'}
                  body={plan.done.length ? 'Every lead on today\'s list has been worked. Set follow-ups so tomorrow is ready.' : 'No follow-ups are due and no new leads are waiting. Add the shops you meet from Leads.'}
                  action={<Link to={ROUTES.PARTNER_LEADS} className="text-sm font-medium text-blue-700 hover:underline">Go to leads</Link>} />
              ) : (
                <div className="mt-4 space-y-5">
                  {plan.groups.filter((g) => g.leads.length).map((g) => {
                    const shown = more[g.key] ? g.leads : g.leads.slice(0, FIRST_SHOWN);
                    return (
                      <section key={g.key} id={`today-${g.key}`} aria-label={g.label} className="scroll-mt-4">
                        <h2 className={cx('mb-2 text-xs font-semibold uppercase tracking-wide', g.key === 'overdue' ? 'text-red-700' : 'text-slate-500')}>
                          {g.label} <span className="tabular-nums">{g.leads.length}</span>
                        </h2>
                        <ul className="divide-y divide-line rounded-sm border border-line bg-white shadow-card">
                          {shown.map((l) => (
                            <Row key={l.id} lead={l} text={reason(l, g.key, now)} active={selected?.id === l.id}
                              onTick={() => tick(l)} onOpen={() => open(l)} />
                          ))}
                        </ul>
                        {g.leads.length > shown.length && (
                          <button type="button" onClick={() => setMore((m) => ({ ...m, [g.key]: true }))}
                            className="mt-2 text-sm font-medium text-blue-700 hover:underline">Show all {g.leads.length}</button>
                        )}
                      </section>
                    );
                  })}
                </div>
              )}

          {plan.done.length > 0 && (
            <section aria-label="Done today" className="mt-5">
              <button type="button" onClick={() => setShowDone((v) => !v)} aria-expanded={showDone}
                className="mb-2 inline-flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-slate-500 hover:text-slate-800">
                Done today <span className="tabular-nums">{plan.done.length}</span>
                <ChevronDown size={14} className={cx('transition-transform motion-reduce:transition-none', showDone && 'rotate-180')} aria-hidden />
              </button>
              {showDone && (
                <ul className="divide-y divide-line rounded-sm border border-line bg-white">
                  {plan.done.map((l) => (
                    <li key={l.id}>
                      <Link to={leadHref(l)} className="flex items-center gap-3 px-3 py-2.5 text-sm hover:bg-sunken/60">
                        <CheckCircle2 size={18} className="shrink-0 text-green-600" aria-hidden />
                        <span className="min-w-0 flex-1 truncate text-slate-700">{l.businessName}</span>
                        <span className="shrink-0 text-xs text-slate-500">{agoText(l.lastActivityAt)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </div>
      </div>

      {/* Desktop: log what happened, beside the list */}
      {selected && plan.left > 0 && (
        <aside aria-label="Log what happened" className="hidden w-[400px] shrink-0 flex-col overflow-y-auto border-l border-line bg-white md:flex">
          <LogPanel key={selected.id} lead={selected} toast={toast.show} onSaved={() => next(selected.id)} saveLabel="Save and next" />
        </aside>
      )}

      {/* Phone: bottom sheet */}
      <SidePanel open={!!sheetLead} onClose={() => setSheet(null)} label="Log what happened">
        {sheetLead && <LogPanel key={sheetLead.id} lead={sheetLead} toast={toast.show} onSaved={() => setSheet(null)} saveLabel="Save" />}
      </SidePanel>
      {toast.node}
    </div>
  );
}

function Row({ lead, text, active, onTick, onOpen }: { lead: Lead; text: string; active: boolean; onTick: () => void; onOpen: () => void }) {
  return (
    <li className={cx('flex items-start gap-3 p-3', active && 'md:bg-blue-50/60')}>
      <button type="button" onClick={onTick} aria-label={`Log what happened with ${lead.businessName}`}
        className="group mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 border-slate-300 text-transparent hover:border-blue-600 hover:text-blue-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/40">
        <Check size={14} strokeWidth={3} aria-hidden />
      </button>
      <button type="button" onClick={onOpen} className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600/40">
        <p className="break-words text-sm font-semibold text-slate-900">{lead.businessName}</p>
        <p className="mt-0.5 text-xs text-slate-600">{text}</p>
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <StageChip stage={boardStage(lead)} />
          {lead.name && <span className="truncate text-xs text-slate-500">{lead.name}</span>}
        </div>
      </button>
      <div className="flex shrink-0 gap-1.5">
        <a href={telLink(lead.phone10)} aria-label={`Call ${lead.businessName}`} title={`Call ${phoneDisplay(lead.phone10)}`}
          className="flex h-10 w-10 items-center justify-center rounded-sm border border-line text-slate-700 hover:bg-sunken md:h-9 md:w-9">
          <Phone size={16} aria-hidden />
        </a>
        <a href={waLink(lead.phone10)} target="_blank" rel="noopener noreferrer" aria-label={`WhatsApp ${lead.businessName}`}
          className="flex h-10 w-10 items-center justify-center rounded-sm border border-line text-green-700 hover:bg-sunken md:h-9 md:w-9">
          <MessageCircle size={16} aria-hidden />
        </a>
      </div>
    </li>
  );
}

const TALK = ['call', 'whatsapp', 'visit', 'note'];

function LogPanel({ lead, toast, onSaved, saveLabel }: {
  lead: Lead; toast: (t: string, tone?: 'ok' | 'err') => void; onSaved: () => void; saveLabel: string;
}) {
  const { data } = useActivities(lead.id);
  const last = data.find((a) => TALK.includes(a.type) && a.text);
  return (
    <div className="space-y-3 p-4">
      <div>
        <p className="text-xs font-medium text-slate-500">Log what happened</p>
        <h2 className="break-words text-base font-semibold text-slate-900">{lead.businessName}</h2>
        <p className="text-sm text-slate-600">{[lead.name, phoneDisplay(lead.phone10), lead.city].filter(Boolean).join(', ')}</p>
        <Link to={leadHref(lead)} className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline">
          Open lead<ExternalLink size={12} aria-hidden />
        </Link>
      </div>
      {last && (
        <div className="rounded-sm bg-sunken p-2.5 text-sm">
          <p className="text-xs text-slate-500">Last note, {agoText(last.at)}</p>
          <p className="mt-0.5 whitespace-pre-wrap break-words text-slate-800">{last.text}</p>
        </div>
      )}
      <Composer lead={lead} toast={toast} onSaved={onSaved} saveLabel={saveLabel} nextDefault />
    </div>
  );
}
