// Sellar Saathi money model: plans, sales, ledger lines and the versioned rules.
// The engine (engine.ts) is pure and works on these types; service code reads and
// writes them in Firestore.

export const PLAN_IDS = ["pos_basic", "pos_pro", "catalogue_pro", "enterprise"] as const;
export type PlanId = (typeof PLAN_IDS)[number];
export type Term = "1y" | "3y";
export const TERM_MONTHS: Record<Term, number> = {"1y": 12, "3y": 36};
export const TERM_DAYS: Record<Term, number> = {"1y": 365, "3y": 1095};

export const PLAN_NAME: Record<PlanId, string> = {
    pos_basic: "Calci",
    pos_pro: "POS",
    catalogue_pro: "Catalogue",
    enterprise: "Enterprise",
};

export type TierName = "Bronze" | "Silver" | "Gold" | "Platinum" | "Diamond";
export type PartnerKind = "agent" | "agency" | "referral";
export type PartnerStatus = "active" | "dormant" | "locked" | "removed";

export type SaleKind = "new" | "renewal" | "upgrade" | "addon";
export type AddonKind = "inventory" | "design" | "whatsapp_official" | "whatsapp_sellar";
export type SaleSource = "icici" | "admin" | "whatsapp" | "migration";

export type LineType =
    | "new_sale"
    | "renewal"
    | "upgrade"
    | "three_year"
    | "addon"
    | "calci"
    | "offer"
    | "recruit"
    | "referral"
    | "handover"
    | "sellar_lead"
    | "reversal"
    | "opening_balance"
    | "gst_recovery"
    | "bonus_transfer";

/**
 * pending: earned, waiting for the Friday cut-off. available: can be withdrawn.
 * bonus_due: the 25% that waits for a renewal (or 12 months active on 3-year plans).
 * locked: renewal money while the partner is dormant. processing: in a payout.
 * paid, reversed (refund), forfeited (bonus not earned, lock ran out).
 */
export type LineStatus =
    | "pending"
    | "available"
    | "bonus_due"
    | "locked"
    | "processing"
    | "paid"
    | "reversed"
    | "forfeited";

export type BonusCondition = "renewal" | "shopActive";

/** One versioned set of rules. Every sale stores the version it was worked out on. */
export interface SaathiConfig {
    version: number;
    /** ISO time this version applies from. */
    effectiveFrom: string;
    /** Price before GST, by term and plan. */
    prices: Record<Term, Record<PlanId, number>>;
    /** The monthly line: first `agent`/`agency` rupees of new 1-year sales pay `underRate`. */
    line: {agent: number; agency: number; underRate: number; overCut: number};
    /** 75 / 25 split and the grace after a plan ends for the bonus. */
    split: {main: number; graceDays: number};
    /** Line types that split 75 / 25. The rest are paid in full. */
    splitTypes: LineType[];
    /** Flat commission on 3-year plans (Calci included). */
    threeYear: Record<PlanId, number>;
    /** Calci on a 1-year sale or renewal. */
    calciOneYear: number;
    offer: {rate: number; prices: number[]; until: string};
    addons: {inventory: number; design: number; whatsappOfficial: Record<string, number>};
    recruit: {flat: number; months: number};
    referralFlat: number;
    /** Paid once to the partner who sent a lead or unpaid shop to Sellar, when Sellar sells it. */
    handoverFlat: number;
    /** The same, when what Sellar sells is Calci. */
    handoverCalci: number;
    /** The sale must come within this many months of the send. */
    handoverMonths: number;
    /** A sale from a lead Sellar gave the partner: this share of the price, split 75 / 25. */
    sellarLeadRate: number;
    renewalRates: Record<TierName, number>;
    /** No longer used: shops aren't reserved any more (the sign-up code decides the owner for life). */
    reservationDays: number;
    payout: {min: number; autoAbove: number; firstSaleDays: number};
    gstRate: number;
    tds: {enabled: boolean; rate: number};
    lockForfeitMonths: number;
}

export interface Owner {
    type: "agent" | "sellar";
    agentId: string | null;
    agentName: string | null;
    code: string | null;
    /** How the owner was decided. */
    source: "code" | "lead" | "admin" | "migration" | "payment_code" | "handover" | "none";
    assignedAt: Date;
    /** A code typed at sign-up that didn't apply (the number was Sellar's or another partner's). */
    codeIgnored?: string | null;
}

