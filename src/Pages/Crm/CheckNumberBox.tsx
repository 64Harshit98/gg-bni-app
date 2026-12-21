// "Who has this number?" for the Sellar team: phone or GSTIN in, owner out.
import { useState } from 'react';
import { CheckCircle2, Lock, Search, XCircle } from 'lucide-react';
import { crmApi } from '../../lib/crm/api';
import { SOURCE_LABEL } from '../../lib/crm/format';
import type { CheckResult } from '../../lib/crm/types';
import { cx } from './ui';

export default function CheckNumberBox({ onOpenLead }: { onOpenLead?: (leadId: string) => void }) {
  const [v, setV] = useState('');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<CheckResult | null>(null);

  const run = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = v.trim();
    if (!raw) return;
    setBusy(true);
    try {
      const isGst = /[a-z]/i.test(raw);
      setRes(await crmApi.checkNumber(isGst ? { gstin: raw } : { phone: raw }));
    } catch (er) { setRes({ status: 'invalid', message: (er as Error).message }); }
    setBusy(false);
  };

  const Icon = !res ? null : res.status === 'free' ? CheckCircle2 : res.status === 'invalid' ? XCircle : Lock;
  return (
    <div className="relative">
      <form onSubmit={run} className="flex items-center" role="search" aria-label="Check a number">
        <label className="relative">
          <span className="sr-only">Check a phone number or GSTIN</span>
          <Search size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" aria-hidden />
          <input name="check" autoComplete="off" spellCheck={false} inputMode="text" value={v}
            onChange={(e) => { setV(e.target.value); setRes(null); }} placeholder="Check a number or GSTIN…"
            className="h-9 w-56 rounded-l-sm border border-slate-300 bg-white pl-8 pr-2 text-sm outline-none focus-visible:border-blue-600 lg:w-64" />
        </label>
        <button type="submit" disabled={busy} className="h-9 rounded-r-sm border border-l-0 border-slate-300 bg-sunken px-3 text-xs font-medium text-slate-700 hover:bg-white">
          {busy ? 'Checking…' : 'Check'}
        </button>
      </form>
      <div aria-live="polite">
        {res && Icon && (
          <div className="absolute right-0 top-11 z-30 w-80 rounded-sm border border-line bg-white p-3 shadow-float">
            <p className={cx('flex items-start gap-2 text-sm font-medium', res.status === 'free' ? 'text-green-700' : res.status === 'invalid' ? 'text-red-700' : 'text-slate-900')}>
              <Icon size={16} className="mt-0.5 shrink-0" aria-hidden />{res.message}
            </p>
            {res.source && (
              <p className="mt-1 pl-6 text-xs text-slate-500">
                {SOURCE_LABEL[res.source]}{res.arrivedAt ? `, arrived ${new Date(res.arrivedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}` : ''}
              </p>
            )}
            <div className="mt-2 flex justify-end gap-2 pl-6">
              {res.leadId && onOpenLead && (
                <button type="button" onClick={() => { onOpenLead(res.leadId!); setRes(null); }} className="text-xs font-medium text-blue-700 hover:underline">Open lead</button>
              )}
              <button type="button" onClick={() => setRes(null)} className="text-xs text-slate-500 hover:underline">Close</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
