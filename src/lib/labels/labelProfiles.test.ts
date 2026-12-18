import { describe, it, expect } from 'vitest';
import {
    getActiveProfile, getActiveProfileId, listProfiles, newCustomProfile, PRESET_PROFILE_ID, rowsPerSheet,
    rowWidthMm, sanitizeCustomProfile, validateProfile, type LabelProfile,
} from './labelProfiles';

const custom: LabelProfile = { ...newCustomProfile('c1'), name: 'Shelf' };

describe('active profile', () => {
    it('falls back to the legacy labelSize when activeProfileId is missing', () => {
        expect(getActiveProfileId({ labelSize: '14x28' })).toBe(PRESET_PROFILE_ID['14x28']);
        expect(getActiveProfile({ labelSize: '14x28' }).presetSize).toBe('14x28');
        expect(getActiveProfileId({})).toBe(PRESET_PROFILE_ID['35x35']);
        expect(getActiveProfileId(null)).toBe(PRESET_PROFILE_ID['35x35']);
    });

    it('uses a saved custom profile', () => {
        const settings = { labelSize: '35x35' as const, labelProfiles: [custom], activeProfileId: 'c1' };
        expect(getActiveProfile(settings)).toEqual(custom);
    });

    it('falls back when the active custom profile was deleted', () => {
        expect(getActiveProfileId({ labelSize: '14x28', labelProfiles: [], activeProfileId: 'gone' })).toBe(PRESET_PROFILE_ID['14x28']);
    });

    it('honours a one-off override from the print page', () => {
        const settings = { labelProfiles: [custom], activeProfileId: PRESET_PROFILE_ID['35x35'] };
        expect(getActiveProfile(settings, 'c1').id).toBe('c1');
        expect(getActiveProfile(settings, 'missing').id).toBe(PRESET_PROFILE_ID['35x35']);
    });

    it('lists presets first', () => {
        expect(listProfiles({ labelProfiles: [custom] }).map((p) => p.id)).toEqual([PRESET_PROFILE_ID['35x35'], PRESET_PROFILE_ID['14x28'], 'c1']);
    });
});

describe('preset geometry matches the hand-tuned print CSS', () => {
    it('35×35 row is 110 mm, 28×14 row is 89 mm', () => {
        expect(rowWidthMm(getActiveProfile({ labelSize: '35x35' }))).toBe(110);
        expect(rowWidthMm(getActiveProfile({ labelSize: '14x28' }))).toBe(89);
    });
});

describe('validateProfile', () => {
    it('accepts the new-profile defaults once named', () => {
        expect(validateProfile(custom)).toEqual({ errors: [], warnings: [] });
    });

    it('needs a name and sane numbers', () => {
        const v = validateProfile({ ...custom, name: ' ', widthMm: 5, columns: 2.5 });
        expect(v.errors.length).toBe(3);
    });

    it('warns when a roll row is wider than a 4-inch printer', () => {
        const v = validateProfile({ ...custom, widthMm: 60, columns: 2 });
        expect(v.errors).toEqual([]);
        expect(v.warnings.length).toBe(1);
    });

    it('rejects a sheet row wider than A4', () => {
        const v = validateProfile({ ...custom, paper: 'sheet', widthMm: 70, columns: 4 });
        expect(v.errors.some((e) => e.includes('A4'))).toBe(true);
    });

    it('ignores sheet-only fields on a roll', () => {
        expect(validateProfile({ ...custom, rowGapMm: 99 }).errors).toEqual([]);
    });
});

describe('sheet maths', () => {
    it('fits 11 rows of 25 mm labels on A4 with 10 mm margins and 1 mm gaps', () => {
        expect(rowsPerSheet({ ...custom, paper: 'sheet', heightMm: 25, topMarginMm: 10, rowGapMm: 1 })).toBe(10);
        expect(rowsPerSheet({ ...custom, paper: 'sheet', heightMm: 25, topMarginMm: 5, rowGapMm: 0 })).toBe(11);
    });
});

describe('sanitizeCustomProfile', () => {
    it('fills every field so Firestore never sees undefined', () => {
        const p = sanitizeCustomProfile({ id: 'x', name: '  Jewel  ', widthMm: Number.NaN, columns: 2.4 });
        expect(p).toEqual({
            id: 'x', name: 'Jewel', widthMm: 50, heightMm: 25, columns: 2, gapMm: 0, sideMarginMm: 0,
            paper: 'roll', rowGapMm: 0, topMarginMm: 0,
        });
        expect(Object.values(p).every((v) => v !== undefined)).toBe(true);
    });
});
