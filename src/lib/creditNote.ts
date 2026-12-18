// Two separate credit note figures on the bill:
// Used   = The amount deducted from the credit note towards payment of this bill.
// Issued = The amount of credit note issued against this bill after a return.

const CREDIT_KEY = /^credit[\s_-]?note$/i;

export const creditNoteUsedOf = (paymentMethods?: Record<string, any> | null): number =>
  Object.entries(paymentMethods || {})
    .filter(([k]) => CREDIT_KEY.test(k.trim()))
    .reduce((s, [, v]) => s + (Number(v) || 0), 0);

export const creditNoteIssuedOf = (doc: any): number => {
  const saved = Number(doc?.creditNoteAmount) || 0;
  if (saved > 0) return saved;
  // Purane bills: returnHistory se nikalo
  const history: any[] = Array.isArray(doc?.returnHistory) ? doc.returnHistory : [];
  return history
    .filter((h) => Number(h?.refunded) > 0 && /credit note/i.test(String(h?.modeOfReturn || '')))
    .reduce((s, h) => s + (Number(h.refunded) || 0), 0);
};