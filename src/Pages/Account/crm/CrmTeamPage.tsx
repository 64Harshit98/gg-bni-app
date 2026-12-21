// Sellar's own sales team: callers and CRM admins. Super admin only.
import { useMemo, useState } from 'react';
import { CheckCircle2, Copy, MessageCircle, UserPlus, Users } from 'lucide-react';
import { crmApi } from '../../../lib/crm/api';
import { isOpen } from '../../../lib/crm/format';
import { useLeads, useStaff } from '../../../lib/crm/hooks';
import { Avatar, Btn, ConfirmDialog, EmptyState, ErrorState, SkeletonRows, cx, inputCls, labelCls, useToast } from '../../Crm/ui';
import { useCrmKind } from './CrmLeadsPage';

export default function CrmTeamPage() {
  const { kind } = useCrmKind();
  const staff = useStaff(kind === 'admin');
  const { data: leads } = useLeads(kind === 'admin' ? { kind: 'sellar' } : null);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<'caller' | 'admin'>('caller');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // Shown once after a new login is made, so the admin can pass it on.
  const [made, setMade] = useState<{ name: string; email: string; password: string; role: string } | null>(null);
  const [off, setOff] = useState<{ email: string; name: string } | null>(null);
  const toast = useToast();

  const load = useMemo(() => {
    const m = new Map<string, { open: number; due: number }>();
    const today = new Date(); today.setHours(23, 59, 59, 999);
    for (const l of leads) {
      if (!l.assignedTo || !isOpen(l)) continue;
      const x = m.get(l.assignedTo.uid) || { open: 0, due: 0 };
      x.open++;
      if (l.followUpAt && l.followUpAt <= today) x.due++;
      m.set(l.assignedTo.uid, x);
    }
    return m;
  }, [leads]);

  if (kind !== 'admin') return <ErrorState text="Only Sellar admins can manage the team." />;

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setErr('Enter their email address.'); document.getElementById('st-email')?.focus(); return; }
    if (password && password.length < 8) { setErr('The password needs at least 8 characters.'); document.getElementById('st-password')?.focus(); return; }
    setBusy(true);
    setMade(null);
    try {
      const r = await crmApi.setStaff(email.trim(), role, name.trim() || undefined, password || undefined);
      const roleText = role === 'admin' ? 'CRM admin' : 'caller';
      if (r.created) setMade({ name: r.name, email: email.trim().toLowerCase(), password, role: roleText });
      else toast.show(`${r.name} added as ${roleText}. They already had a login (password unchanged); they need to log out and in again.`);
      setEmail(''); setName(''); setPassword('');
    } catch (er) {
      const msg = (er as Error).message;
      setErr(msg);
      if (/password/i.test(msg)) document.getElementById('st-password')?.focus();
    }
    setBusy(false);
  };

  const suggest = () => {
    const abc = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bytes = crypto.getRandomValues(new Uint32Array(10));
    setPassword(Array.from(bytes, (b) => abc[b % abc.length]).join(''));
  };

  const loginText = made && `Your Sellar login (${made.role}):\n${window.location.origin}\nEmail: ${made.email}\nPassword: ${made.password}\nPlease change the password after you log in (Forgot password on the log-in page).`;

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 md:p-8">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Sales team</h1>
        <p className="text-sm text-slate-500">Callers see and work Sellar's leads only. CRM admins see everything, partners' leads too.</p>
      </div>

      <form onSubmit={add} className="grid gap-3 rounded-sm border border-line bg-white p-4 shadow-card md:grid-cols-2 lg:grid-cols-[1.2fr_1fr_1fr_140px_auto] lg:items-start" noValidate>
        <div>
          <label htmlFor="st-email" className={labelCls}>Email</label>
          <input id="st-email" name="email" type="email" autoComplete="off" spellCheck={false} className={inputCls}
            placeholder="priya@sellar.in…" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div>
          <label htmlFor="st-name" className={labelCls}>Name <span className="font-normal text-slate-500">(optional)</span></label>
          <input id="st-name" name="name" autoComplete="off" className={inputCls} placeholder="Priya Saini…" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <div className="flex items-baseline justify-between gap-2">
            <label htmlFor="st-password" className={labelCls}>Password <span className="font-normal text-slate-500">(new login)</span></label>
            <button type="button" onClick={suggest} className="text-xs font-medium text-blue-700 hover:underline">Suggest</button>
          </div>
          <input id="st-password" name="new-password" type="text" autoComplete="new-password" spellCheck={false} autoCapitalize="off"
            className={cx(inputCls, 'font-mono')} placeholder="At least 8 characters…" value={password} onChange={(e) => setPassword(e.target.value)}
            aria-describedby="st-password-hint" />
          <p id="st-password-hint" className="mt-1 text-xs text-slate-500">Only used when this email has no Sellar login yet.</p>
        </div>
        <div>
          <label htmlFor="st-role" className={labelCls}>Role</label>
          <select id="st-role" className={cx(inputCls, 'bg-white text-slate-900')} value={role} onChange={(e) => setRole(e.target.value as 'caller' | 'admin')}>
            <option value="caller">Caller</option><option value="admin">CRM admin</option>
          </select>
        </div>
        <div className="lg:pt-6"><Btn kind="primary" type="submit" disabled={busy}><UserPlus size={16} aria-hidden />{busy ? 'Adding…' : 'Add'}</Btn></div>
        {err && <p role="alert" className="text-sm text-red-700 md:col-span-2 lg:col-span-5">{err}</p>}
      </form>

      {made && loginText && (
        <section aria-live="polite" className="rounded-sm border border-green-200 bg-green-50 p-4 text-sm">
          <p className="flex items-center gap-2 font-semibold text-green-900"><CheckCircle2 size={16} aria-hidden />Login made for {made.name}</p>
          <p className="mt-1 text-green-900">Send them these details. They log in on the usual Sellar log-in page and go straight to the leads they can work. This password is shown only now.</p>
          <pre className="mt-3 whitespace-pre-wrap rounded-sm border border-green-200 bg-white p-3 font-mono text-xs text-slate-800">{loginText}</pre>
          <div className="mt-3 flex flex-wrap gap-2">
            <Btn size="sm" onClick={async () => { await navigator.clipboard.writeText(loginText); toast.show('Copied'); }}><Copy size={14} aria-hidden />Copy</Btn>
            <a className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-line bg-white px-3 text-sm font-medium text-slate-800 hover:bg-sunken"
              href={`https://wa.me/?text=${encodeURIComponent(loginText)}`} target="_blank" rel="noreferrer"><MessageCircle size={14} aria-hidden />Send on WhatsApp</a>
            <Btn size="sm" kind="ghost" onClick={() => setMade(null)}>Done</Btn>
          </div>
        </section>
      )}

      {staff.loading ? <SkeletonRows rows={3} /> : staff.error ? <ErrorState text={staff.error} /> : !staff.data.length ? (
        <EmptyState icon={Users} title="No team members yet" body="Add the people who call Sellar's leads. Enter their email and a password: the login is made for them." />
      ) : (
        <div className="overflow-hidden rounded-sm border border-line bg-white shadow-card">
          <table className="w-full text-sm">
            <thead className="bg-sunken text-left text-xs font-semibold text-slate-600">
              <tr><th className="px-4 py-2.5">Name</th><th className="px-4 py-2.5">Role</th><th className="px-4 py-2.5 text-right">Open leads</th><th className="px-4 py-2.5 text-right">Due today</th><th className="px-4 py-2.5" /></tr>
            </thead>
            <tbody className="divide-y divide-line">
              {staff.data.sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name)).map((s) => {
                const w = load.get(s.uid);
                return (
                  <tr key={s.uid} className={cx(!s.active && 'text-slate-500')}>
                    <td className="px-4 py-3">
                      <span className="flex items-center gap-2.5"><Avatar name={s.name} size={28} />
                        <span className="min-w-0"><span className="block truncate font-medium text-slate-900">{s.name}</span><span className="block truncate text-xs text-slate-500">{s.email}</span></span>
                      </span>
                    </td>
                    <td className="px-4 py-3">{!s.active ? 'Switched off' : s.role === 'admin' ? 'CRM admin' : 'Caller'}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{w?.open ?? 0}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{w?.due ?? 0}</td>
                    <td className="px-4 py-3 text-right">
                      {s.active
                        ? <Btn size="sm" kind="danger" onClick={() => setOff({ email: s.email, name: s.name })}>Switch off…</Btn>
                        : <Btn size="sm" onClick={async () => { try { await crmApi.setStaff(s.email, s.role); toast.show(`${s.name} switched back on`); } catch (e) { toast.show((e as Error).message, 'err'); } }}>Switch on</Btn>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmDialog open={!!off} onClose={() => setOff(null)} title={`Switch off ${off?.name}`}
        body={<p>They lose access to Sellar's leads straight away. Leads assigned to them stay assigned until you move them.</p>}
        confirmLabel="Switch off" onConfirm={async () => { if (off) { await crmApi.setStaff(off.email, null); toast.show(`${off.name} switched off`); } }} />
      {toast.node}
    </div>
  );
}
