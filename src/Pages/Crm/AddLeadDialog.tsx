// Add a lead: live duplicate check on the phone, then crmCreateLead.
// Partners get a 15-day hold; Sellar staff add Sellar leads.
import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Info, Lock, XCircle } from 'lucide-react';
import { crmApi, CrmCallError } from '../../lib/crm/api';
import { MET_AT_LABEL, PLAN_META, PLAN_PRICE } from '../../lib/crm/format';
import { MET_AT, PLANS, TEMPERATURES, type CheckResult, type MetAt, type Plan, type Temperature, type ViewerKind } from '../../lib/crm/types';
import { normalizeGstin, normalizeIndianPhone } from '../../lib/phone';
import { Btn, Dialog, Segmented, cx, inputCls, labelCls } from './ui';

const TEMP_OPTS = TEMPERATURES.map((t) => ({ key: t, label: t[0].toUpperCase() + t.slice(1) }));

const CHECK_STYLE: Record<string, { cls: string; icon: typeof CheckCircle2 }> = {
  free: { cls: 'text-green-700', icon: CheckCircle2 },
  yours: { cls: 'text-blue-700', icon: Info },
  invalid: { cls: 'text-red-700', icon: XCircle },
};

/** Tomorrow 11:00 as a datetime-local value. */
const FIELD_ID: Record<string, string> = {
  phone: 'lead-phone', gstin: 'lead-gst', businessName: 'lead-biz', name: 'lead-name', city: 'lead-city', pincode: 'lead-pin',
};

