import {beforeEach, describe, expect, it} from "vitest";
import * as svc from "./service";
import {FakeDb} from "./testing/fakeDb";
import {CrmError, DAY_MS} from "./logic";
import {Viewer} from "./types";

const amit: Viewer = {uid: "a1", name: "Amit Sharma", kind: "agent"};
const sana: Viewer = {uid: "a2", name: "Sana Khan", kind: "agent"};
const priya: Viewer = {uid: "c1", name: "Priya Saini", kind: "caller"};
const boss: Viewer = {uid: "s1", name: "Hardik", kind: "admin"};

let db: FakeDb;
let now: Date;
let deps: svc.Deps;

beforeEach(() => {
    db = new FakeDb();
    now = new Date("2026-12-10T06:00:00Z");
    deps = {db: db as never, now: () => now};
    db.store.set("agents/a1", {name: "Amit Sharma"});
    db.store.set("agents/a2", {name: "Sana Khan"});
    db.store.set("sellarStaff/c1", {name: "Priya Saini", role: "caller", active: true});
});

const add = (v: Viewer, phone: string, extra: Record<string, unknown> = {}) =>
    svc.createLead(deps, v, {phone, businessName: `Shop ${phone}`, city: "Jaipur", ...extra});

async function rejects(p: Promise<unknown>, code: string, msg?: RegExp) {
    const e = await p.then(
        () => null,
        (x) => x,
    );
    expect(e).toBeInstanceOf(CrmError);
    expect((e as CrmError).code).toBe(code);
    if (msg) expect((e as CrmError).message).toMatch(msg);
    return e as CrmError;
}

describe("adding leads", () => {
    it("a partner's lead has no hold and is indexed under him", async () => {
        const r = await add(amit, "+91 98290 41235", {
            gstin: "08abcde1234f1z5",
            note: "Met at the market",
            followUpAt: "2026-12-11T05:30:00Z",
        });
        expect(r.holdUntil).toBeNull();
        expect(r.addedToday).toBe(1);
        const lead = db.store.get(`crmLeads/${r.leadId}`)!;
        expect(lead.owner).toEqual({type: "agent", agentId: "a1", agentName: "Amit Sharma"});
        expect(lead.hold).toBeNull();
        expect(lead.nextStep).toBe("Follow up");
        expect(db.store.get("leadIndex/ph_9829041235")).toMatchObject({
            leadId: r.leadId,
            ownerType: "agent",
            agentId: "a1",
            agents: {a1: r.leadId},
        });
        expect(db.store.get("leadIndex/gst_08ABCDE1234F1Z5")).toMatchObject({leadId: r.leadId});
        expect(
            db
                .all(`crmLeads/${r.leadId}/activities`)
                .map((a) => a.type)
                .sort(),
        ).toEqual(["created", "note"]);
        expect(db.all(`crmLeads/${r.leadId}/tasks`)).toHaveLength(1);
    });

    it("any partner can add a number another partner has, but nobody adds it twice", async () => {
        const a = await add(amit, "9829041235");
        const b = await add(sana, "098290-41235");
        expect(b.others).toBe(1);
        // Each partner's lead shows how many partners have the number.
        expect(db.store.get(`crmLeads/${a.leadId}`)!.partners).toBe(2);
        expect(db.store.get(`crmLeads/${b.leadId}`)!.partners).toBe(2);
        expect(db.store.get(`crmLeads/${b.leadId}`)!.owner.agentId).toBe("a2");
        // The first lead stays the number's main lead; both partners are in the map.
        expect(db.store.get("leadIndex/ph_9829041235")).toMatchObject({
            leadId: a.leadId,
            agents: {a1: a.leadId, a2: b.leadId},
        });
        await rejects(add(amit, "9829041235"), "already-exists", /Already in your leads/);
        await rejects(add(sana, "9829041235"), "already-exists", /Already in your leads/);
        // When one leaves, the other's count drops.
        await svc.releaseLead(deps, amit, {leadId: a.leadId, reason: "Not my area"});
        expect(db.store.get(`crmLeads/${b.leadId}`)!.partners).toBe(1);
        expect(db.store.get(`crmLeads/${a.leadId}`)!.partners).toBe(0);
    });

    it("a GSTIN another partner has doesn't block; your own GSTIN on a second phone does", async () => {
        await add(amit, "9829041235", {gstin: "08ABCDE1234F1Z5"});
        await add(sana, "9414370218", {gstin: "08ABCDE1234F1Z5"});
        const e = await rejects(add(amit, "9414370219", {gstin: "08ABCDE1234F1Z5"}), "already-exists");
        expect(e.details?.field).toBe("gstin");
    });

    it("an existing Sellar customer can't be added, even with no lead for it", async () => {
        db.store.set("signupIndex/phone:919829041235", {companyId: "CMP-1001"});
        await rejects(add(amit, "9829041235"), "already-exists", /already uses Sellar/);
        db.store.set("companies/CMP-1002", {ownerPhoneNumber: "9829041236", name: "SuperStore"});
        await rejects(add(amit, "9829041236"), "already-exists", /already uses Sellar/);
    });

    it("the 51st lead of the day is refused, and the count resets at midnight IST", async () => {
        db.store.set("agents/a1/crmDays/2026-12-10", {added: 50, day: "2026-12-10"});
        await rejects(add(amit, "9829041235"), "resource-exhausted", /50 leads today/);
        now = new Date("2026-12-10T18:31:00Z"); // 00:01 on 11 Dec in India
        expect((await add(amit, "9829041235")).addedToday).toBe(1);
    });

    it("the cap comes from crmSettings when set", async () => {
        db.store.set("crmSettings/main", {dailyCap: 2, holdDays: 7});
        await add(amit, "9829041231");
        await add(amit, "9829041232");
        await rejects(add(amit, "9829041233"), "resource-exhausted", /2 leads today/);
    });

    it("callers add Sellar leads assigned to themselves, with no cap", async () => {
        const r = await add(priya, "9829041235");
        const lead = db.store.get(`crmLeads/${r.leadId}`)!;
        expect(lead.owner.type).toBe("sellar");
        expect(lead.hold).toBeNull();
        expect(lead.assignedTo).toMatchObject({uid: "c1"});
        expect(r.addedToday).toBeNull();
    });
});

