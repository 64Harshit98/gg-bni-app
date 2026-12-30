// Shop ownership. Every shop stores its owner: a partner, or Sellar. The code a shop signs
// up with decides it, once, for life:
//   a working partner's code → that partner (his own lead on the number is the shop's lead);
//   no code, or a code that doesn't work → Sellar.
// Any number of partners can have their own lead on a number; the others' leads close
// when the shop signs up. There is no hold and no reservation. A partner can send a lead,
// or a shop that signed up with him and hasn't paid, to Sellar: if it pays within 12 months
// he gets handoverFlat (handoverCalci on Calci). Only super admin can change an owner later.
import {isPaidShop, normalizeGstin, normalizeIndianPhone} from "../shared/phone";
import {agentsOf, CrmError} from "../crm/logic";
import {releaseInTx} from "../crm/service";
import type {Hold, IndexEntry, Lead, Person} from "../crm/types";
import {Caller, Db, Deps, isSafeId, readPartner, PartnerRec, requireAdmin, str, Tx} from "./common";
import {configAt} from "./config";
import {asDate, addMonths} from "./dates";
import {Owner, SaathiError, ShopSaathi} from "./types";

const SYSTEM: Person = {uid: "system", name: "Sellar", role: "admin"};
const OPEN_STAGES = ["new", "contacted", "interested", "demo", "ready"];

export interface LeadView {
    id: string;
    ownerType: "agent" | "sellar";
    agentId: string | null;
    agentName: string | null;
    holdStatus: Hold["status"] | null;
    holdUntil: Date | null;
    source: string;
    firstResponseAt: Date | null;
    assigned: boolean;
    arrivedAt: Date | null;
    companyId: string | null;
    paidAt: Date | null;
    /** Sellar gave this lead to the partner ("Give to partner"). */
    given: boolean;
}

export function toLeadView(id: string, l: Partial<Lead>): LeadView {
    return {
        id,
        ownerType: l.owner?.type === "agent" ? "agent" : "sellar",
        agentId: l.owner?.agentId ?? null,
        agentName: l.owner?.agentName ?? null,
        holdStatus: l.hold?.status ?? null,
        holdUntil: asDate(l.hold?.until),
        source: String(l.source || ""),
        firstResponseAt: asDate(l.firstResponseAt),
        assigned: !!l.assignedTo,
        arrivedAt: asDate(l.arrivedAt),
        companyId: l.system?.companyId ?? null,
        paidAt: asDate(l.system?.paidAt),
        given: !!l.given,
    };
}

export interface OwnerDecision {
    owner: Omit<Owner, "assignedAt">;
    /** The lead that becomes the shop's lead, if the number was already in the database. */
    lead: LeadView | null;
    /** A fresh, unworked Sellar sign-up lead that moves to the code's partner. */
    takeSoftLead: boolean;
    matchedCustomerId: string | null;
    /** The partner got this shop as a lead from Sellar: its sales pay the Sellar-lead rate. */
    sellarLead: boolean;
}

const canSell = (p: PartnerRec | null) => !!p && p.status !== "locked" && p.status !== "removed";

/** A Sellar sign-up lead nobody at Sellar has worked: it moves to the partner whose code the shop used. */
const isSoftLead = (l: LeadView) =>
    l.ownerType === "sellar" && l.source === "sellar_signup" && !l.firstResponseAt && !l.assigned;

