// Sellar Saathi partner sign-up. The account is made by saathiRegisterPartner on the
// server (PAN checked once per partner, unique code, recruiter from "Referred by");
// Aadhaar and other documents are uploaded later in Account, before the first payout.
import React, { useEffect, useState } from 'react';
import { useNavigate, Link, useSearchParams } from 'react-router-dom';
import { signInWithEmailAndPassword } from 'firebase/auth';
import { ArrowRight, BadgeCheck, Building2, FileText, House, LoaderCircle, Lock, ShieldCheck, User, UserPlus, Users, Wallet } from 'lucide-react';
import { auth } from '../../lib/Firebase';
import { SaathiCallError, lookupPartnerCode, registerPartner } from '../../lib/saathi/api';
import { newEmailError } from '../../lib/email';
import { MOBILE_INPUT_MAX, typedMobile } from '../../lib/phone';
import { PARTNER_AGREEMENT_URL } from '../../constants/saathi';
import { useEmailCheck } from '../../lib/useEmailCheck';
import { ROUTES } from '../../constants/routes.constants';
import {
  AuthCard,
  AuthLayout,
  CardFooter,
  CardHeading,
  EmailField,
  ErrorBanner,
  Field,
  FormSection,
  FormSections,
  LegalNote,
  Navy,
  PANEL_MUTED,
  PasswordInput,
  TextInput,
  authBtn,
  authLink,
} from './AuthUI';

type FieldKey = 'name' | 'phone' | 'email' | 'line' | 'city' | 'pincode' | 'pan' | 'referredByCode' | 'password' | 'age18' | 'agreement';
type FieldErrors = Partial<Record<FieldKey, string>>;

const EARN_STEPS = [
  { icon: User, title: 'Sign up', text: 'Get your own partner code.', short: 'Get your code.' },
  { icon: House, title: 'Refer shops', text: 'They enter your code when they join.', short: 'They use your code.' },
  { icon: Wallet, title: 'Earn', text: 'Recurring commission on their plan.', short: 'On their plan.' },
];

const WHO_JOINS = [
  { icon: Users, text: 'Agencies and software resellers' },
  { icon: FileText, text: 'CAs, accountants and GST practitioners' },
  { icon: House, text: 'Anyone who works with shop owners' },
];

const PartnerPanel: React.FC = () => (
  <div className="flex flex-1 flex-col gap-11 px-12 pb-10 pt-12">
    <div>
      <h2 className="text-[34px] font-semibold leading-[42px] tracking-[-0.025em]">Earn recurring commission for every shop you bring.</h2>
      <p className={`mt-3 max-w-[380px] text-[15px] leading-[23px] ${PANEL_MUTED}`}>
        You already help shop owners run their business. SELLAR pays you for bringing them on.
      </p>
    </div>
    <ol className="relative grid grid-cols-3 gap-4 before:absolute before:inset-x-[18px] before:top-[17px] before:h-0.5 before:bg-white/20">
      {EARN_STEPS.map(({ icon: Icon, title, text }) => (
        <li key={title} className="relative flex flex-col gap-2">
          <span className="grid size-9 place-items-center rounded-full bg-blue-600 shadow-[0_0_0_6px_#0b1a45]">
            <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
          </span>
          <span className="text-sm font-semibold">{title}</span>
          <span className={`text-[13px] leading-[19px] ${PANEL_MUTED}`}>{text}</span>
        </li>
      ))}
    </ol>
    <div className="mt-auto">
      <p className={`mb-3.5 text-[13px] font-medium ${PANEL_MUTED}`}>Who joins</p>
      <ul className="divide-y divide-white/10">
        {WHO_JOINS.map(({ icon: Icon, text }) => (
          <li key={text} className="flex items-center gap-3 py-3 text-sm leading-5 first:pt-0">
            <Icon size={18} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
            {text}
          </li>
        ))}
      </ul>
    </div>
  </div>
);

