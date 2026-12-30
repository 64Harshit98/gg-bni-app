import React, { useState } from 'react';
import { LoaderCircle, MessageCircle, Phone } from 'lucide-react';
import {
  OTP_FAIL_TEXT,
  callErrorMessage,
  loginUser,
  resetPasswordWithOtp,
  sendPhoneOtp,
} from '../../lib/AuthOperations';
import OtpCodeField from './OtpCodeField';
import { MOBILE_INPUT_MAX, typedMobile } from '../../lib/phone';
import { CardHeading, ErrorBanner, Field, PasswordInput, TextInput, authBtn } from './AuthUI';

/**
 * Forgot password with the shop's mobile number: a WhatsApp code, then a new
 * password, then straight into the app (the server returns the login email).
 */
const WhatsAppReset: React.FC = () => {
  const [phone, setPhone] = useState('');
  const [sent, setSent] = useState<{ sentTo: string; resendAt: number } | null>(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);

  const send = async () => {
    const sentRes = await sendPhoneOtp(phone, 'reset');
    if ('skipped' in sentRes) throw new Error('WhatsApp reset is not available right now. Use your email instead.');
    setSent({ sentTo: sentRes.sentTo, resendAt: Date.now() + sentRes.resendInSec * 1000 });
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (phone.length !== 10) {
      setError('Enter the 10-digit mobile number of your shop.');
      return;
    }
    setBusy(true);
    try {
      await send();
    } catch (err) {
      setError(callErrorMessage(err, (err as Error)?.message || "We couldn't send the code. Try again."));
    } finally {
      setBusy(false);
    }
  };

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setCodeError(null);
    if (code.length !== 6) {
      setCodeError('Enter the 6-digit code from WhatsApp.');
      return;
    }
    if (password.length < 6) {
      setError('Use at least 6 characters for the new password.');
      return;
    }
    setBusy(true);
    try {
      const res = await resetPasswordWithOtp(phone, code, password);
      if (!res.ok) {
        const left = res.reason === 'wrong' && res.triesLeft ? ` ${res.triesLeft} ${res.triesLeft === 1 ? 'try' : 'tries'} left.` : '';
        setCodeError(OTP_FAIL_TEXT[res.reason] + left);
        return;
      }
      // Logged in: the page's auth redirect takes over from here.
      if (res.email) await loginUser(res.email, password);
    } catch (err) {
      setError(callErrorMessage(err, "We couldn't reset the password. Check your internet and try again."));
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    setResending(true);
    setCodeError(null);
    try {
      await send();
      setCode('');
    } catch (err) {
      setCodeError(callErrorMessage(err, "We couldn't send a new code. Try again in a moment."));
    } finally {
      setResending(false);
    }
  };

  if (!sent) {
    return (
      <form onSubmit={handleSend} noValidate className="flex flex-col gap-5 px-5 py-5 lg:px-7 lg:py-6">
        <CardHeading icon={MessageCircle} tone="green" title="Reset with WhatsApp" subtitle="We'll send a code to your shop's mobile number." />
        {error && <ErrorBanner>{error}</ErrorBanner>}
        <Field label="Mobile number" htmlFor="resetPhone" required help="The number you signed up with.">
          <TextInput
            icon={Phone}
            addon="+91"
            type="tel"
            inputMode="numeric"
            autoComplete="tel-national"
            maxLength={MOBILE_INPUT_MAX}
            placeholder="98765 43210"
            value={phone}
            disabled={busy}
            onChange={(e) => setPhone(typedMobile(e.target.value))}
          />
        </Field>
        <button type="submit" disabled={busy} aria-busy={busy} className={`${authBtn.primary} w-full`}>
          {busy && <LoaderCircle size={18} aria-hidden="true" className="animate-spin motion-reduce:animate-none" />}
          {busy ? 'Sending…' : 'Send code on WhatsApp'}
        </button>
      </form>
    );
  }

  return (
    <form onSubmit={handleReset} noValidate className="flex flex-col gap-5 px-5 py-5 lg:px-7 lg:py-6">
      <CardHeading icon={MessageCircle} tone="green" title="Set a new password" subtitle="Enter the code, then choose a new password." />
      {error && <ErrorBanner>{error}</ErrorBanner>}
      <OtpCodeField
        sentTo={sent.sentTo}
        code={code}
        onCode={(v) => { setCode(v); if (codeError) setCodeError(null); }}
        error={codeError}
        resendAt={sent.resendAt}
        onResend={resend}
        resending={resending}
        onChangeNumber={() => { setSent(null); setCode(''); setCodeError(null); }}
      />
      <Field label="New password" htmlFor="newPassword" required help="At least 6 characters.">
        <PasswordInput autoComplete="new-password" placeholder="Choose a password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <button type="submit" disabled={busy} aria-busy={busy} className={`${authBtn.primary} w-full`}>
        {busy && <LoaderCircle size={18} aria-hidden="true" className="animate-spin motion-reduce:animate-none" />}
        {busy ? 'Saving…' : 'Save and log in'}
      </button>
    </form>
  );
};

export default WhatsAppReset;
