"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.releaseChanges = exports.nextFromTasks = exports.parsePatch = exports.stageLabel = exports.parseNewLead = exports.classifyNumber = exports.canEdit = exports.canRead = exports.displayStage = exports.holdDaysLeft = exports.indexKeys = exports.istDayKey = exports.asDate = exports.CrmError = exports.DAY_MS = void 0;
// Pure CRM rules: no Firestore here, so every branch is unit tested.
const phone_1 = require("../shared/phone");
const types_1 = require("./types");
exports.DAY_MS = 24 * 60 * 60 * 1000;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
class CrmError extends Error {
    constructor(code, message, details) {
        super(message);
        this.code = code;
        this.details = details;
    }
}
exports.CrmError = CrmError;
/** Firestore Timestamp, Date, ISO string or millis to Date. */
function asDate(v) {
    if (!v)
        return null;
    if (v instanceof Date)
        return v;
    if (typeof v.toDate === "function")
        return v.toDate();
    if (typeof v === "string" || typeof v === "number") {
        const d = new Date(v);
        return isNaN(d.getTime()) ? null : d;
    }
    return null;
}
exports.asDate = asDate;
/** IST calendar day, "2026-12-10". The 50-a-day cap resets at midnight India time. */
function istDayKey(d) {
    return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}