/** Pure: who owns a shop that just signed up. The code decides. */
export function decideOwner(args: {
    companyId: string;
    code: string | null;
    codeAgent: PartnerRec | null;
    leads: LeadView[];
    now: Date;
}): OwnerDecision {
    const {companyId, code} = args;
    const codeAgent = canSell(args.codeAgent) ? args.codeAgent : null;
    const seen = new Set<string>();
    const leads = args.leads.filter((l) => (seen.has(l.id) ? false : (seen.add(l.id), true)));
    const other = leads.find((l) => l.paidAt && l.companyId && l.companyId !== companyId);
    const matchedCustomerId = other?.companyId ?? null;

    if (codeAgent) {
        const own = leads.find((l) => l.ownerType === "agent" && l.agentId === codeAgent.id) ?? null;
        const soft = own ? null : leads.find(isSoftLead) ?? null;
        return {
            owner: {
                type: "agent",
                agentId: codeAgent.id,
                agentName: codeAgent.name,
                code: codeAgent.code,
                source: "code",
            },
            lead: own ?? soft,
            takeSoftLead: !!soft,
            matchedCustomerId,
            sellarLead: !!own?.given,
        };
    }
    const sellarLead = leads.find((l) => l.ownerType === "sellar") ?? null;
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

export const emptySaathi = (): ShopSaathi => ({
    everPaid: false,
    firstPaidAt: null,
    currentPeriod: null,
    isOfferShop: false,
    matchedCustomerId: null,
    referralPaid: false,
});

/** The partner a typed code belongs to (agents only; shop-to-shop codes aren't partners). */
export async function partnerByCode(db: Db, code: unknown): Promise<PartnerRec | null> {
    const c = str(code, 20).toUpperCase();
    if (!c) return null;
    const ref = await db.doc(`referrals/${c}`).get();
    let id = ref.exists && ref.data()?.type !== "company" ? String(ref.data()?.ownerId || "") : "";
    if (!id) {
        const q = await db.collection("agents").where("ownReferralCode", "==", c).limit(1).get();
        id = q.docs[0]?.id || "";
    }
    return id ? readPartner(db, id) : null;
}

/** The partner who first sent this number to Sellar, if that was within the reward window. */
export function rewardSender(
    entries: (IndexEntry | null)[],
    now: Date,
    months: number,
): {agentId: string; agentName: string; at: Date} | null {
    let best: {agentId: string; agentName: string; at: Date} | null = null;
    for (const e of entries) {
        for (const [agentId, x] of Object.entries(e?.sent || {})) {
            const at = asDate(x.at);
            if (!at || (months > 0 && addMonths(at, months) < now)) continue;
            // The first to send it gets the reward.
            if (!best || at < best.at) best = {agentId, agentName: x.name || "Partner", at};
        }
    }
    return best;
}

/**
 * Runs once when a shop is created (Firestore trigger). Decides the owner from the
 * sign-up code, links or makes the shop's CRM lead, and closes every other lead on the
 * number. Safe to run again.
 */
export async function assignShopOwner(deps: Deps, companyId: string) {
    const {db} = deps;
    const now = deps.now();
    const cfg = await configAt(db, now);
    const companyRef = db.doc(`companies/${companyId}`);
    const first = await companyRef.get();
    if (!first.exists) return {skipped: "no shop"};
    const c0 = first.data() as Record<string, unknown>;
    if (c0.owner) return {skipped: "owner already set"};
    const info = (await db.doc(`companies/${companyId}/business_info/${companyId}`).get()).data() || {};
    const referral = (c0.referralDetails || null) as {referrerId?: string; code?: string; type?: string} | null;
    const codeAgent = referral?.referrerId && referral.type !== "company" ? await readPartner(
        db,
        referral.referrerId,
    ) : null;
    const code = referral?.code ? String(referral.code).toUpperCase() : null;
    const phone10 = normalizeIndianPhone(c0.ownerPhoneNumber ?? info.phoneNumber);
    const gstin = normalizeGstin(info.gstin ?? info.gstNumber);
    const shopName = str(c0.name) || str(info.businessName) || "Shop";

    return db.runTransaction(async (tx) => {
        const fresh = await tx.get(companyRef);
        if (!fresh.exists || fresh.data()?.owner) return {skipped: "owner already set"};
        const keys = [phone10 ? `ph_${phone10}` : null, gstin ? `gst_${gstin}` : null].filter(Boolean) as string[];
        const idx = await Promise.all(keys.map((k) => tx.get(db.doc(`leadIndex/${k}`))));
        const entries = idx.map((s) => (s.exists ? (s.data() as IndexEntry) : null));
        const leadIds = [...new Set(entries.flatMap((e) => (e ? [e.leadId, ...Object.values(agentsOf(e))] : [])))]
            .filter((id) => !!id && !id.includes("/"))
            .slice(0, 30);
        const leadSnaps = await Promise.all(leadIds.map((id) => tx.get(db.doc(`crmLeads/${id}`))));
        const leads = leadSnaps.filter((s) => s.exists).map((s) => ({
            view: toLeadView(s.id, s.data() as Lead),
            data: s.data() as Lead,
        }));
        const d = decideOwner({companyId, code, codeAgent, leads: leads.map((l) => l.view), now});
        const owner: Owner = {
            ...d.owner,
            code: d.owner.type === "agent" ? d.owner.code || codeAgent?.code || null : null,
            assignedAt: now,
            codeIgnored: d.owner.codeIgnored ?? null,
        };
        // A Sellar shop a partner sent to Sellar in the last 12 months pays him a reward on its first sale.
        const sender = owner.type === "sellar" ? rewardSender(entries, now, cfg.handoverMonths) : null;
        tx.set(
            companyRef,
            {
                owner,
                reservation: null,
                saathi: {
                    ...emptySaathi(),
                    matchedCustomerId: d.matchedCustomerId,
                    sellarLead: d.sellarLead,
                    handover: sender ? {...sender, paid: false} : null,
                },
            },
            {merge: true},
        );
        tx.set(companyRef.collection("ownerLog").doc(), {
            at: now,
            by: "system",
            to: owner,
            reason: owner.source === "code" ?
                "Partner code at sign-up" :
                owner.codeIgnored ? `Partner code ${owner.codeIgnored} doesn't work` : "No partner code",
        });

        const system = {companyId, signedUpAt: now, reservationUntil: null, paidAt: null, plan: null};
        const chosen = d.lead ? leads.find((l) => l.view.id === d.lead!.id) : undefined;
        let shopLeadId: string | null = null;
        if (chosen) {
            shopLeadId = chosen.view.id;
            const ref = db.doc(`crmLeads/${chosen.view.id}`);
            const was = chosen.data.system;
            const patch: Record<string, unknown> = {
                system: {
                    companyId: was?.companyId ?? companyId,
                    signedUpAt: was?.signedUpAt ?? now,
                    reservationUntil: null,
                    paidAt: was?.paidAt ?? null,
                    plan: was?.plan ?? null,
                },
                updatedAt: now,
                lastActivityAt: now,
                lastActivityType: "system",
            };
            if (d.takeSoftLead && owner.agentId) {
                patch.owner = {type: "agent", agentId: owner.agentId, agentName: owner.agentName};
                patch.assignedTo = null;
                tx.set(ref.collection("activities").doc(), {
                    type: "owner",
                    text: `Signed up with ${owner.agentName || "a partner"}'s code, so the lead moved to them`,
                    at: now,
                    by: SYSTEM,
                    outcome: null,
                });
            } else if (chosen.data.hold?.status === "active") {
                patch["hold.status"] = "signed_up";
            }
            tx.update(ref, patch as FirebaseFirestore.UpdateData<Lead>);
            tx.set(ref.collection("activities").doc(), {
                type: "system",
                text: `Signed up in the app as ${shopName}` +
                    (owner.codeIgnored ? ` (code ${owner.codeIgnored} didn't work)` : ""),
                at: now,
                by: SYSTEM,
                outcome: null,
            });
        } else if (phone10) {
            const ref = db.collection("crmLeads").doc();
            shopLeadId = ref.id;
            const agent = owner.type === "agent" && owner.agentId;
            const lead: Lead = {
                phone10,
                gstin: gstin || null,
                name: str(info.ownerName) || str(info.name) || shopName,
                businessName: shopName,
                email: str(info.email) || null,
                city: str(info.city),
                pincode: str(info.postalCode) || str(info.pincode) || null,
                category: str(info.businessType) || null,
                source: agent ? "agent" : "sellar_signup",
                sourceDetail: agent ? "Signed up with the partner code" : "Signed up in the app",
                metAt: null,
                arrivedAt: now,
                owner: {type: owner.type, agentId: owner.agentId, agentName: owner.agentName},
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
                const agents = agentsOf(was);
                if (owner.type === "agent" && owner.agentId) agents[owner.agentId] = shopLeadId as string;
                tx.set(db.doc(`leadIndex/${k}`), {
                    ...(was || {}),
                    leadId: shopLeadId,
                    ownerType: owner.type,
                    agentId: owner.agentId,
                    formerAgentIds: was?.formerAgentIds || [],
                    agents,
                });
            });
        }

        // Every other lead on the number closes: the shop chose its partner.
        for (const l of leads) {
            if (l.view.id === shopLeadId) continue;
            const ref = db.doc(`crmLeads/${l.view.id}`);
            const forPartner = l.view.ownerType === "agent";
            const viaCode = `Signed up with ${owner.agentName || "a partner"}'s code`;
            const reason = forPartner ?
                "The shop signed up with Sellar, not through you" :
                owner.type === "agent" ? viaCode : "Signed up in the app";
            const patch: Record<string, unknown> = {updatedAt: now, lastActivityAt: now, lastActivityType: "system"};
            if (OPEN_STAGES.includes(l.data.stage)) {
                patch.stage = "lost";
                patch.lostReason = reason;
            }
            if (l.data.system?.companyId === companyId) patch.system = null;
            if (l.data.hold?.status === "active") patch["hold.status"] = "released";
            tx.update(ref, patch as FirebaseFirestore.UpdateData<Lead>);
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
            codeIgnored: owner.codeIgnored ?? null,
            sellarLead: d.sellarLead,
            handoverTo: sender?.agentId ?? null,
        };
    });
}

