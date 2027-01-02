"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.syncSources = exports.markPaid = exports.ingestSignup = exports.ingestContact = exports.myReleased = exports.changeOwner = exports.assignLeads = exports.lapseHolds = exports.releaseLead = exports.releaseInTx = exports.saveTask = exports.logActivity = exports.updateLead = exports.importLeads = exports.IMPORT_MAX_ROWS = exports.createLead = exports.checkNumber = exports.shopWithPhone = exports.loadSettings = void 0;
const phone_1 = require("../shared/phone");
const logic_1 = require("./logic");
const types_1 = require("./types");
const settingsOf = (deps) => (deps.settings ? deps.settings() : loadSettings(deps.db));
const person = (v) => ({ uid: v.uid, name: v.name, role: v.kind });
const OUTCOME_TEXT = {
    interested: "Interested",
    call_back: "Asked to call back",
    no_answer: "No answer",
    busy: "Busy",
    not_interested: "Not interested",
    wrong_number: "Wrong number",
};
async function loadSettings(db) {
    const snap = await db.doc("crmSettings/main").get();
    const d = (snap.exists ? snap.data() : {});
    return {
        holdDays: typeof d.holdDays === "number" && d.holdDays > 0 ? d.holdDays : types_1.DEFAULT_SETTINGS.holdDays,
        dailyCap: typeof d.dailyCap === "number" && d.dailyCap > 0 ? d.dailyCap : types_1.DEFAULT_SETTINGS.dailyCap,
        planPrices: { ...types_1.DEFAULT_SETTINGS.planPrices, ...(d.planPrices || {}) },
    };
}
exports.loadSettings = loadSettings;
function activity(tx, leadRef, by, at, type, text, extra = {}) {
    tx.set(leadRef.collection("activities").doc(), { type, text, at, by, outcome: null, ...extra });
}
async function readLead(tx, db, leadId) {
    if (typeof leadId !== "string" || !leadId || leadId.includes("/")) {
        throw new logic_1.CrmError("invalid-argument", "Missing lead.");
    }
    const ref = db.doc(`crmLeads/${leadId}`);
    const snap = await tx.get(ref);
    if (!snap.exists)
        throw new logic_1.CrmError("not-found", "This lead doesn't exist any more.");
    return { ref, lead: snap.data() };
}
function requireEdit(lead, v) {
    if (!(0, logic_1.canRead)(lead, v))
        throw new logic_1.CrmError("permission-denied", "This lead isn't yours.");
    if (!(0, logic_1.canEdit)(lead, v)) {
        throw new logic_1.CrmError("permission-denied", "Your hold on this lead has ended, so you can't change it.");
    }
}
// ─── Check number ──────────────────────────────────────────────
/**
 * A Sellar shop already uses this number: from the sign-up index (every shop since sign-up
 * checks began, and older ones once migrateToEnterpriseLite ran), else the owner's phone on
 * the shop. Covers customers from before the CRM, even before go-live step "2. Shops" ran.
 */
async function shopWithPhone(db, phone10) {
    var _a;
    const idx = await db.doc(`signupIndex/phone:91${phone10}`).get();
    if (idx.exists)
        return String(((_a = idx.data()) === null || _a === void 0 ? void 0 : _a.companyId) || "") || "shop";
    const q = await db.collection("companies")
        .where("ownerPhoneNumber", "in", [phone10, `91${phone10}`, `+91${phone10}`])
        .limit(1)
        .get();
    return q.empty ? null : q.docs[0].id;
}
exports.shopWithPhone = shopWithPhone;
const CUSTOMER = { status: "signed_up", message: "This shop already uses Sellar." };
async function checkNumber(deps, v, input) {
    const { db } = deps;
    let key = null;
    if (input.phone !== undefined && input.phone !== null && input.phone !== "") {
        const p = (0, phone_1.normalizeIndianPhone)(input.phone);
        if (!p)
            return { status: "invalid", message: "Enter a 10-digit mobile number starting with 6, 7, 8 or 9." };
        key = `ph_${p}`;
    }
    else if (input.gstin) {
        const g = (0, phone_1.normalizeGstin)(input.gstin);
        if (!g)
            return { status: "invalid", message: "GSTIN should look like 08ABCDE1234F1Z5." };
        key = `gst_${g}`;
    }
    if (!key)
        throw new logic_1.CrmError("invalid-argument", "Enter a phone number or GSTIN.");
    const idx = await db.doc(`leadIndex/${key}`).get();
    const entry = idx.exists ? idx.data() : null;
    const leadSnap = entry ? await db.doc(`crmLeads/${entry.leadId}`).get() : null;
    const check = (0, logic_1.classifyNumber)(entry, (leadSnap === null || leadSnap === void 0 ? void 0 : leadSnap.exists) ? leadSnap.data() : null, v);
    // An old customer with no lead yet is refused to partners too.
    const isPhone = key.startsWith("ph_");
    if (v.kind === "agent" && check.status === "free" && isPhone && (await shopWithPhone(db, key.slice(3)))) {
        return CUSTOMER;
    }
    return check;
}
exports.checkNumber = checkNumber;
// ─── Create ────────────────────────────────────────────────────
async function createLead(deps, v, input) {
    const settings = await settingsOf(deps);
    const f = (0, logic_1.parseNewLead)(input, settings);
    const r = await insertLead(deps, v, f, settings, deps.now());
    return { ...r, dailyCap: settings.dailyCap };
}
exports.createLead = createLead;
/**
 * One lead in one transaction: index check, the partner's daily cap, the lead,
 * its index entries, the day counter, the first activities and a task.
 * Shared by a single add and by import.
 */
/**
 * Every partner's lead on a number carries how many partners have it ("2 other partners have
 * this lead"). Writes the count to each lead in the map except `skip` (written by the caller).
 */
