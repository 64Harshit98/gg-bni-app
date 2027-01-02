import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { AGENT_WINDOW_DAYS, agentWindowDaysLeft } from './freePlan';

// The free plan rules the Cloud Functions use (plain CommonJS, no Firebase in it).
const freePlan = createRequire(import.meta.url)('../../functions/lib/freePlan.js');

const DAY = 86_400_000;
const signedUpAt = new Date('2027-01-01T10:00:00+05:30');
const daysLater = (n: number) => new Date(signedUpAt.getTime() + n * DAY);

const pay = (over: Record<string, unknown> = {}) => freePlan.partnerPayout({
    pack: 'pos_pro', planPrice: 5000, tier: 'silver', signedUpAt, paidAt: daysLater(5),
    isRenewal: false, isReferralPartner: false, accountOwner: undefined, ...over,
});

describe('what a partner earns', () => {
    it("agent's code, paid within 30 days: full commission, and the shop stays the agent's", () => {
        expect(pay()).toEqual({ type: 'New Sale', amount: 2000, countsToward: true, accountOwner: 'agent' });
        expect(pay({ paidAt: daysLater(30) }).type).toBe('New Sale');
    });
    it('paid after 30 days: ₹1,000 once (₹200 for Calci), counted nowhere, and the shop is Sellar\'s', () => {
        const late = new Date(daysLater(30).getTime() + 1);
        expect(pay({ paidAt: late })).toEqual({ type: 'Referral', amount: 1000, countsToward: false, accountOwner: 'sellar' });
        expect(pay({ paidAt: late, pack: 'pos_basic', planPrice: 999 }).amount).toBe(200);
    });
    it("referral partner's code: the one-time fee, however soon the shop pays", () => {
        expect(pay({ isReferralPartner: true })).toEqual({ type: 'Referral', amount: 1000, countsToward: false, accountOwner: 'sellar' });
        expect(pay({ isReferralPartner: true, pack: 'pos_basic', planPrice: 999 }).amount).toBe(200);
    });
    it("renewals pay the agent on their own shop, and no one on Sellar's or a referral partner's", () => {
        const renewal = { isRenewal: true, paidAt: daysLater(370) };
        expect(pay({ ...renewal, accountOwner: 'agent' })).toMatchObject({ type: 'Renewal', amount: 750, countsToward: true });
        expect(pay({ ...renewal, accountOwner: 'sellar' })).toBeNull();
        expect(pay({ ...renewal, isReferralPartner: true })).toBeNull();
    });
    it('no plan price, no payout; an unknown sign-up date gets the one-time fee', () => {
        expect(pay({ planPrice: 0 })).toBeNull();
        expect(pay({ signedUpAt: null }).type).toBe('Referral');
    });
});

describe('whose shop it is', () => {
    const referralDetails = { type: 'agent', referrerId: 'a1' };
    it("the agent's until Sellar takes it over", () => {
        expect(freePlan.shopAgentId({ referralDetails })).toBe('a1');
        expect(freePlan.shopAgentId({ referralDetails, accountOwner: 'sellar' })).toBeNull();
        expect(freePlan.shopAgentId({})).toBeNull();
        expect(freePlan.shopAgentId({ referralDetails: { type: 'company', referrerId: 'CMP-1' } })).toBeNull();
    });
    it('the Sellar Saathi owner wins where it is set', () => {
        expect(freePlan.shopAgentId({ referralDetails, owner: { type: 'sellar' } })).toBeNull();
        expect(freePlan.shopAgentId({ owner: { type: 'agent', agentId: 'a2' } })).toBe('a2');
    });
});

describe('launch day: which trial shops move to free', () => {
    const at = (n: number) => daysLater(n);
    const trial = { pack: 'enterprise', isTrial: true, createdAt: at(0), expiryDate: at(3) };
    it('a 3, 7 or 28-day trial that never paid moves, ended or not', () => {
        expect(freePlan.trialNeverPaid(trial, false)).toBe(true);
        expect(freePlan.trialNeverPaid({ ...trial, expiryDate: at(7) }, false)).toBe(true);
        expect(freePlan.trialNeverPaid({ ...trial, expiryDate: at(28) }, false)).toBe(true);
    });
    it('a trial a super admin extended past a month counts as paid', () => {
        expect(freePlan.trialNeverPaid({ ...trial, expiryDate: at(33) }, false)).toBe(false);
        expect(freePlan.trialNeverPaid({ ...trial, expiryDate: at(368) }, false)).toBe(false);
    });
    it('any sign of payment counts as paid', () => {
        expect(freePlan.trialNeverPaid(trial, true)).toBe(false);
        expect(freePlan.trialNeverPaid({ ...trial, hasPaid: true }, false)).toBe(false);
        expect(freePlan.trialNeverPaid({ ...trial, paidAt: at(1) }, false)).toBe(false);
        expect(freePlan.trialNeverPaid({ ...trial, lastCommissionPaidAt: at(1) }, false)).toBe(false);
    });
    it('missing dates, no trial flag or already free: not moved', () => {
        expect(freePlan.trialNeverPaid({ ...trial, createdAt: undefined }, false)).toBe(false);
        expect(freePlan.trialNeverPaid({ ...trial, expiryDate: null }, false)).toBe(false);
        expect(freePlan.trialNeverPaid({ ...trial, isTrial: false }, false)).toBe(false);
        expect(freePlan.trialNeverPaid({ ...trial, pack: 'enterprise_lite' }, false)).toBe(false);
        expect(freePlan.trialNeverPaid(undefined, false)).toBe(false);
    });
    it('reads Firestore timestamps and plain { seconds } objects', () => {
        const ts = (d: Date) => ({ toMillis: () => d.getTime() });
        expect(freePlan.trialNeverPaid({ ...trial, createdAt: ts(at(0)), expiryDate: ts(at(3)) }, false)).toBe(true);
        expect(freePlan.trialNeverPaid({ ...trial, createdAt: { _seconds: at(0).getTime() / 1000 }, expiryDate: { seconds: at(40).getTime() / 1000 } }, false)).toBe(false);
    });
});

