"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.adminRecordAddon = exports.adminMarkPaid = exports.refreshBalances = exports.sumBalances = exports.reverseSale = exports.LITE_PACK = exports.processSale = exports.unusedPart = exports.recordOrder = exports.recordSale = exports.saleFromOrder = void 0;
// Sales → ledger. A paid order (or a super-admin "mark paid") becomes one saathiSales
// doc; processing it runs the engine inside one transaction and writes the ledger
// lines, the partner's monthly line, the shop's paid state, and releases any renewal
// bonus or locked money the sale unlocks. Balances on agents/{uid} are then summed
// from the lines.
const common_1 = require("./common");
const config_1 = require("./config");
const dates_1 = require("./dates");
const engine_1 = require("./engine");
const types_1 = require("./types");
/** Lines that are commission paid for a plan (counted as "already paid" on an upgrade). */
const PLAN_TYPES = ["new_sale", "renewal", "upgrade", "three_year", "calci", "offer", "sellar_lead"];
const DEAD = ["reversed", "forfeited"];
// ─── Recording ──────────────────────────────────────────────────
/** A paid paymentOrders doc → a sale. Null when it isn't a paid subscription or WhatsApp order. */
function saleFromOrder(orderId, o, companyName, now) {
    var _a, _b, _c;
    if (o.status !== "paid")
        return null;
    const companyId = (0, common_1.str)(o.companyId) || (0, common_1.str)(o.targetDocId);
    if (!companyId)
        return null;
    const base = (0, dates_1.round2)(Math.max(0, (0, common_1.num)(o.baseAmount) - (0, common_1.num)(o.discountAmount)));
    const paidAt = (_a = (0, dates_1.asDate)(o.paidAt)) !== null && _a !== void 0 ? _a : now;
    const payer = o.payer && typeof o.payer === "object" ? o.payer : null;
    const common = {
        companyId,
        companyName,
        base,
        paidAt,
        orderId,
        upgradeCredit: 0,
        fromPlan: null,
        fromTerm: null,
        payer,
        createdAt: now,
        createdBy: "payments",
        processedAt: null,
    };
    if (o.product === "whatsapp" || o.targetCollection === "whatsappActivationRequests") {
        const official = o.waKind === "official" || String(o.planId || "").startsWith("official_");
        return {
            ...common,
            kind: "addon",
            planId: null,
            term: "1y",
            addon: official ? "whatsapp_official" : "whatsapp_sellar",
            addonPack: (0, common_1.str)(o.planId) || null,
            source: "whatsapp",
        };
    }
    if (o.targetCollection && o.targetCollection !== "companies")
        return null;
    const plan = (0, common_1.parsePlan)(o.pack ? `${o.pack}:${o.planTerm || "1y"}` : o.planId, o.planDays);
    if (!plan)
        return null;
    const up = (o.upgrade && typeof o.upgrade === "object" ? o.upgrade : null);
    const from = up ? (0, common_1.parsePlan)(up.fromPlan ? `${up.fromPlan}:${up.fromTerm || "1y"}` : null) : null;
    return {
        ...common,
        kind: o.kind === "upgrade" ? "upgrade" : "new",
        planId: plan.planId,
        term: plan.term,
        addon: null,
        addonPack: null,
        source: "icici",
        upgradeCredit: up ? (0, common_1.num)(up.credit) : 0,
        fromPlan: (_b = from === null || from === void 0 ? void 0 : from.planId) !== null && _b !== void 0 ? _b : null,
        fromTerm: (_c = from === null || from === void 0 ? void 0 : from.term) !== null && _c !== void 0 ? _c : null,
    };
}
exports.saleFromOrder = saleFromOrder;
/** Creates saathiSales/{id} once. A second call with the same id does nothing. */
async function recordSale(deps, saleId, sale) {
    const ref = deps.db.doc(`saathiSales/${saleId}`);
    return deps.db.runTransaction(async (tx) => {
        if ((await tx.get(ref)).exists)
            return false;
        tx.set(ref, sale);
        return true;
    });
}
exports.recordSale = recordSale;
/** paymentOrders/{id} turned paid: record its sale. */
async function recordOrder(deps, orderId, order) {
    var _a;
    const companyId = (0, common_1.str)(order.companyId) || (0, common_1.str)(order.targetDocId);
    if (!companyId)
        return { skipped: "no shop" };
    const company = await deps.db.doc(`companies/${companyId}`).get();
    const sale = saleFromOrder(orderId, order, (0, common_1.str)((_a = company.data()) === null || _a === void 0 ? void 0 : _a.name) || "Shop", deps.now());
    if (!sale)
        return { skipped: "not a sale" };
    const created = await recordSale(deps, `po_${orderId}`, sale);
    return created ? { saleId: `po_${orderId}` } : { skipped: "already recorded" };
}
exports.recordOrder = recordOrder;
// ─── Processing ─────────────────────────────────────────────────
function ownerFromLegacy(partner, now) {
    return partner ?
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
}
/** Runs the engine for one sale. Safe to call twice: a processed sale is skipped. */
/**
 * A renewal paid before the current plan ends: the whole months of that plan still to come,
 * and what the shop paid for them. They join the new period, so an upgrade later credits both
 * payments (shop C paid twice and was credited for one). Null when the plan has ended.
 */
