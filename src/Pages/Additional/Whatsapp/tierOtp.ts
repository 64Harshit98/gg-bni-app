import { getFunctions, httpsCallable } from 'firebase/functions';

// Client side of the customer-tier OTP (functions/lib/index.js → sendTierOtp / verifyTierOtp).
// The code is made, stored (hashed) and checked only on the server, and it is sent to the
// number saved on the customer's pricing record — never one typed on the bill.

export interface SendTierOtpResult {
    /** Masked number the code went to, e.g. ••••••3210. */
    sentTo: string;
    expiresInSec: number;
    resendInSec: number;
}

export type VerifyTierOtpResult =
    | { ok: true; tierId: string }
    | { ok: false; reason: 'wrong' | 'expired' | 'locked' | 'none'; triesLeft?: number };

export const sendTierOtp = async (partyId: string): Promise<SendTierOtpResult> => {
    const fn = httpsCallable<{ partyId: string }, SendTierOtpResult>(getFunctions(), 'sendTierOtp');
    return (await fn({ partyId })).data;
};

export const verifyTierOtp = async (partyId: string, code: string): Promise<VerifyTierOtpResult> => {
    const fn = httpsCallable<{ partyId: string; code: string }, VerifyTierOtpResult>(getFunctions(), 'verifyTierOtp');
    return (await fn({ partyId, code })).data;
};

/** The server's message from a callable error, or `fallback` for generic failures. */
export const tierOtpErrorMessage = (err: unknown, fallback: string): string => {
    const e = err as { code?: string; message?: string } | null;
    const msg = e?.message?.trim();
    if (!msg || (e?.code === 'functions/internal' && /^internal$/i.test(msg))) return fallback;
    if (e?.code === 'functions/unavailable' || e?.code === 'functions/deadline-exceeded') return 'No connection. Check the internet and try again.';
    return msg;
};
