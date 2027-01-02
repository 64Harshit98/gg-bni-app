// Phone and GSTIN normalisation. Copy of functions/src/shared/phone.ts: keep the two in step.

/**
 * Indian mobile number as exactly 10 digits starting 6 to 9, or null.
 * Accepts +91, 91, 0 prefixes and any spaces, dashes or brackets.
 */
export function normalizeIndianPhone(input: unknown): string | null {
    if (typeof input !== "string" && typeof input !== "number") return null;
    let digits = String(input).replace(/\D/g, "");
    if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
    else if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
    else if (digits.length === 13 && digits.startsWith("091")) digits = digits.slice(3);
    return /^[6-9]\d{9}$/.test(digits) ? digits : null;
}

/**
 * What a 10-digit mobile field keeps as the person types or pastes. A leading 91 (from
 * "+91") or 0 comes off once there are more than 10 digits, so "+91 90000-00001" typed key
 * by key ends as 9000000001, not 9190000000. The input must allow more than 10 characters.
 */
export function typedMobile(raw: string): string {
    let digits = raw.replace(/\D/g, "");
    if (digits.length > 10 && digits.startsWith("91")) digits = digits.slice(2);
    else if (digits.length > 10 && digits.startsWith("0")) digits = digits.slice(1);
    return digits.slice(0, 10);
}

/** Room for "+91 " and spaces or dashes in a 10-digit mobile field. */
export const MOBILE_INPUT_MAX = 17;

const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** GSTIN in upper case without spaces, or null when it isn't a valid format. */
export function normalizeGstin(input: unknown): string | null {
    if (typeof input !== "string") return null;
    const v = input.replace(/[\s-]/g, "").toUpperCase();
    return GSTIN_RE.test(v) ? v : null;
}

/** "98290 41235" */
export function formatPhone10(p: string): string {
    return p.length === 10 ? `${p.slice(0, 5)} ${p.slice(5)}` : p;
}
