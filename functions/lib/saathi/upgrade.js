"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.quoteUpgrade = exports.canUpgrade = void 0;
// In-app upgrades, worked out automatically (tech list):
//   one month's cost = what the shop actually paid for its current plan ÷ that plan's months
//   months already used are charged at that cost (a part month is free)
//   the rest is credited against the new plan, which starts on the upgrade day.
const dates_1 = require("./dates");
const types_1 = require("./types");
/** Which plan can move to which: Enterprise has POS and Catalogue in it; Calci is the smallest. */
const INCLUDES = {
    pos_basic: ["pos_basic"],
    pos_pro: ["pos_basic", "pos_pro"],
    catalogue_pro: ["pos_basic", "catalogue_pro"],
    enterprise: ["pos_basic", "pos_pro", "catalogue_pro", "enterprise"],
};
function canUpgrade(from, to) {
    if (from.term === "3y" && to.term === "1y")
        return "You're on a 3-year plan. Pick a 3-year plan to upgrade.";
    if (from.planId === to.planId && from.term === to.term)
        return "You're already on this plan.";
    if (!INCLUDES[to.planId].includes(from.planId)) {
        return "This plan doesn't include everything you have now. Pick Enterprise to have both.";
    }
    return null;
}
exports.canUpgrade = canUpgrade;
function quoteUpgrade(cur, to, listPrice, now) {
    if (now >= cur.endAt) {
        throw new types_1.SaathiError("failed-precondition", "Your plan has ended. Renew it instead of upgrading.");
    }
    const why = canUpgrade(cur, to);
    if (why)
        throw new types_1.SaathiError("failed-precondition", why);
    const months = cur.months || types_1.TERM_MONTHS[cur.term];
    const monthlyCost = months > 0 ? cur.paidBase / months : 0;
    const usedMonths = Math.min(months, (0, dates_1.wholeMonthsUsed)(cur.startAt, now));
    const credit = (0, dates_1.round2)(Math.max(0, cur.paidBase - usedMonths * monthlyCost));
    const price = (0, dates_1.round2)(Math.max(0, listPrice - credit));
    return {
        fromPlan: cur.planId,
        fromTerm: cur.term,
        toPlan: to.planId,
        toTerm: to.term,
        listPrice,
        monthlyCost: (0, dates_1.round2)(monthlyCost),
        usedMonths,
        credit,
        price,
        startAt: now,
        endAt: (0, dates_1.addMonths)(now, types_1.TERM_MONTHS[to.term]),
    };
}
exports.quoteUpgrade = quoteUpgrade;
//# sourceMappingURL=upgrade.js.map