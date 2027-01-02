import {describe, expect, it} from "vitest";
import {
    CrmError,
    canEdit,
    canRead,
    classifyNumber,
    displayStage,
    holdDaysLeft,
    istDayKey,
    nextFromTasks,
    parseNewLead,
    parsePatch,
    releaseChanges,
} from "./logic";
import {DEFAULT_SETTINGS, IndexEntry, Lead, Viewer} from "./types";

const NOW = new Date("2026-12-10T06:00:00Z");
const agent: Viewer = {uid: "a1", name: "Amit Sharma", kind: "agent"};
const other: Viewer = {uid: "a2", name: "Sana Khan", kind: "agent"};
const caller: Viewer = {uid: "c1", name: "Priya", kind: "caller"};
const adminV: Viewer = {uid: "s1", name: "Hardik", kind: "admin"};

function lead(over: Partial<Lead> = {}): Lead {
    return {
        phone10: "9829041235",
        gstin: null,
        name: "Mahesh Gupta",
        businessName: "Gupta Mobile Point",
        email: null,
        city: "Jaipur",
        pincode: null,
        category: null,
        source: "agent",
        sourceDetail: null,
        metAt: null,
        arrivedAt: NOW,
        owner: {type: "agent", agentId: "a1", agentName: "Amit Sharma"},
        hold: {
            agentId: "a1",
            agentName: "Amit Sharma",
            startedAt: NOW,
            until: new Date(NOW.getTime() + 15 * 864e5),
            status: "active",
        },
        formerAgentIds: [],
        assignedTo: null,
        stage: "new",
        temperature: "warm",
        interestPlan: null,
        expectedValue: 0,
        tags: [],
        followUpAt: null,
        nextStep: null,
        openTasks: 0,
        lastActivityAt: NOW,
        lastActivityType: "created",
        firstResponseAt: null,
        lostReason: null,
        system: null,
        createdBy: {uid: "a1", name: "Amit Sharma", role: "agent"},
        createdAt: NOW,
        updatedAt: NOW,
        ...over,
    };
}

it("istDayKey rolls over at midnight India time, not UTC", () => {
    expect(istDayKey(new Date("2026-12-10T18:29:00Z"))).toBe("2026-12-10");
    expect(istDayKey(new Date("2026-12-10T18:31:00Z"))).toBe("2026-12-11");
});

it("holdDaysLeft counts part days up and never goes below 0", () => {
    expect(holdDaysLeft({until: new Date(NOW.getTime() + 8.2 * 864e5)}, NOW)).toBe(9);
    expect(holdDaysLeft({until: new Date(NOW.getTime() - 864e5)}, NOW)).toBe(0);
    expect(holdDaysLeft(null, NOW)).toBe(0);
});

it("displayStage puts paid over signed up over the sales stage", () => {
    expect(displayStage(lead({stage: "demo"}))).toBe("demo");
    const sys = {companyId: "c", signedUpAt: NOW, reservationUntil: null, paidAt: null, plan: null};
    expect(displayStage(lead({system: sys}))).toBe("signed_up");
    expect(displayStage(lead({system: {...sys, paidAt: NOW}}))).toBe("paid");
});

describe("visibility", () => {
    const sellarLead = lead({owner: {type: "sellar", agentId: null, agentName: null}, hold: null});
    it("partners see only their own leads", () => {
        expect(canRead(lead(), agent)).toBe(true);
        expect(canRead(lead(), other)).toBe(false);
        expect(canRead(sellarLead, agent)).toBe(false);
    });
    it("callers see Sellar's leads only, never a partner's", () => {
        expect(canRead(sellarLead, caller)).toBe(true);
        expect(canRead(lead(), caller)).toBe(false);
    });
    it("admins see everything", () => {
        expect(canRead(lead(), adminV) && canRead(sellarLead, adminV)).toBe(true);
    });
    it("a partner works his lead for as long as it's his: no hold to run out", () => {
        expect(canEdit(lead(), agent)).toBe(true);
        expect(canEdit(lead({hold: null}), agent)).toBe(true);
        expect(canEdit(lead({hold: {...lead().hold!, status: "lapsed"}}), agent)).toBe(true);
        expect(canEdit(lead(), other)).toBe(false);
        expect(canEdit(sellarLead, agent)).toBe(false);
    });
});

describe("classifyNumber", () => {
    const entry: IndexEntry = {leadId: "L1", ownerType: "agent", agentId: "a1", formerAgentIds: []};
    it("free when not indexed", () => expect(classifyNumber(null, null, agent).status).toBe("free"));
    it("tells the holder it's theirs", () => expect(classifyNumber(entry, lead(), agent).status).toBe("yours"));
    it("another partner may add it, and is told how many others have it, never who", () => {
        const r = classifyNumber(entry, lead(), other);
        expect(r).toEqual({status: "free", others: 1, message: "Free to add. 1 other partner has this lead."});
        const two = {...entry, agents: {a1: "L1", a3: "L3"}};
        expect(classifyNumber(two, lead(), other).message).toBe("Free to add. 2 other partners have this lead.");
        expect(classifyNumber(two, lead(), agent)).toMatchObject({status: "yours", others: 1});
    });
    it("names the owner to staff", () => {
        const r = classifyNumber(entry, lead(), adminV);
        expect(r.status).toBe("other_partner");
        expect(r.message).toBe("Partner lead: Amit Sharma.");
        expect(classifyNumber({...entry, agents: {a1: "L1", a3: "L3"}}, lead(), adminV).message)
            .toBe("Partner lead: Amit Sharma and 1 more.");
    });
    it("a partner whose lead went to Sellar can add the number again", () => {
        const e = {...entry, ownerType: "sellar" as const, agentId: null, formerAgentIds: ["a1"], agents: {}};
        expect(classifyNumber(e, lead(), agent).status).toBe("free");
        expect(classifyNumber(e, lead(), adminV).status).toBe("sellar");
    });
    it("signed-up and paid shops", () => {
        const sys = {companyId: "c", signedUpAt: NOW, reservationUntil: null, paidAt: null, plan: null};
        expect(classifyNumber(entry, lead({system: sys}), other).status).toBe("signed_up");
        expect(classifyNumber(entry, lead({system: sys}), agent).status).toBe("yours");
        expect(classifyNumber(entry, lead({system: {...sys, paidAt: NOW}}), other).status).toBe("paid");
    });
});