function defaultFollowUp() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(11, 0, 0, 0);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export default function AddLeadDialog({ open, onClose, kind, onAdded }: {
  open: boolean; onClose: () => void; kind: ViewerKind; onAdded: (leadId: string, message: string) => void;
}) {
  const [phone, setPhone] = useState('');
  const [gstin, setGstin] = useState('');
  const [businessName, setBusinessName] = useState('');
  const [name, setName] = useState('');
  const [city, setCity] = useState('');
  const [pincode, setPincode] = useState('');
  const [metAt, setMetAt] = useState<MetAt | ''>('');
  const [plan, setPlan] = useState<Plan | ''>('');
  const [temp, setTemp] = useState<Temperature>('warm');
  const [note, setNote] = useState('');
  const [followUp, setFollowUp] = useState(defaultFollowUp);
  const [nextStep, setNextStep] = useState('Call back');
  const [check, setCheck] = useState<CheckResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [err, setErr] = useState<{ field?: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPhone(''); setGstin(''); setBusinessName(''); setName(''); setCity(''); setPincode('');
    setMetAt(''); setPlan(''); setTemp('warm'); setNote(''); setFollowUp(defaultFollowUp()); setNextStep('Call back');
    setCheck(null); setErr(null); setBusy(false);
  }, [open]);

  const phone10 = useMemo(() => normalizeIndianPhone(phone), [phone]);

  // Live duplicate check once the number is complete.
  useEffect(() => {
    setCheck(null);
    if (!phone10) return;
    let live = true;
    setChecking(true);
    const t = window.setTimeout(() => {
      crmApi.checkNumber({ phone: phone10 })
        .then((r) => live && setCheck(r))
        .catch(() => live && setCheck(null))
        .finally(() => live && setChecking(false));
    }, 350);
    return () => { live = false; window.clearTimeout(t); setChecking(false); };
  }, [phone10]);

  const blocked = !!check && check.status !== 'free';
  const digits = phone.replace(/\D/g, '');
  const phoneHint = !phone ? null
    : !phone10 && digits.length >= 10 ? { status: 'invalid', message: 'Enter a 10-digit mobile number starting with 6, 7, 8 or 9.' }
      : checking ? { status: 'checking', message: 'Checking…' }
        : check;

  // Show the error and put the cursor in the field it is about.
  const fail = (field: string | undefined, text: string) => {
    setErr({ field, text });
    const id = field && FIELD_ID[field];
    if (id) window.requestAnimationFrame(() => document.getElementById(id)?.focus());
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (!phone10) { fail('phone', 'Enter a 10-digit mobile number starting with 6, 7, 8 or 9.'); return; }
    if (checking) { fail('phone', 'Still checking this number. Try again in a moment.'); return; }
    if (blocked) { fail('phone', check!.message); return; }
    if (gstin.trim() && !normalizeGstin(gstin)) { fail('gstin', 'GSTIN should look like 08ABCDE1234F1Z5.'); return; }
    if (!businessName.trim() && !name.trim()) { fail('businessName', "Add the shop name or the owner's name."); return; }
    setBusy(true);
    try {
      const r = await crmApi.createLead({
        phone: phone10, gstin: gstin.trim() || undefined, businessName: businessName.trim(), name: name.trim(),
        city: city.trim(), pincode: pincode.trim() || undefined, metAt: metAt || null, temperature: temp,
        interestPlan: plan || null, note: note.trim() || undefined,
        followUpAt: followUp ? new Date(followUp).toISOString() : null, nextStep: nextStep.trim() || undefined,
      });
      const until = r.holdUntil ? new Date(r.holdUntil).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '';
      onAdded(r.leadId, kind === 'agent' ? `Held for you until ${until}. ${r.addedToday} of ${r.dailyCap} added today.` : 'Lead added.');
      onClose();
    } catch (e2) {
      const ce = e2 as CrmCallError;
      if (ce.check) setCheck(ce.check);
      fail(ce.field, ce.message);
      setBusy(false);
    }
  };

  const fieldErr = (f: string) => (err?.field === f ? err.text : null);

  return (
    <Dialog open={open} onClose={onClose} title="Add lead" wide footer={<>
      <Btn onClick={onClose}>Cancel</Btn>
      <Btn kind="primary" type="submit" form="crm-add-lead" disabled={busy}>{busy ? 'Adding…' : 'Add lead'}</Btn>
    </>}>
      <form id="crm-add-lead" onSubmit={submit} noValidate className="space-y-5">
        <section className="grid gap-4 md:grid-cols-2">
          <div className="md:col-span-2">
            <label htmlFor="lead-phone" className={labelCls}>Mobile number</label>
            <div className={cx('flex rounded-sm border bg-white focus-within:ring-2 focus-within:ring-blue-600/20', fieldErr('phone') ? 'border-red-400' : 'border-slate-300 focus-within:border-blue-600')}>
              <span className="flex items-center border-r border-line px-3 text-sm text-slate-500">+91</span>
              <input id="lead-phone" name="phone" type="tel" inputMode="numeric" autoComplete="tel-national" autoFocus
                className="h-10 w-full rounded-sm bg-transparent px-3 text-sm tabular-nums outline-none" placeholder="98290 41235…"
                value={phone} onChange={(e) => setPhone(e.target.value)} aria-describedby="lead-phone-check" aria-invalid={!!fieldErr('phone')} />
            </div>
            <div id="lead-phone-check" aria-live="polite" className="mt-1.5 min-h-5 text-sm">
              {phoneHint && (() => {
                const st = CHECK_STYLE[phoneHint.status] || (phoneHint.status === 'checking' ? { cls: 'text-slate-500', icon: Info } : { cls: 'text-red-700', icon: Lock });
                const Icon = st.icon;
                return <span className={cx('inline-flex items-center gap-1.5', st.cls)}><Icon size={14} aria-hidden />{phoneHint.message}</span>;
              })()}
            </div>
          </div>
          <div>
            <label htmlFor="lead-biz" className={labelCls}>Shop name</label>
            <input id="lead-biz" name="organization" autoComplete="organization" className={inputCls} placeholder="Gupta Mobile Point…"
              value={businessName} onChange={(e) => setBusinessName(e.target.value)} aria-invalid={!!fieldErr('businessName')} />
            {fieldErr('businessName') && <p className="mt-1 text-sm text-red-700">{fieldErr('businessName')}</p>}
          </div>
          <div>
            <label htmlFor="lead-name" className={labelCls}>Owner's name</label>
            <input id="lead-name" name="name" autoComplete="name" className={inputCls} placeholder="Mahesh Gupta…"
              value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <label htmlFor="lead-city" className={labelCls}>City</label>
            <input id="lead-city" name="city" autoComplete="address-level2" className={inputCls} placeholder="Jaipur…"
              value={city} onChange={(e) => setCity(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="lead-pin" className={labelCls}>Pincode <span className="font-normal text-slate-500">(optional)</span></label>
              <input id="lead-pin" name="postal-code" autoComplete="postal-code" inputMode="numeric" maxLength={6} className={cx(inputCls, 'tabular-nums')}
                placeholder="302001…" value={pincode} onChange={(e) => setPincode(e.target.value.replace(/\D/g, ''))} />
            </div>
            <div>
              <label htmlFor="lead-gst" className={labelCls}>GSTIN <span className="font-normal text-slate-500">(optional)</span></label>
              <input id="lead-gst" name="gstin" autoComplete="off" spellCheck={false} autoCapitalize="characters" className={cx(inputCls, 'uppercase')}
                placeholder="08ABCDE1234F1Z5…" value={gstin} onChange={(e) => setGstin(e.target.value)} aria-invalid={!!fieldErr('gstin')} />
            </div>
            {fieldErr('gstin') && <p className="col-span-2 -mt-1 text-sm text-red-700">{fieldErr('gstin')}</p>}
          </div>
        </section>

        <section className="grid gap-4 border-t border-line pt-4 md:grid-cols-3">
          <div>
            <label htmlFor="lead-met" className={labelCls}>Where you met</label>
            <select id="lead-met" name="metAt" className={cx(inputCls, 'bg-white text-slate-900')} value={metAt} onChange={(e) => setMetAt(e.target.value as MetAt)}>
              <option value="">Pick one</option>
              {MET_AT.map((m) => <option key={m} value={m}>{MET_AT_LABEL[m]}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="lead-plan" className={labelCls}>Plan they want</label>
            <select id="lead-plan" name="plan" className={cx(inputCls, 'bg-white text-slate-900')} value={plan} onChange={(e) => setPlan(e.target.value as Plan)}>
              <option value="">Not sure yet</option>
              {PLANS.map((p) => <option key={p} value={p}>{PLAN_META[p].label}, ₹{PLAN_PRICE[p].toLocaleString('en-IN')}</option>)}
            </select>
          </div>
          <div>
            <span className={labelCls}>How keen</span>
            <Segmented label="How keen" value={temp} options={TEMP_OPTS} onChange={setTemp} />
          </div>
        </section>

        <section className="grid gap-4 border-t border-line pt-4 md:grid-cols-2">
          <div>
            <label htmlFor="lead-next" className={labelCls}>Next step</label>
            <input id="lead-next" name="nextStep" autoComplete="off" className={inputCls} placeholder="Call back…"
              value={nextStep} onChange={(e) => setNextStep(e.target.value)} />
          </div>
          <div>
            <label htmlFor="lead-when" className={labelCls}>When</label>
            <input id="lead-when" name="followUpAt" type="datetime-local" className={cx(inputCls, 'tabular-nums')}
              value={followUp} onChange={(e) => setFollowUp(e.target.value)} />
          </div>
          <div className="md:col-span-2">
            <label htmlFor="lead-note" className={labelCls}>Note <span className="font-normal text-slate-500">(optional)</span></label>
            <textarea id="lead-note" name="note" rows={2} className={cx(inputCls, 'h-auto py-2')}
              placeholder="Uses a notebook for billing, wants GST bills…" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
        </section>

        {kind === 'agent' && (
          <p className="flex items-start gap-2 rounded-sm bg-sunken px-3 py-2.5 text-xs text-slate-600">
            <Lock size={14} className="mt-px shrink-0 text-fuchsia-700" aria-hidden />
            The lead is yours for 15 days. If the shop doesn't sign up by then, it moves to Sellar and you can't add this number again.
          </p>
        )}
        {err && !['phone', 'gstin', 'businessName'].includes(err.field || '') && <p role="alert" className="text-sm text-red-700">{err.text}</p>}
      </form>
    </Dialog>
  );
}
