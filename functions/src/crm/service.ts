// CRM handlers. Each takes the database and a clock so the same code runs in
// Cloud Functions and against the in-memory store in the tests. Every write
// that touches ownership happens inside one transaction with leadIndex. Any
// number of partners can have their own lead on a number (leadIndex.agents);
// a partner can't add the same number twice, and nobody can add a shop that
// already signed up. The code a shop signs up with decides its owner
// (saathi/shops.ts).
import type {firestore} from "firebase-admin";
import {isPaidShop, normalizeGstin, normalizeIndianPhone} from "../shared/phone";
import {
    CrmError,
    NewLeadFields,
    agentsOf,
    asDate,
    canEdit,
    canRead,
    classifyNumber,
    indexKeys,
    istDayKey,
    nextFromTasks,
    parseNewLead,
    parsePatch,
    releaseChanges,
    stageLabel,
} from "./logic";
import {
    ActivityType,
    CheckResult,
    CrmSettings,
    DEFAULT_SETTINGS,
    IndexEntry,
    LOGGABLE,
    Lead,
    LeadSystem,
    OUTCOMES,
    Outcome,
    Person,
    Source,
    Viewer,
} from "./types";

type Db = firestore.Firestore;
type Tx = firestore.Transaction;
type Ref = firestore.DocumentReference;

export interface Deps {
    db: Db;
    now: () => Date;
    /** Settings from a short-lived cache; falls back to reading crmSettings/main. */
    settings?: () => Promise<CrmSettings>;
}

const settingsOf = (deps: Deps) => (deps.settings ? deps.settings() : loadSettings(deps.db));

const person = (v: Viewer): Person => ({uid: v.uid, name: v.name, role: v.kind});

const OUTCOME_TEXT: Record<Outcome, string> = {
    interested: "Interested",
    call_back: "Asked to call back",
    no_answer: "No answer",
    busy: "Busy",
    not_interested: "Not interested",
    wrong_number: "Wrong number",
};

export async function loadSettings(db: Db): Promise<CrmSettings> {
    const snap = await db.doc("crmSettings/main").get();
    const d = (snap.exists ? snap.data() : {}) as Partial<CrmSettings>;
    return {
        holdDays: typeof d.holdDays === "number" && d.holdDays > 0 ? d.holdDays : DEFAULT_SETTINGS.holdDays,
        dailyCap: typeof d.dailyCap === "number" && d.dailyCap > 0 ? d.dailyCap : DEFAULT_SETTINGS.dailyCap,
        planPrices: {...DEFAULT_SETTINGS.planPrices, ...(d.planPrices || {})},
    };
}

function activity(
    tx: Tx,
    leadRef: Ref,
    by: Person,
    at: Date,
    type: ActivityType,
    text: string,
    extra: Record<string, unknown> = {},
) {
    tx.set(leadRef.collection("activities").doc(), {type, text, at, by, outcome: null, ...extra});
}

async function readLead(tx: Tx, db: Db, leadId: unknown): Promise<{ref: Ref; lead: Lead}> {
    if (typeof leadId !== "string" || !leadId || leadId.includes("/")) {
        throw new CrmError("invalid-argument", "Missing lead.");
    }
    const ref = db.doc(`crmLeads/${leadId}`);
    const snap = await tx.get(ref);
    if (!snap.exists) throw new CrmError("not-found", "This lead doesn't exist any more.");
    return {ref, lead: snap.data() as Lead};
}

function requireEdit(lead: Lead, v: Viewer) {
    if (!canRead(lead, v)) throw new CrmError("permission-denied", "This lead isn't yours.");
    if (!canEdit(lead, v)) {
        throw new CrmError("permission-denied", "Your hold on this lead has ended, so you can't change it.");
    }
}

// ─── Check number ──────────────────────────────────────────────

/**
 * A Sellar shop already uses this number: from the sign-up index (every shop since sign-up
 * checks began, and older ones once migrateToEnterpriseLite ran), else the owner's phone on
 * the shop. Covers customers from before the CRM, even before go-live step "2. Shops" ran.
 */
export async function shopWithPhone(db: Db, phone10: string): Promise<string | null> {
    const idx = await db.doc(`signupIndex/phone:91${phone10}`).get();
    if (idx.exists) return String(idx.data()?.companyId || "") || "shop";
    const q = await db.collection("companies")
        .where("ownerPhoneNumber", "in", [phone10, `91${phone10}`, `+91${phone10}`])
        .limit(1)
        .get();
    return q.empty ? null : q.docs[0].id;
}

const CUSTOMER: CheckResult = {status: "signed_up", message: "This shop already uses Sellar."};

export async function checkNumber(
    deps: Deps,
    v: Viewer,
    input: {phone?: unknown; gstin?: unknown},
): Promise<CheckResult> {
    const {db} = deps;
    let key: string | null = null;
    if (input.phone !== undefined && input.phone !== null && input.phone !== "") {
        const p = normalizeIndianPhone(input.phone);
        if (!p) return {status: "invalid", message: "Enter a 10-digit mobile number starting with 6, 7, 8 or 9."};
        key = `ph_${p}`;
    } else if (input.gstin) {
        const g = normalizeGstin(input.gstin);
        if (!g) return {status: "invalid", message: "GSTIN should look like 08ABCDE1234F1Z5."};
        key = `gst_${g}`;
    }
    if (!key) throw new CrmError("invalid-argument", "Enter a phone number or GSTIN.");
    const idx = await db.doc(`leadIndex/${key}`).get();
    const entry = idx.exists ? (idx.data() as IndexEntry) : null;
    const leadSnap = entry ? await db.doc(`crmLeads/${entry.leadId}`).get() : null;
    const check = classifyNumber(entry, leadSnap?.exists ? (leadSnap.data() as Lead) : null, v);
    // An old customer with no lead yet is refused to partners too.
    const isPhone = key.startsWith("ph_");
    if (v.kind === "agent" && check.status === "free" && isPhone && (await shopWithPhone(db, key.slice(3)))) {
        return CUSTOMER;
    }
    return check;
}

// ─── Create ────────────────────────────────────────────────────

