import { afterEach, describe, expect, it, vi } from 'vitest';
import { isMobileUserAgent, otherPageSizesCss, pageSizeCss, printPdf, ptToMm, renderScaleFor } from './pdfPreviewPrint';

const UA = {
    android: 'Mozilla/5.0 (Linux; Android 14; SM-A146B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
    iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    ipadOs: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
    windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
};

describe('isMobileUserAgent', () => {
    it('treats Android and iPhone as mobile', () => {
        expect(isMobileUserAgent(UA.android, 'Linux armv8l', 5)).toBe(true);
        expect(isMobileUserAgent(UA.iphone, 'iPhone', 5)).toBe(true);
    });
    it('treats iPadOS (Mac UA with touch) as mobile', () => {
        expect(isMobileUserAgent(UA.ipadOs, 'MacIntel', 5)).toBe(true);
    });
    it('keeps desktop browsers on the PDF tab', () => {
        expect(isMobileUserAgent(UA.windows, 'Win32', 0)).toBe(false);
        expect(isMobileUserAgent(UA.ipadOs, 'MacIntel', 0)).toBe(false); // a real Mac
    });
});

describe('page size', () => {
    it('converts jsPDF page sizes to the paper size', () => {
        // jsPDF page sizes in points
        expect([ptToMm(595.28), ptToMm(841.89)]).toEqual([210, 297]); // A4
        expect([ptToMm(419.53), ptToMm(595.28)]).toEqual([148, 210]); // A5
        expect(ptToMm((58 * 72) / 25.4)).toBe(58); // thermal 58mm
        expect(ptToMm((80 * 72) / 25.4)).toBe(80); // thermal 80mm
    });
    it('builds a margin-free @page rule with the bill\'s own height', () => {
        expect(pageSizeCss(210, 297)).toBe('@page { size: 210mm 297mm; margin: 0; }');
        expect(pageSizeCss(58, 243.5)).toBe('@page { size: 58mm 243.5mm; margin: 0; }');
    });
    it('gives a shorter KOT page its own paper size, and adds nothing for same-size pages', () => {
        const css = otherPageSizesCss('root', [{ w: 58, h: 240 }, { w: 58, h: 95.5 }]);
        expect(css).toContain('@page spp-size-2 { size: 58mm 95.5mm; margin: 0; }');
        expect(css).toContain('.root .spp-page:nth-child(2) { page: spp-size-2; }');
        expect(otherPageSizesCss('root', [{ w: 210, h: 297 }, { w: 210, h: 297 }])).toBe('');
    });
});

describe('renderScaleFor', () => {
    it('renders A4 at ~200 dpi', () => {
        expect(renderScaleFor(595.28, 841.89)).toBeCloseTo(200 / 72, 5);
    });
    it('scales down very long thermal rolls to stay inside canvas limits', () => {
        const w = (58 * 72) / 25.4;
        const h = (3000 * 72) / 25.4; // 3 metre receipt
        const s = renderScaleFor(w, h);
        expect(s).toBeLessThan(200 / 72);
        expect(h * s).toBeLessThanOrEqual(16_000 + 1e-6);
        expect(w * h * s * s).toBeLessThanOrEqual(12_000_000 + 1e-6);
    });
});

describe('printPdf on desktop', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('opens the auto-printing PDF tab', () => {
        const open = vi.fn();
        vi.stubGlobal('navigator', { userAgent: UA.windows, platform: 'Win32', maxTouchPoints: 0 });
        vi.stubGlobal('window', { open });
        const doc = { autoPrint: vi.fn(), output: vi.fn(() => 'blob:pdf') };

        printPdf(doc as unknown as Parameters<typeof printPdf>[0], { fileName: 'Invoice_1.pdf' });

        expect(doc.autoPrint).toHaveBeenCalled();
        expect(doc.output).toHaveBeenCalledWith('bloburl');
        expect(open).toHaveBeenCalledWith('blob:pdf', '_blank');
    });
});
