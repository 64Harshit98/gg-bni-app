"use strict";

// Free plan rules as plain functions, with no Firebase in them, so they can be
// tested (src/constants/freePlanServer.test.ts). Used by index.js.

const DAY_MS = 24 * 60 * 60 * 1000;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/** Days an agent has to get a shop they signed up to pay, for full commission. */
const AGENT_WINDOW_DAYS = 30;
/** Paid once, in full, when the window is over or the code is a referral partner's. */
const REFERRAL_FEE = 1000;
const REFERRAL_FEE_CALCI = 200;
/** New leads a day per agent. Sign-ups with their code count inside it. */
const AGENT_SIGNUPS_PER_DAY = 50;
/** A free shop this busy in a month is about to need a paid plan. */
const HOT_LEAD_SALES = 40;
const HOT_LEAD_ORDERS = 8;
/** Deleting this many bills in a month looks like dodging the 50-bill limit. */
const MANY_DELETED_BILLS = 10;
/** Days before a paid plan ends when the owner is reminded on WhatsApp. */
const REMINDER_DAYS = [15, 7, 3, 1];

const NEW_SALE_RATES = { bronze: 0.30, silver: 0.40, gold: 0.50, platinum: 0.60 };
const RENEWAL_RATES = { bronze: 0.10, silver: 0.15, gold: 0.20, platinum: 0.25 };

/** "2027-01-31": the IST calendar day of `date`. */
function istDayKey(date) {
    return new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Calendar days from `now` to `date`, both in IST: 0 today, 1 tomorrow, negative when past. */
function istDaysUntil(date, now) {
    return Math.round((Date.parse(istDayKey(date)) - Date.parse(istDayKey(now))) / DAY_MS);
}

function inAgentWindow(signedUpAt, now) {
    return !!signedUpAt && now.getTime() - signedUpAt.getTime() <= AGENT_WINDOW_DAYS * DAY_MS;
}

/**
 * What a partner earns when a shop that signed up with their code pays, and whose
 * shop it is from then on. Null when they earn nothing.
 * @param {{pack: string, planPrice: number, tier: string, signedUpAt: Date|null, paidAt: Date,
 *   isRenewal: boolean, isReferralPartner: boolean, accountOwner: string|undefined}} s
 */
function partnerPayout(s) {
    // Sellar's shop: the partner was already paid once for it, and renewals are Sellar's.
    if (s.accountOwner === "sellar") return null;
    if (s.isRenewal) {
        if (s.isReferralPartner) return null;
        const amount = s.planPrice * (RENEWAL_RATES[s.tier] || RENEWAL_RATES.bronze);
        return amount > 0 ? { type: "Renewal", amount, countsToward: true, accountOwner: "agent" } : null;
    }
    if (!(s.planPrice > 0)) return null;
    if (s.isReferralPartner || !inAgentWindow(s.signedUpAt, s.paidAt)) {
        const amount = s.pack === "pos_basic" ? REFERRAL_FEE_CALCI : REFERRAL_FEE;
        return { type: "Referral", amount, countsToward: false, accountOwner: "sellar" };
    }
    const amount = s.planPrice * (NEW_SALE_RATES[s.tier] || NEW_SALE_RATES.bronze);
    return { type: "New Sale", amount, countsToward: true, accountOwner: "agent" };
}

/** The agent a shop belongs to, or null when it is Sellar's. */
function shopAgentId(company) {
    // Set by the Sellar Saathi engine where it is live.
    if (company.owner && company.owner.type) return company.owner.type === "agent" ? company.owner.agentId || null : null;
    const r = company.referralDetails || {};
    return r.type === "agent" && r.referrerId && company.accountOwner !== "sellar" ? r.referrerId : null;
}

// The longest trial was 28 days (Dec 2025); later ones were 7, then 3 days.
const TRIAL_MAX_DAYS = 31;

/** Milliseconds from a Firestore Timestamp, a Date, a number or a plain { seconds } object. */
function toMillis(v) {
    if (!v) return null;
    if (typeof v.toMillis === "function") return v.toMillis();
    if (v instanceof Date) return v.getTime();
    if (typeof v === "number") return v;
    const s = typeof v.seconds === "number" ? v.seconds : v._seconds;
    return typeof s === "number" ? s * 1000 : null;
}

/**
 * Launch day: does this shop move to the free plan? Only a trial that never
 * paid. A super admin who extends a plan saves only the new end date and the
 * trial flag stays on, so a trial whose end date is more than TRIAL_MAX_DAYS
 * after sign-up was extended by hand and counts as paid. Without both dates
 * the shop counts as paid too: being locked when the plan ends can be fixed
 * later; a paying shop moved to free loses its plan and its end date.
 */
function trialNeverPaid(company, hasPaidOrder) {
    const c = company || {};
    if (c.pack === "enterprise_lite" || c.isTrial !== true) return false;
    if (hasPaidOrder || c.hasPaid === true || c.lastCommissionPaidAt || c.paidAt) return false;
    const start = toMillis(c.createdAt);
    const end = toMillis(c.expiryDate);
    if (!start || !end) return false;
    return end - start <= TRIAL_MAX_DAYS * DAY_MS;
}

/** A new shop gets the full Enterprise plan for this many days, then moves to the free plan. */
const SIGNUP_TRIAL_DAYS = 3;

/**
 * Where a sign-up trial stands. Only shops marked at sign-up (freeAfterTrialAt)
 * have one; older trials are left to the launch-day move.
 *   "move": it has run out, so the shop moves to the free plan now.
 *   "wait": still running.
 *   "done": nothing more to do; the mark can be cleared (no mark, already
 *           free, paid, or activated by hand).
 */
function signupTrialStatus(company, now) {
    const c = company || {};
    if (!c.freeAfterTrialAt || c.pack === "enterprise_lite" || c.isTrial !== true) return "done";
    if (c.hasPaid === true || c.paidAt || c.lastCommissionPaidAt) return "done";
    const trialEnd = toMillis(c.freeAfterTrialAt);
    const end = toMillis(c.expiryDate) || trialEnd;
    // A super admin who activates a shop by hand only moves its end date and
    // leaves the trial flag on: an end date pushed more than a month past the
    // trial's counts as paid, so the shop is locked at the end, not moved.
    if (trialEnd && end && end - trialEnd > TRIAL_MAX_DAYS * DAY_MS) return "done";
    if (!end || end > now.getTime()) return "wait";
    return "move";
}

/** What a change to usage/{month} should raise: a hot lead, a flag for many deletes, or nothing. */
function usageEvents(before, after) {
    const crossed = (field, at) => (Number((before || {})[field]) || 0) < at && (Number((after || {})[field]) || 0) >= at;
    const events = [];
    if (crossed("sales", HOT_LEAD_SALES)) events.push({ kind: "hot", what: `${after.sales} of 50 free bills used this month` });
    else if (crossed("orders", HOT_LEAD_ORDERS)) events.push({ kind: "hot", what: `${after.orders} of 10 free online orders used this month` });
    if (crossed("salesDeleted", MANY_DELETED_BILLS)) events.push({ kind: "deletes", what: `${after.salesDeleted} bills deleted this month on the free plan` });
    return events;
}

module.exports = {
    AGENT_SIGNUPS_PER_DAY,
    DAY_MS,
    REMINDER_DAYS,
    inAgentWindow,
    istDayKey,
    istDaysUntil,
    partnerPayout,
    shopAgentId,
    SIGNUP_TRIAL_DAYS,
    signupTrialStatus,
    toMillis,
    TRIAL_MAX_DAYS,
    trialNeverPaid,
    usageEvents,
};
