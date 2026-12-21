/* eslint-disable @typescript-eslint/no-explicit-any */
import {beforeEach, describe, expect, it} from "vitest";
import {FakeDb} from "../crm/testing/fakeDb";
import {Caller, Deps} from "./common";
import {addMonths} from "./dates";
import {daily, monthly, statusFrom} from "./jobs";
import * as ledger from "./ledger";
import {migrate} from "./migrate";
import * as partners from "./partners";
import * as payouts from "./payouts";
import {upgradeQuoteFor} from "./quotes";
import * as shops from "./shops";

let db: FakeDb;
let clock: Date;
let deps: Deps;
const boss: Caller = {uid: "boss", name: "Boss", admin: true};
const amitCaller: Caller = {uid: "amit", name: "Amit", admin: false};

const at = (iso: string) => {
    clock = new Date(iso);
};
const store = () => db.store;
const lines = (agentId = "amit") => db.all("saathiLedger").filter((l) => l.agentId === agentId);
const sum = (ls: any[]) => Math.round(ls.reduce((s, l) => s + l.amount, 0) * 100) / 100;

async function rejects(p: Promise<unknown>, code: string, msg?: RegExp) {
    try {
        await p;
    } catch (e: any) {
        expect(e.code).toBe(code);
        if (msg) expect(e.message).toMatch(msg);
        return;
    }
    throw new Error("expected a rejection");
}

function partner(id: string, x: Record<string, unknown> = {}) {
    db.store.set(`agents/${id}`, {name: id[0].toUpperCase() + id.slice(1), ownReferralCode: id.toUpperCase() + "1234", city: "Jaipur", tier: "Bronze", kind: "agent", status: "active", ...x});
    db.store.set(`referrals/${id.toUpperCase()}1234`, {ownerId: id, type: "agent"});
}

function shop(id: string, x: Record<string, unknown> = {}) {
    db.store.set(`companies/${id}`, {name: `Shop ${id}`, ownerPhoneNumber: "9414370218", isTrial: false, pack: "enterprise_lite", hasPaid: false, ...x});
    db.store.set(`companies/${id}/business_info/${id}`, {businessName: `Shop ${id}`, city: "Jaipur"});
}

/** A paid ICICI order for the shop, as the webhook leaves it, then recorded and worked out. */
async function pay(companyId: string, planId: string, baseAmount: number, extra: Record<string, unknown> = {}) {
    const orderId = `o${Math.random().toString(36).slice(2, 8)}`;
    const order = {companyId, targetCollection: "companies", targetDocId: companyId, planId, baseAmount, discountAmount: 0, status: "paid", paidAt: clock, ...extra};
    db.store.set(`paymentOrders/${orderId}`, order);
    // What the webhook does to the shop.
    const c = db.store.get(`companies/${companyId}`)!;
    const term = String(planId).endsWith(":3y") ? 36 : 12;
    const cur = c.expiryDate instanceof Date && c.expiryDate > clock && extra.kind !== "upgrade" ? c.expiryDate : clock;
    db.store.set(`companies/${companyId}`, {...c, pack: String(planId).split(":")[0], expiryDate: addMonths(cur, term), hasPaid: true, isTrial: false});
    const r = await ledger.recordOrder(deps, orderId, order);
    expect(r).toHaveProperty("saleId");
    return ledger.processSale(deps, (r as {saleId: string}).saleId);
}

beforeEach(() => {
    db = new FakeDb();
    at("2026-12-15T10:00:00+05:30");
    deps = {db: db as any, now: () => clock};
    partner("amit");
    partner("priya");
});

