// Sellar Saathi CRM: shared shapes for crmLeads, leadIndex and the callables.
// The client mirror is src/lib/crm/types.ts: keep the two in step.

export const STAGES = ["new", "contacted", "interested", "demo", "ready", "not_interested", "lost"] as const;
export type Stage = (typeof STAGES)[number];
export const OPEN_STAGES: readonly Stage[] = ["new", "contacted", "interested", "demo", "ready"];

export const TEMPERATURES = ["hot", "warm", "cold"] as const;
export type Temperature = (typeof TEMPERATURES)[number];

export const PLANS = ["pos_basic", "pos_pro", "catalogue_pro", "enterprise"] as const;
export type Plan = (typeof PLANS)[number];

export const SOURCES = [
    "agent",
    "sellar_signup",
    "sellar_website",
    "sellar_import",
    "sellar_calling",
    "whatsapp_reply",
    "handover",
] as const;
export type Source = (typeof SOURCES)[number];

/** Where a partner met the shop. Free text is not allowed so reports stay groupable. */
export const MET_AT = ["walk_in", "market_visit", "referral", "expo", "cold_call", "whatsapp", "other"] as const;
export type MetAt = (typeof MET_AT)[number];

export const ACTIVITY_TYPES = [
    "call",
    "whatsapp",
    "visit",
    "note", // logged by people
    "created",
    "edit",
    "stage",
    "task",
    "assign",
    "hold",
    "owner",
    "system", // written by the server
] as const;
export type ActivityType = (typeof ACTIVITY_TYPES)[number];
export const LOGGABLE: readonly ActivityType[] = ["call", "whatsapp", "visit", "note"];

export const OUTCOMES = ["interested", "call_back", "no_answer", "busy", "not_interested", "wrong_number"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export type HoldStatus = "active" | "signed_up" | "lapsed" | "released";

export interface Owner {
    type: "agent" | "sellar";
    agentId: string | null;
    agentName: string | null;
}
export interface Hold {
    agentId: string;
    agentName: string;
    startedAt: Date;
    until: Date;
    status: HoldStatus;
    endedAt?: Date | null;
    endReason?: string | null;
}
export interface Person {
    uid: string;
    name: string;
    role: ViewerKind;
}
export interface LeadSystem {
    companyId: string | null;
    signedUpAt: Date | null;
    reservationUntil: Date | null;
    paidAt: Date | null;
    plan: string | null;
}

/** A partner sent this lead to Sellar: it turns grey for him, and pays him a reward if it buys within 12 months. */
export interface SentToSellar {
    agentId: string;
    agentName: string;
    at: Date;
}

/** Set when Sellar gives a lead to a partner; worked turns true at the partner's first call, message, visit or note. */
export interface Given {
    at: Date;
    by: Person;
    worked: boolean;
}

export interface Lead {
    phone10: string;
    gstin: string | null;
    name: string;
    businessName: string;
    email: string | null;
    city: string;
    pincode: string | null;
    category: string | null;
    source: Source;
    sourceDetail: string | null;
    metAt: MetAt | null;
    arrivedAt: Date;
    owner: Owner;
    /** Old 15-day holds only. New leads have none: a partner keeps his lead until he sends it to Sellar. */
    hold: Hold | null;
    /** Partners who had this lead before (sent it to Sellar, or an old hold ended). Lists it greyed out for them. */
    formerAgentIds: string[];
    sentToSellar?: SentToSellar | null;
    /** Partners with their own lead on this number (this one included), for "2 other partners have this lead". */
    partners?: number;
    assignedTo: Person | null;
    given?: Given | null;
    stage: Stage;
    temperature: Temperature;
    interestPlan: Plan | null;
    expectedValue: number;
    tags: string[];
    followUpAt: Date | null;
    nextStep: string | null;
    openTasks: number;
    lastActivityAt: Date | null;
    lastActivityType: ActivityType | null;
    firstResponseAt: Date | null;
    lostReason: string | null;
    system: LeadSystem | null;
    createdBy: Person;
    createdAt: Date;
    updatedAt: Date;
}

/**
 * leadIndex/ph_{phone} and gst_{gstin}. Any number of partners can have their own lead on
 * a number; the code a shop signs up with decides who owns it.
 */
export interface IndexEntry {
    /** The number's main lead: the shop's lead once it signs up, else the first one added. */
    leadId: string;
    ownerType: "agent" | "sellar";
    agentId: string | null;
    /** Old: partners whose hold ended. No longer stops anyone adding the number. */
    formerAgentIds: string[];
    /** Every partner with his own lead on this number: uid → leadId. Missing on entries from before. */
    agents?: Record<string, string>;
    /** Partners who sent this number to Sellar, for the reward if the shop pays within 12 months. */
    sent?: Record<string, {at: Date; name: string; leadId: string}>;
}

export type ViewerKind = "admin" | "caller" | "agent";
export interface Viewer {
    uid: string;
    name: string;
    kind: ViewerKind;
}

export interface CrmSettings {
    /** No longer used: leads aren't held for a time any more. */
    holdDays: number;
    dailyCap: number;
    planPrices: Record<Plan, number>;
}

export const DEFAULT_SETTINGS: CrmSettings = {
    holdDays: 15,
    dailyCap: 50,
    // 1-year prices from 1 Jan 2027, before GST.
    planPrices: {pos_basic: 999, pos_pro: 2999, catalogue_pro: 3999, enterprise: 4999},
};

/** What a number check tells the person asking. Partners never see another partner's name. */
export type CheckStatus =
    | "free"
    | "invalid"
    | "yours"
    | "sellar"
    | "other_partner"
    | "cant_again" // no longer returned
    | "signed_up"
    | "paid";

export interface CheckResult {
    status: CheckStatus;
    message: string;
    leadId?: string;
    /** How many other partners have their own lead on this number. */
    others?: number;
    /** Admins and callers only. */
    ownerName?: string | null;
    holdUntil?: string | null;
    source?: Source;
    arrivedAt?: string | null;
}
