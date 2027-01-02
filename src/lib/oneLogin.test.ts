import { describe, expect, it } from 'vitest';
import { loginDecision, readActiveLogin } from './oneLogin';

const phone = (at: number) => ({ device: 'phone', at });
const laptop = (at: number) => ({ device: 'laptop', at });

describe('one login at a time on the free plan', () => {
    it('the first login, and any newer one, is saved', () => {
        expect(loginDecision(phone(100), null)).toBe('claim');
        expect(loginDecision(laptop(200), phone(100))).toBe('claim');
        expect(loginDecision(phone(300), phone(100))).toBe('claim');
    });

    it('the older login on another device gives way', () => {
        expect(loginDecision(phone(100), laptop(200))).toBe('signOut');
    });

    it('two logins in the same second: only the saved one stays', () => {
        expect(loginDecision(phone(100), laptop(100))).toBe('signOut');
        expect(loginDecision(laptop(100), laptop(100))).toBe('keep');
    });

    it('a reload, or another tab of the same browser, stays logged in', () => {
        expect(loginDecision(phone(100), phone(100))).toBe('keep');
        expect(loginDecision(phone(100), phone(200))).toBe('keep');
    });

    it('a missing or broken saved value counts as none', () => {
        for (const bad of [undefined, null, {}, 'x', { device: 'phone' }, { device: 1, at: 2 }]) expect(readActiveLogin(bad)).toBeNull();
        expect(readActiveLogin({ device: 'phone', at: 5, extra: 1 })).toEqual(phone(5));
    });
});