function countPartners(tx, db, agents, skip = null) {
    const ids = [...new Set(Object.values(agents))];
    for (const id of ids)
        if (id !== skip)
            tx.set(db.doc(`crmLeads/${id}`), { partners: ids.length }, { merge: true });
    return ids.length;
}
async function insertLead(deps, v, f, settings, now, opts = {}) {
    const { db } = deps;
    const day = (0, logic_1.istDayKey)(now);
    if (v.kind === "agent" && (await shopWithPhone(db, f.phone10))) {
        throw new logic_1.CrmError("already-exists", CUSTOMER.message, { check: CUSTOMER, field: "phone" });
    }
    return db.runTransaction(async (tx) => {
        var _a, _b, _c;
        const keys = (0, logic_1.indexKeys)(f.phone10, f.gstin);
        const snaps = await Promise.all(keys.map((k) => tx.get(db.doc(`leadIndex/${k}`))));
        const isAgentAdd = v.kind === "agent";
        for (const hit of snaps) {
            if (!hit.exists)
                continue;
            const entry = hit.data();
            const ls = await tx.get(db.doc(`crmLeads/${entry.leadId}`));
            const check = (0, logic_1.classifyNumber)(entry, ls.exists ? ls.data() : null, v);
            // Partners may add a number other partners (or Sellar) have; never twice, never a shop that signed up.
            if (isAgentAdd && check.status === "free")
                continue;
            throw new logic_1.CrmError("already-exists", check.message, {
                check,
                field: hit.id.startsWith("gst_") ? "gstin" : "phone",
            });
        }
        let dayRef = null;
        let added = 0;
        if (v.kind === "agent") {
            dayRef = db.doc(`agents/${v.uid}/crmDays/${day}`);
            const ds = await tx.get(dayRef);
            added = (ds.exists ? (_a = ds.data()) === null || _a === void 0 ? void 0 : _a.added : 0) || 0;
            if (added >= settings.dailyCap) {
                throw new logic_1.CrmError("resource-exhausted", `You've added ${settings.dailyCap} leads today. You can add more after midnight.`, { cap: settings.dailyCap });
            }
        }
        const ref = db.collection("crmLeads").doc();
        const by = person(v);
        const isAgent = v.kind === "agent";
        const source = (_b = opts.source) !== null && _b !== void 0 ? _b : (isAgent ? "agent" : "sellar_calling");
        const lead = {
            phone10: f.phone10,
            gstin: f.gstin,
            name: f.name,
            businessName: f.businessName,
            email: f.email,
            city: f.city,
            pincode: f.pincode,
            category: f.category,
            source,
            sourceDetail: opts.sourceDetail !== undefined ? opts.sourceDetail : f.sourceDetail,
            metAt: f.metAt,
            arrivedAt: now,
            owner: isAgent ?
                { type: "agent", agentId: v.uid, agentName: v.name } :
                { type: "sellar", agentId: null, agentName: null },
            hold: null,
            formerAgentIds: [],
            assignedTo: v.kind === "caller" ? by : null,
            stage: "new",
            temperature: f.temperature,
            interestPlan: f.interestPlan,
            expectedValue: f.expectedValue,
            tags: f.tags,
            followUpAt: f.followUpAt,
            nextStep: f.followUpAt ? f.nextStep || "Follow up" : null,
            openTasks: f.followUpAt ? 1 : 0,
            lastActivityAt: now,
            lastActivityType: "created",
            firstResponseAt: null,
            lostReason: null,
            system: null,
            createdBy: by,
            createdAt: now,
            updatedAt: now,
        };
        let partners = 0;
        snaps.forEach((snap, i) => {
            const was = snap.exists ? snap.data() : null;
            const agents = (0, logic_1.agentsOf)(was);
            if (isAgent)
                agents[v.uid] = ref.id;
            // The phone number's partners are the ones counted on each lead.
            if (i === 0 && isAgent)
                partners = countPartners(tx, db, agents, ref.id);
            // The first lead on a number is its main lead; later partners only join the map.
            const entry = was ?
                { ...was, formerAgentIds: was.formerAgentIds || [], agents } :
                { leadId: ref.id, ownerType: lead.owner.type, agentId: lead.owner.agentId, formerAgentIds: [], agents };
            tx.set(db.doc(`leadIndex/${keys[i]}`), entry);
        });
        tx.set(ref, isAgent ? { ...lead, partners } : lead);
        if (dayRef)
            tx.set(dayRef, { added: added + 1, day });
        const createdText = (_c = opts.createdText) !== null && _c !== void 0 ? _c : `Added by ${v.name}.`;
        activity(tx, ref, by, now, "created", createdText);
        if (f.note)
            activity(tx, ref, by, now, "note", f.note);
        if (f.followUpAt) {
            tx.set(ref.collection("tasks").doc(), {
                title: lead.nextStep,
                dueAt: f.followUpAt,
                done: false,
                doneAt: null,
                createdAt: now,
                by,
            });
        }
        const others = isAgent ? Math.max(0, ...snaps.map((x) => Object.keys((0, logic_1.agentsOf)(x.exists ? x.data() : null)).length)) : 0;
        return {
            leadId: ref.id,
            holdUntil: null,
            /** Other partners who already had this number. */
            others,
            addedToday: isAgent ? added + 1 : null,
        };
    });
}
// ─── Import ────────────────────────────────────────────────────
/** Rows per call. The app sends a file in chunks of this size or less. */
exports.IMPORT_MAX_ROWS = 200;
/** Rows a Sellar admin's import adds at the same time. */
const IMPORT_PARALLEL = 5;
/**
 * Bulk add from a spreadsheet. `dryRun` checks every row without writing (the
 * preview); otherwise each good row is added through the same transaction as a
 * single add, so duplicates and the partner's 50-a-day cap all still apply.
 * Partners import as their own leads; Sellar admins import Sellar leads
 * (source "Import"). Callers can't import.
 */
