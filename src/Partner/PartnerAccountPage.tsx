// Partner Account: profile, nominee, payout details, KYC upload and status, GST, partner code, log out.
// Money history lives on the Earnings page.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { doc, updateDoc } from 'firebase/firestore';
import { BadgeCheck, CircleAlert, CircleDashed, Clock, FileUp, Landmark, LogOut, Pencil, ReceiptText, ShieldCheck, UserRoundPlus, Wallet } from 'lucide-react';
import { ROUTES } from '../constants/routes.constants';
import { db } from '../lib/Firebase';
import { SaathiCallError, setPartnerGst, submitKyc } from '../lib/saathi/api';
import { uploadPartnerFile } from '../lib/saathi/upload';
import { PARTNER_AGREEMENT_URL } from '../constants/saathi';
import { Avatar, Btn, Dialog, ErrorState, SkeletonRows, cx, inputCls, labelCls, useToast } from '../Pages/Crm/ui';
import { partnerLogOut, usePartnerOutlet, type AgentRecord, type KycStatus } from './partnerData';
import { TierMedal } from './TierParts';
import { CodeBox, PayoutDetailsDialog } from './WalletParts';

const day = (d: Date | null) => (d ? d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const KIND_LABEL = { agent: 'Partner', agency: 'Agency', referral: 'Referral partner' } as const;
type Toast = (text: string, tone?: 'ok' | 'err') => void;

export default function PartnerAccountPage() {
  const { uid, wallet, progress } = usePartnerOutlet();
  const tier = progress.standing.tier;
  const toast = useToast();
  const [payoutOpen, setPayoutOpen] = useState(false);
  const [nomineeOpen, setNomineeOpen] = useState(false);
  const [gstOpen, setGstOpen] = useState(false);
  const a = wallet.agent;

  if (wallet.loading) return <div className="mx-auto w-full max-w-4xl p-4 md:p-8"><SkeletonRows rows={4} /></div>;
  if (wallet.error) return <ErrorState text={wallet.error} onRetry={() => window.location.reload()} />;
  if (!a) return <ErrorState text="We couldn't find your partner record. Message Sellar support." />;

  return (
    <div className="mx-auto w-full max-w-4xl space-y-4 p-4 md:p-8">
      <h1 className="text-xl font-semibold text-slate-900">Account</h1>

      <section aria-label="Profile" className="rounded-sm border border-line bg-white p-4 shadow-card md:p-5">
        <div className="flex items-center gap-3">
          <span className="relative">
            <Avatar name={a.name} size={48} />
            <span className="absolute -bottom-1 -right-1"><TierMedal tier={tier} size={22} /></span>
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-base font-semibold text-slate-900">{a.name}</p>
            <p className="text-sm text-slate-500">{[KIND_LABEL[a.kind], `${tier.name} tier, ${Math.round(tier.renewal * 100)}% on renewals`, a.city].filter(Boolean).join(', ')}</p>
          </div>
        </div>
        {a.status !== 'active' && (
          <p className="mt-3 flex items-start gap-2 rounded-sm bg-amber-50 px-3 py-2 text-sm text-amber-900">
            <CircleAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
            {a.status === 'locked' ? 'Your partner ID is locked. New shops can’t sign up with your code. Message Sellar support.'
              : a.status === 'removed' ? 'Your partner ID has been closed.' : 'Your partner ID is dormant: make a sale to make it active again.'}
          </p>
        )}
        <dl className="mt-4 grid gap-x-6 gap-y-3 border-t border-line pt-4 text-sm sm:grid-cols-2">
          <Field label="Phone" value={a.phone} mono />
          <Field label="Email" value={a.email} />
          <Field label="Partner since" value={day(a.joinedAt)} />
          <Field label="PAN" value={a.panLast4 ? `●●●●●●${a.panLast4}` : ''} mono />
          <Field label="Address" value={[a.address.line, a.address.city, a.address.pincode].filter(Boolean).join(', ')} />
        </dl>
        <p className="mt-3 text-xs text-slate-500">To change your name, phone, email or PAN, message Sellar support.</p>
      </section>

      <CodeBox code={a.code} toast={toast.show} />

      <KycCard uid={uid} a={a} toast={toast.show} />

      <div className="grid gap-4 md:grid-cols-2">
        <section aria-label="Payout details" className="rounded-sm border border-line bg-white p-4 shadow-card">
          <div className="flex items-center gap-2">
            <Wallet size={18} className="text-blue-600" aria-hidden />
            <h2 className="flex-1 text-sm font-semibold text-slate-900">Payout details</h2>
            <Btn size="sm" onClick={() => setPayoutOpen(true)}><Pencil size={14} aria-hidden />{a.payoutMethod ? 'Change' : 'Add'}</Btn>
          </div>
          {a.payoutMethod ? (
            <>
              <p className="mt-3 break-all font-mono text-sm text-slate-900">{a.payoutMethod}</p>
              <p className="mt-2 text-xs text-slate-500">In your own name, as on your PAN. Sellar can't send payouts to anyone else's account.</p>
            </>
          ) : (
            <p className="mt-3 text-sm text-slate-600">Add a UPI ID or bank account in your own name so Sellar can send your payouts.</p>
          )}
        </section>

        <section aria-label="GST" className="rounded-sm border border-line bg-white p-4 shadow-card">
          <div className="flex items-center gap-2">
            <ReceiptText size={18} className="text-blue-600" aria-hidden />
            <h2 className="flex-1 text-sm font-semibold text-slate-900">GST</h2>
            <Btn size="sm" onClick={() => setGstOpen(true)}><Pencil size={14} aria-hidden />Change</Btn>
          </div>
          {a.gst.registered ? (
            <>
              <p className="mt-3 font-mono text-sm text-slate-900">{a.gst.gstin}</p>
              <p className="mt-2 text-xs text-slate-500">Sellar adds 18% GST to each payout. Upload a tax invoice for every payout under Earnings.</p>
            </>
          ) : (
            <p className="mt-3 text-sm text-slate-600">Not GST registered. If you register, add your GSTIN and Sellar adds 18% GST to your payouts.</p>
          )}
        </section>
      </div>

      <section aria-label="Nominee" className="rounded-sm border border-line bg-white p-4 shadow-card">
        <div className="flex items-center gap-2">
          <UserRoundPlus size={18} className="text-blue-600" aria-hidden />
          <h2 className="flex-1 text-sm font-semibold text-slate-900">Nominee</h2>
          <Btn size="sm" onClick={() => setNomineeOpen(true)}><Pencil size={14} aria-hidden />{a.nominee.name ? 'Change' : 'Add'}</Btn>
        </div>
        <p className="mt-3 text-sm text-slate-700">
          {a.nominee.name
            ? <>{a.nominee.name}{a.nominee.relation ? `, ${a.nominee.relation}` : ''}{a.nominee.phone && <span className="ml-1 font-mono text-slate-600">{a.nominee.phone}</span>}</>
            : 'The person who gets your earnings if something happens to you.'}
        </p>
      </section>

      <div className="flex flex-wrap items-center gap-3 pb-4">
        <Btn onClick={partnerLogOut}><LogOut size={16} aria-hidden />Log out</Btn>
        <Link to={ROUTES.PARTNER_EARNINGS} className="text-sm font-medium text-blue-700 hover:underline">Earnings and payouts</Link>
      </div>

      <PayoutDetailsDialog open={payoutOpen} onClose={() => setPayoutOpen(false)} wallet={wallet} toast={toast.show} />
      <NomineeDialog open={nomineeOpen} onClose={() => setNomineeOpen(false)} uid={uid} a={a} toast={toast.show} />
      <GstDialog open={gstOpen} onClose={() => setGstOpen(false)} a={a} toast={toast.show} />
      {toast.node}
    </div>
  );
}

function Field({ label, value, mono }: { label: string; value?: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className={cx('break-words text-slate-900', mono && 'font-mono', !value && 'text-slate-500')}>{value || 'Not added'}</dd>
    </div>
  );
}

const KYC_META: Record<KycStatus, { label: string; cls: string; icon: typeof BadgeCheck }> = {
  none: { label: 'Not uploaded', cls: 'bg-slate-100 text-slate-700', icon: CircleDashed },
  submitted: { label: 'Sellar is checking', cls: 'bg-amber-50 text-amber-800', icon: Clock },
  verified: { label: 'Checked', cls: 'bg-green-50 text-green-800', icon: BadgeCheck },
  rejected: { label: 'Fix and upload again', cls: 'bg-red-50 text-red-700', icon: CircleAlert },
};

type KycKey = 'pan' | 'aadhaarFront' | 'aadhaarBack' | 'agreement';
const KYC_FILES: { key: KycKey; label: string; hint: string; optional?: boolean }[] = [
  { key: 'pan', label: 'PAN card', hint: 'Photo of the front' },
  { key: 'aadhaarFront', label: 'Aadhaar, front', hint: 'With your photo' },
  { key: 'aadhaarBack', label: 'Aadhaar, back', hint: 'With your address' },
  { key: 'agreement', label: 'Signed partner agreement', hint: 'Download it below, sign every page, upload a photo or PDF' },
];

/** KYC: upload to partnerKyc/{uid}/…, then saathiSubmitKyc. Payouts wait for Sellar's check. */
function KycCard({ uid, a, toast }: { uid: string; a: AgentRecord; toast: Toast }) {
  const [files, setFiles] = useState<Partial<Record<KycKey, File>>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const meta = KYC_META[a.kyc.status];
  const canUpload = a.kyc.status === 'none' || a.kyc.status === 'rejected';

  const send = async () => {
    if (!files.pan) return setErr('Add a photo of your PAN card.');
    if (!files.aadhaarFront || !files.aadhaarBack) return setErr('Add both sides of your Aadhaar card.');
    if (!files.agreement) return setErr('Add the partner agreement, signed by you.');
    setBusy(true); setErr('');
    try {
      const paths: Partial<Record<KycKey, string>> = {};
      for (const f of KYC_FILES) {
        const file = files[f.key];
        if (file) paths[f.key] = await uploadPartnerFile('partnerKyc', uid, f.key, file);
      }
      await submitKyc({ pan: paths.pan!, aadhaarFront: paths.aadhaarFront!, aadhaarBack: paths.aadhaarBack!, agreement: paths.agreement! });
      setFiles({});
      toast('KYC sent. Sellar checks it within 2 working days.');
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  };

  return (
    <section aria-label="KYC" className="rounded-sm border border-line bg-white p-4 shadow-card">
      <div className="flex flex-wrap items-center gap-2">
        <ShieldCheck size={18} className="text-blue-600" aria-hidden />
        <h2 className="flex-1 text-sm font-semibold text-slate-900">KYC</h2>
        <span className={cx('inline-flex h-6 items-center gap-1 rounded-sm px-2 text-xs font-medium', meta.cls)}>
          <meta.icon size={13} aria-hidden />{meta.label}
        </span>
      </div>
      {a.kyc.status === 'rejected' && a.kyc.note && (
        <p className="mt-2 rounded-sm bg-red-50 px-3 py-2 text-sm text-red-800">Sellar says: {a.kyc.note}</p>
      )}
      {a.kyc.status === 'submitted' && (
        <p className="mt-2 text-sm text-slate-600">
          Sent on {day(a.kyc.submittedAt)}. You can withdraw once Sellar has checked it.
          {a.kyc.agreementByEmail && ' Email your signed agreement to Sellar if you haven’t yet.'}
        </p>
      )}
      {a.kyc.status === 'verified' && <p className="mt-2 text-sm text-slate-600">Your documents are checked. Payouts are open.</p>}
      {canUpload && (
        <>
          <p className="mt-2 text-sm text-slate-600">
            Sellar needs all four before your first payout. Clear photos or PDFs, under 8 MB each.{' '}
            <a href={PARTNER_AGREEMENT_URL} target="_blank" rel="noopener noreferrer" className="font-medium text-blue-700 hover:underline">Download the partner agreement</a>
          </p>
          <ul className="mt-3 grid gap-2 sm:grid-cols-2">
            {KYC_FILES.map((f) => (
              <FilePick key={f.key} id={`kyc-${f.key}`} label={f.label} hint={f.hint} optional={f.optional} file={files[f.key]}
                onPick={(file) => setFiles((s) => ({ ...s, [f.key]: file }))} />
            ))}
          </ul>
          {err && <p role="alert" className="mt-2 text-sm text-red-700">{err}</p>}
          <Btn kind="primary" className="mt-3" onClick={send} disabled={busy}>
            <FileUp size={16} aria-hidden />{busy ? 'Uploading…' : 'Send for checking'}
          </Btn>
        </>
      )}
    </section>
  );
}

function FilePick({ id, label, hint, optional, file, onPick }: {
  id: string; label: string; hint: string; optional?: boolean; file?: File; onPick: (f: File | undefined) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <li className="flex items-center gap-3 rounded-sm border border-line p-2.5">
      <span className={cx('flex h-9 w-9 shrink-0 items-center justify-center rounded-sm', file ? 'bg-green-50 text-green-700' : 'bg-sunken text-slate-500')}>
        {file ? <BadgeCheck size={18} aria-hidden /> : <Landmark size={18} aria-hidden />}
      </span>
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="block text-sm font-medium text-slate-900">{label}{optional && <span className="font-normal text-slate-500"> (optional)</span>}</label>
        <p className="truncate text-xs text-slate-500">{file ? file.name : hint}</p>
      </div>
      <input ref={ref} id={id} type="file" accept="image/*,application/pdf" className="sr-only" onChange={(e) => onPick(e.target.files?.[0])} />
      <Btn size="sm" onClick={() => ref.current?.click()}>{file ? 'Change' : 'Add'}</Btn>
    </li>
  );
}

/** Nominee: the one field group partners can write themselves (firestore.rules allows nominee, address, photoURL). */
function NomineeDialog({ open, onClose, uid, a, toast }: { open: boolean; onClose: () => void; uid: string; a: AgentRecord; toast: Toast }) {
  const [name, setName] = useState('');
  const [relation, setRelation] = useState('');
  const [phone, setPhone] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) { setName(a.nominee.name); setRelation(a.nominee.relation); setPhone(a.nominee.phone); setErr(''); setBusy(false); }
  }, [open, a.nominee]);
  const save = async () => {
    const p = phone.replace(/\D/g, '').slice(-10);
    if (name.trim().length < 2) return setErr("Enter your nominee's name.");
    if (phone && !/^[6-9]\d{9}$/.test(p)) return setErr('Enter a 10-digit mobile number, or leave it empty.');
    setBusy(true); setErr('');
    try {
      await updateDoc(doc(db, 'agents', uid), { nominee: { name: name.trim(), relation: relation.trim(), phone: phone ? p : '' } });
      toast('Nominee saved'); onClose();
    } catch (e) { console.error('Nominee save failed', e); setErr("Couldn't save. Check your internet and try again."); setBusy(false); }
  };
  return (
    <Dialog open={open} onClose={onClose} title="Nominee" footer={<>
      <Btn onClick={onClose}>Cancel</Btn>
      <Btn kind="primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Btn>
    </>}>
      <div className="space-y-3">
        <div>
          <label htmlFor="nom-name" className={labelCls}>Name</label>
          <input id="nom-name" name="nominee-name" autoComplete="off" className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Sunita Sharma…" />
        </div>
        <div>
          <label htmlFor="nom-rel" className={labelCls}>Relation</label>
          <input id="nom-rel" name="nominee-relation" autoComplete="off" className={inputCls} value={relation} onChange={(e) => setRelation(e.target.value)} placeholder="Wife, son, father…" />
        </div>
        <div>
          <label htmlFor="nom-phone" className={labelCls}>Mobile (optional)</label>
          <input id="nom-phone" name="nominee-phone" type="tel" inputMode="numeric" autoComplete="off" className={cx(inputCls, 'font-mono')} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="98290 41235…" />
        </div>
        {err && <p role="alert" className="text-sm text-red-700">{err}</p>}
      </div>
    </Dialog>
  );
}

