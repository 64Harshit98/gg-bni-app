import React, { useEffect, useState } from 'react';
import { MessageCircle } from 'lucide-react';
import { Field, TextInput, authLink } from './AuthUI';

interface Props {
    /** Masked number the code went to, e.g. "••••••3210". */
    sentTo: string;
    code: string;
    onCode: (code: string) => void;
    error?: string | null;
    /** When a new code may be asked for (ms since epoch). */
    resendAt: number;
    onResend: () => void;
    resending?: boolean;
    onChangeNumber?: () => void;
}

/** "Enter the code we sent on WhatsApp", with a resend countdown. */
const OtpCodeField: React.FC<Props> = ({ sentTo, code, onCode, error, resendAt, onResend, resending, onChangeNumber }) => {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (resendAt <= Date.now()) return;
        const id = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(id);
    }, [resendAt]);
    const wait = Math.max(0, Math.ceil((resendAt - now) / 1000));

    return (
        <div className="grid gap-3">
            <div className="flex items-start gap-2.5 rounded-sm bg-green-50 px-3.5 py-3 text-green-800">
                <MessageCircle size={18} strokeWidth={1.75} aria-hidden="true" className="mt-px shrink-0" />
                <span className="text-[13px] leading-[19px]">
                    We sent a 6-digit code on WhatsApp to <b className="tabular-nums">{sentTo}</b>.
                    {onChangeNumber && (
                        <>
                            {' '}
                            <button type="button" onClick={onChangeNumber} className={authLink}>Change number</button>
                        </>
                    )}
                </span>
            </div>
            <Field
                label="WhatsApp code"
                htmlFor="otpCode"
                required
                error={error}
                aside={
                    wait > 0 ? (
                        <span className="text-xs text-slate-500 tabular-nums">New code in {wait}s</span>
                    ) : (
                        <button type="button" onClick={onResend} disabled={resending} className={`text-xs ${authLink}`}>
                            {resending ? 'Sending…' : 'Send a new code'}
                        </button>
                    )
                }
            >
                <TextInput
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    placeholder="6-digit code"
                    value={code}
                    autoFocus
                    onChange={(e) => onCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    className="tracking-[0.3em] tabular-nums"
                />
            </Field>
        </div>
    );
};

export default OtpCodeField;
