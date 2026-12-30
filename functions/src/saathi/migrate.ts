// Go-live migration, run by super admin in steps (each safe to run again, each with a dry run):
//   partners    kind/status set, referrals/{code} made, old unpaid balance → opening-balance line
//   companies   paid state, owner and current plan period on every shop; each shop's phone
//               protected in the lead database
//   manualLeads old partner leads → CRM leads, one per partner and number (no hold)
import {isPaidShop, normalizeIndianPhone} from "../shared/phone";
import {agentsOf} from "../crm/logic";
import type {IndexEntry, Lead, Person} from "../crm/types";
import {Caller, Deps, num, parsePlan, readPartner, requireAdmin, str} from "./common";
import {configAt} from "./config";
import {addMonths, asDate, istMonth, round2} from "./dates";
import {refreshBalances} from "./ledger";
import {LedgerLine, Owner, Period, PlanId, SaathiError, Term, TERM_MONTHS} from "./types";

const MIGRATION: Person = {uid: "system", name: "Migration", role: "admin"};

type Step = "partners" | "companies" | "manualLeads";

export async function migrate(deps: Deps, c: Caller, input: Record<string, unknown>) {
    requireAdmin(c);
    const step = input.step as Step;
    const dryRun = input.dryRun !== false;
    if (step === "partners") return migratePartners(deps, dryRun);
    if (step === "companies") return migrateCompanies(deps, dryRun);
    if (step === "manualLeads") return migrateManualLeads(deps, dryRun);
    throw new SaathiError("invalid-argument", "Pick a step: partners, companies or manualLeads.");
}

async function migratePartners(deps: Deps, dryRun: boolean) {
    const {db} = deps;
    const now = deps.now();
    const agents = await db.collection("agents").get();
    const legacyOpen = await db.collection("payoutRequests").where("status", "==", "pending").get();
    const waiting = new Set(legacyOpen.docs.map((d) => String(d.data().agentId)));
    const report = {partners: agents.size, codesMade: 0, openingBalances: 0, openingTotal: 0, heldBack: [] as string[]};
    for (const a of agents.docs) {
        const x = a.data();
        const patch: Record<string, unknown> = {};
        if (!x.kind) patch.kind = "agent";
        if (!x.status) patch.status = "active";
        if (!x.kyc) patch.kyc = {status: "none"};
        if (!x.gst) patch.gst = {registered: !!x.gstinNumber, gstin: str(x.gstinNumber) || null};
        if (!x.tier) patch.tier = "Bronze";
        const code = str(x.ownReferralCode).toUpperCase();
        if (code) {
            const r = await db.doc(`referrals/${code}`).get();
            if (!r.exists) {
                report.codesMade++;
                if (!dryRun) {
                    await db.doc(`referrals/${code}`).set({
                        ownerId: a.id,
                        type: "agent",
                        usageCount: 0,
                        createdAt: now,
                    });
                }
            }
        }
        const owed = Math.round(num(x.unpaidBalance) * 100) / 100;
        if (owed > 0) {
            // A legacy payout request still open would pay the same money twice.
            if (waiting.has(a.id)) {
                report.heldBack.push(`${str(x.name) || a.id}: settle the old payout request first`);
            } else {
                const ref = db.doc(`saathiLedger/open_${a.id}`);
                if (!(await ref.get()).exists) {
                    report.openingBalances++;
                    report.openingTotal += owed;
                    if (!dryRun) {
                        const line: LedgerLine = {
                            agentId: a.id,
                            companyId: null,
                            companyName: "",
                            saleId: null,
                            plan: null,
                            term: null,
                            type: "opening_balance",
                            portion: "full",
                            basis: owed,
                            amount: owed,
                            status: "available",
                            availableAt: now,
                            bonusDueAt: null,
                            bonusCondition: null,
                            lockedAt: null,
                            payoutId: null,
                            ruleVersion: 0,
                            chainId: null,
                            month: istMonth(now),
                            note: "Balance from before the new earnings system",
                            createdAt: now,
                            updatedAt: now,
                        };
                        await ref.set(line);
                        patch.unpaidBalance = 0;
                        patch.openingBalance = owed;
                    }
                }
            }
        }
        if (!dryRun && Object.keys(patch).length) await a.ref.set(patch, {merge: true});
        if (!dryRun) await refreshBalances(deps, a.id);
    }
    report.openingTotal = Math.round(report.openingTotal * 100) / 100;
    return {step: "partners", dryRun, ...report};
}

