// Wallet bits shared by the partner Dashboard, Earnings and Account pages.
import { useEffect, useState } from 'react';
import { Copy, Share2, Wallet } from 'lucide-react';
import { money, signupLink } from '../lib/crm/format';
import { SaathiCallError } from '../lib/saathi/api';
import { Btn, Dialog, Segmented, cx, inputCls, labelCls } from '../Pages/Crm/ui';
import { isUpiId, type PartnerWallet } from './partnerData';

type Toast = (text: string, tone?: 'ok' | 'err') => void;
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;

/** UPI ID or bank account, in the partner's own name. Saved by saathiUpdatePayoutDetails. */
export function PayoutDetailsDialog({ open, onClose, wallet, toast }: {
  open: boolean; onClose: () => void; wallet: PartnerWallet; toast: Toast;
}) {
  const [type, setType] = useState<'upi' | 'bank'>('upi');
  const [holder, setHolder] = useState('');
  const [upi, setUpi] = useState('');
  const [account, setAccount] = useState('');
  const [account2, setAccount2] = useState('');
  const [ifsc, setIfsc] = useState('');
  const [err, setErr] = useState<{ field: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    const m = wallet.agent?.payoutMethod || '';
    setType(m.startsWith('Bank') ? 'bank' : 'upi');
    setHolder(wallet.agent?.name || '');
    setUpi(m.startsWith('UPI ') ? m.slice(4) : '');
    setAccount(''); setAccount2(''); setIfsc(''); setErr(null); setBusy(false);
  }, [open, wallet.agent?.payoutMethod, wallet.agent?.name]);

  const save = async () => {
    const h = holder.trim();
    if (h.length < 2) return setErr({ field: 'holder', text: 'Enter the name on the account, as on your PAN.' });
    if (type === 'upi' && !isUpiId(upi)) return setErr({ field: 'upiId', text: 'Enter a UPI ID like 9829041235@ybl or name@okhdfcbank.' });
    const acc = account.replace(/\s/g, '');
    if (type === 'bank') {
      if (!/^\d{9,18}$/.test(acc)) return setErr({ field: 'account', text: 'Account numbers have 9 to 18 digits.' });
      if (acc !== account2.replace(/\s/g, '')) return setErr({ field: 'account2', text: "The two account numbers don't match." });
      if (!IFSC_RE.test(ifsc.trim().toUpperCase())) return setErr({ field: 'ifsc', text: 'IFSC looks like HDFC0001234.' });
    }
    setBusy(true); setErr(null);
    try {
      await wallet.savePayoutDetails(type === 'upi'
        ? { type, upiId: upi.trim(), holder: h }
        : { type, account: acc, ifsc: ifsc.trim().toUpperCase(), holder: h });
      toast('Payout details saved');
      onClose();
    } catch (e) {
      setErr({ field: e instanceof SaathiCallError && e.field ? e.field : 'form', text: (e as Error).message });
      setBusy(false);
    }
  };

  const fieldErr = (f: string) => (err?.field === f ? err.text : '');
  const errFor = (f: string) => fieldErr(f) && <p id={`pd-${f}-err`} role="alert" className="mt-1 text-xs text-red-700">{fieldErr(f)}</p>;

  return (
    <Dialog open={open} onClose={onClose} title={wallet.agent?.payoutMethod ? 'Change payout details' : 'Add payout details'} footer={<>
      <Btn onClick={onClose}>Cancel</Btn>
      <Btn kind="primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Btn>
    </>}>
      <form className="space-y-3 text-sm text-slate-700" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <p>Sellar sends your payouts here. The account must be in your own name, the same as on your PAN.</p>
        <Segmented label="Payout method" value={type} onChange={(v) => { setType(v); setErr(null); }}
          options={[{ key: 'upi', label: 'UPI ID' }, { key: 'bank', label: 'Bank account' }]} />
        <div>
          <label htmlFor="pd-holder" className={labelCls}>Name on the account</label>
          <input id="pd-holder" name="holder" autoComplete="name" className={inputCls} value={holder}
            onChange={(e) => setHolder(e.target.value)} placeholder="Ramesh Kumar Sharma…"
            aria-invalid={!!fieldErr('holder')} aria-describedby={fieldErr('holder') ? 'pd-holder-err' : undefined} />
          {errFor('holder')}
        </div>
        {type === 'upi' ? (
          <div>
            <label htmlFor="pd-upi" className={labelCls}>UPI ID</label>
            <input id="pd-upi" name="upi" autoComplete="off" spellCheck={false} autoCapitalize="off" className={cx(inputCls, 'font-mono')}
              placeholder="9829041235@ybl…" value={upi} onChange={(e) => setUpi(e.target.value)}
              aria-invalid={!!fieldErr('upiId')} aria-describedby={fieldErr('upiId') ? 'pd-upiId-err' : undefined} />
            {errFor('upiId')}
          </div>
        ) : (
          <>
            <div>
              <label htmlFor="pd-acc" className={labelCls}>Account number</label>
              <input id="pd-acc" name="account" inputMode="numeric" autoComplete="off" spellCheck={false} className={cx(inputCls, 'font-mono')}
                placeholder="50100123456789…" value={account} onChange={(e) => setAccount(e.target.value)}
                aria-invalid={!!fieldErr('account')} aria-describedby={fieldErr('account') ? 'pd-account-err' : undefined} />
              {errFor('account')}
            </div>
            <div>
              <label htmlFor="pd-acc2" className={labelCls}>Account number again</label>
              <input id="pd-acc2" name="account2" inputMode="numeric" autoComplete="off" spellCheck={false} className={cx(inputCls, 'font-mono')}
                value={account2} onChange={(e) => setAccount2(e.target.value)} onPaste={(e) => e.preventDefault()}
                aria-invalid={!!fieldErr('account2')} aria-describedby={fieldErr('account2') ? 'pd-account2-err' : undefined} />
              {errFor('account2')}
            </div>
            <div>
              <label htmlFor="pd-ifsc" className={labelCls}>IFSC</label>
              <input id="pd-ifsc" name="ifsc" autoComplete="off" spellCheck={false} autoCapitalize="characters" className={cx(inputCls, 'font-mono uppercase')}
                placeholder="HDFC0001234…" maxLength={11} value={ifsc} onChange={(e) => setIfsc(e.target.value)}
                aria-invalid={!!fieldErr('ifsc')} aria-describedby={fieldErr('ifsc') ? 'pd-ifsc-err' : undefined} />
              {errFor('ifsc')}
            </div>
          </>
        )}
        {err?.field === 'form' && <p role="alert" className="text-sm text-red-700">{err.text}</p>}
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
    </Dialog>
  );
}

