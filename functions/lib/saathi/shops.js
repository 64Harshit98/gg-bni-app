"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.setOfferShop = exports.handOverShop = exports.changeShopOwner = exports.applyPaymentCode = exports.previewCode = exports.assignShopOwner = exports.rewardSender = exports.partnerByCode = exports.emptySaathi = exports.decideOwner = exports.toLeadView = void 0;
// Shop ownership. Every shop stores its owner: a partner, or Sellar. The code a shop signs
// up with decides it, once, for life:
//   a working partner's code → that partner (his own lead on the number is the shop's lead);
//   no code, or a code that doesn't work → Sellar.
// Any number of partners can have their own lead on a number; the others' leads close
// when the shop signs up. There is no hold and no reservation. A partner can send a lead,
// or a shop that signed up with him and hasn't paid, to Sellar: if it pays within 12 months
// he gets handoverFlat (handoverCalci on Calci). Only super admin can change an owner later.
const phone_1 = require("../shared/phone");
const logic_1 = require("../crm/logic");
const service_1 = require("../crm/service");
const common_1 = require("./common");
const config_1 = require("./config");
const dates_1 = require("./dates");
const types_1 = require("./types");
const SYSTEM = { uid: "system", name: "Sellar", role: "admin" };
const OPEN_STAGES = ["new", "contacted", "interested", "demo", "ready"];
function toLeadView(id, l) {
    var _a, _b, _c, _d, _e, _f, _g, _h, _j, _k, _l;
    return {
        id,
        ownerType: ((_a = l.owner) === null || _a === void 0 ? void 0 : _a.type) === "agent" ? "agent" : "sellar",
        agentId: (_c = (_b = l.owner) === null || _b === void 0 ? void 0 : _b.agentId) !== null && _c !== void 0 ? _c : null,
        agentName: (_e = (_d = l.owner) === null || _d === void 0 ? void 0 : _d.agentName) !== null && _e !== void 0 ? _e : null,
        holdStatus: (_g = (_f = l.hold) === null || _f === void 0 ? void 0 : _f.status) !== null && _g !== void 0 ? _g : null,
        holdUntil: (0, dates_1.asDate)((_h = l.hold) === null || _h === void 0 ? void 0 : _h.until),
        source: String(l.source || ""),
        firstResponseAt: (0, dates_1.asDate)(l.firstResponseAt),
        assigned: !!l.assignedTo,
        arrivedAt: (0, dates_1.asDate)(l.arrivedAt),
        companyId: (_k = (_j = l.system) === null || _j === void 0 ? void 0 : _j.companyId) !== null && _k !== void 0 ? _k : null,
        paidAt: (0, dates_1.asDate)((_l = l.system) === null || _l === void 0 ? void 0 : _l.paidAt),
        given: !!l.given,
    };
}
exports.toLeadView = toLeadView;
const canSell = (p) => !!p && p.status !== "locked" && p.status !== "removed";
/** A Sellar sign-up lead nobody at Sellar has worked: it moves to the partner whose code the shop used. */
const isSoftLead = (l) => l.ownerType === "sellar" && l.source === "sellar_signup" && !l.firstResponseAt && !l.assigned;
/** Pure: who owns a shop that just signed up. The code decides. */
function decideOwner(args) {
    var _a, _b, _c, _d;
    const { companyId, code } = args;
    const codeAgent = canSell(args.codeAgent) ? args.codeAgent : null;
    const seen = new Set();
    const leads = args.leads.filter((l) => (seen.has(l.id) ? false : (seen.add(l.id), true)));
    const other = leads.find((l) => l.paidAt && l.companyId && l.companyId !== companyId);
    const matchedCustomerId = (_a = other === null || other === void 0 ? void 0 : other.companyId) !== null && _a !== void 0 ? _a : null;
    if (codeAgent) {
        const own = (_b = leads.find((l) => l.ownerType === "agent" && l.agentId === codeAgent.id)) !== null && _b !== void 0 ? _b : null;
        const soft = own ? null : (_c = leads.find(isSoftLead)) !== null && _c !== void 0 ? _c : null;
        return {
            owner: {
                type: "agent",
                agentId: codeAgent.id,
                agentName: codeAgent.name,
                code: codeAgent.code,
                source: "code",
            },
            lead: own !== null && own !== void 0 ? own : soft,
            takeSoftLead: !!soft,
            matchedCustomerId,
            sellarLead: !!(own === null || own === void 0 ? void 0 : own.given),
        };
    }
    const sellarLead = (_d = leads.find((l) => l.ownerType === "sellar")) !== null && _d !== void 0 ? _d : null;
    return {
        owner: {
            type: "sellar",
            agentId: null,
            agentName: null,
            code: null,
            source: "none",
            codeIgnored: code || null,
        },
        lead: sellarLead,
        takeSoftLead: false,
        matchedCustomerId,
        sellarLead: false,
    };
}
exports.decideOwner = decideOwner;
const emptySaathi = () => ({
    everPaid: false,
    firstPaidAt: null,
    currentPeriod: null,
    isOfferShop: false,
    matchedCustomerId: null,
    referralPaid: false,
});
exports.emptySaathi = emptySaathi;
/** The partner a typed code belongs to (agents only; shop-to-shop codes aren't partners). */
async function partnerByCode(db, code) {
    var _a, _b, _c;
    const c = (0, common_1.str)(code, 20).toUpperCase();
    if (!c)
        return null;
    const ref = await db.doc(`referrals/${c}`).get();
    let id = ref.exists && ((_a = ref.data()) === null || _a === void 0 ? void 0 : _a.type) !== "company" ? String(((_b = ref.data()) === null || _b === void 0 ? void 0 : _b.ownerId) || "") : "";
    if (!id) {
        const q = await db.collection("agents").where("ownReferralCode", "==", c).limit(1).get();
        id = ((_c = q.docs[0]) === null || _c === void 0 ? void 0 : _c.id) || "";
    }
    return id ? (0, common_1.readPartner)(db, id) : null;
}
exports.partnerByCode = partnerByCode;
/** The partner who first sent this number to Sellar, if that was within the reward window. */
function rewardSender(entries, now, months) {
    let best = null;
    for (const e of entries) {
        for (const [agentId, x] of Object.entries((e === null || e === void 0 ? void 0 : e.sent) || {})) {
            const at = (0, dates_1.asDate)(x.at);
            if (!at || (months > 0 && (0, dates_1.addMonths)(at, months) < now))
                continue;
            // The first to send it gets the reward.
            if (!best || at < best.at)
                best = { agentId, agentName: x.name || "Partner", at };
        }
    }
    return best;
}
exports.rewardSender = rewardSender;
/**
 * Runs once when a shop is created (Firestore trigger). Decides the owner from the
 * sign-up code, links or makes the shop's CRM lead, and closes every other lead on the
 * number. Safe to run again.
 */