describe("checking a number", () => {
    it("reports free, yours, how many other partners have it, and staff see the owner", async () => {
        expect((await svc.checkNumber(deps, amit, {phone: "9829041235"})).status).toBe("free");
        expect((await svc.checkNumber(deps, amit, {phone: "12"})).status).toBe("invalid");
        await add(amit, "9829041235");
        expect((await svc.checkNumber(deps, amit, {phone: "9829041235"})).status).toBe("yours");
        const forSana = await svc.checkNumber(deps, sana, {phone: "9829041235"});
        expect(forSana).toEqual({status: "free", others: 1, message: "Free to add. 1 other partner has this lead."});
        expect(JSON.stringify(forSana)).not.toContain("Amit");
        const forAdmin = await svc.checkNumber(deps, boss, {phone: "9829041235"});
        expect(forAdmin.ownerName).toBe("Amit Sharma");
        expect(forAdmin.message).toBe("Partner lead: Amit Sharma.");
        db.store.set("signupIndex/phone:919414370218", {companyId: "CMP-1001"});
        expect(await svc.checkNumber(deps, amit, {phone: "9414370218"})).toMatchObject({status: "signed_up"});
    });
});

describe("editing", () => {
    it("partners edit their own leads; others are refused", async () => {
        const {leadId} = await add(amit, "9829041235");
        await svc.updateLead(deps, amit, {
            leadId,
            stage: "interested",
            temperature: "hot",
            interestPlan: "pos_pro",
        });
        const lead = db.store.get(`crmLeads/${leadId}`)!;
        expect(lead).toMatchObject({stage: "interested", temperature: "hot", expectedValue: 2999});
        const acts = db.all(`crmLeads/${leadId}/activities`);
        expect(acts.find((a) => a.type === "stage")?.text).toBe("New → Interested");
        await rejects(svc.updateLead(deps, sana, {leadId, city: "Ajmer"}), "permission-denied");
        await rejects(svc.updateLead(deps, priya, {leadId, city: "Ajmer"}), "permission-denied");
    });

    it("adding a GSTIN later still checks the index", async () => {
        const shop = await add(priya, "9414370218", {gstin: "08ABCDE1234F1Z5"});
        db.store.set(`crmLeads/${shop.leadId}`, {...db.store.get(`crmLeads/${shop.leadId}`)!, system: {signedUpAt: now}});
        await add(sana, "9414370217", {gstin: "08ABCDE1234F1Z6"});
        const {leadId} = await add(amit, "9829041235");
        // A shop that signed up has it: refused. Another partner's lead: allowed, and he joins the map.
        await rejects(svc.updateLead(deps, amit, {leadId, gstin: "08ABCDE1234F1Z5"}), "already-exists");
        await svc.updateLead(deps, amit, {leadId, gstin: "08ABCDE1234F1Z6"});
        expect(db.store.get("leadIndex/gst_08ABCDE1234F1Z6")?.agents).toMatchObject({a1: leadId});
        const other = await add(amit, "9829041236");
        await svc.updateLead(deps, amit, {leadId: other.leadId, gstin: "08ZZZZZ9999F1Z5"});
        expect(db.store.get("leadIndex/gst_08ZZZZZ9999F1Z5")?.leadId).toBe(other.leadId);
    });
});