const PartnerHero: React.FC = () => (
  <Navy label="How the partner programme works" className="flex flex-col gap-4 px-4 py-5">
    <div>
      <h1 className="text-2xl font-semibold leading-[31px] tracking-[-0.02em]">Become a SELLAR partner</h1>
      <p className={`mt-1.5 text-sm leading-5 ${PANEL_MUTED}`}>Earn recurring commission for every shop you bring.</p>
    </div>
    <ol className="grid grid-cols-3 gap-3">
      {EARN_STEPS.map(({ title, short }, i) => (
        <li key={title} className={`flex flex-col gap-1.5 text-xs leading-[17px] ${PANEL_MUTED}`}>
          <span className="grid size-[26px] place-items-center rounded-full bg-blue-600 text-xs font-semibold text-white">{i + 1}</span>
          <span className="text-[13px] font-semibold text-white">{title}</span>
          {short}
        </li>
      ))}
    </ol>
  </Navy>
);

const FIELD_ORDER: FieldKey[] = ['name', 'phone', 'email', 'line', 'city', 'pincode', 'pan', 'referredByCode', 'password', 'age18', 'agreement'];
/** Server field names that differ from the input ids. */
const SERVER_FIELD: Record<string, FieldKey> = { address: 'line' };

type CodeState = { state: 'idle' | 'checking' | 'unknown' } | { state: 'found'; name: string; city: string };