async function importLeads(deps, v, input) {
    var _a;
    const { db } = deps;
    if (v.kind === "caller")
        throw new logic_1.CrmError("permission-denied", "Ask a Sellar admin to import leads.");
    const rows = input.rows;
    if (!Array.isArray(rows) || !rows.length)
        throw new logic_1.CrmError("invalid-argument", "The file has no rows to import.");
    if (rows.length > exports.IMPORT_MAX_ROWS) {
        throw new logic_1.CrmError("invalid-argument", `Send at most ${exports.IMPORT_MAX_ROWS} rows at a time.`);
    }
    const dryRun = input.dryRun === true;
    const fileName = typeof input.fileName === "string" ? input.fileName.trim().slice(0, 80) : "";
    const settings = await settingsOf(deps);
    const now = deps.now();
    const isAgent = v.kind === "agent";
    let capLeft = Infinity;
    if (isAgent) {
        const ds = await db.doc(`agents/${v.uid}/crmDays/${(0, logic_1.istDayKey)(now)}`).get();
        const added = (ds.exists ? (_a = ds.data()) === null || _a === void 0 ? void 0 : _a.added : 0) || 0;
        capLeft = Math.max(0, settings.dailyCap - added);
    }
    const overCap = `Over today's limit of ${settings.dailyCap} new leads. Import this row tomorrow.`;
    // Pass 1: parse, and catch the same number twice in this batch.
    const results = [];
    const good = [];
    const seen = new Map();
    rows.forEach((raw, i) => {
        var _a;
        const r = (raw && typeof raw === "object" ? raw : {});
        const row = typeof r.row === "number" && r.row > 0 ? Math.floor(r.row) : i + 1;
        results.push({ row, status: "ready", message: "" });
        let f;
        try {
            f = (0, logic_1.parseNewLead)(r, settings);
        }
        catch (e) {
            if (!(e instanceof logic_1.CrmError))
                throw e;
            results[i] = { row, status: "invalid", message: e.message, field: (_a = e.details) === null || _a === void 0 ? void 0 : _a.field };
            return;
        }
        const keys = (0, logic_1.indexKeys)(f.phone10, f.gstin);
        const first = keys.map((k) => seen.get(k)).find((x) => x !== undefined);
        if (first !== undefined) {
            results[i] = { row, status: "repeated", message: `Same number or GSTIN as row ${first}.` };
            return;
        }
        keys.forEach((k) => seen.set(k, row));
        good.push({ i, f, keys });
    });
    if (dryRun) {
        // Pass 2: look every number up at once, then hand out the day's cap in file order.
        const hits = await Promise.all(good.map(async ({ keys }) => {
            const snaps = await Promise.all(keys.map((k) => db.doc(`leadIndex/${k}`).get()));
            for (const hit of snaps) {
                if (!hit.exists)
                    continue;
                const entry = hit.data();
                const ls = await db.doc(`crmLeads/${entry.leadId}`).get();
                const check = (0, logic_1.classifyNumber)(entry, ls.exists ? ls.data() : null, v);
                if (!(isAgent && check.status === "free"))
                    return check;
            }
            if (isAgent && keys[0] && (await shopWithPhone(db, keys[0].slice(3))))
                return CUSTOMER;
            return null;
        }));
        good.forEach(({ i }, n) => {
            const check = hits[n];
            if (check)
                results[i] = { ...results[i], status: "duplicate", message: check.message };
            else if (capLeft <= 0)
                results[i] = { ...results[i], status: "over_cap", message: overCap };
            else {
                capLeft--;
                results[i] = { ...results[i], message: "Ready to add." };
            }
        });
        return { results, dailyCap: settings.dailyCap, capLeft: isFinite(capLeft) ? capLeft : null };
    }
    const opts = isAgent ?
        { source: "agent", sourceDetail: fileName ? `Import: ${fileName}` : "Import",
            createdText: `Imported by ${v.name}${fileName ? ` from ${fileName}` : ""}.` } :
        { source: "sellar_import", sourceDetail: fileName || null,
            createdText: `Imported by ${v.name}${fileName ? ` from ${fileName}` : ""}.` };
    // One transaction per row, so a clash only skips that row. Partners go in file
    // order, one at a time, because every row bumps the same day counter; Sellar's
    // rows have no counter, so a few run side by side (the database is far from
    // the function, and one at a time is slow).
    const addOne = async ({ i, f }) => {
        if (capLeft <= 0) {
            results[i] = { ...results[i], status: "over_cap", message: overCap };
            return;
        }
        try {
            const r = await insertLead(deps, v, f, settings, now, opts);
            results[i] = { ...results[i], status: "added", message: "Added.", leadId: r.leadId };
            capLeft--;
        }
        catch (e) {
            if (!(e instanceof logic_1.CrmError))
                throw e;
            if (e.code === "resource-exhausted") {
                capLeft = 0;
                results[i] = { ...results[i], status: "over_cap", message: overCap };
            }
            else {
                const status = e.code === "already-exists" ? "duplicate" : "invalid";
                results[i] = { ...results[i], status, message: e.message };
            }
        }
    };
    const lanes = isAgent ? 1 : IMPORT_PARALLEL;
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(lanes, good.length) }, async () => {
        while (next < good.length)
            await addOne(good[next++]);
    }));
    return { results, dailyCap: settings.dailyCap, capLeft: isFinite(capLeft) ? capLeft : null };
}
exports.importLeads = importLeads;
// ─── Update fields ─────────────────────────────────────────────
async function updateLead(deps, v, input) {
    const { db } = deps;
    const settings = await settingsOf(deps);
    const now = deps.now();
    return db.runTransaction(async (tx) => {
        var _a;
        const { ref, lead } = await readLead(tx, db, input.leadId);
        requireEdit(lead, v);
        const { patch, changes, stageChange, newGstin } = (0, logic_1.parsePatch)(input, lead, settings);
        let gstEntry = null;
        if (newGstin) {
            const gs = await tx.get(db.doc(`leadIndex/gst_${newGstin}`));
            gstEntry = gs.exists ? gs.data() : null;
            if (gstEntry && gstEntry.leadId !== ref.id) {
                const main = await tx.get(db.doc(`crmLeads/${gstEntry.leadId}`));
                const ml = main.exists ? main.data() : null;
                const mine = lead.owner.type === "agent" && lead.owner.agentId ?
                    (0, logic_1.agentsOf)(gstEntry)[lead.owner.agentId] :
                    undefined;
                // Another partner's lead may share the GSTIN; a signed-up shop, Sellar's lead or your other lead can't.
                if (((_a = ml === null || ml === void 0 ? void 0 : ml.system) === null || _a === void 0 ? void 0 : _a.signedUpAt) || lead.owner.type !== "agent" || (mine && mine !== ref.id)) {
                    throw new logic_1.CrmError("already-exists", "Another lead already has this GSTIN.", { field: "gstin" });
                }
            }
        }
        if (!changes.length && !stageChange)
            return { changed: false };
        tx.update(ref, { ...patch, updatedAt: now });
        if (newGstin) {
            const agents = (0, logic_1.agentsOf)(gstEntry);
            if (lead.owner.type === "agent" && lead.owner.agentId)
                agents[lead.owner.agentId] = ref.id;
            tx.set(db.doc(`leadIndex/gst_${newGstin}`), gstEntry ?
                { ...gstEntry, agents } :
                {
                    leadId: ref.id,
                    ownerType: lead.owner.type,
                    agentId: lead.owner.agentId,
                    formerAgentIds: [],
                    agents,
                });
        }
        const by = person(v);
        if (stageChange) {
            const why = stageChange[1] === "lost" && patch.lostReason ? `: ${patch.lostReason}` : "";
            activity(tx, ref, by, now, "stage", `${(0, logic_1.stageLabel)(stageChange[0])} → ${(0, logic_1.stageLabel)(stageChange[1])}${why}`, { from: stageChange[0], to: stageChange[1] });
        }
        if (changes.length)
            activity(tx, ref, by, now, "edit", `Changed ${changes.join(", ").toLowerCase()}`);
        return { changed: true };
    });
}
exports.updateLead = updateLead;
// ─── Log a call, WhatsApp, visit or note ───────────────────────
async function logActivity(deps, v, input) {
    const { db } = deps;
    const settings = await settingsOf(deps);
    const now = deps.now();
    const type = input.type;
    if (!types_1.LOGGABLE.includes(type)) {
        throw new logic_1.CrmError("invalid-argument", "Pick call, WhatsApp, visit or note.", { field: "type" });
    }
    let outcome = null;
    if (input.outcome) {
        if (type === "note" || !types_1.OUTCOMES.includes(input.outcome)) {
            throw new logic_1.CrmError("invalid-argument", "Invalid outcome.", { field: "outcome" });
        }
        outcome = input.outcome;
    }
    const text = typeof input.text === "string" ? input.text.trim().slice(0, 1000) : "";
    if (!text && !outcome) {
        throw new logic_1.CrmError("invalid-argument", "Add a note or pick what happened.", { field: "text" });
    }
    const next = input.next;
    const nextDue = next ? (0, logic_1.asDate)(next.dueAt) : null;
    if (next && !nextDue)
        throw new logic_1.CrmError("invalid-argument", "Pick when to follow up.", { field: "next" });
    return db.runTransaction(async (tx) => {
        var _a, _b;
        const { ref, lead } = await readLead(tx, db, input.leadId);
        requireEdit(lead, v);
        const stageInput = (_a = input.stage) !== null && _a !== void 0 ? _a : (outcome === "not_interested" && !((_b = lead.system) === null || _b === void 0 ? void 0 : _b.signedUpAt) ? "not_interested" : undefined);
        const { patch, stageChange } = stageInput !== undefined ?
            (0, logic_1.parsePatch)({ stage: stageInput }, lead, settings) :
            { patch: {}, stageChange: null };
        let nextFields = {};
        if (nextDue) {
            const ts = await tx.get(ref.collection("tasks").where("done", "==", false));
            const t = next === null || next === void 0 ? void 0 : next.title;
            const title = (typeof t === "string" && t.trim().slice(0, 120)) || "Follow up";
            const open = ts.docs.map((d) => d.data());
            nextFields = (0, logic_1.nextFromTasks)([...open, { title, dueAt: nextDue, done: false }]);
            tx.set(ref.collection("tasks").doc(), {
                title,
                dueAt: nextDue,
                done: false,
                doneAt: null,
                createdAt: now,
                by: person(v),
            });
        }
        const isContact = type !== "note";
        tx.update(ref, {
            ...patch,
            ...nextFields,
            lastActivityAt: now,
            lastActivityType: type,
            ...(isContact && !lead.firstResponseAt ? { firstResponseAt: now } : {}),
            ...(v.kind === "agent" && lead.given && !lead.given.worked ? { given: { ...lead.given, worked: true } } : {}),
            updatedAt: now,
        });
        const by = person(v);
        const label = outcome ? OUTCOME_TEXT[outcome] : "";
        activity(tx, ref, by, now, type, [label, text].filter(Boolean).join(". "), { outcome });
        if (stageChange) {
            activity(tx, ref, by, now, "stage", `${(0, logic_1.stageLabel)(stageChange[0])} → ${(0, logic_1.stageLabel)(stageChange[1])}`, {
                from: stageChange[0],
                to: stageChange[1],
            });
        }
        return { ok: true };
    });
}
exports.logActivity = logActivity;
// ─── Tasks ─────────────────────────────────────────────────────
async function saveTask(deps, v, input) {
    const { db } = deps;
    const now = deps.now();
    return db.runTransaction(async (tx) => {
        var _a, _b;
        const { ref, lead } = await readLead(tx, db, input.leadId);
        requireEdit(lead, v);
        const all = await tx.get(ref.collection("tasks"));
        const tasks = new Map(all.docs.map((d) => [d.id, d.data()]));
        const by = person(v);
        const taskId = typeof input.taskId === "string" ? input.taskId : null;
        let logText = "";
        if (taskId) {
            const cur = tasks.get(taskId);
            if (!cur)
                throw new logic_1.CrmError("not-found", "This task doesn't exist any more.");
            const tref = ref.collection("tasks").doc(taskId);
            if (input.remove === true) {
                tx.delete(tref);
                tasks.delete(taskId);
                logText = `Task removed: ${cur.title}`;
            }
            else {
                const upd = {};
                if (typeof input.title === "string" && input.title.trim()) {
                    upd.title = input.title.trim().slice(0, 120);
                }
                if (input.dueAt !== undefined) {
                    const d = (0, logic_1.asDate)(input.dueAt);
                    if (!d)
                        throw new logic_1.CrmError("invalid-argument", "Pick a due date.", { field: "dueAt" });
                    upd.dueAt = d;
                }
                if (typeof input.done === "boolean" && input.done !== cur.done) {
                    upd.done = input.done;
                    upd.doneAt = input.done ? now : null;
                    logText = input.done ?
                        `Done: ${(_a = upd.title) !== null && _a !== void 0 ? _a : cur.title}` :
                        `Reopened: ${(_b = upd.title) !== null && _b !== void 0 ? _b : cur.title}`;
                }
                tx.update(tref, upd);
                tasks.set(taskId, { ...cur, ...upd });
            }
        }
        else {
            const title = typeof input.title === "string" ? input.title.trim().slice(0, 120) : "";
            const dueAt = (0, logic_1.asDate)(input.dueAt);
            if (!title)
                throw new logic_1.CrmError("invalid-argument", "Name the task.", { field: "title" });
            if (!dueAt)
                throw new logic_1.CrmError("invalid-argument", "Pick a due date.", { field: "dueAt" });
            const tref = ref.collection("tasks").doc();
            tx.set(tref, { title, dueAt, done: false, doneAt: null, createdAt: now, by });
            tasks.set(tref.id, { title, dueAt, done: false });
            logText = `Task added: ${title}`;
        }
        tx.update(ref, { ...(0, logic_1.nextFromTasks)([...tasks.values()]), updatedAt: now });
        if (logText)
            activity(tx, ref, by, now, "task", logText);
        return { ok: true };
    });
}
exports.saveTask = saveTask;
// ─── A partner's lead moves to Sellar ─────────────────────────
/**
 * Moves a partner's lead to Sellar inside a transaction: the lead, every index entry on
 * its number, and a timeline line. `sent` marks a partner's own "Send to Sellar" (the
 * reward if it pays within 12 months is worked out by saathi/shops.ts).
 */