describe("who owns a new shop", () => {
    it("a typed code with a free number: the partner owns it, reserved 30 days, and a lead is made for him", async () => {
        shop("c1", {referralDetails: {referrerId: "amit", code: "AMIT1234", type: "agent"}});
        const r = await shops.assignShopOwner(deps, "c1");
        expect(r).toMatchObject({owner: "agent", agentId: "amit", source: "code"});
        const c = store().get("companies/c1")!;
        expect(c.reservation.until.getTime() - clock.getTime()).toBe(30 * 86_400_000);
        expect(c.saathi).toMatchObject({everPaid: false, currentPeriod: null});
        const idx = store().get("leadIndex/ph_9414370218")!;
        const lead = store().get(`crmLeads/${idx.leadId}`)!;
        expect(lead).toMatchObject({owner: {type: "agent", agentId: "amit"}, hold: {status: "signed_up"}, system: {companyId: "c1"}});
        // Running it again changes nothing.
        expect(await shops.assignShopOwner(deps, "c1")).toEqual({skipped: "owner already set"});
    });

    it("a number another partner holds stays his, whatever code is typed", async () => {
        db.store.set("crmLeads/L1", {phone10: "9414370218", owner: {type: "agent", agentId: "priya", agentName: "Priya"}, hold: {status: "active", until: addMonths(clock, 1)}, source: "agent"});
        db.store.set("leadIndex/ph_9414370218", {leadId: "L1", ownerType: "agent", agentId: "priya"});
        shop("c1", {referralDetails: {referrerId: "amit", code: "AMIT1234", type: "agent"}});
        expect(await shops.assignShopOwner(deps, "c1")).toMatchObject({agentId: "priya", codeIgnored: "AMIT1234"});
        expect(store().get("crmLeads/L1")!.hold.status).toBe("signed_up");
    });

    it("a number that reached Sellar first stays Sellar's", async () => {
        db.store.set("crmLeads/L1", {phone10: "9414370218", owner: {type: "sellar"}, source: "sellar_website", arrivedAt: clock});
        db.store.set("leadIndex/ph_9414370218", {leadId: "L1", ownerType: "sellar"});
        shop("c1", {referralDetails: {referrerId: "amit", code: "AMIT1234", type: "agent"}});
        expect(await shops.assignShopOwner(deps, "c1")).toMatchObject({owner: "sellar", codeIgnored: "AMIT1234"});
        expect(store().get("companies/c1")!.reservation).toBeNull();
        expect(await shops.previewCode(deps, {code: "AMIT1234", phone: "9414370218"})).toMatchObject({status: "not_applied"});
    });

    it("the sign-up lead made moments earlier by the app gives way to the code", async () => {
        db.store.set("crmLeads/L1", {phone10: "9414370218", owner: {type: "sellar"}, source: "sellar_signup", arrivedAt: new Date(clock.getTime() - 60_000), firstResponseAt: null, assignedTo: null});
        db.store.set("leadIndex/ph_9414370218", {leadId: "L1", ownerType: "sellar"});
        shop("c1", {referralDetails: {referrerId: "amit", code: "AMIT1234", type: "agent"}});
        expect(await shops.assignShopOwner(deps, "c1")).toMatchObject({owner: "agent", agentId: "amit"});
        expect(store().get("crmLeads/L1")!.owner).toMatchObject({type: "agent", agentId: "amit"});
        expect(store().get("leadIndex/ph_9414370218")).toMatchObject({ownerType: "agent", agentId: "amit"});
    });

    it("no code and a new number: Sellar's", async () => {
        shop("c1");
        expect(await shops.assignShopOwner(deps, "c1")).toMatchObject({owner: "sellar", source: "none"});
        expect(await shops.previewCode(deps, {code: "AMIT1234"})).toMatchObject({status: "ok", name: "Amit", city: "Jaipur"});
        expect(await shops.previewCode(deps, {code: "NOPE0000"})).toEqual({status: "unknown"});
    });

    it("a payment-page code is locked while reserved, and can move an unpaid shop after", async () => {
        shop("c1", {referralDetails: {referrerId: "amit", code: "AMIT1234", type: "agent"}});
        await shops.assignShopOwner(deps, "c1");
        expect(await shops.applyPaymentCode(deps, "c1", "PRIYA1234", "u1")).toMatchObject({applied: false});
        at("2027-01-20T10:00:00+05:30");
        expect(await shops.applyPaymentCode(deps, "c1", "PRIYA1234", "u1")).toMatchObject({applied: true, name: "Priya"});
        expect(store().get("companies/c1")!.owner).toMatchObject({agentId: "priya", source: "payment_code"});
    });

    it("only super admin changes an owner, with a reason, and the lead follows", async () => {
        shop("c1", {referralDetails: {referrerId: "amit", code: "AMIT1234", type: "agent"}});
        await shops.assignShopOwner(deps, "c1");
        await rejects(shops.changeShopOwner(deps, amitCaller, {companyId: "c1", agentId: "priya", reason: "x"}), "permission-denied");
        await shops.changeShopOwner(deps, boss, {companyId: "c1", agentId: "priya", reason: "Partner left the area"});
        expect(store().get("companies/c1")!.owner).toMatchObject({agentId: "priya", source: "admin"});
        const lead = store().get(`crmLeads/${store().get("leadIndex/ph_9414370218")!.leadId}`)!;
        expect(lead.owner.agentId).toBe("priya");
        expect(lead.formerAgentIds).toContain("amit");
    });
});

