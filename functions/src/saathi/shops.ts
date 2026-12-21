// Shop ownership. Every shop stores its owner: a partner, or Sellar. It is decided once,
// when the shop signs up, from the one lead database:
//   a number a partner holds stays his, whatever code is typed;
//   a number that reached Sellar first stays Sellar's (the code doesn't apply);
//   otherwise the typed code's partner owns it, or Sellar when there's no code.
// A partner's shop is then reserved for him for 30 days to pay. Only super admin
// can change an owner later.
import {normalizeGstin, normalizeIndianPhone} from "../shared/phone";
import type {Hold, IndexEntry, Lead, Person} from "../crm/types";
import {Caller, Db, Deps, isSafeId, readPartner, PartnerRec, requireAdmin, str, Tx} from "./common";
import {configAt} from "./config";
import {asDate, DAY_MS} from "./dates";
import {Owner, SaathiError, ShopSaathi} from "./types";

/** A Sellar sign-up lead nobody at Sellar has worked yet gives way to a partner code for this long. */
const SOFT_LEAD_DAYS = 7;
const HOLD_DAYS = 15;
const SYSTEM: Person = {uid: "system", name: "Sellar", role: "admin"};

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
    };
}

export interface OwnerDecision {
    owner: Omit<Owner, "assignedAt">;
    /** The lead this shop belongs to, if the number was already in the database. */
    lead: LeadView | null;
    /** A fresh, unworked Sellar sign-up lead moves to the code's partner. */
    takeSoftLead: boolean;
    matchedCustomerId: string | null;
}

const canSell = (p: PartnerRec | null) => !!p && p.status !== "locked" && p.status !== "removed";