async function releaseInTx(tx, db, ref, lead, by, now, status, reason, text, sent = null) {
    const keys = (0, logic_1.indexKeys)(lead.phone10, lead.gstin);
    const snaps = await Promise.all(keys.map((k) => tx.get(db.doc(`leadIndex/${k}`))));
    const { leadPatch, indexPatches } = (0, logic_1.releaseChanges)(lead, ref.id, snaps.map((s) => (s.exists ? s.data() : null)), now, status, reason, sent);
    tx.update(ref, { ...leadPatch, partners: 0 });
    snaps.forEach((s, i) => {
        const patch = indexPatches[i];
        if (s.exists && patch)
            tx.update(s.ref, patch);
        if (i === 0 && (patch === null || patch === void 0 ? void 0 : patch.agents))
            countPartners(tx, db, patch.agents, ref.id);
    });
    activity(tx, ref, by, now, sent ? "owner" : "hold", text);
}
exports.releaseInTx = releaseInTx;
/**
 * An admin moves a partner's lead to Sellar. Partners use "Send to Sellar"
 * (saathiHandOverShop), which also sets up their reward.
 */
async function releaseLead(deps, v, input) {
    const { db } = deps;
    const now = deps.now();
    const reason = typeof input.reason === "string" ? input.reason.trim().slice(0, 200) : "";
    if (!reason)
        throw new logic_1.CrmError("invalid-argument", "Say why.", { field: "reason" });
    if (v.kind === "caller")
        throw new logic_1.CrmError("permission-denied", "Only Sellar admins can do this.");
    return db.runTransaction(async (tx) => {
        var _a;
        const { ref, lead } = await readLead(tx, db, input.leadId);
        if (v.kind === "agent") {
            if (lead.owner.agentId !== v.uid)
                throw new logic_1.CrmError("permission-denied", "This lead isn't yours.");
            if ((_a = lead.system) === null || _a === void 0 ? void 0 : _a.signedUpAt) {
                throw new logic_1.CrmError("failed-precondition", "This shop has signed up, so it can't be removed.");
            }
        }
        const from = lead.owner.type === "agent" ? lead.owner.agentName : "partner";
        const text = v.kind === "agent" ?
            `Removed by ${v.name}: ${reason}. Moved to Sellar's leads.` :
            `Moved to Sellar by ${v.name} from ${from}: ${reason}.`;
        await releaseInTx(tx, db, ref, lead, person(v), now, "released", reason, text);
        return { ok: true };
    });
}
exports.releaseLead = releaseLead;
/** Old 15-day holds no longer run out: a partner keeps his leads. Kept so old callers still work. */
async function lapseHolds(deps) {
    void deps;
    return 0;
}
exports.lapseHolds = lapseHolds;
// ─── Admin: assign, change owner ───────────────────────────────
function requireAdmin(v) {
    if (v.kind !== "admin")
        throw new logic_1.CrmError("permission-denied", "Only Sellar admins can do this.");
}
async function assignLeads(deps, v, input) {
    requireAdmin(v);
    const { db } = deps;
    const now = deps.now();
    const ids = Array.isArray(input.leadIds) ?
        input.leadIds.filter((x) => typeof x === "string" && !!x && !x.includes("/")) :
        [];
    if (!ids.length || ids.length > 200)
        throw new logic_1.CrmError("invalid-argument", "Pick between 1 and 200 leads.");
    if (input.partnerUid)
        return giveToPartner(deps, v, ids, String(input.partnerUid));
    let assignee = null;
    if (input.assigneeUid) {
        const s = await db.doc(`sellarStaff/${String(input.assigneeUid)}`).get();
        const st = s.data();
        if (!s.exists || (st === null || st === void 0 ? void 0 : st.active) === false || ((st === null || st === void 0 ? void 0 : st.role) !== "caller" && (st === null || st === void 0 ? void 0 : st.role) !== "admin")) {
            throw new logic_1.CrmError("invalid-argument", "That person isn't an active caller.");
        }
        assignee = { uid: s.id, name: (st === null || st === void 0 ? void 0 : st.name) || "Caller", role: (st === null || st === void 0 ? void 0 : st.role) === "admin" ? "admin" : "caller" };
    }
    let updated = 0;
    let skipped = 0;
    for (const id of ids) {
        await db.runTransaction(async (tx) => {
            var _a;
            const { ref, lead } = await readLead(tx, db, id);
            if (lead.owner.type !== "sellar" || ((_a = lead.assignedTo) === null || _a === void 0 ? void 0 : _a.uid) === (assignee === null || assignee === void 0 ? void 0 : assignee.uid)) {
                skipped++;
                return;
            }
            tx.update(ref, { assignedTo: assignee, updatedAt: now });
            activity(tx, ref, person(v), now, "assign", assignee ? `Assigned to ${assignee.name}` : "Unassigned");
            updated++;
        });
    }
    return { updated, skipped };
}
exports.assignLeads = assignLeads;
async function loadPartner(db, uid) {
    var _a;
    if (!uid || uid.includes("/"))
        throw new logic_1.CrmError("invalid-argument", "Pick a partner.");
    const a = await db.doc(`agents/${uid}`).get();
    if (!a.exists)
        throw new logic_1.CrmError("not-found", "That partner doesn't exist.");
    return { id: a.id, name: ((_a = a.data()) === null || _a === void 0 ? void 0 : _a.name) || "Partner" };
}
/**
 * Hands a lead to a partner inside a transaction: he owns it, it leaves any caller's
 * queue, and it shows as "From Sellar" until he works it. A sale from it pays the
 * Sellar-lead rate (saathi/engine.ts).
 */
