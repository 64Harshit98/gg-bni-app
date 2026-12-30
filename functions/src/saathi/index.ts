// Sellar Saathi money: Cloud Functions entry points.
// Exported from functions/lib/index.js with one require line, like the CRM.
import * as admin from "firebase-admin";
import {CallableRequest, HttpsError, onCall} from "firebase-functions/v2/https";
import {onSchedule} from "firebase-functions/v2/scheduler";
import {onDocumentCreated, onDocumentWritten} from "firebase-functions/v2/firestore";
import * as logger from "firebase-functions/logger";
import {Caller, Deps, isSafeId} from "./common";
import {loadAllVersions, pickVersion, withDefaults} from "./config";
import {daily, monthly} from "./jobs";
import * as ledger from "./ledger";
import {migrate} from "./migrate";
import * as partners from "./partners";
import * as payouts from "./payouts";
import {autoPayouts} from "./payouts";
import {pricesNow, upgradeQuoteFor} from "./quotes";
import * as shops from "./shops";
import {SaathiConfig, SaathiError} from "./types";

if (!admin.apps.length) admin.initializeApp();
const db = admin.firestore();
const deps: Deps = {db, now: () => new Date()};

// Keep in step with SUPER_ADMIN_UIDS in functions/lib/index.js and src/constants/superAdmin.ts.
const SUPER_ADMIN_UIDS = [
    "6vwZ1HRqX7VSnh5KP4JW0TKeuZm2",
    "1AKioGfop8PmHhry6uXOz8Rw6qT2",
];

const authPort: partners.AuthPort = {
    createUser: async (
        email,
        password,
        name,
    ) => (await admin.auth().createUser({email, password, displayName: name})).uid,
    setClaims: async (uid, claims) => admin.auth().setCustomUserClaims(uid, claims),
    deleteUser: async (uid) => admin.auth().deleteUser(uid),
};

async function callerOf(req: CallableRequest): Promise<Caller> {
    if (!req.auth) throw new HttpsError("unauthenticated", "Please log in again.");
    const {uid, token} = req.auth;
    const name = (token.name as string) || (token.email as string) || "Sellar";
    if (SUPER_ADMIN_UIDS.includes(uid)) return {uid, name, admin: true};
    if (token.sellarRole === "admin") {
        const s = await db.doc(`sellarStaff/${uid}`).get();
        if (s.exists && s.data()?.active !== false) return {uid, name: (s.data()?.name as string) || name, admin: true};
    }
    return {uid, name, admin: false};
}

function fail(e: unknown): never {
    if (e instanceof SaathiError) throw new HttpsError(e.code, e.message, e.details);
    if (e instanceof HttpsError) throw e;
    logger.error("saathi call failed", e);
    throw new HttpsError("internal", "Something went wrong. Try again.");
}

type Opts = {timeoutSeconds?: number; memory?: "256MiB" | "512MiB" | "1GiB"};

/** Signed-in callers; `fn` gets who they are. */
function call<T>(fn: (c: Caller, d: Record<string, unknown>, req: CallableRequest) => Promise<T>, opts: Opts = {}) {
    return onCall({region: "us-central1", ...opts}, async (req) => {
        const c = await callerOf(req);
        try {
            return await fn(c, (req.data || {}) as Record<string, unknown>, req);
        } catch (e) {
            fail(e);
        }
    });
}

/** No login needed (sign-up forms). */
function open<T>(fn: (d: Record<string, unknown>) => Promise<T>) {
    return onCall({region: "us-central1"}, async (req) => {
        try {
            return await fn((req.data || {}) as Record<string, unknown>);
        } catch (e) {
            fail(e);
        }
    });
}

/** Partner-only calls: the caller must have a partner record. */
function partnerCall<T>(fn: (uid: string, d: Record<string, unknown>) => Promise<T>) {
    return call(async (c, d) => {
        const a = await db.doc(`agents/${c.uid}`).get();
        if (!a.exists) throw new HttpsError("permission-denied", "Only Sellar partners can do this.");
        return fn(c.uid, d);
    });
}