const AgentSignup: React.FC = () => {
  const navigate = useNavigate();
  const [params] = useSearchParams();

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [line, setLine] = useState('');
  const [city, setCity] = useState('');
  const [pincode, setPincode] = useState('');
  const [pan, setPan] = useState('');
  const [referredByCode, setReferredByCode] = useState(() => (params.get('ref') || '').toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 12));
  const [age18, setAge18] = useState(false);
  const [agreement, setAgreement] = useState(false);
  const [code, setCode] = useState<CodeState>({ state: 'idle' });

  const [errors, setErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const emailCheck = useEmailCheck(email, { newAccount: true });

  // Who the "Referred by" code belongs to, as the partner types it.
  useEffect(() => {
    const c = referredByCode.trim();
    if (c.length < 6) { setCode({ state: 'idle' }); return; }
    setCode({ state: 'checking' });
    let live = true;
    const t = window.setTimeout(() => {
      lookupPartnerCode(c)
        .then((r) => { if (live) setCode(r.found ? { state: 'found', name: r.name || '', city: r.city || '' } : { state: 'unknown' }); })
        .catch(() => { if (live) setCode({ state: 'idle' }); });
    }, 400);
    return () => { live = false; window.clearTimeout(t); };
  }, [referredByCode]);

  const edit = (key: FieldKey | null, setter: (v: string) => void) => (value: string) => {
    setter(value);
    if (key && errors[key]) setErrors((prev) => ({ ...prev, [key]: undefined }));
  };

  const validate = (): FieldErrors => {
    const next: FieldErrors = {};
    if (name.trim().length < 2) next.name = 'Enter your name or business name.';
    if (!/^[6-9]\d{9}$/.test(phone)) next.phone = 'Enter a 10-digit mobile number starting with 6, 7, 8 or 9.';
    const emailError = newEmailError(email);
    if (emailError) next.email = emailError;
    if (!line.trim()) next.line = 'Enter your address.';
    if (!city.trim()) next.city = 'Enter your city.';
    if (!/^\d{6}$/.test(pincode)) next.pincode = 'Pincodes have 6 digits.';
    if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) next.pan = 'PAN looks like ABCDE1234F.';
    if (referredByCode && code.state === 'unknown') next.referredByCode = 'No partner has this code. Check it, or leave it empty.';
    if (password.length < 6) next.password = 'Use at least 6 characters.';
    if (!age18) next.age18 = 'You must be 18 or older to be a partner.';
    if (!agreement) next.agreement = 'Accept the partner agreement to continue.';
    return next;
  };

  const showErrors = (next: FieldErrors) => {
    setErrors(next);
    const firstBad = FIELD_ORDER.find((k) => next[k]);
    if (firstBad) document.getElementById(firstBad)?.focus();
    return !!firstBad;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    emailCheck.reveal();
    if (showErrors(validate())) return;
    if (emailCheck.holdForTypo()) {
      document.getElementById('email')?.focus();
      return;
    }

    setLoading(true);
    try {
      await registerPartner({
        name: name.trim(),
        phone,
        email: email.trim(),
        password,
        address: { line: line.trim(), city: city.trim(), pincode, state: '' },
        pan,
        referredByCode: referredByCode.trim() || undefined,
        age18,
        agreement,
      });
      await signInWithEmailAndPassword(auth, email.trim(), password);
      navigate(ROUTES.PARTNER_WELCOME, { replace: true });
    } catch (err) {
      if (err instanceof SaathiCallError && err.field) {
        const key = (SERVER_FIELD[err.field] || err.field) as FieldKey;
        if (FIELD_ORDER.includes(key)) showErrors({ [key]: err.message });
        else setError(err.message);
      } else {
        setError((err as Error)?.message || "Couldn't create your account. Please try again.");
      }
      setLoading(false);
    }
  };

  const check = (id: 'age18' | 'agreement', checked: boolean, set: (v: boolean) => void, label: React.ReactNode) => (
    <div>
      <label htmlFor={id} className="flex items-start gap-2.5 text-sm leading-5 text-slate-700">
        <input id={id} type="checkbox" checked={checked} className="mt-0.5 size-4 shrink-0 accent-blue-600"
          aria-invalid={!!errors[id]} aria-describedby={errors[id] ? `${id}-err` : undefined}
          onChange={(e) => { set(e.target.checked); if (errors[id]) setErrors((p) => ({ ...p, [id]: undefined })); }} />
        <span>{label}</span>
      </label>
      {errors[id] && <p id={`${id}-err`} role="alert" className="ml-[26px] mt-1 text-xs text-red-700">{errors[id]}</p>}
    </div>
  );

  return (
    <AuthLayout
      panelLabel="How the partner programme works"
      panel={<PartnerPanel />}
      mobileHero={<PartnerHero />}
      headerAside={
        <>
          <span className="max-sm:hidden">Already a partner? </span>
          <Link to={ROUTES.LANDING} className={authLink}>
            Log in
          </Link>
        </>
      }
    >
      <form onSubmit={handleSubmit} noValidate className="mx-auto w-full max-w-[660px]">
        <AuthCard
          split
          footer={
            <CardFooter sticky>
              <span className="flex-1 max-lg:hidden" />
              <button type="submit" disabled={loading} aria-busy={loading} className={`${authBtn.primary} max-lg:flex-1`}>
                {loading ? (
                  <>
                    <LoaderCircle size={16} aria-hidden="true" className="animate-spin motion-reduce:animate-none" />
                    Creating your account…
                  </>
                ) : (
                  <>
                    Become a partner
                    <ArrowRight size={16} strokeWidth={1.75} aria-hidden="true" />
                  </>
                )}
              </button>
            </CardFooter>
          }
        >
          <CardHeading
            icon={Users}
            tone="pink"
            title="Become a SELLAR partner"
            subtitle="Takes about 2 minutes. Keep your PAN handy."
            className="max-lg:hidden"
          />
          <p className="text-sm leading-5 text-slate-600 lg:hidden">Takes about 2 minutes. Keep your PAN handy.</p>

          {error && <ErrorBanner>{error}</ErrorBanner>}

          <FormSections>
            <FormSection id="partner-about" icon={Building2} title="About you" note="How Sellar reaches you about your shops.">
              <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
                <Field label="Your name or business name" htmlFor="name" required error={errors.name}>
                  <TextInput
                    type="text"
                    name="name"
                    autoComplete="name"
                    placeholder="Ramesh Sharma or Sharma Software…"
                    value={name}
                    onChange={(e) => edit('name', setName)(e.target.value)}
                  />
                </Field>
                <Field label="Mobile number" htmlFor="phone" required error={errors.phone}>
                  <TextInput
                    addon="+91"
                    type="tel"
                    name="phone"
                    inputMode="numeric"
                    autoComplete="tel-national"
                    maxLength={MOBILE_INPUT_MAX}
                    placeholder="98765 43210…"
                    value={phone}
                    onChange={(e) => edit('phone', setPhone)(typedMobile(e.target.value))}
                    className="tabular-nums"
                  />
                </Field>
                <EmailField
                  value={email}
                  onChange={edit('email', setEmail)}
                  check={emailCheck}
                  error={errors.email}
                  help="You'll log in to the partner app with this."
                  className="sm:col-span-2"
                />
                <Field label="Address" htmlFor="line" required error={errors.line} className="sm:col-span-2">
                  <TextInput
                    type="text"
                    name="address"
                    autoComplete="street-address"
                    placeholder="Shop or house number, street, area…"
                    value={line}
                    onChange={(e) => edit('line', setLine)(e.target.value)}
                  />
                </Field>
                <Field label="City" htmlFor="city" required error={errors.city}>
                  <TextInput
                    type="text"
                    name="city"
                    autoComplete="address-level2"
                    placeholder="Jaipur…"
                    value={city}
                    onChange={(e) => edit('city', setCity)(e.target.value)}
                  />
                </Field>
                <Field label="Pincode" htmlFor="pincode" required error={errors.pincode}>
                  <TextInput
                    type="text"
                    name="pincode"
                    inputMode="numeric"
                    autoComplete="postal-code"
                    maxLength={6}
                    placeholder="302001…"
                    value={pincode}
                    onChange={(e) => edit('pincode', setPincode)(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    className="tabular-nums"
                  />
                </Field>
              </div>
            </FormSection>

            <FormSection id="partner-identity" icon={ShieldCheck} tone="amber" title="PAN" note="One partner account per PAN. Upload Aadhaar later, before your first payout." badge="required">
              <Field label="PAN number" htmlFor="pan" required error={errors.pan} className="sm:max-w-[300px]">
                <TextInput
                  type="text"
                  name="pan"
                  maxLength={10}
                  autoComplete="off"
                  spellCheck={false}
                  autoCapitalize="characters"
                  placeholder="ABCDE1234F…"
                  value={pan}
                  onChange={(e) => edit('pan', setPan)(e.target.value.toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 10))}
                  className="tabular-nums uppercase tracking-[0.04em]"
                />
              </Field>
            </FormSection>

            <FormSection id="partner-referred" icon={UserPlus} title="Referred by" note="The partner who told you about Sellar Saathi, if any." badge="optional">
              <Field label="Partner code" htmlFor="referredByCode" error={errors.referredByCode} className="sm:max-w-[300px]">
                <TextInput
                  type="text"
                  name="referred-by"
                  autoComplete="off"
                  spellCheck={false}
                  autoCapitalize="characters"
                  maxLength={12}
                  placeholder="RAME4521…"
                  value={referredByCode}
                  onChange={(e) => edit('referredByCode', setReferredByCode)(e.target.value.toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 12))}
                  className="uppercase tracking-[0.04em]"
                />
              </Field>
              <p aria-live="polite" className="mt-1.5 min-h-5 text-sm">
                {code.state === 'checking' && <span className="text-slate-500">Checking the code…</span>}
                {code.state === 'found' && (
                  <span className="inline-flex items-center gap-1.5 text-green-800">
                    <BadgeCheck size={16} aria-hidden="true" />Partner: {code.name}{code.city ? `, ${code.city}` : ''}
                  </span>
                )}
                {code.state === 'unknown' && !errors.referredByCode && <span className="text-red-700">No partner has this code.</span>}
              </p>
            </FormSection>

            <FormSection id="partner-password" icon={Lock} tone="green" title="Password" note="For the partner app. At least 6 characters.">
              <Field label="Create a password" htmlFor="password" required error={errors.password} className="sm:max-w-[300px]">
                <PasswordInput
                  name="password"
                  autoComplete="new-password"
                  placeholder="Choose a password…"
                  value={password}
                  onChange={(e) => edit('password', setPassword)(e.target.value)}
                />
              </Field>
              <div className="mt-4 space-y-2.5">
                {check('age18', age18, setAge18, 'I am 18 or older.')}
                {check('agreement', agreement, setAgreement, <>I accept the <a href={PARTNER_AGREEMENT_URL} target="_blank" rel="noopener noreferrer" className="font-medium text-blue-700 underline" onClick={(e) => e.stopPropagation()}>Sellar Saathi partner agreement</a>: commission as set by Sellar, paid to an account in my own name, and no false promises to shops.</>)}
              </div>
            </FormSection>
          </FormSections>
        </AuthCard>
        <LegalNote action="signing up" className="mt-4" />
      </form>
    </AuthLayout>
  );
};

export default AgentSignup;
