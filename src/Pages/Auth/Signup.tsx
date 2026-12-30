import React, { useState, useEffect } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, Check, Gift, Mail, MessageCircle, RotateCcw, ShieldCheck, User, UserPlus } from 'lucide-react';
import { ROUTES } from '../../constants/routes.constants';
import {
  ONBOARDING_STORAGE_KEY as LOCAL_STORAGE_KEY,
  OTP_FAIL_TEXT,
  callErrorMessage,
  checkSignupDetails,
  readDraftPassword,
  saveDraftPassword,
  sendPhoneOtp,
  verifySignupOtp,
} from '../../lib/AuthOperations';
import OtpCodeField from './OtpCodeField';
import { newEmailError } from '../../lib/email';
import { MOBILE_INPUT_MAX, typedMobile } from '../../lib/phone';
import { saveLeadProgress } from '../../lib/Lead';
import { useEmailCheck } from '../../lib/useEmailCheck';
import {
  AuthCard,
  AuthLayout,
  AuthStepper,
  CardFooter,
  CardHeading,
  EmailField,
  Field,
  FormSection,
  FormSections,
  PANEL_MUTED,
  PasswordInput,
  TextInput,
  authBtn,
  authLink,
} from './AuthUI';


const EMAIL_TAKEN = 'This email already has a Sellar account. Log in instead, or use a different email.';
const PHONE_TAKEN = 'This number already has a Sellar account. Log in, or reset your password with it on WhatsApp.';
// A verified number stays good for a while, so going back and forth doesn't resend codes.
const OTP_REUSE_MS = 50 * 60 * 1000;
// Sign-up doesn't ask for a WhatsApp code for now. Must match SIGNUP_OTP_ENABLED in functions/lib/index.js.
const SIGNUP_OTP_ENABLED: boolean = false;

type FieldKey = 'fullName' | 'phoneNumber' | 'email' | 'password' | 'confirmPassword';
type FieldErrors = Partial<Record<FieldKey, string>>;

const NEXT_STEPS = [
  { title: 'Your details', note: 'Name, phone, email and a password.' },
  { title: 'Your shop', note: 'Business name, GST and address. These print on your bills.' },
  { title: 'Your first bill', note: 'Add an item, make a sale, send it on WhatsApp.' },
];

const SignupPanel: React.FC = () => (
  <div className="flex flex-1 flex-col justify-between gap-10 px-12 pb-10 pt-12">
    <div>
      <h2 className="mb-6 text-[26px] font-semibold leading-[34px] tracking-[-0.02em]">From sign-up to your first bill in a few minutes.</h2>
      <ol>
        {NEXT_STEPS.map((s, i) => (
          <li key={s.title} className="relative flex gap-[18px] pb-7 last:pb-0">
            {i < NEXT_STEPS.length - 1 && <span aria-hidden="true" className="absolute bottom-0.5 left-[15px] top-[34px] w-0.5 bg-white/15" />}
            <span
              className={`relative grid size-8 shrink-0 place-items-center rounded-full border-[1.5px] text-[13px] font-semibold ${i === 0 ? 'border-white bg-white text-[#0b1a45]' : 'border-white/35'
                }`}
            >
              {i + 1}
            </span>
            <span className="flex flex-col gap-1 pt-1">
              <span className="text-[15px] font-semibold">
                {s.title} {i === 0 && <span className={`font-normal ${PANEL_MUTED}`}>(you are here)</span>}
              </span>
              <span className={`text-sm leading-[21px] ${PANEL_MUTED}`}>{s.note}</span>
            </span>
          </li>
        ))}
      </ol>
    </div>
    <div className="flex flex-wrap items-baseline gap-4 border-t border-white/15 pt-6">
      <span className="text-[40px] font-semibold leading-[44px] tracking-[-0.03em]">Free. Hamesha.</span>
      <span className={`max-w-[240px] text-sm leading-[21px] ${PANEL_MUTED}`}>Billing free, always: 50 bills and 10 store orders every month. No card needed.</span>
    </div>
  </div>
);

const SignUpPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const emailCheck = useEmailCheck(email, { newAccount: true });
  const [takenEmail, setTakenEmail] = useState<string | null>(null);
  const [checkingNext, setCheckingNext] = useState(false);
  // WhatsApp OTP step (shown after the details check out)
  const [otp, setOtp] = useState<{ sentTo: string; resendAt: number } | null>(null);
  const [otpCode, setOtpCode] = useState('');
  const [otpError, setOtpError] = useState<string | null>(null);
  const [resending, setResending] = useState(false);

  // Once the address looks right, ask whether it's already registered.
  const typedEmail = email.trim().toLowerCase();
  const emailLooksRight = emailCheck.valid;
  useEffect(() => {
    if (!emailLooksRight) return;
    let live = true;
    const timer = window.setTimeout(async () => {
      const check = await checkSignupDetails({ email: typedEmail });
      if (live && check?.emailTaken) setTakenEmail(typedEmail);
    }, 600);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [typedEmail, emailLooksRight]);
  const emailTakenError = takenEmail && takenEmail === typedEmail ? EMAIL_TAKEN : null;

  useEffect(() => {
    const savedDataString = localStorage.getItem(LOCAL_STORAGE_KEY);
    const savedData = savedDataString ? JSON.parse(savedDataString) : {};
    if (savedData.fullName) setFullName(savedData.fullName);
    if (savedData.email) setEmail(savedData.email);
    if (savedData.phoneNumber) setPhoneNumber(savedData.phoneNumber);
    const pw = readDraftPassword();
    if (pw) {
      setPassword(pw);
      setConfirmPassword(pw);
    }
    // A partner's sign-up link (app.sellar.in/signup?ref=CODE) fills the partner code on step 2.
    const ref = (searchParams.get('ref') || '').toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 12);
    // Drop any password an older version of this page left in localStorage.
    const { password: _old, ...rest } = savedData;
    void _old;
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(ref ? { ...rest, referralCode: ref } : rest));
  }, [searchParams]);

  useEffect(() => {
    const currentSaved = JSON.parse(localStorage.getItem(LOCAL_STORAGE_KEY) || '{}');
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify({ ...currentSaved, fullName, email, phoneNumber }));
  }, [fullName, email, phoneNumber]);

  useEffect(() => { saveDraftPassword(password); }, [password]);

  // Clears a field's error as soon as it is edited.
  const edit = (key: FieldKey, setter: (v: string) => void) => (value: string) => {
    setter(value);
    if (errors[key]) setErrors((prev) => ({ ...prev, [key]: undefined }));
  };

  const validateForm = (): FieldErrors => {
    const next: FieldErrors = {};
    if (!fullName.trim()) next.fullName = 'Enter your name.';
    if (phoneNumber.length !== 10) next.phoneNumber = 'Enter all 10 digits of your mobile number.';
    const emailError = newEmailError(email);
    if (emailError) next.email = emailError;
    if (password.length < 6) next.password = 'Use at least 6 characters.';
    if (!confirmPassword) next.confirmPassword = 'Type your password again.';
    else if (password !== confirmPassword) next.confirmPassword = "Passwords don't match.";
    return next;
  };

  const handleClearData = () => {
    const existingData = JSON.parse(localStorage.getItem(LOCAL_STORAGE_KEY) || '{}');
    localStorage.setItem(
      LOCAL_STORAGE_KEY,
      JSON.stringify({ ...existingData, fullName: '', email: '', phoneNumber: '' })
    );
    saveDraftPassword('');
    setFullName('');
    setEmail('');
    setPhoneNumber('');
    setPassword('');
    setConfirmPassword('');
    setErrors({});
    setOtp(null);
    setOtpCode('');
    setOtpError(null);
  };

  const handleNext = async (e: React.FormEvent) => {
    e.preventDefault();
    const next = validateForm();
    setErrors(next);
    emailCheck.reveal();
    const firstBad = Object.keys(next)[0];
    if (firstBad) {
      document.getElementById(firstBad)?.focus();
      return;
    }
    if (emailCheck.holdForTypo()) {
      document.getElementById('email')?.focus();
      return;
    }

    const address = email.trim();

    // Don't let someone fill in step 2 for an email that can't be used.
    if (emailTakenError) {
      document.getElementById('email')?.focus();
      return;
    }
    setCheckingNext(true);
    const check = await checkSignupDetails({ email: address, phone: phoneNumber });
    if (check?.emailTaken) {
      setCheckingNext(false);
      setTakenEmail(address.toLowerCase());
      document.getElementById('email')?.focus();
      return;
    }
    if (check?.phoneTaken) {
      setCheckingNext(false);
      setErrors((prev) => ({ ...prev, phoneNumber: PHONE_TAKEN }));
      document.getElementById('phoneNumber')?.focus();
      return;
    }

    if (!SIGNUP_OTP_ENABLED) {
      setCheckingNext(false);
      await goToStepTwo(address, null);
      return;
    }

    // Number already verified a moment ago (came back from step 2): no new code.
    const draft = JSON.parse(localStorage.getItem(LOCAL_STORAGE_KEY) || '{}');
    if (draft.otpToken && draft.otpPhone === phoneNumber && Date.now() - (draft.otpAt || 0) < OTP_REUSE_MS) {
      setCheckingNext(false);
      await goToStepTwo(address, draft.otpToken);
      return;
    }

    try {
      const sent = await sendPhoneOtp(phoneNumber, 'signup');
      if ('skipped' in sent) {
        await goToStepTwo(address, null);
        return;
      }
      setOtpCode('');
      setOtpError(null);
      setOtp({ sentTo: sent.sentTo, resendAt: Date.now() + sent.resendInSec * 1000 });
    } catch (err) {
      const code = (err as { code?: string })?.code;
      setErrors((prev) => ({
        ...prev,
        phoneNumber: code === 'functions/already-exists'
          ? PHONE_TAKEN
          : callErrorMessage(err, "We couldn't send the WhatsApp code. Check your internet and try again."),
      }));
      document.getElementById('phoneNumber')?.focus();
    } finally {
      setCheckingNext(false);
    }
  };

  const goToStepTwo = async (address: string, otpToken: string | null) => {
    if (otpToken) {
      const saved = JSON.parse(localStorage.getItem(LOCAL_STORAGE_KEY) || '{}');
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify({ ...saved, otpToken, otpPhone: phoneNumber, otpAt: Date.now() }));
    }
    await saveLeadProgress(address, {
      fullName,
      phoneNumber,
      status: 'Onboarding',
      currentStep: 'Step 2: Business Info',
    });
    navigate(ROUTES.BUSINESS_INFO, {
      state: { fullName, email: address, phoneNumber, password, otpToken },
    });
  };

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (otpCode.length !== 6) {
      setOtpError('Enter the 6-digit code from WhatsApp.');
      return;
    }
    setCheckingNext(true);
    setOtpError(null);
    try {
      const res = await verifySignupOtp(phoneNumber, otpCode);
      if (res.ok && res.token) {
        await goToStepTwo(email.trim(), res.token);
        return;
      }
      if (!res.ok) {
        const left = res.reason === 'wrong' && res.triesLeft ? ` ${res.triesLeft} ${res.triesLeft === 1 ? 'try' : 'tries'} left.` : '';
        setOtpError(OTP_FAIL_TEXT[res.reason] + left);
      }
    } catch (err) {
      setOtpError(callErrorMessage(err, "We couldn't check the code. Check your internet and try again."));
    } finally {
      setCheckingNext(false);
    }
  };

  const resendOtp = async () => {
    setResending(true);
    setOtpError(null);
    try {
      const sent = await sendPhoneOtp(phoneNumber, 'signup');
      if (!('skipped' in sent)) setOtp({ sentTo: sent.sentTo, resendAt: Date.now() + sent.resendInSec * 1000 });
      setOtpCode('');
    } catch (err) {
      setOtpError(callErrorMessage(err, "We couldn't send a new code. Try again in a moment."));
    } finally {
      setResending(false);
    }
  };

  const changeNumber = () => {
    setOtp(null);
    setOtpCode('');
    setOtpError(null);
    window.setTimeout(() => document.getElementById('phoneNumber')?.focus());
  };

  const passwordsMatch = confirmPassword.length >= 6 && password === confirmPassword && !errors.confirmPassword;

  return (
    <AuthLayout
      panelLabel="What happens next"
      panel={<SignupPanel />}
      headerAside={
        <>
          <span className="max-sm:hidden">Already have an account? </span>
          <Link to={ROUTES.LANDING} className={authLink}>
            Log in
          </Link>
        </>
      }
    >
      <form onSubmit={otp ? handleVerify : handleNext} noValidate className="mx-auto w-full max-w-[620px]">
        <AuthCard
          split
          top={<AuthStepper step={1} />}
          footer={
            <CardFooter sticky>
              <button type="button" onClick={handleClearData} className={authBtn.ghost}>
                <RotateCcw size={16} strokeWidth={1.75} aria-hidden="true" />
                <span className="max-sm:sr-only">Clear form</span>
              </button>
              <span className="flex-1" />
              <span className="text-[13px] text-slate-500 max-sm:hidden">Step 1 of 2</span>
              <button type="submit" disabled={checkingNext} className={`${authBtn.primary} max-sm:flex-1`}>
                {checkingNext ? 'Checking…' : otp ? 'Verify and continue' : 'Next: your shop'}
                <ArrowRight size={16} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </CardFooter>
          }
        >
          {otp ? (
            <CardHeading icon={MessageCircle} tone="green" title="Verify your number" subtitle={`+91 ${phoneNumber}: one code, so nobody else can use your number.`} />
          ) : (
            <CardHeading icon={UserPlus} title="Create your account" subtitle="Start with your own details. Your shop comes next." />
          )}

          {otp ? (
            <OtpCodeField
              sentTo={otp.sentTo}
              code={otpCode}
              onCode={(v) => { setOtpCode(v); if (otpError) setOtpError(null); }}
              error={otpError}
              resendAt={otp.resendAt}
              onResend={resendOtp}
              resending={resending}
              onChangeNumber={changeNumber}
            />
          ) : (
          <FormSections>
            <FormSection id="signup-you" icon={User} title="About you" note="The person who runs the shop.">
              <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
                <Field label="Your name" htmlFor="fullName" required error={errors.fullName} className="sm:col-span-2">
                  <TextInput
                    type="text"
                    autoComplete="name"
                    placeholder="Full name"
                    value={fullName}
                    onChange={(e) => edit('fullName', setFullName)(e.target.value)}
                  />
                </Field>
                <Field label="Phone number" htmlFor="phoneNumber" required error={errors.phoneNumber} help="Your 10-digit mobile number.">
                  <TextInput
                    addon="+91"
                    type="tel"
                    inputMode="numeric"
                    autoComplete="tel-national"
                    maxLength={MOBILE_INPUT_MAX}
                    placeholder="98765 43210"
                    value={phoneNumber}
                    onChange={(e) => edit('phoneNumber', setPhoneNumber)(typedMobile(e.target.value))}
                  />
                </Field>
                <EmailField
                  icon={Mail}
                  value={email}
                  onChange={edit('email', setEmail)}
                  check={emailCheck}
                  error={errors.email || emailTakenError}
                  help="You'll log in with this email."
                />
              </div>
            </FormSection>

            <FormSection id="signup-password" icon={ShieldCheck} tone="green" title="Password" note="At least 6 characters.">
              <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
                <Field label="Create a password" htmlFor="password" required error={errors.password}>
                  <PasswordInput
                    autoComplete="new-password"
                    placeholder="Choose a password"
                    value={password}
                    onChange={(e) => edit('password', setPassword)(e.target.value)}
                  />
                </Field>
                <Field
                  label="Confirm password"
                  htmlFor="confirmPassword"
                  required
                  error={errors.confirmPassword}
                  help={
                    passwordsMatch ? (
                      <span className="flex items-center gap-1 text-green-700">
                        <Check size={14} strokeWidth={2.25} aria-hidden="true" />
                        Passwords match
                      </span>
                    ) : undefined
                  }
                >
                  <PasswordInput
                    autoComplete="new-password"
                    placeholder="Type it again"
                    value={confirmPassword}
                    onChange={(e) => edit('confirmPassword', setConfirmPassword)(e.target.value)}
                  />
                </Field>
              </div>
            </FormSection>
          </FormSections>
          )}

          <div className="flex items-center gap-3 rounded-sm bg-blue-50 px-3.5 py-3 text-blue-800 lg:hidden">
            <Gift size={20} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
            <span className="text-[13px] leading-[19px]">
              <span className="font-semibold">Billing free. Hamesha.</span> 50 bills a month, no card needed.
            </span>
          </div>
        </AuthCard>
      </form>
    </AuthLayout>
  );
};

export default SignUpPage;
