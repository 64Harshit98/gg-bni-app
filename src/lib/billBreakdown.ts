import { settleBillTotal } from '../UseComponents/billTotals';

// The rows a saved bill shows on screen (Journal bill detail): one Rate/Amount
// per line, then Bill discount → Taxable value → Tax → Expenses → Round off,
// adding up to the saved total.
//
// POS Sales spreads the bill discount into every line's taxableAmount and
// taxAmount before saving (sales.calculations.ts, billRatio). Showing those
// lines and then "− bill discount" takes the discount off twice. For such bills
// the line amounts are shown BEFORE the bill discount (what was billed), and
// the discount row shows the part that came off the taxable value. Tax stays
// as saved: GST is charged on the value after the discount.
//
// Lines that were not scaled (purchases, lines rebuilt by a sales return,
// older records) are shown as saved, with the discount taken off once.

export interface BreakdownLine {
    quantity: number;
    taxableAmount?: number;
    taxAmount?: number;
    effectiveUnitPrice?: number;
    finalPrice?: number;
    taxRate?: number;
    taxType?: string;
}

export interface BillBreakdownInput {
    items: BreakdownLine[];
    /** The bill discount the cashier entered (manualDiscount). */
    billDiscount: number;
    /** Tax saved on the bill. */
    taxAmount: number;
    expensesTotal: number;
    /** The bill's saved total; 0 when not known. */
    savedTotal: number;
    /** False for purchases: they never put the bill discount into the lines. */
    discountMayBeInLines: boolean;
}

export interface BillBreakdown {
    /** Per item (same order as input): the Rate and Amount to show. */
    unitRates: number[];
    lineAmounts: number[];
    /** True when the saved lines already had the bill discount inside them. */
    discountInLines: boolean;
    /** The Bill discount row. */
    billDiscount: number;
    /** What the cashier entered, when it differs from the row (the rest was GST); otherwise null. */
    enteredDiscount: number | null;
    /** The Taxable value row (after the discount); null when it isn't shown. */
    taxableValue: number | null;
    tax: number;
    expensesTotal: number;
    /** Round off row; 0 when not shown. */
    roundOff: number;
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Rate per unit as saved (the long-standing display rule). */
const savedUnitRate = (item: BreakdownLine): number => {
    const qty = Number(item.quantity) || 0;
    const taxable = Number(item.taxableAmount) || 0;
    if (taxable && qty > 0) return taxable / qty;
    const eu = Number(item.effectiveUnitPrice) || 0;
    if (eu) return eu;
    return qty > 0 ? (Number(item.finalPrice) || 0) / qty : 0;
};

/**
 * The line's taxable value before the bill discount, rebuilt the way the Sales
 * save worked it out from effectiveUnitPrice. Null when it can't be.
 */
const taxableBeforeDiscount = (item: BreakdownLine): number | null => {
    const qty = Number(item.quantity) || 0;
    const eu = Number(item.effectiveUnitPrice) || 0;
    if (!(eu > 0) || !(qty > 0)) return null;
    const lineTotal = round2(eu * qty);
    const rate = Number(item.taxRate) || 0;
    if (item.taxType === 'inclusive' && rate > 0 && (Number(item.taxAmount) || 0) > 0) {
        return round2(lineTotal / (1 + rate / 100));
    }
    return lineTotal;
};

// The largest gap a round-off can be. A bigger gap means the data doesn't add up
// for some other reason, and calling it "Round off" would mislead.
const MAX_ROUND_OFF = 1;

export const computeBillBreakdown = (input: BillBreakdownInput): BillBreakdown => {
    const items = input.items || [];
    const enteredDiscount = Math.max(0, Number(input.billDiscount) || 0);
    const tax = Number(input.taxAmount) || 0;
    const expensesTotal = Number(input.expensesTotal) || 0;
    const savedTotal = Number(input.savedTotal) || 0;

    const savedRates = items.map(savedUnitRate);
    const savedAmounts = items.map((it, i) => savedRates[i] * (Number(it.quantity) || 0));
    const linesTotal = savedAmounts.reduce((s, a) => s + a, 0);

    const discountInLines = input.discountMayBeInLines && enteredDiscount > 0 && savedTotal > 0
        && settleBillTotal({
            linesTotal: linesTotal + tax,
            expensesTotal,
            billDiscount: enteredDiscount,
            savedTotal,
            recompute: false,
            discountInLinesByDefault: false,
        }).discountInLines;

    const withRoundOff = (b: Omit<BillBreakdown, 'roundOff'>, beforeRounding: number): BillBreakdown => {
        const gap = savedTotal > 0 ? round2(savedTotal - beforeRounding) : 0;
        const roundOff = Math.abs(gap) >= 0.01 && Math.abs(gap) < MAX_ROUND_OFF ? gap : 0;
        return { ...b, roundOff };
    };

    const scaled = linesTotal + tax;
    if (!discountInLines || scaled <= 0) {
        return withRoundOff({
            unitRates: savedRates,
            lineAmounts: savedAmounts,
            discountInLines: false,
            billDiscount: enteredDiscount,
            enteredDiscount: null,
            taxableValue: null,
            tax,
            expensesTotal,
        }, linesTotal - enteredDiscount + tax + expensesTotal);
    }

    // Saved lines + tax = (pre-discount total − discount) × ratio, so
    // ratio = saved / (saved + discount). Undo it on the taxable value only.
    const ratio = scaled / (scaled + enteredDiscount);
    const lineAmounts = items.map((it, i) => {
        const fromScaled = savedAmounts[i] / ratio;
        // Prefer the exact pre-discount value the save started from; dividing a
        // rounded saved figure back up can be a paisa off (2200.01).
        const exact = taxableBeforeDiscount(it);
        const tolerance = Math.max(0.5, Math.abs(fromScaled) * 0.01);
        return round2(exact !== null && Math.abs(exact - fromScaled) <= tolerance ? exact : fromScaled);
    });
    const unitRates = lineAmounts.map((a, i) => {
        const qty = Number(items[i].quantity) || 0;
        return qty > 0 ? a / qty : 0;
    });
    const grossLines = round2(lineAmounts.reduce((s, a) => s + a, 0));
    const taxableValue = round2(linesTotal);
    // With tax, part of what was entered came off the GST, so the row shows the
    // taxable part. Without tax the whole entered discount is the row.
    const billDiscount = tax > 0 ? round2(Math.max(0, grossLines - taxableValue)) : round2(enteredDiscount);

    return withRoundOff({
        unitRates,
        lineAmounts,
        discountInLines: true,
        billDiscount,
        enteredDiscount: tax > 0 && Math.abs(enteredDiscount - billDiscount) >= 0.01 ? round2(enteredDiscount) : null,
        taxableValue: tax > 0 ? taxableValue : null,
        tax,
        expensesTotal,
    }, grossLines - billDiscount + tax + expensesTotal);
};