function GstDialog({ open, onClose, a, toast }: { open: boolean; onClose: () => void; a: AgentRecord; toast: Toast }) {
  const [registered, setRegistered] = useState(false);
  const [gstin, setGstin] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setRegistered(a.gst.registered); setGstin(a.gst.gstin); setErr(''); setBusy(false); } }, [open, a.gst]);
  const save = async () => {
    setBusy(true); setErr('');
    try {
      await setPartnerGst(registered, registered ? gstin.trim().toUpperCase() : undefined);
      toast(registered ? 'GSTIN saved. Payouts now add 18% GST.' : 'Saved as not GST registered');
      onClose();
    } catch (e) { setErr(e instanceof SaathiCallError ? e.message : "Couldn't save. Try again."); setBusy(false); }
  };
  return (
    <Dialog open={open} onClose={onClose} title="GST registration" footer={<>
      <Btn onClick={onClose}>Cancel</Btn>
      <Btn kind="primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Btn>
    </>}>
      <div className="space-y-3 text-sm text-slate-700">
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-0.5 h-4 w-4 accent-blue-600" checked={registered} onChange={(e) => setRegistered(e.target.checked)} />
          <span>I am GST registered. Sellar adds 18% GST to my payouts, and I upload a tax invoice for each one.</span>
        </label>
        {registered && (
          <div>
            <label htmlFor="gst-in" className={labelCls}>GSTIN</label>
            <input id="gst-in" name="gstin" autoComplete="off" spellCheck={false} autoCapitalize="characters" maxLength={15}
              className={cx(inputCls, 'font-mono uppercase')} value={gstin} onChange={(e) => setGstin(e.target.value)} placeholder="08ABCDE1234F1Z5…" />
          </div>
        )}
        {err && <p role="alert" className="text-sm text-red-700">{err}</p>}
      </div>
    </Dialog>
  );
}