describe("sales into the ledger", () => {
    beforeEach(async () => {
        shop("c1", {referralDetails: {referrerId: "amit", code: "AMIT1234", type: "agent"}});
        await shops.assignShopOwner(deps, "c1");
    });

    it("a first sale: 75 pending (available in 2 days), 25 waiting for the renewal, the line and shop updated", async () => {
        const r = await pay("c1", "pos_pro", 2999);
        expect(r).toMatchObject({resolvedAs: "new_sale", lines: 2});
        const [main, bonus] = lines();
        expect(main).toMatchObject({amount: 1124.63, status: "pending", portion: "main", ruleVersion: 1, month: "2026-12"});
        expect(main.availableAt.getTime() - clock.getTime()).toBe(2 * 86_400_000);
        expect(bonus).toMatchObject({amount: 374.87, status: "bonus_due"});
        expect(store().get("agents/amit/months/2026-12")).toMatchObject({lineUsed: 2999, ownPaidSales: 1, lineAmount: 15000});
        const c = store().get("companies/c1")!;
        expect(c.saathi).toMatchObject({everPaid: true, currentPeriod: {planId: "pos_pro", term: "1y", paidBase: 2999}});
        expect(c.reservation).toBeNull();
        expect(store().get("agents/amit")!.balances).toMatchObject({pending: 1124.63, bonusDue: 374.87, available: 0});
        expect(store().get("agents/amit")!.firstPaidSaleAt).toEqual(clock);
        // The order trigger firing twice records one sale.
        const order = db.all("paymentOrders")[0];
        expect(await ledger.recordOrder(deps, order.id, order)).toEqual({skipped: "already recorded"});
    });

    it("the second sale waits for the Friday cut-off; the daily job then makes it available", async () => {
        await pay("c1", "pos_pro", 2999);
        shop("c2", {ownerPhoneNumber: "9414370219", referralDetails: {referrerId: "amit", code: "AMIT1234", type: "agent"}});
        await shops.assignShopOwner(deps, "c2");
        await pay("c2", "enterprise", 7999);
        const second = lines().find((l) => l.companyId === "c2" && l.portion === "main")!;
        expect(second.availableAt.toISOString()).toBe(new Date("2026-12-18T23:59:00+05:30").toISOString());
        at("2026-12-19T01:00:00+05:30");
        expect(await daily(deps)).toMatchObject({available: 2});
        expect(store().get("agents/amit")!.balances.available).toBe(round(1124.63 + 7999 * 0.5 * 0.75));
    });

    it("a renewal pays the tier rate and releases last year's bonus; dormant partners' money is locked until their next sale", async () => {
        await pay("c1", "pos_pro", 2999);
        // A year later, Amit sold nothing last month: the renewal and the released bonus lock.
        at("2027-12-10T10:00:00+05:30");
        const r = await pay("c1", "pos_pro", 2999);
        expect(r).toMatchObject({resolvedAs: "renewal", released: 1});
        expect(lines().filter((l) => l.status === "locked").map((l) => l.amount).sort()).toEqual([224.93, 374.87, 74.97]);
        // His next own sale unlocks it: released bonus and main to pending, the renewal's own bonus back to waiting.
        shop("c2", {ownerPhoneNumber: "9414370219", referralDetails: {referrerId: "amit", code: "AMIT1234", type: "agent"}});
        await shops.assignShopOwner(deps, "c2");
        await pay("c2", "pos_pro", 2999);
        expect(lines().filter((l) => l.status === "locked")).toEqual([]);
        const renewalBonus = lines().find((l) => l.type === "renewal" && l.portion === "bonus")!;
        expect(renewalBonus.status).toBe("bonus_due");
        expect(lines().find((l) => l.type === "new_sale" && l.portion === "bonus" && l.companyId === "c1")!.status).toBe("pending");
    });

    it("an active partner's renewal pays straight away", async () => {
        await pay("c1", "pos_pro", 2999);
        at("2027-12-10T10:00:00+05:30");
        db.store.set("agents/amit/months/2027-11", {ownPaidSales: 2});
        await pay("c1", "pos_pro", 2999);
        const renewal = lines().filter((l) => l.type === "renewal");
        expect(sum(renewal)).toBe(299.9);
        expect(renewal.map((l) => l.status)).toEqual(["pending", "bonus_due"]);
    });

    it("an upgrade is quoted from what the shop paid and pays the new plan's commission minus what was paid", async () => {
        await pay("c1", "pos_pro", 2999);
        at("2027-03-20T10:00:00+05:30");
        const q = await upgradeQuoteFor(deps, "c1", {planId: "enterprise", term: "3y"});
        expect(q).toMatchObject({usedMonths: 3, credit: 2249.25, price: 7749.75});
        await pay("c1", "enterprise:3y", q.price, {kind: "upgrade", upgrade: {fromPlan: "pos_pro", fromTerm: "1y", credit: q.credit}});
        const up = lines().filter((l) => l.type === "upgrade");
        expect(sum(up)).toBe(3500.5); // 5,000 for 3-year Enterprise minus 1,499.50 already paid
        expect(store().get("companies/c1")!.saathi.currentPeriod).toMatchObject({planId: "enterprise", term: "3y", chainId: lines()[0].saleId});
    });

    it("a recruiter gets 250 on his recruit's sales", async () => {
        partner("ravi");
        db.store.set("agents/ravi/months/2026-11", {ownPaidSales: 1});
        db.store.set("agents/amit", {...store().get("agents/amit"), recruiterId: "ravi"});
        await pay("c1", "pos_pro", 2999);
        expect(lines("ravi")).toEqual([expect.objectContaining({type: "recruit", amount: 250, status: "pending"})]);
    });

    it("a refund cancels unpaid lines and puts a negative line against paid ones", async () => {
        await pay("c1", "pos_pro", 2999);
        const saleId = lines()[0].saleId;
        db.store.set(`saathiLedger/${lines()[0].id}`, {...store().get(`saathiLedger/${lines()[0].id}`), status: "paid"});
        await rejects(ledger.reverseSale(deps, amitCaller, {saleId}), "permission-denied");
        await ledger.reverseSale(deps, boss, {saleId, reason: "Chargeback"});
        expect(lines().find((l) => l.portion === "bonus")!.status).toBe("reversed");
        expect(lines().find((l) => l.type === "reversal")).toMatchObject({amount: -1124.63, status: "available"});
        expect(store().get("agents/amit/months/2026-12")!.lineUsed).toBe(0);
        await rejects(ledger.reverseSale(deps, boss, {saleId}), "failed-precondition", /already/);
    });

    it("super admin marks a payment made outside the app", async () => {
        const r = await ledger.adminMarkPaid(deps, boss, {companyId: "c1", planId: "catalogue_pro", amount: 4999});
        expect(r).toMatchObject({resolvedAs: "new_sale"});
        expect(store().get("companies/c1")).toMatchObject({pack: "catalogue_pro", hasPaid: true});
        await rejects(ledger.adminMarkPaid(deps, amitCaller, {companyId: "c1", planId: "pos_pro", amount: 1}), "permission-denied");
    });

    it("WhatsApp on the shop's own number pays the owner by pack", async () => {
        const orderId = "wa1";
        const order = {companyId: "c1", targetCollection: "whatsappActivationRequests", product: "whatsapp", waKind: "official", planId: "official_50k", baseAmount: 8500, discountAmount: 0, status: "paid", paidAt: clock};
        const r = await ledger.recordOrder(deps, orderId, order);
        await ledger.processSale(deps, (r as {saleId: string}).saleId);
        expect(lines()).toEqual([expect.objectContaining({type: "addon", amount: 800, portion: "full"})]);
    });
});