function giveInTx(tx, db, ref, lead, snaps, agent, by, now) {
    const prev = lead.owner.type === "agent" && lead.owner.agentId ? lead.owner.agentId : null;
    const former = lead.formerAgentIds.filter((x) => x !== agent.id);
    const formerNext = prev && prev !== agent.id && !former.includes(prev) ? [...former, prev] : former;
    let partners = 1;
    snaps.forEach((s, i) => {
        if (!s.exists)
            return;
        const entry = s.data();
        const agents = (0, logic_1.agentsOf)(entry);
        if (prev && agents[prev] === ref.id)
            delete agents[prev];
        agents[agent.id] = ref.id;
        if (i === 0)
            partners = countPartners(tx, db, agents, ref.id);
        tx.update(s.ref, {
            agents,
            ...(entry.leadId === ref.id ? { ownerType: "agent", agentId: agent.id } : {}),
        });
    });
    tx.update(ref, {
        owner: { type: "agent", agentId: agent.id, agentName: agent.name },
        hold: lead.hold ?
            { ...lead.hold, status: "released", endedAt: now, endReason: "Given to another partner" } :
            null,
        formerAgentIds: formerNext,
        sentToSellar: null,
        assignedTo: null,
        given: { at: now, by, worked: false },
        partners,
        updatedAt: now,
    });
}
/** True when the partner already has his own lead on this number (giving him Sellar's would make two). */
function hasOwnLead(snaps, agentId, leadId) {
    return snaps.some((s) => {
        const mine = s.exists ? (0, logic_1.agentsOf)(s.data())[agentId] : undefined;
        return !!mine && mine !== leadId;
    });
}
/** Bulk: gives Sellar's open leads to one partner. Partners' leads, signed-up shops and numbers he has are skipped. */
async function giveToPartner(deps, v, ids, partnerUid) {
    const { db } = deps;
    const now = deps.now();
    const agent = await loadPartner(db, partnerUid);
    const by = person(v);
    let updated = 0;
    let skipped = 0;
    for (const id of ids) {
        await db.runTransaction(async (tx) => {
            var _a;
            const { ref, lead } = await readLead(tx, db, id);
            if (lead.owner.type !== "sellar" || ((_a = lead.system) === null || _a === void 0 ? void 0 : _a.signedUpAt)) {
                skipped++;
                return;
            }
            const keys = (0, logic_1.indexKeys)(lead.phone10, lead.gstin);
            const snaps = await Promise.all(keys.map((k) => tx.get(db.doc(`leadIndex/${k}`))));
            if (hasOwnLead(snaps, agent.id, ref.id)) {
                skipped++;
                return;
            }
            giveInTx(tx, db, ref, lead, snaps, agent, by, now);
            activity(tx, ref, by, now, "owner", `Given to ${agent.name} by ${v.name}.`);
            updated++;
        });
    }
    return { updated, skipped };
}
async function changeOwner(deps, v, input) {
    requireAdmin(v);
    const { db } = deps;
    const now = deps.now();
    const reason = typeof input.reason === "string" ? input.reason.trim().slice(0, 200) : "";
    if (!reason)
        throw new logic_1.CrmError("invalid-argument", "Say why the owner is changing.", { field: "reason" });
    const to = input.to === "sellar" ?
        null :
        typeof input.to === "string" && input.to && !input.to.includes("/") ?
            input.to :
            undefined;
    if (to === undefined)
        throw new logic_1.CrmError("invalid-argument", "Pick the new owner.", { field: "to" });
    const agent = to ? await loadPartner(db, to) : null;
    const agentName = (agent === null || agent === void 0 ? void 0 : agent.name) || "";
    return db.runTransaction(async (tx) => {
        const { ref, lead } = await readLead(tx, db, input.leadId);
        const keys = (0, logic_1.indexKeys)(lead.phone10, lead.gstin);
        const snaps = await Promise.all(keys.map((k) => tx.get(db.doc(`leadIndex/${k}`))));
        const by = person(v);
        const from = lead.owner.type === "agent" ? lead.owner.agentName : "Sellar";
        if (!to) {
            if (lead.owner.type === "sellar") {
                throw new logic_1.CrmError("failed-precondition", "This lead is already Sellar's.");
            }
            await releaseInTx(tx, db, ref, lead, by, now, "released", reason, `Owner changed from ${from} to Sellar by ${v.name}: ${reason}.`);
            return { ok: true };
        }
        else if (agent) {
            if (lead.owner.agentId === agent.id) {
                throw new logic_1.CrmError("failed-precondition", `This lead is already ${agentName}'s.`);
            }
            if (hasOwnLead(snaps, agent.id, ref.id)) {
                throw new logic_1.CrmError("failed-precondition", `${agentName} already has his own lead on this number.`);
            }
            giveInTx(tx, db, ref, lead, snaps, agent, by, now);
        }
        activity(tx, ref, by, now, "owner", `Owner changed from ${from} to ${to ? agentName : "Sellar"} by ${v.name}: ${reason}.`, { reason });
        return { ok: true };
    });
}
exports.changeOwner = changeOwner;
// ─── Partner: leads that went to Sellar ────────────────────────
async function myReleased(deps, v) {
    if (v.kind !== "agent")
        throw new logic_1.CrmError("permission-denied", "Partners only.");
    const q = await deps.db
        .collection("crmLeads")
        .where("formerAgentIds", "array-contains", v.uid)
        .limit(200)
        .get();
    return {
        leads: q.docs.map((d) => {
            var _a, _b, _c, _d, _e, _f, _g, _h, _j, _k, _l, _m, _o;
            const l = d.data();
            const sent = ((_a = l.sentToSellar) === null || _a === void 0 ? void 0 : _a.agentId) === v.uid ? l.sentToSellar : null;
            const mine = ((_b = l.hold) === null || _b === void 0 ? void 0 : _b.agentId) === v.uid;
            return {
                id: d.id,
                businessName: l.businessName,
                name: l.name,
                phone10: l.phone10,
                city: l.city,
                endedAt: sent ?
                    ((_d = (_c = (0, logic_1.asDate)(sent.at)) === null || _c === void 0 ? void 0 : _c.toISOString()) !== null && _d !== void 0 ? _d : null) :
                    mine ? ((_g = (_f = (0, logic_1.asDate)((_e = l.hold) === null || _e === void 0 ? void 0 : _e.endedAt)) === null || _f === void 0 ? void 0 : _f.toISOString()) !== null && _g !== void 0 ? _g : null) : null,
                status: sent ? "sent" : mine ? ((_j = (_h = l.hold) === null || _h === void 0 ? void 0 : _h.status) !== null && _j !== void 0 ? _j : "released") : "released",
                reason: sent ? "Sent to Sellar" : mine ? ((_l = (_k = l.hold) === null || _k === void 0 ? void 0 : _k.endReason) !== null && _l !== void 0 ? _l : null) : null,
                /** Signed up or paid since, so the partner can see whether his reward is on its way. */
                signedUp: !!((_m = l.system) === null || _m === void 0 ? void 0 : _m.signedUpAt),
                paid: !!((_o = l.system) === null || _o === void 0 ? void 0 : _o.paidAt),
            };
        }),
    };
}
exports.myReleased = myReleased;
const str = (x, max = 120) => (typeof x === "string" ? x.trim().replace(/\s+/g, " ").slice(0, max) : "");
const safeKey = (x) => x.toLowerCase().replace(/[/\s]+/g, "_").slice(0, 300);
async function ingest(deps, src) {
    const { db } = deps;
    const now = deps.now();
    const phone10 = (0, phone_1.normalizeIndianPhone)(src.phone);
    if (!phone10)
        return { skipped: "no valid phone" };
    return db.runTransaction(async (tx) => {
        var _a, _b, _c, _d, _e, _f;
        const seenRef = db.doc(`crmSourceSeen/${src.key}`);
        const idxRef = db.doc(`leadIndex/ph_${phone10}`);
        const [seen, idx] = await Promise.all([tx.get(seenRef), tx.get(idxRef)]);
        if (seen.exists)
            return { skipped: "already in the CRM" };
        const existingRef = idx.exists ? db.doc(`crmLeads/${idx.data().leadId}`) : null;
        const existing = existingRef ? await tx.get(existingRef) : null;
        if (existingRef && (existing === null || existing === void 0 ? void 0 : existing.exists)) {
            const lead = existing.data();
            const patch = { updatedAt: now };
            const last = (0, logic_1.asDate)(lead.lastActivityAt);
            if (!last || last < src.at) {
                patch.lastActivityAt = src.at;
                patch.lastActivityType = "system";
            }
            // A partner's lead is marked signed up only by the sign-up code (saathi/shops.ts
            // assignShopOwner): the shop may have used another partner's code.
            if (src.signedUp && lead.owner.type !== "agent") {
                const was = lead.system;
                patch.system = {
                    companyId: (_a = was === null || was === void 0 ? void 0 : was.companyId) !== null && _a !== void 0 ? _a : src.signedUp.companyId,
                    signedUpAt: (_b = was === null || was === void 0 ? void 0 : was.signedUpAt) !== null && _b !== void 0 ? _b : src.signedUp.signedUpAt,
                    reservationUntil: (_c = was === null || was === void 0 ? void 0 : was.reservationUntil) !== null && _c !== void 0 ? _c : null,
                    paidAt: (_d = was === null || was === void 0 ? void 0 : was.paidAt) !== null && _d !== void 0 ? _d : src.signedUp.paidAt,
                    plan: (_e = was === null || was === void 0 ? void 0 : was.plan) !== null && _e !== void 0 ? _e : src.signedUp.plan,
                };
                // A sign-up lead made from step one only had the person's name.
                const placeholder = !lead.businessName || lead.businessName === lead.name || lead.businessName === phone10;
                if (placeholder && src.businessName && src.businessName !== src.name) {
                    patch.businessName = src.businessName;
                }
            }
            if (!lead.email && src.email)
                patch.email = src.email;
            if (!lead.name && src.name)
                patch.name = src.name;
            if (!lead.city && src.city)
                patch.city = src.city;
            tx.update(existingRef, patch);
            activity(tx, existingRef, src.by, src.at, "system", src.text, { sourceKey: src.key });
            tx.set(seenRef, { leadId: existingRef.id, at: now });
            return { leadId: existingRef.id, created: false };
        }
        const ref = db.collection("crmLeads").doc();
        const lead = {
            phone10,
            gstin: null,
            name: src.name,
            businessName: src.businessName || src.name || phone10,
            email: src.email || null,
            city: src.city,
            pincode: null,
            category: null,
            source: src.source,
            sourceDetail: src.sourceDetail,
            metAt: null,
            arrivedAt: src.at,
            owner: { type: "sellar", agentId: null, agentName: null },
            hold: null,
            formerAgentIds: [],
            assignedTo: null,
            stage: "new",
            temperature: src.temperature,
            interestPlan: null,
            expectedValue: 0,
            tags: [],
            followUpAt: null,
            nextStep: null,
            openTasks: 0,
            lastActivityAt: src.at,
            lastActivityType: "created",
            firstResponseAt: null,
            lostReason: null,
            system: (_f = src.signedUp) !== null && _f !== void 0 ? _f : null,
            createdBy: src.by,
            createdAt: src.at,
            updatedAt: now,
        };
        tx.set(ref, { ...lead, legacy: src.legacy });
        tx.set(idxRef, { leadId: ref.id, ownerType: "sellar", agentId: null, formerAgentIds: [] });
        activity(tx, ref, src.by, src.at, "created", src.text, { sourceKey: src.key });
        tx.set(seenRef, { leadId: ref.id, at: now });
        return { leadId: ref.id, created: true };
    });
}
const WEBSITE = { uid: "system", name: "Website", role: "admin" };
const APP_SIGNUP = { uid: "system", name: "App sign-up", role: "admin" };
/** A website enquiry (contacts/{id}). */
async function ingestContact(deps, contactId, data) {
    var _a, _b, _c;
    const message = str(data.message, 1000);
    const page = [data.type, data.sourcePage].filter((x) => typeof x === "string" && x).join(", ");
    const name = str(data.fullName) || str(data.name);
    return ingest(deps, {
        key: `contact_${safeKey(contactId)}`,
        phone: (_a = data.phone) !== null && _a !== void 0 ? _a : data.phoneNumber,
        source: "sellar_website",
        sourceDetail: page || null,
        name,
        businessName: str(data.businessName) || str(data.company),
        email: str(data.email).toLowerCase(),
        city: str(data.city),
        at: (_c = (_b = (0, logic_1.asDate)(data.submittedAt)) !== null && _b !== void 0 ? _b : (0, logic_1.asDate)(data.createdAt)) !== null && _c !== void 0 ? _c : deps.now(),
        text: `Website enquiry${page ? ` (${page})` : ""}${message ? `: ${message}` : ""}`,
        by: WEBSITE,
        temperature: "warm",
        legacy: { collection: "contacts", id: contactId },
    });
}
exports.ingestContact = ingestContact;
/**
 * An app sign-up (leads/{email}). Sign-up writes it twice: after the account form,
 * and when the shop is created. The first makes the lead; the second marks it signed up.
 */
