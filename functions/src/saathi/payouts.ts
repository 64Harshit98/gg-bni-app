// Payouts. A partner withdraws (minimum 500, KYC checked, payout details in their own
// name); Sellar pays every Friday by bank or UPI and records the UTR. Available money
// over 1 lakh is sent without asking. GST-registered partners upload a tax invoice and
// are paid 18% GST on top; super admin can later mark that GST not claimable, which
// takes it back from the next payouts.
import {Caller, Deps, isSafeId, readPartner, requireAdmin, str, Tx} from "./common";
import {configAt} from "./config";
import {istMonth, round2} from "./dates";
import {refreshBalances} from "./ledger";
import {LedgerLine, Payout, PayoutStatus, SaathiError} from "./types";

const OPEN: PayoutStatus[] = ["awaiting_invoice", "requested", "in_batch"];
const UPI_RE = /^[\w.-]{2,}@[a-zA-Z][\w.-]*$/;
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;

export type PayoutMethod = Payout["method"];

export function parsePayoutDetails(input: Record<string, unknown>): PayoutMethod {
    const holder = str(input.holder, 80);
    if (holder.length < 3) {
        throw new SaathiError(
            "invalid-argument",
            "Enter the account holder's name, as on your PAN.",
            {field: "holder"},
        );
    }
    if (input.type === "bank") {
        const account = str(input.account, 30).replace(/\s/g, "");
        const ifsc = str(input.ifsc, 11).toUpperCase();
        if (!/^\d{9,18}$/.test(account)) {
            throw new SaathiError(
                "invalid-argument",
                "Account numbers have 9 to 18 digits.",
                {field: "account"},
            );
        }
        if (!IFSC_RE.test(ifsc)) {
            throw new SaathiError(
                "invalid-argument",
                "IFSC looks like SBIN0001234.",
                {field: "ifsc"},
            );
        }
        return {type: "bank", upiId: null, account, ifsc, holder};
    }
    const upiId = str(input.upiId, 80);
    if (!UPI_RE.test(upiId)) {
        throw new SaathiError(
            "invalid-argument",
            "A UPI ID looks like name@okhdfcbank.",
            {field: "upiId"},
        );
    }
    return {type: "upi", upiId, account: null, ifsc: null, holder};
}

/** Saved in agents/{uid}/private/payout, which only the partner and Sellar admins can read. */
export async function updatePayoutDetails(deps: Deps, uid: string, input: Record<string, unknown>) {
    const method = parsePayoutDetails(input);
    const p = await readPartner(deps.db, uid);
    if (!p) throw new SaathiError("not-found", "Partner not found.");
    await deps.db.doc(`agents/${uid}/private/payout`).set({...method, updatedAt: deps.now()});
    // The public record only says how they're paid, for the dashboard.
    await deps.db.doc(`agents/${uid}`).set(
        {
            payoutMethod: method.type === "upi" ? `UPI ${method.upiId}` : `Bank ●●●●${method.account!.slice(-4)}`,
            upiId: method.upiId || "",
        },
        {merge: true},
    );
    return {saved: true};
}

