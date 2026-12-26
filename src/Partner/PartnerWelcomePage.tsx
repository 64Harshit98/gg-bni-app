// Shown once after partner sign-up: the partner code straight away, a WhatsApp share
// of the sign-up link, and the two things needed before the first payout.
import { Link } from 'react-router-dom';
import { ArrowRight, PartyPopper, ShieldCheck, Wallet } from 'lucide-react';
import { ROUTES } from '../constants/routes.constants';
import { SkeletonRows, useToast } from '../Pages/Crm/ui';
import { usePartnerOutlet } from './partnerData';
import { CodeBox } from './WalletParts';

export default function PartnerWelcomePage() {
  const { wallet } = usePartnerOutlet();
  const toast = useToast();
  const a = wallet.agent;
  const first = (a?.name || '').split(/\s+/)[0];

  return (
    <div className="mx-auto w-full max-w-2xl space-y-4 p-4 md:p-8">
      <div className="flex items-start gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-sm bg-blue-600 text-white"><PartyPopper size={22} aria-hidden /></span>
        <div>
          <h1 className="text-xl font-semibold text-slate-900">{first ? `Welcome, ${first}` : 'Welcome to Sellar Saathi'}</h1>
          <p className="text-sm text-slate-600">You're a Sellar partner. Share your code with shops: when they sign up with it, they're yours for 30 days to pay.</p>
        </div>
      </div>

      {wallet.loading || !a?.code ? <SkeletonRows rows={2} /> : <CodeBox code={a.code} toast={toast.show} className="border-t-4 border-t-blue-600" />}

      <section aria-label="Before your first payout" className="rounded-sm border border-line bg-white p-4 shadow-card">
        <h2 className="text-sm font-semibold text-slate-900">Before your first payout</h2>
        <ul className="mt-3 divide-y divide-line">
          <Step icon={ShieldCheck} title="Upload your KYC" text="PAN and both sides of Aadhaar. Sellar checks it within 2 working days." done={a?.kyc.status === 'verified' || a?.kyc.status === 'submitted'} />
          <Step icon={Wallet} title="Add payout details" text="A UPI ID or bank account in your own name." done={!!a?.payoutMethod} />
        </ul>
        <Link to={ROUTES.PARTNER_ACCOUNT} className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-blue-700 hover:underline">
          Open Account<ArrowRight size={14} aria-hidden />
        </Link>
      </section>

      <div className="flex flex-wrap gap-2">
        <Link to={ROUTES.PARTNER_LEADS} className="inline-flex h-10 items-center gap-1.5 rounded-sm bg-blue-600 px-4 text-sm font-medium text-white hover:bg-blue-700">
          Add your first lead<ArrowRight size={16} aria-hidden />
        </Link>
        <Link to={ROUTES.PARTNER_HOME} className="inline-flex h-10 items-center rounded-sm border border-line bg-white px-4 text-sm font-medium text-slate-800 hover:bg-sunken">
          Go to Dashboard
        </Link>
      </div>
      {toast.node}
    </div>
  );
}

function Step({ icon: Icon, title, text, done }: { icon: typeof Wallet; title: string; text: string; done: boolean }) {
  return (
    <li className="flex items-start gap-3 py-2.5">
      <span className={done ? 'flex h-8 w-8 shrink-0 items-center justify-center rounded-sm bg-green-50 text-green-700' : 'flex h-8 w-8 shrink-0 items-center justify-center rounded-sm bg-sunken text-slate-600'}>
        <Icon size={16} aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-slate-900">{title}{done && <span className="ml-2 text-xs font-medium text-green-700">Done</span>}</p>
        <p className="text-xs text-slate-600">{text}</p>
      </div>
    </li>
  );
}