async function assignShopOwner(deps, companyId) {
    var _a, _b;
    const { db } = deps;
    const now = deps.now();
    const cfg = await (0, config_1.configAt)(db, now);
    const companyRef = db.doc(`companies/${companyId}`);
    const first = await companyRef.get();
    if (!first.exists)
        return { skipped: "no shop" };
    const c0 = first.data();
    if (c0.owner)
        return { skipped: "owner already set" };
    const info = (await db.doc(`companies/${companyId}/business_info/${companyId}`).get()).data() || {};
    const referral = (c0.referralDetails || null);
    const codeAgent = (referral === null || referral === void 0 ? void 0 : referral.referrerId) && referral.type !== "company" ? await (0, common_1.readPartner)(db, referral.referrerId) : null;
    const code = (referral === null || referral === void 0 ? void 0 : referral.code) ? String(referral.code).toUpperCase() : null;
    const phone10 = (0, phone_1.normalizeIndianPhone)((_a = c0.ownerPhoneNumber) !== null && _a !== void 0 ? _a : info.phoneNumber);
    const gstin = (0, phone_1.normalizeGstin)((_b = info.gstin) !== null && _b !== void 0 ? _b : info.gstNumber);
    const shopName = (0, common_1.str)(c0.name) || (0, common_1.str)(info.businessName) || "Shop";
    return db.runTransaction(async (tx) => {
        var _a, _b, _c, _d, _e, _f, _g, _h, _j, _k, _l;
        const fresh = await tx.get(companyRef);
        if (!fresh.exists || ((_a = fresh.data()) === null || _a === void 0 ? void 0 : _a.owner))
            return { skipped: "owner already set" };
        const keys = [phone10 ? `ph_${phone10}` : null, gstin ? `gst_${gstin}` : null].filter(Boolean);
        const idx = await Promise.all(keys.map((k) => tx.get(db.doc(`leadIndex/${k}`))));
        const entries = idx.map((s) => (s.exists ? s.data() : null));
        const leadIds = [...new Set(entries.flatMap((e) => (e ? [e.leadId, ...Object.values((0, logic_1.agentsOf)(e))] : [])))]
            .filter((id) => !!id && !id.includes("/"))
            .slice(0, 30);
        const leadSnaps = await Promise.all(leadIds.map((id) => tx.get(db.doc(`crmLeads/${id}`))));
        const leads = leadSnaps.filter((s) => s.exists).map((s) => ({
            view: toLeadView(s.id, s.data()),
            data: s.data(),
        }));
        const d = decideOwner({ companyId, code, codeAgent, leads: leads.map((l) => l.view), now });
        const owner = {
            ...d.owner,
            code: d.owner.type === "agent" ? d.owner.code || (codeAgent === null || codeAgent === void 0 ? void 0 : codeAgent.code) || null : null,
            assignedAt: now,
            codeIgnored: (_b = d.owner.codeIgnored) !== null && _b !== void 0 ? _b : null,
        };
        // A Sellar shop a partner sent to Sellar in the last 12 months pays him a reward on its first sale.
        const sender = owner.type === "sellar" ? rewardSender(entries, now, cfg.handoverMonths) : null;
        tx.set(companyRef, {
            owner,
            reservation: null,
            saathi: {
                ...(0, exports.emptySaathi)(),
                matchedCustomerId: d.matchedCustomerId,
                sellarLead: d.sellarLead,
                handover: sender ? { ...sender, paid: false } : null,
            },
        }, { merge: true });
        tx.set(companyRef.collection("ownerLog").doc(), {
            at: now,
            by: "system",
            to: owner,
            reason: owner.source === "code" ?
                "Partner code at sign-up" :
                owner.codeIgnored ? `Partner code ${owner.codeIgnored} doesn't work` : "No partner code",
        });
        const system = { companyId, signedUpAt: now, reservationUntil: null, paidAt: null, plan: null };
        const chosen = d.lead ? leads.find((l) => l.view.id === d.lead.id) : undefined;
        let shopLeadId = null;
        if (chosen) {
            shopLeadId = chosen.view.id;
            const ref = db.doc(`crmLeads/${chosen.view.id}`);
            const was = chosen.data.system;
            const patch = {
                system: {
                    companyId: (_c = was === null || was === void 0 ? void 0 : was.companyId) !== null && _c !== void 0 ? _c : companyId,
                    signedUpAt: (_d = was === null || was === void 0 ? void 0 : was.signedUpAt) !== null && _d !== void 0 ? _d : now,
                    reservationUntil: null,
                    paidAt: (_e = was === null || was === void 0 ? void 0 : was.paidAt) !== null && _e !== void 0 ? _e : null,
                    plan: (_f = was === null || was === void 0 ? void 0 : was.plan) !== null && _f !== void 0 ? _f : null,
                },
                updatedAt: now,
                lastActivityAt: now,
                lastActivityType: "system",
            };
            if (d.takeSoftLead && owner.agentId) {
                patch.owner = { type: "agent", agentId: owner.agentId, agentName: owner.agentName };
                patch.assignedTo = null;
                tx.set(ref.collection("activities").doc(), {
                    type: "owner",
                    text: `Signed up with ${owner.agentName || "a partner"}'s code, so the lead moved to them`,
                    at: now,
                    by: SYSTEM,
                    outcome: null,
                });
            }
            else if (((_g = chosen.data.hold) === null || _g === void 0 ? void 0 : _g.status) === "active") {
                patch["hold.status"] = "signed_up";
            }
            tx.update(ref, patch);
            tx.set(ref.collection("activities").doc(), {
                type: "system",
                text: `Signed up in the app as ${shopName}` +
                    (owner.codeIgnored ? ` (code ${owner.codeIgnored} didn't work)` : ""),
                at: now,
                by: SYSTEM,
                outcome: null,
            });
        }
        else if (phone10) {
            const ref = db.collection("crmLeads").doc();
            shopLeadId = ref.id;
            const agent = owner.type === "agent" && owner.agentId;
            const lead = {
                phone10,
                gstin: gstin || null,
                name: (0, common_1.str)(info.ownerName) || (0, common_1.str)(info.name) || shopName,
                businessName: shopName,
                email: (0, common_1.str)(info.email) || null,
                city: (0, common_1.str)(info.city),
                pincode: (0, common_1.str)(info.postalCode) || (0, common_1.str)(info.pincode) || null,
                category: (0, common_1.str)(info.businessType) || null,
                source: agent ? "agent" : "sellar_signup",
                sourceDetail: agent ? "Signed up with the partner code" : "Signed up in the app",
                metAt: null,
                arrivedAt: now,
                owner: { type: owner.type, agentId: owner.agentId, agentName: owner.agentName },
                hold: null,
                formerAgentIds: [],
                assignedTo: null,
                given: null,
                stage: "new",
                temperature: "hot",
                interestPlan: null,
                expectedValue: 0,
                tags: [],
                followUpAt: null,
                nextStep: null,
                openTasks: 0,
                lastActivityAt: now,
                lastActivityType: "created",
                firstResponseAt: null,
                lostReason: null,
                system,
                createdBy: SYSTEM,
                createdAt: now,
                updatedAt: now,
            };
            tx.set(ref, lead);
            tx.set(ref.collection("activities").doc(), {
                type: "created",
                text: `Signed up in the app as ${shopName}`,
                at: now,
                by: SYSTEM,
                outcome: null,
            });
        }
        // The number now points at the shop's lead; partners keep their (closed) leads in the map.
        if (shopLeadId) {
            keys.forEach((k, i) => {
                const was = entries[i];
                const agents = (0, logic_1.agentsOf)(was);
                if (owner.type === "agent" && owner.agentId)
                    agents[owner.agentId] = shopLeadId;
                tx.set(db.doc(`leadIndex/${k}`), {
                    ...(was || {}),
                    leadId: shopLeadId,
                    ownerType: owner.type,
                    agentId: owner.agentId,
                    formerAgentIds: (was === null || was === void 0 ? void 0 : was.formerAgentIds) || [],
                    agents,
                });
            });
        }
        // Every other lead on the number closes: the shop chose its partner.
        for (const l of leads) {
            if (l.view.id === shopLeadId)
                continue;
            const ref = db.doc(`crmLeads/${l.view.id}`);
            const forPartner = l.view.ownerType === "agent";
            const viaCode = `Signed up with ${owner.agentName || "a partner"}'s code`;
            const reason = forPartner ?
                "The shop signed up with Sellar, not through you" :
                owner.type === "agent" ? viaCode : "Signed up in the app";
            const patch = { updatedAt: now, lastActivityAt: now, lastActivityType: "system" };
            if (OPEN_STAGES.includes(l.data.stage)) {
                patch.stage = "lost";
                patch.lostReason = reason;
            }
            if (((_h = l.data.system) === null || _h === void 0 ? void 0 : _h.companyId) === companyId)
                patch.system = null;
            if (((_j = l.data.hold) === null || _j === void 0 ? void 0 : _j.status) === "active")
                patch["hold.status"] = "released";
            tx.update(ref, patch);
            tx.set(ref.collection("activities").doc(), {
                type: "system",
                text: `${reason}.`,
                at: now,
                by: SYSTEM,
                outcome: null,
            });
        }
        return {
            owner: owner.type,
            agentId: owner.agentId,
            source: owner.source,
            codeIgnored: (_k = owner.codeIgnored) !== null && _k !== void 0 ? _k : null,
            sellarLead: d.sellarLead,
            handoverTo: (_l = sender === null || sender === void 0 ? void 0 : sender.agentId) !== null && _l !== void 0 ? _l : null,
        };
    });
}
exports.assignShopOwner = assignShopOwner;
/** What the shop sign-up form shows for a typed code (before the account exists). The code decides the owner. */
async function previewCode(deps, input) {
    const p = await partnerByCode(deps.db, input.code);
    if (!p || !canSell(p))
        return { status: "unknown" };
    return { status: "ok", name: p.name, city: p.city };
}
exports.previewCode = previewCode;
/**
 * A code typed on the payment page. The code a shop signed up with decides its partner
 * for life, so this only confirms the shop's own partner's code.
 */
