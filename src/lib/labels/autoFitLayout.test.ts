import { describe, it, expect } from 'vitest';
import { code128Modules, computeLabelLayout, LINE_PRIORITY, MIN_FONT_PT, MIN_MODULE_MM, type LabelFields, type LayoutBox } from './autoFitLayout';
import type { BarcodeFormat } from './labelProfiles';

const ALL_ON: LabelFields = {
    shopName: true, productName: true, mrp: true, salePrice: true, barcodeNumber: true, address: true, phone: true,
};
const DEFAULT_ON: LabelFields = { ...ALL_ON, salePrice: false };

const SIZES: [number, number][] = [[50, 25], [38, 25], [100, 50], [25, 15], [40, 60], [20, 10], [28, 14], [35, 35], [60, 40]];
const FORMATS: BarcodeFormat[] = ['qr_only', 'barcode_only', 'both'];
const EPS = 0.02; // boxes are rounded to 0.01 mm

const overlaps = (a: LayoutBox, b: LayoutBox) =>
    a.x < b.x + b.w - EPS && b.x < a.x + a.w - EPS && a.y < b.y + b.h - EPS && b.y < a.y + a.h - EPS;

describe('computeLabelLayout', () => {
    for (const [w, h] of SIZES) {
        for (const format of FORMATS) {
            for (const [name, fields] of [['all fields', ALL_ON], ['default fields', DEFAULT_ON]] as const) {
                it(`${w}×${h} ${format} (${name}) fits inside the label without overlaps`, () => {
                    const layout = computeLabelLayout({ widthMm: w, heightMm: h }, format, fields);

                    for (const b of layout.boxes) {
                        expect(b.x).toBeGreaterThanOrEqual(-EPS);
                        expect(b.y).toBeGreaterThanOrEqual(-EPS);
                        expect(b.x + b.w).toBeLessThanOrEqual(w + EPS);
                        expect(b.y + b.h).toBeLessThanOrEqual(h + EPS);
                        expect(b.w).toBeGreaterThanOrEqual(0);
                        expect(b.h).toBeGreaterThanOrEqual(0);
                        if (b.kind === 'text') expect(b.fontPt!).toBeGreaterThanOrEqual(MIN_FONT_PT - 0.01);
                    }
                    for (let i = 0; i < layout.boxes.length; i++) {
                        for (let j = i + 1; j < layout.boxes.length; j++) {
                            expect(overlaps(layout.boxes[i], layout.boxes[j]), `${JSON.stringify(layout.boxes[i])} vs ${JSON.stringify(layout.boxes[j])}`).toBe(false);
                        }
                    }

                    // The right codes are drawn
                    const kinds = layout.boxes.map((b) => b.kind);
                    expect(kinds.includes('qr')).toBe(format !== 'barcode_only');
                    expect(kinds.includes('barcode')).toBe(format !== 'qr_only');

                    // Kept lines are always the most important ones
                    const requested = LINE_PRIORITY.filter((l) =>
                        l === 'contact' ? fields.address || fields.phone : l === 'price' ? fields.mrp : l === 'sale' ? fields.salePrice : fields[l]);
                    expect(layout.lines).toEqual(requested.slice(0, layout.lines.length));
                });
            }
        }
    }

    it('puts the QR beside the text on wide labels', () => {
        expect(computeLabelLayout({ widthMm: 50, heightMm: 25 }, 'both', DEFAULT_ON).arrangement).toBe('side');
        expect(computeLabelLayout({ widthMm: 40, heightMm: 60 }, 'both', DEFAULT_ON).arrangement).toBe('stack');
        expect(computeLabelLayout({ widthMm: 50, heightMm: 25 }, 'barcode_only', DEFAULT_ON).arrangement).toBe('stack');
        // QR only goes beside the text sooner; with a barcode too it needs a wider label
        expect(computeLabelLayout({ widthMm: 60, heightMm: 40 }, 'qr_only', DEFAULT_ON).arrangement).toBe('side');
        expect(computeLabelLayout({ widthMm: 38, heightMm: 25 }, 'both', DEFAULT_ON).arrangement).toBe('stack');
    });

    it('keeps everything on a roomy label', () => {
        const layout = computeLabelLayout({ widthMm: 100, heightMm: 50 }, 'both', ALL_ON);
        expect(layout.dropped).toEqual([]);
        expect(layout.warnings).toEqual([]);
    });

    it('drops the least important fields first on a tiny label', () => {
        const layout = computeLabelLayout({ widthMm: 20, heightMm: 10 }, 'barcode_only', ALL_ON);
        expect(layout.dropped.length).toBeGreaterThan(0);
        expect(layout.dropped).toContain('address');
        expect(layout.dropped).toContain('phone');
        expect(layout.dropped).not.toContain('productName');
    });

    it('does not report fields that were turned off as dropped', () => {
        const fields = { ...ALL_ON, address: false, phone: false, salePrice: false, shopName: false };
        const layout = computeLabelLayout({ widthMm: 20, heightMm: 10 }, 'barcode_only', fields);
        expect(layout.dropped.every((f) => fields[f])).toBe(true);
    });

    it('warns when the barcode is too narrow to scan', () => {
        const narrow = computeLabelLayout({ widthMm: 20, heightMm: 10 }, 'barcode_only', DEFAULT_ON);
        expect(narrow.moduleMm!).toBeLessThan(MIN_MODULE_MM);
        expect(narrow.warnings.some((w) => w.includes('may not scan'))).toBe(true);

        const wide = computeLabelLayout({ widthMm: 60, heightMm: 30 }, 'barcode_only', DEFAULT_ON, { barcodeValue: 'ABCDEFGH' });
        expect(wide.moduleMm!).toBeGreaterThanOrEqual(MIN_MODULE_MM);
        expect(wide.warnings.some((w) => w.includes('may not scan'))).toBe(false);
    });

    it('counts CODE128 modules like JsBarcode (digits packed two per symbol)', () => {
        expect(code128Modules('8901234567890')).toBe(11 * 8 + 35);
        expect(code128Modules('12345678')).toBe(11 * 4 + 35);
        expect(code128Modules('ABC123')).toBe(11 * 6 + 35);
    });

    it('stacks the QR above a full-width barcode on tall labels', () => {
        const layout = computeLabelLayout({ widthMm: 40, heightMm: 60 }, 'both', DEFAULT_ON);
        const qr = layout.boxes.find((b) => b.kind === 'qr')!;
        const bar = layout.boxes.find((b) => b.kind === 'barcode')!;
        expect(bar.y).toBeGreaterThanOrEqual(qr.y + qr.h);
        expect(layout.warnings).toEqual([]);
    });

    it('has no barcode module width for QR-only labels', () => {
        expect(computeLabelLayout({ widthMm: 50, heightMm: 25 }, 'qr_only', DEFAULT_ON).moduleMm).toBeUndefined();
    });
});
