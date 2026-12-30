// Partner's leads: views (All open, Hot, Signed up, Lost, Released), search, and List,
// Board or Table layouts. What is due today lives on the Today page.
// The leads come from PartnerShell, which loads them once for every partner page.
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { CheckCircle2, Columns3, Inbox, LayoutList, MessageCircle, Phone, Plus, Search, Send, Table2, Upload } from 'lucide-react';
import { ROUTES } from '../../constants/routes.constants';
import { crmApi } from '../../lib/crm/api';
import { dueState, moneyShort, phoneDisplay, telLink, waLink, matchesSearch } from '../../lib/crm/format';
import { usePartnerOutlet } from '../partnerData';
import { BOARD_STAGES, type Lead, type ReleasedLead } from '../../lib/crm/types';
import { AGENT_VIEWS, agentFilter, byNextStep, summary, type AgentView } from '../../lib/crm/views';
import AddLeadDialog from '../../Pages/Crm/AddLeadDialog';
import ImportLeadsDialog from '../../Pages/Crm/ImportLeadsDialog';
import LeadsBoard from '../../Pages/Crm/LeadsBoard';
import LeadsGrid, { AGENT_COLS } from '../../Pages/Crm/LeadsGrid';
import {
  Btn, EmptyState, ErrorState, LeadChip, NextStep, Segmented, SkeletonRows, StageChip, TempBadge, btnCls, cx, useToast,
} from '../../Pages/Crm/ui';
import { STAGE_META, boardStage } from '../../lib/crm/format';

type Layout = 'list' | 'board' | 'table';
const LAYOUTS = [
  { key: 'list' as const, label: 'List', icon: LayoutList },
  { key: 'board' as const, label: 'Board', icon: Columns3 },
  { key: 'table' as const, label: 'Table', icon: Table2 },
];
const isDesktop = () => typeof window !== 'undefined' && window.matchMedia('(min-width: 768px)').matches;
const isLayout = (v: string | null): v is Layout => v === 'list' || v === 'board' || v === 'table';
const leadHref = (l: Pick<Lead, 'id'>) => ROUTES.PARTNER_LEAD.replace(':leadId', l.id);