async function migrateCompanies(deps: Deps, dryRun: boolean) {
    const {db} = deps;
    const now = deps.now();
    const cfg = await configAt(db, now);
    const companies = await db.collection("companies").get();
    const report = {
        shops: companies.size,
        paid: 0,
        ownersSet: 0,
        toPartners: 0,
        periods: 0,
        leadsMade: 0,
        leadsLinked: 0,
    };
    for (const co of companies.docs) {
        const c = co.data();
        const patch: Record<string, unknown> = {};
        const saathi = (c.saathi || {}) as Record<string, unknown>;
        const everPaid = saathi.everPaid === true || isPaidShop(c) || !!c.lastCommissionPaidAt;
        if (everPaid) report.paid++;

        let owner = c.owner as Owner | undefined;
        if (!owner) {
            const ref = (c.referralDetails || {}) as {referrerId?: string; type?: string; referrerType?: string};
            const isPartnerCode = !!ref.referrerId && ref.type !== "company" && ref.referrerType !== "company";
            const partner = isPartnerCode ? await readPartner(db, ref.referrerId) : null;
            owner = partner ?
                {
                    type: "agent",
                    agentId: partner.id,
                    agentName: partner.name,
                    code: partner.code,
                    source: "migration",
                    assignedAt: now,
                    codeIgnored: null,
                } :
                {
                    type: "sellar",
                    agentId: null,
                    agentName: null,
                    code: null,
                    source: "migration",
                    assignedAt: now,
                    codeIgnored: null,
                };
            patch.owner = owner;
            report.ownersSet++;
            if (partner) report.toPartners++;
        }

        const expiry = asDate(c.expiryDate);
        const next: Record<string, unknown> = {
            everPaid,
            firstPaidAt: asDate(saathi.firstPaidAt) ??
                (everPaid ? asDate(c.paidAt) ?? asDate(c.lastCommissionPaidAt) ?? asDate(c.createdAt) : null),
            isOfferShop: saathi.isOfferShop === true,
            matchedCustomerId: saathi.matchedCustomerId ?? null,
            referralPaid: saathi.referralPaid === true,
            currentPeriod: saathi.currentPeriod ?? null,
        };
        if (everPaid && expiry && !saathi.currentPeriod) {
            const plan = parsePlan(c.pack ? `${c.pack}:${c.planTerm || "1y"}` : null);
            if (plan) {
                const orders = await db.collection("paymentOrders").where(
                    "companyId",
                    "==",
                    co.id,
                ).where("status", "==", "paid").get();
                const paid = orders.docs
                    .map((d) => d.data())
                    .filter((o) => o.targetCollection === "companies" || !o.targetCollection)
                    .sort((a, b) => (asDate(b.paidAt)?.getTime() ?? 0) - (asDate(a.paidAt)?.getTime() ?? 0));
                const term = TERM_MONTHS[plan.term];
                // A shop that renewed early is paid for more than one term ahead: the period
                // covers every term still to come, and what the shop paid for each of them.
                let terms = 1;
                while (terms < 10 && addMonths(expiry, -terms * term) > now) terms++;
                const listPrice = cfg.prices[plan.term as Term][plan.planId as PlanId];
                let paidBase = 0;
                for (let i = 0; i < terms; i++) {
                    const o = paid[i];
                    paidBase += o ? Math.max(0, num(o.baseAmount) - num(o.discountAmount)) : listPrice;
                }
                const months = terms * term;
                const period: Period = {
                    saleId: "migration",
                    chainId: `migration_${co.id}`,
                    planId: plan.planId,
                    term: plan.term,
                    startAt: addMonths(expiry, -months),
                    endAt: expiry,
                    paidBase: round2(paidBase),
                    months,
                };
                next.currentPeriod = period;
                report.periods++;
            }
        }
        patch.saathi = next;

        // Protect the shop's number: a partner can't add an existing customer as a new lead.
        const phone10 = normalizeIndianPhone(c.ownerPhoneNumber);
        if (phone10) {
            const idxRef = db.doc(`leadIndex/ph_${phone10}`);
            const idx = await idxRef.get();
            if (!idx.exists) {
                report.leadsMade++;
                if (!dryRun) {
                    const ref = db.collection("crmLeads").doc();
                    const created = asDate(c.createdAt) ?? now;
                    const lead: Lead = {
                        phone10,
                        gstin: null,
                        name: str(c.name) || phone10,
                        businessName: str(c.name) || phone10,
                        email: null,
                        city: "",
                        pincode: null,
                        category: null,
                        source: owner.type === "agent" ? "agent" : "sellar_signup",
                        sourceDetail: "Existing Sellar shop",
                        metAt: null,
                        arrivedAt: created,
                        owner: {type: owner.type, agentId: owner.agentId, agentName: owner.agentName},
                        hold: owner.type === "agent" && owner.agentId ?
                            {
                                agentId: owner.agentId,
                                agentName: owner.agentName || "Partner",
                                startedAt: created,
                                until: created,
                                status: "signed_up",
                            } :
                            null,
                        formerAgentIds: [],
                        assignedTo: null,
                        given: null,
                        stage: "new",
                        temperature: "warm",
                        interestPlan: null,
                        expectedValue: 0,
                        tags: [],
                        followUpAt: null,
                        nextStep: null,
                        openTasks: 0,
                        lastActivityAt: created,
                        lastActivityType: "created",
                        firstResponseAt: null,
                        lostReason: null,
                        system: {
                            companyId: co.id,
                            signedUpAt: created,
                            reservationUntil: null,
                            paidAt: everPaid ? (next.firstPaidAt as Date | null) ?? created : null,
                            plan: everPaid ? str(c.pack) || null : null,
                        },
                        createdBy: MIGRATION,
                        createdAt: now,
                        updatedAt: now,
                    };
                    const batch = db.batch();
                    batch.set(ref, {...lead, legacy: {collection: "companies", id: co.id}});
                    batch.set(
                        idxRef,
                        {leadId: ref.id, ownerType: owner.type, agentId: owner.agentId, formerAgentIds: []},
                    );
                    await batch.commit();
                }
            } else {
                const lead = await db.doc(`crmLeads/${idx.data()!.leadId}`).get();
                if (lead.exists && !lead.data()?.system?.companyId) {
                    report.leadsLinked++;
                    if (!dryRun) {
                        await lead.ref.update({
                            system: {
                                companyId: co.id,
                                signedUpAt: asDate(c.createdAt) ?? now,
                                reservationUntil: null,
                                paidAt: everPaid ? (next.firstPaidAt as Date | null) ?? now : null,
                                plan: everPaid ? str(c.pack) || null : null,
                            },
                            updatedAt: now,
                        });
                    }
                }
            }
        }
        if (!dryRun) await co.ref.set(patch, {merge: true});
    }
    return {step: "companies", dryRun, ...report};
}

