// Logins with no shop behind them carry a placeholder companyId, so layouts that
// expect one don't crash. Nothing shop-related may be read or written for these.
export const PARTNER_ACCOUNT = 'PARTNER_ACCOUNT';
/** Sellar's own sales team (callers, CRM admins) made on the Sales team page. */
export const SELLAR_STAFF_ACCOUNT = 'SELLAR_STAFF';

export const hasShop = (companyId: string | null | undefined): companyId is string =>
  !!companyId && companyId !== PARTNER_ACCOUNT && companyId !== SELLAR_STAFF_ACCOUNT;
