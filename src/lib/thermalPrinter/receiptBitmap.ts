// Renders the thermal receipt PDF (from ThermalpdfGenerator) into a 1-bit
// bitmap sized to the printer's printable width.

import { rgbaToMono, type MonoBitmap } from './escpos';

// pdf.js is only needed when a receipt is actually printed over Bluetooth,
// so load it on demand instead of adding it to the billing screens' bundle.
// The worker is bundled locally (not a CDN) so printing works offline.
const loadPdfJs = async () => {
    const [pdfjs, worker] = await Promise.all([
        import('pdfjs-dist'),
        import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ]);
    if (!pdfjs.GlobalWorkerOptions.workerSrc) {
        pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
    }
    return pdfjs;
};

/**
 * Draws every page of the PDF at `widthDots` wide, stacks the pages top to
 * bottom, and converts the result to black and white.
 */
export const pdfToMonoBitmap = async (pdfBlob: Blob, widthDots: number, threshold = 160): Promise<MonoBitmap> => {
    const pdfjs = await loadPdfJs();
    const loadingTask = pdfjs.getDocument({ data: new Uint8Array(await pdfBlob.arrayBuffer()) });
    const pdf = await loadingTask.promise;

    try {
        const pages: HTMLCanvasElement[] = [];
        for (let p = 1; p <= pdf.numPages; p++) {
            const page = await pdf.getPage(p);
            const base = page.getViewport({ scale: 1 });
            const viewport = page.getViewport({ scale: widthDots / base.width });
            const canvas = document.createElement('canvas');
            canvas.width = widthDots;
            canvas.height = Math.ceil(viewport.height);
            const ctx = canvas.getContext('2d');
            if (!ctx) throw new Error('Canvas is not available on this device.');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            await page.render({ canvas, canvasContext: ctx, viewport }).promise;
            pages.push(canvas);
        }

        const totalHeight = pages.reduce((h, c) => h + c.height, 0);
        const sheet = document.createElement('canvas');
        sheet.width = widthDots;
        sheet.height = totalHeight;
        const sctx = sheet.getContext('2d');
        if (!sctx) throw new Error('Canvas is not available on this device.');
        sctx.fillStyle = '#ffffff';
        sctx.fillRect(0, 0, sheet.width, sheet.height);
        let y = 0;
        for (const c of pages) {
            sctx.drawImage(c, 0, y);
            y += c.height;
        }

        const { data } = sctx.getImageData(0, 0, sheet.width, sheet.height);
        return rgbaToMono(data, sheet.width, sheet.height, threshold);
    } finally {
        void loadingTask.destroy();
    }
};