export interface Period {
    /** The sale that started it. */
    saleId: string;
    /** The first sale of this run of upgrades: lines with this chainId were paid for this plan. */
    chainId: string;
    planId: PlanId;
    term: Term;
    startAt: Date;
    endAt: Date;
    /** What the shop actually paid for it, before GST. */
    paidBase: number;
    months: number;
}

/** companies/{id}.saathi, written by functions only. */
export interface ShopSaathi {
    everPaid: boolean;
    firstPaidAt: Date | null;
    currentPeriod: Period | null;
    isOfferShop: boolean;
    /** Another shop this one matched by phone or GSTIN: its sales count as renewals. */
    matchedCustomerId: string | null;
    /** Referral-partner flat already paid for this shop. */
    referralPaid?: boolean;
    /** The partner sent this lead or unpaid shop to Sellar; Sellar's first sale pays him handoverFlat. */
    handover?: {agentId: string; agentName: string; at: Date; paid: boolean} | null;
    /** The owner got this shop as a lead from Sellar: new sales pay sellarLeadRate. */
    sellarLead?: boolean;
}

export interface Sale {
    companyId: string;
    companyName: string;
    kind: SaleKind;
    planId: PlanId | null;
    term: Term;
    addon: AddonKind | null;
    /** WhatsApp pack (official_10k…) for add-ons. */
    addonPack: string | null;
    /** Price before GST, after any coupon. */
    base: number;
    paidAt: Date;
    source: SaleSource;
    orderId: string | null;
    /** Upgrade only: the credit from the old plan, and what it was. */
    upgradeCredit: number;
    fromPlan: PlanId | null;
    fromTerm: Term | null;
    payer: {upiId: string | null; name: string | null} | null;
    createdAt: Date;
    createdBy: string;
    // Filled in when the sale is processed:
    processedAt?: Date | null;
    ruleVersion?: number;
    ownerAgentId?: string | null;
    everPaidBefore?: boolean;
    resolvedAs?: LineType | "none";
    lineIds?: string[];
    reversedAt?: Date | null;
}

export interface LedgerLine {
    agentId: string;
    companyId: string | null;
    companyName: string;
    saleId: string | null;
    plan: PlanId | null;
    term: Term | null;
    type: LineType;
    portion: "main" | "bonus" | "full";
    /** The rupee amount the commission was worked out on. */
    basis: number;
    amount: number;
    status: LineStatus;
    /** pending → available on this date. */
    availableAt: Date | null;
    bonusDueAt: Date | null;
    bonusCondition: BonusCondition | null;
    lockedAt: Date | null;
    payoutId: string | null;
    ruleVersion: number;
    /** Plan chain this line was paid for (see Period.chainId). */
    chainId: string | null;
    /** A bonus a renewal released while the partner was dormant: unlocks straight to pending. */
    released?: boolean;
    /** IST month of the sale, YYYY-MM. */
    month: string;
    note: string;
    createdAt: Date;
    updatedAt: Date;
}

export interface Balances {
    available: number;
    pending: number;
    bonusDue: number;
    locked: number;
    processing: number;
    paidTotal: number;
    lifetime: number;
}

export type PayoutStatus = "awaiting_invoice" | "requested" | "in_batch" | "paid" | "rejected";

export interface Payout {
    agentId: string;
    agentName: string;
    lineIds: string[];
    gross: number;
    gst: number;
    tds: number;
    net: number;
    method: {type: "upi" | "bank"; upiId: string | null; account: string | null; ifsc: string | null; holder: string};
    invoiceFile: string | null;
    gstClaimable: boolean;
    status: PayoutStatus;
    auto: boolean;
    batchId: string | null;
    utr: string | null;
    note: string;
    requestedAt: Date;
    paidAt: Date | null;
}

export class SaathiError extends Error {
    constructor(
        public code:
            | "invalid-argument"
            | "permission-denied"
            | "not-found"
            | "already-exists"
            | "failed-precondition"
            | "resource-exhausted",
        message: string,
        public details?: Record<string, unknown>,
    ) {
        super(message);
    }
}
