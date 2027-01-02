// The Saathi commission engine: one paid sale in, ledger lines out. Pure, so every
// rule in the tech list has a test (engine.test.ts). The first matching rule wins:
//   no owner (Sellar's shop) → nothing, unless a partner sent it to Sellar: if it pays
//     within 12 months he gets 1,000 once (200 on Calci)
//   removed partner → nothing
//   add-on → owner gets inventory 75%, design 25%, WhatsApp own number 500/700/800
//   Calci → 200 (1-year) or 600 (3-year), all at once
//   offer shop (999 / 1,499 until 31 Dec) → 50%, all at once
//   renewal (ever paid, or matches an old customer) → tier rate, locked while dormant
//   Sellar lead (Sellar gave the partner the lead) → 50%, 1 or 3 years, outside the line, 75 / 25
//   upgrade → new plan's commission minus what was already paid for this period
//   3-year → flat 2,500 / 4,000 / 5,000, outside the line
//   new 1-year → the monthly line (50% under it, price minus 500 above it)
// Referral partners get a flat 1,000 once per paid shop instead. A recruiter gets 250
// on each new sale his recruit makes in the recruit's first 12 months.
import {addMonths, DAY_MS, round2} from "./dates";
import {
    AddonKind,
    BonusCondition,
    LineStatus,
    LineType,
    PartnerKind,
    PartnerStatus,
    PlanId,
    SaathiConfig,
    SaleKind,
    Term,
    TierName,
} from "./types";

export interface EngineSale {
    kind: SaleKind;
    planId: PlanId | null;
    term: Term;
    addon: AddonKind | null;
    addonPack: string | null;
    /** Before GST, after coupon. */
    base: number;
    paidAt: Date;
    /** When the plan this sale buys ends (bonus due date for 1-year plans). */
    periodEnd: Date | null;
}

export interface EngineShop {
    everPaidBefore: boolean;
    matchedCustomer: boolean;
    isOfferShop: boolean;
    referralPaid: boolean;
    /** The partner who sent this unpaid shop to Sellar, if his reward isn't paid yet. */
    handover?: {agentId: string; status: PartnerStatus; at: Date | null} | null;
    /** The owner got this shop as a lead from Sellar ("Give to partner"). */
    sellarLead?: boolean;
}

export interface EngineOwner {
    id: string;
    kind: PartnerKind;
    tier: TierName;
    status: PartnerStatus;
    /** 1+ own paid sale (not Calci or offers) in the previous calendar month. */
    activeForRenewals: boolean;
}

export interface EngineCtx {
    owner: EngineOwner | null;
    /** The owner's line used this month before this sale. */
    lineUsed: number;
    /** When main lines become available (next Friday cut-off, or first sale + 2 days). */
    availableAt: Date;
    /** The owner's first own paid sale before this one, if any (recruit window). */
    ownerFirstSaleAt: Date | null;
    recruiter: {id: string; active: boolean} | null;
    upgrade?: {
        /** Commission already paid to this owner for the period being upgraded (main + bonus). */
        alreadyPaid: number;
        /** List price of the plan being upgraded to. */
        targetListPrice: number;
    };
}

export interface LineDraft {
    agentId: string;
    type: LineType;
    portion: "main" | "bonus" | "full";
    basis: number;
    amount: number;
    status: LineStatus;
    availableAt: Date | null;
    bonusDueAt: Date | null;
    bonusCondition: BonusCondition | null;
    note: string;
}

export interface EngineResult {
    resolvedAs: LineType | "none";
    lines: LineDraft[];
    /** Added to the owner's monthly line. */
    lineAdd: number;
    /** Counts as the owner's own paid sale (activity, tiers, recruit window). */
    ownSale: boolean;
    reason: string;
}

const none = (reason: string): EngineResult => ({resolvedAs: "none", lines: [], lineAdd: 0, ownSale: false, reason});