async function createPayout(deps: Deps, tx: Tx, agentId: string, auto: boolean) {
    const {db} = deps;
    const now = deps.now();
    const cfg = await configAt(db, now);
    const p = await readPartner(db, agentId, tx);
    if (!p) throw new SaathiError("not-found", "Partner not found.");
    if (p.kycStatus !== "verified") {
        throw new SaathiError(
            "failed-precondition",
            "Sellar has to check your KYC before your first payout. Upload it in Account.",
        );
    }
    const methodSnap = await tx.get(db.doc(`agents/${agentId}/private/payout`));
    if (!methodSnap.exists) {
        throw new SaathiError(
            "failed-precondition",
            "Add your bank or UPI details in Account first.",
        );
    }
    const open = (await tx.get(db.collection("saathiPayouts").where("agentId", "==", agentId))).docs.filter((d) =>
        OPEN.includes((d.data() as Payout).status),
    );
    if (open.length) throw new SaathiError("already-exists", "You already have a payout on its way.");
    const lines = (await tx.get(db.collection("saathiLedger").where(
        "agentId",
        "==",
        agentId,
    ).where("status", "==", "available"))).docs;
    const gross = round2(lines.reduce((s, d) => s + (d.data() as LedgerLine).amount, 0));
    if (gross < cfg.payout.min) {
        throw new SaathiError("failed-precondition", `You can withdraw once you have ₹${cfg.payout.min} available.`);
    }
    const gst = p.gstRegistered ? round2(gross * cfg.gstRate) : 0;
    const tds = cfg.tds.enabled ? round2(gross * cfg.tds.rate) : 0;
    const m = methodSnap.data() as PayoutMethod;
    const ref = db.collection("saathiPayouts").doc();
    const payout: Payout = {
        agentId,
        agentName: p.name,
        lineIds: lines.map((d) => d.id),
        gross,
        gst,
        tds,
        net: round2(gross + gst - tds),
        method: {
            type: m.type,
            upiId: m.upiId ?? null,
            account: m.account ?? null,
            ifsc: m.ifsc ?? null,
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
    for (const d of lines) tx.update(d.ref, {status: "processing", payoutId: ref.id, updatedAt: now});
    return {payoutId: ref.id, gross, gst, tds, net: payout.net, status: payout.status};
}

export async function requestWithdrawal(deps: Deps, uid: string) {
    const out = await deps.db.runTransaction((tx) => createPayout(deps, tx, uid, false));
    await refreshBalances(deps, uid);
    return out;
}

/** The partner's tax invoice for a GST payout, uploaded to partnerInvoices/{uid}/… first. */
export async function attachGstInvoice(deps: Deps, uid: string, input: Record<string, unknown>) {
    const {db} = deps;
    if (!isSafeId(input.payoutId)) throw new SaathiError("invalid-argument", "Pick the payout.");
    const path = str(input.path, 300);
    if (!path.startsWith(`partnerInvoices/${uid}/`)) {
        throw new SaathiError(
            "invalid-argument",
            "Upload the invoice again.",
        );
    }
    const ref = db.doc(`saathiPayouts/${input.payoutId}`);
    return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const p = snap.data() as Payout | undefined;
        if (!p || p.agentId !== uid) throw new SaathiError("not-found", "Payout not found.");
        if (p.status !== "awaiting_invoice") {
            throw new SaathiError(
                "failed-precondition",
                "This payout doesn't need an invoice.",
            );
        }
        tx.update(ref, {invoiceFile: path, status: "requested"});
        return {status: "requested"};
    });
}

/** Friday: every requested payout goes into one batch; returns the rows for the bank file. */
export async function buildBatch(deps: Deps, c: Caller) {
    requireAdmin(c);
    const {db} = deps;
    const now = deps.now();
    const ready = (await db.collection("saathiPayouts").where("status", "==", "requested").get()).docs;
    if (!ready.length) return {batchId: null, rows: [], total: 0};
    const ist = new Date(now.getTime() + 330 * 60_000).toISOString();
    const batchId = `B${ist.slice(0, 10).replace(/-/g, "")}-${ist.slice(11, 16).replace(":", "")}`;
    const rows = ready.map((d) => {
        const p = d.data() as Payout;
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
    for (const d of ready) batch.update(d.ref, {status: "in_batch", batchId});
    batch.set(db.doc(`saathiPayoutBatches/${batchId}`), {
        createdAt: now,
        createdBy: c.uid,
        count: rows.length,
        total: round2(rows.reduce((s, r) => s + r.net, 0)),
        rows,
    });
    await batch.commit();
    return {batchId, rows, total: round2(rows.reduce((s, r) => s + r.net, 0))};
}

export async function markPayoutPaid(deps: Deps, c: Caller, input: Record<string, unknown>) {
    requireAdmin(c);
    const {db} = deps;
    const now = deps.now();
    if (!isSafeId(input.payoutId)) throw new SaathiError("invalid-argument", "Pick the payout.");
    const utr = str(input.utr, 40).toUpperCase();
    if (utr.length < 6) {
        throw new SaathiError(
            "invalid-argument",
            "Enter the UTR or reference number from the bank.",
            {field: "utr"},
        );
    }
    const ref = db.doc(`saathiPayouts/${input.payoutId}`);
    const agentId = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const p = snap.data() as Payout | undefined;
        if (!p) throw new SaathiError("not-found", "Payout not found.");
        if (p.status !== "requested" && p.status !== "in_batch") {
            throw new SaathiError(
                "failed-precondition",
                p.status === "paid" ? "This payout is already marked paid." : "This payout isn't ready to pay.",
            );
        }
        const lines = await Promise.all(p.lineIds.map((id) => tx.get(db.doc(`saathiLedger/${id}`))));
        tx.update(ref, {status: "paid", utr, paidAt: now, paidBy: c.uid});
        for (const l of lines) {
            if (l.exists) tx.update(l.ref, {status: "paid", updatedAt: now, paidMonth: istMonth(now)});
        }
        tx.set(db.doc(`agents/${p.agentId}`), {lastPayoutAt: now}, {merge: true});
        return p.agentId;
    });
    await refreshBalances(deps, agentId);
    return {paid: true};
}