function shopOf(req: CallableRequest): string {
    const companyId = req.auth?.token.companyId as string | undefined;
    if (!isSafeId(companyId)) throw new HttpsError("permission-denied", "Log in to your shop first.");
    return companyId;
}

// ─── Public ───
export const saathiRegisterPartner = open((d) => partners.registerPartner({...deps, auth: authPort}, d));
export const saathiLookupPartnerCode = open((d) => partners.lookupPartnerCode(deps, d));
/** Shop sign-up: what a typed code means for this phone number. */
export const saathiPreviewCode = open((d) => shops.previewCode(deps, d));

// ─── Partners ───
export const saathiRequestWithdrawal = partnerCall((uid) => payouts.requestWithdrawal(deps, uid));
export const saathiUpdatePayoutDetails = partnerCall((uid, d) => payouts.updatePayoutDetails(deps, uid, d));
export const saathiAttachGstInvoice = partnerCall((uid, d) => payouts.attachGstInvoice(deps, uid, d));
export const saathiSubmitKyc = partnerCall((uid, d) => partners.submitKyc(deps, uid, d));
export const saathiSetGst = partnerCall((uid, d) => partners.setPartnerGst(deps, uid, d));
/** An unpaid shop whose days to pay are over goes to Sellar; the partner earns a flat amount if Sellar sells it. */
export const saathiHandOverShop = partnerCall((uid, d) => shops.handOverShop(deps, uid, d));

// ─── Shops ───
export const saathiUpgradeQuote = call(async (_c, d, req) => {
    const q = await upgradeQuoteFor(deps, shopOf(req), {planId: d.planId, term: d.term});
    return {...q, startAt: q.startAt.toISOString(), endAt: q.endAt.toISOString()};
});
/** Plan prices before GST (1 and 3 years) for the plans page, and the next price change. */
export const saathiPrices = call(() => pricesNow(db));
export const saathiApplyPaymentCode = call(async (
    c,
    d,
    req,
) => shops.applyPaymentCode(deps, shopOf(req), d.code, c.uid));

// ─── Super admin ───
export const saathiVerifyKyc = call((c, d) => partners.verifyKyc(deps, c, d));
export const saathiUpdatePartner = call((c, d) => partners.adminUpdatePartner(deps, c, d));
export const saathiChangeShopOwner = call((c, d) => shops.changeShopOwner(deps, c, d));
export const saathiSetOfferShop = call((c, d) => shops.setOfferShop(deps, c, d));
export const saathiMarkPaid = call((c, d) => ledger.adminMarkPaid(deps, c, d));
export const saathiRecordAddon = call((c, d) => ledger.adminRecordAddon(deps, c, d));
export const saathiReverseSale = call((c, d) => ledger.reverseSale(deps, c, d));
export const saathiBuildBatch = call((c) => payouts.buildBatch(deps, c));
export const saathiMarkPayoutPaid = call((c, d) => payouts.markPayoutPaid(deps, c, d));
export const saathiRejectPayout = call((c, d) => payouts.rejectPayout(deps, c, d));
export const saathiGstNotClaimable = call((c, d) => payouts.markGstNotClaimable(deps, c, d));
export const saathiMigrate = call((c, d) => migrate(deps, c, d), {timeoutSeconds: 540, memory: "1GiB"});

/** Every rule version, built-in and saved, with the one in force now. */
export const saathiGetConfig = call(async (c) => {
    if (!c.admin) throw new HttpsError("permission-denied", "Only Sellar admins can see the rules.");
    const all = await loadAllVersions(db);
    const live = pickVersion(all, new Date());
    return {versions: all.sort((a, b) => a.version - b.version), live: live.version};
});