/** Commission on `base` rupees when `used` of the month's line is already gone. */
export function lineCommission(base: number, used: number, lineAmount: number, cfg: SaathiConfig): number {
    if (base <= 0) return 0;
    const room = Math.max(0, lineAmount - used);
    const under = Math.min(base, room);
    const over = base - under;
    // The part above the line pays its price minus the whole 500, also when the sale
    // crosses the line (Final Plan, the Ravi example): 2,999 then 13,996 pays
    // 12,001 × 50% + (1,995 − 500) = 7,495.50.
    const overPay = over > 0 ? Math.max(0, over - cfg.line.overCut) : 0;
    return round2(under * cfg.line.underRate + overPay);
}

function full(agentId: string, type: LineType, basis: number, amount: number, ctx: EngineCtx, note: string): LineDraft {
    return {
        agentId,
        type,
        portion: "full",
        basis,
        amount: round2(amount),
        status: "pending",
        availableAt: ctx.availableAt,
        bonusDueAt: null,
        bonusCondition: null,
        note,
    };
}

function split(
    agentId: string,
    type: LineType,
    basis: number,
    amount: number,
    ctx: EngineCtx,
    cfg: SaathiConfig,
    bonus: {at: Date; condition: BonusCondition},
    note: string,
    locked = false,
): LineDraft[] {
    if (amount <= 0) return [];
    // Sellar-lead sales always split 75 / 25, also under a saved version from before they existed.
    if (!cfg.splitTypes.includes(type) && type !== "sellar_lead") {
        const l = full(agentId, type, basis, amount, ctx, note);
        return [locked ? {...l, status: "locked"} : l];
    }
    const main = round2(amount * cfg.split.main);
    const rest = round2(amount - main);
    const lines: LineDraft[] = [
        {
            agentId,
            type,
            portion: "main",
            basis,
            amount: main,
            status: locked ? "locked" : "pending",
            availableAt: ctx.availableAt,
            bonusDueAt: null,
            bonusCondition: null,
            note,
        },
    ];
    if (rest > 0) {
        lines.push({
            agentId,
            type,
            portion: "bonus",
            basis,
            amount: rest,
            status: locked ? "locked" : "bonus_due",
            availableAt: null,
            bonusDueAt: bonus.at,
            bonusCondition: bonus.condition,
            note,
        });
    }
    return lines;
}

/** Bonus waits for the renewal: plan end + grace days. */
function renewalBonus(sale: EngineSale, cfg: SaathiConfig) {
    const end = sale.periodEnd ?? addMonths(sale.paidAt, sale.term === "3y" ? 36 : 12);
    return {at: new Date(end.getTime() + cfg.split.graceDays * DAY_MS), condition: "renewal" as const};
}
/** 3-year plans: 12 months after payment, if the shop is active then. */
const activeBonus = (sale: EngineSale) => ({at: addMonths(sale.paidAt, 12), condition: "shopActive" as const});

const isCalci = (p: PlanId | null) => p === "pos_basic";

export function computeLines(sale: EngineSale, shop: EngineShop, ctx: EngineCtx, cfg: SaathiConfig): EngineResult {
    const owner = ctx.owner;
    if (!owner) return handoverFlat(sale, shop, ctx, cfg) ?? none("Sellar's own shop");
    if (owner.status === "removed") return none("The partner has left");
    const base = Math.max(0, sale.base);
    const lineAmount = owner.kind === "agency" ? cfg.line.agency : cfg.line.agent;

    // ── Add-ons pay the owner, whoever bought them ──
    if (sale.kind === "addon") {
        let amount = 0;
        if (sale.addon === "inventory") amount = base * cfg.addons.inventory;
        else if (sale.addon === "design") amount = base * cfg.addons.design;
        else if (sale.addon === "whatsapp_official") amount = cfg.addons.whatsappOfficial[sale.addonPack || ""] || 0;
        if (amount <= 0) return none("This add-on pays no commission");
        return {
            resolvedAs: "addon",
            lines: [full(owner.id, "addon", base, amount, ctx, addonNote(sale))],
            lineAdd: 0,
            ownSale: false,
            reason: "Add-on",
        };
    }
    if (!sale.planId) return none("No plan on this sale");

    const result = primary(sale, shop, ctx, cfg, owner, base, lineAmount);
    // ── Recruit share: 250 on each new sale in the recruit's first 12 months ──
    const recruitSale = result.resolvedAs === "new_sale" || result.resolvedAs === "three_year" ||
        result.resolvedAs === "sellar_lead";
    const inWindow = !ctx.ownerFirstSaleAt || sale.paidAt < addMonths(ctx.ownerFirstSaleAt, cfg.recruit.months);
    if (recruitSale && ctx.recruiter && ctx.recruiter.active && inWindow && cfg.recruit.flat > 0) {
        result.lines.push(full(ctx.recruiter.id, "recruit", base, cfg.recruit.flat, ctx, "Your recruit's sale"));
    }
    return result;
}

