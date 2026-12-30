// Sellar Saathi CRM: Cloud Functions entry points.
// Exported from functions/lib/index.js with one require line.
import * as admin from "firebase-admin";
import {onCall, HttpsError, CallableRequest} from "firebase-functions/v2/https";
import {onSchedule} from "firebase-functions/v2/scheduler";
import {onDocumentCreated, onDocumentWritten} from "firebase-functions/v2/firestore";
import * as logger from "firebase-functions/logger";
import {isPaidShop} from "../shared/phone";
import {CrmError} from "./logic";
import * as svc from "./service";
import {CrmSettings, Viewer} from "./types";

if (!admin.apps.length) admin.initializeApp();
const db = admin.firestore();
// Every call needs the CRM settings; read them at most once a minute per instance
// (Firestore is in asia-south2, these functions in us-central1, so each read costs a round trip).
let cached: {at: number; value: Promise<CrmSettings>} | null = null;
const SETTINGS_TTL_MS = 60_000;
function cachedSettings(): Promise<CrmSettings> {
    if (!cached || Date.now() - cached.at > SETTINGS_TTL_MS) {
        const value = svc.loadSettings(db);
        cached = {at: Date.now(), value};
        value.catch(() => {
            cached = null;
        });
    }
    return cached.value;
}
const deps: svc.Deps = {db, now: () => new Date(), settings: cachedSettings};

// Keep in step with SUPER_ADMIN_UIDS in functions/lib/index.js and src/constants/superAdmin.ts.
const SUPER_ADMIN_UIDS = [
    "6vwZ1HRqX7VSnh5KP4JW0TKeuZm2",
    "1AKioGfop8PmHhry6uXOz8Rw6qT2",
];

// Who is calling, kept for a minute per instance so a burst of edits (board moves,
// sheet edits) doesn't read the same account doc each time.
const viewers = new Map<string, {at: number; v: Viewer}>();
const VIEWER_TTL_MS = 60_000;

async function viewerOf(req: CallableRequest): Promise<Viewer> {
    if (!req.auth) throw new HttpsError("unauthenticated", "Please log in again.");
    const key = `${req.auth.uid}:${(req.auth.token.sellarRole as string) || ""}`;
    const hit = viewers.get(key);
    if (hit && Date.now() - hit.at < VIEWER_TTL_MS) return hit.v;
    const v = await lookUpViewer(req);
    if (viewers.size > 500) viewers.clear();
    viewers.set(key, {at: Date.now(), v});
    return v;
}

async function lookUpViewer(req: CallableRequest): Promise<Viewer> {
    if (!req.auth) throw new HttpsError("unauthenticated", "Please log in again.");
    const {uid, token} = req.auth;
    const tokenName = (token.name as string) || (token.email as string) || "Sellar";
    if (SUPER_ADMIN_UIDS.includes(uid)) return {uid, name: tokenName, kind: "admin"};
    const role = token.sellarRole as string | undefined;
    if (role === "admin" || role === "caller") {
        const s = await db.doc(`sellarStaff/${uid}`).get();
        if (!s.exists || s.data()?.active === false) {
            throw new HttpsError("permission-denied", "Your Sellar team access is switched off.");
        }
        return {uid, name: (s.data()?.name as string) || tokenName, kind: role};
    }
    const a = await db.doc(`agents/${uid}`).get();
    if (a.exists) return {uid, name: (a.data()?.name as string) || tokenName, kind: "agent"};
    throw new HttpsError("permission-denied", "Only Sellar partners and the Sellar team can use leads.");
}

function wrap<T>(
    fn: (v: Viewer, data: Record<string, unknown>) => Promise<T>,
    opts: {timeoutSeconds?: number; memory?: "256MiB" | "512MiB" | "1GiB"} = {},
) {
    return onCall({region: "us-central1", ...opts}, async (req) => {
        const v = await viewerOf(req);
        try {
            return await fn(v, (req.data || {}) as Record<string, unknown>);
        } catch (e) {
            if (e instanceof CrmError) throw new HttpsError(e.code, e.message, e.details);
            if (e instanceof HttpsError) throw e;
            logger.error("crm call failed", e);
            throw new HttpsError("internal", "Something went wrong. Try again.");
        }
    });
}

export const crmCheckNumber = wrap((v, d) => svc.checkNumber(deps, v, d));
export const crmCreateLead = wrap((v, d) => svc.createLead(deps, v, d));
export const crmUpdateLead = wrap((v, d) => svc.updateLead(deps, v, d));
export const crmLogActivity = wrap((v, d) => svc.logActivity(deps, v, d));
export const crmSaveTask = wrap((v, d) => svc.saveTask(deps, v, d));
export const crmReleaseLead = wrap((v, d) => svc.releaseLead(deps, v, d));
export const crmAssignLeads = wrap((v, d) => svc.assignLeads(deps, v, d));
export const crmChangeOwner = wrap((v, d) => svc.changeOwner(deps, v, d));
export const crmMyReleased = wrap((v) => svc.myReleased(deps, v));
// Up to 200 rows a call, one transaction each: give it time.
export const crmImportLeads = wrap((v, d) => svc.importLeads(deps, v, d), {timeoutSeconds: 300, memory: "512MiB"});
// Brings in website enquiries and app sign-ups from before the CRM; safe to run again.
export const crmSyncSources = wrap((v) => svc.syncSources(deps, v), {timeoutSeconds: 540, memory: "1GiB"});
export const crmWhoAmI = wrap(async (v) => ({uid: v.uid, name: v.name, kind: v.kind}));