const round = (n: number) => Math.round(n * 100) / 100;

describe("payouts", () => {
    beforeEach(async () => {
        shop("c1", {referralDetails: {referrerId: "amit", code: "AMIT1234", type: "agent"}});
        await shops.assignShopOwner(deps, "c1");
        await pay("c1", "enterprise", 7999);
        at("2026-12-18T10:00:00+05:30");
        await daily(deps);
    });

    it("needs KYC checked and payout details in the partner's name", async () => {
        await rejects(payouts.requestWithdrawal(deps, "amit"), "failed-precondition", /KYC/);
        await partners.verifyKyc(deps, boss, {uid: "amit", status: "verified"});
        await rejects(payouts.requestWithdrawal(deps, "amit"), "failed-precondition", /bank or UPI/);
        await rejects(payouts.updatePayoutDetails(deps, "amit", {type: "upi", upiId: "nope", holder: "Amit Sharma"}), "invalid-argument");
        await payouts.updatePayoutDetails(deps, "amit", {type: "upi", upiId: "amit@okhdfcbank", holder: "Amit Sharma"});
        const p = await payouts.requestWithdrawal(deps, "amit");
        expect(p).toMatchObject({gross: 2999.63, gst: 0, net: 2999.63, status: "requested"});
        expect(store().get("agents/amit")!.balances).toMatchObject({available: 0, processing: 2999.63});
        await rejects(payouts.requestWithdrawal(deps, "amit"), "already-exists");

        const batch = await payouts.buildBatch(deps, boss);
        expect(batch.rows).toEqual([expect.objectContaining({partner: "Amit", upiId: "amit@okhdfcbank", net: 2999.63})]);
        await rejects(payouts.markPayoutPaid(deps, boss, {payoutId: p.payoutId, utr: "12"}), "invalid-argument");
        await payouts.markPayoutPaid(deps, boss, {payoutId: p.payoutId, utr: "UTR123456789"});
        expect(store().get(`saathiPayouts/${p.payoutId}`)).toMatchObject({status: "paid", utr: "UTR123456789"});
        expect(store().get("agents/amit")!.balances).toMatchObject({paidTotal: 2999.63, processing: 0});
    });

    it("pays GST-registered partners 18% on top once their invoice is in, and can take it back", async () => {
        await partners.verifyKyc(deps, boss, {uid: "amit", status: "verified"});
        await payouts.updatePayoutDetails(deps, "amit", {type: "bank", account: "123456789012", ifsc: "SBIN0001234", holder: "Amit Sharma"});
        await partners.setPartnerGst(deps, "amit", {registered: true, gstin: "08ABCDE1234F1Z5"});
        const p = await payouts.requestWithdrawal(deps, "amit");
        expect(p).toMatchObject({gst: 539.93, net: 3539.56, status: "awaiting_invoice"});
        await rejects(payouts.attachGstInvoice(deps, "amit", {payoutId: p.payoutId, path: "elsewhere/x.pdf"}), "invalid-argument");
        await payouts.attachGstInvoice(deps, "amit", {payoutId: p.payoutId, path: "partnerInvoices/amit/inv1.pdf"});
        await payouts.markPayoutPaid(deps, boss, {payoutId: p.payoutId, utr: "UTR123456789"});
        await payouts.markGstNotClaimable(deps, boss, {payoutId: p.payoutId});
        expect(lines().find((l) => l.type === "gst_recovery")).toMatchObject({amount: -539.93, status: "available"});
    });

    it("a rejected payout puts the money back", async () => {
        await partners.verifyKyc(deps, boss, {uid: "amit", status: "verified"});
        await payouts.updatePayoutDetails(deps, "amit", {type: "upi", upiId: "amit@okhdfcbank", holder: "Amit Sharma"});
        const p = await payouts.requestWithdrawal(deps, "amit");
        await payouts.rejectPayout(deps, boss, {payoutId: p.payoutId, reason: "UPI name doesn't match PAN"});
        expect(store().get("agents/amit")!.balances.available).toBe(2999.63);
    });
});