function primary(
    sale: EngineSale,
    shop: EngineShop,
    ctx: EngineCtx,
    cfg: SaathiConfig,
    owner: EngineOwner,
    base: number,
    lineAmount: number,
): EngineResult {
    const plan = sale.planId as PlanId;
    const referral = owner.kind === "referral";

    // ── Calci: flat, all at once, counted nowhere else ──
    if (isCalci(plan)) {
        if (referral) return none("Referral partners earn nothing on Calci");
        const flat = sale.term === "3y" ? cfg.threeYear.pos_basic : cfg.calciOneYear;
        const amount = sale.kind === "upgrade" ? Math.max(0, flat - (ctx.upgrade?.alreadyPaid || 0)) : flat;
        if (amount <= 0) return none("Nothing more to pay on this Calci plan");
        return {
            resolvedAs: "calci",
            lines: [full(owner.id, "calci", base, amount, ctx, "Calci")],
            lineAdd: 0,
            ownSale: false,
            reason: "Calci",
        };
    }

    const renewal = (shop.everPaidBefore || shop.matchedCustomer) && sale.kind !== "upgrade";

    // ── Old-lead offer shops ──
    const offerPrice = cfg.offer.prices.some((p) => Math.abs(p - base) < 1);
    if (shop.isOfferShop && !renewal && sale.kind === "new" && offerPrice && sale.paidAt <= new Date(cfg.offer.until)) {
        if (referral) return referralFlat(owner, shop, base, ctx, cfg);
        return {
            resolvedAs: "offer",
            lines: [full(owner.id, "offer", base, base * cfg.offer.rate, ctx, "Offer price")],
            lineAdd: 0,
            ownSale: false,
            reason: "Offer shop",
        };
    }

    // ── Renewal: tier rate, locked while the partner is dormant ──
    if (renewal) {
        if (referral) return none("Referral partners are paid once per shop");
        const rate = cfg.renewalRates[owner.tier] ?? cfg.renewalRates.Bronze;
        const amount = round2(base * rate);
        const locked = !owner.activeForRenewals;
        const note = shop.matchedCustomer && !shop.everPaidBefore ? "Renewal (matched an old customer)" : "Renewal";
        return {
            resolvedAs: "renewal",
            lines: split(owner.id, "renewal", base, amount, ctx, cfg, renewalBonus(sale, cfg), note, locked),
            lineAdd: 0,
            ownSale: false,
            reason: locked ? "Renewal, locked: no own sale last month" : "Renewal",
        };
    }

    // ── Sellar lead: 50% of the price, 1 or 3 years, outside the line, split 75 / 25 ──
    if (shop.sellarLead && sale.kind === "new" && cfg.sellarLeadRate > 0) {
        if (referral) return referralFlat(owner, shop, base, ctx, cfg);
        const bonus = sale.term === "3y" ? activeBonus(sale) : renewalBonus(sale, cfg);
        const amount = round2(base * cfg.sellarLeadRate);
        return {
            resolvedAs: "sellar_lead",
            lines: split(owner.id, "sellar_lead", base, amount, ctx, cfg, bonus, "Sellar lead"),
            lineAdd: 0,
            ownSale: true,
            reason: "Sale from a Sellar lead",
        };
    }

    // ── Upgrade: the new plan's commission minus what was already paid ──
    if (sale.kind === "upgrade") {
        if (referral) return none("Referral partners are paid once per shop");
        const already = ctx.upgrade?.alreadyPaid || 0;
        const listPrice = ctx.upgrade?.targetListPrice ?? base;
        if (sale.term === "3y") {
            const amount = Math.max(0, round2(cfg.threeYear[plan] - already));
            return {
                resolvedAs: "upgrade",
                lines: split(owner.id, "upgrade", base, amount, ctx, cfg, activeBonus(sale), "Upgrade to 3 years"),
                lineAdd: 0,
                ownSale: false,
                reason: "Upgrade to 3 years",
            };
        }
        const fresh = lineCommission(listPrice, ctx.lineUsed, lineAmount, cfg);
        const amount = Math.max(0, round2(fresh - already));
        return {
            resolvedAs: "upgrade",
            lines: split(owner.id, "upgrade", base, amount, ctx, cfg, renewalBonus(sale, cfg), "Upgrade"),
            // What the shop pays to move between 1-year plans counts toward the line.
            lineAdd: base,
            ownSale: false,
            reason: "Upgrade",
        };
    }

    if (referral) return referralFlat(owner, shop, base, ctx, cfg);

    // ── 3-year: flat, outside the line ──
    if (sale.term === "3y") {
        const amount = cfg.threeYear[plan];
        return {
            resolvedAs: "three_year",
            lines: split(owner.id, "three_year", base, amount, ctx, cfg, activeBonus(sale), "3-year plan"),
            lineAdd: 0,
            ownSale: true,
            reason: "3-year plan",
        };
    }

    // ── New 1-year: the monthly line ──
    const amount = lineCommission(base, ctx.lineUsed, lineAmount, cfg);
    return {
        resolvedAs: "new_sale",
        lines: split(owner.id, "new_sale", base, amount, ctx, cfg, renewalBonus(sale, cfg), "New sale"),
        lineAdd: base,
        ownSale: true,
        reason: "New sale",
    };
}

