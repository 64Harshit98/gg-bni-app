import { describe, expect, it } from 'vitest';
import { isCataloguePath } from './catalogueArea';

describe('catalogue pages', () => {
    it('knows the catalogue side', () => {
        expect(isCataloguePath('/catalogue-home')).toBe(true);
        expect(isCataloguePath('/catalogue-home/requests')).toBe(true);
        expect(isCataloguePath('/order-details')).toBe(true);
        expect(isCataloguePath('/accounts')).toBe(true);
    });
    it('and the POS side', () => {
        expect(isCataloguePath('/')).toBe(false);
        expect(isCataloguePath('/account')).toBe(false);
        expect(isCataloguePath('/sales')).toBe(false);
        expect(isCataloguePath('/catalogue-homepage')).toBe(false);
    });
});
