import { describe, it, expect, vi, beforeEach } from 'vitest';

// Renders real A4 bills and checks the item table and totals rows the generator
// draws. Only browser / Firebase helpers are stubbed.
vi.mock('../lib/Firebase', () => ({ db: {} }));
vi.mock('firebase/firestore', () => ({ doc: vi.fn(), getDoc: vi.fn(async () => ({ exists: () => false, data: () => ({}) })) }));
vi.mock('./upiQr', () => ({ makeBillUpiQr: vi.fn(async () => null), qrPayAmount: () => 0, scanToPayLabel: () => '' }));
vi.mock('./textToImage', () => ({ needsImageText: () => false, textToImage: () => null, NAME_IMG_W: 40, installUnicodeText: () => {} }));
vi.mock('../Components/pdfWatermark', () => ({ drawWatermark: () => {}, shouldDrawWatermark: () => false }));
vi.mock('../lib/print/pdfPreviewPrint', () => ({ printPdf: vi.fn() }));

const tables: { head: string[][]; body: unknown[][] }[] = [];
vi.mock('jspdf-autotable', () => ({
    default: vi.fn((doc: { lastAutoTable?: unknown }, opts: { head: string[][]; body: unknown[][] }) => {
        tables.push({ head: opts.head, body: opts.body });
        doc.lastAutoTable = { finalY: 150 };
    }),
}));

import jsPDF from 'jspdf';
import { generatePdf } from './pdfGenerator';
import { ACTION } from '../enums';

const texts: string[] = [];
(jsPDF as unknown as { API: Record<string, unknown> }).API.text = function (this: unknown, t: unknown) {
    texts.push(Array.isArray(t) ? t.join(' ') : String(t));
    return this;
};

beforeEach(() => { tables.length = 0; texts.length = 0; });

// Columns of the "Detailed" preset: Bill Disc. is off
const DETAILED = { hsn: true, unit: true, price: true, salePrice: true, discount: true, billDisc: false, taxable: true, taxRate: true, taxAmt: true, points: true };

const bill = (items: object[], extra: object) => ({
    printFormat: 'A4', companyName: 'X', companyAddress: 'A', companyContact: '1', gstScheme: 'none', taxType: 'none',
    billTo: { name: 'M', address: '', phone: '1' }, invoice: { number: 'INV-99', date: 'd', billedBy: '' },
    terms: '', items, due: 0, pdfColumns: DETAILED, ...extra,
});

const line = (i: number, name: string, mrp: number, amount: number, taxable: number, tax = 0, taxType = 'none', rate = 0) => ({
    sno: i, name, hsn: '', quantity: 1, unit: 'pcs', listPrice: mrp, price: mrp,
    discountAmount: mrp - amount, discount1Amount: mrp - amount, discount2Amount: 0,
    amount, taxAmount: tax, taxableAmount: taxable, taxType, gstPercent: rate, taxRate: rate,
});

// INV-99: a 1,700 bill discount spread into the saved lines (2,400 → 1,870.13 …)
const inv99 = [
    line(1, 'zipper', 3000, 2400, 1870.13), line(2, 't-shirt', 1800, 1100, 857.14),
    line(3, 'hoodie', 3000, 2200, 1714.29), line(4, 'denim', 2800, 2000, 1558.44),
];

const lastCol = () => tables[0].body.map((r) => r[r.length - 1]);
const col = (label: string) => {
    const i = tables[0].head[0].indexOf(label);
    return tables[0].body.map((r) => r[i]);
};
const amountAfter = (label: string) => texts[texts.indexOf(label) + 1];