describe("activity and tasks", () => {
    it("a call sets first response, a follow-up becomes the next step", async () => {
        const {leadId} = await add(amit, "9829041235");
        await svc.logActivity(deps, amit, {
            leadId,
            type: "call",
            outcome: "call_back",
            text: "Busy in shop",
            next: {title: "Call back", dueAt: "2026-12-11T06:30:00Z"},
        });
        let lead = db.store.get(`crmLeads/${leadId}`)!;
        expect(lead.firstResponseAt).toEqual(now);
        expect(lead).toMatchObject({lastActivityType: "call", nextStep: "Call back", openTasks: 1});
        expect(db.all(`crmLeads/${leadId}/activities`).find((a) => a.type === "call")?.text).toBe(
            "Asked to call back. Busy in shop",
        );

        const task = db.all(`crmLeads/${leadId}/tasks`)[0];
        await svc.saveTask(deps, amit, {leadId, taskId: task.id, done: true});
        lead = db.store.get(`crmLeads/${leadId}`)!;
        expect(lead).toMatchObject({followUpAt: null, nextStep: null, openTasks: 0});
    });

    it("'not interested' moves the stage", async () => {
        const {leadId} = await add(amit, "9829041235");
        await svc.logActivity(deps, amit, {leadId, type: "call", outcome: "not_interested"});
        expect(db.store.get(`crmLeads/${leadId}`)!.stage).toBe("not_interested");
    });

    it("a note alone doesn't count as a first response", async () => {
        const {leadId} = await add(amit, "9829041235");
        await svc.logActivity(deps, amit, {leadId, type: "note", text: "Owner is Mahesh"});
        expect(db.store.get(`crmLeads/${leadId}`)!.firstResponseAt).toBeNull();
        await rejects(svc.logActivity(deps, amit, {leadId, type: "note", outcome: "busy"}), "invalid-argument");
    });

    it("tasks: add, reschedule, remove", async () => {
        const {leadId} = await add(amit, "9829041235");
        await svc.saveTask(deps, amit, {leadId, title: "Demo at shop", dueAt: "2026-12-12T10:30:00Z"});
        await svc.saveTask(deps, amit, {leadId, title: "Send price list", dueAt: "2026-12-11T07:30:00Z"});
        expect(db.store.get(`crmLeads/${leadId}`)!.nextStep).toBe("Send price list");
        const t = db.all(`crmLeads/${leadId}/tasks`).find((x) => x.title === "Send price list")!;
        await svc.saveTask(deps, amit, {leadId, taskId: t.id, remove: true});
        expect(db.store.get(`crmLeads/${leadId}`)!).toMatchObject({nextStep: "Demo at shop", openTasks: 1});
    });
});

