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
exports.crmOnSignupLead = exports.crmOnCompanyPaid = exports.crmOnContactCreated = exports.crmDailyLapse = exports.crmSetStaff = exports.crmWhoAmI = exports.crmSyncSources = exports.crmImportLeads = exports.crmMyReleased = exports.crmChangeOwner = exports.crmAssignLeads = exports.crmReleaseLead = exports.crmSaveTask = exports.crmLogActivity = exports.crmUpdateLead = exports.crmCreateLead = exports.crmCheckNumber = void 0;
// Sellar Saathi CRM: Cloud Functions entry points.
// Exported from functions/lib/index.js with one require line.
const admin = __importStar(require("firebase-admin"));
const https_1 = require("firebase-functions/v2/https");
const scheduler_1 = require("firebase-functions/v2/scheduler");
const firestore_1 = require("firebase-functions/v2/firestore");
const logger = __importStar(require("firebase-functions/logger"));
const phone_1 = require("../shared/phone");
const logic_1 = require("./logic");
const svc = __importStar(require("./service"));
if (!admin.apps.length)
    admin.initializeApp();
const db = admin.firestore();
// Every call needs the CRM settings; read them at most once a minute per instance
// (Firestore is in asia-south2, these functions in us-central1, so each read costs a round trip).
let cached = null;
const SETTINGS_TTL_MS = 60000;
function cachedSettings() {
    if (!cached || Date.now() - cached.at > SETTINGS_TTL_MS) {
        const value = svc.loadSettings(db);
        cached = { at: Date.now(), value };
        value.catch(() => {
            cached = null;
        });
    }
    return cached.value;
}
const deps = { db, now: () => new Date(), settings: cachedSettings };
// Keep in step with SUPER_ADMIN_UIDS in functions/lib/index.js and src/constants/superAdmin.ts.
const SUPER_ADMIN_UIDS = [
    "6vwZ1HRqX7VSnh5KP4JW0TKeuZm2",
    "1AKioGfop8PmHhry6uXOz8Rw6qT2",
];
// Who is calling, kept for a minute per instance so a burst of edits (board moves,
// sheet edits) doesn't read the same account doc each time.
const viewers = new Map();
const VIEWER_TTL_MS = 60000;
async function viewerOf(req) {
    if (!req.auth)
        throw new https_1.HttpsError("unauthenticated", "Please log in again.");
    const key = `${req.auth.uid}:${req.auth.token.sellarRole || ""}`;
    const hit = viewers.get(key);
    if (hit && Date.now() - hit.at < VIEWER_TTL_MS)
        return hit.v;
    const v = await lookUpViewer(req);
    if (viewers.size > 500)
        viewers.clear();
    viewers.set(key, { at: Date.now(), v });
    return v;
}
async function lookUpViewer(req) {
    var _a, _b, _c;
    if (!req.auth)
        throw new https_1.HttpsError("unauthenticated", "Please log in again.");
    const { uid, token } = req.auth;
    const tokenName = token.name || token.email || "Sellar";
    if (SUPER_ADMIN_UIDS.includes(uid))
        return { uid, name: tokenName, kind: "admin" };
    const role = token.sellarRole;
    if (role === "admin" || role === "caller") {
        const s = await db.doc(`sellarStaff/${uid}`).get();
        if (!s.exists || ((_a = s.data()) === null || _a === void 0 ? void 0 : _a.active) === false) {
            throw new https_1.HttpsError("permission-denied", "Your Sellar team access is switched off.");
        }
        return { uid, name: ((_b = s.data()) === null || _b === void 0 ? void 0 : _b.name) || tokenName, kind: role };
    }
    const a = await db.doc(`agents/${uid}`).get();
    if (a.exists)
        return { uid, name: ((_c = a.data()) === null || _c === void 0 ? void 0 : _c.name) || tokenName, kind: "agent" };
    throw new https_1.HttpsError("permission-denied", "Only Sellar partners and the Sellar team can use leads.");
}
function wrap(fn, opts = {}) {
    return (0, https_1.onCall)({ region: "us-central1", ...opts }, async (req) => {
        const v = await viewerOf(req);
        try {
            return await fn(v, (req.data || {}));
        }
        catch (e) {
            if (e instanceof logic_1.CrmError)
                throw new https_1.HttpsError(e.code, e.message, e.details);
            if (e instanceof https_1.HttpsError)
                throw e;
            logger.error("crm call failed", e);
            throw new https_1.HttpsError("internal", "Something went wrong. Try again.");
        }
    });
}
exports.crmCheckNumber = wrap((v, d) => svc.checkNumber(deps, v, d));
exports.crmCreateLead = wrap((v, d) => svc.createLead(deps, v, d));
exports.crmUpdateLead = wrap((v, d) => svc.updateLead(deps, v, d));
exports.crmLogActivity = wrap((v, d) => svc.logActivity(deps, v, d));
exports.crmSaveTask = wrap((v, d) => svc.saveTask(deps, v, d));
exports.crmReleaseLead = wrap((v, d) => svc.releaseLead(deps, v, d));
exports.crmAssignLeads = wrap((v, d) => svc.assignLeads(deps, v, d));
exports.crmChangeOwner = wrap((v, d) => svc.changeOwner(deps, v, d));
exports.crmMyReleased = wrap((v) => svc.myReleased(deps, v));
// Up to 200 rows a call, one transaction each: give it time.
exports.crmImportLeads = wrap((v, d) => svc.importLeads(deps, v, d), { timeoutSeconds: 300, memory: "512MiB" });
// Brings in website enquiries and app sign-ups from before the CRM; safe to run again.
exports.crmSyncSources = wrap((v) => svc.syncSources(deps, v), { timeoutSeconds: 540, memory: "1GiB" });
exports.crmWhoAmI = wrap(async (v) => ({ uid: v.uid, name: v.name, kind: v.kind }));
/** Super admin adds or changes a Sellar team member: caller, admin, or none to switch off. */
exports.crmSetStaff = wrap(async (v, d) => {
    if (!SUPER_ADMIN_UIDS.includes(v.uid)) {
        throw new https_1.HttpsError("permission-denied", "Only the super admin can change the team.");
    }
    const email = typeof d.email === "string" ? d.email.trim().toLowerCase() : "";
    const role = d.role === "caller" || d.role === "admin" ? d.role : null;
    if (!email)
        throw new https_1.HttpsError("invalid-argument", "Enter their email.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        throw new https_1.HttpsError("invalid-argument", "Check the email address.");
    const typedName = typeof d.name === "string" ? d.name.trim().slice(0, 80) : "";
    const password = typeof d.password === "string" ? d.password : "";
    // An email with no login yet gets one here, made only for the CRM. An existing
    // login (a shop owner, say) keeps its password; it just gets the role added.
    let user;
    let created = false;
    try {
        user = await admin.auth().getUserByEmail(email);
    }
    catch (e) {
        if (e.code !== "auth/user-not-found")
            throw e;
        if (!role)
            throw new https_1.HttpsError("not-found", "No login uses this email.");
        if (password.length < 8) {
            throw new https_1.HttpsError("invalid-argument", "No login uses this email yet. Set a password of at least 8 characters to create one.", { field: "password" });
        }
        user = await admin.auth().createUser({
            email,
            password,
            displayName: typedName || undefined,
            emailVerified: true,
        });
        created = true;
    }
    const staffRef = db.doc(`sellarStaff/${user.uid}`);
    const before = (await staffRef.get()).data();
    // Logins made here have no shop; switching them off also stops them logging in.
    const staffOnly = created || (before === null || before === void 0 ? void 0 : before.staffOnly) === true;
    const claims = { ...(user.customClaims || {}) };
    if (role)
        claims.sellarRole = role;
    else
        delete claims.sellarRole;
    await admin.auth().setCustomUserClaims(user.uid, claims);
    if (staffOnly && !created)
        await admin.auth().updateUser(user.uid, { disabled: !role });
    if (!role)
        await admin.auth().revokeRefreshTokens(user.uid);
    const name = typedName || (before === null || before === void 0 ? void 0 : before.name) || user.displayName || email;
    await staffRef.set({
        name,
        email,
        role: role || (before === null || before === void 0 ? void 0 : before.role) || "caller",
        active: !!role,
        staffOnly,
        updatedAt: new Date(),
        updatedBy: v.uid,
        ...(created ? { createdAt: new Date() } : {}),
    }, { merge: true });
    return { uid: user.uid, name, role, active: !!role, created };
});
/** 00:30 India time: holds past their end move to Sellar's pool. */
exports.crmDailyLapse = (0, scheduler_1.onSchedule)({ schedule: "30 0 * * *", timeZone: "Asia/Kolkata", region: "us-central1" }, async () => {
    const n = await svc.lapseHolds(deps);
    logger.info(`crmDailyLapse: ${n} holds moved to Sellar`);
});
/** Every website enquiry also lands in the CRM as a Sellar lead. */
exports.crmOnContactCreated = (0, firestore_1.onDocumentCreated)({ document: "contacts/{contactId}", region: "asia-south2" }, async (event) => {
    var _a;
    const data = (_a = event.data) === null || _a === void 0 ? void 0 : _a.data();
    if (!data)
        return;
    try {
        const r = await svc.ingestContact(deps, event.params.contactId, data);
        logger.info("crmOnContactCreated", r);
    }
    catch (e) {
        logger.error("crmOnContactCreated failed", e);
    }
});
/** App sign-ups (leads/{email}) land in the CRM too: step one makes the lead, finishing marks it signed up. */
/** A shop pays (or changes plan): its lead moves to Paid. Ignores every other shop update. */
exports.crmOnCompanyPaid = (0, firestore_1.onDocumentWritten)({ document: "companies/{companyId}", region: "asia-south2" }, async (event) => {
    var _a, _b, _c, _d;
    const before = (_b = (_a = event.data) === null || _a === void 0 ? void 0 : _a.before) === null || _b === void 0 ? void 0 : _b.data();
    const after = (_d = (_c = event.data) === null || _c === void 0 ? void 0 : _c.after) === null || _d === void 0 ? void 0 : _d.data();
    if (!after || !(0, phone_1.isPaidShop)(after))
        return;
    if (before && (0, phone_1.isPaidShop)(before) && before.pack === after.pack)
        return;
    try {
        const r = await svc.markPaid(deps, event.params.companyId, after, deps.now());
        logger.info("crmOnCompanyPaid", { companyId: event.params.companyId, ...r });
    }
    catch (e) {
        logger.error("crmOnCompanyPaid failed", e);
    }
});
exports.crmOnSignupLead = (0, firestore_1.onDocumentWritten)({ document: "leads/{leadDocId}", region: "asia-south2" }, async (event) => {
    var _a, _b;
    const data = (_b = (_a = event.data) === null || _a === void 0 ? void 0 : _a.after) === null || _b === void 0 ? void 0 : _b.data();
    if (!data)
        return;
    try {
        const r = await svc.ingestSignup(deps, event.params.leadDocId, data);
        logger.info("crmOnSignupLead", r);
    }
    catch (e) {
        logger.error("crmOnSignupLead failed", e);
    }
});
//# sourceMappingURL=index.js.map