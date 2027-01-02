import { useLocation } from 'react-router-dom';
import { ROUTES } from '../constants/routes.constants';

const withSlash = (p: string) => (p.startsWith('/') ? p : `/${p}`).toLowerCase();

/** Catalogue area: anything under the catalogue home, plus the catalogue Orders and Accounts pages. */
export const isCataloguePath = (pathname: string): boolean => {
    const p = pathname.toLowerCase();
    return [ROUTES.CHOME, ROUTES.ORDERDETAILS, ROUTES.CATALOGUE_ACCOUNTS]
        .filter(Boolean)
        .map(withSlash)
        .some(root => p === root || p.startsWith(`${root}/`));
};

export type PlanTone = 'pos' | 'catalogue';

/** The free-plan parts (meters, locks, upgrade buttons) take the colours of the side they're on: orange on catalogue pages, blue elsewhere. */
export const usePlanTone = (): PlanTone => (isCataloguePath(useLocation().pathname) ? 'catalogue' : 'pos');