describe("leads moving to Sellar", () => {
    it("a removed lead goes to Sellar, shows greyed out, and the partner can add the number again", async () => {
        const {leadId} = await add(amit, "9829041235", {gstin: "08ABCDE1234F1Z5"});
        await rejects(svc.releaseLead(deps, amit, {leadId}), "invalid-argument");
        await svc.releaseLead(deps, amit, {leadId, reason: "Shop closed"});
        const lead = db.store.get(`crmLeads/${leadId}`)!;
        expect(lead.owner.type).toBe("sellar");
        expect(lead.formerAgentIds).toEqual(["a1"]);
        expect(db.store.get("leadIndex/gst_08ABCDE1234F1Z5")).toMatchObject({ownerType: "sellar", agents: {}});
        // and it shows in the partner's list without exposing Sellar's work on it
        const rel = await svc.myReleased(deps, amit);
        expect(rel.leads).toEqual([expect.objectContaining({id: leadId, status: "released"})]);
        await rejects(svc.updateLead(deps, amit, {leadId, city: "Ajmer"}), "permission-denied");
        // No "can't add again" any more.
        const again = await add(amit, "9829041235");
        expect(again.leadId).not.toBe(leadId);
    });

    it("old 15-day holds no longer run out", async () => {
        const a = await add(amit, "9829041231");
        db.store.set(`crmLeads/${a.leadId}`, {
            ...db.store.get(`crmLeads/${a.leadId}`)!,
            hold: {agentId: "a1", agentName: "Amit Sharma", startedAt: now, until: now, status: "active"},
        });
        now = new Date(now.getTime() + 30 * DAY_MS);
        expect(await svc.lapseHolds(deps)).toBe(0);
        expect(db.store.get(`crmLeads/${a.leadId}`)!.owner.agentId).toBe("a1");
    });

    it("callers can't release holds", async () => {
        const {leadId} = await add(amit, "9829041235");
        await rejects(svc.releaseLead(deps, priya, {leadId, reason: "x"}), "permission-denied");
    });
});

describe("admin", () => {
    it("assigns Sellar leads to a caller and skips partners' leads", async () => {
        const s = await add(priya, "9829041231");
        const p = await add(amit, "9829041232");
        await svc.assignLeads(deps, boss, {leadIds: [s.leadId], assigneeUid: null});
        const r = await svc.assignLeads(deps, boss, {leadIds: [s.leadId, p.leadId], assigneeUid: "c1"});
        expect(r).toEqual({updated: 1, skipped: 1});
        await rejects(svc.assignLeads(deps, boss, {leadIds: [s.leadId], assigneeUid: "a1"}), "invalid-argument");
        await rejects(svc.assignLeads(deps, priya, {leadIds: [s.leadId]}), "permission-denied");
    });

    it("gives Sellar's leads to a partner in bulk", async () => {
        const s1 = await add(priya, "9829041231");
        const s2 = await add(priya, "9829041232");
        const p = await add(amit, "9829041233");
        await svc.assignLeads(deps, boss, {leadIds: [s1.leadId], assigneeUid: "c1"});
        const r = await svc.assignLeads(deps, boss, {leadIds: [s1.leadId, s2.leadId, p.leadId], partnerUid: "a2"});
        expect(r).toEqual({updated: 2, skipped: 1});
        const lead = db.store.get(`crmLeads/${s1.leadId}`)!;
        expect(lead.owner).toEqual({type: "agent", agentId: "a2", agentName: "Sana Khan"});
        expect(lead.hold).toBeNull();
        expect(lead.assignedTo).toBeNull();
        expect(lead.given).toMatchObject({worked: false, by: {uid: "s1"}});
        expect(db.store.get("leadIndex/ph_9829041231")).toMatchObject({
            ownerType: "agent", agentId: "a2", agents: {a2: s1.leadId},
        });
        // Amit's own lead stays his.
        expect(db.store.get(`crmLeads/${p.leadId}`)!.owner.agentId).toBe("a1");
        expect((await svc.checkNumber(deps, sana, {phone: "9829041232"})).status).toBe("yours");
        await rejects(svc.assignLeads(deps, boss, {leadIds: [s2.leadId], partnerUid: "nobody"}), "not-found");
        await rejects(svc.assignLeads(deps, priya, {leadIds: [s2.leadId], partnerUid: "a2"}), "permission-denied");

        // Her first call clears "From Sellar"; a caller can no longer touch it.
        await svc.logActivity(deps, sana, {leadId: s1.leadId, type: "call", outcome: "busy"});
        expect(db.store.get(`crmLeads/${s1.leadId}`)!.given.worked).toBe(true);
        await rejects(svc.logActivity(deps, priya, {leadId: s1.leadId, type: "note", text: "x"}), "permission-denied");
    });

    it("skips a number the partner already has as his own lead", async () => {
        const s1 = await add(priya, "9829041231");
        await add(sana, "9829041231");
        expect(await svc.assignLeads(deps, boss, {leadIds: [s1.leadId], partnerUid: "a2"})).toEqual({updated: 0, skipped: 1});
    });

    it("skips signed-up shops when giving to a partner", async () => {
        const {leadId} = await add(priya, "9829041231");
        db.store.set(`crmLeads/${leadId}`, {...db.store.get(`crmLeads/${leadId}`)!, system: {signedUpAt: now}});
        expect(await svc.assignLeads(deps, boss, {leadIds: [leadId], partnerUid: "a2"})).toEqual({updated: 0, skipped: 1});
    });

    it("gives a released lead to another partner", async () => {
        const {leadId} = await add(amit, "9829041235");
        await svc.releaseLead(deps, amit, {leadId, reason: "Not my area"});
        await rejects(svc.changeOwner(deps, boss, {leadId, to: "a2"}), "invalid-argument");
        await svc.changeOwner(deps, boss, {leadId, to: "a2", reason: "Sana met the owner first"});
        const lead = db.store.get(`crmLeads/${leadId}`)!;
        expect(lead.owner).toEqual({type: "agent", agentId: "a2", agentName: "Sana Khan"});
        expect(lead.hold).toBeNull();
        expect(lead.formerAgentIds).toEqual(["a1"]);
        expect((await svc.checkNumber(deps, sana, {phone: "9829041235"})).status).toBe("yours");
        expect(await svc.checkNumber(deps, amit, {phone: "9829041235"})).toMatchObject({status: "free", others: 1});
    });

    it("moves a partner's lead back to Sellar", async () => {
        const {leadId} = await add(amit, "9829041235");
        await svc.changeOwner(deps, boss, {leadId, to: "sellar", reason: "Duplicate of a Sellar enquiry"});
        expect(db.store.get(`crmLeads/${leadId}`)!.owner.type).toBe("sellar");
        expect(db.store.get("leadIndex/ph_9829041235")).toMatchObject({ownerType: "sellar", agents: {}});
    });
});

