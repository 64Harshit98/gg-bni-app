// Auto-fit layout for custom label sizes.
// Pure (no DOM): the print renderer, the print-page preview and the settings preview
// all draw the same boxes, so what you see is what prints.
//
// All positions are in mm from the label's top-left corner. Font sizes are in pt.

import type { BarcodeFormat } from './labelProfiles';

export const PT_MM = 25.4 / 72; // 1pt in mm
export const LINE_HEIGHT = 1.2;
export const MIN_FONT_PT = 3;
export const MAX_FONT_PT = 10;
export const MIN_BARCODE_H_MM = 4;
export const MAX_BARCODE_H_MM = 15;
export const MIN_QR_MM = 8;
export const MAX_QR_MM = 40;
/** Narrowest CODE128 bar most counter scanners still read reliably. */
export const MIN_MODULE_MM = 0.17;
/** Typical EAN-13 style value, used when the real code isn't known. */
export const SAMPLE_BARCODE_VALUE = '8901234567890';

/**
 * Bars (modules) in a CODE128 symbol, as JsBarcode encodes it: runs of digits are
 * packed two per symbol (code set C). start 11 + 11 per symbol + check 11 + stop 13.
 */
export const code128Modules = (value: string) => {
    const n = value.length;
    const symbols = /^\d+$/.test(value) && n >= 4
        ? Math.floor(n / 2) + (n % 2 ? 2 : 0) // odd digit: switch to set B + 1 symbol
        : n;
    return 11 * symbols + 35;
};

/**
 * Side-by-side (QR left) when the label is at least this much wider than tall.
 * With a barcode too, the text column also has to hold the barcode, so it needs a wider label.
 */
const SIDE_RATIO_QR_ONLY = 1.4;
const SIDE_RATIO_BOTH = 1.6;
/** Text may take at most this share of the height when codes sit below it. */
const STACK_TEXT_SHARE = 0.55;
const SIDE_TEXT_SHARE = 0.6;
/** Smallest text column next to a QR that is still useful. */
const MIN_TEXT_COL_MM = 10;

export interface LabelFields {
    shopName: boolean;
    productName: boolean;
    mrp: boolean;
    salePrice: boolean;
    barcodeNumber: boolean;
    address: boolean;
    phone: boolean;
}
export type LabelField = keyof LabelFields;

export type TextLine = 'shopName' | 'contact' | 'productName' | 'price' | 'sale' | 'barcodeNumber';

const LINE_SPEC: Record<TextLine, { weight: number; bold: boolean; fields: LabelField[] }> = {
    productName: { weight: 1, bold: true, fields: ['productName'] },
    price: { weight: 1.15, bold: true, fields: ['mrp'] },
    barcodeNumber: { weight: 0.75, bold: false, fields: ['barcodeNumber'] },
    shopName: { weight: 0.95, bold: true, fields: ['shopName'] },
    sale: { weight: 0.85, bold: true, fields: ['salePrice'] },
    contact: { weight: 0.75, bold: false, fields: ['address', 'phone'] },
};

/** Most important first. Lines are dropped from the end when the label is too small. */
export const LINE_PRIORITY: TextLine[] = ['productName', 'price', 'barcodeNumber', 'shopName', 'sale', 'contact'];

/** Top-to-bottom order of the text block above (or beside) the codes. */
const TOP_LINE_ORDER: TextLine[] = ['shopName', 'contact', 'productName', 'price', 'sale'];

export interface LayoutBox {
    kind: 'text' | 'qr' | 'barcode';
    line?: TextLine;
    x: number;
    y: number;
    w: number;
    h: number;
    fontPt?: number;
    bold?: boolean;
}

export interface LabelLayout {
    widthMm: number;
    heightMm: number;
    arrangement: 'side' | 'stack';
    boxes: LayoutBox[];
    /** Text lines that are printed. */
    lines: TextLine[];
    /** Fields the user turned on that don't fit on this size. */
    dropped: LabelField[];
    warnings: string[];
    /** Width of one CODE128 bar, when a barcode is printed. */
    moduleMm?: number;
}

