"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.monthly = exports.LOCK_FROM = exports.ENGINE_FROM = exports.statusFrom = exports.daily = exports.shopIsActive = void 0;
// Scheduled work, in India time:
//   daily 00:45  pending → available at the cut-off; renewal bonuses not earned in time are
//                forfeited; 3-year bonuses due are released if the shop is active; money
//                locked 6 months goes to Sellar; 30-day reservations end.
//   Friday 10:00 available money over 1 lakh becomes a payout by itself.
//   1st 01:00    partners marked Active (own sale last month), Dormant, or Locked (3 months none).
const phone_1 = require("../shared/phone");
const common_1 = require("./common");
const config_1 = require("./config");
const dates_1 = require("./dates");
const ledger_1 = require("./ledger");
/** Active by the nightly shop job when it exists; until then, a paid plan still running. */
function shopIsActive(c, now) {
    if (!c)
        return false;
    const activity = c.activity;
    if (activity && typeof activity.active === "boolean")
        return activity.active;
    const expiry = (0, dates_1.asDate)(c.expiryDate);
    return (0, phone_1.isPaidShop)(c) && !!expiry && expiry > now;
}
exports.shopIsActive = shopIsActive;
async function daily(deps) {
    const { db } = deps;
    const now = deps.now();
    const cfg = await (0, config_1.configAt)(db, now);
    const touched = new Set();
    const counts = { available: 0, forfeited: 0, released: 0, lockExpired: 0, reservationsEnded: 0 };
    // 1. Pending money past its cut-off is available.
    const pending = await db.collection("saathiLedger").where("status", "==", "pending").where("availableAt", "<=", now).get();
    let batch = db.batch();
    let n = 0;
    const flush = async () => {
        if (n)
            await batch.commit();
        batch = db.batch();
        n = 0;
    };
    for (const d of pending.docs) {
        batch.update(d.ref, { status: "available", updatedAt: now });
        touched.add(d.data().agentId);
        counts.available++;
        if (++n >= 400)
            await flush();
    }
    await flush();
    // 2. Bonuses whose day has come.
    const due = await db.collection("saathiLedger").where("status", "==", "bonus_due").where("bonusDueAt", "<=", now).get();
    const month = (0, dates_1.istMonth)(now);
    for (const d of due.docs) {
        const l = d.data();
        touched.add(l.agentId);
        if (l.bonusCondition !== "shopActive") {
            // The shop didn't renew by its due date plus the grace days.
            await d.ref.update({ status: "forfeited", updatedAt: now, note: `${l.note}. Not renewed in time` });
            counts.forfeited++;
            continue;
        }
        const shop = l.companyId ? (await db.doc(`companies/${l.companyId}`).get()).data() : undefined;
        const partner = await (0, common_1.readPartner)(db, l.agentId);
        if (!shopIsActive(shop, now) || !partner || partner.status === "removed") {
            await d.ref.update({ status: "forfeited", updatedAt: now, note: `${l.note}. Shop not active at 12 months` });
            counts.forfeited++;
            continue;
        }
        const last = (0, common_1.toMonth)((await (0, common_1.monthRef)(db, l.agentId, (0, common_1.prevMonth)(month)).get()).data());
        const dormant = partner.status === "locked" || last.ownPaidSales === 0;
        await d.ref.update(dormant ?
            { status: "locked", lockedAt: now, released: true, updatedAt: now } :
            { status: "pending", availableAt: (0, dates_1.nextFridayCutoff)(now), updatedAt: now });
        counts.released++;
    }
    // 3. Money locked for 6 months goes to Sellar.
    const lockedBefore = (0, dates_1.addMonths)(now, -cfg.lockForfeitMonths);
    const stale = await db.collection("saathiLedger").where("status", "==", "locked").where("lockedAt", "<=", lockedBefore).get();
    for (const d of stale.docs) {
        const l = d.data();
        await d.ref.update({
            status: "forfeited",
            updatedAt: now,
            note: `${l.note}. Locked for ${cfg.lockForfeitMonths} months`,
        });
        touched.add(l.agentId);
        counts.lockExpired++;
    }
    // 4. Reservations that ran out.
    const ended = await db.collection("companies").where("reservation.status", "==", "active").where("reservation.until", "<=", now).get();
    for (const d of ended.docs) {
        await d.ref.update({ "reservation.status": "expired" });
        counts.reservationsEnded++;
    }
    await Promise.all([...touched].map((a) => (0, ledger_1.refreshBalances)(deps, a)));
    return counts;
}
exports.daily = daily;
/** Pure: status from the last three months' own paid sales (newest first). */
function statusFrom(lastThree) {
    if ((lastThree[0] || 0) > 0)
        return "active";
    if (lastThree.length >= 3 && lastThree.every((x) => !x))
        return "locked";
    return "dormant";
}
exports.statusFrom = statusFrom;
/** The first month the engine kept month records (go-live, 20 Dec 2026). */
exports.ENGINE_FROM = "2026-12";
/** Locking counts full months only: no one can be locked before 1 April 2027. */
exports.LOCK_FROM = "2027-01";
async function monthly(deps) {
    const { db } = deps;
    const now = deps.now();
    const m1 = (0, common_1.prevMonth)((0, dates_1.istMonth)(now));
    const m2 = (0, common_1.prevMonth)(m1);
    const m3 = (0, common_1.prevMonth)(m2);
    const agents = await db.collection("agents").get();
    const counts = { active: 0, dormant: 0, locked: 0, skipped: 0 };
    // Before go-live there are no month records, so "no sales" there means nothing.
    if (m1 < exports.ENGINE_FROM)
        return { ...counts, skipped: agents.docs.length };
    for (const a of agents.docs) {
        const x = a.data();
        if (x.status === "removed") {
            counts.skipped++;
            continue;
        }
        const firstSale = (0, dates_1.asDate)(x.firstPaidSaleAt);
        const joined = (0, dates_1.asDate)(x.createdAt);
        const lockFrom = joined && (0, dates_1.istMonth)(joined) > exports.LOCK_FROM ? (0, dates_1.istMonth)(joined) : exports.LOCK_FROM;
        const months = await Promise.all([
            m1,
            m2,
            m3,
        ].map(async (m) => (0, common_1.toMonth)((await (0, common_1.monthRef)(db, a.id, m).get()).data()).ownPaidSales));
        // Three empty months lock a partner only when all three were full months he was a partner
        // under the engine; a partner who has never sold yet is dormant, not locked.
        const lockable = m3 >= lockFrom;
        const status = (!firstSale && months.every((v) => !v)) || (!lockable && !months[0]) ?
            "dormant" :
            statusFrom(months);
        counts[status]++;
        if (x.status !== status)
            await a.ref.set({ status, statusAt: now }, { merge: true });
    }
    return counts;
}
exports.monthly = monthly;
//# sourceMappingURL=jobs.js.map