describe("website enquiries", () => {
    it("creates a Sellar lead, or adds to the existing one", async () => {
        const r1 = await svc.ingestContact(deps, "k1", {
            fullName: "Neha Agarwal",
            phone: "+91 94143 70218",
            message: "Need billing app",
            sourcePage: "/pricing",
        });
        expect(r1.created).toBe(true);
        const lead = db.store.get(`crmLeads/${(r1 as {leadId: string}).leadId}`)!;
        expect(lead).toMatchObject({
            source: "sellar_website",
            businessName: "Neha Agarwal",
            owner: {type: "sellar"},
        });
        const r2 = await svc.ingestContact(deps, "k2", {phone: "9414370218", message: "Following up"});
        expect(r2).toMatchObject({created: false, leadId: (r1 as {leadId: string}).leadId});
        expect(await svc.ingestContact(deps, "k3", {phone: "12"})).toEqual({skipped: "no valid phone"});
    });

    it("a partner can still add a number that came in through the website; Sellar's lead stays the main one", async () => {
        const r = await svc.ingestContact(deps, "k1", {fullName: "Neha", phone: "9414370218"});
        const mine = await add(amit, "9414370218");
        expect(db.store.get("leadIndex/ph_9414370218")).toMatchObject({
            leadId: (r as {leadId: string}).leadId,
            ownerType: "sellar",
            agents: {a1: mine.leadId},
        });
    });
});