function unusedPart(prev, paidAt) {
    const start = (0, dates_1.asDate)(prev === null || prev === void 0 ? void 0 : prev.startAt);
    const end = (0, dates_1.asDate)(prev === null || prev === void 0 ? void 0 : prev.endAt);
    if (!prev || !start || !end || end <= paidAt)
        return null;
    const months = (0, common_1.num)(prev.months) || types_1.TERM_MONTHS[prev.term];
    const used = Math.min(months, (0, dates_1.wholeMonthsUsed)(start, paidAt));
    if (months - used <= 0)
        return null;
    return {
        startAt: (0, dates_1.addMonths)(start, used),
        months: months - used,
        paidBase: ((0, common_1.num)(prev.paidBase) / months) * (months - used),
    };
}
exports.unusedPart = unusedPart;
async function processSale(deps, saleId) {
    var _a, _b, _c, _d, _e;
    const { db } = deps;
    const now = deps.now();
    const saleRef = db.doc(`saathiSales/${saleId}`);
    const first = await saleRef.get();
    if (!first.exists)
        return { skipped: "no sale" };
    const sale0 = first.data();
    if (sale0.processedAt)
        return { skipped: "already processed" };
    const paidAt = (_a = (0, dates_1.asDate)(sale0.paidAt)) !== null && _a !== void 0 ? _a : now;
    const cfg = await (0, config_1.configAt)(db, paidAt);
    const companyRef = db.doc(`companies/${sale0.companyId}`);
    // Who owns the shop decides the partner docs we need; read them up front, then
    // read everything again inside the transaction.
    const c0 = ((await companyRef.get()).data() || {});
    const ownerId0 = (_e = (_c = (_b = c0.owner) === null || _b === void 0 ? void 0 : _b.agentId) !== null && _c !== void 0 ? _c : (((_d = c0.referralDetails) === null || _d === void 0 ? void 0 : _d.type) === "agent" ?
        c0.referralDetails.referrerId :
        null)) !== null && _e !== void 0 ? _e : null;
    const month = (0, dates_1.istMonth)(paidAt);
    const out = await db.runTransaction(async (tx) => {
        var _a, _b, _c, _d, _e, _f, _g, _h;
        const saleSnap = await tx.get(saleRef);
        const sale = saleSnap.data();
        if (sale.processedAt)
            return null;
        const cSnap = await tx.get(companyRef);
        const c = (cSnap.data() || {});
        const saathi = { everPaid: false, ...(c.saathi || {}) };
        const partner = await (0, common_1.readPartner)(db, ownerId0, tx);
        const owner = (_a = c.owner) !== null && _a !== void 0 ? _a : ownerFromLegacy(partner, now);
        const ownerPartner = owner.type === "agent" && partner && partner.id === owner.agentId ? partner : null;
        // A shop that paid before we tracked it (legacy isTrial false) counts as ever paid.
        const everPaidBefore = !!saathi.everPaid;
        const [mSnap, pmSnap] = ownerPartner ?
            await Promise.all([
                tx.get((0, common_1.monthRef)(db, ownerPartner.id, month)),
                tx.get((0, common_1.monthRef)(db, ownerPartner.id, (0, dates_1.prevMonth)(month))),
            ]) :
            [null, null];
        const ownerMonth = (0, common_1.toMonth)(mSnap === null || mSnap === void 0 ? void 0 : mSnap.data());
        const recruiter = (ownerPartner === null || ownerPartner === void 0 ? void 0 : ownerPartner.recruiterId) ? await (0, common_1.readPartner)(db, ownerPartner.recruiterId, tx) : null;
        const recruiterPrev = recruiter ? (0, common_1.toMonth)((await tx.get((0, common_1.monthRef)(db, recruiter.id, (0, dates_1.prevMonth)(month)))).data()) : null;
        const chain = (_c = (_b = saathi.currentPeriod) === null || _b === void 0 ? void 0 : _b.chainId) !== null && _c !== void 0 ? _c : null;
        const chainLines = ownerPartner && chain && sale.kind === "upgrade" ?
            (await tx.get(db.collection("saathiLedger").where("companyId", "==", sale.companyId).where("chainId", "==", chain))).docs :
            [];
        const bonusLines = (await tx.get(db.collection("saathiLedger").where("companyId", "==", sale.companyId).where("status", "==", "bonus_due"))).docs;
        const lockedLines = ownerPartner ?
            (await tx.get(db.collection("saathiLedger").where("agentId", "==", ownerPartner.id).where("status", "==", "locked"))).docs :
            [];
        // A shop the partner handed back unpaid: Sellar's first sale pays him once.
        const handover = !ownerPartner && saathi.handover && !saathi.handover.paid && saathi.handover.agentId ?
            await (0, common_1.readPartner)(db, saathi.handover.agentId, tx) :
            null;
        const firstSale = !!ownerPartner && !ownerPartner.firstPaidSaleAt;
        const availableAt = firstSale ?
            new Date(paidAt.getTime() + cfg.payout.firstSaleDays * dates_1.DAY_MS) :
            (0, dates_1.nextFridayCutoff)(paidAt);
        const alreadyPaid = (0, dates_1.round2)(chainLines
            .map((d) => d.data())
            .filter((l) => l.agentId === (ownerPartner === null || ownerPartner === void 0 ? void 0 : ownerPartner.id) && PLAN_TYPES.includes(l.type) && !DEAD.includes(l.status))
            .reduce((s, l) => s + l.amount, 0));
        const expiry = (0, dates_1.asDate)(c.expiryDate);
        const months = types_1.TERM_MONTHS[sale.term];
        const periodEnd = expiry && expiry > paidAt ? expiry : (0, dates_1.addMonths)(paidAt, months);
        const ctx = {
            owner: ownerPartner ? (0, common_1.engineOwner)(ownerPartner, (0, common_1.toMonth)(pmSnap === null || pmSnap === void 0 ? void 0 : pmSnap.data())) : null,
            lineUsed: ownerMonth.lineUsed,
            availableAt,
            ownerFirstSaleAt: (_d = ownerPartner === null || ownerPartner === void 0 ? void 0 : ownerPartner.firstPaidSaleAt) !== null && _d !== void 0 ? _d : null,
            recruiter: recruiter ?
                {
                    id: recruiter.id,
                    active: recruiter.status !== "locked" &&
                        recruiter.status !== "removed" &&
                        ((recruiterPrev === null || recruiterPrev === void 0 ? void 0 : recruiterPrev.ownPaidSales) || 0) > 0,
                } :
                null,
            upgrade: sale.kind === "upgrade" && sale.planId ?
                { alreadyPaid, targetListPrice: cfg.prices[sale.term][sale.planId] } :
                undefined,
        };
        const r = (0, engine_1.computeLines)({
            kind: sale.kind,
            planId: sale.planId,
            term: sale.term,
            addon: sale.addon,
            addonPack: sale.addonPack,
            base: sale.base,
            paidAt,
            periodEnd,
        }, {
            everPaidBefore,
            matchedCustomer: !!saathi.matchedCustomerId,
            isOfferShop: !!saathi.isOfferShop,
            referralPaid: !!saathi.referralPaid,
            handover: handover ?
                { agentId: handover.id, status: handover.status, at: (0, dates_1.asDate)((_e = saathi.handover) === null || _e === void 0 ? void 0 : _e.at) } :
                null,
            sellarLead: !!saathi.sellarLead,
        }, ctx, cfg);
        // ── Writes ──
        const isPlanSale = sale.kind !== "addon" && !!sale.planId;
        const chainId = sale.kind === "upgrade" && chain ? chain : saleId;
        const touched = new Set();
        const lineIds = [];
        r.lines.forEach((l, i) => {
            const id = `${saleId}_${i}`;
            lineIds.push(id);
            touched.add(l.agentId);
            const line = {
                agentId: l.agentId,
                companyId: sale.companyId,
                companyName: sale.companyName,
                saleId,
                plan: sale.planId,
                term: isPlanSale ? sale.term : null,
                type: l.type,
                portion: l.portion,
                basis: l.basis,
                amount: l.amount,
                status: l.status,
                availableAt: l.availableAt,
                bonusDueAt: l.bonusDueAt,
                bonusCondition: l.bonusCondition,
                lockedAt: l.status === "locked" ? now : null,
                payoutId: null,
                ruleVersion: cfg.version,
                chainId: isPlanSale && l.type !== "recruit" ? chainId : null,
                month,
                note: l.note,
                createdAt: now,
                updatedAt: now,
            };
            tx.set(db.doc(`saathiLedger/${id}`), line);
        });
        // A renewal (early or on time) releases the shop's waiting bonuses to whoever owns it now.
        let released = 0;
        if (r.resolvedAs === "renewal" || (isPlanSale && everPaidBefore && sale.kind !== "upgrade")) {
            const canTake = ownerPartner && ownerPartner.status !== "removed";
            const dormant = !((_f = ctx.owner) === null || _f === void 0 ? void 0 : _f.activeForRenewals);
            for (const d of bonusLines) {
                const l = d.data();
                if (l.bonusCondition !== "renewal")
                    continue;
                const due = (0, dates_1.asDate)(l.bonusDueAt);
                if (due && due < paidAt)
                    continue; // too late: the daily job forfeits it
                touched.add(l.agentId);
                released++;
                if (canTake && l.agentId === ownerPartner.id) {
                    tx.update(d.ref, dormant ?
                        { status: "locked", lockedAt: now, released: true, updatedAt: now } :
                        { status: "pending", availableAt, updatedAt: now });
                    continue;
                }
                tx.update(d.ref, { status: "forfeited", updatedAt: now, note: `${l.note}. Shop renewed with another owner` });
                if (canTake) {
                    const id = `${saleId}_bt_${d.id}`;
                    touched.add(ownerPartner.id);
                    tx.set(db.doc(`saathiLedger/${id}`), {
                        ...l,
                        agentId: ownerPartner.id,
                        type: "bonus_transfer",
                        portion: "bonus",
                        status: dormant ? "locked" : "pending",
                        ...(dormant ? { released: true } : {}),
                        availableAt: dormant ? null : availableAt,
                        lockedAt: dormant ? now : null,
                        saleId,
                        note: "Renewal bonus from this shop's earlier partner",
                        createdAt: now,
                        updatedAt: now,
                    });
                }
            }
        }
        // An own sale unlocks everything the partner had locked.
        if (r.ownSale && ownerPartner) {
            for (const d of lockedLines) {
                const l = d.data();
                const backToBonus = l.portion === "bonus" && !l.released;
                tx.update(d.ref, backToBonus ?
                    { status: "bonus_due", lockedAt: null, updatedAt: now } :
                    { status: "pending", availableAt, lockedAt: null, updatedAt: now });
            }
        }
        if (ownerPartner) {
            tx.set((0, common_1.monthRef)(db, ownerPartner.id, month), {
                lineUsed: (0, dates_1.round2)(ownerMonth.lineUsed + r.lineAdd),
                ownPaidSales: ownerMonth.ownPaidSales + (r.ownSale ? 1 : 0),
                lineAmount: ownerPartner.kind === "agency" ? cfg.line.agency : cfg.line.agent,
                updatedAt: now,
            }, { merge: true });
            if (r.ownSale && !ownerPartner.firstPaidSaleAt) {
                tx.set(db.doc(`agents/${ownerPartner.id}`), { firstPaidSaleAt: paidAt }, { merge: true });
            }
        }
        const nextSaathi = {
            ...saathi,
            everPaid: saathi.everPaid || isPlanSale,
            firstPaidAt: (_g = (0, dates_1.asDate)(saathi.firstPaidAt)) !== null && _g !== void 0 ? _g : (isPlanSale ? paidAt : null),
        };
        if (r.resolvedAs === "referral")
            nextSaathi.referralPaid = true;
        if (r.resolvedAs === "handover" && saathi.handover)
            nextSaathi.handover = { ...saathi.handover, paid: true };
        if (isPlanSale) {
            const startAt = sale.kind === "upgrade" ? paidAt : (0, dates_1.addMonths)(periodEnd, -months);
            const left = sale.kind === "upgrade" ? null : unusedPart(saathi.currentPeriod, paidAt);
            const period = left ?
                {
                    saleId,
                    chainId,
                    planId: sale.planId,
                    term: sale.term,
                    startAt: left.startAt,
                    endAt: periodEnd,
                    paidBase: (0, dates_1.round2)(left.paidBase + sale.base),
                    months: left.months + months,
                } :
                {
                    saleId,
                    chainId,
                    planId: sale.planId,
                    term: sale.term,
                    startAt: startAt < paidAt && sale.kind !== "upgrade" ? startAt : paidAt,
                    endAt: periodEnd,
                    paidBase: sale.base,
                    months,
                };
            nextSaathi.currentPeriod = period;
        }
        const companyPatch = { saathi: nextSaathi };
        if (!c.owner)
            companyPatch.owner = owner;
        if (isPlanSale && c.reservation)
            companyPatch.reservation = null;
        tx.set(companyRef, companyPatch, { merge: true });
        // A payment from a shop that paid before is a renewal, also when it was recorded as
        // "new" (gateway orders and "Record a payment" don't know): the sales lists show this.
        const isRenewal = sale.kind === "new" && isPlanSale && (everPaidBefore || !!saathi.matchedCustomerId);
        tx.update(saleRef, {
            ...(isRenewal ? { kind: "renewal" } : {}),
            processedAt: now,
            ruleVersion: cfg.version,
            ownerAgentId: (_h = ownerPartner === null || ownerPartner === void 0 ? void 0 : ownerPartner.id) !== null && _h !== void 0 ? _h : null,
            everPaidBefore,
            resolvedAs: r.resolvedAs,
            reason: r.reason,
            lineAdd: r.lineAdd,
            lineIds,
            releasedBonuses: released,
        });
        return { touched: [...touched], resolvedAs: r.resolvedAs, lines: lineIds.length, released };
    });
    if (!out)
        return { skipped: "already processed" };
    await Promise.all(out.touched.map((a) => refreshBalances(deps, a)));
    return out;
}
exports.processSale = processSale;
// ─── Refunds ────────────────────────────────────────────────────
/** The free plan a refunded shop drops to when nothing else it paid for is left. */
exports.LITE_PACK = "enterprise_lite";
/**
 * A refund or dispute: unpaid lines are cancelled, paid ones get a negative line.
 * With endPlan, a plan sale's plan ends too: a shop with no other paid plan sale moves
 * to the free plan (as a trial does when it ends); one that paid before is left expired.
 */