describe('A4 bill discount', () => {
    it('no GST, Bill Disc. off: lines before the discount, discount once in the totals', async () => {
        await generatePdf(bill(inv99, { billDiscount: 1700, finalAmount: 6000, advance: 6000 }) as never, ACTION.BLOB);
        expect(lastCol()).toEqual(['2400.00', '1100.00', '2200.00', '2000.00']);
        expect(amountAfter('Less : Bill Discount (-)')).toBe('1,700.00');
        expect(amountAfter('Add : Rounded off (+)')).toBe('0.00');
        expect(texts).toContain('6,000.00');
    });

    it('no GST, Bill Disc. on: each row shows its share and the lines stay after it', async () => {
        await generatePdf(bill(inv99, { billDiscount: 1700, finalAmount: 6000, advance: 6000, pdfColumns: {} }) as never, ACTION.BLOB);
        expect(col('Bill Disc.')).toEqual(['529.87', '242.86', '485.71', '441.56']);
        expect(lastCol()).toEqual(['1870.13', '857.14', '1714.29', '1558.44']);
        expect(texts).not.toContain('Less : Bill Discount (-)');
    });

    it('GST exclusive, Bill Disc. off: column turned on, share is the taxable part', async () => {
        // 1,000 + 1,500 at 18% exclusive, 295 entered (incl. GST) → taxable 900 + 1,350
        const items = [line(1, 'a', 1000, 1000, 900, 162, 'exclusive', 18), line(2, 'b', 1500, 1500, 1350, 243, 'exclusive', 18)];
        await generatePdf(bill(items, { gstScheme: 'regular', taxType: 'exclusive', billDiscount: 295, finalAmount: 2655, advance: 2655 }) as never, ACTION.BLOB);
        expect(col('Bill Disc.')).toEqual(['100.00', '150.00']);
        expect(col('Subtotal')).toEqual(['900.00', '1350.00']);
        expect(col('GST Amt')).toEqual(['162.00', '243.00']);
        expect(texts).toContain('2,655.00');
    });

    it('GST inclusive: sale price before tax, share is the taxable part', async () => {
        const items = [line(1, 'a', 1180, 1180, 900, 162, 'inclusive', 18)];
        await generatePdf(bill(items, { gstScheme: 'regular', taxType: 'inclusive', billDiscount: 118, finalAmount: 1062, advance: 1062 }) as never, ACTION.BLOB);
        expect(col('Sale Price')).toEqual(['1000.00']);
        expect(col('Bill Disc.')).toEqual(['100.00']);
        expect(lastCol()).toEqual(['1062.00']);
    });

    it('lines saved without the discount (after a return): total takes it off once', async () => {
        const items = [line(1, 'zipper', 3000, 2400, 2400), line(2, 't-shirt', 1800, 1100, 1100)];
        await generatePdf(bill(items, { billDiscount: 300, finalAmount: 3200, advance: 3200 }) as never, ACTION.BLOB);
        expect(amountAfter('Less : Bill Discount (-)')).toBe('300.00');
        expect(texts).toContain('3,200.00');
        expect(texts).not.toContain('3,500.00');
    });

    it('bill changed by a return and saved with paise: total printed rounded to the rupee', async () => {
        // The returned share of the bill discount is a fraction: 3,500 − 300.42 = 3,199.58
        const items = [line(1, 'zipper', 3000, 2400, 2400), line(2, 't-shirt', 1800, 1100, 1100)];
        // Paid 6,000 before the return, like INV-102
        await generatePdf(bill(items, { billDiscount: 300.42, finalAmount: 3199.58, advance: 6000, due: 0, returned: true }) as never, ACTION.BLOB);
        expect(texts).toContain('3,200.00');
        expect(texts).not.toContain('3,199.58');
        expect(amountAfter('Add : Rounded off (+)')).toBe('0.42');
        expect(texts.some((t) => t.includes('Paise'))).toBe(false);
    });

    it('exchange refunded in cash (INV-104): paid in full, refund on its own row, balance 0', async () => {
        // Paid UPI 6,000; returned 3,584, took 1,284; 2,300 handed back in cash. New total 3,700.
        const items = [line(1, 't-shirt', 1800, 1100, 1100), line(2, 'denim', 2800, 2000, 2000), line(3, 't-shirt 2', 1284, 1284, 1284)];
        await generatePdf(bill(items, {
            billDiscount: 684.42, finalAmount: 3700, advance: 6000, cashRefunded: 2300, due: 0, returned: true,
            paymentBreakdown: [{ label: 'UPI', amount: 6000 }],
        }) as never, ACTION.BLOB);
        expect(texts).toContain('3,700.00');
        expect(amountAfter('Amount Paid (-)')).toBe('6,000.00');
        expect(amountAfter('Balance Due')).toBe('0.00');
        expect(amountAfter('Cash Refunded (Return)')).toBe('2,300.00');
    });

    it('no cash refund: no refund row', async () => {
        await generatePdf(bill(inv99, { billDiscount: 1700, finalAmount: 6000, advance: 6000 }) as never, ACTION.BLOB);
        expect(texts).not.toContain('Cash Refunded (Return)');
    });

    it('bill without a return keeps its saved total', async () => {
        const items = [line(1, 'zipper', 3000, 2400, 2400), line(2, 't-shirt', 1800, 1100, 1100)];
        await generatePdf(bill(items, { billDiscount: 300.42, finalAmount: 3199.58, advance: 3199.58 }) as never, ACTION.BLOB);
        expect(texts).toContain('3,199.58');
    });

    it('no bill discount: unchanged', async () => {
        const items = inv99.map((l) => ({ ...l, taxableAmount: l.amount }));
        await generatePdf(bill(items, { billDiscount: 0, finalAmount: 7700, advance: 7700 }) as never, ACTION.BLOB);
        expect(lastCol()).toEqual(['2400.00', '1100.00', '2200.00', '2000.00']);
        expect(texts).not.toContain('Less : Bill Discount (-)');
        expect(texts).toContain('7,700.00');
    });
});
