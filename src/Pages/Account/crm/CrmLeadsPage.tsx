// Sellar leads workspace for admins and callers: saved views, filters,
// Excel-style table or Jira-style board, bulk assign, and the lead panel.
// Callers see Sellar's leads only (the query and the rules both enforce it).
import { useMemo, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { ChevronDown, Columns3, Download, Handshake, Inbox, Plus, Search, SearchX, SlidersHorizontal, Table2, Upload, UserPlus, X } from 'lucide-react';
import { useAuth } from '../../../context/auth-context';
import { isSuperAdmin } from '../../../constants/superAdmin';
import { crmApi } from '../../../lib/crm/api';
import { SOURCE_LABEL, STAGE_META, TEMP_META, boardStage, matchesSearch, moneyShort } from '../../../lib/crm/format';
import { useLead, useLeads, useSellarRole, useStaff } from '../../../lib/crm/hooks';
import { BOARD_STAGES, type Lead, type ViewerKind } from '../../../lib/crm/types';
import { ADMIN_VIEWS, adminFilter, byNextStep, summary, type AdminView } from '../../../lib/crm/views';
import { downloadCsv } from '../superAdmin/data';
import AddLeadDialog from '../../Crm/AddLeadDialog';
import ImportLeadsDialog from '../../Crm/ImportLeadsDialog';
import CheckNumberBox from '../../Crm/CheckNumberBox';
import GiveToPartnerDialog from '../../Crm/GiveToPartnerDialog';
import LeadRecord from '../../Crm/LeadRecord';
import LeadsBoard, { type Lane } from '../../Crm/LeadsBoard';
import LeadsGrid, { ADMIN_COLS } from '../../Crm/LeadsGrid';
import { Btn, EmptyState, ErrorState, Segmented, SidePanel, SkeletonRows, cx, useDismiss, useToast } from '../../Crm/ui';

type Layout = 'table' | 'board';
type OwnerF = 'all' | 'sellar' | 'agent';

export function useCrmKind(): { kind: ViewerKind | null; ready: boolean } {
  const { currentUser } = useAuth();
  const { role, ready } = useSellarRole();
  if (currentUser && isSuperAdmin(currentUser.uid)) return { kind: 'admin', ready: true };
  return { kind: role, ready };
}

const selCls = (on?: boolean) => cx('h-8 rounded-sm border bg-white px-2 text-sm outline-none focus-visible:border-blue-600',
  on ? 'border-blue-600 font-medium text-blue-800' : 'border-slate-300 text-slate-900');

// Views shown as tabs; the rest sit under More. Callers don't get the partner views.
const PINNED_ADMIN: AdminView[] = ['open', 'mine', 'unassigned', 'due_today', 'overdue'];
const PINNED_CALLER: AdminView[] = ['mine', 'open', 'due_today', 'overdue'];

function ViewTabs({ views, pinned, value, counts, onChange }: {
  views: { key: AdminView; label: string }[]; pinned: AdminView[]; value: AdminView;
  counts: Record<string, number>; onChange: (v: AdminView) => void;
}) {
  const [more, setMore] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  useDismiss(moreRef, more, () => setMore(false));
  const main = views.filter((v) => pinned.includes(v.key));
  const rest = views.filter((v) => !pinned.includes(v.key));
  const extra = rest.find((v) => v.key === value); // a More view in use shows as a tab too
  const tab = (v: { key: AdminView; label: string }) => (
    <button key={v.key} type="button" role="tab" aria-selected={value === v.key} onClick={() => onChange(v.key)}
      className={cx('-mb-px inline-flex h-11 shrink-0 items-center gap-1.5 border-b-2 px-2.5 text-sm whitespace-nowrap',
        value === v.key ? 'border-blue-600 font-medium text-blue-700' : 'border-transparent text-slate-600 hover:text-slate-900')}>
      {v.label}
      {!!counts[v.key] && <span className={cx('rounded-sm px-1.5 text-xs tabular-nums', value === v.key ? 'bg-blue-50 text-blue-700' : 'bg-sunken text-slate-500')}>{counts[v.key].toLocaleString('en-IN')}</span>}
    </button>
  );
  return (
    <div className="flex min-w-0 items-center">
      <div className="flex min-w-0 overflow-x-auto" role="tablist" aria-label="Views">
        {main.map(tab)}
        {extra && tab(extra)}
      </div>
      {rest.length > 0 && (
        <div ref={moreRef} className="relative shrink-0">
          <button type="button" onClick={() => setMore((m) => !m)} aria-expanded={more} aria-controls="crm-more-views"
            className="inline-flex h-11 items-center gap-1 px-2.5 text-sm text-slate-600 hover:text-slate-900">
            More<ChevronDown size={14} aria-hidden />
          </button>
          {more && (
            <div id="crm-more-views" className="absolute left-0 top-full z-40 mt-1 w-56 rounded-sm border border-line bg-white py-1 shadow-float">
              {rest.map((v) => (
                <button key={v.key} type="button" onClick={() => { onChange(v.key); setMore(false); }} aria-current={value === v.key ? 'true' : undefined}
                  className={cx('flex h-9 w-full items-center justify-between px-3 text-left text-sm hover:bg-sunken', value === v.key ? 'font-medium text-blue-700' : 'text-slate-700')}>
                  {v.label}<span className="text-xs tabular-nums text-slate-500">{counts[v.key]?.toLocaleString('en-IN')}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function CrmLeadsPage() {
  const { currentUser } = useAuth();
  const uid = currentUser?.uid || '';
  const { kind } = useCrmKind();
  const isAdmin = kind === 'admin';
  const [params, setParams] = useSearchParams();
  const view = (params.get('view') as AdminView) || (kind === 'caller' ? 'mine' : 'open');
  const openId = params.get('lead');
  const { pathname } = useLocation();
  // Layout, search and filters live in the URL: Back, reload and a pasted link all keep them.
  const [fallbackLayout] = useState<Layout>(() => (localStorage.getItem('crm:admin:layout') === 'board' ? 'board' : 'table'));
  const layout: Layout = params.get('layout') === 'board' ? 'board' : params.get('layout') === 'table' ? 'table' : fallbackLayout;
  // The box keeps what was typed and the URL follows it. Read back from the URL, fast typing
  // lost letters (each change started from the URL before the last one landed).
  const [q, setQText] = useState(() => params.get('q') || '');
  const owner: OwnerF = params.get('owner') === 'sellar' || params.get('owner') === 'agent' ? (params.get('owner') as OwnerF) : 'all';
  const assignee = params.get('assignee') || '';
  const stage = params.get('stage') || '';
  const temp = params.get('temp') || '';
  const source = params.get('source') || '';
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [addOpen, setAddOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const toast = useToast();

  const { data: leads, loading, error } = useLeads(kind === 'admin' ? { kind: 'all' } : kind === 'caller' ? { kind: 'sellar' } : null);
  const staff = useStaff(isAdmin);
  const { lead: openLead, loading: leadLoading, error: leadError } = useLead(openId);

  const views = ADMIN_VIEWS.filter((v) => isAdmin || v.callerToo);
  const counts = useMemo(() => Object.fromEntries(views.map((v) => [v.key, leads.filter(adminFilter(v.key, uid)).length])), [leads, views, uid]);
  const shown = useMemo(() => leads
    .filter(layout === 'board' && view === 'open' ? () => true : adminFilter(view, uid))
    .filter((l) => owner === 'all' || l.owner.type === owner)
    .filter((l) => !assignee || (assignee === 'none' ? !l.assignedTo : l.assignedTo?.uid === assignee))
    .filter((l) => !stage || boardStage(l) === stage)
    .filter((l) => !temp || l.temperature === temp)
    .filter((l) => !source || l.source === source)
    .filter((l) => matchesSearch(l, q))
    .sort(byNextStep), [leads, layout, view, uid, owner, assignee, stage, temp, source, q]);
  const s = useMemo(() => summary(shown), [shown]);

  const setParam = (k: string, v: string | null) => setParams((p) => { if (v) p.set(k, v); else p.delete(k); return p; }, { replace: k !== 'lead' });
  const openLeadById = (id: string) => setParam('lead', id);
  const hrefOf = (l: Lead) => { const p = new URLSearchParams(params); p.set('lead', l.id); return `${pathname}?${p}`; };
  const setLayout = (v: Layout) => { localStorage.setItem('crm:admin:layout', v); setParam('layout', v); };
  const setQ = (v: string) => { setQText(v); setParam('q', v); };
  const setOwner = (v: OwnerF) => setParam('owner', v === 'all' ? null : v);
  const setAssignee = (v: string) => setParam('assignee', v);
  const setStage = (v: string) => setParam('stage', v);
  const setTemp = (v: string) => setParam('temp', v);
  const setSource = (v: string) => setParam('source', v);
  const filtersOn = owner !== 'all' || assignee || stage || temp || source;
  const filterCount = [owner !== 'all', assignee, stage, temp, source].filter(Boolean).length;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersShown = filtersOpen || filterCount > 0;
  const clearFilters = () => setParams((p) => { ['owner', 'assignee', 'stage', 'temp', 'source'].forEach((k) => p.delete(k)); return p; }, { replace: true });
  const canEdit = (l: Lead) => isAdmin || l.owner.type === 'sellar';
  const callers = staff.data.filter((x) => x.active);
  const lanes: Lane[] | undefined = isAdmin && owner === 'all'
    ? [{ key: 'sellar', label: "Sellar's leads", test: (l) => l.owner.type === 'sellar' }, { key: 'agent', label: "Partners' leads", test: (l) => l.owner.type === 'agent' }]
    : undefined;

  const [giveOpen, setGiveOpen] = useState(false);
  const selectedLeads = useMemo(() => leads.filter((l) => selected.has(l.id)), [leads, selected]);
  const bulkAssign = async (to: string) => {
    try {
      const r = await crmApi.assignLeads([...selected], to === 'none' ? null : to);
      toast.show(`${r.updated} assigned${r.skipped ? `, ${r.skipped} skipped (partners' leads or no change)` : ''}`);
      setSelected(new Set());
    } catch (e) { toast.show((e as Error).message, 'err'); }
  };

  const exportCsv = () => downloadCsv(`sellar-leads-${new Date().toISOString().slice(0, 10)}.csv`,
    ['Shop', 'Owner name', 'Phone', 'GSTIN', 'City', 'Stage', 'Temperature', 'Plan', 'Value', 'Owner', 'Assigned', 'Source', 'Next step', 'Due', 'Arrived'],
    shown.map((l) => [l.businessName, l.name, l.phone10, l.gstin || '', l.city, STAGE_META[boardStage(l)].label, TEMP_META[l.temperature].label,
      l.interestPlan || '', l.expectedValue, l.owner.type === 'agent' ? l.owner.agentName : 'Sellar', l.assignedTo?.name || '',
      SOURCE_LABEL[l.source], l.nextStep || '', l.followUpAt?.toISOString() || '', l.arrivedAt?.toISOString() || '']));

  if (!kind) return <ErrorState text="You don't have access to Sellar leads." />;

  return (
    <div className="flex h-[calc(100dvh-3.5rem)] min-h-0 flex-col bg-canvas md:h-screen">
      {/* Top bar */}
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-line bg-white px-4 py-3 md:px-6">
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold text-slate-900">Leads</h1>
          <p className="text-sm tabular-nums text-slate-500">
            {shown.length} shown · {moneyShort(s.pipeline)} open{s.overdue ? `, ${s.overdue} overdue` : ''}
          </p>
        </div>
        <div className="hidden md:block"><CheckNumberBox onOpenLead={openLeadById} /></div>
        <Segmented label="Layout" value={layout} onChange={setLayout}
          options={[{ key: 'table', label: 'Table', icon: Table2 }, { key: 'board', label: 'Board', icon: Columns3 }]} />
        {isAdmin && <Btn onClick={() => setImportOpen(true)}><Upload size={16} aria-hidden />Import</Btn>}
        <Btn kind="primary" onClick={() => setAddOpen(true)}><Plus size={16} aria-hidden />Add lead</Btn>
      </div>

      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          {/* Views as tabs, search, and the filter switch: one row instead of a second sidebar. */}
          <div className="flex shrink-0 items-center gap-3 border-b border-line bg-white pl-2 pr-4 md:pl-4 md:pr-6">
            <ViewTabs views={views} pinned={isAdmin ? PINNED_ADMIN : PINNED_CALLER} value={view} counts={counts} onChange={(v) => setParam('view', v)} />
            <label className="relative ml-auto hidden shrink-0 sm:block">
              <span className="sr-only">Search leads</span>
              <Search size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" aria-hidden />
              <input type="search" name="q" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, phone, tag…"
                className="h-8 w-44 rounded-sm border border-slate-300 bg-white pl-8 pr-2 text-sm outline-none focus-visible:border-blue-600 lg:w-60" />
            </label>
            <Btn size="sm" kind={filtersShown ? 'secondary' : 'ghost'} onClick={() => setFiltersOpen((o) => !o)} aria-expanded={filtersShown} aria-controls="crm-filters"
              className={cx('shrink-0', filterCount > 0 && 'border-blue-600 text-blue-700')}>
              <SlidersHorizontal size={14} aria-hidden />Filters{filterCount > 0 && <span className="tabular-nums">{filterCount}</span>}
            </Btn>
            {isAdmin && <Btn size="sm" kind="ghost" className="hidden shrink-0 md:inline-flex" onClick={exportCsv} disabled={!shown.length}><Download size={14} aria-hidden />Export</Btn>}
          </div>

          {/* Filters: shown when switched on, or while any filter is set. */}
          {filtersShown && (
            <div id="crm-filters" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-sunken/60 px-4 py-2 md:px-6">
              <label className="relative sm:hidden">
                <span className="sr-only">Search leads</span>
                <Search size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" aria-hidden />
                <input type="search" name="q" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, phone, tag…"
                  className="h-9 w-full rounded-sm border border-slate-300 bg-white pl-8 pr-2 text-sm outline-none focus-visible:border-blue-600" />
              </label>
              {isAdmin && (
                <select aria-label="Held by" name="owner" className={selCls(owner !== 'all')} value={owner} onChange={(e) => setOwner(e.target.value as OwnerF)}>
                  <option value="all">Held by anyone</option><option value="sellar">Sellar</option><option value="agent">Partners</option>
                </select>
              )}
              {isAdmin && (
                <select aria-label="Assigned to" name="assignee" className={selCls(!!assignee)} value={assignee} onChange={(e) => setAssignee(e.target.value)}>
                  <option value="">Anyone assigned</option><option value="none">Unassigned</option>
                  {callers.map((c) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
                </select>
              )}
              <select aria-label="Stage" name="stage" className={selCls(!!stage)} value={stage} onChange={(e) => setStage(e.target.value)}>
                <option value="">Any stage</option>
                {[...BOARD_STAGES, 'not_interested' as const, 'lost' as const].map((x) => <option key={x} value={x}>{STAGE_META[x].label}</option>)}
              </select>
              <select aria-label="Temperature" name="temp" className={selCls(!!temp)} value={temp} onChange={(e) => setTemp(e.target.value)}>
                <option value="">Any temperature</option><option value="hot">Hot</option><option value="warm">Warm</option><option value="cold">Cold</option>
              </select>
              <select aria-label="Source" name="source" className={selCls(!!source)} value={source} onChange={(e) => setSource(e.target.value)}>
                <option value="">Any source</option>
                {Object.entries(SOURCE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              {filtersOn && <Btn size="sm" kind="ghost" onClick={clearFilters}><X size={14} aria-hidden />Clear filters</Btn>}
            </div>
          )}

          {/* Bulk bar */}
          {selected.size > 0 && (
            <div className="flex shrink-0 items-center gap-3 border-b border-blue-200 bg-blue-50 px-4 py-2 text-sm md:px-6" role="region" aria-label="Selected leads">
              <span className="font-medium tabular-nums text-blue-800">{selected.size} selected</span>
              {isAdmin && (
                <label className="inline-flex items-center gap-2">
                  <UserPlus size={15} className="text-blue-700" aria-hidden />
                  <select name="bulkAssign" aria-label="Assign selected to" className={selCls()} value="" onChange={(e) => e.target.value && bulkAssign(e.target.value)}>
                    <option value="">Assign to caller…</option><option value="none">Nobody</option>
                    {callers.map((c) => <option key={c.uid} value={c.uid}>{c.name}</option>)}
                  </select>
                </label>
              )}
              {isAdmin && <Btn size="sm" onClick={() => setGiveOpen(true)}><Handshake size={14} aria-hidden />Give to partner…</Btn>}
              <Btn size="sm" kind="ghost" onClick={() => setSelected(new Set())}>Clear selection</Btn>
            </div>
          )}
          <GiveToPartnerDialog open={giveOpen} onClose={() => setGiveOpen(false)} leadIds={[...selected]}
            what={selected.size === 1 ? (selectedLeads[0]?.businessName || '1 lead') : `${selected.size} leads`}
            cities={selectedLeads.map((l) => l.city)}
            onDone={(msg) => { toast.show(msg); setSelected(new Set()); }} />

          {error ? <ErrorState text={error} onRetry={() => window.location.reload()} />
            : loading ? <SkeletonRows rows={8} />
              : layout === 'board' ? (
                <LeadsBoard leads={shown} stages={BOARD_STAGES} hrefOf={hrefOf} toast={toast.show}
                  canMove={(l) => canEdit(l) && !l.system?.signedUpAt} lanes={lanes} showAssignee />
              ) : (
                <LeadsGrid leads={shown} columns={isAdmin ? ADMIN_COLS : ADMIN_COLS.filter((c) => c !== 'owner')}
                  storageKey={`crm:${kind}:grid`} hrefOf={hrefOf} canEdit={canEdit} toast={toast.show}
                  selectable={isAdmin} selected={selected} onSelect={setSelected}
                  empty={<EmptyState icon={Inbox} title="No leads in this view" body={filtersOn || q ? 'Clear the filters or search to see more.' : 'New leads from partners, the website and sign-ups land here.'} />} />
              )}
        </div>
      </div>

      <SidePanel open={!!openId} onClose={() => setParam('lead', null)} label={openLead ? openLead.businessName : 'Lead'}>
        {openLead
          ? <LeadRecord lead={openLead} kind={kind} uid={uid} toast={toast.show} onClose={() => setParam('lead', null)} />
          : leadLoading ? <SkeletonRows rows={6} />
            : <EmptyState icon={SearchX} title="Can't open this lead" body={leadError || "It was deleted, or it isn't one you can see."}
                action={<Btn onClick={() => setParam('lead', null)}>Close</Btn>} />}
      </SidePanel>
      <AddLeadDialog open={addOpen} onClose={() => setAddOpen(false)} kind={kind} onAdded={(id, msg) => { toast.show(msg); openLeadById(id); }} />
      {isAdmin && <ImportLeadsDialog open={importOpen} onClose={() => setImportOpen(false)} kind="admin" onDone={(msg) => toast.show(msg)} />}
      {toast.node}
    </div>
  );
}