/** What the shop sign-up form shows for a typed code (before the account exists). The code decides the owner. */
export async function previewCode(deps: Deps, input: {code?: unknown; phone?: unknown}) {
    const p = await partnerByCode(deps.db, input.code);
    if (!p || !canSell(p)) return {status: "unknown" as const};
    return {status: "ok" as const, name: p.name, city: p.city};
}

/**
 * A code typed on the payment page. The code a shop signed up with decides its partner
 * for life, so this only confirms the shop's own partner's code.
 */
export async function applyPaymentCode(deps: Deps, companyId: string, code: unknown, by: string) {
    void by;
    const {db} = deps;
    const p = await partnerByCode(db, code);
    if (!p || !canSell(p)) throw new SaathiError("not-found", "This partner code doesn't exist.");
    const snap = await db.doc(`companies/${companyId}`).get();
    if (!snap.exists) throw new SaathiError("not-found", "Shop not found.");
    const owner = snap.data()?.owner as Owner | undefined;
    if (owner?.agentId === p.id) return {applied: true, name: p.name, city: p.city};
    return {
        applied: false,
        reason: "Your partner is set by the code you signed up with, and stays the same.",
    };
}

/** Super admin moves a shop to another partner, or to Sellar. Logged with a reason. */
export async function changeShopOwner(deps: Deps, c: Caller, input: Record<string, unknown>) {
    requireAdmin(c);
    const {db} = deps;
    const now = deps.now();
    const companyId = input.companyId;
    if (!isSafeId(companyId)) throw new SaathiError("invalid-argument", "Pick a shop.");
    const reason = str(input.reason, 300);
    if (reason.length < 3) throw new SaathiError("invalid-argument", "Write why the owner is changing.");
    const toSellar = input.to === "sellar";
    const p = toSellar ? null : await readPartner(db, str(input.agentId));
    if (!toSellar && !p) throw new SaathiError("not-found", "Partner not found.");
    const leadQ = await db.collection("crmLeads").where("system.companyId", "==", companyId).limit(1).get();
    const leadRef = leadQ.docs[0]?.ref;
    return db.runTransaction(async (tx: Tx) => {
        const ref = db.doc(`companies/${companyId}`);
        const snap = await tx.get(ref);
        if (!snap.exists) throw new SaathiError("not-found", "Shop not found.");
        const lead = leadRef ? await tx.get(leadRef) : null;
        const from = (snap.data()?.owner || null) as Owner | null;
        const to: Owner = {
            type: p ? "agent" : "sellar",
            agentId: p?.id ?? null,
            agentName: p?.name ?? null,
            code: p?.code ?? null,
            source: "admin",
            assignedAt: now,
            codeIgnored: null,
        };
        tx.set(ref, {owner: to, reservation: null}, {merge: true});
        tx.set(ref.collection("ownerLog").doc(), {at: now, by: c.uid, byName: c.name, from, to, reason});
        if (lead?.exists && leadRef) {
            const l = lead.data() as Lead;
            tx.update(leadRef, {
                owner: {type: to.type, agentId: to.agentId, agentName: to.agentName},
                ...(l.owner?.agentId && l.owner.agentId !== to.agentId ?
                    {formerAgentIds: [...new Set([...(l.formerAgentIds || []), l.owner.agentId])]} :
                    {}),
                updatedAt: now,
            });
            const keys = [`ph_${l.phone10}`, l.gstin ? `gst_${l.gstin}` : null].filter(Boolean) as string[];
            for (const k of keys) {
                tx.set(db.doc(`leadIndex/${k}`), {ownerType: to.type, agentId: to.agentId}, {merge: true});
            }
            tx.set(leadRef.collection("activities").doc(), {
                type: "owner",
                text: `Shop owner changed to ${to.agentName || "Sellar"}: ${reason}`,
                at: now,
                by: {uid: c.uid, name: c.name, role: "admin"},
                outcome: null,
            });
        }
        return {owner: to.type, agentId: to.agentId};
    });
}

