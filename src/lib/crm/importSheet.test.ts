import { describe, expect, it } from 'vitest';
import { guessMapping, parseFollowUp, prepareRow } from './importSheet';

describe('guessMapping', () => {
  it('matches common headers and does not reuse a column', () => {
    const m = guessMapping(['Mobile No', 'Shop Name', 'Owner Name', 'City', 'PIN Code', 'GST No', 'Remarks', 'Follow up date']);
    expect(m).toMatchObject({
      phone: 'Mobile No', businessName: 'Shop Name', name: 'Owner Name', city: 'City',
      pincode: 'PIN Code', gstin: 'GST No', note: 'Remarks', followUpAt: 'Follow up date',
    });
  });
  it('a plain "Name" column is the owner, not the shop', () => {
    expect(guessMapping(['Name', 'Phone'])).toEqual({ name: 'Name', phone: 'Phone' });
  });
});

describe('parseFollowUp', () => {
  it('reads Indian day-first dates and times', () => {
    expect(new Date(parseFollowUp('15/12/2026') as string).getHours()).toBe(11);
    const d = new Date(parseFollowUp('5-1-27 4:30 pm') as string);
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]).toEqual([2027, 0, 5, 16, 30]);
    expect(new Date(parseFollowUp('2026-12-15') as string).getDate()).toBe(15);
  });
  it('reads Excel date numbers', () => {
    expect(new Date(parseFollowUp('46371') as string).getDate()).toBe(15); // 15 Dec 2026
  });
  it('flags dates that do not exist or cannot be read', () => {
    expect(parseFollowUp('31/02/2026')).toBe('bad');
    expect(parseFollowUp('next week')).toBe('bad');
    expect(parseFollowUp('')).toBeNull();
  });
});

describe('prepareRow', () => {
  const map = guessMapping(['Phone', 'Shop', 'Keen', 'Plan', 'Value', 'Tags', 'Follow up', 'GST']);
  it('tidies values into what the server takes', () => {
    const r = prepareRow({ Phone: '98290 41235', Shop: 'Gupta Mobile', Keen: 'HOT', Plan: 'Catalogue', Value: '₹3,999', Tags: 'expo; wholesale', 'Follow up': '15/12/2026', GST: '08abcde1234f1z5' }, map, 2)!;
    expect(r.problem).toBeUndefined();
    expect(r.data).toMatchObject({
      row: 2, phone: '98290 41235', businessName: 'Gupta Mobile', temperature: 'hot', interestPlan: 'catalogue_pro',
      expectedValue: 3999, tags: ['expo', 'wholesale'], gstin: '08ABCDE1234F1Z5', nextStep: 'Call back',
    });
  });
  it('skips blank rows and flags a bad date', () => {
    expect(prepareRow({ Phone: '', Shop: ' ' }, map, 3)).toBeNull();
    expect(prepareRow({ Phone: '9829041235', 'Follow up': 'soon' }, map, 4)!.problem).toMatch(/follow-up date/);
  });
});
