// Pure CRM rules: no Firestore here, so every branch is unit tested.
import {normalizeGstin, normalizeIndianPhone} from "../shared/phone";
import {
    CheckResult,
    CrmSettings,
    Hold,
    IndexEntry,
    Lead,
    MET_AT,
    MetAt,
    OPEN_STAGES,
    PLANS,
    Plan,
    STAGES,
    Stage,
    TEMPERATURES,
    Temperature,
    Viewer,
} from "./types";

export const DAY_MS = 24 * 60 * 60 * 1000;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export type CrmErrorCode =
    | "invalid-argument"
    | "already-exists"
    | "resource-exhausted"
    | "permission-denied"
    | "not-found"
    | "failed-precondition";

export class CrmError extends Error {
    constructor(
        public code: CrmErrorCode,
        message: string,
        public details?: Record<string, unknown>,
    ) {
        super(message);
    }
}

/** Firestore Timestamp, Date, ISO string or millis to Date. */
export function asDate(v: unknown): Date | null {
    if (!v) return null;
    if (v instanceof Date) return v;
    if (typeof (v as {toDate?: unknown}).toDate === "function") return (v as {toDate: () => Date}).toDate();
    if (typeof v === "string" || typeof v === "number") {
        const d = new Date(v);
        return isNaN(d.getTime()) ? null : d;
    }
    return null;
}

/** IST calendar day, "2026-12-10". The 50-a-day cap resets at midnight India time. */
export function istDayKey(d: Date): string {
    return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function indexKeys(phone10: string, gstin: string | null): string[] {
    return gstin ? [`ph_${phone10}`, `gst_${gstin}`] : [`ph_${phone10}`];
}

/** Partners with their own lead on a number: uid → leadId. Entries from before the map derive it from the owner. */
export function agentsOf(
    entry: Pick<IndexEntry, "agents" | "ownerType" | "agentId" | "leadId"> | null,
): Record<string, string> {
    if (!entry) return {};
    if (entry.agents) return {...entry.agents};
    return entry.ownerType === "agent" && entry.agentId ? {[entry.agentId]: entry.leadId} : {};
}

/** "1 other partner has this lead." / "3 other partners have this lead." */
export function othersText(n: number): string {
    return n === 1 ? "1 other partner has this lead." : `${n} other partners have this lead.`;
}

export function holdDaysLeft(hold: Pick<Hold, "until"> | null, now: Date): number {
    if (!hold) return 0;
    const until = asDate(hold.until);
    return until ? Math.max(0, Math.ceil((until.getTime() - now.getTime()) / DAY_MS)) : 0;
}

export function displayStage(lead: Pick<Lead, "stage" | "system">): Stage | "signed_up" | "paid" {
    if (lead.system?.paidAt) return "paid";
    if (lead.system?.signedUpAt) return "signed_up";
    return lead.stage;
}

// ─── Who can see and change a lead ─────────────────────────────

export function canRead(lead: Pick<Lead, "owner">, v: Viewer): boolean {
    if (v.kind === "admin") return true;
    if (v.kind === "caller") return lead.owner.type === "sellar";
    return lead.owner.type === "agent" && lead.owner.agentId === v.uid;
}

/** Anyone who can read a lead can work it. A partner's lead stays his until he sends it to Sellar. */
export function canEdit(lead: Pick<Lead, "owner" | "hold">, v: Viewer): boolean {
    return canRead(lead, v);
}

// ─── Number check ──────────────────────────────────────────────

const iso = (d: unknown) => asDate(d)?.toISOString() ?? null;

/**
 * What a number check says. A shop that signed up or paid is refused to partners; any
 * other number is free to add, with how many other partners have it.
 */
export function classifyNumber(
    entry: IndexEntry | null,
    lead: Lead | null,
    v: Viewer,
    leadId?: string,
): CheckResult {
    if (!entry) return {status: "free", message: "Free to add. Nobody has this number yet.", others: 0};
    const staff = v.kind !== "agent";
    const agents = agentsOf(entry);
    const partnerCount = Object.keys(agents).length;
    const base: CheckResult = staff ?
        {
            status: "sellar",
            message: "",
            leadId: entry.leadId ?? leadId,
            ownerName: lead?.owner.type === "agent" ? lead.owner.agentName : "Sellar",
            holdUntil: null,
            source: lead?.source,
            arrivedAt: iso(lead?.arrivedAt),
            others: partnerCount,
        } :
        {status: "sellar", message: ""};

    if (lead?.system?.paidAt) {
        return {
            ...base,
            status: "paid",
            message: staff ? `Paid shop. Owner: ${base.ownerName}.` : "This shop already uses Sellar.",
        };
    }
    if (lead?.system?.signedUpAt) {
        if (!staff && entry.agentId === v.uid && entry.ownerType === "agent") {
            return {...base, status: "yours", leadId: entry.leadId, message: "Signed up with you."};
        }
        return {
            ...base,
            status: "signed_up",
            message: staff ? `Signed up. Owner: ${base.ownerName}.` : "This shop already signed up with Sellar.",
        };
    }
    if (!staff) {
        const others = Object.keys(agents).filter((id) => id !== v.uid).length;
        if (agents[v.uid]) {
            return {status: "yours", leadId: agents[v.uid], others, message: "Already in your leads."};
        }
        return {status: "free", others, message: others ? `Free to add. ${othersText(others)}` : "Free to add."};
    }
    if (partnerCount) {
        const more = partnerCount > 1 ? ` and ${partnerCount - 1} more` : "";
        const who = lead?.owner.type === "agent" ?
            `${base.ownerName}${more}` :
            `${partnerCount} partner${partnerCount > 1 ? "s" : ""}`;
        return {...base, status: "other_partner", message: `Partner lead: ${who}.`};
    }
    return {...base, status: "sellar", message: "Sellar lead."};
}

// ─── Input parsing ─────────────────────────────────────────────

const str = (v: unknown, max = 120): string =>
    typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, max) : "";