async function applyPaymentCode(deps, companyId, code, by) {
    var _a;
    void by;
    const { db } = deps;
    const p = await partnerByCode(db, code);
    if (!p || !canSell(p))
        throw new types_1.SaathiError("not-found", "This partner code doesn't exist.");
    const snap = await db.doc(`companies/${companyId}`).get();
    if (!snap.exists)
        throw new types_1.SaathiError("not-found", "Shop not found.");
    const owner = (_a = snap.data()) === null || _a === void 0 ? void 0 : _a.owner;
    if ((owner === null || owner === void 0 ? void 0 : owner.agentId) === p.id)
        return { applied: true, name: p.name, city: p.city };
    return {
        applied: false,
        reason: "Your partner is set by the code you signed up with, and stays the same.",
    };
}
exports.applyPaymentCode = applyPaymentCode;
/** Super admin moves a shop to another partner, or to Sellar. Logged with a reason. */
async function changeShopOwner(deps, c, input) {
    var _a;
    (0, common_1.requireAdmin)(c);
    const { db } = deps;
    const now = deps.now();
    const companyId = input.companyId;
    if (!(0, common_1.isSafeId)(companyId))
        throw new types_1.SaathiError("invalid-argument", "Pick a shop.");
    const reason = (0, common_1.str)(input.reason, 300);
    if (reason.length < 3)
        throw new types_1.SaathiError("invalid-argument", "Write why the owner is changing.");
    const toSellar = input.to === "sellar";
    const p = toSellar ? null : await (0, common_1.readPartner)(db, (0, common_1.str)(input.agentId));
    if (!toSellar && !p)
        throw new types_1.SaathiError("not-found", "Partner not found.");
    const leadQ = await db.collection("crmLeads").where("system.companyId", "==", companyId).limit(1).get();
    const leadRef = (_a = leadQ.docs[0]) === null || _a === void 0 ? void 0 : _a.ref;
    return db.runTransaction(async (tx) => {
        var _a, _b, _c, _d, _e;
        const ref = db.doc(`companies/${companyId}`);
        const snap = await tx.get(ref);
        if (!snap.exists)
            throw new types_1.SaathiError("not-found", "Shop not found.");
        const lead = leadRef ? await tx.get(leadRef) : null;
        const from = (((_a = snap.data()) === null || _a === void 0 ? void 0 : _a.owner) || null);
        const to = {
            type: p ? "agent" : "sellar",
            agentId: (_b = p === null || p === void 0 ? void 0 : p.id) !== null && _b !== void 0 ? _b : null,
            agentName: (_c = p === null || p === void 0 ? void 0 : p.name) !== null && _c !== void 0 ? _c : null,
            code: (_d = p === null || p === void 0 ? void 0 : p.code) !== null && _d !== void 0 ? _d : null,
            source: "admin",
            assignedAt: now,
            codeIgnored: null,
        };
        tx.set(ref, { owner: to, reservation: null }, { merge: true });
        tx.set(ref.collection("ownerLog").doc(), { at: now, by: c.uid, byName: c.name, from, to, reason });
        if ((lead === null || lead === void 0 ? void 0 : lead.exists) && leadRef) {
            const l = lead.data();
            tx.update(leadRef, {
                owner: { type: to.type, agentId: to.agentId, agentName: to.agentName },
                ...(((_e = l.owner) === null || _e === void 0 ? void 0 : _e.agentId) && l.owner.agentId !== to.agentId ?
                    { formerAgentIds: [...new Set([...(l.formerAgentIds || []), l.owner.agentId])] } :
                    {}),
                updatedAt: now,
            });
            const keys = [`ph_${l.phone10}`, l.gstin ? `gst_${l.gstin}` : null].filter(Boolean);
            for (const k of keys) {
                tx.set(db.doc(`leadIndex/${k}`), { ownerType: to.type, agentId: to.agentId }, { merge: true });
            }
            tx.set(leadRef.collection("activities").doc(), {
                type: "owner",
                text: `Shop owner changed to ${to.agentName || "Sellar"}: ${reason}`,
                at: now,
                by: { uid: c.uid, name: c.name, role: "admin" },
                outcome: null,
            });
        }
        return { owner: to.type, agentId: to.agentId };
    });
}
exports.changeShopOwner = changeShopOwner;
/**
 * "Send to Sellar": a partner gives Sellar one of his leads, or a shop that signed up
 * with his code and hasn't paid. It turns grey in his lists. If it pays within
 * handoverMonths, he gets handoverFlat once (handoverCalci on Calci), worked out by
 * engine.ts. A lead's reward is set up when the shop signs up (assignShopOwner).
 */