describe("partner sign-up", () => {
    const fakeAuth = () => {
        const users: string[] = [];
        return {
            users,
            port: {
                createUser: async (email: string) => {
                    if (users.includes(email)) throw Object.assign(new Error("x"), {code: "auth/email-already-exists"});
                    users.push(email);
                    return `u${users.length}`;
                },
                setClaims: async () => undefined,
                deleteUser: async () => undefined,
            },
        };
    };
    const form = {
        name: "Neha Gupta",
        phone: "+91 98290 12345",
        email: "neha@x.in",
        password: "secret1",
        address: {line: "12 MI Road", city: "Jaipur", pincode: "302001", state: "Rajasthan"},
        pan: "abcde1234f",
        age18: true,
        agreement: true,
    };

    it("makes the partner, a unique code, the PAN lock and the recruiter link", async () => {
        const a = fakeAuth();
        const r = await partners.registerPartner({...deps, auth: a.port}, {...form, referredByCode: "AMIT1234"});
        expect(r.code).toBe("NEHA2345");
        expect(store().get(`agents/${r.uid}`)).toMatchObject({kind: "agent", recruiterId: "amit", panLast4: "234F", consents: {agreementVersion: "2026-12"}});
        expect(store().get("panIndex/ABCDE1234F")).toMatchObject({agentId: r.uid});
        expect(store().get(`agents/${r.uid}/private/kyc`)).toMatchObject({pan: "ABCDE1234F"});
        await rejects(partners.registerPartner({...deps, auth: a.port}, {...form, email: "other@x.in"}), "already-exists", /PAN/);
    });

    it("checks age, agreement, pincode and the recruiter code", async () => {
        const a = fakeAuth();
        await rejects(partners.registerPartner({...deps, auth: a.port}, {...form, age18: false}), "invalid-argument", /18/);
        await rejects(partners.registerPartner({...deps, auth: a.port}, {...form, address: {city: "Jaipur", pincode: "30"}}), "invalid-argument", /6 digits/);
        await rejects(partners.registerPartner({...deps, auth: a.port}, {...form, referredByCode: "ZZZZ0000"}), "invalid-argument", /No partner/);
        expect(await partners.lookupPartnerCode(deps, {code: "amit1234"})).toEqual({found: true, name: "Amit", city: "Jaipur"});
    });
});