/** Saves a new rule version. It applies to sales paid from effectiveFrom; older sales keep theirs. */
export const saathiSaveConfig = call(async (c, d) => {
    if (!c.admin) throw new HttpsError("permission-denied", "Only Sellar admins can change the rules.");
    const all = await loadAllVersions(db);
    const now = new Date();
    const from = d.effectiveFrom ? new Date(String(d.effectiveFrom)) : now;
    if (Number.isNaN(from.getTime())) throw new HttpsError("invalid-argument", "Pick when the new rules start.");
    if (from.getTime() < now.getTime() - 60_000) {
        throw new HttpsError(
            "invalid-argument",
            "New rules can't start in the past: sales already made keep their rules.",
        );
    }
    const base = pickVersion(all, from);
    const patch = (d.config || {}) as Partial<SaathiConfig>;
    const next = withDefaults(
        {...patch, version: Math.max(...all.map((x) => x.version)) + 1, effectiveFrom: from.toISOString()},
        base,
    );
    const bad = Object.entries(next.prices["1y"]).concat(Object.entries(next.prices["3y"])).find(([, v]) => !(v > 0));
    if (bad) throw new HttpsError("invalid-argument", `Price for ${bad[0]} must be more than 0.`);
    if (!(next.line.agent > 0) || !(next.split.main > 0 && next.split.main <= 1)) {
        throw new HttpsError("invalid-argument", "Check the line and the split.");
    }
    await db.doc(`saathiConfig/v${next.version}`).set({...next, savedBy: c.uid, savedByName: c.name, savedAt: now});
    return {version: next.version, effectiveFrom: next.effectiveFrom};
});

/** Super admin can run a job now (for checks on staging). */
export const saathiRunJob = call(async (c, d) => {
    if (!c.admin) throw new HttpsError("permission-denied", "Only Sellar admins can run jobs.");
    if (d.job === "daily") return daily(deps);
    if (d.job === "monthly") return monthly(deps);
    if (d.job === "friday") return autoPayouts(deps);
    if (d.job === "process" && isSafeId(d.saleId)) return ledger.processSale(deps, String(d.saleId));
    if (d.job === "assignOwner" && isSafeId(d.companyId)) return shops.assignShopOwner(deps, String(d.companyId));
    throw new HttpsError("invalid-argument", "Unknown job.");
}, {timeoutSeconds: 540, memory: "512MiB"});

// ─── Triggers ───

/** A new shop: decide its owner and start the 30-day reservation. */
export const saathiOnCompanyCreated = onDocumentCreated(
    {document: "companies/{companyId}", region: "asia-south2"},
    async (event) => {
        try {
            const r = await shops.assignShopOwner(deps, event.params.companyId);
            logger.info("saathiOnCompanyCreated", {companyId: event.params.companyId, ...r});
        } catch (e) {
            logger.error("saathiOnCompanyCreated failed", e);
        }
    },
);

/** A payment order turned paid (ICICI webhook): record the sale. */
export const saathiOnOrderPaid = onDocumentWritten(
    {document: "paymentOrders/{orderId}", region: "asia-south2"},
    async (event) => {
        const before = event.data?.before?.data();
        const after = event.data?.after?.data();
        if (!after || after.status !== "paid" || before?.status === "paid") return;
        try {
            const r = await ledger.recordOrder(deps, event.params.orderId, after);
            logger.info("saathiOnOrderPaid", {orderId: event.params.orderId, ...r});
        } catch (e) {
            logger.error("saathiOnOrderPaid failed", e);
            throw e; // let Functions retry
        }
    },
);

/** Every sale, from any source, is worked out once. */
export const saathiOnSaleCreated = onDocumentCreated(
    {document: "saathiSales/{saleId}", region: "asia-south2", retry: true},
    async (event) => {
        const r = await ledger.processSale(deps, event.params.saleId);
        logger.info("saathiOnSaleCreated", {saleId: event.params.saleId, ...r});
    },
);

// ─── Schedules (India time) ───
export const saathiDaily = onSchedule(
    {schedule: "45 0 * * *", timeZone: "Asia/Kolkata", region: "us-central1", timeoutSeconds: 540},
    async () => {
        logger.info("saathiDaily", await daily(deps));
    },
);
export const saathiFriday = onSchedule(
    {schedule: "0 10 * * 5", timeZone: "Asia/Kolkata", region: "us-central1", timeoutSeconds: 540},
    async () => {
        logger.info("saathiFriday", await autoPayouts(deps));
    },
);
export const saathiMonthly = onSchedule(
    {schedule: "0 1 1 * *", timeZone: "Asia/Kolkata", region: "us-central1", timeoutSeconds: 540},
    async () => {
        logger.info("saathiMonthly", await monthly(deps));
    },
);
