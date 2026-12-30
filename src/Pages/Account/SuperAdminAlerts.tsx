import React, { useEffect, useMemo, useState } from 'react';
import { collection, doc, getDoc, getDocs } from 'firebase/firestore';
import { Link } from 'react-router-dom';
import { db } from '../../lib/Firebase';
import { ROUTES } from '../../constants/routes.constants';
import PageLoader from '../../Components/PageLoader';
import type { AdminAlert, AdminFlag } from './superAdmin/data';
import { ALERT_LABEL, FLAG_LABEL, ageText, fmtDateTime, loadAlerts, loadFlags, setRowDone, waLink } from './superAdmin/data';
import { Alert, Btn, Card, Chip, EmptyRow, LinkBtn, PageHeader, PageShell, Pager, SearchBox, SelectBox, StatCard } from './superAdmin/ui';

type Tab = 'alerts' | 'flags';
type Show = 'open' | 'done' | 'all';
type Who = 'all' | 'sellar' | 'agent';

const PAGE_SIZE = 25;

const companyLink = (id: string) => `${ROUTES.SUPER_ADMIN}?q=${encodeURIComponent(id)}&open=${encodeURIComponent(id)}`;

// Shops to call (hot leads, shops exporting their data) and sign-ups that need a look.
const SuperAdminAlerts: React.FC = () => {
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [alerts, setAlerts] = useState<AdminAlert[]>([]);
  const [flags, setFlags] = useState<AdminFlag[]>([]);
  const [agentNames, setAgentNames] = useState<Map<string, string>>(new Map());
  const [whatsappReady, setWhatsappReady] = useState(true);
  const [otpReady, setOtpReady] = useState(true);

  const [tab, setTab] = useState<Tab>('alerts');
  const [show, setShow] = useState<Show>('open');
  const [who, setWho] = useState<Who>('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([loadAlerts(), loadFlags(), getDocs(collection(db, 'agents')), getDoc(doc(db, 'sellarWhatsappSharedConfig', 'global'))])
      .then(([a, f, agents, shared]) => {
        const s = shared.data();
        setWhatsappReady(Boolean(s?.snaptoApiKey && s.alertTemplateName && s.alertPhone));
        // The server skips the sign-up code without these (functions/lib/index.js sharedOtpConfig).
        setOtpReady(Boolean(s?.snaptoApiKey && s.otpTemplateName));
        setAlerts(a);
        setFlags(f);
        setAgentNames(new Map(agents.docs.map(d => [d.id, d.data().name || 'Unnamed partner'])));
      })
      .catch(err => { console.error('Failed to load alerts:', err); setFailed(true); })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { setPage(0); }, [tab, show, who, search]);

  const stats = useMemo(() => ({
    sellar: alerts.filter(a => !a.done && a.assignee === 'sellar').length,
    agent: alerts.filter(a => !a.done && a.assignee === 'agent').length,
    flags: flags.filter(f => !f.done).length,
  }), [alerts, flags]);

  const agentName = (id: string | null) => (id ? agentNames.get(id) || 'Partner' : null);

  const q = search.trim().toLowerCase();
  const matches = (r: AdminAlert | AdminFlag) =>
    (show === 'all' || r.done === (show === 'done'))
    && (!q || [r.companyName, r.companyId, r.phone, agentName(r.agentId) || ''].some(v => v.toLowerCase().includes(q)));

  const alertRows = alerts.filter(a => matches(a) && (who === 'all' || a.assignee === who));
  const flagRows = flags.filter(matches);
  const total = tab === 'alerts' ? alertRows.length : flagRows.length;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const slice = <T,>(rows: T[]) => rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  const setDone = async (name: Tab, id: string, done: boolean) => {
    setBusyId(id);
    try {
      await setRowDone(name, id, done);
      if (name === 'alerts') setAlerts(prev => prev.map(a => (a.id === id ? { ...a, done } : a)));
      else setFlags(prev => prev.map(f => (f.id === id ? { ...f, done } : f)));
    } catch (err) {
      console.error(err);
      alert("Couldn't save. Check your internet and try again.");
    } finally {
      setBusyId(null);
    }
  };

  const openAlerts = (next: Who) => { setTab('alerts'); setShow('open'); setWho(next); };

  if (loading) return <PageLoader />;

  const actions = (name: Tab, row: AdminAlert | AdminFlag) => (
    <div className="flex flex-wrap gap-2 lg:justify-end">
      {row.phone && <LinkBtn href={`tel:${row.phone}`} target={undefined} variant="secondary">Call</LinkBtn>}
      {row.phone && <LinkBtn href={waLink(row.phone)} variant="green">WhatsApp</LinkBtn>}
      <Btn size="sm" variant={row.done ? 'ghost' : 'primary'} disabled={busyId === row.id} onClick={() => setDone(name, row.id, !row.done)}>
        {row.done ? 'Reopen' : name === 'alerts' ? 'Mark called' : 'Mark checked'}
      </Btn>
    </div>
  );

  const shop = (row: AdminAlert | AdminFlag) => (
    <div className="min-w-0">
      <Link to={companyLink(row.companyId)} className="font-semibold text-gray-900 hover:underline break-words">{row.companyName}</Link>
      <p className="text-xs text-gray-500"><span className="font-mono">{row.companyId}</span>{row.phone && ` · ${row.phone}`}</p>
    </div>
  );

  const when = (d: Date | null) => <span className="text-xs text-gray-500" title={fmtDateTime(d)}>{ageText(d)} ago</span>;

  const rowCls = 'grid grid-cols-1 lg:grid-cols-[1.3fr_1.6fr_1fr_auto] gap-x-4 gap-y-2 px-4 py-3 border-b border-gray-100 lg:items-center';

  return (
    <PageShell>
      <PageHeader title="Alerts & Flags" subtitle="Shops to call today, and sign-ups that need a look" />

      {failed && <Alert tone="red">Couldn't load the alerts. Check your internet and refresh the page.</Alert>}
      {!failed && !whatsappReady && (
        <Alert tone="amber" action={<Link to={ROUTES.SUPER_ADMIN_WHATSAPP} className="font-semibold underline whitespace-nowrap">Open WhatsApp Setup</Link>}>
          <b>WhatsApp alerts are not fully set up.</b> Add the API key, the alert template and the team's number under “Sellar shared number”.
        </Alert>
      )}
      {!failed && !otpReady && (
        <Alert tone="red" action={<Link to={ROUTES.SUPER_ADMIN_WHATSAPP} className="font-semibold underline whitespace-nowrap">Open WhatsApp Setup</Link>}>
          <b>Sign-up codes are off.</b> Shops that sign up with a partner's code get no WhatsApp code until the API key and the OTP template are set under “Sellar shared number”.
        </Alert>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-4">
        <StatCard dot="bg-red-600" label="Sellar to call" value={stats.sellar} sub="shops with no agent, or past the agent's 30 days"
          active={tab === 'alerts' && who === 'sellar'} onClick={() => openAlerts('sellar')} />
        <StatCard dot="bg-amber-500" label="Agents to call" value={stats.agent} sub="the shop's agent sees these too"
          active={tab === 'alerts' && who === 'agent'} onClick={() => openAlerts('agent')} />
        <StatCard dot="bg-purple-600" label="Flags to check" value={stats.flags} sub="possible duplicates and workarounds"
          active={tab === 'flags'} onClick={() => { setTab('flags'); setShow('open'); }} />
      </div>

      <Card>
        <div className="p-4 flex flex-col md:flex-row gap-3 md:items-center border-b border-gray-200">
          <div className="flex bg-gray-50 border border-gray-200 rounded-lg p-1 self-start" role="tablist">
            {(['alerts', 'flags'] as const).map(t => (
              <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
                className={`px-3 py-1.5 text-sm font-semibold rounded-md ${tab === t ? 'bg-blue-600 text-white' : 'text-gray-700 hover:bg-white'}`}>
                {t === 'alerts' ? 'Alerts' : 'Flags'}
              </button>
            ))}
          </div>
          <SearchBox className="flex-1" value={search} onChange={setSearch} placeholder="Search shop, CMP ID, phone or agent…" />
          {tab === 'alerts' && (
            <SelectBox label="Who calls" value={who} onChange={v => setWho(v as Who)}>
              <option value="all">Everyone</option><option value="sellar">Sellar</option><option value="agent">Agents</option>
            </SelectBox>
          )}
          <SelectBox label="Show" value={show} onChange={v => setShow(v as Show)}>
            <option value="open">Open</option><option value="done">Done</option><option value="all">All</option>
          </SelectBox>
        </div>

        {total === 0 && <EmptyRow>{q ? 'Nothing matches your search.' : show === 'open' ? 'Nothing open. All done.' : 'Nothing here yet.'}</EmptyRow>}

        {tab === 'alerts' && slice(alertRows).map(a => (
          <div key={a.id} className={rowCls}>
            {shop(a)}
            <div>
              <Chip cls={a.type === 'export_intent' ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'}>{ALERT_LABEL[a.type] || a.type}</Chip>
              <p className="text-sm text-gray-700 mt-1">{a.message}</p>
            </div>
            <div className="text-sm text-gray-700">
              <p>{a.assignee === 'agent' ? `Agent: ${agentName(a.agentId)}` : "Sellar's team"}</p>
              <p>{when(a.createdAt)}{a.whatsapp === 'failed' && <span className="text-xs text-red-600"> · WhatsApp failed</span>}{a.whatsapp === 'not_set_up' && <span className="text-xs text-gray-500"> · Not sent on WhatsApp</span>}</p>
            </div>
            {actions('alerts', a)}
          </div>
        ))}

        {tab === 'flags' && slice(flagRows).map(f => (
          <div key={f.id} className={rowCls}>
            {shop(f)}
            <div>
              <Chip cls="bg-purple-100 text-purple-700">{FLAG_LABEL[f.type] || f.type}</Chip>
              <p className="text-sm text-gray-700 mt-1">
                {f.reason}
                {f.matchedCompanyId && <> · <Link to={companyLink(f.matchedCompanyId)} className="text-blue-600 hover:underline">see {f.matchedCompanyId}</Link></>}
              </p>
            </div>
            <div className="text-sm text-gray-700">
              <p>{f.agentId ? `Agent: ${agentName(f.agentId)}` : 'No agent'}</p>
              <p>{when(f.createdAt)}</p>
            </div>
            {actions('flags', f)}
          </div>
        ))}

        {total > 0 && <Pager page={page} pageCount={pageCount} total={total} pageSize={PAGE_SIZE} onPage={setPage} />}
      </Card>
    </PageShell>
  );
};

export default SuperAdminAlerts;