export default function PartnerLeadsPage() {
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  // Old links may still say view=today or overdue; those now live on the Today page.
  const urlView = params.get('view');
  const view: AgentView = AGENT_VIEWS.some((v) => v.key === urlView) ? (urlView as AgentView) : 'all';
  // Layout and search live in the URL, so Back, reload and a shared link keep them.
  const [fallbackLayout] = useState<Layout>(() => {
    const saved = localStorage.getItem('crm:partner:layout');
    return isLayout(saved) ? saved : isDesktop() ? 'board' : 'list';
  });
  const urlLayout = params.get('layout');
  const layout: Layout = isLayout(urlLayout) ? urlLayout : fallbackLayout;
  // The box keeps what was typed and the URL follows it. Read back from the URL, fast typing
  // lost letters (each change started from the URL before the last one landed).
  const [q, setQText] = useState(() => params.get('q') || '');
  const [addOpen, setAddOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [released, setReleased] = useState<{ loading: boolean; error: string | null; leads: ReleasedLead[] }>({ loading: false, error: null, leads: [] });
  const { data: leads, loading, error } = usePartnerOutlet().leads;
  const toast = useToast();

  useEffect(() => {
    if (view !== 'released') return;
    setReleased((r) => ({ ...r, loading: true, error: null }));
    crmApi.myReleased().then((r) => setReleased({ loading: false, error: null, leads: r.leads }))
      .catch((e) => setReleased({ loading: false, error: (e as Error).message, leads: [] }));
  }, [view]);

  const now = new Date();
  const s = useMemo(() => summary(leads), [leads]);
  const counts = useMemo(() => Object.fromEntries(AGENT_VIEWS.map((v) => [v.key, leads.filter(agentFilter(v.key)).length])), [leads]);
  const shown = useMemo(() => {
    // The board shows every stage, so it ignores the "open only" views except search.
    // A search from All open looks through every lead, lost and signed up included.
    const everything = (layout === 'board' && (view === 'all' || view === 'signed')) || (view === 'all' && q.trim() !== '');
    const base = everything ? leads : leads.filter(agentFilter(view, now));
    return base.filter((l) => matchesSearch(l, q)).sort(byNextStep);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leads, view, q, layout]);

  const setParam = (k: string, v: string) => setParams((p) => { if (v) p.set(k, v); else p.delete(k); return p; }, { replace: true });
  const setView = (v: AgentView) => setParam('view', v);
  const setQ = (v: string) => { setQText(v); setParam('q', v); };
  const setLayout = (v: Layout) => { localStorage.setItem('crm:partner:layout', v); setParam('layout', v); };
  // Every lead in this list is his own (no holds any more), so he can work all of them.
  const canEdit = (l: Lead) => !!l.owner.agentId;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Title, summary and actions */}
      <div className="shrink-0 border-b border-line bg-white px-4 pb-3 pt-4 md:px-6">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-semibold text-slate-900">Leads</h1>
            <p className="text-sm tabular-nums text-slate-500">
              {moneyShort(s.pipeline)} open across {s.openCount} {s.openCount === 1 ? 'lead' : 'leads'}
            </p>
          </div>
          <div className="hidden md:block"><Segmented label="Layout" value={layout} options={LAYOUTS} onChange={setLayout} /></div>
          <Btn onClick={() => setImportOpen(true)} aria-label="Import leads"><Upload size={16} aria-hidden /><span className="hidden sm:inline">Import</span></Btn>
          <Btn kind="primary" onClick={() => setAddOpen(true)}><Plus size={16} aria-hidden />Add lead</Btn>
        </div>
        <div className="mt-3 flex items-center gap-2">
          <label className="relative flex-1 md:max-w-sm">
            <span className="sr-only">Search leads</span>
            <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" aria-hidden />
            <input type="search" name="q" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, phone or tag…"
              className="h-10 w-full rounded-sm border border-slate-300 bg-white pl-9 pr-3 text-sm outline-none focus-visible:border-blue-600 focus-visible:ring-2 focus-visible:ring-blue-600/20" />
          </label>
          <div className="md:hidden"><Segmented label="Layout" value={layout === 'table' ? 'list' : layout} options={LAYOUTS.slice(0, 2)} onChange={setLayout} /></div>
        </div>
        <div className="-mx-4 mt-3 flex gap-1.5 overflow-x-auto px-4 pb-0.5 md:mx-0 md:px-0" role="tablist" aria-label="Views">
          {AGENT_VIEWS.map((v) => (
            <button key={v.key} type="button" role="tab" aria-selected={view === v.key} onClick={() => setView(v.key)}
              className={cx('inline-flex h-10 shrink-0 items-center gap-1.5 rounded-sm border px-3 text-xs font-medium md:h-8',
                view === v.key ? 'border-blue-600 bg-blue-50 text-blue-700' : 'border-line bg-white text-slate-600 hover:bg-sunken')}>
              {v.label}
              {v.key !== 'released' && <span className="tabular-nums text-slate-500">{counts[v.key]}</span>}
            </button>
          ))}
        </div>
      </div>

      {/* Body */}
      {view === 'released' ? (
        <ReleasedList {...released} />
      ) : error ? (
        <ErrorState text={error} onRetry={() => window.location.reload()} />
      ) : loading ? (
        <SkeletonRows />
      ) : !leads.length ? (
        <EmptyState icon={Inbox} title="No leads yet" body="Add the shops you meet. Other partners may have the same shop: it goes to whoever's code it signs up with."
          action={<div className="flex flex-wrap justify-center gap-2">
            <Btn kind="primary" onClick={() => setAddOpen(true)}><Plus size={16} aria-hidden />Add your first lead</Btn>
            <Btn onClick={() => setImportOpen(true)}><Upload size={16} aria-hidden />Import from Excel</Btn>
          </div>} />
      ) : layout === 'board' && view !== 'lost' ? (
        <LeadsBoard leads={shown} stages={BOARD_STAGES} hrefOf={leadHref} toast={toast.show}
          canMove={(l) => canEdit(l) && !l.system?.signedUpAt} />
      ) : layout === 'table' && isDesktop() ? (
        <LeadsGrid leads={shown} columns={AGENT_COLS} storageKey="crm:partner:grid" hrefOf={leadHref} canEdit={canEdit} toast={toast.show}
          empty={<EmptyState icon={Inbox} title="Nothing in this view" body="Try another view or clear the search." />} />
      ) : (
        <PhoneList leads={shown} view={view} />
      )}

      <AddLeadDialog open={addOpen} onClose={() => setAddOpen(false)} kind="agent"
        onAdded={(id, msg) => { toast.show(msg); nav(leadHref({ id })); }} />
      <ImportLeadsDialog open={importOpen} onClose={() => setImportOpen(false)} kind="agent" onDone={(msg) => toast.show(msg)} />
      {toast.node}
    </div>
  );
}

