import { describe, expect, it } from 'vitest';
import { EDIT, applyPatch, beforeOf, pasteValues, pickChoice, realChanges, STAGE_CHOICES } from './gridEdit';
import type { Lead } from './types';

const lead = {
  id: 'l1', businessName: 'Sahu Automobile', name: 'Rohit', city: 'Jaipur', pincode: null, email: null, gstin: null,
  stage: 'new', temperature: 'hot', interestPlan: null, expectedValue: 0, tags: [], metAt: null,
} as unknown as Lead;

describe('pickChoice', () => {
  it('matches labels, values and unique prefixes', () => {
    expect(pickChoice('Ready to pay', STAGE_CHOICES)).toBe('ready');
    expect(pickChoice('ready', STAGE_CHOICES)).toBe('ready');
    expect(pickChoice('cont', STAGE_CHOICES)).toBe('contacted');
    expect(pickChoice('not', STAGE_CHOICES)).toBe('not_interested');
    expect(pickChoice('maybe', STAGE_CHOICES)).toBeNull();
  });
  it('reads a plan with its price', () => {
    expect(EDIT.plan.patch('POS ₹2,999', lead)).toEqual({ interestPlan: 'pos_pro' });
    expect(EDIT.plan.patch('', lead)).toEqual({ interestPlan: null });
  });
});

describe('edit specs', () => {
  it('tidy and check typed values', () => {
    expect(EDIT.value.patch('₹3,999', lead)).toEqual({ expectedValue: 3999 });
    expect(EDIT.value.patch('lots', lead)).toMatch(/isn't an amount/);
    expect(EDIT.pincode.patch('302 001', lead)).toEqual({ pincode: '302001' });
    expect(EDIT.pincode.patch('123', lead)).toMatch(/6 digits/);
    expect(EDIT.lead.patch('  ', lead)).toMatch(/can't be empty/);
    expect(EDIT.tags.patch('Expo; wholesale', lead)).toEqual({ tags: ['expo', 'wholesale'] });
    expect(EDIT.temperature.patch('', lead)).toMatch(/Pick a temperature/);
    expect(EDIT.lead.clear).toBeUndefined();
  });
});

describe('undo and pending edits', () => {
  it('skips no-op edits', () => {
    expect(realChanges({ city: 'Jaipur' }, lead)).toBeNull();
    expect(realChanges({ pincode: '' }, lead)).toBeNull();
    expect(realChanges({ city: 'Ajmer', temperature: 'hot' }, lead)).toEqual({ city: 'Ajmer' });
  });
  it('undo of a plan puts the old value back too', () => {
    expect(beforeOf({ interestPlan: 'pos_basic' }, { ...lead, expectedValue: 1768 })).toEqual({ interestPlan: null, expectedValue: 1768 });
    expect(beforeOf({ tags: ['x'] }, lead)).toEqual({ tags: [] });
  });
  it('shows the plan price straight away, like the server will', () => {
    expect(applyPatch(lead, { interestPlan: 'pos_basic' }).expectedValue).toBe(999);
    expect(applyPatch(lead, { interestPlan: 'pos_basic', expectedValue: 500 }).expectedValue).toBe(500);
    expect(applyPatch({ ...lead, city: 'Ajmer' }, { city: null }).city).toBe('');
  });
  it('reads a pasted column', () => {
    expect(pasteValues('Hot\r\nCold\r\n')).toEqual(['Hot', 'Cold']);
    expect(pasteValues('a\tb\nc')).toEqual(['a', 'c']);
  });
});
