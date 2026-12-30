"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.adminUpdatePartner = exports.verifyKyc = exports.setPartnerGst = exports.submitKyc = exports.lookupPartnerCode = exports.registerPartner = exports.codeCandidates = exports.AGREEMENT_VERSION = void 0;
// Partner records: sign-up (server-side, so PAN, codes and the recruiter are checked),
// KYC, GST registration, and super-admin edits (KYC check, tier, kind, status).
const phone_1 = require("../shared/phone");
const common_1 = require("./common");
const shops_1 = require("./shops");
const types_1 = require("./types");
exports.AGREEMENT_VERSION = "2026-12";
const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ZERO = { available: 0, pending: 0, bonusDue: 0, locked: 0, processing: 0, paidTotal: 0, lifetime: 0 };
function bad(field, message) {
    throw new types_1.SaathiError("invalid-argument", message, { field });
}
/** Candidate codes: 4 letters of the name + last 4 phone digits, then other mixes. */
function codeCandidates(name, phone10, rand = Math.random) {
    const prefix = (name.replace(/[^a-zA-Z]/g, "").toUpperCase() + "XXXX").slice(0, 4);
    const r = () => String(Math.floor(1000 + rand() * 9000));
    return [...new Set([
            `${prefix}${phone10.slice(-4)}`,
            `${prefix}${phone10.slice(0, 4)}`,
            `${prefix}${r()}`,
            `${prefix}${r()}`,
            `${prefix}${r()}`,
        ])];
}
exports.codeCandidates = codeCandidates;
async function registerPartner(deps, input) {
    const { db, auth } = deps;
    const now = deps.now();
    const name = (0, common_1.str)(input.name, 80);
    const phone10 = (0, phone_1.normalizeIndianPhone)(input.phone);
    const email = (0, common_1.str)(input.email, 120).toLowerCase();
    const password = typeof input.password === "string" ? input.password : "";
    const addr = (input.address && typeof input.address === "object" ? input.address : {});
    const address = {
        line: (0, common_1.str)(addr.line, 200),
        city: (0, common_1.str)(addr.city, 60),
        pincode: (0, common_1.str)(addr.pincode, 6),
        state: (0, common_1.str)(addr.state, 60),
    };
    const pan = (0, common_1.str)(input.pan, 10).toUpperCase();
    if (name.length < 2)
        bad("name", "Enter your name or business name.");
    if (!phone10)
        bad("phone", "Enter a 10-digit mobile number starting with 6, 7, 8 or 9.");
    if (!EMAIL_RE.test(email))
        bad("email", "Check the email address.");
    if (password.length < 6)
        bad("password", "Use at least 6 characters.");
    if (!address.city)
        bad("city", "Enter your city.");
    if (!/^\d{6}$/.test(address.pincode))
        bad("pincode", "Pincodes have 6 digits.");
    if (!PAN_RE.test(pan))
        bad("pan", "PAN looks like ABCDE1234F.");
    if (input.age18 !== true)
        bad("age18", "You must be 18 or older to be a partner.");
    if (input.agreement !== true)
        bad("agreement", "Accept the partner agreement to continue.");
    const referredByCode = (0, common_1.str)(input.referredByCode, 20).toUpperCase() || null;
    const recruiter = referredByCode ? await (0, shops_1.partnerByCode)(db, referredByCode) : null;
    if (referredByCode && (!recruiter || recruiter.status === "removed")) {
        bad("referredByCode", "No partner has this code. Check it, or leave it empty.");
    }
    if ((await db.doc(`panIndex/${pan}`).get()).exists) {
        throw new types_1.SaathiError("already-exists", "A partner account with this PAN already exists. Log in to it instead.", { field: "pan" });
    }
    let uid;
    try {
        uid = await auth.createUser(email, password, name);
    }
    catch (e) {
        const code = e.code || "";
        if (code === "auth/email-already-exists") {
            throw new types_1.SaathiError("already-exists", "This email already has a Sellar login. Use another email, or log in.", { field: "email" });
        }
        if (code === "auth/invalid-password")
            bad("password", "Use at least 6 characters.");
        throw e;
    }
    try {
        const candidates = codeCandidates(name, phone10);
        const code = await db.runTransaction(async (tx) => {
            var _a;
            const panRef = db.doc(`panIndex/${pan}`);
            const codeRefs = candidates.map((c) => db.doc(`referrals/${c}`));
            const [panSnap, ...codeSnaps] = await Promise.all([tx.get(panRef), ...codeRefs.map((r) => tx.get(r))]);
            if (panSnap.exists) {
                throw new types_1.SaathiError("already-exists", "A partner account with this PAN already exists. Log in to it instead.", { field: "pan" });
            }
            const free = candidates.find((_, i) => !codeSnaps[i].exists);
            if (!free)
                throw new types_1.SaathiError("resource-exhausted", "Couldn't make your partner code. Try again.");
            tx.set(panRef, { agentId: uid, createdAt: now });
            tx.set(db.doc(`referrals/${free}`), { ownerId: uid, type: "agent", usageCount: 0, createdAt: now });
            tx.set(db.doc(`agents/${uid}/private/kyc`), { pan, updatedAt: now });
            tx.set(db.doc(`agents/${uid}`), {
                uid,
                name,
                email,
                phoneNumber: phone10,
                role: "agent",
                isAgency: false,
                kind: "agent",
                status: "active",
                tier: "Bronze",
                ownReferralCode: free,
                recruiterId: (_a = recruiter === null || recruiter === void 0 ? void 0 : recruiter.id) !== null && _a !== void 0 ? _a : null,
                referredByCode: recruiter ? referredByCode : null,
                address,
                city: address.city,
                panLast4: pan.slice(-4),
                consents: { age18At: now, agreementVersion: exports.AGREEMENT_VERSION, agreementAcceptedAt: now },
                kyc: { status: "none" },
                gst: { registered: false, gstin: null },
                balances: ZERO,
                unpaidBalance: 0,
                totalEarned: 0,
                minPayoutLimit: 500,
                createdAt: now,
            });
            return free;
        });
        await auth.setClaims(uid, { role: "agent" });
        return { uid, code };
    }
    catch (e) {
        await auth.deleteUser(uid).catch(() => undefined);
        throw e;
    }
}
exports.registerPartner = registerPartner;
/** Name and city for a typed partner code, on the partner sign-up form. */
async function lookupPartnerCode(deps, input) {
    const p = await (0, shops_1.partnerByCode)(deps.db, input.code);
    if (!p || p.status === "removed")
        return { found: false };
    return { found: true, name: p.name, city: p.city };
}
exports.lookupPartnerCode = lookupPartnerCode;
/** KYC files go to partnerKyc/{uid}/… from the app first; this records them for Sellar to check. */
async function submitKyc(deps, uid, input) {
    const files = {};
    for (const k of ["pan", "aadhaarFront", "aadhaarBack", "agreement"]) {
        const v = (0, common_1.str)(input[k], 300);
        if (v && !v.startsWith(`partnerKyc/${uid}/`)) {
            throw new types_1.SaathiError("invalid-argument", "Upload the file again.", { field: k });
        }
        files[k] = v || null;
    }
    if (!files.pan)
        bad("pan", "Upload a photo of your PAN card.");
    if (!files.aadhaarFront || !files.aadhaarBack)
        bad("aadhaar", "Upload both sides of your Aadhaar card.");
    if (!files.agreement)
        bad("agreement", "Upload the partner agreement, signed by you.");
    const p = await (0, common_1.readPartner)(deps.db, uid);
    if (!p)
        throw new types_1.SaathiError("not-found", "Partner not found.");
    if (p.kycStatus === "verified")
        throw new types_1.SaathiError("failed-precondition", "Your KYC is already checked.");
    await deps.db.doc(`agents/${uid}`).set({ kyc: { status: "submitted", files, submittedAt: deps.now(), note: null, agreementByEmail: false } }, { merge: true });
    return { status: "submitted" };
}
exports.submitKyc = submitKyc;
async function setPartnerGst(deps, uid, input) {
    const registered = input.registered === true;
    const gstin = registered ? (0, phone_1.normalizeGstin)(input.gstin) : null;
    if (registered && !gstin)
        bad("gstin", "GSTIN looks like 08ABCDE1234F1Z5.");
    await deps.db.doc(`agents/${uid}`).set({ gst: { registered, gstin, updatedAt: deps.now() } }, { merge: true });
    return { registered, gstin };
}
exports.setPartnerGst = setPartnerGst;
async function verifyKyc(deps, c, input) {
    (0, common_1.requireAdmin)(c);
    if (!(0, common_1.isSafeId)(input.uid))
        throw new types_1.SaathiError("invalid-argument", "Pick a partner.");
    const status = input.status === "verified" ? "verified" : input.status === "rejected" ? "rejected" : null;
    if (!status)
        throw new types_1.SaathiError("invalid-argument", "Mark it checked or send it back.");
    const note = (0, common_1.str)(input.note, 300) || null;
    if (status === "rejected" && !note)
        bad("note", "Write what's wrong, so the partner can fix it.");
    const ref = deps.db.doc(`agents/${input.uid}`);
    const snap = await ref.get();
    if (!snap.exists)
        throw new types_1.SaathiError("not-found", "Partner not found.");
    await ref.update({
        "kyc.status": status,
        "kyc.note": note,
        "kyc.checkedAt": deps.now(),
        "kyc.checkedBy": c.uid,
    });
    return { status };
}
exports.verifyKyc = verifyKyc;
async function adminUpdatePartner(deps, c, input) {
    (0, common_1.requireAdmin)(c);
    if (!(0, common_1.isSafeId)(input.uid))
        throw new types_1.SaathiError("invalid-argument", "Pick a partner.");
    const ref = deps.db.doc(`agents/${input.uid}`);
    if (!(await ref.get()).exists)
        throw new types_1.SaathiError("not-found", "Partner not found.");
    const patch = { updatedAt: deps.now(), updatedBy: c.uid };
    if (input.tier !== undefined)
        patch.tier = (0, common_1.tierName)(input.tier);
    if (input.kind !== undefined) {
        if (!["agent", "agency", "referral"].includes(String(input.kind))) {
            bad("kind", "Pick agent, agency or referral partner.");
        }
        patch.kind = input.kind;
        patch.role = input.kind === "agency" ? "agency" : "agent";
        patch.isAgency = input.kind === "agency";
    }
    if (input.status !== undefined) {
        if (!["active", "dormant", "locked", "removed"].includes(String(input.status)))
            bad("status", "Pick a status.");
        patch.status = input.status;
        if (input.status === "removed")
            patch.removedAt = deps.now();
    }
    await ref.set(patch, { merge: true });
    return { saved: true };
}
exports.adminUpdatePartner = adminUpdatePartner;
//# sourceMappingURL=partners.js.map