import { describe, it, expect } from 'vitest';
import { computeLabelLayout } from './autoFitLayout';
import { newCustomProfile } from './labelProfiles';
import { buildCustomLabelsBody, buildCustomLabelsCss, customPageSize, escapeHtml, labelLineText, renderCustomLabel, type LabelData } from './renderLabelHtml';
import { buildPresetLabelHtml } from './presetLabels';

const data: LabelData = {
    shopName: 'A & B <Store>', address: '12 Main Rd', phone: '98765', itemName: '<img src=x onerror=alert(1)>',
    barcode: '8901234567890', mrp: 100, salesPrice: 90,
};
const show = { address: true, phone: true };
const fields = { shopName: true, productName: true, mrp: true, salePrice: true, barcodeNumber: true, address: true, phone: true };

describe('labelLineText', () => {
    it('shows MRP, or the sale price when there is no MRP', () => {
        expect(labelLineText('price', data, show)).toEqual({ text: 'MRP: ₹100' });
        expect(labelLineText('sale', data, show)).toEqual({ text: 'Sale: ₹90' });
        expect(labelLineText('price', { ...data, mrp: 0 }, show)).toEqual({ text: 'Price: ₹90' });
        expect(labelLineText('sale', { ...data, mrp: 0 }, show)).toEqual({ text: '' });
    });

    it('splits contact into address left / phone right', () => {
        expect(labelLineText('contact', data, show)).toEqual({ left: '12 Main Rd', right: '98765' });
        expect(labelLineText('contact', data, { address: false, phone: true })).toEqual({ text: '98765' });
    });
});

describe('renderCustomLabel', () => {
    it('escapes item and shop names', () => {
        const layout = computeLabelLayout({ widthMm: 100, heightMm: 50 }, 'both', fields);
        const html = renderCustomLabel(layout, data, { qr: 'data:qr', barcode: 'data:bar' }, show);
        expect(html).not.toContain('<img src=x');
        expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
        expect(html).toContain('A &amp; B &lt;Store&gt;');
        expect(html).toContain('src="data:qr"');
        expect(html).toContain('src="data:bar"');
    });
});

describe('page layout', () => {
    it('roll: one row per page, page as wide as the row', () => {
        const p = { ...newCustomProfile('r'), name: 'r', widthMm: 50, heightMm: 25, columns: 2, gapMm: 2, sideMarginMm: 1 };
        expect(customPageSize(p)).toEqual({ widthMm: 104, heightMm: 25 });
        expect(buildCustomLabelsCss(p)).toContain('@page { size: 104mm 25mm; margin: 0; }');
        const body = buildCustomLabelsBody(p, ['<i>1</i>', '<i>2</i>', '<i>3</i>']);
        expect(body.match(/class="page"/g)!.length).toBe(2);
        expect(body.match(/class="row"/g)!.length).toBe(2);
    });

    it('sheet: A4 pages filled row by row', () => {
        const p = { ...newCustomProfile('s'), name: 's', paper: 'sheet' as const, widthMm: 38, heightMm: 25, columns: 5, gapMm: 2, sideMarginMm: 5, topMarginMm: 10, rowGapMm: 0 };
        expect(buildCustomLabelsCss(p)).toContain('@page { size: 210mm 297mm; margin: 0; }');
        // 11 rows per page × 5 = 55 labels per page → 60 labels = 2 pages
        const body = buildCustomLabelsBody(p, Array.from({ length: 60 }, () => '<i></i>'));
        expect(body.match(/class="page"/g)!.length).toBe(2);
        expect(body.match(/class="row"/g)!.length).toBe(12);
    });
});

describe('escapeHtml', () => {
    it('escapes the five HTML characters', () => {
        expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
    });
});

describe('preset labels', () => {
    it('escapes the item name (it used to go into the HTML raw)', () => {
        const html = buildPresetLabelHtml({
            isCompact: false, labelFormat: 'both', qrDataUrl: 'q', barcodeDataUrl: 'b', cName: 'Shop', businessAddress: '', businessPhone: '',
            show: { ...fields, salePrice: false }, item: { name: '<b>x</b>', barcode: '123', mrp: 10, salesPrice: 9 },
        });
        expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
        expect(html).toContain('MRP: ₹10');
    });
});