const optStr = (v: unknown, max = 120): string | null => str(v, max) || null;

function parseTags(v: unknown): string[] {
    if (!Array.isArray(v)) return [];
    const out = new Set<string>();
    for (const t of v) {
        const s = str(t, 24).toLowerCase();
        if (s) out.add(s);
        if (out.size >= 8) break;
    }
    return [...out];
}

function parseEnum<T extends string>(v: unknown, list: readonly T[], field: string): T {
    if (typeof v === "string" && (list as readonly string[]).includes(v)) return v as T;
    throw new CrmError("invalid-argument", `Invalid ${field}.`, {field});
}

function parseMoney(v: unknown): number {
    const n = typeof v === "number" ? v : Number(v);
    if (!isFinite(n) || n < 0 || n > 10_000_000) {
        throw new CrmError("invalid-argument", "Invalid value.", {field: "expectedValue"});
    }
    return Math.round(n);
}

function parseFuture(v: unknown, field: string): Date | null {
    if (v === null || v === undefined || v === "") return null;
    const d = asDate(v);
    if (!d) throw new CrmError("invalid-argument", "Invalid date.", {field});
    return d;
}

export interface NewLeadFields {
    phone10: string;
    gstin: string | null;
    name: string;
    businessName: string;
    email: string | null;
    city: string;
    pincode: string | null;
    category: string | null;
    metAt: MetAt | null;
    sourceDetail: string | null;
    temperature: Temperature;
    interestPlan: Plan | null;
    expectedValue: number;
    tags: string[];
    note: string | null;
    followUpAt: Date | null;
    nextStep: string | null;
}