async function reverseSale(deps, c, input) {
    (0, common_1.requireAdmin)(c);
    const { db } = deps;
    const now = deps.now();
    if (!(0, common_1.isSafeId)(input.saleId))
        throw new types_1.SaathiError("invalid-argument", "Pick a sale.");
    const reason = (0, common_1.str)(input.reason, 300) || "Refund";
    const endPlan = input.endPlan === true;
    const saleRef = db.doc(`saathiSales/${input.saleId}`);
    let planEnded = null;
    let freeShopRef = null;
    const out = await db.runTransaction(async (tx) => {
        var _a, _b, _c, _d;
        const snap = await tx.get(saleRef);
        if (!snap.exists)
            throw new types_1.SaathiError("not-found", "Sale not found.");
        const sale = snap.data();
        if (sale.reversedAt)
            throw new types_1.SaathiError("failed-precondition", "This sale is already reversed.");
        if (!sale.processedAt)
            throw new types_1.SaathiError("failed-precondition", "This sale hasn't been worked out yet.");
        const lines = (await tx.get(db.collection("saathiLedger").where("saleId", "==", input.saleId))).docs;
        const month = (0, dates_1.istMonth)((_a = (0, dates_1.asDate)(sale.paidAt)) !== null && _a !== void 0 ? _a : now);
        const mRef = sale.ownerAgentId ? (0, common_1.monthRef)(db, sale.ownerAgentId, month) : null;
        const m = mRef ? (0, common_1.toMonth)((await tx.get(mRef)).data()) : null;
        // Reads for ending the plan, before any write.
        const isPlanSale = sale.kind !== "addon" && !!sale.planId;
        const shopRef = db.doc(`companies/${sale.companyId}`);
        const shop = endPlan && isPlanSale ? await tx.get(shopRef) : null;
        const otherPlanSales = (shop === null || shop === void 0 ? void 0 : shop.exists) ?
            (await tx.get(db.collection("saathiSales").where("companyId", "==", sale.companyId))).docs
                .filter((d) => d.id !== snap.id)
                .map((d) => d.data())
                .filter((s) => s.kind !== "addon" && !!s.planId && !s.reversedAt) :
            [];
        const touched = new Set();
        for (const d of lines) {
            const l = d.data();
            if (DEAD.includes(l.status) || l.type === "reversal")
                continue;
            touched.add(l.agentId);
            if (l.status === "paid" || l.status === "processing") {
                tx.set(db.doc(`saathiLedger/${d.id}_rev`), {
                    ...l,
                    type: "reversal",
                    portion: "full",
                    amount: -l.amount,
                    status: "available",
                    availableAt: now,
                    bonusDueAt: null,
                    bonusCondition: null,
                    lockedAt: null,
                    payoutId: null,
                    note: `Reversed: ${reason}`,
                    createdAt: now,
                    updatedAt: now,
                });
            }
            else {
                tx.update(d.ref, { status: "reversed", updatedAt: now, note: `${l.note}. Reversed: ${reason}` });
            }
        }
        if (mRef && m && sale.lineAdd) {
            tx.set(mRef, { lineUsed: Math.max(0, (0, dates_1.round2)(m.lineUsed - sale.lineAdd)), updatedAt: now }, { merge: true });
        }
        if (shop === null || shop === void 0 ? void 0 : shop.exists) {
            const co = shop.data();
            const saathi = (co.saathi || {});
            if (!otherPlanSales.length) {
                // Its only payment was refunded: back to the free plan, as if it never paid.
                planEnded = "free";
                freeShopRef = shopRef;
                tx.set(shopRef, {
                    pack: exports.LITE_PACK,
                    expiryDate: null,
                    isTrial: false,
                    hasPaid: false,
                    movedToFreeAt: now,
                    previousPack: (_b = co.pack) !== null && _b !== void 0 ? _b : null,
                    previousExpiryDate: (_c = co.expiryDate) !== null && _c !== void 0 ? _c : null,
                    refundedAt: now,
                    saathi: { ...saathi, everPaid: false, firstPaidAt: null, currentPeriod: null },
                }, { merge: true });
            }
            else {
                // It paid before: the refunded plan ends today and the shop is locked, as when a plan runs out.
                planEnded = "expired";
                tx.set(shopRef, {
                    expiryDate: now,
                    previousExpiryDate: (_d = co.expiryDate) !== null && _d !== void 0 ? _d : null,
                    refundedAt: now,
                    saathi: { ...saathi, currentPeriod: null },
                }, { merge: true });
            }
            tx.set(shopRef.collection("ownerLog").doc(), {
                at: now,
                by: c.uid,
                byName: c.name,
                reason: planEnded === "free" ?
                    `Refund: plan ended, moved to the free plan (${reason})` :
                    `Refund: plan ended today (${reason})`,
            });
        }
        tx.update(saleRef, { reversedAt: now, reversedBy: c.uid, reverseReason: reason, planEnded });
        return [...touched];
    });
    // The free plan counts items against its limit, as moveSignupTrialToFree does.
    const freeRef = freeShopRef;
    if (freeRef) {
        try {
            const items = await freeRef.collection("items").count().get();
            await freeRef.collection("usage").doc("totals").set({ items: items.data().count }, { merge: true });
        }
        catch (e) {
            console.warn("Item count after refund failed", e);
        }
    }
    await Promise.all(out.map((a) => refreshBalances(deps, a)));
    return { reversed: true, partners: out.length, planEnded: planEnded };
}
exports.reverseSale = reverseSale;
// ─── Balances ───────────────────────────────────────────────────
function sumBalances(lines) {
    const b = { available: 0, pending: 0, bonusDue: 0, locked: 0, processing: 0, paidTotal: 0, lifetime: 0 };
    for (const l of lines) {
        if (l.status === "available")
            b.available += l.amount;
        else if (l.status === "pending")
            b.pending += l.amount;
        else if (l.status === "bonus_due")
            b.bonusDue += l.amount;
        else if (l.status === "locked")
            b.locked += l.amount;
        else if (l.status === "processing")
            b.processing += l.amount;
        else if (l.status === "paid")
            b.paidTotal += l.amount;
    }
    b.lifetime = b.available + b.pending + b.processing + b.paidTotal;
    for (const k of Object.keys(b))
        b[k] = (0, dates_1.round2)(b[k]);
    return b;
}
exports.sumBalances = sumBalances;
/** Sums the partner's lines into agents/{uid}.balances (what the app shows). */
async function refreshBalances(deps, agentId) {
    const lines = (await deps.db.collection("saathiLedger").where("agentId", "==", agentId).get()).docs.map((d) => d.data());
    const balances = sumBalances(lines);
    await deps.db.doc(`agents/${agentId}`).set({ balances, balancesAt: deps.now() }, { merge: true });
    return balances;
}
exports.refreshBalances = refreshBalances;
// ─── Super admin: mark paid ─────────────────────────────────────
/**
 * Super admin records a payment made outside the app (new or renewal only; upgrades
 * happen in the app). Extends the plan the same way a gateway payment does, then
 * records the sale.
 */
