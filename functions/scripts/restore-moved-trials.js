// Puts back shops that were moved to the free plan by mistake.
//
// Written for the reverted "move trial shops to free when they open the app"
// change (callable moveToFreePlan, 23 Dec 2026). It also undoes launch-day moves
// (migrateToEnterpriseLite), which keep the old end date in previousExpiryDate.
//
// Run from the functions folder. Without --apply it only lists what it would do:
//   node scripts/restore-moved-trials.js --project dev-sellar
//   node scripts/restore-moved-trials.js --project dev-sellar --apply
// Options:
//   --since <time>  only shops moved at or after this time (default 2026-12-23T00:00:00+05:30)
//   --shop <id>     only this shop
//
// Needs admin access to the project: set GOOGLE_APPLICATION_CREDENTIALS to a
// service account key file (Firebase console > Project settings > Service
// accounts > Generate new private key; never commit it), or run
// `gcloud auth application-default login`.
//
// For each shop still on the free plan with movedToFreeAt set, it finds the shop
// as it was just before the move and puts back pack, expiryDate, isTrial and
// hasPaid. The old copy comes from previousExpiryDate when the shop has it,
// otherwise from Firestore's own history: old versions are kept for one hour,
// or seven days when point-in-time recovery is on. A shop whose old copy
// can't be read is listed and left alone; give it its plan and end date from
// the Super Admin page.
//
// Putting the plan back switches the shop's staff logins on again and opens any
// orders that waited behind the free limit (the onCompanyPlanChanged trigger).

const admin = require("firebase-admin");
const { FieldValue, Timestamp } = require("firebase-admin/firestore");

const args = process.argv.slice(2);
const arg = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const project = arg("project");
const apply = args.includes("--apply");
const since = new Date(arg("since", "2026-12-23T00:00:00+05:30"));
const onlyShop = arg("shop");
// For tests against the emulator: FIRESTORE_EMULATOR_HOST works as usual.

if (!project || Number.isNaN(since.getTime())) {
    console.error("Usage: node scripts/restore-moved-trials.js --project <project id> [--since <time>] [--shop <id>] [--apply]");
    process.exit(1);
}

admin.initializeApp({ projectId: project });
const db = admin.firestore();

const RESTORED_FIELDS = ["pack", "expiryDate", "isTrial", "hasPaid"];
const HOUR_MS = 60 * 60 * 1000;

const day = (v) => (v && typeof v.toDate === "function" ? v.toDate().toISOString().slice(0, 10) : "none");

// Firestore reads an old version at any moment within the last hour; older
// than that (point-in-time recovery) it must be a whole minute.
async function copyBefore(ref, movedAt) {
    const ms = movedAt.toMillis();
    const readMs = Date.now() - ms < HOUR_MS - 5 * 60 * 1000 ? ms - 1 : Math.floor(ms / 60000) * 60000 - 60000;
    const snap = await db.runTransaction((t) => t.get(ref), { readOnly: true, readTime: Timestamp.fromMillis(readMs) });
    return snap.exists ? snap.data() : null;
}

async function oldValues(doc) {
    const c = doc.data();
    if ("previousExpiryDate" in c) {
        // A launch-day move: it only moves trials that never paid.
        return { from: "saved end date", values: { pack: c.previousPack || "enterprise", expiryDate: c.previousExpiryDate, isTrial: true } };
    }
    const old = await copyBefore(doc.ref, c.movedToFreeAt);
    if (!old) return { error: "no copy from before the move" };
    if (old.pack === "enterprise_lite") return { error: "it was already on the free plan before" };
    return { from: "Firestore history", values: old };
}

(async () => {
    const q = db.collection("companies").where("movedToFreeAt", ">=", Timestamp.fromDate(since));
    const snap = onlyShop ? await db.collection("companies").where(admin.firestore.FieldPath.documentId(), "==", onlyShop).get() : await q.get();
    const restored = [];
    const leftAlone = [];
    for (const doc of snap.docs) {
        const c = doc.data();
        const name = `${doc.id} ${c.name || ""}`.trim();
        if (!c.movedToFreeAt) { leftAlone.push(`${name}: never moved`); continue; }
        if (c.pack !== "enterprise_lite") { leftAlone.push(`${name}: not on the free plan any more (now ${c.pack})`); continue; }
        let found;
        try {
            found = await oldValues(doc);
        } catch (e) {
            found = { error: `old copy can't be read (${e.message.split("\n")[0]})` };
        }
        if (found.error) { leftAlone.push(`${name}: ${found.error}`); continue; }

        const update = { movedToFreeAt: FieldValue.delete(), previousPack: FieldValue.delete(), previousExpiryDate: FieldValue.delete() };
        for (const f of RESTORED_FIELDS) update[f] = found.values[f] === undefined ? FieldValue.delete() : found.values[f];
        restored.push(`${name}: back to ${found.values.pack}, ends ${day(found.values.expiryDate)}${found.values.isTrial ? ", trial" : ""} (from ${found.from})`);
        if (apply) await doc.ref.update(update);
    }

    const shops = (n) => `${n} ${n === 1 ? "shop" : "shops"}`;
    console.log(`${apply ? "Restored" : "Would restore"} ${shops(restored.length)}:`);
    restored.forEach((r) => console.log(`  ${r}`));
    if (leftAlone.length) {
        console.log(`Left alone ${shops(leftAlone.length)}:`);
        leftAlone.forEach((r) => console.log(`  ${r}`));
        if (leftAlone.some((r) => /copy/.test(r))) {
            console.log("Shops with no old copy: give them their plan and end date from the Super Admin page.");
        }
    }
    if (!apply && restored.length) console.log("Nothing was changed. Run again with --apply to restore them.");
    process.exit(0);
})().catch((e) => {
    console.error("Failed:", e.message);
    process.exit(1);
});
