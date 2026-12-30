"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || function (mod) {
    if (mod && mod.__esModule) return mod;
    var result = {};
    if (mod != null) for (var k in mod) if (k !== "default" && Object.prototype.hasOwnProperty.call(mod, k)) __createBinding(result, mod, k);
    __setModuleDefault(result, mod);
    return result;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.saathiMonthly = exports.saathiFriday = exports.saathiDaily = exports.saathiOnSaleCreated = exports.saathiOnOrderPaid = exports.saathiOnCompanyCreated = exports.saathiRunJob = exports.saathiSaveConfig = exports.saathiGetConfig = exports.saathiMigrate = exports.saathiGstNotClaimable = exports.saathiRejectPayout = exports.saathiMarkPayoutPaid = exports.saathiBuildBatch = exports.saathiReverseSale = exports.saathiRecordAddon = exports.saathiMarkPaid = exports.saathiSetOfferShop = exports.saathiChangeShopOwner = exports.saathiUpdatePartner = exports.saathiVerifyKyc = exports.saathiApplyPaymentCode = exports.saathiPrices = exports.saathiUpgradeQuote = exports.saathiHandOverShop = exports.saathiSetGst = exports.saathiSubmitKyc = exports.saathiAttachGstInvoice = exports.saathiUpdatePayoutDetails = exports.saathiRequestWithdrawal = exports.saathiPreviewCode = exports.saathiLookupPartnerCode = exports.saathiRegisterPartner = void 0;
// Sellar Saathi money: Cloud Functions entry points.
// Exported from functions/lib/index.js with one require line, like the CRM.
const admin = __importStar(require("firebase-admin"));
const https_1 = require("firebase-functions/v2/https");
const scheduler_1 = require("firebase-functions/v2/scheduler");
const firestore_1 = require("firebase-functions/v2/firestore");
const logger = __importStar(require("firebase-functions/logger"));
const common_1 = require("./common");
const config_1 = require("./config");
const jobs_1 = require("./jobs");
const ledger = __importStar(require("./ledger"));
const migrate_1 = require("./migrate");
const partners = __importStar(require("./partners"));
const payouts = __importStar(require("./payouts"));
const payouts_1 = require("./payouts");
const quotes_1 = require("./quotes");
const shops = __importStar(require("./shops"));
const types_1 = require("./types");
if (!admin.apps.length)
    admin.initializeApp();