export function parseNewLead(input: Record<string, unknown>, settings: CrmSettings): NewLeadFields {
    const phone10 = normalizeIndianPhone(input.phone);
    if (!phone10) {
        throw new CrmError("invalid-argument", "Enter a 10-digit mobile number starting with 6, 7, 8 or 9.", {
            field: "phone",
        });
    }
    let gstin: string | null = null;
    if (str(input.gstin)) {
        gstin = normalizeGstin(input.gstin);
        if (!gstin) {
            throw new CrmError("invalid-argument", "GSTIN should look like 08ABCDE1234F1Z5.", {field: "gstin"});
        }
    }
    const businessName = str(input.businessName);
    const name = str(input.name);
    if (!businessName && !name) {
        throw new CrmError("invalid-argument", "Add the shop name or the owner's name.", {field: "businessName"});
    }
    const pin = str(input.pincode, 6);
    if (pin && !/^[1-9]\d{5}$/.test(pin)) {
        throw new CrmError("invalid-argument", "Pincode should be 6 digits.", {field: "pincode"});
    }
    const email = optStr(input.email, 120);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new CrmError("invalid-argument", "Check the email address.", {field: "email"});
    }
    const interestPlan = input.interestPlan ? parseEnum(input.interestPlan, PLANS, "plan") : null;
    const expectedValue =
        input.expectedValue !== undefined && input.expectedValue !== null && input.expectedValue !== "" ?
            parseMoney(input.expectedValue) :
            interestPlan ?
                settings.planPrices[interestPlan] :
                0;
    return {
        phone10,
        gstin,
        name,
        businessName: businessName || name,
        email: email ? email.toLowerCase() : null,
        city: str(input.city, 60),
        pincode: pin || null,
        category: optStr(input.category, 60),
        metAt: input.metAt ? parseEnum(input.metAt, MET_AT, "where you met") : null,
        sourceDetail: optStr(input.sourceDetail, 120),
        temperature: input.temperature ? parseEnum(input.temperature, TEMPERATURES, "temperature") : "warm",
        interestPlan,
        expectedValue,
        tags: parseTags(input.tags),
        note: optStr(input.note, 1000),
        followUpAt: parseFuture(input.followUpAt, "followUpAt"),
        nextStep: optStr(input.nextStep, 120),
    };
}

const STAGE_LABEL: Record<Stage, string> = {
    new: "New",
    contacted: "Contacted",
    interested: "Interested",
    demo: "Demo",
    ready: "Ready to pay",
    not_interested: "Not interested",
    lost: "Lost",
};
export const stageLabel = (s: string) => STAGE_LABEL[s as Stage] ?? s;

export interface ParsedPatch {
    patch: Partial<Lead>;
    changes: string[];
    stageChange: [Stage, Stage] | null;
    newGstin: string | null;
}

/** Fields anyone who can edit may change. Phone, owner, hold and system fields are never patchable. */
export function parsePatch(input: Record<string, unknown>, lead: Lead, settings: CrmSettings): ParsedPatch {
    const patch: Partial<Lead> = {};
    const changes: string[] = [];
    let stageChange: [Stage, Stage] | null = null;
    let newGstin: string | null = null;
    const textFields: [keyof Lead, number, string][] = [
        ["name", 120, "Name"],
        ["businessName", 120, "Shop name"],
        ["city", 60, "City"],
        ["category", 60, "Category"],
        ["nextStep", 120, "Next step"],
        ["lostReason", 200, "Lost reason"],
    ];
    for (const [k, max, label] of textFields) {
        if (!(k in input)) continue;
        const v = k === "businessName" || k === "name" || k === "city" ? str(input[k], max) : optStr(input[k], max);
        if (k === "businessName" && !v) {
            throw new CrmError("invalid-argument", "Shop name can't be empty.", {field: k});
        }
        if (v !== lead[k]) {
            (patch as Record<string, unknown>)[k] = v;
            changes.push(label);
        }
    }
    if ("pincode" in input) {
        const pin = str(input.pincode, 6);
        if (pin && !/^[1-9]\d{5}$/.test(pin)) {
            throw new CrmError("invalid-argument", "Pincode should be 6 digits.", {field: "pincode"});
        }
        if ((pin || null) !== lead.pincode) {
            patch.pincode = pin || null;
            changes.push("Pincode");
        }
    }
    if ("email" in input) {
        const e = optStr(input.email, 120)?.toLowerCase() ?? null;
        if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) {
            throw new CrmError("invalid-argument", "Check the email address.", {field: "email"});
        }
        if (e !== lead.email) {
            patch.email = e;
            changes.push("Email");
        }
    }
    if ("gstin" in input && str(input.gstin)) {
        const g = normalizeGstin(input.gstin);
        if (!g) throw new CrmError("invalid-argument", "GSTIN should look like 08ABCDE1234F1Z5.", {field: "gstin"});
        if (lead.gstin && lead.gstin !== g) {
            throw new CrmError("failed-precondition", "This lead already has a GSTIN. Ask Sellar to change it.", {
                field: "gstin",
            });
        }
        if (!lead.gstin) {
            patch.gstin = g;
            newGstin = g;
            changes.push("GSTIN");
        }
    }
    if ("stage" in input) {
        const s = parseEnum(input.stage, STAGES, "stage");
        if (s !== lead.stage) {
            if (lead.system?.signedUpAt) {
                throw new CrmError("failed-precondition", "Sellar sets the stage once the shop signs up.", {
                    field: "stage",
                });
            }
            patch.stage = s;
            stageChange = [lead.stage, s];
            if (OPEN_STAGES.includes(s)) patch.lostReason = null;
        }
    }
    if ("temperature" in input) {
        const t = parseEnum(input.temperature, TEMPERATURES, "temperature");
        if (t !== lead.temperature) {
            patch.temperature = t;
            changes.push("Temperature");
        }
    }
    if ("interestPlan" in input) {
        const p = input.interestPlan ? parseEnum(input.interestPlan, PLANS, "plan") : null;
        if (p !== lead.interestPlan) {
            patch.interestPlan = p;
            changes.push("Plan");
            if (!("expectedValue" in input) && p) patch.expectedValue = settings.planPrices[p];
        }
    }
    if ("expectedValue" in input) {
        const n = parseMoney(input.expectedValue);
        if (n !== lead.expectedValue) {
            patch.expectedValue = n;
            changes.push("Value");
        }
    }
    if ("tags" in input) {
        const t = parseTags(input.tags);
        if (t.join("|") !== lead.tags.join("|")) {
            patch.tags = t;
            changes.push("Tags");
        }
    }
    if ("metAt" in input) {
        const m = input.metAt ? parseEnum(input.metAt, MET_AT, "where you met") : null;
        if (m !== lead.metAt) {
            patch.metAt = m;
            changes.push("Met at");
        }
    }
    if (patch.stage === "lost" && !(patch.lostReason ?? lead.lostReason)) {
        throw new CrmError("invalid-argument", "Say why the lead was lost.", {field: "lostReason"});
    }
    return {patch, changes, stageChange, newGstin};
}