async function adminMarkPaid(deps, c, input) {
    (0, common_1.requireAdmin)(c);
    const { db } = deps;
    const now = deps.now();
    if (!(0, common_1.isSafeId)(input.companyId))
        throw new types_1.SaathiError("invalid-argument", "Pick a shop.");
    const plan = (0, common_1.parsePlan)(input.planId);
    if (!plan)
        throw new types_1.SaathiError("invalid-argument", "Pick a plan.");
    const base = (0, dates_1.round2)((0, common_1.num)(input.amount));
    if (base <= 0)
        throw new types_1.SaathiError("invalid-argument", "Enter the amount paid, before GST.");
    const note = (0, common_1.str)(input.note, 300);
    const ref = db.doc(`companies/${input.companyId}`);
    const saleId = `adm_${input.companyId}_${now.getTime()}`;
    const name = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists)
            throw new types_1.SaathiError("not-found", "Shop not found.");
        const co = snap.data();
        const cur = (0, dates_1.asDate)(co.expiryDate);
        const from = cur && cur > now ? cur : now;
        const expiry = (0, dates_1.addMonths)(from, types_1.TERM_MONTHS[plan.term]);
        tx.set(ref, {
            pack: plan.planId,
            planTerm: plan.term,
            expiryDate: expiry,
            validity: "active",
            isTrial: false,
            hasPaid: true,
            paidAt: now,
        }, { merge: true });
        return (0, common_1.str)(co.name) || "Shop";
    });
    const sale = {
        companyId: String(input.companyId),
        companyName: name,
        kind: "new",
        planId: plan.planId,
        term: plan.term,
        addon: null,
        addonPack: null,
        base,
        paidAt: now,
        source: "admin",
        orderId: null,
        upgradeCredit: 0,
        fromPlan: null,
        fromTerm: null,
        payer: null,
        createdAt: now,
        createdBy: c.uid,
        processedAt: null,
    };
    await recordSale(deps, saleId, { ...sale, ...(note ? { note } : {}) });
    return { saleId, ...(await processSale(deps, saleId)) };
}
exports.adminMarkPaid = adminMarkPaid;
/** WhatsApp on the shop's own number: the packs super admin can record. */
const WHATSAPP_PACKS = ["official_10k", "official_25k", "official_50k"];
/** Super admin records a paid add-on (inventory setup, design, WhatsApp on own number) for a shop. */
async function adminRecordAddon(deps, c, input) {
    var _a;
    (0, common_1.requireAdmin)(c);
    const now = deps.now();
    if (!(0, common_1.isSafeId)(input.companyId))
        throw new types_1.SaathiError("invalid-argument", "Pick a shop.");
    const addon = input.addon === "inventory" || input.addon === "design" || input.addon === "whatsapp_official" ?
        input.addon :
        null;
    if (!addon)
        throw new types_1.SaathiError("invalid-argument", "Pick the add-on.");
    const addonPack = addon === "whatsapp_official" ? (0, common_1.str)(input.addonPack) : null;
    if (addon === "whatsapp_official" && !WHATSAPP_PACKS.includes(addonPack || "")) {
        throw new types_1.SaathiError("invalid-argument", "Pick the WhatsApp pack.");
    }
    const base = (0, dates_1.round2)((0, common_1.num)(input.amount));
    if (base <= 0)
        throw new types_1.SaathiError("invalid-argument", "Enter the amount paid, before GST.");
    const co = await deps.db.doc(`companies/${input.companyId}`).get();
    if (!co.exists)
        throw new types_1.SaathiError("not-found", "Shop not found.");
    const saleId = `addon_${input.companyId}_${now.getTime()}`;
    await recordSale(deps, saleId, {
        companyId: String(input.companyId),
        companyName: (0, common_1.str)((_a = co.data()) === null || _a === void 0 ? void 0 : _a.name) || "Shop",
        kind: "addon",
        planId: null,
        term: "1y",
        addon,
        addonPack,
        base,
        paidAt: now,
        source: "admin",
        orderId: null,
        upgradeCredit: 0,
        fromPlan: null,
        fromTerm: null,
        payer: null,
        createdAt: now,
        createdBy: c.uid,
        processedAt: null,
    });
    return { saleId, ...(await processSale(deps, saleId)) };
}
exports.adminRecordAddon = adminRecordAddon;
//# sourceMappingURL=ledger.js.map