async function ingestSignup(deps, docId, data) {
    var _a, _b, _c, _d, _e, _f, _g, _h, _j;
    const { db } = deps;
    const email = (str(data.email) || docId).toLowerCase();
    const name = str(data.fullName) || str(data.name);
    const phone = (_a = data.phoneNumber) !== null && _a !== void 0 ? _a : data.phone;
    const startedAt = (_d = (_c = (_b = (0, logic_1.asDate)(data.createdAt)) !== null && _b !== void 0 ? _b : (0, logic_1.asDate)(data.startedAt)) !== null && _c !== void 0 ? _c : (0, logic_1.asDate)(data.lastUpdated)) !== null && _d !== void 0 ? _d : deps.now();
    const base = {
        phone,
        source: "sellar_signup",
        sourceDetail: str(data.source) || null,
        name,
        email,
        city: str(data.city),
        by: APP_SIGNUP,
        legacy: { collection: "leads", id: docId },
    };
    const results = [];
    results.push(await ingest(deps, {
        ...base,
        key: `signup_${safeKey(docId)}_started`,
        businessName: str(data.businessName),
        at: startedAt,
        text: `Started signing up in the app${email ? ` with ${email}` : ""}`,
        temperature: "hot",
    }));
    const userId = str(data.userId);
    const completed = str(data.currentStep).toLowerCase() === "completed" || !!userId;
    if (completed) {
        const co = userId ?
            (await db.collection("companies").where("ownerUID", "==", userId).limit(1).get()).docs[0] :
            undefined;
        const c = ((co === null || co === void 0 ? void 0 : co.data()) || {});
        const signedUpAt = (_g = (_f = (_e = (0, logic_1.asDate)(data.convertedAt)) !== null && _e !== void 0 ? _e : (0, logic_1.asDate)(c.createdAt)) !== null && _f !== void 0 ? _f : (0, logic_1.asDate)(data.lastUpdated)) !== null && _g !== void 0 ? _g : deps.now();
        // Old shops don't store when they paid; the sign-up date stands in for it.
        const paid = !!co && (0, phone_1.isPaidShop)(c);
        results.push(await ingest(deps, {
            ...base,
            key: `signup_${safeKey(docId)}_done`,
            businessName: str(c.name) || str(data.businessName),
            at: signedUpAt,
            text: `Signed up in the app${str(c.name) ? ` as ${str(c.name)}` : ""}`,
            temperature: "hot",
            signedUp: {
                companyId: (_h = co === null || co === void 0 ? void 0 : co.id) !== null && _h !== void 0 ? _h : null,
                signedUpAt,
                reservationUntil: null,
                paidAt: paid ? (_j = (0, logic_1.asDate)(c.firstPaidAt)) !== null && _j !== void 0 ? _j : signedUpAt : null,
                plan: paid ? str(c.pack) || null : null,
            },
        }));
    }
    return results;
}
exports.ingestSignup = ingestSignup;
/** Brings in website enquiries and app sign-ups from before the CRM. Safe to run again. */
const PAYMENTS = { uid: "system", name: "Payments", role: "admin" };
const PLAN_NAME = {
    pos_basic: "Calci",
    pos_pro: "POS",
    catalogue_pro: "Catalogue",
    enterprise: "Enterprise",
};
/**
 * A shop's plan is paid (isPaidShop): marks its CRM lead Paid. The lead is found by the
 * shop it signed up as, or else by the owner's phone. The first payment sets paidAt; a later
 * plan change only updates the plan. A partner's hold stops running out.
 */
