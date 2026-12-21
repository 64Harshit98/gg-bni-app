import {describe, expect, it} from "vitest";
import {BUILT_IN, pickVersion} from "./config";
import {addMonths} from "./dates";
import {computeLines, EngineCtx, EngineSale, EngineShop, lineCommission} from "./engine";
import {canUpgrade, quoteUpgrade} from "./upgrade";

const cfg = pickVersion(BUILT_IN, new Date("2026-12-15T10:00:00+05:30"));
const paidAt = new Date("2026-12-15T10:00:00+05:30");
const availableAt = new Date("2026-12-18T23:59:00+05:30");

const sale = (x: Partial<EngineSale> = {}): EngineSale => ({
    kind: "new",
    planId: "pos_pro",
    term: "1y",
    addon: null,
    addonPack: null,
    base: 2999,
    paidAt,
    periodEnd: addMonths(paidAt, 12),
    ...x,
});
const shop = (x: Partial<EngineShop> = {}): EngineShop => ({
    everPaidBefore: false,
    matchedCustomer: false,
    isOfferShop: false,
    referralPaid: false,
    ...x,
});
const ctx = (x: Partial<EngineCtx> = {}): EngineCtx => ({
    owner: {id: "amit", kind: "agent", tier: "Bronze", status: "active", activeForRenewals: true},
    lineUsed: 0,
    availableAt,
    ownerFirstSaleAt: null,
    recruiter: null,
    ...x,
});
const total = (r: ReturnType<typeof computeLines>, who = "amit") =>
    Math.round(r.lines.filter((l) => l.agentId === who).reduce((s, l) => s + l.amount, 0) * 100) / 100;

describe("the monthly line", () => {
    it("pays 50% under the line, split 75 now and 25 as a renewal bonus", () => {
        const r = computeLines(sale(), shop(), ctx(), cfg);
        expect(r.resolvedAs).toBe("new_sale");
        expect(total(r)).toBe(1499.5);
        expect(r.lines.map((l) => [l.portion, l.amount, l.status])).toEqual([
            ["main", 1124.63, "pending"],
            ["bonus", 374.87, "bonus_due"],
        ]);
        expect(r.lines[0].availableAt).toEqual(availableAt);
        // Bonus waits for the renewal: plan end + 15 days.
        expect(r.lines[1].bonusDueAt!.getTime()).toBe(addMonths(paidAt, 12).getTime() + 15 * 86_400_000);
        expect(r.lines[1].bonusCondition).toBe("renewal");
        expect(r).toMatchObject({lineAdd: 2999, ownSale: true});
    });

    it("pays price minus 500 above the line", () => {
        expect(total(computeLines(sale(), shop(), ctx({lineUsed: 15000}), cfg))).toBe(2499);
    });

    it("splits a sale that crosses the line, taking the 500 only on the part above", () => {
        // 1,000 under at 50% = 500; 1,999 over pays 1,999 − 500 × 1,999/2,999.
        expect(lineCommission(2999, 14000, 15000, cfg)).toBe(2165.72);
        expect(total(computeLines(sale(), shop(), ctx({lineUsed: 14000}), cfg))).toBe(2165.72);
    });

    it("gives agencies a 30,000 line", () => {
        const agency = ctx({owner: {id: "amit", kind: "agency", tier: "Bronze", status: "active", activeForRenewals: true}, lineUsed: 20000});
        expect(total(computeLines(sale(), shop(), agency, cfg))).toBe(1499.5);
    });
});

describe("plans that sit outside the line", () => {
    it("pays Calci 200 on 1 year and 600 on 3 years, all at once", () => {
        const one = computeLines(sale({planId: "pos_basic", base: 999}), shop(), ctx(), cfg);
        expect(one.lines.map((l) => [l.type, l.portion, l.amount])).toEqual([["calci", "full", 200]]);
        expect(one).toMatchObject({lineAdd: 0, ownSale: false});
        expect(total(computeLines(sale({planId: "pos_basic", term: "3y", base: 2499}), shop(), ctx(), cfg))).toBe(600);
        // A Calci renewal pays the same 200.
        expect(total(computeLines(sale({planId: "pos_basic", base: 999}), shop({everPaidBefore: true}), ctx(), cfg))).toBe(200);
    });

    it("pays 3-year plans a flat half price: 75 now, 25 after 12 months if the shop is active", () => {
        const r = computeLines(sale({term: "3y", base: 4999, periodEnd: addMonths(paidAt, 36)}), shop(), ctx(), cfg);
        expect(r.resolvedAs).toBe("three_year");
        expect(total(r)).toBe(2500);
        expect(r.lines[1]).toMatchObject({status: "bonus_due", bonusCondition: "shopActive", amount: 625});
        expect(r.lines[1].bonusDueAt).toEqual(addMonths(paidAt, 12));
        expect(r).toMatchObject({lineAdd: 0, ownSale: true});
        expect(total(computeLines(sale({planId: "enterprise", term: "3y", base: 9999}), shop(), ctx(), cfg))).toBe(5000);
        expect(total(computeLines(sale({planId: "catalogue_pro", term: "3y", base: 7999}), shop(), ctx(), cfg))).toBe(4000);
    });

    it("pays offer shops 50% at once until 31 December, then normal rules", () => {
        const offer = computeLines(sale({base: 999}), shop({isOfferShop: true}), ctx(), cfg);
        expect(offer.lines.map((l) => [l.type, l.portion, l.amount])).toEqual([["offer", "full", 499.5]]);
        expect(offer.ownSale).toBe(false);
        const late = computeLines(sale({base: 999, paidAt: new Date("2027-01-02T10:00:00+05:30")}), shop({isOfferShop: true}), ctx(), cfg);
        expect(late.resolvedAs).toBe("new_sale");
    });
});