/** Pure: who owns a shop that just signed up. */
export function decideOwner(args: {
    companyId: string;
    code: string | null;
    codeAgent: PartnerRec | null;
    leads: LeadView[];
    now: Date;
}): OwnerDecision {
    const {companyId, code, now} = args;
    const codeAgent = canSell(args.codeAgent) ? args.codeAgent : null;
    const seen = new Set<string>();
    const leads = args.leads.filter((l) => (seen.has(l.id) ? false : (seen.add(l.id), true)));
    const other = leads.find((l) => l.paidAt && l.companyId && l.companyId !== companyId);
    const matchedCustomerId = other?.companyId ?? null;
    const ignored = (keptBy: string | null) => (code && (!codeAgent || codeAgent.id !== keptBy) ? code : null);

    const held = leads.find(
        (l) =>
            l.ownerType === "agent" &&
            !!l.agentId &&
            (l.holdStatus === "signed_up" || (l.holdStatus === "active" && !!l.holdUntil && l.holdUntil > now)),
    );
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
        const soft =
            sellarLead.source === "sellar_signup" &&
            !sellarLead.firstResponseAt &&
            !sellarLead.assigned &&
            age < SOFT_LEAD_DAYS * DAY_MS;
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
        owner: {type: "sellar", agentId: null, agentName: null, code: null, source: "none", codeIgnored: ignored(null)},
        lead: null,
        takeSoftLead: false,
        matchedCustomerId,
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

/**
 * Runs once when a shop is created (Firestore trigger). Decides the owner, starts the
 * 30-day reservation, and links or makes the shop's CRM lead. Safe to run again.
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
        const leadIds = [...new Set(idx.filter((s) => s.exists).map((s) => (s.data() as IndexEntry).leadId))];
        const leadSnaps = await Promise.all(leadIds.map((id) => tx.get(db.doc(`crmLeads/${id}`))));
        const leads = leadSnaps.filter((s) => s.exists).map((s) => ({
            view: toLeadView(s.id, s.data() as Lead),
            data: s.data() as Lead,
        }));

        const d = decideOwner({companyId, code, codeAgent, leads: leads.map((l) => l.view), now});
        const owner: Owner = {...d.owner, assignedAt: now, codeIgnored: d.owner.codeIgnored ?? null};
        const until = new Date(now.getTime() + cfg.reservationDays * DAY_MS);
        const reservation = owner.type === "agent" ? {agentId: owner.agentId, until, status: "active"} : null;
        tx.set(
            companyRef,
            {owner, reservation, saathi: {...emptySaathi(), matchedCustomerId: d.matchedCustomerId}},
            {merge: true},
        );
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
        const chosen = d.lead ? leads.find((l) => l.view.id === d.lead!.id) : undefined;
        if (chosen) {
            const ref = db.doc(`crmLeads/${chosen.view.id}`);
            const was = chosen.data.system;
            const patch: Record<string, unknown> = {
                system: {
                    companyId: was?.companyId ?? companyId,
                    signedUpAt: was?.signedUpAt ?? now,
                    reservationUntil: system.reservationUntil,
                    paidAt: was?.paidAt ?? null,
                    plan: was?.plan ?? null,
                },
                updatedAt: now,
                lastActivityAt: now,
                lastActivityType: "system",
            };
            if (d.takeSoftLead && owner.agentId) {
                const hold: Hold = {
                    agentId: owner.agentId,
                    agentName: owner.agentName || "Partner",
                    startedAt: now,
                    until: new Date(now.getTime() + HOLD_DAYS * DAY_MS),
                    status: "signed_up",
                };
                patch.owner = {type: "agent", agentId: owner.agentId, agentName: owner.agentName};
                patch.hold = hold;
                patch.assignedTo = null;
                for (const k of keys) {
                    tx.set(
                        db.doc(`leadIndex/${k}`),
                        {leadId: chosen.view.id, ownerType: "agent", agentId: owner.agentId},
                        {merge: true},
                    );
                }
                tx.set(ref.collection("activities").doc(), {
                    type: "owner",
                    text: `Signed up with ${owner.agentName || "a partner"}'s code, so the lead moved to them`,
                    at: now,
                    by: SYSTEM,
                    outcome: null,
                });
            } else if (chosen.view.ownerType === "agent" && chosen.data.hold?.status === "active") {
                patch["hold.status"] = "signed_up";
            }
            tx.update(ref, patch as FirebaseFirestore.UpdateData<Lead>);
            tx.set(ref.collection("activities").doc(), {
                type: "system",
                text: `Signed up in the app as ${shopName}` +
                    (owner.codeIgnored ? ` (code ${owner.codeIgnored} didn't apply)` : ""),
                at: now,
                by: SYSTEM,
                outcome: null,
            });
        } else if (phone10) {
            const ref = db.collection("crmLeads").doc();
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
                hold: agent ?
                    {
                        agentId: owner.agentId as string,
                        agentName: owner.agentName || "Partner",
                        startedAt: now,
                        until: new Date(now.getTime() + HOLD_DAYS * DAY_MS),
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
            codeIgnored: owner.codeIgnored ?? null,
        };
    });
}

/** What the shop sign-up form shows for a typed code (before the account exists). */
export async function previewCode(deps: Deps, input: {code?: unknown; phone?: unknown}) {
    const {db} = deps;
    const p = await partnerByCode(db, input.code);
    if (!p || p.status === "removed") return {status: "unknown" as const};
    if (p.status === "locked") return {status: "unknown" as const};
    const phone10 = normalizeIndianPhone(input.phone);
    if (phone10) {
        const idx = await db.doc(`leadIndex/ph_${phone10}`).get();
        if (idx.exists) {
            const lead = await db.doc(`crmLeads/${(idx.data() as IndexEntry).leadId}`).get();
            if (lead.exists) {
                const d = decideOwner({
                    companyId: "",
                    code: p.code,
                    codeAgent: p,
                    leads: [toLeadView(lead.id, lead.data() as Lead)],
                    now: deps.now(),
                });
                // Never tell one partner's customer about another partner.
                if (d.owner.agentId !== p.id) return {status: "not_applied" as const, name: p.name, city: p.city};
            }
        }
    }
    return {status: "ok" as const, name: p.name, city: p.city};
}

/**
 * A code typed on the payment page. Locked while the shop is reserved; after the
 * reservation it can move a partner's unpaid shop to another partner. A shop that
 * reached Sellar first, or has paid before, keeps its owner.
 */
export async function applyPaymentCode(deps: Deps, companyId: string, code: unknown, by: string) {
    const {db} = deps;
    const now = deps.now();
    const p = await partnerByCode(db, code);
    if (!p || !canSell(p)) throw new SaathiError("not-found", "This partner code doesn't exist.");
    const ref = db.doc(`companies/${companyId}`);
    return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) throw new SaathiError("not-found", "Shop not found.");
        const c = snap.data() as Record<string, unknown>;
        const owner = c.owner as Owner | undefined;
        const saathi = (c.saathi || {}) as Partial<ShopSaathi>;
        const resUntil = asDate((c.reservation as {until?: unknown} | null)?.until);
        if (owner?.agentId === p.id) return {applied: true, name: p.name, city: p.city};
        if (saathi.everPaid) {
            return {
                applied: false,
                reason: "This shop has paid before, so its partner stays the same.",
            };
        }
        if (resUntil && resUntil > now) {
            return {
                applied: false,
                reason: `This shop is with ${owner?.agentName || "its partner"} until ${resUntil.toDateString()}.`,
            };
        }
        if (!owner || owner.type !== "agent") {
            return {applied: false, reason: "This shop is with Sellar, so a partner code can't be added now."};
        }
        const next: Owner = {
            type: "agent",
            agentId: p.id,
            agentName: p.name,
            code: p.code,
            source: "payment_code",
            assignedAt: now,
            codeIgnored: null,
        };
        tx.set(ref, {owner: next, reservation: null}, {merge: true});
        tx.set(
            ref.collection("ownerLog").doc(),
            {at: now, by, from: owner, to: next, reason: "Partner code on the payment page"},
        );
        return {applied: true, name: p.name, city: p.city};
    });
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