export async function rejectPayout(deps: Deps, c: Caller, input: Record<string, unknown>) {
    requireAdmin(c);
    const {db} = deps;
    const now = deps.now();
    if (!isSafeId(input.payoutId)) throw new SaathiError("invalid-argument", "Pick the payout.");
    const reason = str(input.reason, 300);
    if (reason.length < 3) {
        throw new SaathiError(
            "invalid-argument",
            "Write why, so the partner can fix it.",
            {field: "reason"},
        );
    }
    const ref = db.doc(`saathiPayouts/${input.payoutId}`);
    const agentId = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const p = snap.data() as Payout | undefined;
        if (!p) throw new SaathiError("not-found", "Payout not found.");
        if (!OPEN.includes(p.status)) {
            throw new SaathiError(
                "failed-precondition",
                "Only a payout that isn't paid yet can be sent back.",
            );
        }
        const lines = await Promise.all(p.lineIds.map((id) => tx.get(db.doc(`saathiLedger/${id}`))));
        tx.update(ref, {status: "rejected", note: reason, rejectedAt: now, rejectedBy: c.uid});
        for (const l of lines) if (l.exists) tx.update(l.ref, {status: "available", payoutId: null, updatedAt: now});
        return p.agentId;
    });
    await refreshBalances(deps, agentId);
    return {rejected: true};
}

/** The partner's GST on a paid payout can't be claimed: it comes off his next payouts. */
export async function markGstNotClaimable(deps: Deps, c: Caller, input: Record<string, unknown>) {
    requireAdmin(c);
    const {db} = deps;
    const now = deps.now();
    if (!isSafeId(input.payoutId)) throw new SaathiError("invalid-argument", "Pick the payout.");
    const ref = db.doc(`saathiPayouts/${input.payoutId}`);
    const agentId = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const p = snap.data() as Payout | undefined;
        if (!p) throw new SaathiError("not-found", "Payout not found.");
        if (p.status !== "paid" || p.gst <= 0) {
            throw new SaathiError(
                "failed-precondition",
                "Only a paid payout with GST can be marked.",
            );
        }
        if (!p.gstClaimable) throw new SaathiError("failed-precondition", "Already marked not claimable.");
        tx.update(ref, {gstClaimable: false, gstMarkedAt: now, gstMarkedBy: c.uid});
        const line: LedgerLine = {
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
            month: istMonth(now),
            note: `GST on payout ${snap.id} couldn't be claimed`,
            createdAt: now,
            updatedAt: now,
        };
        tx.set(db.doc(`saathiLedger/gst_${snap.id}`), line);
        return p.agentId;
    });
    await refreshBalances(deps, agentId);
    return {marked: true};
}

/** Friday job: partners with more than 1 lakh available are paid without asking. */
export async function autoPayouts(deps: Deps) {
    const {db} = deps;
    const cfg = await configAt(db, deps.now());
    const rich = (await db.collection("agents").where("balances.available", ">=", cfg.payout.autoAbove).get()).docs;
    let made = 0;
    const skipped: string[] = [];
    for (const a of rich) {
        try {
            await db.runTransaction((tx) => createPayout(deps, tx, a.id, true));
            await refreshBalances(deps, a.id);
            made++;
        } catch (e) {
            skipped.push(`${a.id}: ${(e as Error).message}`);
        }
    }
    return {made, skipped};
}
