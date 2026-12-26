import React, { useEffect, useRef, useState } from 'react';
import { FiX } from 'react-icons/fi';
import { FaWhatsapp } from 'react-icons/fa';
import { sendTierOtp, tierOtpErrorMessage, verifyTierOtp } from '../Pages/Additional/Whatsapp/tierOtp';

// Bill → customer in a tier that asks for an OTP: send a code to the customer's WhatsApp
// and type it in before the tier price applies. Owners can apply it without a code.

const BTN_PRIMARY = 'inline-flex items-center justify-center gap-1.5 h-10 px-4 rounded-sm bg-[#155dfc] text-white text-sm font-medium hover:bg-[#1447e6] disabled:opacity-[.45]';
const BTN_OUTLINE = 'inline-flex items-center justify-center gap-1.5 h-10 px-4 rounded-sm border border-[#7a8aa3] bg-white text-sm font-medium text-[#0f172b] hover:bg-[#f5f7ff] disabled:opacity-[.45]';
const LINK_BTN = 'h-8 px-2 -mx-2 rounded-sm text-sm font-medium text-[#155dfc] hover:bg-[#e6eeff] disabled:text-[#5b6b86] disabled:hover:bg-transparent';

const mask = (phone: string) => {
    const d = phone.replace(/\D/g, '');
    return d.length >= 4 ? `••••••${d.slice(-4)}` : '';
};

interface Props {
    partyId: string;
    /** Name (or number) shown in the text. */
    customerLabel: string;
    /** Bill's mobile number — only for the masked preview; the server uses the saved one. */
    phone: string;
    tierName: string;
    tierColor?: string;
    /** Manage party pricing: may apply the tier price without a code. */
    canOverride: boolean;
    onVerified: (method: 'otp' | 'override') => void;
    /** Bill at normal prices for now. */
    onSkip: () => void;
    onClose: () => void;
}

