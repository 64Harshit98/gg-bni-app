"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.pricesNow = exports.listPriceFor = exports.upgradeQuoteFor = exports.currentPeriodOf = void 0;
// Upgrade quotes for a shop, used by the plans page and by createIciciOrder (which
// charges exactly the quoted price for an upgrade order).
const phone_1 = require("../shared/phone");
const common_1 = require("./common");
const config_1 = require("./config");
const dates_1 = require("./dates");
const types_1 = require("./types");
const upgrade_1 = require("./upgrade");
/** The shop's current plan period; old shops without one get it from pack, expiry and list price. */
function currentPeriodOf(c) {
    const saathi = (c.saathi || {});
    const p = saathi.currentPeriod;
    if (p && p.planId) {
        return {
            ...p,
            startAt: (0, dates_1.asDate)(p.startAt),
            endAt: (0, dates_1.asDate)(p.endAt),
            months: (0, common_1.num)(p.months) || types_1.TERM_MONTHS[p.term],
        };
    }
    const plan = (0, common_1.parsePlan)(c.pack ? `${c.pack}:${c.planTerm || "1y"}` : null);
    const end = (0, dates_1.asDate)(c.expiryDate);
    if (!plan || !end)
        return null;
    const months = types_1.TERM_MONTHS[plan.term];
    const startAt = (0, dates_1.addMonths)(end, -months);
    return {
        saleId: "legacy",
        chainId: "legacy",
        planId: plan.planId,
        term: plan.term,
        startAt,
        endAt: end,
        paidBase: (0, config_1.pickVersion)(config_1.BUILT_IN, startAt).prices[plan.term][plan.planId],
        months,
    };
}
exports.currentPeriodOf = currentPeriodOf;
async function upgradeQuoteFor(deps, companyId, target) {
    const { db } = deps;
    const now = deps.now();
    const to = (0, common_1.parsePlan)(target.term ? `${target.planId}:${target.term}` : target.planId);
    if (!to)
        throw new types_1.SaathiError("invalid-argument", "Pick a plan.");
    const snap = await db.doc(`companies/${companyId}`).get();
    if (!snap.exists)
        throw new types_1.SaathiError("not-found", "Shop not found.");
    const c = snap.data();
    if (c.pack === "enterprise_lite" || c.hasPaid === false) {
        throw new types_1.SaathiError("failed-precondition", "You're on the free plan. Pick a plan to buy instead.");
    }
    // A trial has nothing paid to credit: the shop buys the plan instead.
    if (!(0, phone_1.isPaidShop)(c)) {
        throw new types_1.SaathiError("failed-precondition", "You're not on a paid plan yet. Pick a plan to buy instead.");
    }
    const cur = currentPeriodOf(c);
    if (!cur) {
        throw new types_1.SaathiError("failed-precondition", "We couldn't find your current plan. Message Sellar support.");
    }
    const cfg = await (0, config_1.configAt)(db, now);
    return (0, upgrade_1.quoteUpgrade)(cur, { planId: to.planId, term: to.term }, cfg.prices[to.term][to.planId], now);
}
exports.upgradeQuoteFor = upgradeQuoteFor;
/** List price before GST for a plan and term, from the rules in force at `at`. */
async function listPriceFor(db, planId, term, at = new Date()) {
    const plan = (0, common_1.parsePlan)(term ? `${planId}:${term}` : planId);
    if (!plan)
        throw new types_1.SaathiError("invalid-argument", "Unknown plan.");
    const cfg = await (0, config_1.configAt)(db, at);
    return { planId: plan.planId, term: plan.term, price: cfg.prices[plan.term][plan.planId] };
}
exports.listPriceFor = listPriceFor;
/** Prices for the plans page: today's, and the next change (2027 prices) if one is set. */
async function pricesNow(db, at = new Date()) {
    const all = await (0, config_1.loadAllVersions)(db);
    const live = (0, config_1.pickVersion)(all, at);
    const next = all
        .filter((v) => new Date(v.effectiveFrom).getTime() > at.getTime())
        .sort((a, b) => new Date(a.effectiveFrom).getTime() - new Date(b.effectiveFrom).getTime())[0];
    return {
        version: live.version,
        prices: live.prices,
        next: next ? { effectiveFrom: next.effectiveFrom, prices: next.prices } : null,
    };
}
exports.pricesNow = pricesNow;
//# sourceMappingURL=quotes.js.map