function referralFlat(
    owner: EngineOwner,
    shop: EngineShop,
    base: number,
    ctx: EngineCtx,
    cfg: SaathiConfig,
): EngineResult {
    if (shop.referralPaid) return none("Referral already paid for this shop");
    return {
        resolvedAs: "referral",
        lines: [full(owner.id, "referral", base, cfg.referralFlat, ctx, "Referral")],
        lineAdd: 0,
        ownSale: false,
        reason: "Referral partner",
    };
}

/**
 * Sellar sells a lead or unpaid shop a partner sent to Sellar: he gets a flat amount
 * (less on Calci), once, on the shop's first plan sale, if it comes within
 * handoverMonths of the send. Not on add-ons or a renewal of an old customer.
 */
function handoverFlat(
    sale: EngineSale,
    shop: EngineShop,
    ctx: EngineCtx,
    cfg: SaathiConfig,
): EngineResult | null {
    const h = shop.handover;
    if (!h || h.status === "removed") return null;
    if (sale.kind === "addon" || !sale.planId) return null;
    if (shop.everPaidBefore || shop.matchedCustomer) return null;
    if (h.at && cfg.handoverMonths > 0 && sale.paidAt > addMonths(h.at, cfg.handoverMonths)) return null;
    const amount = isCalci(sale.planId) ? cfg.handoverCalci : cfg.handoverFlat;
    if (!(amount > 0)) return null;
    return {
        resolvedAs: "handover",
        lines: [
            full(h.agentId, "handover", Math.max(0, sale.base), amount, ctx, "Shop you sent to Sellar"),
        ],
        lineAdd: 0,
        ownSale: false,
        reason: "Handed over, sold by Sellar",
    };
}

function addonNote(sale: EngineSale) {
    if (sale.addon === "inventory") return "Inventory setup";
    if (sale.addon === "design") return "Bill and label design";
    return "WhatsApp on own number";
}
