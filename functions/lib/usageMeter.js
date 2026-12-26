// Per-company Firestore usage meter for Cloud Functions (Admin SDK reads).
//
// The web app counts its own reads (src/lib/firestoreMeter); reads made here
// were invisible to it, so the super-admin Usage page showed less than the
// Firebase console. This writes into the same docs with the same shape:
//
//   companies/{companyId}/usage/{YYYY-MM-DD}   (IST date, like the shops' devices)
//     reads, writes, deletes, byCollection, byHour (IST hour),
//     bySource ('function <name>|<collection>'), byUtcHour ('YYYY-MM-DDTHH')
//
// Usage inside a handler:
//   const m = meter("getPublicStorefront");
//   m.read(companyId, "items", itemsSnap);       // a QuerySnapshot counts max(1, size)
//   m.read(companyId, "settings", 5);            // or a plain number
//   await flushUsage();                          // BEFORE sending the response
//
// Gen1 functions get no CPU once the response is sent, so the write must be
// awaited first. To keep that off most requests, counts are buffered per
// instance and written at most once a minute; the first request on a fresh
// instance always writes, so sparse traffic isn't lost. What can be lost: up to
// a minute of counts when an instance is shut down.
//
// Admin SDK writes bypass firestore.rules, so the shape is not enforced there —
// keep it in step with flushMeter() in src/lib/firestoreMeter/meter.ts.

const admin = require("firebase-admin");

const PLATFORM = "_platform";
const FLUSH_EVERY_MS = 60 * 1000;

const istFormat = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
});

function istParts(date) {
    const p = {};
    for (const part of istFormat.formatToParts(date)) p[part.type] = part.value;
    return { day: `${p.year}-${p.month}-${p.day}`, hour: p.hour };
}

const zero = () => ({ r: 0, w: 0, d: 0 });

// companyId|day -> bucket
let buffer = new Map();
let lastFlush = 0;

function addTo(map, key, kind, n) {
    if (!map[key]) map[key] = zero();
    map[key][kind] += n;
}

function record(companyId, collection, source, kind, n) {
    if (!(n > 0)) return;
    try {
        const now = new Date();
        const { day, hour } = istParts(now);
        const cid = companyId || PLATFORM;
        const key = `${cid}|${day}`;
        let b = buffer.get(key);
        if (!b) {
            b = { companyId: cid, day, total: zero(), byCollection: {}, byHour: {}, bySource: {}, byUtcHour: {} };
            buffer.set(key, b);
        }
        b.total[kind] += n;
        addTo(b.byCollection, collection, kind, n);
        addTo(b.byHour, hour, kind, n);
        addTo(b.bySource, `${source}|${collection}`, kind, n);
        addTo(b.byUtcHour, now.toISOString().slice(0, 13), kind, n);
    } catch (err) {
        console.warn("[usageMeter] record failed", err);
    }
}

// QuerySnapshot -> max(1, size) (an empty query still costs a read);
// DocumentSnapshot -> 1; a number -> itself.
function countOf(snapOrCount) {
    if (typeof snapOrCount === "number") return snapOrCount;
    if (snapOrCount && typeof snapOrCount.size === "number") return Math.max(1, snapOrCount.size);
    return 1;
}

function meter(functionName) {
    const source = `function ${functionName}`;
    return {
        read: (companyId, collection, snapOrCount) => record(companyId, collection, source, "r", countOf(snapOrCount)),
        write: (companyId, collection, n = 1) => record(companyId, collection, source, "w", n),
        del: (companyId, collection, n = 1) => record(companyId, collection, source, "d", n),
    };
}

function increments(counts) {
    const inc = admin.firestore.FieldValue.increment;
    const out = {};
    if (counts.r) out.r = inc(counts.r);
    if (counts.w) out.w = inc(counts.w);
    if (counts.d) out.d = inc(counts.d);
    return out;
}

function mapIncrements(map) {
    const out = {};
    for (const [k, c] of Object.entries(map)) out[k] = increments(c);
    return out;
}

function mergeBack(b) {
    const key = `${b.companyId}|${b.day}`;
    const cur = buffer.get(key);
    if (!cur) {
        buffer.set(key, b);
        return;
    }
    const add = (into, from) => {
        for (const [k, c] of Object.entries(from)) {
            if (!into[k]) into[k] = zero();
            into[k].r += c.r;
            into[k].w += c.w;
            into[k].d += c.d;
        }
    };
    cur.total.r += b.total.r;
    cur.total.w += b.total.w;
    cur.total.d += b.total.d;
    add(cur.byCollection, b.byCollection);
    add(cur.byHour, b.byHour);
    add(cur.bySource, b.bySource);
    add(cur.byUtcHour, b.byUtcHour);
}

/** Write buffered counts if a minute has passed (or `force`). Never throws. */
async function flushUsage(force = false) {
    if (buffer.size === 0) return;
    if (!force && Date.now() - lastFlush < FLUSH_EVERY_MS) return;
    lastFlush = Date.now();
    const pending = [...buffer.values()];
    buffer = new Map();
    const db = admin.firestore();
    const inc = admin.firestore.FieldValue.increment;

    await Promise.all(pending.map(async (b) => {
        try {
            await db.doc(`companies/${b.companyId}/usage/${b.day}`).set({
                companyId: b.companyId,
                day: b.day,
                reads: inc(b.total.r),
                writes: inc(b.total.w),
                deletes: inc(b.total.d),
                byCollection: mapIncrements(b.byCollection),
                byHour: mapIncrements(b.byHour),
                bySource: mapIncrements(b.bySource),
                byUtcHour: mapIncrements(b.byUtcHour),
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            }, { merge: true });
        } catch (err) {
            console.warn("[usageMeter] flush failed for", b.companyId, err);
            mergeBack(b);
        }
    }));
}

module.exports = { meter, flushUsage, PLATFORM };