describe("parseNewLead", () => {
    const S = DEFAULT_SETTINGS;
    it("normalises and fills the plan price as the value", () => {
        const f = parseNewLead(
            {
                phone: "+91 98290 41235",
                businessName: "  Gupta   Mobile ",
                interestPlan: "pos_pro",
                tags: ["Expo", "expo", " hot "],
            },
            S,
        );
        expect(f.phone10).toBe("9829041235");
        expect(f.businessName).toBe("Gupta Mobile");
        expect(f.expectedValue).toBe(2999);
        expect(f.tags).toEqual(["expo", "hot"]);
        expect(f.temperature).toBe("warm");
    });
    it("needs a valid phone and a name", () => {
        expect(() => parseNewLead({phone: "12345", businessName: "x"}, S)).toThrow(CrmError);
        expect(() => parseNewLead({phone: "9829041235"}, S)).toThrow(/shop name/);
    });
    it("checks GSTIN, pincode and email shapes", () => {
        expect(() => parseNewLead({phone: "9829041235", name: "x", gstin: "abc"}, S)).toThrow(/GSTIN/);
        expect(() => parseNewLead({phone: "9829041235", name: "x", pincode: "0123"}, S)).toThrow(/Pincode/);
        expect(() => parseNewLead({phone: "9829041235", name: "x", email: "a@"}, S)).toThrow(/email/);
    });
});

describe("parsePatch", () => {
    const S = DEFAULT_SETTINGS;
    it("records stage changes separately from field edits", () => {
        const r = parsePatch({stage: "interested", temperature: "hot"}, lead(), S);
        expect(r.stageChange).toEqual(["new", "interested"]);
        expect(r.changes).toEqual(["Temperature"]);
    });
    it("won't move a signed-up lead", () => {
        const sys = {companyId: "c", signedUpAt: NOW, reservationUntil: null, paidAt: null, plan: null};
        expect(() => parsePatch({stage: "demo"}, lead({system: sys}), S)).toThrow(/signs up/);
    });
    it("needs a reason to mark lost", () => {
        expect(() => parsePatch({stage: "lost"}, lead(), S)).toThrow(/why/);
        expect(parsePatch({stage: "lost", lostReason: "Bought another app"}, lead(), S).patch.stage).toBe("lost");
    });
    it("won't replace an existing GSTIN", () => {
        expect(() => parsePatch({gstin: "08ABCDE1234F1Z5"}, lead({gstin: "08ZZZZZ1234F1Z5"}), S)).toThrow(
            /already has/,
        );
    });
    it("ignores unchanged values", () => {
        expect(parsePatch({city: "Jaipur", stage: "new"}, lead(), S)).toMatchObject({
            changes: [],
            stageChange: null,
        });
    });
});

it("nextFromTasks picks the earliest open task", () => {
    const r = nextFromTasks([
        {title: "Demo", dueAt: new Date("2026-12-12"), done: false},
        {title: "Call back", dueAt: new Date("2026-12-11"), done: false},
        {title: "Old", dueAt: new Date("2026-12-01"), done: true},
    ]);
    expect(r).toEqual({followUpAt: new Date("2026-12-11"), nextStep: "Call back", openTasks: 2});
    expect(nextFromTasks([])).toEqual({followUpAt: null, nextStep: null, openTasks: 0});
});

it("releaseChanges moves the lead to Sellar and takes the partner off the number", () => {
    const entry: IndexEntry = {leadId: "L1", ownerType: "agent", agentId: "a1", formerAgentIds: [], agents: {a1: "L1", a2: "L2"}};
    const r = releaseChanges(lead({stage: "interested"}), "L1", [entry], NOW, "released", "Sent to Sellar", {at: NOW, name: "Amit"});
    expect(r.leadPatch.owner).toEqual({type: "sellar", agentId: null, agentName: null});
    expect(r.leadPatch.hold?.status).toBe("released");
    expect(r.leadPatch.stage).toBe("new");
    expect(r.leadPatch.formerAgentIds).toEqual(["a1"]);
    expect(r.leadPatch.sentToSellar).toEqual({agentId: "a1", agentName: "Amit", at: NOW});
    expect(r.indexPatches[0]).toEqual({
        agents: {a2: "L2"}, ownerType: "sellar", agentId: null, sent: {a1: {at: NOW, name: "Amit", leadId: "L1"}},
    });
    // Another partner's main lead stays his.
    const other: IndexEntry = {...entry, leadId: "L2", agentId: "a2"};
    expect(releaseChanges(lead(), "L1", [other], NOW, "released", "x").indexPatches[0]).toEqual({agents: {a2: "L2"}});
    expect(() => releaseChanges(lead({owner: {type: "sellar", agentId: null, agentName: null}}), "L1", [entry], NOW, "released", "x"))
        .toThrow(/already Sellar's/);
});
