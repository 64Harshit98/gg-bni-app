"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.autoPayouts = exports.markGstNotClaimable = exports.rejectPayout = exports.markPayoutPaid = exports.buildBatch = exports.attachGstInvoice = exports.requestWithdrawal = exports.updatePayoutDetails = exports.parsePayoutDetails = void 0;
// Payouts. A partner withdraws (minimum 500, KYC checked, payout details in their own
// name); Sellar pays every Friday by bank or UPI and records the UTR. Available money
// over 1 lakh is sent without asking. GST-registered partners upload a tax invoice and
// are paid 18% GST on top; super admin can later mark that GST not claimable, which
// takes it back from the next payouts.
const common_1 = require("./common");
const config_1 = require("./config");
const dates_1 = require("./dates");
const ledger_1 = require("./ledger");
const types_1 = require("./types");
const OPEN = ["awaiting_invoice", "requested", "in_batch"];
const UPI_RE = /^[\w.-]{2,}@[a-zA-Z][\w.-]*$/;
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
function parsePayoutDetails(input) {
    const holder = (0, common_1.str)(input.holder, 80);
    if (holder.length < 3) {
        throw new types_1.SaathiError("invalid-argument", "Enter the account holder's name, as on your PAN.", { field: "holder" });
    }
    if (input.type === "bank") {
        const account = (0, common_1.str)(input.account, 30).replace(/\s/g, "");
        const ifsc = (0, common_1.str)(input.ifsc, 11).toUpperCase();
        if (!/^\d{9,18}$/.test(account)) {
            throw new types_1.SaathiError("invalid-argument", "Account numbers have 9 to 18 digits.", { field: "account" });
        }
        if (!IFSC_RE.test(ifsc)) {
            throw new types_1.SaathiError("invalid-argument", "IFSC looks like SBIN0001234.", { field: "ifsc" });
        }
        return { type: "bank", upiId: null, account, ifsc, holder };
    }
    const upiId = (0, common_1.str)(input.upiId, 80);
    if (!UPI_RE.test(upiId)) {
        throw new types_1.SaathiError("invalid-argument", "A UPI ID looks like name@okhdfcbank.", { field: "upiId" });
    }
    return { type: "upi", upiId, account: null, ifsc: null, holder };
}
exports.parsePayoutDetails = parsePayoutDetails;
/** Saved in agents/{uid}/private/payout, which only the partner and Sellar admins can read. */
async function updatePayoutDetails(deps, uid, input) {
    const method = parsePayoutDetails(input);
    const p = await (0, common_1.readPartner)(deps.db, uid);
    if (!p)
        throw new types_1.SaathiError("not-found", "Partner not found.");
    await deps.db.doc(`agents/${uid}/private/payout`).set({ ...method, updatedAt: deps.now() });
    // The public record only says how they're paid, for the dashboard.
    await deps.db.doc(`agents/${uid}`).set({
        payoutMethod: method.type === "upi" ? `UPI ${method.upiId}` : `Bank ●●●●${method.account.slice(-4)}`,
        upiId: method.upiId || "",
    }, { merge: true });
    return { saved: true };
}
exports.updatePayoutDetails = updatePayoutDetails;
async function createPayout(deps, tx, agentId, auto) {
    var _a, _b, _c;
    const { db } = deps;
    const now = deps.now();
    const cfg = await (0, config_1.configAt)(db, now);
    const p = await (0, common_1.readPartner)(db, agentId, tx);
    if (!p)
        throw new types_1.SaathiError("not-found", "Partner not found.");
    if (p.kycStatus !== "verified") {
        throw new types_1.SaathiError("failed-precondition", "Sellar has to check your KYC before your first payout. Upload it in Account.");
    }
    const methodSnap = await tx.get(db.doc(`agents/${agentId}/private/payout`));
    if (!methodSnap.exists) {
        throw new types_1.SaathiError("failed-precondition", "Add your bank or UPI details in Account first.");
    }
    const open = (await tx.get(db.collection("saathiPayouts").where("agentId", "==", agentId))).docs.filter((d) => OPEN.includes(d.data().status));
    if (open.length)
        throw new types_1.SaathiError("already-exists", "You already have a payout on its way.");
    const lines = (await tx.get(db.collection("saathiLedger").where("agentId", "==", agentId).where("status", "==", "available"))).docs;
    const gross = (0, dates_1.round2)(lines.reduce((s, d) => s + d.data().amount, 0));
    if (gross < cfg.payout.min) {
        throw new types_1.SaathiError("failed-precondition", `You can withdraw once you have ₹${cfg.payout.min} available.`);
    }
    const gst = p.gstRegistered ? (0, dates_1.round2)(gross * cfg.gstRate) : 0;
    const tds = cfg.tds.enabled ? (0, dates_1.round2)(gross * cfg.tds.rate) : 0;
    const m = methodSnap.data();
    const ref = db.collection("saathiPayouts").doc();
    const payout = {
        agentId,
        agentName: p.name,
        lineIds: lines.map((d) => d.id),
        gross,
        gst,
        tds,
        net: (0, dates_1.round2)(gross + gst - tds),
        method: {
            type: m.type,
            upiId: (_a = m.upiId) !== null && _a !== void 0 ? _a : null,
            account: (_b = m.account) !== null && _b !== void 0 ? _b : null,
            ifsc: (_c = m.ifsc) !== null && _c !== void 0 ? _c : null,
            holder: m.holder,
        },
        invoiceFile: null,
        gstClaimable: true,
        status: gst > 0 ? "awaiting_invoice" : "requested",
        auto,
        batchId: null,
        utr: null,
        note: "",
        requestedAt: now,
        paidAt: null,
    };
    tx.set(ref, payout);
    for (const d of lines)
        tx.update(d.ref, { status: "processing", payoutId: ref.id, updatedAt: now });
    return { payoutId: ref.id, gross, gst, tds, net: payout.net, status: payout.status };
}
async function requestWithdrawal(deps, uid) {
    const out = await deps.db.runTransaction((tx) => createPayout(deps, tx, uid, false));
    await (0, ledger_1.refreshBalances)(deps, uid);
    return out;
}
exports.requestWithdrawal = requestWithdrawal;
/** The partner's tax invoice for a GST payout, uploaded to partnerInvoices/{uid}/… first. */
async function attachGstInvoice(deps, uid, input) {
    const { db } = deps;
    if (!(0, common_1.isSafeId)(input.payoutId))
        throw new types_1.SaathiError("invalid-argument", "Pick the payout.");
    const path = (0, common_1.str)(input.path, 300);
    if (!path.startsWith(`partnerInvoices/${uid}/`)) {
        throw new types_1.SaathiError("invalid-argument", "Upload the invoice again.");
    }
    const ref = db.doc(`saathiPayouts/${input.payoutId}`);
    return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const p = snap.data();
        if (!p || p.agentId !== uid)
            throw new types_1.SaathiError("not-found", "Payout not found.");
        if (p.status !== "awaiting_invoice") {
            throw new types_1.SaathiError("failed-precondition", "This payout doesn't need an invoice.");
        }
        tx.update(ref, { invoiceFile: path, status: "requested" });
        return { status: "requested" };
    });
}
exports.attachGstInvoice = attachGstInvoice;
/** Friday: every requested payout goes into one batch; returns the rows for the bank file. */
async function buildBatch(deps, c) {
    (0, common_1.requireAdmin)(c);
    const { db } = deps;
    const now = deps.now();
    const ready = (await db.collection("saathiPayouts").where("status", "==", "requested").get()).docs;
    if (!ready.length)
        return { batchId: null, rows: [], total: 0 };
    const ist = new Date(now.getTime() + 330 * 60000).toISOString();
    const batchId = `B${ist.slice(0, 10).replace(/-/g, "")}-${ist.slice(11, 16).replace(":", "")}`;
    const rows = ready.map((d) => {
        const p = d.data();
        return {
            payoutId: d.id,
            partner: p.agentName,
            holder: p.method.holder,
            method: p.method.type,
            upiId: p.method.upiId || "",
            account: p.method.account || "",
            ifsc: p.method.ifsc || "",
            gross: p.gross,
            gst: p.gst,
            tds: p.tds,
            net: p.net,
        };
    });
    const batch = db.batch();
    for (const d of ready)
        batch.update(d.ref, { status: "in_batch", batchId });
    batch.set(db.doc(`saathiPayoutBatches/${batchId}`), {
        createdAt: now,
        createdBy: c.uid,
        count: rows.length,
        total: (0, dates_1.round2)(rows.reduce((s, r) => s + r.net, 0)),
        rows,
    });
    await batch.commit();
    return { batchId, rows, total: (0, dates_1.round2)(rows.reduce((s, r) => s + r.net, 0)) };
}
exports.buildBatch = buildBatch;
async function markPayoutPaid(deps, c, input) {
    (0, common_1.requireAdmin)(c);
    const { db } = deps;
    const now = deps.now();
    if (!(0, common_1.isSafeId)(input.payoutId))
        throw new types_1.SaathiError("invalid-argument", "Pick the payout.");
    const utr = (0, common_1.str)(input.utr, 40).toUpperCase();
    if (utr.length < 6) {
        throw new types_1.SaathiError("invalid-argument", "Enter the UTR or reference number from the bank.", { field: "utr" });
    }
    const ref = db.doc(`saathiPayouts/${input.payoutId}`);
    const agentId = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const p = snap.data();
        if (!p)
            throw new types_1.SaathiError("not-found", "Payout not found.");
        if (p.status !== "requested" && p.status !== "in_batch") {
            throw new types_1.SaathiError("failed-precondition", p.status === "paid" ? "This payout is already marked paid." : "This payout isn't ready to pay.");
        }
        const lines = await Promise.all(p.lineIds.map((id) => tx.get(db.doc(`saathiLedger/${id}`))));
        tx.update(ref, { status: "paid", utr, paidAt: now, paidBy: c.uid });
        for (const l of lines) {
            if (l.exists)
                tx.update(l.ref, { status: "paid", updatedAt: now, paidMonth: (0, dates_1.istMonth)(now) });
        }
        tx.set(db.doc(`agents/${p.agentId}`), { lastPayoutAt: now }, { merge: true });
        return p.agentId;
    });
    await (0, ledger_1.refreshBalances)(deps, agentId);
    return { paid: true };
}
exports.markPayoutPaid = markPayoutPaid;
async function rejectPayout(deps, c, input) {
    (0, common_1.requireAdmin)(c);
    const { db } = deps;
    const now = deps.now();
    if (!(0, common_1.isSafeId)(input.payoutId))
        throw new types_1.SaathiError("invalid-argument", "Pick the payout.");
    const reason = (0, common_1.str)(input.reason, 300);
    if (reason.length < 3) {
        throw new types_1.SaathiError("invalid-argument", "Write why, so the partner can fix it.", { field: "reason" });
    }
    const ref = db.doc(`saathiPayouts/${input.payoutId}`);
    const agentId = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const p = snap.data();
        if (!p)
            throw new types_1.SaathiError("not-found", "Payout not found.");
        if (!OPEN.includes(p.status)) {
            throw new types_1.SaathiError("failed-precondition", "Only a payout that isn't paid yet can be sent back.");
        }
        const lines = await Promise.all(p.lineIds.map((id) => tx.get(db.doc(`saathiLedger/${id}`))));
        tx.update(ref, { status: "rejected", note: reason, rejectedAt: now, rejectedBy: c.uid });
        for (const l of lines)
            if (l.exists)
                tx.update(l.ref, { status: "available", payoutId: null, updatedAt: now });
        return p.agentId;
    });
    await (0, ledger_1.refreshBalances)(deps, agentId);
    return { rejected: true };
}
exports.rejectPayout = rejectPayout;
/** The partner's GST on a paid payout can't be claimed: it comes off his next payouts. */
async function markGstNotClaimable(deps, c, input) {
    (0, common_1.requireAdmin)(c);
    const { db } = deps;
    const now = deps.now();
    if (!(0, common_1.isSafeId)(input.payoutId))
        throw new types_1.SaathiError("invalid-argument", "Pick the payout.");
    const ref = db.doc(`saathiPayouts/${input.payoutId}`);
    const agentId = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const p = snap.data();
        if (!p)
            throw new types_1.SaathiError("not-found", "Payout not found.");
        if (p.status !== "paid" || p.gst <= 0) {
            throw new types_1.SaathiError("failed-precondition", "Only a paid payout with GST can be marked.");
        }
        if (!p.gstClaimable)
            throw new types_1.SaathiError("failed-precondition", "Already marked not claimable.");
        tx.update(ref, { gstClaimable: false, gstMarkedAt: now, gstMarkedBy: c.uid });
        const line = {
            agentId: p.agentId,
            companyId: null,
            companyName: "",
            saleId: null,
            plan: null,
            term: null,
            type: "gst_recovery",
            portion: "full",
            basis: p.gst,
            amount: -p.gst,
            status: "available",
            availableAt: now,
            bonusDueAt: null,
            bonusCondition: null,
            lockedAt: null,
            payoutId: null,
            ruleVersion: 0,
            chainId: null,
            month: (0, dates_1.istMonth)(now),
            note: `GST on payout ${snap.id} couldn't be claimed`,
            createdAt: now,
            updatedAt: now,
        };
        tx.set(db.doc(`saathiLedger/gst_${snap.id}`), line);
        return p.agentId;
    });
    await (0, ledger_1.refreshBalances)(deps, agentId);
    return { marked: true };
}
exports.markGstNotClaimable = markGstNotClaimable;
/** Friday job: partners with more than 1 lakh available are paid without asking. */
async function autoPayouts(deps) {
    const { db } = deps;
    const cfg = await (0, config_1.configAt)(db, deps.now());
    const rich = (await db.collection("agents").where("balances.available", ">=", cfg.payout.autoAbove).get()).docs;
    let made = 0;
    const skipped = [];
    for (const a of rich) {
        try {
            await db.runTransaction((tx) => createPayout(deps, tx, a.id, true));
            await (0, ledger_1.refreshBalances)(deps, a.id);
            made++;
        }
        catch (e) {
            skipped.push(`${a.id}: ${e.message}`);
        }
    }
    return { made, skipped };
}
exports.autoPayouts = autoPayouts;
//# sourceMappingURL=payouts.js.map