describe("app sign-ups", () => {
    const started = {fullName: "Ravi Jain", phoneNumber: "9414370219", currentStep: "Step 2: Business Info"};

    it("step one makes a hot Sellar lead, finishing marks it signed up with the shop name", async () => {
        const [r1] = await svc.ingestSignup(deps, "ravi@x.in", started);
        const leadId = (r1 as {leadId: string}).leadId;
        expect(db.store.get(`crmLeads/${leadId}`)).toMatchObject({
            source: "sellar_signup", temperature: "hot", email: "ravi@x.in", owner: {type: "sellar"}, system: null,
        });
        db.store.set("companies/co1", {ownerUID: "u1", name: "Jain Traders", isTrial: true});
        const rs = await svc.ingestSignup(deps, "ravi@x.in", {...started, currentStep: "Completed", userId: "u1"});
        expect(rs[0]).toEqual({skipped: "already in the CRM"});
        expect(rs[1]).toMatchObject({leadId, created: false});
        const lead = db.store.get(`crmLeads/${leadId}`)!;
        expect(lead.businessName).toBe("Jain Traders");
        expect(lead.system).toMatchObject({companyId: "co1", paidAt: null});
        expect(lead.system.signedUpAt).toBeTruthy();
    });

    it("a partner's lead isn't marked signed up by the sign-up event: the code decides that", async () => {
        const {leadId} = await add(amit, "9414370219");
        await svc.ingestSignup(deps, "ravi@x.in", {...started, currentStep: "Completed", userId: "u1"});
        const lead = db.store.get(`crmLeads/${leadId}`)!;
        expect(lead.owner).toMatchObject({type: "agent", agentId: "a1"});
        expect(lead.system).toBeNull();
        expect(db.all(`crmLeads/${leadId}/activities`).some((a) => /Signed up in the app/.test(a.text))).toBe(true);
    });

    it("sync brings in old enquiries and sign-ups once, oldest first", async () => {
        db.store.set("contacts/k1", {fullName: "Neha", phone: "9414370218", submittedAt: new Date("2026-11-02")});
        db.store.set("contacts/k2", {fullName: "Neha", phone: "9414370218", submittedAt: new Date("2026-11-05")});
        db.store.set("leads/ravi@x.in", {...started, lastUpdated: new Date("2026-11-03")});
        db.store.set("leads/bad@x.in", {fullName: "No phone"});
        const r = await svc.syncSources(deps, boss);
        expect(r).toMatchObject({website: {added: 1, updated: 1, skipped: 0}, signup: {added: 1, updated: 0, skipped: 1}});
        expect(r.paid).toBeDefined();
        const neha = db.store.get(`crmLeads/${db.store.get("leadIndex/ph_9414370218")!.leadId}`)!;
        expect(new Date(neha.arrivedAt).toISOString()).toBe("2026-11-02T00:00:00.000Z");
        const again = await svc.syncSources(deps, boss);
        expect(again.website).toEqual({added: 0, updated: 0, skipped: 2});
        await rejects(svc.syncSources(deps, priya), "permission-denied");
    });
});