describe('sign-up trial: 3 days of Enterprise, then the free plan', () => {
    const at = (n: number) => daysLater(n);
    const shop = { pack: 'enterprise', isTrial: true, createdAt: at(0), expiryDate: at(3), freeAfterTrialAt: at(3) };
    const status = (c: object | undefined, day: number) => freePlan.signupTrialStatus(c, at(day));
    it('runs for 3 days, then moves', () => {
        expect(freePlan.SIGNUP_TRIAL_DAYS).toBe(3);
        expect(status(shop, 1)).toBe('wait');
        expect(status(shop, 3)).toBe('move');
        expect(status(shop, 10)).toBe('move');
    });
    it('a short extension by a super admin moves it later', () => {
        expect(status({ ...shop, expiryDate: at(10) }, 5)).toBe('wait');
        expect(status({ ...shop, expiryDate: at(10) }, 11)).toBe('move');
    });
    it('a shop activated by hand (end date pushed past a month) is never moved', () => {
        expect(status({ ...shop, expiryDate: at(368) }, 5)).toBe('done');
        expect(status({ ...shop, expiryDate: at(368) }, 400)).toBe('done');
    });
    it('paid, no longer a trial, already free, or an older trial: never moved', () => {
        expect(status({ ...shop, hasPaid: true }, 5)).toBe('done');
        expect(status({ ...shop, paidAt: at(2) }, 5)).toBe('done');
        expect(status({ ...shop, isTrial: false, pack: 'pos_pro' }, 5)).toBe('done');
        expect(status({ ...shop, pack: 'enterprise_lite' }, 5)).toBe('done');
        expect(status({ ...shop, freeAfterTrialAt: undefined }, 5)).toBe('done');
        expect(status(undefined, 5)).toBe('done');
    });
    it('reads Firestore timestamps', () => {
        const ts = (d: Date) => ({ toMillis: () => d.getTime() });
        expect(status({ ...shop, expiryDate: ts(at(3)), freeAfterTrialAt: ts(at(3)) }, 4)).toBe('move');
    });
});

describe('busy free shops', () => {
    const kinds = (before: object | undefined, after: object) => freePlan.usageEvents(before, after).map((e: { kind: string }) => e.kind);
    it('raises a hot lead once, on the 40th bill or the 8th order', () => {
        expect(kinds({ sales: 38 }, { sales: 39 })).toEqual([]);
        expect(kinds({ sales: 39 }, { sales: 40 })).toEqual(['hot']);
        expect(kinds({ sales: 40 }, { sales: 41 })).toEqual([]);
        expect(kinds({ orders: 7 }, { orders: 8 })).toEqual(['hot']);
        expect(kinds(undefined, { sales: 1 })).toEqual([]);
    });
    it('flags the 10th deleted bill of the month', () => {
        expect(kinds({ salesDeleted: 9 }, { salesDeleted: 10 })).toEqual(['deletes']);
        expect(kinds({ salesDeleted: 10 }, { salesDeleted: 11 })).toEqual([]);
    });
});

describe('days in India', () => {
    it('a new day starts at 18:30 UTC', () => {
        expect(freePlan.istDayKey(new Date('2027-01-31T18:29:59Z'))).toBe('2027-01-31');
        expect(freePlan.istDayKey(new Date('2027-01-31T18:30:00Z'))).toBe('2027-02-01');
    });
    it('counts calendar days to the end of a plan', () => {
        const nineAm = new Date('2027-03-10T09:00:00+05:30');
        expect(freePlan.istDaysUntil(new Date('2027-03-10T23:59:59+05:30'), nineAm)).toBe(0);
        expect(freePlan.istDaysUntil(new Date('2027-03-11T00:00:00+05:30'), nineAm)).toBe(1);
        expect(freePlan.istDaysUntil(new Date('2027-03-25T23:59:59+05:30'), nineAm)).toBe(15);
        expect(freePlan.istDaysUntil(new Date('2027-03-09T23:59:59+05:30'), nineAm)).toBe(-1);
    });
});

describe('the days left a partner sees', () => {
    it('matches the server: 30 on the first day, 1 on the last, 0 once the window is over', () => {
        expect(AGENT_WINDOW_DAYS).toBe(30);
        expect(agentWindowDaysLeft(signedUpAt, signedUpAt)).toBe(30);
        const lastDay = daysLater(29.5);
        expect(agentWindowDaysLeft(signedUpAt, lastDay)).toBe(1);
        expect(freePlan.inAgentWindow(signedUpAt, lastDay)).toBe(true);
        expect(agentWindowDaysLeft(signedUpAt, daysLater(31))).toBe(0);
        expect(freePlan.inAgentWindow(signedUpAt, daysLater(31))).toBe(false);
    });
});