async function migrateManualLeads(deps: Deps, dryRun: boolean) {
    const {db} = deps;
    const now = deps.now();
    const rows = (await db.collection("manualLeads").get()).docs
        .map((d) => ({id: d.id, ...d.data(), at: asDate(d.data().createdAt) ?? now}))
        .sort((a, b) => a.at.getTime() - b.at.getTime()) as ({id: string; at: Date} & Record<string, unknown>)[];
    const report = {
        rows: rows.length,
        added: 0,
        alreadyThere: 0,
        duplicates: 0,
        badPhone: 0,
        noPartner: 0,
        log: [] as string[],
    };
    const taken = new Set<string>(); // phone|partner already done in this run
    const partners = new Map<string, Awaited<ReturnType<typeof readPartner>>>();
    for (const r of rows) {
        const phone10 = normalizeIndianPhone(r.phoneNumber ?? r.phone);
        if (!phone10) {
            report.badPhone++;
            continue;
        }
        const agentId = str(r.agencyId);
        if (taken.has(`${phone10}|${agentId}`)) {
            report.duplicates++;
            report.log.push(`${phone10}: saved twice by ${agentId}; the first is kept`);
            continue;
        }
        taken.add(`${phone10}|${agentId}`);
        if (!partners.has(agentId)) partners.set(agentId, await readPartner(db, agentId));
        const p = partners.get(agentId);
        if (!p) {
            report.noPartner++;
            continue;
        }
        const idxRef = db.doc(`leadIndex/ph_${phone10}`);
        const idxSnap = await idxRef.get();
        const was = idxSnap.exists ? (idxSnap.data() as IndexEntry) : null;
        // A shop that signed up stays out; another partner's lead on the number doesn't.
        const main = was ? (await db.doc(`crmLeads/${was.leadId}`).get()).data() as Lead | undefined : undefined;
        if (was && (agentsOf(was)[p.id] || main?.system?.signedUpAt)) {
            report.alreadyThere++;
            continue;
        }
        report.added++;
        if (dryRun) continue;
        const ref = db.collection("crmLeads").doc();
        const status = str(r.status).toLowerCase();
        const stage: Lead["stage"] = status.includes("interest") ?
            "interested" :
            status.includes("contact") ? "contacted" : status.includes("lost") ||
            status.includes("not") ? "not_interested" : "new";
        const lead: Lead = {
            phone10,
            gstin: null,
            name: str(r.name) || phone10,
            businessName: str(r.businessName) || str(r.name) || phone10,
            email: str(r.email) || null,
            city: "",
            pincode: null,
            category: null,
            source: "agent",
            sourceDetail: "From the old partner dashboard",
            metAt: null,
            arrivedAt: r.at,
            owner: {type: "agent", agentId: p.id, agentName: p.name},
            hold: null,
            formerAgentIds: [],
            assignedTo: null,
            given: null,
            stage,
            temperature: "warm",
            interestPlan: null,
            expectedValue: 0,
            tags: [],
            followUpAt: asDate(r.followUpDate),
            nextStep: null,
            openTasks: 0,
            lastActivityAt: asDate(r.updatedAt) ?? r.at,
            lastActivityType: "created",
            firstResponseAt: null,
            lostReason: null,
            system: null,
            createdBy: {uid: p.id, name: p.name, role: "agent"},
            createdAt: r.at,
            updatedAt: now,
        };
        const batch = db.batch();
        batch.set(ref, {...lead, legacy: {collection: "manualLeads", id: r.id}});
        batch.set(idxRef, was ?
            {...was, agents: {...agentsOf(was), [p.id]: ref.id}} :
            {leadId: ref.id, ownerType: "agent", agentId: p.id, formerAgentIds: [], agents: {[p.id]: ref.id}});
        batch.set(ref.collection("activities").doc(), {
            type: "created",
            text: "Moved from the old partner dashboard.",
            at: now,
            by: MIGRATION,
            outcome: null,
        });
        const notes = str(r.notes, 1000);
        if (notes) {
            batch.set(
                ref.collection("activities").doc(),
                {type: "note", text: notes, at: r.at, by: {uid: p.id, name: p.name, role: "agent"}, outcome: null},
            );
        }
        await batch.commit();
    }
    report.log = report.log.slice(0, 50);
    return {step: "manualLeads", dryRun, ...report};
}