const TierOtpModal: React.FC<Props> = ({ partyId, customerLabel, phone, tierName, tierColor, canOverride, onVerified, onSkip, onClose }) => {
    const [sentTo, setSentTo] = useState<string | null>(null);
    const [code, setCode] = useState('');
    const [busy, setBusy] = useState<'send' | 'verify' | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [resendAt, setResendAt] = useState(0);
    const [now, setNow] = useState(() => Date.now());
    const [confirmOverride, setConfirmOverride] = useState(false);
    const codeRef = useRef<HTMLInputElement>(null);

    const waitSec = Math.max(0, Math.ceil((resendAt - now) / 1000));
    useEffect(() => {
        if (!resendAt) return;
        const t = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(t);
    }, [resendAt]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [onClose]);

    const send = async () => {
        setBusy('send'); setError(null);
        try {
            const r = await sendTierOtp(partyId);
            setSentTo(r.sentTo);
            setCode('');
            setNow(Date.now());
            setResendAt(Date.now() + r.resendInSec * 1000);
            requestAnimationFrame(() => codeRef.current?.focus());
        } catch (err) {
            setError(tierOtpErrorMessage(err, 'Could not send the code. Please try again.'));
        } finally {
            setBusy(null);
        }
    };

    const verify = async (value = code) => {
        if (value.length !== 6) { setError('Enter the 6-digit code.'); codeRef.current?.focus(); return; }
        setBusy('verify'); setError(null);
        try {
            const r = await verifyTierOtp(partyId, value);
            if (r.ok) { onVerified('otp'); return; }
            setCode('');
            setError(
                r.reason === 'wrong' ? `Wrong code — ${r.triesLeft} ${r.triesLeft === 1 ? 'try' : 'tries'} left.`
                    : r.reason === 'locked' ? 'Too many wrong tries. Send a new code.'
                        : r.reason === 'expired' ? 'This code has expired. Send a new one.'
                            : 'No code is waiting. Send a new one.');
            if (r.reason === 'wrong') requestAnimationFrame(() => codeRef.current?.focus());
        } catch (err) {
            setError(tierOtpErrorMessage(err, 'Could not check the code. Please try again.'));
        } finally {
            setBusy(null);
        }
    };

    const onCodeChange = (v: string) => {
        const digits = v.replace(/\D/g, '').slice(0, 6);
        setCode(digits);
        setError(null);
        if (digits.length === 6 && busy === null) verify(digits);
    };

    const preview = mask(phone);

    return (
        <div className="fixed inset-0 z-[2200] flex items-end md:items-center justify-center bg-[#020618]/45 md:p-4"
            onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
            <div role="dialog" aria-modal="true" aria-labelledby="otp-title" aria-describedby="otp-desc"
                className="w-full md:max-w-md flex flex-col bg-white rounded-t-sm md:rounded-sm border border-[#dfe6fb] shadow-[0_10px_28px_rgba(21,48,140,0.14),0_2px_6px_rgba(21,48,140,0.08)] text-[#0f172b]">
                <div className="flex items-center gap-3 px-5 py-4 border-b border-[#dfe6fb]">
                    {tierColor && <span aria-hidden className="flex-none w-3 h-3 rounded-full" style={{ background: tierColor }} />}
                    <h2 id="otp-title" className="m-0 flex-1 text-lg font-semibold">Verify {tierName} tier</h2>
                    <button type="button" aria-label="Close" onClick={onClose}
                        className="inline-grid place-items-center w-9 h-9 rounded-sm text-[#45556c] hover:bg-[#f5f7ff]">
                        <FiX size={18} aria-hidden />
                    </button>
                </div>

                <div className="px-5 py-4 space-y-4">
                    {!sentTo ? (
                        <>
                            <p id="otp-desc" className="m-0 text-sm text-[#45556c]">
                                {customerLabel}’s {tierName} tier prices apply after they share the code we send to their WhatsApp
                                {preview ? <> on <span className="font-medium text-[#0f172b] tabular-nums">{preview}</span></> : ''}.
                            </p>
                            <button type="button" className={`${BTN_PRIMARY} w-full`} onClick={send} disabled={busy !== null}>
                                <FaWhatsapp size={16} aria-hidden /> {busy === 'send' ? 'Sending…' : 'Send code on WhatsApp'}
                            </button>
                        </>
                    ) : (
                        <>
                            <p id="otp-desc" className="m-0 text-sm text-[#45556c]">
                                Code sent on WhatsApp to <span className="font-medium text-[#0f172b] tabular-nums">{sentTo}</span>. Ask the customer for it — it works for 5 minutes.
                            </p>
                            <div>
                                <label htmlFor="otp-code" className="block mb-1.5 text-[11px] font-semibold tracking-[.08em] uppercase text-[#5b6b86]">6-digit code</label>
                                <input id="otp-code" ref={codeRef} type="text" inputMode="numeric" autoComplete="one-time-code"
                                    maxLength={6} value={code} onChange={(e) => onCodeChange(e.target.value)}
                                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); verify(); } }}
                                    {...(error ? { 'aria-invalid': true, 'aria-describedby': 'otp-err' } : {})}
                                    placeholder="••••••"
                                    className="w-full h-12 px-3 rounded-sm border border-[#7a8aa3] bg-white text-center text-xl font-semibold tracking-[.4em] tabular-nums text-[#0f172b] placeholder:text-[#a9b8de] focus:outline focus:outline-2 focus:outline-offset-1 focus:outline-[#155dfc]" />
                            </div>
                            <div className="flex items-center justify-between gap-2">
                                <button type="button" className={LINK_BTN} onClick={send} disabled={busy !== null || waitSec > 0}>
                                    {busy === 'send' ? 'Sending…' : waitSec > 0 ? `Resend in ${waitSec}s` : 'Resend code'}
                                </button>
                                <button type="button" className={BTN_PRIMARY} onClick={() => verify()} disabled={busy !== null}>
                                    {busy === 'verify' ? 'Checking…' : 'Verify'}
                                </button>
                            </div>
                        </>
                    )}
                    {error && <p id="otp-err" role="alert" className="m-0 text-sm text-red-700">{error}</p>}
                </div>

                <div className="flex flex-wrap items-center gap-2 px-5 pt-3 pb-[max(12px,env(safe-area-inset-bottom))] border-t border-[#dfe6fb]">
                    {canOverride && (
                        <button type="button" disabled={busy !== null}
                            onClick={() => { if (confirmOverride) onVerified('override'); else setConfirmOverride(true); }}
                            className="h-10 px-3 -ml-3 rounded-sm text-sm font-medium text-[#bb4d00] hover:bg-[#fff8eb]">
                            {confirmOverride ? 'Tap again to apply without OTP' : 'Apply without OTP'}
                        </button>
                    )}
                    <div className="flex-1" />
                    <button type="button" className={BTN_OUTLINE} onClick={onSkip}>Skip — normal prices</button>
                </div>
            </div>
        </div>
    );
};

export default TierOtpModal;
