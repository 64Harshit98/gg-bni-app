// In-app upgrades, worked out automatically (tech list):
//   one month's cost = what the shop actually paid for its current plan ÷ that plan's months
//   months already used are charged at that cost (a part month is free)
//   the rest is credited against the new plan, which starts on the upgrade day.
import {addMonths, round2, wholeMonthsUsed} from "./dates";
import {Period, PlanId, SaathiError, Term, TERM_MONTHS} from "./types";

/** Which plan can move to which: Enterprise has POS and Catalogue in it; Calci is the smallest. */
const INCLUDES: Record<PlanId, PlanId[]> = {
    pos_basic: ["pos_basic"],
    pos_pro: ["pos_basic", "pos_pro"],
    catalogue_pro: ["pos_basic", "catalogue_pro"],
    enterprise: ["pos_basic", "pos_pro", "catalogue_pro", "enterprise"],
};

export function canUpgrade(from: {planId: PlanId; term: Term}, to: {planId: PlanId; term: Term}): string | null {
    if (from.term === "3y" && to.term === "1y") return "You're on a 3-year plan. Pick a 3-year plan to upgrade.";
    if (from.planId === to.planId && from.term === to.term) return "You're already on this plan.";
    if (!INCLUDES[to.planId].includes(from.planId)) {
        return "This plan doesn't include everything you have now. Pick Enterprise to have both.";
    }
    return null;
}

export interface UpgradeQuote {
    fromPlan: PlanId;
    fromTerm: Term;
    toPlan: PlanId;
    toTerm: Term;
    listPrice: number;
    monthlyCost: number;
    usedMonths: number;
    credit: number;
    /** What the shop pays, before GST. */
    price: number;
    startAt: Date;
    endAt: Date;
}

export function quoteUpgrade(
    cur: Period,
    to: {planId: PlanId; term: Term},
    listPrice: number,
    now: Date,
): UpgradeQuote {
    if (now >= cur.endAt) {
        throw new SaathiError(
            "failed-precondition",
            "Your plan has ended. Renew it instead of upgrading.",
        );
    }
    const why = canUpgrade(cur, to);
    if (why) throw new SaathiError("failed-precondition", why);
    const months = cur.months || TERM_MONTHS[cur.term];
    const monthlyCost = months > 0 ? cur.paidBase / months : 0;
    const usedMonths = Math.min(months, wholeMonthsUsed(cur.startAt, now));
    const credit = round2(Math.max(0, cur.paidBase - usedMonths * monthlyCost));
    const price = round2(Math.max(0, listPrice - credit));
    return {
        fromPlan: cur.planId,
        fromTerm: cur.term,
        toPlan: to.planId,
        toTerm: to.term,
        listPrice,
        monthlyCost: round2(monthlyCost),
        usedMonths,
        credit,
        price,
        startAt: now,
        endAt: addMonths(now, TERM_MONTHS[to.term]),
    };
}