export async function createLead(deps: Deps, v: Viewer, input: Record<string, unknown>) {
    const settings = await settingsOf(deps);
    const f = parseNewLead(input, settings);
    const r = await insertLead(deps, v, f, settings, deps.now());
    return {...r, dailyCap: settings.dailyCap};
}

interface InsertOpts {
    /** Default: "agent" for partners, "sellar_calling" for the Sellar team. */
    source?: Source;
    sourceDetail?: string | null;
    /** First line of the timeline, e.g. "Imported by Priya from expo.csv." */
    createdText?: string;
}

/**
 * One lead in one transaction: index check, the partner's daily cap, the lead,
 * its index entries, the day counter, the first activities and a task.
 * Shared by a single add and by import.
 */
/**
 * Every partner's lead on a number carries how many partners have it ("2 other partners have
 * this lead"). Writes the count to each lead in the map except `skip` (written by the caller).
 */
function countPartners(tx: Tx, db: Db, agents: Record<string, string>, skip: string | null = null): number {
    const ids = [...new Set(Object.values(agents))];
    for (const id of ids) if (id !== skip) tx.set(db.doc(`crmLeads/${id}`), {partners: ids.length}, {merge: true});
    return ids.length;
}

async function insertLead(
    deps: Deps,
    v: Viewer,
    f: NewLeadFields,
    settings: CrmSettings,
    now: Date,
    opts: InsertOpts = {},
) {
    const {db} = deps;
    const day = istDayKey(now);
    if (v.kind === "agent" && (await shopWithPhone(db, f.phone10))) {
        throw new CrmError("already-exists", CUSTOMER.message, {check: CUSTOMER, field: "phone"});
    }

    return db.runTransaction(async (tx) => {
        const keys = indexKeys(f.phone10, f.gstin);
        const snaps = await Promise.all(keys.map((k) => tx.get(db.doc(`leadIndex/${k}`))));
        const isAgentAdd = v.kind === "agent";
        for (const hit of snaps) {
            if (!hit.exists) continue;
            const entry = hit.data() as IndexEntry;
            const ls = await tx.get(db.doc(`crmLeads/${entry.leadId}`));
            const check = classifyNumber(entry, ls.exists ? (ls.data() as Lead) : null, v);
            // Partners may add a number other partners (or Sellar) have; never twice, never a shop that signed up.
            if (isAgentAdd && check.status === "free") continue;
            throw new CrmError("already-exists", check.message, {
                check,
                field: hit.id.startsWith("gst_") ? "gstin" : "phone",
            });
        }

        let dayRef: Ref | null = null;
        let added = 0;
        if (v.kind === "agent") {
            dayRef = db.doc(`agents/${v.uid}/crmDays/${day}`);
            const ds = await tx.get(dayRef);
            added = (ds.exists ? (ds.data()?.added as number) : 0) || 0;
            if (added >= settings.dailyCap) {
                throw new CrmError(
                    "resource-exhausted",
                    `You've added ${settings.dailyCap} leads today. You can add more after midnight.`,
                    {cap: settings.dailyCap},
                );
            }
        }

        const ref = db.collection("crmLeads").doc();
        const by = person(v);
        const isAgent = v.kind === "agent";
        const source: Source = opts.source ?? (isAgent ? "agent" : "sellar_calling");
        const lead: Lead = {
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
                {type: "agent", agentId: v.uid, agentName: v.name} :
                {type: "sellar", agentId: null, agentName: null},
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
            const was = snap.exists ? (snap.data() as IndexEntry) : null;
            const agents = agentsOf(was);
            if (isAgent) agents[v.uid] = ref.id;
            // The phone number's partners are the ones counted on each lead.
            if (i === 0 && isAgent) partners = countPartners(tx, db, agents, ref.id);
            // The first lead on a number is its main lead; later partners only join the map.
            const entry: IndexEntry = was ?
                {...was, formerAgentIds: was.formerAgentIds || [], agents} :
                {leadId: ref.id, ownerType: lead.owner.type, agentId: lead.owner.agentId, formerAgentIds: [], agents};
            tx.set(db.doc(`leadIndex/${keys[i]}`), entry);
        });
        tx.set(ref, isAgent ? {...lead, partners} : lead);
        if (dayRef) tx.set(dayRef, {added: added + 1, day});

        const createdText = opts.createdText ?? `Added by ${v.name}.`;
        activity(tx, ref, by, now, "created", createdText);
        if (f.note) activity(tx, ref, by, now, "note", f.note);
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
        const others = isAgent ? Math.max(0, ...snaps.map((x) => Object.keys(agentsOf(
            x.exists ? (x.data() as IndexEntry) : null,
        )).length)) : 0;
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
export const IMPORT_MAX_ROWS = 200;
/** Rows a Sellar admin's import adds at the same time. */
const IMPORT_PARALLEL = 5;

export type ImportStatus = "ready" | "added" | "duplicate" | "invalid" | "repeated" | "over_cap";
export interface ImportRowResult {
    row: number;
    status: ImportStatus;
    message: string;
    field?: string;
    leadId?: string;
}

/**
 * Bulk add from a spreadsheet. `dryRun` checks every row without writing (the
 * preview); otherwise each good row is added through the same transaction as a
 * single add, so duplicates and the partner's 50-a-day cap all still apply.
 * Partners import as their own leads; Sellar admins import Sellar leads
 * (source "Import"). Callers can't import.
 */
export async function importLeads(deps: Deps, v: Viewer, input: Record<string, unknown>) {
    const {db} = deps;
    if (v.kind === "caller") throw new CrmError("permission-denied", "Ask a Sellar admin to import leads.");
    const rows = input.rows;
    if (!Array.isArray(rows) || !rows.length) throw new CrmError("invalid-argument", "The file has no rows to import.");
    if (rows.length > IMPORT_MAX_ROWS) {
        throw new CrmError("invalid-argument", `Send at most ${IMPORT_MAX_ROWS} rows at a time.`);
    }
    const dryRun = input.dryRun === true;
    const fileName = typeof input.fileName === "string" ? input.fileName.trim().slice(0, 80) : "";
    const settings = await settingsOf(deps);
    const now = deps.now();
    const isAgent = v.kind === "agent";

    let capLeft = Infinity;
    if (isAgent) {
        const ds = await db.doc(`agents/${v.uid}/crmDays/${istDayKey(now)}`).get();
        const added = (ds.exists ? (ds.data()?.added as number) : 0) || 0;
        capLeft = Math.max(0, settings.dailyCap - added);
    }
    const overCap = `Over today's limit of ${settings.dailyCap} new leads. Import this row tomorrow.`;

    // Pass 1: parse, and catch the same number twice in this batch.
    const results: ImportRowResult[] = [];
    const good: {i: number; f: NewLeadFields; keys: string[]}[] = [];
    const seen = new Map<string, number>();
    rows.forEach((raw, i) => {
        const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
        const row = typeof r.row === "number" && r.row > 0 ? Math.floor(r.row) : i + 1;
        results.push({row, status: "ready", message: ""});
        let f: NewLeadFields;
        try {
            f = parseNewLead(r, settings);
        } catch (e) {
            if (!(e instanceof CrmError)) throw e;
            results[i] = {row, status: "invalid", message: e.message, field: e.details?.field as string | undefined};
            return;
        }
        const keys = indexKeys(f.phone10, f.gstin);
        const first = keys.map((k) => seen.get(k)).find((x) => x !== undefined);
        if (first !== undefined) {
            results[i] = {row, status: "repeated", message: `Same number or GSTIN as row ${first}.`};
            return;
        }
        keys.forEach((k) => seen.set(k, row));
        good.push({i, f, keys});
    });

    if (dryRun) {
        // Pass 2: look every number up at once, then hand out the day's cap in file order.
        const hits = await Promise.all(good.map(async ({keys}) => {
            const snaps = await Promise.all(keys.map((k) => db.doc(`leadIndex/${k}`).get()));
            for (const hit of snaps) {
                if (!hit.exists) continue;
                const entry = hit.data() as IndexEntry;
                const ls = await db.doc(`crmLeads/${entry.leadId}`).get();
                const check = classifyNumber(entry, ls.exists ? (ls.data() as Lead) : null, v);
                if (!(isAgent && check.status === "free")) return check;
            }
            if (isAgent && keys[0] && (await shopWithPhone(db, keys[0].slice(3)))) return CUSTOMER;
            return null;
        }));
        good.forEach(({i}, n) => {
            const check = hits[n];
            if (check) results[i] = {...results[i], status: "duplicate", message: check.message};
            else if (capLeft <= 0) results[i] = {...results[i], status: "over_cap", message: overCap};
            else {
                capLeft--;
                results[i] = {...results[i], message: "Ready to add."};
            }
        });
        return {results, dailyCap: settings.dailyCap, capLeft: isFinite(capLeft) ? capLeft : null};
    }

    const opts: InsertOpts = isAgent ?
        {source: "agent", sourceDetail: fileName ? `Import: ${fileName}` : "Import",
            createdText: `Imported by ${v.name}${fileName ? ` from ${fileName}` : ""}.`} :
        {source: "sellar_import", sourceDetail: fileName || null,
            createdText: `Imported by ${v.name}${fileName ? ` from ${fileName}` : ""}.`};
    // One transaction per row, so a clash only skips that row. Partners go in file
    // order, one at a time, because every row bumps the same day counter; Sellar's
    // rows have no counter, so a few run side by side (the database is far from
    // the function, and one at a time is slow).
    const addOne = async ({i, f}: {i: number; f: NewLeadFields}) => {
        if (capLeft <= 0) {
            results[i] = {...results[i], status: "over_cap", message: overCap};
            return;
        }
        try {
            const r = await insertLead(deps, v, f, settings, now, opts);
            results[i] = {...results[i], status: "added", message: "Added.", leadId: r.leadId};
            capLeft--;
        } catch (e) {
            if (!(e instanceof CrmError)) throw e;
            if (e.code === "resource-exhausted") {
                capLeft = 0;
                results[i] = {...results[i], status: "over_cap", message: overCap};
            } else {
                const status: ImportStatus = e.code === "already-exists" ? "duplicate" : "invalid";
                results[i] = {...results[i], status, message: e.message};
            }
        }
    };
    const lanes = isAgent ? 1 : IMPORT_PARALLEL;
    let next = 0;
    await Promise.all(Array.from({length: Math.min(lanes, good.length)}, async () => {
        while (next < good.length) await addOne(good[next++]);
    }));
    return {results, dailyCap: settings.dailyCap, capLeft: isFinite(capLeft) ? capLeft : null};
}

// ─── Update fields ─────────────────────────────────────────────

export async function updateLead(deps: Deps, v: Viewer, input: Record<string, unknown>) {
    const {db} = deps;
    const settings = await settingsOf(deps);
    const now = deps.now();
    return db.runTransaction(async (tx) => {
        const {ref, lead} = await readLead(tx, db, input.leadId);
        requireEdit(lead, v);
        const {patch, changes, stageChange, newGstin} = parsePatch(input, lead, settings);
        let gstEntry: IndexEntry | null = null;
        if (newGstin) {
            const gs = await tx.get(db.doc(`leadIndex/gst_${newGstin}`));
            gstEntry = gs.exists ? (gs.data() as IndexEntry) : null;
            if (gstEntry && gstEntry.leadId !== ref.id) {
                const main = await tx.get(db.doc(`crmLeads/${gstEntry.leadId}`));
                const ml = main.exists ? (main.data() as Lead) : null;
                const mine = lead.owner.type === "agent" && lead.owner.agentId ?
                    agentsOf(gstEntry)[lead.owner.agentId] :
                    undefined;
                // Another partner's lead may share the GSTIN; a signed-up shop, Sellar's lead or your other lead can't.
                if (ml?.system?.signedUpAt || lead.owner.type !== "agent" || (mine && mine !== ref.id)) {
                    throw new CrmError("already-exists", "Another lead already has this GSTIN.", {field: "gstin"});
                }
            }
        }
        if (!changes.length && !stageChange) return {changed: false};
        tx.update(ref, {...patch, updatedAt: now});
        if (newGstin) {
            const agents = agentsOf(gstEntry);
            if (lead.owner.type === "agent" && lead.owner.agentId) agents[lead.owner.agentId] = ref.id;
            tx.set(db.doc(`leadIndex/gst_${newGstin}`), gstEntry ?
                {...gstEntry, agents} :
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
            activity(
                tx,
                ref,
                by,
                now,
                "stage",
                `${stageLabel(stageChange[0])} → ${stageLabel(stageChange[1])}${why}`,
                {from: stageChange[0], to: stageChange[1]},
            );
        }
        if (changes.length) activity(tx, ref, by, now, "edit", `Changed ${changes.join(", ").toLowerCase()}`);
        return {changed: true};
    });
}

// ─── Log a call, WhatsApp, visit or note ───────────────────────

export async function logActivity(deps: Deps, v: Viewer, input: Record<string, unknown>) {
    const {db} = deps;
    const settings = await settingsOf(deps);
    const now = deps.now();
    const type = input.type as ActivityType;
    if (!LOGGABLE.includes(type)) {
        throw new CrmError("invalid-argument", "Pick call, WhatsApp, visit or note.", {field: "type"});
    }
    let outcome: Outcome | null = null;
    if (input.outcome) {
        if (type === "note" || !(OUTCOMES as readonly string[]).includes(input.outcome as string)) {
            throw new CrmError("invalid-argument", "Invalid outcome.", {field: "outcome"});
        }
        outcome = input.outcome as Outcome;
    }
    const text = typeof input.text === "string" ? input.text.trim().slice(0, 1000) : "";
    if (!text && !outcome) {
        throw new CrmError("invalid-argument", "Add a note or pick what happened.", {field: "text"});
    }
    const next = input.next as {title?: unknown; dueAt?: unknown} | undefined;
    const nextDue = next ? asDate(next.dueAt) : null;
    if (next && !nextDue) throw new CrmError("invalid-argument", "Pick when to follow up.", {field: "next"});

    return db.runTransaction(async (tx) => {
        const {ref, lead} = await readLead(tx, db, input.leadId);
        requireEdit(lead, v);
        const stageInput =
            input.stage ??
            (outcome === "not_interested" && !lead.system?.signedUpAt ? "not_interested" : undefined);
        const {patch, stageChange} =
            stageInput !== undefined ?
                parsePatch({stage: stageInput}, lead, settings) :
                {patch: {}, stageChange: null};

        let nextFields = {};
        if (nextDue) {
            const ts = await tx.get(ref.collection("tasks").where("done", "==", false));
            const t = next?.title;
            const title = (typeof t === "string" && t.trim().slice(0, 120)) || "Follow up";
            const open = ts.docs.map((d) => d.data() as {title: string; dueAt: unknown; done: boolean});
            nextFields = nextFromTasks([...open, {title, dueAt: nextDue, done: false}]);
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
            ...(isContact && !lead.firstResponseAt ? {firstResponseAt: now} : {}),
            ...(v.kind === "agent" && lead.given && !lead.given.worked ? {given: {...lead.given, worked: true}} : {}),
            updatedAt: now,
        });
        const by = person(v);
        const label = outcome ? OUTCOME_TEXT[outcome] : "";
        activity(tx, ref, by, now, type, [label, text].filter(Boolean).join(". "), {outcome});
        if (stageChange) {
            activity(tx, ref, by, now, "stage", `${stageLabel(stageChange[0])} → ${stageLabel(stageChange[1])}`, {
                from: stageChange[0],
                to: stageChange[1],
            });
        }
        return {ok: true};
    });
}

// ─── Tasks ─────────────────────────────────────────────────────

export async function saveTask(deps: Deps, v: Viewer, input: Record<string, unknown>) {
    const {db} = deps;
    const now = deps.now();
    return db.runTransaction(async (tx) => {
        const {ref, lead} = await readLead(tx, db, input.leadId);
        requireEdit(lead, v);
        const all = await tx.get(ref.collection("tasks"));
        const tasks = new Map(
            all.docs.map((d) => [d.id, d.data() as {title: string; dueAt: unknown; done: boolean}]),
        );
        const by = person(v);
        const taskId = typeof input.taskId === "string" ? input.taskId : null;
        let logText = "";

        if (taskId) {
            const cur = tasks.get(taskId);
            if (!cur) throw new CrmError("not-found", "This task doesn't exist any more.");
            const tref = ref.collection("tasks").doc(taskId);
            if (input.remove === true) {
                tx.delete(tref);
                tasks.delete(taskId);
                logText = `Task removed: ${cur.title}`;
            } else {
                const upd: Record<string, unknown> = {};
                if (typeof input.title === "string" && input.title.trim()) {
                    upd.title = input.title.trim().slice(0, 120);
                }
                if (input.dueAt !== undefined) {
                    const d = asDate(input.dueAt);
                    if (!d) throw new CrmError("invalid-argument", "Pick a due date.", {field: "dueAt"});
                    upd.dueAt = d;
                }
                if (typeof input.done === "boolean" && input.done !== cur.done) {
                    upd.done = input.done;
                    upd.doneAt = input.done ? now : null;
                    logText = input.done ?
                        `Done: ${upd.title ?? cur.title}` :
                        `Reopened: ${upd.title ?? cur.title}`;
                }
                tx.update(tref, upd as firestore.UpdateData<firestore.DocumentData>);
                tasks.set(taskId, {...cur, ...(upd as object)});
            }
        } else {
            const title = typeof input.title === "string" ? input.title.trim().slice(0, 120) : "";
            const dueAt = asDate(input.dueAt);
            if (!title) throw new CrmError("invalid-argument", "Name the task.", {field: "title"});
            if (!dueAt) throw new CrmError("invalid-argument", "Pick a due date.", {field: "dueAt"});
            const tref = ref.collection("tasks").doc();
            tx.set(tref, {title, dueAt, done: false, doneAt: null, createdAt: now, by});
            tasks.set(tref.id, {title, dueAt, done: false});
            logText = `Task added: ${title}`;
        }
        tx.update(ref, {...nextFromTasks([...tasks.values()]), updatedAt: now});
        if (logText) activity(tx, ref, by, now, "task", logText);
        return {ok: true};
    });
}

// ─── A partner's lead moves to Sellar ─────────────────────────

/**
 * Moves a partner's lead to Sellar inside a transaction: the lead, every index entry on
 * its number, and a timeline line. `sent` marks a partner's own "Send to Sellar" (the
 * reward if it pays within 12 months is worked out by saathi/shops.ts).
 */
export async function releaseInTx(
    tx: Tx,
    db: Db,
    ref: Ref,
    lead: Lead,
    by: Person,
    now: Date,
    status: "lapsed" | "released",
    reason: string,
    text: string,
    sent: {at: Date; name: string} | null = null,
) {
    const keys = indexKeys(lead.phone10, lead.gstin);
    const snaps = await Promise.all(keys.map((k) => tx.get(db.doc(`leadIndex/${k}`))));
    const {leadPatch, indexPatches} = releaseChanges(
        lead,
        ref.id,
        snaps.map((s) => (s.exists ? (s.data() as IndexEntry) : null)),
        now,
        status,
        reason,
        sent,
    );
    tx.update(ref, {...leadPatch, partners: 0});
    snaps.forEach((s, i) => {
        const patch = indexPatches[i];
        if (s.exists && patch) tx.update(s.ref, patch);
        if (i === 0 && patch?.agents) countPartners(tx, db, patch.agents, ref.id);
    });
    activity(tx, ref, by, now, sent ? "owner" : "hold", text);
}

/**
 * An admin moves a partner's lead to Sellar. Partners use "Send to Sellar"
 * (saathiHandOverShop), which also sets up their reward.
 */
export async function releaseLead(deps: Deps, v: Viewer, input: Record<string, unknown>) {
    const {db} = deps;
    const now = deps.now();
    const reason = typeof input.reason === "string" ? input.reason.trim().slice(0, 200) : "";
    if (!reason) throw new CrmError("invalid-argument", "Say why.", {field: "reason"});
    if (v.kind === "caller") throw new CrmError("permission-denied", "Only Sellar admins can do this.");
    return db.runTransaction(async (tx) => {
        const {ref, lead} = await readLead(tx, db, input.leadId);
        if (v.kind === "agent") {
            if (lead.owner.agentId !== v.uid) throw new CrmError("permission-denied", "This lead isn't yours.");
            if (lead.system?.signedUpAt) {
                throw new CrmError("failed-precondition", "This shop has signed up, so it can't be removed.");
            }
        }
        const from = lead.owner.type === "agent" ? lead.owner.agentName : "partner";
        const text =
            v.kind === "agent" ?
                `Removed by ${v.name}: ${reason}. Moved to Sellar's leads.` :
                `Moved to Sellar by ${v.name} from ${from}: ${reason}.`;
        await releaseInTx(tx, db, ref, lead, person(v), now, "released", reason, text);
        return {ok: true};
    });
}

/** Old 15-day holds no longer run out: a partner keeps his leads. Kept so old callers still work. */
export async function lapseHolds(deps: Deps): Promise<number> {
    void deps;
    return 0;
}

// ─── Admin: assign, change owner ───────────────────────────────

function requireAdmin(v: Viewer) {
    if (v.kind !== "admin") throw new CrmError("permission-denied", "Only Sellar admins can do this.");
}

export async function assignLeads(deps: Deps, v: Viewer, input: Record<string, unknown>) {
    requireAdmin(v);
    const {db} = deps;
    const now = deps.now();
    const ids = Array.isArray(input.leadIds) ?
        input.leadIds.filter((x): x is string => typeof x === "string" && !!x && !x.includes("/")) :
        [];
    if (!ids.length || ids.length > 200) throw new CrmError("invalid-argument", "Pick between 1 and 200 leads.");
    if (input.partnerUid) return giveToPartner(deps, v, ids, String(input.partnerUid));
    let assignee: Person | null = null;
    if (input.assigneeUid) {
        const s = await db.doc(`sellarStaff/${String(input.assigneeUid)}`).get();
        const st = s.data() as {name?: string; role?: string; active?: boolean} | undefined;
        if (!s.exists || st?.active === false || (st?.role !== "caller" && st?.role !== "admin")) {
            throw new CrmError("invalid-argument", "That person isn't an active caller.");
        }
        assignee = {uid: s.id, name: st?.name || "Caller", role: st?.role === "admin" ? "admin" : "caller"};
    }
    let updated = 0;
    let skipped = 0;
    for (const id of ids) {
        await db.runTransaction(async (tx) => {
            const {ref, lead} = await readLead(tx, db, id);
            if (lead.owner.type !== "sellar" || lead.assignedTo?.uid === assignee?.uid) {
                skipped++;
                return;
            }
            tx.update(ref, {assignedTo: assignee, updatedAt: now});
            activity(tx, ref, person(v), now, "assign", assignee ? `Assigned to ${assignee.name}` : "Unassigned");
            updated++;
        });
    }
    return {updated, skipped};
}

async function loadPartner(db: Db, uid: string): Promise<{id: string; name: string}> {
    if (!uid || uid.includes("/")) throw new CrmError("invalid-argument", "Pick a partner.");
    const a = await db.doc(`agents/${uid}`).get();
    if (!a.exists) throw new CrmError("not-found", "That partner doesn't exist.");
    return {id: a.id, name: (a.data()?.name as string) || "Partner"};
}

/**
 * Hands a lead to a partner inside a transaction: he owns it, it leaves any caller's
 * queue, and it shows as "From Sellar" until he works it. A sale from it pays the
 * Sellar-lead rate (saathi/engine.ts).
 */
function giveInTx(
    tx: Tx,
    db: Db,
    ref: Ref,
    lead: Lead,
    snaps: firestore.DocumentSnapshot[],
    agent: {id: string; name: string},
    by: Person,
    now: Date,
) {
    const prev = lead.owner.type === "agent" && lead.owner.agentId ? lead.owner.agentId : null;
    const former = lead.formerAgentIds.filter((x) => x !== agent.id);
    const formerNext = prev && prev !== agent.id && !former.includes(prev) ? [...former, prev] : former;
    let partners = 1;
    snaps.forEach((s, i) => {
        if (!s.exists) return;
        const entry = s.data() as IndexEntry;
        const agents = agentsOf(entry);
        if (prev && agents[prev] === ref.id) delete agents[prev];
        agents[agent.id] = ref.id;
        if (i === 0) partners = countPartners(tx, db, agents, ref.id);
        tx.update(s.ref, {
            agents,
            ...(entry.leadId === ref.id ? {ownerType: "agent", agentId: agent.id} : {}),
        });
    });
    tx.update(ref, {
        owner: {type: "agent", agentId: agent.id, agentName: agent.name},
        hold: lead.hold ?
            {...lead.hold, status: "released", endedAt: now, endReason: "Given to another partner"} :
            null,
        formerAgentIds: formerNext,
        sentToSellar: null,
        assignedTo: null,
        given: {at: now, by, worked: false},
        partners,
        updatedAt: now,
    });
}

/** True when the partner already has his own lead on this number (giving him Sellar's would make two). */
function hasOwnLead(snaps: firestore.DocumentSnapshot[], agentId: string, leadId: string) {
    return snaps.some((s) => {
        const mine = s.exists ? agentsOf(s.data() as IndexEntry)[agentId] : undefined;
        return !!mine && mine !== leadId;
    });
}

/** Bulk: gives Sellar's open leads to one partner. Partners' leads, signed-up shops and numbers he has are skipped. */
async function giveToPartner(deps: Deps, v: Viewer, ids: string[], partnerUid: string) {
    const {db} = deps;
    const now = deps.now();
    const agent = await loadPartner(db, partnerUid);
    const by = person(v);
    let updated = 0;
    let skipped = 0;
    for (const id of ids) {
        await db.runTransaction(async (tx) => {
            const {ref, lead} = await readLead(tx, db, id);
            if (lead.owner.type !== "sellar" || lead.system?.signedUpAt) {
                skipped++;
                return;
            }
            const keys = indexKeys(lead.phone10, lead.gstin);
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
    return {updated, skipped};
}

export async function changeOwner(deps: Deps, v: Viewer, input: Record<string, unknown>) {
    requireAdmin(v);
    const {db} = deps;
    const now = deps.now();
    const reason = typeof input.reason === "string" ? input.reason.trim().slice(0, 200) : "";
    if (!reason) throw new CrmError("invalid-argument", "Say why the owner is changing.", {field: "reason"});
    const to =
        input.to === "sellar" ?
            null :
            typeof input.to === "string" && input.to && !input.to.includes("/") ?
                input.to :
                undefined;
    if (to === undefined) throw new CrmError("invalid-argument", "Pick the new owner.", {field: "to"});

    const agent = to ? await loadPartner(db, to) : null;
    const agentName = agent?.name || "";
    return db.runTransaction(async (tx) => {
        const {ref, lead} = await readLead(tx, db, input.leadId);
        const keys = indexKeys(lead.phone10, lead.gstin);
        const snaps = await Promise.all(keys.map((k) => tx.get(db.doc(`leadIndex/${k}`))));
        const by = person(v);
        const from = lead.owner.type === "agent" ? lead.owner.agentName : "Sellar";
        if (!to) {
            if (lead.owner.type === "sellar") {
                throw new CrmError("failed-precondition", "This lead is already Sellar's.");
            }
            await releaseInTx(
                tx,
                db,
                ref,
                lead,
                by,
                now,
                "released",
                reason,
                `Owner changed from ${from} to Sellar by ${v.name}: ${reason}.`,
            );
            return {ok: true};
        } else if (agent) {
            if (lead.owner.agentId === agent.id) {
                throw new CrmError("failed-precondition", `This lead is already ${agentName}'s.`);
            }
            if (hasOwnLead(snaps, agent.id, ref.id)) {
                throw new CrmError("failed-precondition", `${agentName} already has his own lead on this number.`);
            }
            giveInTx(tx, db, ref, lead, snaps, agent, by, now);
        }
        activity(
            tx,
            ref,
            by,
            now,
            "owner",
            `Owner changed from ${from} to ${to ? agentName : "Sellar"} by ${v.name}: ${reason}.`,
            {reason},
        );
        return {ok: true};
    });
}

// ─── Partner: leads that went to Sellar ────────────────────────

export async function myReleased(deps: Deps, v: Viewer) {
    if (v.kind !== "agent") throw new CrmError("permission-denied", "Partners only.");
    const q = await deps.db
        .collection("crmLeads")
        .where("formerAgentIds", "array-contains", v.uid)
        .limit(200)
        .get();
    return {
        leads: q.docs.map((d) => {
            const l = d.data() as Lead;
            const sent = l.sentToSellar?.agentId === v.uid ? l.sentToSellar : null;
            const mine = l.hold?.agentId === v.uid;
            return {
                id: d.id,
                businessName: l.businessName,
                name: l.name,
                phone10: l.phone10,
                city: l.city,
                endedAt: sent ?
                    (asDate(sent.at)?.toISOString() ?? null) :
                    mine ? (asDate(l.hold?.endedAt)?.toISOString() ?? null) : null,
                status: sent ? "sent" : mine ? (l.hold?.status ?? "released") : "released",
                reason: sent ? "Sent to Sellar" : mine ? (l.hold?.endReason ?? null) : null,
                /** Signed up or paid since, so the partner can see whether his reward is on its way. */
                signedUp: !!l.system?.signedUpAt,
                paid: !!l.system?.paidAt,
            };
        }),
    };
}

// ─── Website enquiries and app sign-ups → Sellar leads ─────────
// Both arrive through Firestore triggers, and crmSyncSources brings in the ones
// from before the CRM. Each source event is marked in crmSourceSeen, so a repeat
// trigger or a second sync adds nothing. A number already in the CRM keeps its
// leads: the event is added to the main lead's timeline instead. Who owns a shop
// that signs up is decided by its code (saathi/shops.ts), not here.

interface Incoming {
    /** crmSourceSeen key for this event. */
    key: string;
    phone: unknown;
    source: "sellar_website" | "sellar_signup";
    sourceDetail: string | null;
    name: string;
    businessName: string;
    email: string;
    city: string;
    /** When it really happened; a sync of old data keeps the old date. */
    at: Date;
    text: string;
    by: Person;
    temperature: Lead["temperature"];
    legacy: {collection: string; id: string};
    signedUp?: LeadSystem;
}

export type IngestResult = {skipped: string} | {leadId: string; created: boolean};

const str = (x: unknown, max = 120) => (typeof x === "string" ? x.trim().replace(/\s+/g, " ").slice(0, max) : "");
const safeKey = (x: string) => x.toLowerCase().replace(/[/\s]+/g, "_").slice(0, 300);

async function ingest(deps: Deps, src: Incoming): Promise<IngestResult> {
    const {db} = deps;
    const now = deps.now();
    const phone10 = normalizeIndianPhone(src.phone);
    if (!phone10) return {skipped: "no valid phone"};

    return db.runTransaction(async (tx): Promise<IngestResult> => {
        const seenRef = db.doc(`crmSourceSeen/${src.key}`);
        const idxRef = db.doc(`leadIndex/ph_${phone10}`);
        const [seen, idx] = await Promise.all([tx.get(seenRef), tx.get(idxRef)]);
        if (seen.exists) return {skipped: "already in the CRM"};
        const existingRef = idx.exists ? db.doc(`crmLeads/${(idx.data() as IndexEntry).leadId}`) : null;
        const existing = existingRef ? await tx.get(existingRef) : null;

        if (existingRef && existing?.exists) {
            const lead = existing.data() as Lead;
            const patch: Record<string, unknown> = {updatedAt: now};
            const last = asDate(lead.lastActivityAt);
            if (!last || last < src.at) {
                patch.lastActivityAt = src.at;
                patch.lastActivityType = "system";
            }
            // A partner's lead is marked signed up only by the sign-up code (saathi/shops.ts
            // assignShopOwner): the shop may have used another partner's code.
            if (src.signedUp && lead.owner.type !== "agent") {
                const was = lead.system;
                patch.system = {
                    companyId: was?.companyId ?? src.signedUp.companyId,
                    signedUpAt: was?.signedUpAt ?? src.signedUp.signedUpAt,
                    reservationUntil: was?.reservationUntil ?? null,
                    paidAt: was?.paidAt ?? src.signedUp.paidAt,
                    plan: was?.plan ?? src.signedUp.plan,
                };
                // A sign-up lead made from step one only had the person's name.
                const placeholder =
                    !lead.businessName || lead.businessName === lead.name || lead.businessName === phone10;
                if (placeholder && src.businessName && src.businessName !== src.name) {
                    patch.businessName = src.businessName;
                }
            }
            if (!lead.email && src.email) patch.email = src.email;
            if (!lead.name && src.name) patch.name = src.name;
            if (!lead.city && src.city) patch.city = src.city;
            tx.update(existingRef, patch as firestore.DocumentData);
            activity(tx, existingRef, src.by, src.at, "system", src.text, {sourceKey: src.key});
            tx.set(seenRef, {leadId: existingRef.id, at: now});
            return {leadId: existingRef.id, created: false};
        }

        const ref = db.collection("crmLeads").doc();
        const lead: Lead = {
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
            owner: {type: "sellar", agentId: null, agentName: null},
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
            system: src.signedUp ?? null,
            createdBy: src.by,
            createdAt: src.at,
            updatedAt: now,
        };
        tx.set(ref, {...lead, legacy: src.legacy});
        tx.set(idxRef, {leadId: ref.id, ownerType: "sellar", agentId: null, formerAgentIds: []});
        activity(tx, ref, src.by, src.at, "created", src.text, {sourceKey: src.key});
        tx.set(seenRef, {leadId: ref.id, at: now});
        return {leadId: ref.id, created: true};
    });
}

const WEBSITE: Person = {uid: "system", name: "Website", role: "admin"};
const APP_SIGNUP: Person = {uid: "system", name: "App sign-up", role: "admin"};

/** A website enquiry (contacts/{id}). */
export async function ingestContact(deps: Deps, contactId: string, data: Record<string, unknown>) {
    const message = str(data.message, 1000);
    const page = [data.type, data.sourcePage].filter((x) => typeof x === "string" && x).join(", ");
    const name = str(data.fullName) || str(data.name);
    return ingest(deps, {
        key: `contact_${safeKey(contactId)}`,
        phone: data.phone ?? data.phoneNumber,
        source: "sellar_website",
        sourceDetail: page || null,
        name,
        businessName: str(data.businessName) || str(data.company),
        email: str(data.email).toLowerCase(),
        city: str(data.city),
        at: asDate(data.submittedAt) ?? asDate(data.createdAt) ?? deps.now(),
        text: `Website enquiry${page ? ` (${page})` : ""}${message ? `: ${message}` : ""}`,
        by: WEBSITE,
        temperature: "warm",
        legacy: {collection: "contacts", id: contactId},
    });
}

/**
 * An app sign-up (leads/{email}). Sign-up writes it twice: after the account form,
 * and when the shop is created. The first makes the lead; the second marks it signed up.
 */
export async function ingestSignup(deps: Deps, docId: string, data: Record<string, unknown>) {
    const {db} = deps;
    const email = (str(data.email) || docId).toLowerCase();
    const name = str(data.fullName) || str(data.name);
    const phone = data.phoneNumber ?? data.phone;
    const startedAt = asDate(data.createdAt) ?? asDate(data.startedAt) ?? asDate(data.lastUpdated) ?? deps.now();
    const base = {
        phone,
        source: "sellar_signup" as const,
        sourceDetail: str(data.source) || null,
        name,
        email,
        city: str(data.city),
        by: APP_SIGNUP,
        legacy: {collection: "leads", id: docId},
    };
    const results: IngestResult[] = [];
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
        const c = (co?.data() || {}) as Record<string, unknown>;
        const signedUpAt = asDate(data.convertedAt) ?? asDate(c.createdAt) ?? asDate(data.lastUpdated) ?? deps.now();
        // Old shops don't store when they paid; the sign-up date stands in for it.
        const paid = !!co && isPaidShop(c);
        results.push(await ingest(deps, {
            ...base,
            key: `signup_${safeKey(docId)}_done`,
            businessName: str(c.name) || str(data.businessName),
            at: signedUpAt,
            text: `Signed up in the app${str(c.name) ? ` as ${str(c.name)}` : ""}`,
            temperature: "hot",
            signedUp: {
                companyId: co?.id ?? null,
                signedUpAt,
                reservationUntil: null,
                paidAt: paid ? asDate(c.firstPaidAt) ?? signedUpAt : null,
                plan: paid ? str(c.pack) || null : null,
            },
        }));
    }
    return results;
}

export interface SyncCounts {
    added: number;
    updated: number;
    skipped: number;
}

/** Brings in website enquiries and app sign-ups from before the CRM. Safe to run again. */
const PAYMENTS: Person = {uid: "system", name: "Payments", role: "admin"};
const PLAN_NAME: Record<string, string> = {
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
export async function markPaid(
    deps: Deps,
    companyId: string,
    c: Record<string, unknown>,
    at: Date,
): Promise<IngestResult> {
    const {db} = deps;
    if (!isPaidShop(c)) return {skipped: "not paid"};
    const plan = str(c.pack) || null;
    const phone10 = normalizeIndianPhone(c.ownerPhoneNumber ?? c.phoneNumber ?? c.phone);
    let leadId: string | null = null;
    const byShop = await db.collection("crmLeads").where("system.companyId", "==", companyId).limit(1).get();
    if (!byShop.empty) leadId = byShop.docs[0].id;
    else if (phone10) {
        const idx = await db.doc(`leadIndex/ph_${phone10}`).get();
        if (idx.exists) leadId = (idx.data() as IndexEntry).leadId;
    }
    if (!leadId) return {skipped: "no lead for this shop"};
    const id = leadId;
    const ref = db.doc(`crmLeads/${id}`);
    return db.runTransaction(async (tx): Promise<IngestResult> => {
        const snap = await tx.get(ref);
        if (!snap.exists) return {skipped: "lead gone"};
        const lead = snap.data() as Lead;
        const was = lead.system;
        if (was?.paidAt && was.plan === plan) return {skipped: "already paid"};
        const first = !was?.paidAt;
        const now = deps.now();
        const patch: Record<string, unknown> = {
            system: {
                companyId: was?.companyId ?? companyId,
                signedUpAt: was?.signedUpAt ?? asDate(c.createdAt) ?? at,
                reservationUntil: was?.reservationUntil ?? null,
                paidAt: was?.paidAt ?? at,
                plan,
            },
            updatedAt: now,
        };
        if (lead.hold?.status === "active") patch["hold.status"] = "signed_up";
        const last = asDate(lead.lastActivityAt);
        if (!last || last < at) {
            patch.lastActivityAt = at;
            patch.lastActivityType = "system";
        }
        tx.update(ref, patch as firestore.DocumentData);
        const name = plan ? PLAN_NAME[plan] || plan : "a plan";
        activity(tx, ref, PAYMENTS, at, "system", first ? `Paid for ${name}` : `Plan changed to ${name}`);
        return {leadId: id, created: false};
    });
}

export async function syncSources(deps: Deps, v: Viewer) {
    requireAdmin(v);
    const {db} = deps;
    const tally = (): SyncCounts => ({added: 0, updated: 0, skipped: 0});
    const out = {website: tally(), signup: tally(), paid: tally()};
    const count = (t: SyncCounts, r: IngestResult) => {
        if ("skipped" in r) t.skipped++;
        else if (r.created) t.added++;
        else t.updated++;
    };
    const time = (d: Record<string, unknown>, ...keys: string[]) => {
        for (const k of keys) {
            const x = asDate(d[k]);
            if (x) return x.getTime();
        }
        return 0;
    };
    // Oldest first, so the first to arrive makes the lead and later ones join its timeline.
    const [contacts, signups] = await Promise.all([db.collection("contacts").get(), db.collection("leads").get()]);
    type Job = {phone: string; at: number; run: () => Promise<void>};
    const jobs: Job[] = [
        ...contacts.docs.map((d) => ({
            phone: normalizeIndianPhone(d.data().phone ?? d.data().phoneNumber) || `contact:${d.id}`,
            at: time(d.data(), "submittedAt", "createdAt"),
            run: async () => count(out.website, await ingestContact(deps, d.id, d.data())),
        })),
        ...signups.docs.map((d) => ({
            phone: normalizeIndianPhone(d.data().phoneNumber ?? d.data().phone) || `signup:${d.id}`,
            at: time(d.data(), "createdAt", "lastUpdated"),
            run: async () => {
                for (const r of await ingestSignup(deps, d.id, d.data())) count(out.signup, r);
            },
        })),
    ];
    // One number's events run in order, oldest first, so the first to arrive makes the lead;
    // different numbers run a few at a time.
    const byPhone = new Map<string, Job[]>();
    for (const j of jobs) byPhone.set(j.phone, [...(byPhone.get(j.phone) || []), j]);
    const groups = [...byPhone.values()].map((g) => g.sort((a, b) => a.at - b.at));
    let next = 0;
    await Promise.all(
        Array.from({length: Math.min(SYNC_PARALLEL, groups.length)}, async () => {
            while (next < groups.length) {
                for (const j of groups[next++]) await j.run();
            }
        }),
    );
    // Then paid shops, so leads made above get their Paid stage too.
    const paidShops = (await db.collection("companies").where(
        "isTrial",
        "==",
        false,
    ).get()).docs.filter((d) => isPaidShop(d.data()));
    let k = 0;
    await Promise.all(
        Array.from({length: Math.min(SYNC_PARALLEL, paidShops.length)}, async () => {
            while (k < paidShops.length) {
                const d = paidShops[k++];
                const x = d.data();
                const at = asDate(x.firstPaidAt) ?? asDate(x.lastCommissionPaidAt) ?? asDate(x.createdAt) ?? deps.now();
                count(out.paid, await markPaid(deps, d.id, x, at));
            }
        }),
    );
    return out;
}

const SYNC_PARALLEL = 6;
