"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.configAt = exports.loadAllVersions = exports.pickVersion = exports.withDefaults = exports.BUILT_IN = void 0;
const BASE = {
    line: { agent: 15000, agency: 30000, underRate: 0.5, overCut: 500 },
    split: { main: 0.75, graceDays: 15 },
    splitTypes: ["new_sale", "renewal", "upgrade", "three_year"],
    threeYear: { pos_basic: 600, pos_pro: 2500, catalogue_pro: 4000, enterprise: 5000 },
    calciOneYear: 200,
    offer: { rate: 0.5, prices: [999, 1499], until: "2026-12-31T23:59:59+05:30" },
    addons: {
        inventory: 0.75,
        design: 0.25,
        whatsappOfficial: { official_10k: 500, official_25k: 700, official_50k: 800 },
    },
    recruit: { flat: 250, months: 12 },
    referralFlat: 1000,
    handoverFlat: 1000,
    handoverCalci: 200,
    handoverMonths: 12,
    sellarLeadRate: 0.5,
    renewalRates: { Bronze: 0.1, Silver: 0.15, Gold: 0.2, Platinum: 0.25, Diamond: 0.25 },
    reservationDays: 0,
    payout: { min: 500, autoAbove: 100000, firstSaleDays: 2 },
    gstRate: 0.18,
    tds: { enabled: false, rate: 0 },
    lockForfeitMonths: 6,
};
const THREE_YEAR = { pos_basic: 2499, pos_pro: 4999, catalogue_pro: 7999, enterprise: 9999 };
exports.BUILT_IN = [
    {
        ...BASE,
        version: 1,
        effectiveFrom: "2026-01-01T00:00:00+05:30",
        // The prices the plans page charges (plans.json), so "Record a payment" and upgrade
        // quotes match what the shop sees.
        prices: { "1y": { pos_basic: 999, pos_pro: 2999, catalogue_pro: 3999, enterprise: 4999 }, "3y": THREE_YEAR },
    },
    {
        ...BASE,
        version: 2,
        effectiveFrom: "2027-01-01T00:00:00+05:30",
        prices: { "1y": { pos_basic: 999, pos_pro: 2999, catalogue_pro: 3999, enterprise: 4999 }, "3y": THREE_YEAR },
    },
];
/** A saved version over the built-in defaults, so a partial doc still has every field. */
function withDefaults(saved, fallback) {
    var _a, _b, _c;
    const out = { ...fallback, ...saved };
    out.line = { ...fallback.line, ...(saved.line || {}) };
    out.split = { ...fallback.split, ...(saved.split || {}) };
    out.threeYear = { ...fallback.threeYear, ...(saved.threeYear || {}) };
    out.offer = { ...fallback.offer, ...(saved.offer || {}) };
    out.addons = {
        ...fallback.addons,
        ...(saved.addons || {}),
        whatsappOfficial: { ...fallback.addons.whatsappOfficial, ...(((_a = saved.addons) === null || _a === void 0 ? void 0 : _a.whatsappOfficial) || {}) },
    };
    out.recruit = { ...fallback.recruit, ...(saved.recruit || {}) };
    out.renewalRates = { ...fallback.renewalRates, ...(saved.renewalRates || {}) };
    out.payout = { ...fallback.payout, ...(saved.payout || {}) };
    out.tds = { ...fallback.tds, ...(saved.tds || {}) };
    out.prices = {
        "1y": { ...fallback.prices["1y"], ...(((_b = saved.prices) === null || _b === void 0 ? void 0 : _b["1y"]) || {}) },
        "3y": { ...fallback.prices["3y"], ...(((_c = saved.prices) === null || _c === void 0 ? void 0 : _c["3y"]) || {}) },
    };
    return out;
}
exports.withDefaults = withDefaults;
/** The version in force at `at`, from a list sorted any way. */
function pickVersion(all, at) {
    const live = all
        .filter((c) => new Date(c.effectiveFrom).getTime() <= at.getTime())
        .sort((a, b) => new Date(b.effectiveFrom).getTime() - new Date(a.effectiveFrom).getTime() || b.version - a.version);
    return live[0] || [...all].sort((a, b) => a.version - b.version)[0];
}
exports.pickVersion = pickVersion;
/** Built-in versions plus every saved saathiConfig doc. */
async function loadAllVersions(db) {
    const snap = await db.collection("saathiConfig").get();
    const saved = [];
    for (const d of snap.docs) {
        const x = d.data();
        if (typeof x.version !== "number" || typeof x.effectiveFrom !== "string")
            continue;
        const base = pickVersion(exports.BUILT_IN, new Date(x.effectiveFrom));
        saved.push(withDefaults(x, base));
    }
    // A saved version replaces a built-in one with the same number.
    const byVersion = new Map();
    for (const c of [...exports.BUILT_IN, ...saved])
        byVersion.set(c.version, c);
    return [...byVersion.values()];
}
exports.loadAllVersions = loadAllVersions;
async function configAt(db, at) {
    return pickVersion(await loadAllVersions(db), at);
}
exports.configAt = configAt;
//# sourceMappingURL=config.js.map