// Admin: give one or more of Sellar's leads to a partner. The partner owns them with a
// fresh hold and sees them as "From Sellar"; unworked leads come back when the hold ends.
import { useEffect, useMemo, useState } from 'react';
import { crmApi } from '../../lib/crm/api';
import { usePartnerList } from '../../lib/crm/hooks';
import { Btn, Dialog, cx, inputCls } from './ui';

export default function GiveToPartnerDialog({ open, onClose, leadIds, what, cities, onDone }: {
  open: boolean;
  onClose: () => void;
  leadIds: string[];
  /** "Gupta Mobile Point" or "12 leads". */
  what: string;
  /** Cities of the leads, so partners nearby are listed first. */
  cities: string[];
  onDone: (msg: string) => void;
}) {
  const partners = usePartnerList(open);
  const [to, setTo] = useState('');
  const [q, setQ] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setTo(''); setQ(''); setErr(''); setBusy(false); } }, [open]);

  const near = useMemo(() => new Set(cities.map((c) => c.trim().toLowerCase()).filter(Boolean)), [cities]);
  const isNear = (city: string) => near.has(city.trim().toLowerCase());
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return partners.data
      .filter((p) => !needle || `${p.name} ${p.city} ${p.code}`.toLowerCase().includes(needle))
      .sort((a, b) => Number(isNear(b.city)) - Number(isNear(a.city)) || a.name.localeCompare(b.name))
      .slice(0, 60);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [partners.data, q, near]);
  const picked = partners.data.find((p) => p.uid === to);

  const go = async () => {
    if (!picked) { setErr('Pick a partner.'); return; }
    setBusy(true); setErr('');
    try {
      const r = await crmApi.giveToPartner(leadIds, picked.uid);
      const skipped = r.skipped ? `, ${r.skipped} skipped (partners' leads or signed-up shops)` : '';
      onDone(r.updated ? `${r.updated} given to ${picked.name}${skipped}` : `Nothing given${skipped}`);
      onClose();
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  };

  return (
    <Dialog open={open} onClose={onClose} title={`Give ${what} to a partner`} footer={<>
      <Btn onClick={onClose}>Cancel</Btn>
      <Btn kind="primary" onClick={go} disabled={busy || !picked}>{busy ? 'Giving…' : picked ? `Give to ${picked.name}` : 'Give to partner'}</Btn>
    </>}>
      <div className="space-y-3">
        <p className="text-sm text-slate-600">
          The partner owns the lead with a fresh 15-day hold and sees it in their app as "From Sellar". It leaves any caller's queue.
          If they don't get the shop signed up in time, it comes back to Sellar. Partners' own leads and signed-up shops are skipped.
        </p>
        <input aria-label="Find partner" name="partnerSearch" type="search" autoComplete="off" spellCheck={false} className={inputCls}
          placeholder="Find a partner by name, city or code…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="max-h-64 overflow-y-auto rounded-sm border border-line" role="radiogroup" aria-label="Partner">
          {partners.loading ? <p className="px-3 py-4 text-sm text-slate-500">Loading partners…</p>
            : partners.error ? <p className="px-3 py-4 text-sm text-red-700">Couldn't load partners.</p>
              : !shown.length ? <p className="px-3 py-4 text-sm text-slate-500">No partner matches.</p>
                : shown.map((p) => (
                  <label key={p.uid} className={cx('flex cursor-pointer items-center gap-2 px-3 py-2 text-sm hover:bg-sunken', to === p.uid && 'bg-blue-50')}>
                    <input type="radio" name="partner" value={p.uid} checked={to === p.uid} onChange={() => setTo(p.uid)} className="accent-blue-600" />
                    <span className="min-w-0 flex-1 truncate text-slate-900">{p.name}</span>
                    {isNear(p.city) && <span className="rounded-sm bg-green-50 px-1.5 py-0.5 text-[11px] font-medium text-green-800">Same city</span>}
                    <span className="shrink-0 text-xs text-slate-500">{p.city}</span>
                  </label>
                ))}
        </div>
        {err && <p role="alert" className="text-sm text-red-700">{err}</p>}
      </div>
    </Dialog>
  );
}