exports.istDayKey = istDayKey;
function indexKeys(phone10, gstin) {
    return gstin ? [`ph_${phone10}`, `gst_${gstin}`] : [`ph_${phone10}`];
}
exports.indexKeys = indexKeys;
function holdDaysLeft(hold, now) {
    if (!hold)
        return 0;
    const until = asDate(hold.until);
    return until ? Math.max(0, Math.ceil((until.getTime() - now.getTime()) / exports.DAY_MS)) : 0;
}
exports.holdDaysLeft = holdDaysLeft;
function displayStage(lead) {
    var _a, _b;
    if ((_a = lead.system) === null || _a === void 0 ? void 0 : _a.paidAt)
        return "paid";
    if ((_b = lead.system) === null || _b === void 0 ? void 0 : _b.signedUpAt)
        return "signed_up";
    return lead.stage;
}
exports.displayStage = displayStage;
// ─── Who can see and change a lead ─────────────────────────────
function canRead(lead, v) {
    if (v.kind === "admin")
        return true;
    if (v.kind === "caller")
        return lead.owner.type === "sellar";
    return lead.owner.type === "agent" && lead.owner.agentId === v.uid;
}
exports.canRead = canRead;
/** Partners edit only while they hold the lead or after it signed up with them. */
function canEdit(lead, v) {
    if (!canRead(lead, v))
        return false;
    if (v.kind !== "agent")
        return true;
    return (!!lead.hold &&
        lead.hold.agentId === v.uid &&
        (lead.hold.status === "active" || lead.hold.status === "signed_up"));
}
exports.canEdit = canEdit;
// ─── Number check ──────────────────────────────────────────────
const iso = (d) => { var _a, _b; return (_b = (_a = asDate(d)) === null || _a === void 0 ? void 0 : _a.toISOString()) !== null && _b !== void 0 ? _b : null; };
function classifyNumber(entry, lead, v, leadId) {
    var _a, _b, _c, _d, _e;
    if (!entry)
        return { status: "free", message: "Free to add. Nobody has this number yet." };
    const staff = v.kind !== "agent";
    const base = staff ?
        {
            status: "sellar",
            message: "",
            leadId: (_a = entry.leadId) !== null && _a !== void 0 ? _a : leadId,
            ownerName: (lead === null || lead === void 0 ? void 0 : lead.owner.type) === "agent" ? lead.owner.agentName : "Sellar",
            holdUntil: ((_b = lead === null || lead === void 0 ? void 0 : lead.hold) === null || _b === void 0 ? void 0 : _b.status) === "active" ? iso(lead.hold.until) : null,
            source: lead === null || lead === void 0 ? void 0 : lead.source,
            arrivedAt: iso(lead === null || lead === void 0 ? void 0 : lead.arrivedAt),
        } :
        { status: "sellar", message: "" };
    if ((_c = lead === null || lead === void 0 ? void 0 : lead.system) === null || _c === void 0 ? void 0 : _c.paidAt) {
        return {
            ...base,
            status: "paid",
            message: staff ? `Paid shop. Owner: ${base.ownerName}.` : "This shop already uses Sellar.",
        };
    }
    if ((_d = lead === null || lead === void 0 ? void 0 : lead.system) === null || _d === void 0 ? void 0 : _d.signedUpAt) {
        if (!staff && entry.agentId === v.uid) {
            return { ...base, status: "yours", leadId: entry.leadId, message: "Signed up with you." };
        }
        return {
            ...base,
            status: "signed_up",
            message: staff ? `Signed up. Owner: ${base.ownerName}.` : "This shop already signed up with Sellar.",
        };
    }
    if (!staff) {
        if (entry.ownerType === "agent" && entry.agentId === v.uid) {
            return { status: "yours", leadId: entry.leadId, message: "Already in your leads." };
        }
        if (entry.formerAgentIds.includes(v.uid)) {
            return {
                status: "cant_again",
                message: "You held this number before. It's now with Sellar and you can't add it again.",
            };
        }
        if (entry.ownerType === "agent")
            return { status: "other_partner", message: "Held by another partner." };
        return { status: "sellar", message: "Already with Sellar." };
    }
    if (entry.ownerType === "agent") {
        const until = ((_e = lead === null || lead === void 0 ? void 0 : lead.hold) === null || _e === void 0 ? void 0 : _e.until) ? asDate(lead.hold.until) : null;
        const when = until ?
            ` until ${until.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" })}` :
            "";
        return { ...base, status: "other_partner", message: `Held by ${base.ownerName}${when}.` };
    }
    return { ...base, status: "sellar", message: "Sellar lead." };
}
exports.classifyNumber = classifyNumber;
// ─── Input parsing ─────────────────────────────────────────────
const str = (v, max = 120) => typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, max) : "";
const optStr = (v, max = 120) => str(v, max) || null;
function parseTags(v) {
    if (!Array.isArray(v))
        return [];
    const out = new Set();
    for (const t of v) {
        const s = str(t, 24).toLowerCase();
        if (s)
            out.add(s);
        if (out.size >= 8)
            break;
    }
    return [...out];
}
function parseEnum(v, list, field) {
    if (typeof v === "string" && list.includes(v))
        return v;
    throw new CrmError("invalid-argument", `Invalid ${field}.`, { field });
}
function parseMoney(v) {
    const n = typeof v === "number" ? v : Number(v);
    if (!isFinite(n) || n < 0 || n > 10000000) {
        throw new CrmError("invalid-argument", "Invalid value.", { field: "expectedValue" });
    }
    return Math.round(n);
}
function parseFuture(v, field) {
    if (v === null || v === undefined || v === "")
        return null;
    const d = asDate(v);
    if (!d)
        throw new CrmError("invalid-argument", "Invalid date.", { field });
    return d;
}
function parseNewLead(input, settings) {
    const phone10 = (0, phone_1.normalizeIndianPhone)(input.phone);
    if (!phone10) {
        throw new CrmError("invalid-argument", "Enter a 10-digit mobile number starting with 6, 7, 8 or 9.", {
            field: "phone",
        });
    }
    let gstin = null;
    if (str(input.gstin)) {
        gstin = (0, phone_1.normalizeGstin)(input.gstin);
        if (!gstin) {
            throw new CrmError("invalid-argument", "GSTIN should look like 08ABCDE1234F1Z5.", { field: "gstin" });
        }
    }
    const businessName = str(input.businessName);
    const name = str(input.name);
    if (!businessName && !name) {
        throw new CrmError("invalid-argument", "Add the shop name or the owner's name.", { field: "businessName" });
    }
    const pin = str(input.pincode, 6);
    if (pin && !/^[1-9]\d{5}$/.test(pin)) {
        throw new CrmError("invalid-argument", "Pincode should be 6 digits.", { field: "pincode" });
    }
    const email = optStr(input.email, 120);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new CrmError("invalid-argument", "Check the email address.", { field: "email" });
    }
    const interestPlan = input.interestPlan ? parseEnum(input.interestPlan, types_1.PLANS, "plan") : null;
    const expectedValue = input.expectedValue !== undefined && input.expectedValue !== null && input.expectedValue !== "" ?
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
        metAt: input.metAt ? parseEnum(input.metAt, types_1.MET_AT, "where you met") : null,
        sourceDetail: optStr(input.sourceDetail, 120),
        temperature: input.temperature ? parseEnum(input.temperature, types_1.TEMPERATURES, "temperature") : "warm",
        interestPlan,
        expectedValue,
        tags: parseTags(input.tags),
        note: optStr(input.note, 1000),
        followUpAt: parseFuture(input.followUpAt, "followUpAt"),
        nextStep: optStr(input.nextStep, 120),
    };
}
exports.parseNewLead = parseNewLead;
const STAGE_LABEL = {
    new: "New",
    contacted: "Contacted",
    interested: "Interested",
    demo: "Demo",
    ready: "Ready to pay",
    not_interested: "Not interested",
    lost: "Lost",
};
const stageLabel = (s) => { var _a; return (_a = STAGE_LABEL[s]) !== null && _a !== void 0 ? _a : s; };
exports.stageLabel = stageLabel;
/** Fields anyone who can edit may change. Phone, owner, hold and system fields are never patchable. */
function parsePatch(input, lead, settings) {
    var _a, _b, _c, _d;
    const patch = {};
    const changes = [];
    let stageChange = null;
    let newGstin = null;
    const textFields = [
        ["name", 120, "Name"],
        ["businessName", 120, "Shop name"],
        ["city", 60, "City"],
        ["category", 60, "Category"],
        ["nextStep", 120, "Next step"],
        ["lostReason", 200, "Lost reason"],
    ];
    for (const [k, max, label] of textFields) {
        if (!(k in input))
            continue;
        const v = k === "businessName" || k === "name" || k === "city" ? str(input[k], max) : optStr(input[k], max);
        if (k === "businessName" && !v) {
            throw new CrmError("invalid-argument", "Shop name can't be empty.", { field: k });
        }
        if (v !== lead[k]) {
            patch[k] = v;
            changes.push(label);
        }
    }
    if ("pincode" in input) {
        const pin = str(input.pincode, 6);
        if (pin && !/^[1-9]\d{5}$/.test(pin)) {
            throw new CrmError("invalid-argument", "Pincode should be 6 digits.", { field: "pincode" });
        }
        if ((pin || null) !== lead.pincode) {
            patch.pincode = pin || null;
            changes.push("Pincode");
        }
    }
    if ("email" in input) {
        const e = (_b = (_a = optStr(input.email, 120)) === null || _a === void 0 ? void 0 : _a.toLowerCase()) !== null && _b !== void 0 ? _b : null;
        if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) {
            throw new CrmError("invalid-argument", "Check the email address.", { field: "email" });
        }
        if (e !== lead.email) {
            patch.email = e;
            changes.push("Email");
        }
    }
    if ("gstin" in input && str(input.gstin)) {
        const g = (0, phone_1.normalizeGstin)(input.gstin);
        if (!g)
            throw new CrmError("invalid-argument", "GSTIN should look like 08ABCDE1234F1Z5.", { field: "gstin" });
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
        const s = parseEnum(input.stage, types_1.STAGES, "stage");
        if (s !== lead.stage) {
            if ((_c = lead.system) === null || _c === void 0 ? void 0 : _c.signedUpAt) {
                throw new CrmError("failed-precondition", "Sellar sets the stage once the shop signs up.", {
                    field: "stage",
                });
            }
            patch.stage = s;
            stageChange = [lead.stage, s];
            if (types_1.OPEN_STAGES.includes(s))
                patch.lostReason = null;
        }
    }
    if ("temperature" in input) {
        const t = parseEnum(input.temperature, types_1.TEMPERATURES, "temperature");
        if (t !== lead.temperature) {
            patch.temperature = t;
            changes.push("Temperature");
        }
    }
    if ("interestPlan" in input) {
        const p = input.interestPlan ? parseEnum(input.interestPlan, types_1.PLANS, "plan") : null;
        if (p !== lead.interestPlan) {
            patch.interestPlan = p;
            changes.push("Plan");
            if (!("expectedValue" in input) && p)
                patch.expectedValue = settings.planPrices[p];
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
        const m = input.metAt ? parseEnum(input.metAt, types_1.MET_AT, "where you met") : null;
        if (m !== lead.metAt) {
            patch.metAt = m;
            changes.push("Met at");
        }
    }
    if (patch.stage === "lost" && !((_d = patch.lostReason) !== null && _d !== void 0 ? _d : lead.lostReason)) {
        throw new CrmError("invalid-argument", "Say why the lead was lost.", { field: "lostReason" });
    }
    return { patch, changes, stageChange, newGstin };
}
exports.parsePatch = parsePatch;
function nextFromTasks(tasks) {
    var _a, _b;
    const open = tasks.filter((t) => !t.done && asDate(t.dueAt));
    const time = (t) => { var _a, _b; return (_b = (_a = asDate(t.dueAt)) === null || _a === void 0 ? void 0 : _a.getTime()) !== null && _b !== void 0 ? _b : 0; };
    open.sort((a, b) => time(a) - time(b));
    return {
        followUpAt: open[0] ? asDate(open[0].dueAt) : null,
        nextStep: (_b = (_a = open[0]) === null || _a === void 0 ? void 0 : _a.title) !== null && _b !== void 0 ? _b : null,
        openTasks: open.length,
    };
}
exports.nextFromTasks = nextFromTasks;
// ─── Hold release ──────────────────────────────────────────────
/**
 * Lead and index changes when a partner's hold ends without a sign-up:
 * the lead joins Sellar's pool and the partner can never add it again.
 */
function releaseChanges(lead, entry, now, status, reason) {
    var _a;
    if (!lead.hold || lead.hold.status !== "active") {
        throw new CrmError("failed-precondition", "This lead has no active hold.");
    }
    const agentId = lead.hold.agentId;
    const former = lead.formerAgentIds.includes(agentId) ? lead.formerAgentIds : [...lead.formerAgentIds, agentId];
    const leadPatch = {
        owner: { type: "sellar", agentId: null, agentName: null },
        hold: { ...lead.hold, status, endedAt: now, endReason: reason },
        formerAgentIds: former,
        assignedTo: null,
        stage: lead.stage === "not_interested" || lead.stage === "lost" ? lead.stage : "new",
        updatedAt: now,
    };
    const indexPatch = {
        ownerType: "sellar",
        agentId: null,
        formerAgentIds: entry && entry.formerAgentIds.includes(agentId) ?
            entry.formerAgentIds :
            [...((_a = entry === null || entry === void 0 ? void 0 : entry.formerAgentIds) !== null && _a !== void 0 ? _a : []), agentId],
    };
    return { leadPatch, indexPatch, agentId };
}
exports.releaseChanges = releaseChanges;
//# sourceMappingURL=logic.js.map