/** Super admin adds or changes a Sellar team member: caller, admin, or none to switch off. */
export const crmSetStaff = wrap(async (v, d) => {
    if (!SUPER_ADMIN_UIDS.includes(v.uid)) {
        throw new HttpsError("permission-denied", "Only the super admin can change the team.");
    }
    const email = typeof d.email === "string" ? d.email.trim().toLowerCase() : "";
    const role = d.role === "caller" || d.role === "admin" ? d.role : null;
    if (!email) throw new HttpsError("invalid-argument", "Enter their email.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpsError("invalid-argument", "Check the email address.");
    const typedName = typeof d.name === "string" ? d.name.trim().slice(0, 80) : "";
    const password = typeof d.password === "string" ? d.password : "";

    // An email with no login yet gets one here, made only for the CRM. An existing
    // login (a shop owner, say) keeps its password; it just gets the role added.
    let user: admin.auth.UserRecord;
    let created = false;
    try {
        user = await admin.auth().getUserByEmail(email);
    } catch (e) {
        if ((e as {code?: string}).code !== "auth/user-not-found") throw e;
        if (!role) throw new HttpsError("not-found", "No login uses this email.");
        if (password.length < 8) {
            throw new HttpsError(
                "invalid-argument",
                "No login uses this email yet. Set a password of at least 8 characters to create one.",
                {field: "password"},
            );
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
    const staffOnly = created || before?.staffOnly === true;

    const claims = {...(user.customClaims || {})} as Record<string, unknown>;
    if (role) claims.sellarRole = role;
    else delete claims.sellarRole;
    await admin.auth().setCustomUserClaims(user.uid, claims);
    if (staffOnly && !created) await admin.auth().updateUser(user.uid, {disabled: !role});
    if (!role) await admin.auth().revokeRefreshTokens(user.uid);
    const name = typedName || (before?.name as string) || user.displayName || email;
    await staffRef.set(
        {
            name,
            email,
            role: role || before?.role || "caller",
            active: !!role,
            staffOnly,
            updatedAt: new Date(),
            updatedBy: v.uid,
            ...(created ? {createdAt: new Date()} : {}),
        },
        {merge: true},
    );
    return {uid: user.uid, name, role, active: !!role, created};
});

/** 00:30 India time: holds past their end move to Sellar's pool. */
export const crmDailyLapse = onSchedule(
    {schedule: "30 0 * * *", timeZone: "Asia/Kolkata", region: "us-central1"},
    async () => {
        const n = await svc.lapseHolds(deps);
        logger.info(`crmDailyLapse: ${n} holds moved to Sellar`);
    },
);

/** Every website enquiry also lands in the CRM as a Sellar lead. */
export const crmOnContactCreated = onDocumentCreated(
    {document: "contacts/{contactId}", region: "asia-south2"},
    async (event) => {
        const data = event.data?.data();
        if (!data) return;
        try {
            const r = await svc.ingestContact(deps, event.params.contactId, data);
            logger.info("crmOnContactCreated", r);
        } catch (e) {
            logger.error("crmOnContactCreated failed", e);
        }
    },
);

/** App sign-ups (leads/{email}) land in the CRM too: step one makes the lead, finishing marks it signed up. */
/** A shop pays (or changes plan): its lead moves to Paid. Ignores every other shop update. */
export const crmOnCompanyPaid = onDocumentWritten(
    {document: "companies/{companyId}", region: "asia-south2"},
    async (event) => {
        const before = event.data?.before?.data();
        const after = event.data?.after?.data();
        if (!after || !isPaidShop(after)) return;
        if (before && isPaidShop(before) && before.pack === after.pack) return;
        try {
            const r = await svc.markPaid(deps, event.params.companyId, after, deps.now());
            logger.info("crmOnCompanyPaid", {companyId: event.params.companyId, ...r});
        } catch (e) {
            logger.error("crmOnCompanyPaid failed", e);
        }
    },
);

export const crmOnSignupLead = onDocumentWritten(
    {document: "leads/{leadDocId}", region: "asia-south2"},
    async (event) => {
        const data = event.data?.after?.data();
        if (!data) return;
        try {
            const r = await svc.ingestSignup(deps, event.params.leadDocId, data);
            logger.info("crmOnSignupLead", r);
        } catch (e) {
            logger.error("crmOnSignupLead failed", e);
        }
    },
);
