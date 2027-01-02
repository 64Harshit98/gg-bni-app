// HTML for custom-size labels, drawn from an auto-fit LabelLayout. Pure (no DOM).

import type { LabelLayout, LayoutBox, TextLine } from './autoFitLayout';
import type { LabelProfile } from './labelProfiles';
import { A4, rowsPerSheet, rowWidthMm } from './labelProfiles';

export const escapeHtml = (s: unknown) =>
    String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

export interface LabelData {
    shopName: string;
    address: string;
    phone: string;
    itemName: string;
    barcode: string;
    mrp?: number;
    salesPrice: number;
}

export type LineText = { text: string } | { left: string; right: string };

/** What a text line says for one item. Shared by print and preview. */
export const labelLineText = (
    line: TextLine,
    d: LabelData,
    show: { address: boolean; phone: boolean },
): LineText => {
    const hasMrp = !!(d.mrp && d.mrp > 0);
    switch (line) {
        case 'shopName':
            return { text: d.shopName };
        case 'productName':
            return { text: d.itemName };
        case 'price':
            return { text: hasMrp ? `MRP: ₹${d.mrp}` : `Price: ₹${d.salesPrice}` };
        case 'sale':
            return { text: hasMrp ? `Sale: ₹${d.salesPrice}` : '' };
        case 'barcodeNumber':
            return { text: d.barcode };
        case 'contact': {
            const left = show.address ? d.address : '';
            const right = show.phone ? d.phone : '';
            return left && right ? { left, right } : { text: left || right };
        }
    }
};

const mm = (v: number) => `${v}mm`;
const boxStyle = (b: LayoutBox) => `left:${mm(b.x)};top:${mm(b.y)};width:${mm(b.w)};height:${mm(b.h)}`;

/** One label. `images` are PNG data URLs; a missing image leaves its box empty. */
export const renderCustomLabel = (
    layout: LabelLayout,
    data: LabelData,
    images: { qr?: string; barcode?: string },
    show: { address: boolean; phone: boolean },
): string => {
    const parts = layout.boxes.map((b) => {
        if (b.kind === 'qr') return images.qr ? `<img class="code qr" style="${boxStyle(b)}" src="${images.qr}" alt="QR" />` : '';
        if (b.kind === 'barcode') return images.barcode ? `<img class="code bar" style="${boxStyle(b)}" src="${images.barcode}" alt="Barcode" />` : '';
        const style = `${boxStyle(b)};font-size:${b.fontPt}pt;line-height:${mm(b.h)}`;
        const cls = `t${b.bold ? ' b' : ''}`;
        const content = labelLineText(b.line!, data, show);
        if ('left' in content) {
            return `<div class="${cls} c" style="${style}"><span class="l">${escapeHtml(content.left)}</span><span class="r">${escapeHtml(content.right)}</span></div>`;
        }
        return `<div class="${cls}" style="${style}">${escapeHtml(content.text)}</div>`;
    });
    return `<div class="lbl">${parts.join('')}</div>`;
};

const chunk = <T,>(arr: T[], size: number): T[][] => {
    const out: T[][] = [];
    for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
    return out;
};

/** Page size for the browser print dialog. Roll: one row per page. Sheet: A4. */
export const customPageSize = (p: LabelProfile) =>
    p.paper === 'sheet'
        ? { widthMm: A4.widthMm, heightMm: A4.heightMm }
        : { widthMm: Math.round(rowWidthMm(p) * 100) / 100, heightMm: p.heightMm };

export const buildCustomLabelsCss = (p: LabelProfile) => {
    const page = customPageSize(p);
    const topPad = p.paper === 'sheet' ? p.topMarginMm : 0;
    return `
    @page { size: ${mm(page.widthMm)} ${mm(page.heightMm)}; margin: 0; }
    html, body { margin: 0; padding: 0; }
    body { font-family: Arial, Helvetica, sans-serif; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .page { width: ${mm(page.widthMm)}; height: ${mm(page.heightMm)}; box-sizing: border-box; padding: ${mm(topPad)} ${mm(p.sideMarginMm)} 0; overflow: hidden; break-after: page; page-break-after: always; }
    .page:last-child { break-after: auto; page-break-after: auto; }
    .row { display: flex; gap: 0 ${mm(p.gapMm)}; }
    .row + .row { margin-top: ${mm(p.rowGapMm)}; }
    .lbl { position: relative; width: ${mm(p.widthMm)}; height: ${mm(p.heightMm)}; flex-shrink: 0; overflow: hidden; box-sizing: border-box; }
    .lbl > * { position: absolute; box-sizing: border-box; margin: 0; }
    .t { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; text-align: center; }
    .b { font-weight: bold; }
    .c { display: flex; justify-content: space-between; gap: 1mm; }
    .c .l { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; text-align: left; }
    .c .r { flex-shrink: 0; text-align: right; }
    .code { image-rendering: -webkit-optimize-contrast; image-rendering: crisp-edges; image-rendering: pixelated; }
    .qr { object-fit: contain; }
    .bar { object-fit: fill; }`;
};

/** Groups label HTML into rows and pages for the chosen paper. */
export const buildCustomLabelsBody = (p: LabelProfile, labels: string[]) => {
    const rows = chunk(labels, Math.max(1, p.columns)).map((r) => `<div class="row">${r.join('')}</div>`);
    const perPage = p.paper === 'sheet' ? rowsPerSheet(p) : 1;
    return chunk(rows, perPage)
        .map((pageRows) => `<div class="page">${pageRows.join('')}</div>`)
        .join('\n');
};