async function markPaid(deps, companyId, c, at) {
    var _a, _b;
    const { db } = deps;
    if (!(0, phone_1.isPaidShop)(c))
        return { skipped: "not paid" };
    const plan = str(c.pack) || null;
    const phone10 = (0, phone_1.normalizeIndianPhone)((_b = (_a = c.ownerPhoneNumber) !== null && _a !== void 0 ? _a : c.phoneNumber) !== null && _b !== void 0 ? _b : c.phone);
    let leadId = null;
    const byShop = await db.collection("crmLeads").where("system.companyId", "==", companyId).limit(1).get();
    if (!byShop.empty)
        leadId = byShop.docs[0].id;
    else if (phone10) {
        const idx = await db.doc(`leadIndex/ph_${phone10}`).get();
        if (idx.exists)
            leadId = idx.data().leadId;
    }
    if (!leadId)
        return { skipped: "no lead for this shop" };
    const id = leadId;
    const ref = db.doc(`crmLeads/${id}`);
    return db.runTransaction(async (tx) => {
        var _a, _b, _c, _d, _e, _f;
        const snap = await tx.get(ref);
        if (!snap.exists)
            return { skipped: "lead gone" };
        const lead = snap.data();
        const was = lead.system;
        if ((was === null || was === void 0 ? void 0 : was.paidAt) && was.plan === plan)
            return { skipped: "already paid" };
        const first = !(was === null || was === void 0 ? void 0 : was.paidAt);
        const now = deps.now();
        const patch = {
            system: {
                companyId: (_a = was === null || was === void 0 ? void 0 : was.companyId) !== null && _a !== void 0 ? _a : companyId,
                signedUpAt: (_c = (_b = was === null || was === void 0 ? void 0 : was.signedUpAt) !== null && _b !== void 0 ? _b : (0, logic_1.asDate)(c.createdAt)) !== null && _c !== void 0 ? _c : at,
                reservationUntil: (_d = was === null || was === void 0 ? void 0 : was.reservationUntil) !== null && _d !== void 0 ? _d : null,
                paidAt: (_e = was === null || was === void 0 ? void 0 : was.paidAt) !== null && _e !== void 0 ? _e : at,
                plan,
            },
            updatedAt: now,
        };
        if (((_f = lead.hold) === null || _f === void 0 ? void 0 : _f.status) === "active")
            patch["hold.status"] = "signed_up";
        const last = (0, logic_1.asDate)(lead.lastActivityAt);
        if (!last || last < at) {
            patch.lastActivityAt = at;
            patch.lastActivityType = "system";
        }
        tx.update(ref, patch);
        const name = plan ? PLAN_NAME[plan] || plan : "a plan";
        activity(tx, ref, PAYMENTS, at, "system", first ? `Paid for ${name}` : `Plan changed to ${name}`);
        return { leadId: id, created: false };
    });
}
exports.markPaid = markPaid;
async function syncSources(deps, v) {
    requireAdmin(v);
    const { db } = deps;
    const tally = () => ({ added: 0, updated: 0, skipped: 0 });
    const out = { website: tally(), signup: tally(), paid: tally() };
    const count = (t, r) => {
        if ("skipped" in r)
            t.skipped++;
        else if (r.created)
            t.added++;
        else
            t.updated++;
    };
    const time = (d, ...keys) => {
        for (const k of keys) {
            const x = (0, logic_1.asDate)(d[k]);
            if (x)
                return x.getTime();
        }
        return 0;
    };
    // Oldest first, so the first to arrive makes the lead and later ones join its timeline.
    const [contacts, signups] = await Promise.all([db.collection("contacts").get(), db.collection("leads").get()]);
    const jobs = [
        ...contacts.docs.map((d) => {
            var _a;
            return ({
                phone: (0, phone_1.normalizeIndianPhone)((_a = d.data().phone) !== null && _a !== void 0 ? _a : d.data().phoneNumber) || `contact:${d.id}`,
                at: time(d.data(), "submittedAt", "createdAt"),
                run: async () => count(out.website, await ingestContact(deps, d.id, d.data())),
            });
        }),
        ...signups.docs.map((d) => {
            var _a;
            return ({
                phone: (0, phone_1.normalizeIndianPhone)((_a = d.data().phoneNumber) !== null && _a !== void 0 ? _a : d.data().phone) || `signup:${d.id}`,
                at: time(d.data(), "createdAt", "lastUpdated"),
                run: async () => {
                    for (const r of await ingestSignup(deps, d.id, d.data()))
                        count(out.signup, r);
                },
            });
        }),
    ];
    // One number's events run in order, oldest first, so the first to arrive makes the lead;
    // different numbers run a few at a time.
    const byPhone = new Map();
    for (const j of jobs)
        byPhone.set(j.phone, [...(byPhone.get(j.phone) || []), j]);
    const groups = [...byPhone.values()].map((g) => g.sort((a, b) => a.at - b.at));
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(SYNC_PARALLEL, groups.length) }, async () => {
        while (next < groups.length) {
            for (const j of groups[next++])
                await j.run();
        }
    }));
    // Then paid shops, so leads made above get their Paid stage too.
    const paidShops = (await db.collection("companies").where("isTrial", "==", false).get()).docs.filter((d) => (0, phone_1.isPaidShop)(d.data()));
    let k = 0;
    await Promise.all(Array.from({ length: Math.min(SYNC_PARALLEL, paidShops.length) }, async () => {
        var _a, _b, _c;
        while (k < paidShops.length) {
            const d = paidShops[k++];
            const x = d.data();
            const at = (_c = (_b = (_a = (0, logic_1.asDate)(x.firstPaidAt)) !== null && _a !== void 0 ? _a : (0, logic_1.asDate)(x.lastCommissionPaidAt)) !== null && _b !== void 0 ? _b : (0, logic_1.asDate)(x.createdAt)) !== null && _c !== void 0 ? _c : deps.now();
            count(out.paid, await markPaid(deps, d.id, x, at));
        }
    }));
    return out;
}
exports.syncSources = syncSources;
const SYNC_PARALLEL = 6;
//# sourceMappingURL=service.js.map