/**
 * "Send to Sellar": a partner gives Sellar one of his leads, or a shop that signed up
 * with his code and hasn't paid. It turns grey in his lists. If it pays within
 * handoverMonths, he gets handoverFlat once (handoverCalci on Calci), worked out by
 * engine.ts. A lead's reward is set up when the shop signs up (assignShopOwner).
 */
export async function handOverShop(deps: Deps, agentId: string, input: Record<string, unknown>) {
    const {db} = deps;
    const now = deps.now();
    const partner = await readPartner(db, agentId);
    if (!partner) throw new SaathiError("permission-denied", "Only Sellar partners can do this.");
    // From the Shops page: the shop's own lead in his list.
    let leadId = input.leadId;
    if (!leadId && isSafeId(input.companyId)) {
        const q = await db.collection("crmLeads")
            .where("system.companyId", "==", input.companyId)
            .where("owner.agentId", "==", agentId)
            .limit(1)
            .get();
        if (q.empty) throw new SaathiError("not-found", "This shop isn't in your leads. Ask Sellar to send it over.");
        leadId = q.docs[0].id;
    }
    if (!isSafeId(leadId)) throw new SaathiError("invalid-argument", "Pick a lead.");
    const cfg = await configAt(db, now);
    const reward = {
        handedOver: true as const,
        reward: cfg.handoverFlat,
        rewardCalci: cfg.handoverCalci,
        months: cfg.handoverMonths,
    };
    const rewardText = `If it pays within ${cfg.handoverMonths} months, ${partner.name} gets ` +
        `₹${cfg.handoverFlat.toLocaleString("en-IN")} (₹${cfg.handoverCalci.toLocaleString("en-IN")} on Calci).`;
    const leadRef = db.doc(`crmLeads/${leadId}`);
    try {
        return await db.runTransaction(async (tx: Tx) => {
            const ls = await tx.get(leadRef);
            if (!ls.exists) throw new SaathiError("not-found", "This lead doesn't exist any more.");
            const lead = ls.data() as Lead;
            if (lead.owner?.type !== "agent" || lead.owner.agentId !== agentId) {
                throw new SaathiError("permission-denied", "This lead isn't yours.");
            }
            const companyId = lead.system?.companyId;

            // A lead that hasn't signed up: it moves to Sellar's leads.
            if (!companyId || !lead.system?.signedUpAt) {
                await releaseInTx(
                    tx,
                    db,
                    leadRef,
                    lead,
                    {uid: agentId, name: partner.name, role: "agent"},
                    now,
                    "released",
                    "Sent to Sellar",
                    `Sent to Sellar by ${partner.name}. ${rewardText}`,
                    {at: now, name: partner.name},
                );
                return reward;
            }

            // A shop that signed up with him and hasn't paid: the shop moves to Sellar too.
            const cRef = db.doc(`companies/${companyId}`);
            const cs = await tx.get(cRef);
            if (!cs.exists) throw new SaathiError("not-found", "Shop not found.");
            const c = cs.data() as Record<string, unknown>;
            const owner = c.owner as Owner | undefined;
            if (owner?.type !== "agent" || owner.agentId !== agentId) {
                throw new SaathiError("permission-denied", "This shop isn't yours.");
            }
            const saathi = (c.saathi || {}) as Partial<ShopSaathi>;
            if (saathi.everPaid || lead.system?.paidAt || isPaidShop(c)) {
                throw new SaathiError("failed-precondition", "This shop has paid, so it stays yours.");
            }
            const keys = [`ph_${lead.phone10}`, lead.gstin ? `gst_${lead.gstin}` : null].filter(Boolean) as string[];
            const idx = await Promise.all(keys.map((k) => tx.get(db.doc(`leadIndex/${k}`))));

            const to: Owner = {
                type: "sellar",
                agentId: null,
                agentName: null,
                code: null,
                source: "handover",
                assignedAt: now,
                codeIgnored: null,
            };
            const handover = {agentId, agentName: partner.name, at: now, paid: false};
            tx.set(cRef, {owner: to, reservation: null, saathi: {handover, sellarLead: false}}, {merge: true});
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
                owner: {type: "sellar", agentId: null, agentName: null},
                ...(lead.hold ?
                    {hold: {...lead.hold, status: "released", endedAt: now, endReason: "Sent to Sellar"}} :
                    {}),
                sentToSellar: {agentId, agentName: partner.name, at: now},
                formerAgentIds: former,
                assignedTo: null,
                updatedAt: now,
                lastActivityAt: now,
                lastActivityType: "owner",
            } as FirebaseFirestore.UpdateData<Lead>);
            for (const s of idx) {
                if (!s.exists) continue;
                const e = s.data() as IndexEntry;
                const agents = agentsOf(e);
                delete agents[agentId];
                tx.update(s.ref, {
                    agents,
                    ...(e.leadId === leadRef.id ? {ownerType: "sellar", agentId: null} : {}),
                });
            }
            tx.set(leadRef.collection("activities").doc(), {
                type: "owner",
                text: `Sent to Sellar by ${partner.name}. ${rewardText}`,
                at: now,
                by: {uid: agentId, name: partner.name, role: "agent"},
                outcome: null,
            });
            return reward;
        });
    } catch (e) {
        if (e instanceof CrmError) throw new SaathiError(e.code, e.message);
        throw e;
    }
}

export async function setOfferShop(deps: Deps, c: Caller, input: Record<string, unknown>) {
    requireAdmin(c);
    if (!isSafeId(input.companyId)) throw new SaathiError("invalid-argument", "Pick a shop.");
    const ref = deps.db.doc(`companies/${input.companyId}`);
    const snap = await ref.get();
    if (!snap.exists) throw new SaathiError("not-found", "Shop not found.");
    const on = input.on === true;
    await ref.update({"saathi.isOfferShop": on});
    await ref.collection("ownerLog").doc().set({
        at: deps.now(),
        by: c.uid,
        byName: c.name,
        reason: on ? "Marked as an offer shop" : "No longer an offer shop",
    });
    return {isOfferShop: on};
}