export interface LayoutOptions {
    /** The barcode value, for the scan-ability check. Defaults to a 13-digit code. */
    barcodeValue?: string;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const round = (v: number) => Math.round(v * 100) / 100;

const isLineRequested = (line: TextLine, fields: LabelFields) =>
    LINE_SPEC[line].fields.some((f) => fields[f]);

const fontFor = (line: TextLine, base: number) => clamp(base * LINE_SPEC[line].weight, MIN_FONT_PT, MAX_FONT_PT * 1.2);
const lineH = (fontPt: number) => fontPt * PT_MM * LINE_HEIGHT;
const textHeight = (lines: TextLine[], base: number) => lines.reduce((s, l) => s + lineH(fontFor(l, base)), 0);

/**
 * Largest base font (pt) that fits `lines` into `budgetMm`, or null when even the
 * minimum font doesn't fit. The base is also capped so ~10 characters fit across.
 */
const fitBaseFont = (lines: TextLine[], budgetMm: number, textWidthMm: number): number | null => {
    if (lines.length === 0) return MAX_FONT_PT;
    if (textHeight(lines, 0) > budgetMm + 1e-9) return null;
    const widthCap = textWidthMm / (10 * 0.55 * PT_MM);
    let lo = 0;
    let hi = Math.min(MAX_FONT_PT, widthCap);
    if (textHeight(lines, hi) <= budgetMm) return Math.max(hi, MIN_FONT_PT);
    for (let i = 0; i < 30; i++) {
        const mid = (lo + hi) / 2;
        if (textHeight(lines, mid) <= budgetMm) lo = mid;
        else hi = mid;
    }
    return Math.max(lo, MIN_FONT_PT);
};

/** Drops the least important lines until the rest fit `budgetFor(lines)`. */
const fitLines = (
    requested: TextLine[],
    textWidthMm: number,
    budgetFor: (lines: TextLine[]) => number,
): { lines: TextLine[]; base: number } => {
    for (let n = requested.length; n >= 0; n--) {
        const lines = requested.slice(0, n);
        const base = fitBaseFont(lines, budgetFor(lines), textWidthMm);
        if (base !== null) return { lines, base };
    }
    return { lines: [], base: MAX_FONT_PT };
};

type Group = { h: number; place: (y: number) => LayoutBox[] };

/** Places groups top to bottom, spreading spare height evenly around them. */
const stackGroups = (groups: Group[], top: number, height: number, gap: number): LayoutBox[] => {
    const live = groups.filter((g) => g.h > 0);
    if (live.length === 0) return [];
    const used = live.reduce((s, g) => s + g.h, 0) + gap * (live.length - 1);
    const extra = Math.max(0, height - used) / (live.length + 1);
    let y = top + extra;
    const boxes: LayoutBox[] = [];
    live.forEach((g) => {
        boxes.push(...g.place(y));
        y += g.h + gap + extra;
    });
    return boxes;
};

const textGroup = (lines: TextLine[], base: number, x: number, w: number): Group => ({
    h: textHeight(lines, base),
    place: (y0) => {
        let y = y0;
        return lines.map((line) => {
            const fontPt = fontFor(line, base);
            const h = lineH(fontPt);
            const box: LayoutBox = { kind: 'text', line, x, y, w, h, fontPt, bold: LINE_SPEC[line].bold };
            y += h;
            return box;
        });
    },
});

/** Barcode box inside `availW`, leaving a quiet zone on both sides. */
const barcodeBox = (x: number, availW: number, y: number, h: number): LayoutBox => {
    const quiet = Math.min(2, availW * 0.06);
    return { kind: 'barcode', x: x + quiet, y, w: availW - 2 * quiet, h };
};

export const computeLabelLayout = (
    size: { widthMm: number; heightMm: number },
    format: BarcodeFormat,
    fields: LabelFields,
    options: LayoutOptions = {},
): LabelLayout => {
    const W0 = size.widthMm;
    const H0 = size.heightMm;
    const short = Math.min(W0, H0);
    const pad = clamp(short * 0.04, 0.4, 1.2);
    const gap = clamp(short * 0.025, 0.25, 0.8);
    const x0 = pad;
    const y0 = pad;
    const W = W0 - 2 * pad;
    const H = H0 - 2 * pad;

    const hasQr = format === 'qr_only' || format === 'both';
    const hasBar = format === 'barcode_only' || format === 'both';
    const modules = code128Modules(options.barcodeValue || SAMPLE_BARCODE_VALUE);
    const requested = LINE_PRIORITY.filter((l) => isLineRequested(l, fields));
    const warnings: string[] = [];
    let boxes: LayoutBox[] = [];
    let lines: TextLine[] = [];
    let arrangement: LabelLayout['arrangement'] = 'stack';

    const sideQr = Math.min(H, W * 0.45, MAX_QR_MM);
    const useSide = hasQr && W0 / H0 >= (hasBar ? SIDE_RATIO_BOTH : SIDE_RATIO_QR_ONLY) && W - sideQr - gap >= MIN_TEXT_COL_MM;

    if (useSide) {
        // ── QR on the left, text (+ barcode) in a column on the right ──
        arrangement = 'side';
        const colX = x0 + sideQr + gap;
        const colW = W - sideQr - gap;
        const fit = fitLines(requested, colW, (ls) => {
            if (!hasBar) return H;
            const groups = (ls.some((l) => l !== 'barcodeNumber') ? 1 : 0) + 1;
            return Math.min(H * SIDE_TEXT_SHARE, H - MIN_BARCODE_H_MM - gap * (groups - 1));
        });
        lines = fit.lines;
        const top = TOP_LINE_ORDER.filter((l) => lines.includes(l));
        const showNum = lines.includes('barcodeNumber');

        const groups: Group[] = [];
        if (hasBar) {
            const topG = textGroup(top, fit.base, colX, colW);
            const numG = textGroup(showNum ? ['barcodeNumber'] : [], fit.base, colX, colW);
            const gaps = topG.h > 0 ? gap : 0;
            const barH = clamp(H - topG.h - numG.h - gaps, 0, MAX_BARCODE_H_MM);
            groups.push(topG, {
                h: barH + numG.h,
                place: (y) => [barcodeBox(colX, colW, y, barH), ...numG.place(y + barH)],
            });
            if (barH < MIN_BARCODE_H_MM) warnings.push(`The barcode is only ${round(barH)} mm tall. Scanners need about ${MIN_BARCODE_H_MM} mm.`);
        } else {
            groups.push(textGroup([...top, ...(showNum ? ['barcodeNumber' as const] : [])], fit.base, colX, colW));
        }
        boxes = [{ kind: 'qr', x: x0, y: y0 + (H - sideQr) / 2, w: sideQr, h: sideQr }, ...stackGroups(groups, y0, H, gap)];
        if (sideQr < MIN_QR_MM) warnings.push(`The QR code is only ${round(sideQr)} mm. Phones read it best at ${MIN_QR_MM} mm or more.`);
    } else {
        // ── Text on top, codes below, barcode number under the codes ──
        const bothInRow = hasQr && hasBar && W - MIN_QR_MM - gap >= MIN_TEXT_COL_MM;
        const minCodeH = !hasBar
            ? MIN_QR_MM
            : !hasQr
                ? MIN_BARCODE_H_MM
                : bothInRow
                    ? MIN_QR_MM
                    : MIN_QR_MM + gap + MIN_BARCODE_H_MM;
        const fit = fitLines(requested, W, (ls) => {
            const groups = (ls.some((l) => l !== 'barcodeNumber') ? 1 : 0) + 1;
            return Math.min(H * STACK_TEXT_SHARE, H - minCodeH - gap * (groups - 1));
        });
        lines = fit.lines;
        const top = TOP_LINE_ORDER.filter((l) => lines.includes(l));
        const topG = textGroup(top, fit.base, x0, W);
        const numG = textGroup(lines.includes('barcodeNumber') ? ['barcodeNumber'] : [], fit.base, x0, W);
        const codeH = Math.max(0, H - topG.h - numG.h - (topG.h > 0 ? gap : 0));

        let codesH = 0;
        let placeCodes: (y: number) => LayoutBox[] = () => [];
        if (hasQr && !hasBar) {
            const qr = Math.min(codeH, W, MAX_QR_MM);
            codesH = qr;
            placeCodes = (y) => [{ kind: 'qr', x: x0 + (W - qr) / 2, y, w: qr, h: qr }];
            if (qr < MIN_QR_MM) warnings.push(`The QR code is only ${round(qr)} mm. Phones read it best at ${MIN_QR_MM} mm or more.`);
        } else if (hasBar && !hasQr) {
            const barH = Math.min(codeH, MAX_BARCODE_H_MM);
            codesH = barH;
            placeCodes = (y) => [barcodeBox(x0, W, y, barH)];
            if (barH < MIN_BARCODE_H_MM) warnings.push(`The barcode is only ${round(barH)} mm tall. Scanners need about ${MIN_BARCODE_H_MM} mm.`);
        } else {
            const qrRow = Math.min(codeH, W * 0.45, MAX_QR_MM);
            const barRowW = W - qrRow - gap;
            // Portrait / tall labels: QR above a full-width barcode, when the row
            // would make the barcode too thin to scan and there is height for both.
            const colBarH = clamp(codeH * 0.3, Math.min(MIN_BARCODE_H_MM, codeH), MAX_BARCODE_H_MM);
            const colQr = Math.min(codeH - colBarH - gap, W, MAX_QR_MM);
            const rowTooThin = (barRowW - 2 * Math.min(2, barRowW * 0.06)) / modules < MIN_MODULE_MM;
            const preferColumn = rowTooThin && colQr >= Math.max(MIN_QR_MM, qrRow * 0.8);
            if (bothInRow && !preferColumn && barRowW >= Math.max(MIN_TEXT_COL_MM, qrRow * 0.9)) {
                // QR left, barcode right, same row
                const barH = Math.min(qrRow, MAX_BARCODE_H_MM);
                codesH = qrRow;
                placeCodes = (y) => [
                    { kind: 'qr', x: x0, y, w: qrRow, h: qrRow },
                    barcodeBox(x0 + qrRow + gap, barRowW, y + (qrRow - barH) / 2, barH),
                ];
                if (qrRow < MIN_QR_MM) warnings.push(`The QR code is only ${round(qrRow)} mm. Phones read it best at ${MIN_QR_MM} mm or more.`);
            } else {
                // QR above barcode
                const barH = clamp(codeH * 0.3, Math.min(MIN_BARCODE_H_MM, codeH), MAX_BARCODE_H_MM);
                const qr = Math.max(0, Math.min(codeH - barH - gap, W, MAX_QR_MM));
                codesH = qr + gap + barH;
                placeCodes = (y) => [
                    { kind: 'qr', x: x0 + (W - qr) / 2, y, w: qr, h: qr },
                    barcodeBox(x0, W, y + qr + gap, barH),
                ];
                if (qr < MIN_QR_MM) warnings.push(`The QR code is only ${round(qr)} mm. Phones read it best at ${MIN_QR_MM} mm or more.`);
            }
        }
        boxes = stackGroups(
            [topG, { h: codesH + numG.h, place: (y) => [...placeCodes(y), ...numG.place(y + codesH)] }],
            y0,
            H,
            gap,
        );
    }

    // Scan check: how wide is one CODE128 bar?
    let moduleMm: number | undefined;
    const bar = boxes.find((b) => b.kind === 'barcode');
    if (bar) {
        moduleMm = bar.w / modules;
        if (moduleMm < MIN_MODULE_MM) {
            warnings.push(`The barcode is ${round(bar.w)} mm wide, so its bars are very thin. It may not scan. Use a wider label or fewer per row.`);
        }
    }

    const dropped = requested
        .filter((l) => !lines.includes(l))
        .flatMap((l) => LINE_SPEC[l].fields.filter((f) => fields[f]));

    return {
        widthMm: W0,
        heightMm: H0,
        arrangement,
        boxes: boxes.map((b) => ({ ...b, x: round(b.x), y: round(b.y), w: round(b.w), h: round(b.h), ...(b.fontPt ? { fontPt: round(b.fontPt) } : {}) })),
        lines,
        dropped,
        warnings,
        moduleMm: moduleMm === undefined ? undefined : round(moduleMm * 1000) / 1000,
    };
};
