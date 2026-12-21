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
    hold: Hold | null;
    formerAgentIds: string[];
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

export interface IndexEntry {
    leadId: string;
    ownerType: "agent" | "sellar";
    agentId: string | null;
    /** Partners who held this number before: they can never add it again. */
    formerAgentIds: string[];
}

export type ViewerKind = "admin" | "caller" | "agent";
export interface Viewer {
    uid: string;
    name: string;
    kind: ViewerKind;
}

export interface CrmSettings {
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
    | "cant_again"
    | "signed_up"
    | "paid";

export interface CheckResult {
    status: CheckStatus;
    message: string;
    leadId?: string;
    /** Admins and callers only. */
    ownerName?: string | null;
    holdUntil?: string | null;
    source?: Source;
    arrivedAt?: string | null;
}
