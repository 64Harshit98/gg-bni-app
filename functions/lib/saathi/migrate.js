"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.migrate = void 0;
// Go-live migration, run by super admin in steps (each safe to run again, each with a dry run):
//   partners    kind/status set, referrals/{code} made, old unpaid balance → opening-balance line
//   companies   paid state, owner and current plan period on every shop; each shop's phone
//               protected in the lead database
//   manualLeads old partner leads → CRM leads, one per partner and number (no hold)
const phone_1 = require("../shared/phone");
const logic_1 = require("../crm/logic");
const common_1 = require("./common");
const config_1 = require("./config");
const dates_1 = require("./dates");
const ledger_1 = require("./ledger");
const types_1 = require("./types");
const MIGRATION = { uid: "system", name: "Migration", role: "admin" };
async function migrate(deps, c, input) {
    (0, common_1.requireAdmin)(c);
    const step = input.step;
    const dryRun = input.dryRun !== false;
    if (step === "partners")
        return migratePartners(deps, dryRun);
    if (step === "companies")
        return migrateCompanies(deps, dryRun);
    if (step === "manualLeads")
        return migrateManualLeads(deps, dryRun);
    throw new types_1.SaathiError("invalid-argument", "Pick a step: partners, companies or manualLeads.");
}
exports.migrate = migrate;
async function migratePartners(deps, dryRun) {
    const { db } = deps;
    const now = deps.now();
    const agents = await db.collection("agents").get();
    const legacyOpen = await db.collection("payoutRequests").where("status", "==", "pending").get();
    const waiting = new Set(legacyOpen.docs.map((d) => String(d.data().agentId)));
    const report = { partners: agents.size, codesMade: 0, openingBalances: 0, openingTotal: 0, heldBack: [] };
    for (const a of agents.docs) {
        const x = a.data();
        const patch = {};
        if (!x.kind)
            patch.kind = "agent";
        if (!x.status)
            patch.status = "active";
        if (!x.kyc)
            patch.kyc = { status: "none" };
        if (!x.gst)
            patch.gst = { registered: !!x.gstinNumber, gstin: (0, common_1.str)(x.gstinNumber) || null };
        if (!x.tier)
            patch.tier = "Bronze";
        const code = (0, common_1.str)(x.ownReferralCode).toUpperCase();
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
        const owed = Math.round((0, common_1.num)(x.unpaidBalance) * 100) / 100;
        if (owed > 0) {
            // A legacy payout request still open would pay the same money twice.
            if (waiting.has(a.id)) {
                report.heldBack.push(`${(0, common_1.str)(x.name) || a.id}: settle the old payout request first`);
            }
            else {
                const ref = db.doc(`saathiLedger/open_${a.id}`);
                if (!(await ref.get()).exists) {
                    report.openingBalances++;
                    report.openingTotal += owed;
                    if (!dryRun) {
                        const line = {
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
                            month: (0, dates_1.istMonth)(now),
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
        if (!dryRun && Object.keys(patch).length)
            await a.ref.set(patch, { merge: true });
        if (!dryRun)
            await (0, ledger_1.refreshBalances)(deps, a.id);
    }
    report.openingTotal = Math.round(report.openingTotal * 100) / 100;
    return { step: "partners", dryRun, ...report };
}
async function migrateCompanies(deps, dryRun) {
    var _a, _b, _c, _d, _e, _f, _g, _h, _j, _k, _l;
    const { db } = deps;
    const now = deps.now();
    const cfg = await (0, config_1.configAt)(db, now);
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
        const patch = {};
        const saathi = (c.saathi || {});
        const everPaid = saathi.everPaid === true || (0, phone_1.isPaidShop)(c) || !!c.lastCommissionPaidAt;
        if (everPaid)
            report.paid++;
        let owner = c.owner;
        if (!owner) {
            const ref = (c.referralDetails || {});
            const isPartnerCode = !!ref.referrerId && ref.type !== "company" && ref.referrerType !== "company";
            const partner = isPartnerCode ? await (0, common_1.readPartner)(db, ref.referrerId) : null;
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
            if (partner)
                report.toPartners++;
        }
        const expiry = (0, dates_1.asDate)(c.expiryDate);
        const next = {
            everPaid,
            firstPaidAt: (_a = (0, dates_1.asDate)(saathi.firstPaidAt)) !== null && _a !== void 0 ? _a : (everPaid ? (_c = (_b = (0, dates_1.asDate)(c.paidAt)) !== null && _b !== void 0 ? _b : (0, dates_1.asDate)(c.lastCommissionPaidAt)) !== null && _c !== void 0 ? _c : (0, dates_1.asDate)(c.createdAt) : null),
            isOfferShop: saathi.isOfferShop === true,
            matchedCustomerId: (_d = saathi.matchedCustomerId) !== null && _d !== void 0 ? _d : null,
            referralPaid: saathi.referralPaid === true,
            currentPeriod: (_e = saathi.currentPeriod) !== null && _e !== void 0 ? _e : null,
        };
        if (everPaid && expiry && !saathi.currentPeriod) {
            const plan = (0, common_1.parsePlan)(c.pack ? `${c.pack}:${c.planTerm || "1y"}` : null);
            if (plan) {
                const orders = await db.collection("paymentOrders").where("companyId", "==", co.id).where("status", "==", "paid").get();
                const paid = orders.docs
                    .map((d) => d.data())
                    .filter((o) => o.targetCollection === "companies" || !o.targetCollection)
                    .sort((a, b) => { var _a, _b, _c, _d; return ((_b = (_a = (0, dates_1.asDate)(b.paidAt)) === null || _a === void 0 ? void 0 : _a.getTime()) !== null && _b !== void 0 ? _b : 0) - ((_d = (_c = (0, dates_1.asDate)(a.paidAt)) === null || _c === void 0 ? void 0 : _c.getTime()) !== null && _d !== void 0 ? _d : 0); });
                const term = types_1.TERM_MONTHS[plan.term];
                // A shop that renewed early is paid for more than one term ahead: the period
                // covers every term still to come, and what the shop paid for each of them.
                let terms = 1;
                while (terms < 10 && (0, dates_1.addMonths)(expiry, -terms * term) > now)
                    terms++;
                const listPrice = cfg.prices[plan.term][plan.planId];
                let paidBase = 0;
                for (let i = 0; i < terms; i++) {
                    const o = paid[i];
                    paidBase += o ? Math.max(0, (0, common_1.num)(o.baseAmount) - (0, common_1.num)(o.discountAmount)) : listPrice;
                }
                const months = terms * term;
                const period = {
                    saleId: "migration",
                    chainId: `migration_${co.id}`,
                    planId: plan.planId,
                    term: plan.term,
                    startAt: (0, dates_1.addMonths)(expiry, -months),
                    endAt: expiry,
                    paidBase: (0, dates_1.round2)(paidBase),
                    months,
                };
                next.currentPeriod = period;
                report.periods++;
            }
        }
        patch.saathi = next;
        // Protect the shop's number: a partner can't add an existing customer as a new lead.
        const phone10 = (0, phone_1.normalizeIndianPhone)(c.ownerPhoneNumber);
        if (phone10) {
            const idxRef = db.doc(`leadIndex/ph_${phone10}`);
            const idx = await idxRef.get();
            if (!idx.exists) {
                report.leadsMade++;
                if (!dryRun) {
                    const ref = db.collection("crmLeads").doc();
                    const created = (_f = (0, dates_1.asDate)(c.createdAt)) !== null && _f !== void 0 ? _f : now;
                    const lead = {
                        phone10,
                        gstin: null,
                        name: (0, common_1.str)(c.name) || phone10,
                        businessName: (0, common_1.str)(c.name) || phone10,
                        email: null,
                        city: "",
                        pincode: null,
                        category: null,
                        source: owner.type === "agent" ? "agent" : "sellar_signup",
                        sourceDetail: "Existing Sellar shop",
                        metAt: null,
                        arrivedAt: created,
                        owner: { type: owner.type, agentId: owner.agentId, agentName: owner.agentName },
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
                            paidAt: everPaid ? (_g = next.firstPaidAt) !== null && _g !== void 0 ? _g : created : null,
                            plan: everPaid ? (0, common_1.str)(c.pack) || null : null,
                        },
                        createdBy: MIGRATION,
                        createdAt: now,
                        updatedAt: now,
                    };
                    const batch = db.batch();
                    batch.set(ref, { ...lead, legacy: { collection: "companies", id: co.id } });
                    batch.set(idxRef, { leadId: ref.id, ownerType: owner.type, agentId: owner.agentId, formerAgentIds: [] });
                    await batch.commit();
                }
            }
            else {
                const lead = await db.doc(`crmLeads/${idx.data().leadId}`).get();
                if (lead.exists && !((_j = (_h = lead.data()) === null || _h === void 0 ? void 0 : _h.system) === null || _j === void 0 ? void 0 : _j.companyId)) {
                    report.leadsLinked++;
                    if (!dryRun) {
                        await lead.ref.update({
                            system: {
                                companyId: co.id,
                                signedUpAt: (_k = (0, dates_1.asDate)(c.createdAt)) !== null && _k !== void 0 ? _k : now,
                                reservationUntil: null,
                                paidAt: everPaid ? (_l = next.firstPaidAt) !== null && _l !== void 0 ? _l : now : null,
                                plan: everPaid ? (0, common_1.str)(c.pack) || null : null,
                            },
                            updatedAt: now,
                        });
                    }
                }
            }
        }
        if (!dryRun)
            await co.ref.set(patch, { merge: true });
    }
    return { step: "companies", dryRun, ...report };
}
async function migrateManualLeads(deps, dryRun) {
    var _a, _b, _c;
    const { db } = deps;
    const now = deps.now();
    const rows = (await db.collection("manualLeads").get()).docs
        .map((d) => { var _a; return ({ id: d.id, ...d.data(), at: (_a = (0, dates_1.asDate)(d.data().createdAt)) !== null && _a !== void 0 ? _a : now }); })
        .sort((a, b) => a.at.getTime() - b.at.getTime());
    const report = {
        rows: rows.length,
        added: 0,
        alreadyThere: 0,
        duplicates: 0,
        badPhone: 0,
        noPartner: 0,
        log: [],
    };
    const taken = new Set(); // phone|partner already done in this run
    const partners = new Map();
    for (const r of rows) {
        const phone10 = (0, phone_1.normalizeIndianPhone)((_a = r.phoneNumber) !== null && _a !== void 0 ? _a : r.phone);
        if (!phone10) {
            report.badPhone++;
            continue;
        }
        const agentId = (0, common_1.str)(r.agencyId);
        if (taken.has(`${phone10}|${agentId}`)) {
            report.duplicates++;
            report.log.push(`${phone10}: saved twice by ${agentId}; the first is kept`);
            continue;
        }
        taken.add(`${phone10}|${agentId}`);
        if (!partners.has(agentId))
            partners.set(agentId, await (0, common_1.readPartner)(db, agentId));
        const p = partners.get(agentId);
        if (!p) {
            report.noPartner++;
            continue;
        }
        const idxRef = db.doc(`leadIndex/ph_${phone10}`);
        const idxSnap = await idxRef.get();
        const was = idxSnap.exists ? idxSnap.data() : null;
        // A shop that signed up stays out; another partner's lead on the number doesn't.
        const main = was ? (await db.doc(`crmLeads/${was.leadId}`).get()).data() : undefined;
        if (was && ((0, logic_1.agentsOf)(was)[p.id] || ((_b = main === null || main === void 0 ? void 0 : main.system) === null || _b === void 0 ? void 0 : _b.signedUpAt))) {
            report.alreadyThere++;
            continue;
        }
        report.added++;
        if (dryRun)
            continue;
        const ref = db.collection("crmLeads").doc();
        const status = (0, common_1.str)(r.status).toLowerCase();
        const stage = status.includes("interest") ?
            "interested" :
            status.includes("contact") ? "contacted" : status.includes("lost") ||
                status.includes("not") ? "not_interested" : "new";
        const lead = {
            phone10,
            gstin: null,
            name: (0, common_1.str)(r.name) || phone10,
            businessName: (0, common_1.str)(r.businessName) || (0, common_1.str)(r.name) || phone10,
            email: (0, common_1.str)(r.email) || null,
            city: "",
            pincode: null,
            category: null,
            source: "agent",
            sourceDetail: "From the old partner dashboard",
            metAt: null,
            arrivedAt: r.at,
            owner: { type: "agent", agentId: p.id, agentName: p.name },
            hold: null,
            formerAgentIds: [],
            assignedTo: null,
            given: null,
            stage,
            temperature: "warm",
            interestPlan: null,
            expectedValue: 0,
            tags: [],
            followUpAt: (0, dates_1.asDate)(r.followUpDate),
            nextStep: null,
            openTasks: 0,
            lastActivityAt: (_c = (0, dates_1.asDate)(r.updatedAt)) !== null && _c !== void 0 ? _c : r.at,
            lastActivityType: "created",
            firstResponseAt: null,
            lostReason: null,
            system: null,
            createdBy: { uid: p.id, name: p.name, role: "agent" },
            createdAt: r.at,
            updatedAt: now,
        };
        const batch = db.batch();
        batch.set(ref, { ...lead, legacy: { collection: "manualLeads", id: r.id } });
        batch.set(idxRef, was ?
            { ...was, agents: { ...(0, logic_1.agentsOf)(was), [p.id]: ref.id } } :
            { leadId: ref.id, ownerType: "agent", agentId: p.id, formerAgentIds: [], agents: { [p.id]: ref.id } });
        batch.set(ref.collection("activities").doc(), {
            type: "created",
            text: "Moved from the old partner dashboard.",
            at: now,
            by: MIGRATION,
            outcome: null,
        });
        const notes = (0, common_1.str)(r.notes, 1000);
        if (notes) {
            batch.set(ref.collection("activities").doc(), { type: "note", text: notes, at: r.at, by: { uid: p.id, name: p.name, role: "agent" }, outcome: null });
        }
        await batch.commit();
    }
    report.log = report.log.slice(0, 50);
    return { step: "manualLeads", dryRun, ...report };
}
//# sourceMappingURL=migrate.js.map