const GROUPS: { key: string; label: string; test: (l: Lead) => boolean }[] = [
  { key: 'overdue', label: 'Overdue', test: (l) => dueState(l) === 'overdue' },
  { key: 'today', label: 'Today', test: (l) => dueState(l) === 'today' },
  { key: 'later', label: 'Later', test: (l) => dueState(l) === 'later' },
  { key: 'none', label: 'No next step', test: (l) => dueState(l) === 'none' },
];

function PhoneList({ leads, view }: { leads: Lead[]; view: AgentView }) {
  if (!leads.length) {
    return <EmptyState icon={Inbox} title="Nothing in this view"
      body={view === 'signed' ? 'Shops you brought show here once they sign up.'
        : view === 'lost' ? "Leads you mark lost or not interested show here, and shops that signed up with someone else's code."
          : 'Try another view or clear the search.'} />;
  }
  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-4 md:px-6">
      {GROUPS.map((g) => {
        const list = leads.filter(g.test);
        if (!list.length) return null;
        return (
          <section key={g.key} aria-label={g.label}>
            <h2 className={cx('mb-2 text-xs font-semibold uppercase tracking-wide', g.key === 'overdue' ? 'text-red-700' : 'text-slate-500')}>
              {g.label} <span className="tabular-nums">{list.length}</span>
            </h2>
            <ul className="space-y-2 md:grid md:grid-cols-2 md:gap-3 md:space-y-0 xl:grid-cols-3">
              {list.map((l) => <LeadCard key={l.id} lead={l} />)}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function LeadCard({ lead }: { lead: Lead }) {
  return (
    <li className="rounded-sm border border-l-4 border-line shadow-card" style={{ borderLeftColor: STAGE_META[boardStage(lead)].color, background: STAGE_META[boardStage(lead)].tint }}>
      <Link to={leadHref(lead)} className="block w-full touch-manipulation rounded-t-sm p-3 text-left [-webkit-tap-highlight-color:transparent] hover:bg-white/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-slate-900">{lead.businessName}</p>
            <p className="truncate text-xs text-slate-500">{[lead.name, phoneDisplay(lead.phone10)].filter(Boolean).join(' · ')}</p>
          </div>
          <LeadChip lead={lead} />
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <StageChip stage={boardStage(lead)} />
          <TempBadge t={lead.temperature} />
          {lead.given && !lead.given.worked && (
            <span className="inline-flex h-6 items-center rounded-sm bg-blue-600 px-2 text-xs font-medium text-white">From Sellar</span>
          )}
        </div>
        <NextStep lead={lead} className="mt-2" />
      </Link>
      <div className="grid grid-cols-2 gap-2 border-t border-black/5 p-2">
        <a href={telLink(lead.phone10)} className={btnCls('secondary')}><Phone size={14} aria-hidden />Call</a>
        <a href={waLink(lead.phone10)} target="_blank" rel="noopener noreferrer" className={btnCls('secondary')}><MessageCircle size={14} aria-hidden />WhatsApp</a>
      </div>
    </li>
  );
}

/** Leads that moved to Sellar: the ones he sent show grey, with whether the shop has paid (his reward). */
function ReleasedList({ loading, error, leads }: { loading: boolean; error: string | null; leads: ReleasedLead[] }) {
  if (loading) return <SkeletonRows rows={3} />;
  if (error) return <ErrorState text={error} />;
  if (!leads.length) return <EmptyState icon={Send} title="Nothing sent to Sellar" body="Leads you send to Sellar show here. If one buys a plan within 12 months, you get ₹1,000 (₹200 for Calci)." />;
  const day = (iso: string | null) => (iso ? `, ${new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}` : '');
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 md:px-6">
      <p className="mb-3 text-sm text-slate-600">Sellar's team works these now. If one buys a plan within 12 months of when you sent it, you get ₹1,000 (₹200 for Calci).</p>
      <ul className="divide-y divide-line rounded-sm border border-line bg-slate-50">
        {leads.map((l) => (
          <li key={l.id} className="flex items-center gap-3 px-3 py-2.5 text-slate-500">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-slate-600">{l.businessName}</p>
              <p className="truncate text-xs">{[l.name, phoneDisplay(l.phone10), l.city].filter(Boolean).join(' · ')}</p>
            </div>
            <div className="shrink-0 text-right text-xs">
              <p>{l.status === 'sent' ? 'Sent to Sellar' : 'Moved to Sellar'}{day(l.endedAt)}</p>
              {l.paid ? <p className="inline-flex items-center gap-1 font-medium text-green-700"><CheckCircle2 size={12} aria-hidden />Paid</p>
                : l.signedUp ? <p>Signed up, not paid yet</p> : null}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