const db = admin.firestore();
const deps = { db, now: () => new Date() };
// Keep in step with SUPER_ADMIN_UIDS in functions/lib/index.js and src/constants/superAdmin.ts.
const SUPER_ADMIN_UIDS = [
    "6vwZ1HRqX7VSnh5KP4JW0TKeuZm2",
    "1AKioGfop8PmHhry6uXOz8Rw6qT2",
];
const authPort = {
    createUser: async (email, password, name) => (await admin.auth().createUser({ email, password, displayName: name })).uid,
    setClaims: async (uid, claims) => admin.auth().setCustomUserClaims(uid, claims),
    deleteUser: async (uid) => admin.auth().deleteUser(uid),
};
async function callerOf(req) {
    var _a, _b;
    if (!req.auth)
        throw new https_1.HttpsError("unauthenticated", "Please log in again.");
    const { uid, token } = req.auth;
    const name = token.name || token.email || "Sellar";
    if (SUPER_ADMIN_UIDS.includes(uid))
        return { uid, name, admin: true };
    if (token.sellarRole === "admin") {
        const s = await db.doc(`sellarStaff/${uid}`).get();
        if (s.exists && ((_a = s.data()) === null || _a === void 0 ? void 0 : _a.active) !== false)
            return { uid, name: ((_b = s.data()) === null || _b === void 0 ? void 0 : _b.name) || name, admin: true };
    }
    return { uid, name, admin: false };
}
function fail(e) {
    if (e instanceof types_1.SaathiError)
        throw new https_1.HttpsError(e.code, e.message, e.details);
    if (e instanceof https_1.HttpsError)
        throw e;
    logger.error("saathi call failed", e);
    throw new https_1.HttpsError("internal", "Something went wrong. Try again.");
}
/** Signed-in callers; `fn` gets who they are. */
function call(fn, opts = {}) {
    return (0, https_1.onCall)({ region: "us-central1", ...opts }, async (req) => {
        const c = await callerOf(req);
        try {
            return await fn(c, (req.data || {}), req);
        }
        catch (e) {
            fail(e);
        }
    });
}
/** No login needed (sign-up forms). */
function open(fn) {
    return (0, https_1.onCall)({ region: "us-central1" }, async (req) => {
        try {
            return await fn((req.data || {}));
        }
        catch (e) {
            fail(e);
        }
    });
}
/** Partner-only calls: the caller must have a partner record. */
function partnerCall(fn) {
    return call(async (c, d) => {
        const a = await db.doc(`agents/${c.uid}`).get();
        if (!a.exists)
            throw new https_1.HttpsError("permission-denied", "Only Sellar partners can do this.");
        return fn(c.uid, d);
    });
}
function shopOf(req) {
    var _a;
    const companyId = (_a = req.auth) === null || _a === void 0 ? void 0 : _a.token.companyId;
    if (!(0, common_1.isSafeId)(companyId))
        throw new https_1.HttpsError("permission-denied", "Log in to your shop first.");
    return companyId;
}
// ─── Public ───
exports.saathiRegisterPartner = open((d) => partners.registerPartner({ ...deps, auth: authPort }, d));
exports.saathiLookupPartnerCode = open((d) => partners.lookupPartnerCode(deps, d));
/** Shop sign-up: what a typed code means for this phone number. */
exports.saathiPreviewCode = open((d) => shops.previewCode(deps, d));
// ─── Partners ───
exports.saathiRequestWithdrawal = partnerCall((uid) => payouts.requestWithdrawal(deps, uid));
exports.saathiUpdatePayoutDetails = partnerCall((uid, d) => payouts.updatePayoutDetails(deps, uid, d));
exports.saathiAttachGstInvoice = partnerCall((uid, d) => payouts.attachGstInvoice(deps, uid, d));
exports.saathiSubmitKyc = partnerCall((uid, d) => partners.submitKyc(deps, uid, d));
exports.saathiSetGst = partnerCall((uid, d) => partners.setPartnerGst(deps, uid, d));
/** An unpaid shop whose days to pay are over goes to Sellar; the partner earns a flat amount if Sellar sells it. */
exports.saathiHandOverShop = partnerCall((uid, d) => shops.handOverShop(deps, uid, d));
// ─── Shops ───
exports.saathiUpgradeQuote = call(async (_c, d, req) => {
    const q = await (0, quotes_1.upgradeQuoteFor)(deps, shopOf(req), { planId: d.planId, term: d.term });
    return { ...q, startAt: q.startAt.toISOString(), endAt: q.endAt.toISOString() };
});
/** Plan prices before GST (1 and 3 years) for the plans page, and the next price change. */
exports.saathiPrices = call(() => (0, quotes_1.pricesNow)(db));
exports.saathiApplyPaymentCode = call(async (c, d, req) => shops.applyPaymentCode(deps, shopOf(req), d.code, c.uid));
// ─── Super admin ───
exports.saathiVerifyKyc = call((c, d) => partners.verifyKyc(deps, c, d));
exports.saathiUpdatePartner = call((c, d) => partners.adminUpdatePartner(deps, c, d));
exports.saathiChangeShopOwner = call((c, d) => shops.changeShopOwner(deps, c, d));
exports.saathiSetOfferShop = call((c, d) => shops.setOfferShop(deps, c, d));
exports.saathiMarkPaid = call((c, d) => ledger.adminMarkPaid(deps, c, d));
exports.saathiRecordAddon = call((c, d) => ledger.adminRecordAddon(deps, c, d));
exports.saathiReverseSale = call((c, d) => ledger.reverseSale(deps, c, d));
exports.saathiBuildBatch = call((c) => payouts.buildBatch(deps, c));
exports.saathiMarkPayoutPaid = call((c, d) => payouts.markPayoutPaid(deps, c, d));
exports.saathiRejectPayout = call((c, d) => payouts.rejectPayout(deps, c, d));
exports.saathiGstNotClaimable = call((c, d) => payouts.markGstNotClaimable(deps, c, d));
exports.saathiMigrate = call((c, d) => (0, migrate_1.migrate)(deps, c, d), { timeoutSeconds: 540, memory: "1GiB" });
/** Every rule version, built-in and saved, with the one in force now. */
exports.saathiGetConfig = call(async (c) => {
    if (!c.admin)
        throw new https_1.HttpsError("permission-denied", "Only Sellar admins can see the rules.");
    const all = await (0, config_1.loadAllVersions)(db);
    const live = (0, config_1.pickVersion)(all, new Date());
    return { versions: all.sort((a, b) => a.version - b.version), live: live.version };
});
/** Saves a new rule version. It applies to sales paid from effectiveFrom; older sales keep theirs. */
exports.saathiSaveConfig = call(async (c, d) => {
    if (!c.admin)
        throw new https_1.HttpsError("permission-denied", "Only Sellar admins can change the rules.");
    const all = await (0, config_1.loadAllVersions)(db);
    const now = new Date();
    const from = d.effectiveFrom ? new Date(String(d.effectiveFrom)) : now;
    if (Number.isNaN(from.getTime()))
        throw new https_1.HttpsError("invalid-argument", "Pick when the new rules start.");
    if (from.getTime() < now.getTime() - 60000) {
        throw new https_1.HttpsError("invalid-argument", "New rules can't start in the past: sales already made keep their rules.");
    }
    const base = (0, config_1.pickVersion)(all, from);
    const patch = (d.config || {});
    const next = (0, config_1.withDefaults)({ ...patch, version: Math.max(...all.map((x) => x.version)) + 1, effectiveFrom: from.toISOString() }, base);
    const bad = Object.entries(next.prices["1y"]).concat(Object.entries(next.prices["3y"])).find(([, v]) => !(v > 0));
    if (bad)
        throw new https_1.HttpsError("invalid-argument", `Price for ${bad[0]} must be more than 0.`);
    if (!(next.line.agent > 0) || !(next.split.main > 0 && next.split.main <= 1)) {
        throw new https_1.HttpsError("invalid-argument", "Check the line and the split.");
    }
    await db.doc(`saathiConfig/v${next.version}`).set({ ...next, savedBy: c.uid, savedByName: c.name, savedAt: now });
    return { version: next.version, effectiveFrom: next.effectiveFrom };
});
/** Super admin can run a job now (for checks on staging). */
exports.saathiRunJob = call(async (c, d) => {
    if (!c.admin)
        throw new https_1.HttpsError("permission-denied", "Only Sellar admins can run jobs.");
    if (d.job === "daily")
        return (0, jobs_1.daily)(deps);
    if (d.job === "monthly")
        return (0, jobs_1.monthly)(deps);
    if (d.job === "friday")
        return (0, payouts_1.autoPayouts)(deps);
    if (d.job === "process" && (0, common_1.isSafeId)(d.saleId))
        return ledger.processSale(deps, String(d.saleId));
    if (d.job === "assignOwner" && (0, common_1.isSafeId)(d.companyId))
        return shops.assignShopOwner(deps, String(d.companyId));
    throw new https_1.HttpsError("invalid-argument", "Unknown job.");
}, { timeoutSeconds: 540, memory: "512MiB" });
// ─── Triggers ───
/** A new shop: decide its owner and start the 30-day reservation. */
exports.saathiOnCompanyCreated = (0, firestore_1.onDocumentCreated)({ document: "companies/{companyId}", region: "asia-south2" }, async (event) => {
    try {
        const r = await shops.assignShopOwner(deps, event.params.companyId);
        logger.info("saathiOnCompanyCreated", { companyId: event.params.companyId, ...r });
    }
    catch (e) {
        logger.error("saathiOnCompanyCreated failed", e);
    }
});
/** A payment order turned paid (ICICI webhook): record the sale. */
exports.saathiOnOrderPaid = (0, firestore_1.onDocumentWritten)({ document: "paymentOrders/{orderId}", region: "asia-south2" }, async (event) => {
    var _a, _b, _d, _e;
    const before = (_b = (_a = event.data) === null || _a === void 0 ? void 0 : _a.before) === null || _b === void 0 ? void 0 : _b.data();
    const after = (_e = (_d = event.data) === null || _d === void 0 ? void 0 : _d.after) === null || _e === void 0 ? void 0 : _e.data();
    if (!after || after.status !== "paid" || (before === null || before === void 0 ? void 0 : before.status) === "paid")
        return;
    try {
        const r = await ledger.recordOrder(deps, event.params.orderId, after);
        logger.info("saathiOnOrderPaid", { orderId: event.params.orderId, ...r });
    }
    catch (e) {
        logger.error("saathiOnOrderPaid failed", e);
        throw e; // let Functions retry
    }
});
/** Every sale, from any source, is worked out once. */
exports.saathiOnSaleCreated = (0, firestore_1.onDocumentCreated)({ document: "saathiSales/{saleId}", region: "asia-south2", retry: true }, async (event) => {
    const r = await ledger.processSale(deps, event.params.saleId);
    logger.info("saathiOnSaleCreated", { saleId: event.params.saleId, ...r });
});
// ─── Schedules (India time) ───
exports.saathiDaily = (0, scheduler_1.onSchedule)({ schedule: "45 0 * * *", timeZone: "Asia/Kolkata", region: "us-central1", timeoutSeconds: 540 }, async () => {
    logger.info("saathiDaily", await (0, jobs_1.daily)(deps));
});
exports.saathiFriday = (0, scheduler_1.onSchedule)({ schedule: "0 10 * * 5", timeZone: "Asia/Kolkata", region: "us-central1", timeoutSeconds: 540 }, async () => {
    logger.info("saathiFriday", await (0, payouts_1.autoPayouts)(deps));
});
exports.saathiMonthly = (0, scheduler_1.onSchedule)({ schedule: "0 1 1 * *", timeZone: "Asia/Kolkata", region: "us-central1", timeoutSeconds: 540 }, async () => {
    logger.info("saathiMonthly", await (0, jobs_1.monthly)(deps));
});
//# sourceMappingURL=index.js.map