"use strict";
// Phone and GSTIN normalisation shared by every lead source.
// A copy lives in src/lib/phone.ts for the client: keep the two in step.
Object.defineProperty(exports, "__esModule", { value: true });
exports.isPaidShop = exports.formatPhone10 = exports.normalizeGstin = exports.normalizeIndianPhone = void 0;
/**
 * Indian mobile number as exactly 10 digits starting 6 to 9, or null.
 * Accepts +91, 91, 0 prefixes and any spaces, dashes or brackets.
 */
function normalizeIndianPhone(input) {
    if (typeof input !== "string" && typeof input !== "number")
        return null;
    let digits = String(input).replace(/\D/g, "");
    if (digits.length === 12 && digits.startsWith("91"))
        digits = digits.slice(2);
    else if (digits.length === 11 && digits.startsWith("0"))
        digits = digits.slice(1);
    else if (digits.length === 13 && digits.startsWith("091"))
        digits = digits.slice(3);
    return /^[6-9]\d{9}$/.test(digits) ? digits : null;
}
exports.normalizeIndianPhone = normalizeIndianPhone;
const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
/** GSTIN in upper case without spaces, or null when it isn't a valid format. */
function normalizeGstin(input) {
    if (typeof input !== "string")
        return null;
    const v = input.replace(/[\s-]/g, "").toUpperCase();
    return GSTIN_RE.test(v) ? v : null;
}
exports.normalizeGstin = normalizeGstin;
/** "98290 41235" */
function formatPhone10(p) {
    return p.length === 10 ? `${p.slice(0, 5)} ${p.slice(5)}` : p;
}
exports.formatPhone10 = formatPhone10;
/**
 * A shop on a paid plan. Free-plan shops (Enterprise Lite) also have isTrial false,
 * so they're told apart by pack and hasPaid.
 */
function isPaidShop(c) {
    if (!c)
        return false;
    if (c.hasPaid === true)
        return true;
    return c.isTrial === false && c.pack !== "enterprise_lite" && c.hasPaid !== false;
}
exports.isPaidShop = isPaidShop;
//# sourceMappingURL=phone.js.map