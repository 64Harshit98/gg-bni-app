"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.setOfferShop = exports.changeShopOwner = exports.applyPaymentCode = exports.previewCode = exports.assignShopOwner = exports.partnerByCode = exports.emptySaathi = exports.decideOwner = exports.toLeadView = void 0;
// Shop ownership. Every shop stores its owner: a partner, or Sellar. It is decided once,
// when the shop signs up, from the one lead database:
//   a number a partner holds stays his, whatever code is typed;
//   a number that reached Sellar first stays Sellar's (the code doesn't apply);
//   otherwise the typed code's partner owns it, or Sellar when there's no code.
// A partner's shop is then reserved for him for 30 days to pay. Only super admin
// can change an owner later.
const phone_1 = require("../shared/phone");
const common_1 = require("./common");
const config_1 = require("./config");
const dates_1 = require("./dates");
const types_1 = require("./types");
/** A Sellar sign-up lead nobody at Sellar has worked yet gives way to a partner code for this long. */
const SOFT_LEAD_DAYS = 7;
const HOLD_DAYS = 15;
const SYSTEM = { uid: "system", name: "Sellar", role: "admin" };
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
    };
}
exports.toLeadView = toLeadView;
const canSell = (p) => !!p && p.status !== "locked" && p.status !== "removed";
/** Pure: who owns a shop that just signed up. */
function decideOwner(args) {
    var _a;
    const { companyId, code, now } = args;
    const codeAgent = canSell(args.codeAgent) ? args.codeAgent : null;
    const seen = new Set();
    const leads = args.leads.filter((l) => (seen.has(l.id) ? false : (seen.add(l.id), true)));
    const other = leads.find((l) => l.paidAt && l.companyId && l.companyId !== companyId);
    const matchedCustomerId = (_a = other === null || other === void 0 ? void 0 : other.companyId) !== null && _a !== void 0 ? _a : null;
    const ignored = (keptBy) => (code && (!codeAgent || codeAgent.id !== keptBy) ? code : null);
    const held = leads.find((l) => l.ownerType === "agent" &&
        !!l.agentId &&
        (l.holdStatus === "signed_up" || (l.holdStatus === "active" && !!l.holdUntil && l.holdUntil > now)));
    if (held) {
        return {
            owner: {
                type: "agent",
                agentId: held.agentId,
                agentName: held.agentName,
                code: codeAgent && codeAgent.id === held.agentId ? codeAgent.code : null,
                source: "lead",
                codeIgnored: ignored(held.agentId),
            },
            lead: held,
            takeSoftLead: false,
            matchedCustomerId,
        };
    }
    const sellarLead = leads[0];
    if (sellarLead) {
        const age = sellarLead.arrivedAt ? now.getTime() - sellarLead.arrivedAt.getTime() : Infinity;
        const soft = sellarLead.source === "sellar_signup" &&
            !sellarLead.firstResponseAt &&
            !sellarLead.assigned &&
            age < SOFT_LEAD_DAYS * dates_1.DAY_MS;
        if (soft && codeAgent) {
            return {
                owner: {
                    type: "agent",
                    agentId: codeAgent.id,
                    agentName: codeAgent.name,
                    code: codeAgent.code,
                    source: "code",
                },
                lead: sellarLead,
                takeSoftLead: true,
                matchedCustomerId,
            };
        }
        return {
            owner: {
                type: "sellar",
                agentId: null,
                agentName: null,
                code: null,
                source: "lead",
                codeIgnored: ignored(null),
            },
            lead: sellarLead,
            takeSoftLead: false,
            matchedCustomerId,
        };
    }
    if (codeAgent) {
        return {
            owner: {
                type: "agent",
                agentId: codeAgent.id,
                agentName: codeAgent.name,
                code: codeAgent.code,
                source: "code",
            },
            lead: null,
            takeSoftLead: false,
            matchedCustomerId,
        };
    }
    return {
        owner: { type: "sellar", agentId: null, agentName: null, code: null, source: "none", codeIgnored: ignored(null) },
        lead: null,
        takeSoftLead: false,
        matchedCustomerId,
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
/**
 * Runs once when a shop is created (Firestore trigger). Decides the owner, starts the
 * 30-day reservation, and links or makes the shop's CRM lead. Safe to run again.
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
        var _a, _b, _c, _d, _e, _f, _g, _h;
        const fresh = await tx.get(companyRef);
        if (!fresh.exists || ((_a = fresh.data()) === null || _a === void 0 ? void 0 : _a.owner))
            return { skipped: "owner already set" };
        const keys = [phone10 ? `ph_${phone10}` : null, gstin ? `gst_${gstin}` : null].filter(Boolean);
        const idx = await Promise.all(keys.map((k) => tx.get(db.doc(`leadIndex/${k}`))));
        const leadIds = [...new Set(idx.filter((s) => s.exists).map((s) => s.data().leadId))];
        const leadSnaps = await Promise.all(leadIds.map((id) => tx.get(db.doc(`crmLeads/${id}`))));
        const leads = leadSnaps.filter((s) => s.exists).map((s) => ({
            view: toLeadView(s.id, s.data()),
            data: s.data(),
        }));
        const d = decideOwner({ companyId, code, codeAgent, leads: leads.map((l) => l.view), now });
        const owner = { ...d.owner, assignedAt: now, codeIgnored: (_b = d.owner.codeIgnored) !== null && _b !== void 0 ? _b : null };
        const until = new Date(now.getTime() + cfg.reservationDays * dates_1.DAY_MS);
        const reservation = owner.type === "agent" ? { agentId: owner.agentId, until, status: "active" } : null;
        tx.set(companyRef, { owner, reservation, saathi: { ...(0, exports.emptySaathi)(), matchedCustomerId: d.matchedCustomerId } }, { merge: true });
        tx.set(companyRef.collection("ownerLog").doc(), {
            at: now,
            by: "system",
            to: owner,
            reason: owner.source === "lead" ?
                "Number already in the lead database" :
                owner.source === "code" ? "Partner code at sign-up" : "No partner code",
        });
        const system = {
            companyId,
            signedUpAt: now,
            reservationUntil: reservation ? until : null,
            paidAt: null,
            plan: null,
        };
        const chosen = d.lead ? leads.find((l) => l.view.id === d.lead.id) : undefined;
        if (chosen) {
            const ref = db.doc(`crmLeads/${chosen.view.id}`);
            const was = chosen.data.system;
            const patch = {
                system: {
                    companyId: (_c = was === null || was === void 0 ? void 0 : was.companyId) !== null && _c !== void 0 ? _c : companyId,
                    signedUpAt: (_d = was === null || was === void 0 ? void 0 : was.signedUpAt) !== null && _d !== void 0 ? _d : now,
                    reservationUntil: system.reservationUntil,
                    paidAt: (_e = was === null || was === void 0 ? void 0 : was.paidAt) !== null && _e !== void 0 ? _e : null,
                    plan: (_f = was === null || was === void 0 ? void 0 : was.plan) !== null && _f !== void 0 ? _f : null,
                },
                updatedAt: now,
                lastActivityAt: now,
                lastActivityType: "system",
            };
            if (d.takeSoftLead && owner.agentId) {
                const hold = {
                    agentId: owner.agentId,
                    agentName: owner.agentName || "Partner",
                    startedAt: now,
                    until: new Date(now.getTime() + HOLD_DAYS * dates_1.DAY_MS),
                    status: "signed_up",
                };
                patch.owner = { type: "agent", agentId: owner.agentId, agentName: owner.agentName };
                patch.hold = hold;
                patch.assignedTo = null;
                for (const k of keys) {
                    tx.set(db.doc(`leadIndex/${k}`), { leadId: chosen.view.id, ownerType: "agent", agentId: owner.agentId }, { merge: true });
                }
                tx.set(ref.collection("activities").doc(), {
                    type: "owner",
                    text: `Signed up with ${owner.agentName || "a partner"}'s code, so the lead moved to them`,
                    at: now,
                    by: SYSTEM,
                    outcome: null,
                });
            }
            else if (chosen.view.ownerType === "agent" && ((_g = chosen.data.hold) === null || _g === void 0 ? void 0 : _g.status) === "active") {
                patch["hold.status"] = "signed_up";
            }
            tx.update(ref, patch);
            tx.set(ref.collection("activities").doc(), {
                type: "system",
                text: `Signed up in the app as ${shopName}` +
                    (owner.codeIgnored ? ` (code ${owner.codeIgnored} didn't apply)` : ""),
                at: now,
                by: SYSTEM,
                outcome: null,
            });
        }
        else if (phone10) {
            const ref = db.collection("crmLeads").doc();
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
                hold: agent ?
                    {
                        agentId: owner.agentId,
                        agentName: owner.agentName || "Partner",
                        startedAt: now,
                        until: new Date(now.getTime() + HOLD_DAYS * dates_1.DAY_MS),
                        status: "signed_up",
                    } :
                    null,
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
            for (const k of keys) {
                tx.set(db.doc(`leadIndex/${k}`), {
                    leadId: ref.id,
                    ownerType: owner.type,
                    agentId: owner.agentId,
                    formerAgentIds: [],
                });
            }
            tx.set(ref.collection("activities").doc(), {
                type: "created",
                text: `Signed up in the app as ${shopName}`,
                at: now,
                by: SYSTEM,
                outcome: null,
            });
        }
        return {
            owner: owner.type,
            agentId: owner.agentId,
            source: owner.source,
            codeIgnored: (_h = owner.codeIgnored) !== null && _h !== void 0 ? _h : null,
        };
    });
}
exports.assignShopOwner = assignShopOwner;
/** What the shop sign-up form shows for a typed code (before the account exists). */
async function previewCode(deps, input) {
    const { db } = deps;
    const p = await partnerByCode(db, input.code);
    if (!p || p.status === "removed")
        return { status: "unknown" };
    if (p.status === "locked")
        return { status: "unknown" };
    const phone10 = (0, phone_1.normalizeIndianPhone)(input.phone);
    if (phone10) {
        const idx = await db.doc(`leadIndex/ph_${phone10}`).get();
        if (idx.exists) {
            const lead = await db.doc(`crmLeads/${idx.data().leadId}`).get();
            if (lead.exists) {
                const d = decideOwner({
                    companyId: "",
                    code: p.code,
                    codeAgent: p,
                    leads: [toLeadView(lead.id, lead.data())],
                    now: deps.now(),
                });
                // Never tell one partner's customer about another partner.
                if (d.owner.agentId !== p.id)
                    return { status: "not_applied", name: p.name, city: p.city };
            }
        }
    }
    return { status: "ok", name: p.name, city: p.city };
}
exports.previewCode = previewCode;
/**
 * A code typed on the payment page. Locked while the shop is reserved; after the
 * reservation it can move a partner's unpaid shop to another partner. A shop that
 * reached Sellar first, or has paid before, keeps its owner.
 */
async function applyPaymentCode(deps, companyId, code, by) {
    const { db } = deps;
    const now = deps.now();
    const p = await partnerByCode(db, code);
    if (!p || !canSell(p))
        throw new types_1.SaathiError("not-found", "This partner code doesn't exist.");
    const ref = db.doc(`companies/${companyId}`);
    return db.runTransaction(async (tx) => {
        var _a;
        const snap = await tx.get(ref);
        if (!snap.exists)
            throw new types_1.SaathiError("not-found", "Shop not found.");
        const c = snap.data();
        const owner = c.owner;
        const saathi = (c.saathi || {});
        const resUntil = (0, dates_1.asDate)((_a = c.reservation) === null || _a === void 0 ? void 0 : _a.until);
        if ((owner === null || owner === void 0 ? void 0 : owner.agentId) === p.id)
            return { applied: true, name: p.name, city: p.city };
        if (saathi.everPaid) {
            return {
                applied: false,
                reason: "This shop has paid before, so its partner stays the same.",
            };
        }
        if (resUntil && resUntil > now) {
            return {
                applied: false,
                reason: `This shop is with ${(owner === null || owner === void 0 ? void 0 : owner.agentName) || "its partner"} until ${resUntil.toDateString()}.`,
            };
        }
        if (!owner || owner.type !== "agent") {
            return { applied: false, reason: "This shop is with Sellar, so a partner code can't be added now." };
        }
        const next = {
            type: "agent",
            agentId: p.id,
            agentName: p.name,
            code: p.code,
            source: "payment_code",
            assignedAt: now,
            codeIgnored: null,
        };
        tx.set(ref, { owner: next, reservation: null }, { merge: true });
        tx.set(ref.collection("ownerLog").doc(), { at: now, by, from: owner, to: next, reason: "Partner code on the payment page" });
        return { applied: true, name: p.name, city: p.city };
    });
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