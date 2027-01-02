// Upgrade quotes for a shop, used by the plans page and by createIciciOrder (which
// charges exactly the quoted price for an upgrade order).
import {isPaidShop} from "../shared/phone";
import {parsePlan, Deps, num} from "./common";
import {configAt, BUILT_IN, loadAllVersions, pickVersion} from "./config";
import {addMonths, asDate, round2, wholeMonthsUsed} from "./dates";
import {Period, PlanId, SaathiError, ShopSaathi, Term, TERM_MONTHS} from "./types";
import {quoteUpgrade, UpgradeQuote} from "./upgrade";

const OLD_PERIODS_BEFORE = new Date("2026-12-30T00:00:00+05:30");

/** The shop's current plan period; old shops without one get it from pack, expiry and list price. */
export function currentPeriodOf(c: Record<string, unknown>): Period | null {
    const saathi = (c.saathi || {}) as Partial<ShopSaathi>;
    const p = saathi.currentPeriod as Period | null | undefined;
    if (p && p.planId) {
        const startAt = asDate(p.startAt) as Date;
        const endAt = asDate(p.endAt) as Date;
        const months = num(p.months) || TERM_MONTHS[p.term];
        // Before 30 Dec 2026 an early renewal replaced the plan it extended: the period ran from
        // the renewal to the new end but held one payment. Credit the extra months at its rate.
        // Only those old periods: a trial bought with days left is also longer than it was paid for.
        const span = wholeMonthsUsed(startAt, endAt);
        if (span > months && startAt < OLD_PERIODS_BEFORE) {
            return {...p, startAt, endAt, months: span, paidBase: round2((num(p.paidBase) / months) * span)};
        }
        return {...p, startAt, endAt, months};
    }
    const plan = parsePlan(c.pack ? `${c.pack}:${c.planTerm || "1y"}` : null);
    const end = asDate(c.expiryDate);
    if (!plan || !end) return null;
    const months = TERM_MONTHS[plan.term];
    const startAt = addMonths(end, -months);
    return {
        saleId: "legacy",
        chainId: "legacy",
        planId: plan.planId,
        term: plan.term,
        startAt,
        endAt: end,
        paidBase: pickVersion(BUILT_IN, startAt).prices[plan.term][plan.planId],
        months,
    };
}

export async function upgradeQuoteFor(
    deps: Deps,
    companyId: string,
    target: {planId: unknown; term?: unknown},
): Promise<UpgradeQuote> {
    const {db} = deps;
    const now = deps.now();
    const to = parsePlan(target.term ? `${target.planId}:${target.term}` : target.planId);
    if (!to) throw new SaathiError("invalid-argument", "Pick a plan.");
    const snap = await db.doc(`companies/${companyId}`).get();
    if (!snap.exists) throw new SaathiError("not-found", "Shop not found.");
    const c = snap.data() as Record<string, unknown>;
    if (c.pack === "enterprise_lite" || c.hasPaid === false) {
        throw new SaathiError("failed-precondition", "You're on the free plan. Pick a plan to buy instead.");
    }
    // A trial has nothing paid to credit: the shop buys the plan instead.
    if (!isPaidShop(c)) {
        throw new SaathiError("failed-precondition", "You're not on a paid plan yet. Pick a plan to buy instead.");
    }
    const cur = currentPeriodOf(c);
    if (!cur) {
        throw new SaathiError(
            "failed-precondition",
            "We couldn't find your current plan. Message Sellar support.",
        );
    }
    const cfg = await configAt(db, now);
    return quoteUpgrade(cur, {planId: to.planId as PlanId, term: to.term as Term}, cfg.prices[to.term][to.planId], now);
}

/** List price before GST for a plan and term, from the rules in force at `at`. */
export async function listPriceFor(db: FirebaseFirestore.Firestore, planId: unknown, term: unknown, at = new Date()) {
    const plan = parsePlan(term ? `${planId}:${term}` : planId);
    if (!plan) throw new SaathiError("invalid-argument", "Unknown plan.");
    const cfg = await configAt(db, at);
    return {planId: plan.planId as PlanId, term: plan.term as Term, price: cfg.prices[plan.term][plan.planId]};
}

/** Prices for the plans page: today's, and the next change (2027 prices) if one is set. */
export async function pricesNow(db: FirebaseFirestore.Firestore, at = new Date()) {
    const all = await loadAllVersions(db);
    const live = pickVersion(all, at);
    const next = all
        .filter((v) => new Date(v.effectiveFrom).getTime() > at.getTime())
        .sort((a, b) => new Date(a.effectiveFrom).getTime() - new Date(b.effectiveFrom).getTime())[0];
    return {
        version: live.version,
        prices: live.prices,
        next: next ? {effectiveFrom: next.effectiveFrom, prices: next.prices} : null,
    };
}
