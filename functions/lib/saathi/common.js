"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isSafeId = exports.requireAdmin = exports.parsePlan = exports.prevMonth = exports.istMonth = exports.engineOwner = exports.toMonth = exports.monthRef = exports.readPartner = exports.toPartner = exports.num = exports.str = exports.tierName = exports.TIERS = void 0;
const dates_1 = require("./dates");
Object.defineProperty(exports, "istMonth", { enumerable: true, get: function () { return dates_1.istMonth; } });
Object.defineProperty(exports, "prevMonth", { enumerable: true, get: function () { return dates_1.prevMonth; } });
const types_1 = require("./types");
exports.TIERS = ["Bronze", "Silver", "Gold", "Platinum", "Diamond"];
function tierName(v) {
    const s = String(v || "").trim().toLowerCase();
    return exports.TIERS.find((t) => t.toLowerCase() === s) || "Bronze";
}
exports.tierName = tierName;
const str = (x, max = 200) => (typeof x === "string" ? x.trim().replace(/\s+/g, " ").slice(0, max) : "");
exports.str = str;
const num = (x) => (typeof x === "number" && Number.isFinite(x) ? x : Number(x) || 0);
exports.num = num;
function toPartner(id, x) {
    const addr = (x.address && typeof x.address === "object" ? x.address : {});
    const kyc = (x.kyc && typeof x.kyc === "object" ? x.kyc : {});
    const gst = (x.gst && typeof x.gst === "object" ? x.gst : {});
    const kind = x.kind === "agency" || x.kind === "referral" ? x.kind : "agent";
    const status = ["dormant", "locked", "removed"].includes(String(x.status)) ? x.status : "active";
    const kycStatus = ["submitted", "verified", "rejected"].includes(String(kyc.status)) ?
        kyc.status :
        "none";
    return {
        id,
        name: (0, exports.str)(x.name) || "Partner",
        city: (0, exports.str)(x.city) || (0, exports.str)(addr.city),
        code: (0, exports.str)(x.ownReferralCode).toUpperCase(),
        kind,
        status,
        tier: tierName(x.tier),
        recruiterId: (0, exports.str)(x.recruiterId) || null,
        firstPaidSaleAt: (0, dates_1.asDate)(x.firstPaidSaleAt),
        kycStatus,
        gstRegistered: gst.registered === true,
        gstin: (0, exports.str)(gst.gstin) || null,
    };
}
exports.toPartner = toPartner;
async function readPartner(db, id, tx) {
    if (!id)
        return null;
    const ref = db.doc(`agents/${id}`);
    const snap = tx ? await tx.get(ref) : await ref.get();
    return snap.exists ? toPartner(id, snap.data()) : null;
}
exports.readPartner = readPartner;
const monthRef = (db, agentId, month) => db.doc(`agents/${agentId}/months/${month}`);
exports.monthRef = monthRef;
const toMonth = (x) => ({
    lineUsed: (0, exports.num)(x === null || x === void 0 ? void 0 : x.lineUsed),
    ownPaidSales: (0, exports.num)(x === null || x === void 0 ? void 0 : x.ownPaidSales),
});
exports.toMonth = toMonth;
/** The engine's view of a partner: renewal money needs an own sale last calendar month. */
function engineOwner(p, lastMonth) {
    return {
        id: p.id,
        kind: p.kind,
        tier: p.tier,
        status: p.status,
        activeForRenewals: p.status !== "locked" && p.status !== "removed" && lastMonth.ownPaidSales > 0,
    };
}
exports.engineOwner = engineOwner;
/** "pos_pro", "pos_pro:3y" or "pos_pro_3y" → plan and term. */
function parsePlan(planId, planDays) {
    const raw = String(planId || "").trim().toLowerCase();
    const [p, t] = raw.split(":");
    const plan = types_1.PLAN_IDS.find((x) => x === p) || types_1.PLAN_IDS.find((x) => raw.startsWith(x));
    if (!plan)
        return null;
    const term = t === "3y" || raw.endsWith("_3y") || (0, exports.num)(planDays) >= 1000 ? "3y" : "1y";
    return { planId: plan, term };
}
exports.parsePlan = parsePlan;
function requireAdmin(c) {
    if (!c.admin)
        throw new types_1.SaathiError("permission-denied", "Only Sellar admins can do this.");
}
exports.requireAdmin = requireAdmin;
const isSafeId = (x) => typeof x === "string" && !!x && !x.includes("/") && x.length < 200;
exports.isSafeId = isSafeId;
//# sourceMappingURL=common.js.map