// Scheduled work, in India time:
//   daily 00:45  pending → available at the cut-off; renewal bonuses not earned in time are
//                forfeited; 3-year bonuses due are released if the shop is active; money
//                locked 6 months goes to Sellar; 30-day reservations end.
//   Friday 10:00 available money over 1 lakh becomes a payout by itself.
//   1st 01:00    partners marked Active (own sale last month), Dormant, or Locked (3 months none).
import {isPaidShop} from "../shared/phone";
import {Deps, monthRef, prevMonth, readPartner, toMonth} from "./common";
import {configAt} from "./config";
import {addMonths, asDate, istMonth, nextFridayCutoff} from "./dates";
import {refreshBalances} from "./ledger";
import {LedgerLine, PartnerStatus} from "./types";

/** Active by the nightly shop job when it exists; until then, a paid plan still running. */
export function shopIsActive(c: Record<string, unknown> | undefined, now: Date): boolean {
    if (!c) return false;
    const activity = c.activity as {active?: boolean} | undefined;
    if (activity && typeof activity.active === "boolean") return activity.active;
    const expiry = asDate(c.expiryDate);
    return isPaidShop(c) && !!expiry && expiry > now;
}

export async function daily(deps: Deps) {
    const {db} = deps;
    const now = deps.now();
    const cfg = await configAt(db, now);
    const touched = new Set<string>();
    const counts = {available: 0, forfeited: 0, released: 0, lockExpired: 0, reservationsEnded: 0};

    // 1. Pending money past its cut-off is available.
    const pending = await db.collection("saathiLedger").where(
        "status",
        "==",
        "pending",
    ).where("availableAt", "<=", now).get();
    let batch = db.batch();
    let n = 0;
    const flush = async () => {
        if (n) await batch.commit();
        batch = db.batch();
        n = 0;
    };
    for (const d of pending.docs) {
        batch.update(d.ref, {status: "available", updatedAt: now});
        touched.add((d.data() as LedgerLine).agentId);
        counts.available++;
        if (++n >= 400) await flush();
    }
    await flush();

    // 2. Bonuses whose day has come.
    const due = await db.collection("saathiLedger").where(
        "status",
        "==",
        "bonus_due",
    ).where("bonusDueAt", "<=", now).get();
    const month = istMonth(now);
    for (const d of due.docs) {
        const l = d.data() as LedgerLine;
        touched.add(l.agentId);
        if (l.bonusCondition !== "shopActive") {
            // The shop didn't renew by its due date plus the grace days.
            await d.ref.update({status: "forfeited", updatedAt: now, note: `${l.note}. Not renewed in time`});
            counts.forfeited++;
            continue;
        }
        const shop = l.companyId ? (await db.doc(`companies/${l.companyId}`).get()).data() : undefined;
        const partner = await readPartner(db, l.agentId);
        if (!shopIsActive(shop, now) || !partner || partner.status === "removed") {
            await d.ref.update({status: "forfeited", updatedAt: now, note: `${l.note}. Shop not active at 12 months`});
            counts.forfeited++;
            continue;
        }
        const last = toMonth((await monthRef(db, l.agentId, prevMonth(month)).get()).data());
        const dormant = partner.status === "locked" || last.ownPaidSales === 0;
        await d.ref.update(dormant ?
            {status: "locked", lockedAt: now, released: true, updatedAt: now} :
            {status: "pending", availableAt: nextFridayCutoff(now), updatedAt: now});
        counts.released++;
    }

    // 3. Money locked for 6 months goes to Sellar.
    const lockedBefore = addMonths(now, -cfg.lockForfeitMonths);
    const stale = await db.collection("saathiLedger").where(
        "status",
        "==",
        "locked",
    ).where("lockedAt", "<=", lockedBefore).get();
    for (const d of stale.docs) {
        const l = d.data() as LedgerLine;
        await d.ref.update({
            status: "forfeited",
            updatedAt: now,
            note: `${l.note}. Locked for ${cfg.lockForfeitMonths} months`,
        });
        touched.add(l.agentId);
        counts.lockExpired++;
    }

    // 4. Reservations that ran out.
    const ended = await db.collection("companies").where(
        "reservation.status",
        "==",
        "active",
    ).where("reservation.until", "<=", now).get();
    for (const d of ended.docs) {
        await d.ref.update({"reservation.status": "expired"});
        counts.reservationsEnded++;
    }

    await Promise.all([...touched].map((a) => refreshBalances(deps, a)));
    return counts;
}

/** Pure: status from the last three months' own paid sales (newest first). */
export function statusFrom(lastThree: number[]): Exclude<PartnerStatus, "removed"> {
    if ((lastThree[0] || 0) > 0) return "active";
    if (lastThree.length >= 3 && lastThree.every((x) => !x)) return "locked";
    return "dormant";
}

/** The first month the engine kept month records (go-live, 20 Dec 2026). */
export const ENGINE_FROM = "2026-12";
/** Locking counts full months only: no one can be locked before 1 April 2027. */
export const LOCK_FROM = "2027-01";

export async function monthly(deps: Deps) {
    const {db} = deps;
    const now = deps.now();
    const m1 = prevMonth(istMonth(now));
    const m2 = prevMonth(m1);
    const m3 = prevMonth(m2);
    const agents = await db.collection("agents").get();
    const counts = {active: 0, dormant: 0, locked: 0, skipped: 0};
    // Before go-live there are no month records, so "no sales" there means nothing.
    if (m1 < ENGINE_FROM) return {...counts, skipped: agents.docs.length};
    for (const a of agents.docs) {
        const x = a.data();
        if (x.status === "removed") {
            counts.skipped++;
            continue;
        }
        const firstSale = asDate(x.firstPaidSaleAt);
        const joined = asDate(x.createdAt);
        const lockFrom = joined && istMonth(joined) > LOCK_FROM ? istMonth(joined) : LOCK_FROM;
        const months = await Promise.all([
            m1,
            m2,
            m3,
        ].map(async (m) => toMonth((await monthRef(db, a.id, m).get()).data()).ownPaidSales));
        // Three empty months lock a partner only when all three were full months he was a partner
        // under the engine; a partner who has never sold yet is dormant, not locked.
        const lockable = m3 >= lockFrom;
        const status = (!firstSale && months.every((v) => !v)) || (!lockable && !months[0]) ?
            "dormant" :
            statusFrom(months);
        counts[status]++;
        if (x.status !== status) await a.ref.set({status, statusAt: now}, {merge: true});
    }
    return counts;
}