async function handOverShop(deps, agentId, input) {
    const { db } = deps;
    const now = deps.now();
    const partner = await (0, common_1.readPartner)(db, agentId);
    if (!partner)
        throw new types_1.SaathiError("permission-denied", "Only Sellar partners can do this.");
    // From the Shops page: the shop's own lead in his list.
    let leadId = input.leadId;
    if (!leadId && (0, common_1.isSafeId)(input.companyId)) {
        const q = await db.collection("crmLeads")
            .where("system.companyId", "==", input.companyId)
            .where("owner.agentId", "==", agentId)
            .limit(1)
            .get();
        if (q.empty)
            throw new types_1.SaathiError("not-found", "This shop isn't in your leads. Ask Sellar to send it over.");
        leadId = q.docs[0].id;
    }
    if (!(0, common_1.isSafeId)(leadId))
        throw new types_1.SaathiError("invalid-argument", "Pick a lead.");
    const cfg = await (0, config_1.configAt)(db, now);
    const reward = {
        handedOver: true,
        reward: cfg.handoverFlat,
        rewardCalci: cfg.handoverCalci,
        months: cfg.handoverMonths,
    };
    const rewardText = `If it pays within ${cfg.handoverMonths} months, ${partner.name} gets ` +
        `₹${cfg.handoverFlat.toLocaleString("en-IN")} (₹${cfg.handoverCalci.toLocaleString("en-IN")} on Calci).`;
    const leadRef = db.doc(`crmLeads/${leadId}`);
    try {
        return await db.runTransaction(async (tx) => {
            var _a, _b, _c, _d;
            const ls = await tx.get(leadRef);
            if (!ls.exists)
                throw new types_1.SaathiError("not-found", "This lead doesn't exist any more.");
            const lead = ls.data();
            if (((_a = lead.owner) === null || _a === void 0 ? void 0 : _a.type) !== "agent" || lead.owner.agentId !== agentId) {
                throw new types_1.SaathiError("permission-denied", "This lead isn't yours.");
            }
            const companyId = (_b = lead.system) === null || _b === void 0 ? void 0 : _b.companyId;
            // A lead that hasn't signed up: it moves to Sellar's leads.
            if (!companyId || !((_c = lead.system) === null || _c === void 0 ? void 0 : _c.signedUpAt)) {
                await (0, service_1.releaseInTx)(tx, db, leadRef, lead, { uid: agentId, name: partner.name, role: "agent" }, now, "released", "Sent to Sellar", `Sent to Sellar by ${partner.name}. ${rewardText}`, { at: now, name: partner.name });
                return reward;
            }
            // A shop that signed up with him and hasn't paid: the shop moves to Sellar too.
            const cRef = db.doc(`companies/${companyId}`);
            const cs = await tx.get(cRef);
            if (!cs.exists)
                throw new types_1.SaathiError("not-found", "Shop not found.");
            const c = cs.data();
            const owner = c.owner;
            if ((owner === null || owner === void 0 ? void 0 : owner.type) !== "agent" || owner.agentId !== agentId) {
                throw new types_1.SaathiError("permission-denied", "This shop isn't yours.");
            }
            const saathi = (c.saathi || {});
            if (saathi.everPaid || ((_d = lead.system) === null || _d === void 0 ? void 0 : _d.paidAt) || (0, phone_1.isPaidShop)(c)) {
                throw new types_1.SaathiError("failed-precondition", "This shop has paid, so it stays yours.");
            }
            const keys = [`ph_${lead.phone10}`, lead.gstin ? `gst_${lead.gstin}` : null].filter(Boolean);
            const idx = await Promise.all(keys.map((k) => tx.get(db.doc(`leadIndex/${k}`))));
            const to = {
                type: "sellar",
                agentId: null,
                agentName: null,
                code: null,
                source: "handover",
                assignedAt: now,
                codeIgnored: null,
            };
            const handover = { agentId, agentName: partner.name, at: now, paid: false };
            tx.set(cRef, { owner: to, reservation: null, saathi: { handover, sellarLead: false } }, { merge: true });
            tx.set(cRef.collection("ownerLog").doc(), {
                at: now,
                by: agentId,
                byName: partner.name,
                from: owner,
                to,
                reason: "Sent to Sellar by the partner",
            });
            const former = [...new Set([...(lead.formerAgentIds || []), agentId])];
            tx.update(leadRef, {
                owner: { type: "sellar", agentId: null, agentName: null },
                ...(lead.hold ?
                    { hold: { ...lead.hold, status: "released", endedAt: now, endReason: "Sent to Sellar" } } :
                    {}),
                sentToSellar: { agentId, agentName: partner.name, at: now },
                formerAgentIds: former,
                assignedTo: null,
                updatedAt: now,
                lastActivityAt: now,
                lastActivityType: "owner",
            });
            for (const s of idx) {
                if (!s.exists)
                    continue;
                const e = s.data();
                const agents = (0, logic_1.agentsOf)(e);
                delete agents[agentId];
                tx.update(s.ref, {
                    agents,
                    ...(e.leadId === leadRef.id ? { ownerType: "sellar", agentId: null } : {}),
                });
            }
            tx.set(leadRef.collection("activities").doc(), {
                type: "owner",
                text: `Sent to Sellar by ${partner.name}. ${rewardText}`,
                at: now,
                by: { uid: agentId, name: partner.name, role: "agent" },
                outcome: null,
            });
            return reward;
        });
    }
    catch (e) {
        if (e instanceof logic_1.CrmError)
            throw new types_1.SaathiError(e.code, e.message);
        throw e;
    }
}
exports.handOverShop = handOverShop;
async function setOfferShop(deps, c, input) {
    (0, common_1.requireAdmin)(c);
    if (!(0, common_1.isSafeId)(input.companyId))
        throw new types_1.SaathiError("invalid-argument", "Pick a shop.");
    const ref = deps.db.doc(`companies/${input.companyId}`);
    const snap = await ref.get();
    if (!snap.exists)
        throw new types_1.SaathiError("not-found", "Shop not found.");
    const on = input.on === true;
    await ref.update({ "saathi.isOfferShop": on });
    await ref.collection("ownerLog").doc().set({
        at: deps.now(),
        by: c.uid,
        byName: c.name,
        reason: on ? "Marked as an offer shop" : "No longer an offer shop",
    });
    return { isOfferShop: on };
}
exports.setOfferShop = setOfferShop;
//# sourceMappingURL=shops.js.map