/** Withdraw everything available. The button says why when it can't be used. */
export function WithdrawButton({ wallet, toast, className, style }: { wallet: PartnerWallet; toast: Toast; className?: string; style?: React.CSSProperties }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const a = wallet.agent;
  const available = a?.balances.available || 0;
  const gstOn = !!a?.gst.registered;
  const label = wallet.openPayout ? 'Payout on its way' : 'Withdraw';

  const go = async () => {
    setBusy(true);
    try {
      const r = await wallet.withdraw();
      toast(r.status === 'awaiting_invoice'
        ? `Asked for ${money(r.net)}. Upload your GST invoice in Earnings so Sellar can send it.`
        : `Asked for ${money(r.net)}. Sellar sends it on Friday.`);
      setConfirm(false);
    } catch (e) { toast((e as Error).message, 'err'); }
    setBusy(false);
  };

  return (
    <>
      <Btn kind="primary" className={className} style={style} disabled={!!wallet.block || busy}
        title={wallet.block || undefined} onClick={() => setConfirm(true)}>
        <Wallet size={16} aria-hidden />{label}
      </Btn>
      <Dialog open={confirm} onClose={() => setConfirm(false)} title="Withdraw your balance" footer={<>
        <Btn onClick={() => setConfirm(false)}>Cancel</Btn>
        <Btn kind="primary" onClick={go} disabled={busy}>{busy ? 'Sending…' : `Withdraw ${money(available)}`}</Btn>
      </>}>
        <div className="space-y-2 text-sm text-slate-700">
          <p>
            Sellar sends <span className="font-semibold tabular-nums">{money(available)}</span>
            {gstOn ? ' plus 18% GST' : ''} to <span className="font-mono">{a?.payoutMethod}</span> in the Friday payout.
          </p>
          {gstOn && <p>You're GST registered: upload a tax invoice for this payout under Earnings, then Sellar sends it.</p>}
          <p className="text-xs text-slate-500">The UTR number shows under Earnings once it is sent.</p>
        </div>
      </Dialog>
    </>
  );
}

/** Partner code with Copy and a WhatsApp share of the sign-up link. */
export function CodeBox({ code, toast, className }: { code: string; toast: Toast; className?: string }) {
  if (!code) return null;
  const link = signupLink(code);
  const share = `Try Sellar for billing and stock. Sign up with my partner code ${code}: ${link}`;
  return (
    <div className={cx('rounded-sm border border-line bg-white p-4 shadow-card', className)}>
      <p className="text-xs font-medium text-slate-500">Your partner code</p>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <p className="mr-auto font-mono text-xl font-semibold tracking-wider text-slate-900">{code}</p>
        <Btn size="sm" onClick={async () => { await navigator.clipboard.writeText(code); toast('Code copied'); }}><Copy size={14} aria-hidden />Copy</Btn>
        <a href={`https://wa.me/?text=${encodeURIComponent(share)}`} target="_blank" rel="noopener noreferrer"
          className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-line bg-white px-3 text-sm font-medium text-slate-800 hover:bg-sunken">
          <Share2 size={14} aria-hidden />Share link
        </a>
      </div>
      <p className="mt-1 truncate text-xs text-slate-500">Ask shops to enter this code when they sign up.</p>
    </div>
  );
}