// ─── Tasks drive "next step" and the Today view ────────────────

export interface TaskLike {
    title: string;
    dueAt: unknown;
    done: boolean;
}

export function nextFromTasks(tasks: TaskLike[]): {
    followUpAt: Date | null;
    nextStep: string | null;
    openTasks: number;
} {
    const open = tasks.filter((t) => !t.done && asDate(t.dueAt));
    const time = (t: TaskLike) => asDate(t.dueAt)?.getTime() ?? 0;
    open.sort((a, b) => time(a) - time(b));
    return {
        followUpAt: open[0] ? asDate(open[0].dueAt) : null,
        nextStep: open[0]?.title ?? null,
        openTasks: open.length,
    };
}

// ─── A partner's lead moves to Sellar ─────────────────────────

/**
 * Lead and index changes when a partner's lead moves to Sellar: he sends it, an admin
 * moves it, or an old hold ran out. It stays in his list, greyed out (formerAgentIds),
 * and nothing stops him adding the number again later.
 */
export function releaseChanges(
    lead: Lead,
    leadId: string,
    entries: (IndexEntry | null)[],
    now: Date,
    status: "lapsed" | "released",
    reason: string,
    sent: {at: Date; name: string} | null = null,
) {
    const agentId = lead.owner.type === "agent" ? lead.owner.agentId : null;
    if (!agentId) throw new CrmError("failed-precondition", "This lead is already Sellar's.");
    const former = lead.formerAgentIds.includes(agentId) ? lead.formerAgentIds : [...lead.formerAgentIds, agentId];
    const leadPatch: Partial<Lead> = {
        owner: {type: "sellar", agentId: null, agentName: null},
        ...(lead.hold ? {hold: {...lead.hold, status, endedAt: now, endReason: reason}} : {}),
        formerAgentIds: former,
        assignedTo: null,
        stage: lead.stage === "not_interested" || lead.stage === "lost" ? lead.stage : "new",
        updatedAt: now,
        ...(sent ? {sentToSellar: {agentId, agentName: sent.name, at: sent.at}} : {}),
    };
    const indexPatches = entries.map((entry) => {
        if (!entry) return null;
        const agents = agentsOf(entry);
        if (agents[agentId] === leadId) delete agents[agentId];
        const patch: Partial<IndexEntry> = {agents};
        // The main lead turns Sellar's; another partner's main lead stays his.
        if (entry.leadId === leadId) {
            patch.ownerType = "sellar";
            patch.agentId = null;
        }
        if (sent) patch.sent = {...(entry.sent || {}), [agentId]: {at: sent.at, name: sent.name, leadId}};
        return patch;
    });
    return {leadPatch, indexPatches, agentId};
}
