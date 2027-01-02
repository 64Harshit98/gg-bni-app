// Item discount (Disc 1 + Disc 2) in ₹ for a printed bill line.
//
// The saved discount % is rounded to 2 decimals (a sale price of 1,100 on an
// MRP of 1,800 is saved as 38.89%), so MRP × % lands a few paise off the real
// discount (700.02 instead of 700). When there is no Disc 2, the line's actual
// amount says what the discount really was, so that figure is used instead.

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export interface ItemDiscountSplit {
    discount1Amount: number;
    discount2Amount: number;
}

/**
 * @param basePrice MRP (or sale price when there is no MRP), per unit
 * @param itemAmount the line amount after the item discounts, before any bill discount
 */
export const splitItemDiscount = (
    basePrice: number,
    qty: number,
    d1Pct: number,
    d2Pct: number,
    itemAmount: number,
): ItemDiscountSplit => {
    const priceAfterD1 = basePrice * (1 - d1Pct / 100);
    const priceAfterD2 = priceAfterD1 * (1 - d2Pct / 100);

    let discount1Amount = (basePrice - priceAfterD1) * qty;
    let discount2Amount = (priceAfterD1 - priceAfterD2) * qty;

    // No Disc 2 %: the actual line amount tells the real total discount
    if (d2Pct === 0 && itemAmount > 0) {
        const totalDiscountAmt = basePrice * qty - itemAmount;
        // How far a %, rounded to 2 decimals, can move the amount (at least 50 paise)
        const roundingSlack = Math.max(0.5, basePrice * qty * 0.0001);
        if (totalDiscountAmt > 0 && Math.abs(totalDiscountAmt - discount1Amount) <= roundingSlack) {
            discount1Amount = round2(totalDiscountAmt);
            discount2Amount = 0;
        } else {
            discount2Amount = Math.max(0, totalDiscountAmt - discount1Amount);
        }
    }

    return { discount1Amount, discount2Amount };
};