describe("renewals", () => {
    it("pays the tier rate, split, to an active owner", () => {
        const silver = ctx({owner: {id: "amit", kind: "agent", tier: "Silver", status: "active", activeForRenewals: true}});
        const r = computeLines(sale(), shop({everPaidBefore: true}), silver, cfg);
        expect(r.resolvedAs).toBe("renewal");
        expect(total(r)).toBe(449.85);
        expect(r).toMatchObject({lineAdd: 0, ownSale: false});
    });

    it("locks renewal money while the owner had no own sale last month", () => {
        const dormant = ctx({owner: {id: "amit", kind: "agent", tier: "Gold", status: "dormant", activeForRenewals: false}});
        const r = computeLines(sale(), shop({everPaidBefore: true}), dormant, cfg);
        expect(r.lines.map((l) => l.status)).toEqual(["locked", "locked"]);
        expect(total(r)).toBe(599.8);
    });

    it("treats a 'new' shop that matched an old customer as a renewal", () => {
        const r = computeLines(sale(), shop({matchedCustomer: true}), ctx(), cfg);
        expect(r.resolvedAs).toBe("renewal");
        expect(total(r)).toBe(299.9);
    });
});

describe("upgrades", () => {
    it("1-year to 3-year pays the 3-year flat minus what was already paid", () => {
        const r = computeLines(
            sale({kind: "upgrade", planId: "enterprise", term: "3y", base: 7500}),
            shop({everPaidBefore: true}),
            ctx({upgrade: {alreadyPaid: 1499.5, targetListPrice: 9999}}),
            cfg,
        );
        expect(r.resolvedAs).toBe("upgrade");
        expect(total(r)).toBe(3500.5);
        expect(r.lines[1]).toMatchObject({bonusCondition: "shopActive"});
        expect(r.lineAdd).toBe(0);
    });

    it("1-year to 1-year pays the new plan's line commission minus what was paid; the payment counts on the line", () => {
        const r = computeLines(
            sale({kind: "upgrade", planId: "enterprise", base: 5000}),
            shop({everPaidBefore: true}),
            ctx({upgrade: {alreadyPaid: 1499.5, targetListPrice: 7999}}),
            cfg,
        );
        expect(total(r)).toBe(2500);
        expect(r.lineAdd).toBe(5000);
    });

    it("never pays a negative upgrade", () => {
        const r = computeLines(
            sale({kind: "upgrade", planId: "enterprise", term: "3y", base: 100}),
            shop({everPaidBefore: true}),
            ctx({upgrade: {alreadyPaid: 6000, targetListPrice: 9999}}),
            cfg,
        );
        expect(r.lines).toEqual([]);
    });
});

describe("add-ons", () => {
    it("pays the owner 75% on inventory setup, 25% on design, and 500/700/800 on WhatsApp", () => {
        const addon = (a: EngineSale["addon"], base: number, pack: string | null = null) =>
            total(computeLines(sale({kind: "addon", addon: a, base, addonPack: pack, planId: null}), shop(), ctx(), cfg));
        expect(addon("inventory", 1000)).toBe(750);
        expect(addon("design", 1000)).toBe(250);
        expect(addon("whatsapp_official", 5000, "official_25k")).toBe(700);
        expect(addon("whatsapp_sellar", 3500, "sellar_25k")).toBe(0);
    });

    it("pays nothing when Sellar owns the shop", () => {
        const r = computeLines(sale({kind: "addon", addon: "inventory", base: 1000}), shop(), ctx({owner: null}), cfg);
        expect(r.resolvedAs).toBe("none");
    });
});