describe("import", () => {
    const row = (n: number, phone: string, extra: Record<string, unknown> = {}) =>
        ({row: n, phone, businessName: `Shop ${n}`, city: "Jaipur", ...extra});

    it("the preview flags bad rows, repeats and numbers already taken, and writes nothing", async () => {
        await add(sana, "9829041235");
        await add(amit, "9829041238");
        db.store.set("signupIndex/phone:919829041239", {companyId: "CMP-1001"});
        const before = db.store.size;
        const r = await svc.importLeads(deps, amit, {
            dryRun: true,
            rows: [
                row(2, "9829041236"),
                row(3, "12345"),
                row(4, "98290 41236"),
                row(5, "9829041235"),
                row(6, "9829041237", {businessName: "", name: ""}),
                row(7, "9829041238"),
                row(8, "9829041239"),
            ],
        });
        expect(r.results.map((x) => x.status))
            .toEqual(["ready", "invalid", "repeated", "ready", "invalid", "duplicate", "duplicate"]);
        expect(r.results[2].message).toMatch(/row 2/);
        expect(r.results[5].message).toBe("Already in your leads.");
        expect(r.results[6].message).toBe("This shop already uses Sellar.");
        expect(r.results[1].field).toBe("phone");
        expect(db.store.size).toBe(before);
    });

    it("a partner's import adds his leads and stops at the daily cap", async () => {
        db.store.set("crmSettings/main", {dailyCap: 3});
        await add(amit, "9829041200");
        const r = await svc.importLeads(deps, amit, {
            fileName: "expo.csv",
            rows: [row(2, "9829041201"), row(3, "9829041202"), row(4, "9829041203")],
        });
        expect(r.results.map((x) => x.status)).toEqual(["added", "added", "over_cap"]);
        expect(r.capLeft).toBe(0);
        const lead = db.store.get(`crmLeads/${r.results[0].leadId}`)!;
        expect(lead.owner).toMatchObject({type: "agent", agentId: "a1"});
        expect(lead.hold).toBeNull();
        expect(lead.sourceDetail).toBe("Import: expo.csv");
        expect(db.store.get(`agents/a1/crmDays/2026-12-10`)!.added).toBe(3);
        const created = db.all(`crmLeads/${r.results[0].leadId}/activities`).find((a) => a.type === "created")!;
        expect(created.text).toBe("Imported by Amit Sharma from expo.csv.");
    });

    it("an admin's import makes Sellar leads with the Import source and no cap", async () => {
        db.store.set("crmSettings/main", {dailyCap: 1});
        const r = await svc.importLeads(deps, boss, {fileName: "list.xlsx", rows: [row(2, "9829041301"), row(3, "9829041302")]});
        expect(r.results.map((x) => x.status)).toEqual(["added", "added"]);
        const lead = db.store.get(`crmLeads/${r.results[1].leadId}`)!;
        expect(lead.owner.type).toBe("sellar");
        expect(lead.source).toBe("sellar_import");
        expect(lead.hold).toBeNull();
    });

    it("a number added between preview and import is skipped, not fatal", async () => {
        const rows = [row(2, "9829041401"), row(3, "9829041402")];
        await add(amit, "9829041402");
        const r = await svc.importLeads(deps, amit, {rows});
        expect(r.results.map((x) => x.status)).toEqual(["added", "duplicate"]);
    });

    it("callers can't import, and big batches are refused", async () => {
        await rejects(svc.importLeads(deps, priya, {rows: [row(2, "9829041501")]}), "permission-denied");
        const many = Array.from({length: svc.IMPORT_MAX_ROWS + 1}, (_, i) => row(i + 2, `98290${String(i).padStart(5, "0")}`));
        await rejects(svc.importLeads(deps, boss, {rows: many}), "invalid-argument");
        await rejects(svc.importLeads(deps, boss, {rows: []}), "invalid-argument");
    });
});

describe("payments", () => {
    it("marks a partner's lead Paid when its shop pays, found by phone", async () => {
        const {leadId} = await add(amit, "9829041235");
        const r = await svc.markPaid(deps, "co1", {isTrial: false, pack: "pos_pro", ownerPhoneNumber: "+91 98290 41235"}, now);
        expect(r).toEqual({leadId, created: false});
        const lead = db.store.get(`crmLeads/${leadId}`)!;
        expect(lead.system).toMatchObject({companyId: "co1", paidAt: now, plan: "pos_pro"});
        expect(lead.system.signedUpAt).toEqual(now);
        expect(lead.owner.agentId).toBe("a1");
    });

    it("finds the lead by shop, keeps the first paid date and records plan changes", async () => {
        const {leadId} = await add(priya, "9829041236");
        const first = new Date(now.getTime() - 3 * DAY_MS);
        db.store.set(`crmLeads/${leadId}`, {
            ...db.store.get(`crmLeads/${leadId}`)!,
            system: {companyId: "co2", signedUpAt: first, reservationUntil: null, paidAt: null, plan: null},
        });
        await svc.markPaid(deps, "co2", {isTrial: false, pack: "pos_pro"}, first);
        expect(await svc.markPaid(deps, "co2", {isTrial: false, pack: "pos_pro"}, now)).toEqual({skipped: "already paid"});
        await svc.markPaid(deps, "co2", {isTrial: false, pack: "enterprise"}, now);
        expect(db.store.get(`crmLeads/${leadId}`)!.system).toMatchObject({paidAt: first, plan: "enterprise"});
    });

    it("skips shops still on trial and shops with no lead", async () => {
        expect(await svc.markPaid(deps, "co3", {isTrial: true, ownerPhoneNumber: "9829041237"}, now)).toEqual({skipped: "not paid"});
        expect(await svc.markPaid(deps, "co3", {isTrial: false, ownerPhoneNumber: "9829041237"}, now))
            .toEqual({skipped: "no lead for this shop"});
    });
});