describe("jobs", () => {
    it("forfeits a renewal bonus that wasn't earned, releases a 3-year bonus if the shop is active", async () => {
        shop("c1", {referralDetails: {referrerId: "amit", code: "AMIT1234", type: "agent"}});
        await shops.assignShopOwner(deps, "c1");
        await pay("c1", "pos_pro:3y", 4999);
        shop("c2", {ownerPhoneNumber: "9414370219", referralDetails: {referrerId: "amit", code: "AMIT1234", type: "agent"}});
        await shops.assignShopOwner(deps, "c2");
        await pay("c2", "pos_pro", 2999);
        at("2027-12-20T10:00:00+05:30");
        db.store.set("agents/amit/months/2027-11", {ownPaidSales: 1});
        const r = await daily(deps);
        expect(r).toMatchObject({forfeited: 0, released: 1});
        expect(lines().find((l) => l.type === "three_year" && l.portion === "bonus")!.status).toBe("pending");
        at("2028-01-05T10:00:00+05:30");
        expect(await daily(deps)).toMatchObject({forfeited: 1});
        expect(lines().find((l) => l.type === "new_sale" && l.portion === "bonus")!.status).toBe("forfeited");
    });

    it("marks partners active, dormant or locked on the 1st", async () => {
        expect(statusFrom([1, 0, 0])).toBe("active");
        expect(statusFrom([0, 1, 0])).toBe("dormant");
        expect(statusFrom([0, 0, 0])).toBe("locked");
        db.store.set("agents/amit", {...store().get("agents/amit"), firstPaidSaleAt: new Date("2026-08-01")});
        // Go-live month: no month records before it, so nobody is locked for "no sales".
        at("2026-12-01T01:00:00+05:30");
        expect(await monthly(deps)).toMatchObject({locked: 0, active: 0});
        at("2027-01-01T01:00:00+05:30");
        expect(await monthly(deps)).toMatchObject({locked: 0, dormant: 2});
        expect(store().get("agents/amit")!.status).toBe("dormant");
        // A sale in March keeps him active; three empty full months (Jan, Feb, Mar) lock him.
        db.store.set("agents/amit/months/2027-03", {ownPaidSales: 1});
        at("2027-04-01T01:00:00+05:30");
        expect(await monthly(deps)).toMatchObject({active: 1, dormant: 1});
        db.store.delete("agents/amit/months/2027-03");
        expect(await monthly(deps)).toMatchObject({locked: 1, dormant: 1});
        expect(store().get("agents/amit")!.status).toBe("locked");
        expect(store().get("agents/priya")!.status).toBe("dormant");
    });
});