describe("recruits and referral partners", () => {
    const recruiter = {id: "ravi", active: true};

    it("pays the recruiter 250 in full on each new sale in the recruit's first 12 months", () => {
        const r = computeLines(sale(), shop(), ctx({recruiter}), cfg);
        const line = r.lines.find((l) => l.agentId === "ravi")!;
        expect(line).toMatchObject({type: "recruit", portion: "full", amount: 250, status: "pending"});
        // 3-year sales count too.
        expect(total(computeLines(sale({term: "3y", base: 4999}), shop(), ctx({recruiter}), cfg), "ravi")).toBe(250);
    });

    it("pays no recruit share on Calci, renewals, after 12 months, or to an inactive recruiter", () => {
        const ravi = (r: ReturnType<typeof computeLines>) => total(r, "ravi");
        expect(ravi(computeLines(sale({planId: "pos_basic", base: 999}), shop(), ctx({recruiter}), cfg))).toBe(0);
        expect(ravi(computeLines(sale(), shop({everPaidBefore: true}), ctx({recruiter}), cfg))).toBe(0);
        expect(ravi(computeLines(sale(), shop(), ctx({recruiter, ownerFirstSaleAt: addMonths(paidAt, -13)}), cfg))).toBe(0);
        expect(ravi(computeLines(sale(), shop(), ctx({recruiter: {id: "ravi", active: false}}), cfg))).toBe(0);
    });

    it("pays referral partners 1,000 once per paid shop, nothing on Calci or renewals", () => {
        const ref = ctx({owner: {id: "amit", kind: "referral", tier: "Bronze", status: "active", activeForRenewals: true}});
        const first = computeLines(sale(), shop(), ref, cfg);
        expect(first.lines.map((l) => [l.type, l.amount, l.portion])).toEqual([["referral", 1000, "full"]]);
        expect(computeLines(sale(), shop({referralPaid: true}), ref, cfg).resolvedAs).toBe("none");
        expect(computeLines(sale({planId: "pos_basic", base: 999}), shop(), ref, cfg).resolvedAs).toBe("none");
        expect(computeLines(sale(), shop({everPaidBefore: true}), ref, cfg).resolvedAs).toBe("none");
    });

    it("pays nothing to Sellar's own shops or a partner who left", () => {
        expect(computeLines(sale(), shop(), ctx({owner: null}), cfg).resolvedAs).toBe("none");
        const gone = ctx({owner: {id: "amit", kind: "agent", tier: "Gold", status: "removed", activeForRenewals: false}});
        expect(computeLines(sale(), shop(), gone, cfg).resolvedAs).toBe("none");
    });
});

describe("rule versions", () => {
    it("uses the 2027 prices for sales from 1 January", () => {
        expect(pickVersion(BUILT_IN, new Date("2026-12-31T23:00:00+05:30")).prices["1y"].enterprise).toBe(7999);
        expect(pickVersion(BUILT_IN, new Date("2027-01-01T00:00:01+05:30")).prices["1y"].enterprise).toBe(4999);
    });
});

describe("upgrade quotes", () => {
    const period = {
        saleId: "s1",
        planId: "pos_pro" as const,
        term: "1y" as const,
        startAt: new Date("2026-06-01T12:00:00+05:30"),
        endAt: new Date("2027-06-01T12:00:00+05:30"),
        paidBase: 2999,
        months: 12,
    };

    it("charges whole months used at what the shop paid, and credits the rest", () => {
        // 3 months and a half used: 3 charged, the half month is free.
        const q = quoteUpgrade(period, {planId: "enterprise", term: "1y"}, 4999, new Date("2026-09-16T12:00:00+05:30"));
        expect(q.usedMonths).toBe(3);
        expect(q.credit).toBe(2249.25);
        expect(q.price).toBe(2749.75);
        expect(q.startAt.toISOString()).toBe(new Date("2026-09-16T12:00:00+05:30").toISOString());
    });

    it("gives the full credit in the first month and never charges below zero", () => {
        const q = quoteUpgrade(period, {planId: "pos_pro", term: "3y"}, 4999, new Date("2026-06-20T12:00:00+05:30"));
        expect(q.credit).toBe(2999);
        expect(q.price).toBe(2000);
        const big = quoteUpgrade({...period, paidBase: 9000}, {planId: "pos_pro", term: "3y"}, 4999, new Date("2026-06-20T12:00:00+05:30"));
        expect(big.price).toBe(0);
    });

    it("only allows a bigger plan or a longer term", () => {
        expect(canUpgrade({planId: "pos_pro", term: "1y"}, {planId: "catalogue_pro", term: "1y"})).toMatch(/Enterprise/);
        expect(canUpgrade({planId: "pos_pro", term: "3y"}, {planId: "enterprise", term: "1y"})).toMatch(/3-year/);
        expect(canUpgrade({planId: "pos_basic", term: "1y"}, {planId: "catalogue_pro", term: "1y"})).toBeNull();
        expect(() => quoteUpgrade(period, {planId: "enterprise", term: "1y"}, 4999, new Date("2027-07-01"))).toThrow(/ended/);
    });
});