describe("migration", () => {
    it("moves old balances, owners, plan periods and partner leads, and can run twice", async () => {
        db.store.set("agents/amit", {...store().get("agents/amit"), unpaidBalance: 1800});
        db.store.set("companies/old1", {name: "Old Shop", ownerPhoneNumber: "9414370220", isTrial: false, pack: "pos_pro", expiryDate: new Date("2027-03-01"), referralDetails: {referrerId: "amit", type: "agent"}});
        db.store.set("manualLeads/m1", {agencyId: "amit", name: "A", phoneNumber: "98290 11111", createdAt: new Date("2026-10-01"), notes: "Wants a demo"});
        db.store.set("manualLeads/m2", {agencyId: "priya", name: "A again", phoneNumber: "9829011111", createdAt: new Date("2026-11-01")});

        const dry = await migrate(deps, boss, {step: "partners"});
        expect(dry).toMatchObject({dryRun: true, openingBalances: 1, openingTotal: 1800});
        expect(store().has("saathiLedger/open_amit")).toBe(false);
        await migrate(deps, boss, {step: "partners", dryRun: false});
        expect(store().get("saathiLedger/open_amit")).toMatchObject({amount: 1800, status: "available"});
        expect(store().get("agents/amit")!.balances.available).toBe(1800);
        expect(await migrate(deps, boss, {step: "partners", dryRun: false})).toMatchObject({openingBalances: 0});

        const co = await migrate(deps, boss, {step: "companies", dryRun: false});
        expect(co).toMatchObject({paid: 1, toPartners: 1, periods: 1, leadsMade: 1});
        expect(store().get("companies/old1")!.saathi).toMatchObject({everPaid: true, currentPeriod: {planId: "pos_pro", paidBase: 2999}});
        expect(store().get("companies/old1")!.owner).toMatchObject({agentId: "amit", source: "migration"});

        const ml = await migrate(deps, boss, {step: "manualLeads", dryRun: false});
        expect(ml).toMatchObject({added: 1, duplicates: 1});
        const lead = store().get(`crmLeads/${store().get("leadIndex/ph_9829011111")!.leadId}`)!;
        expect(lead.owner.agentId).toBe("amit");
        expect(lead.hold.until.getTime() - clock.getTime()).toBe(15 * 86_400_000);
        await rejects(migrate(deps, amitCaller, {step: "partners"}), "permission-denied");
    });
});
