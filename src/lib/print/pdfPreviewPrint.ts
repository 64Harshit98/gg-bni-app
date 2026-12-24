// Printing a jsPDF bill.
//
// Desktop: open the PDF in a new tab with autoPrint, as before.
//
// Phones: mobile browsers can't print a PDF blob. Android hands it to
// "Open with / Download" and iOS shows Quick Look, and autoPrint is ignored.
// The new tab is also often blocked as a pop-up, because it opens after the
// bill has been built asynchronously and the tap no longer counts. What does
// work is window.print() on a plain HTML page, called inside a tap. So on a
// phone we turn each PDF page into an image and print those images:
//
// - preparePrint(): build the page images ahead of time (e.g. while the bill's
//   action sheet is open), so the Print tap can call window.print() at once.
// - openPrintPreview(): when nothing was prepared, show the pages in a
//   full-screen preview with its own Print button (a fresh tap).

import type jsPDF from 'jspdf';

const PREVIEW_CLASS = 'sellar-print-preview';
const SHEET_CLASS = 'sellar-print-sheet';
const PT_TO_MM = 25.4 / 72;
/** Print resolution for page images. Thermal heads are 203 dpi, so this is enough. */
const TARGET_DPI = 200;
/** iOS Safari refuses canvases above ~16.7M pixels; stay well below it. */
const MAX_CANVAS_AREA = 12_000_000;
const MAX_CANVAS_SIDE = 16_000;

export interface PrintPdfOptions {
    /** File name used by Share / Download in the preview. */
    fileName?: string;
    /** Heading shown in the preview's toolbar. */
    title?: string;
}

/** Android, iPhone/iPod, or iPad (iPadOS reports itself as a Mac with touch). */
export const isMobileUserAgent = (ua: string, platform = '', maxTouchPoints = 0): boolean =>
    /Android|iPhone|iPad|iPod/i.test(ua) || (platform === 'MacIntel' && maxTouchPoints > 1);

export const isMobilePrintDevice = (): boolean => {
    if (typeof navigator === 'undefined') return false;
    return isMobileUserAgent(navigator.userAgent || '', navigator.platform || '', navigator.maxTouchPoints || 0);
};

/** PDF points → millimetres, rounded to 0.1mm. */
export const ptToMm = (pt: number): number => Math.round(pt * PT_TO_MM * 10) / 10;

/** The @page rule for a page of this size, with no printer margin (the bill has its own). */
export const pageSizeCss = (widthMm: number, heightMm: number): string =>
    `@page { size: ${widthMm}mm ${heightMm}mm; margin: 0; }`;

/** pdf.js render scale for a page of this size in points: ~TARGET_DPI, capped so the canvas stays inside iOS limits. */
export const renderScaleFor = (widthPt: number, heightPt: number): number => {
    let scale = TARGET_DPI / 72;
    const area = widthPt * heightPt * scale * scale;
    if (area > MAX_CANVAS_AREA) scale *= Math.sqrt(MAX_CANVAS_AREA / area);
    const side = Math.max(widthPt, heightPt) * scale;
    if (side > MAX_CANVAS_SIDE) scale *= MAX_CANVAS_SIDE / side;
    return scale;
};

/** Print a jsPDF document: the PDF tab on desktop, the in-app print preview on phones. */
export const printPdf = (doc: jsPDF, opts: PrintPdfOptions = {}): void => {
    if (!isMobilePrintDevice()) {
        doc.autoPrint();
        window.open(doc.output('bloburl'), '_blank');
        return;
    }
    void openPrintPreview(doc.output('blob'), opts);
};

// ---------------------------------------------------------------------------
// PDF → page images

interface RenderedPages {
    /** Decoded <img class="spp-page"> elements, one per PDF page, sized in mm. */
    images: HTMLImageElement[];
    /** Every page's size in mm, in order; the first sets the default @page rule (a KOT page is shorter than its bill). */
    sizes: { w: number; h: number }[];
    revoke: () => void;
}

class RenderCancelled extends Error {}

const canvasToBlob = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
    new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(b => (b ? resolve(b) : reject(new Error('Could not render page'))), type, quality));

/**
 * Phones only: load pdf.js and start its worker in the background (when the
 * browser is idle), so the first Print doesn't wait for them. Safe to call
 * often; it does the work once.
 */
let warmedUp = false;
export const warmUpMobilePrint = (): void => {
    if (warmedUp || !isMobilePrintDevice()) return;
    warmedUp = true;
    const run = () => {
        import('../pdfjs')
            .then(({ ensureSharedPdfWorker }) => ensureSharedPdfWorker())
            .catch(() => { warmedUp = false; });
    };
    if ('requestIdleCallback' in window) window.requestIdleCallback(run, { timeout: 3000 });
    else setTimeout(run, 1500);
};

/**
 * Render every page of the PDF to a decoded image. `onPage` gets each image as
 * soon as it is ready. Throws RenderCancelled if isCancelled() turns true.
 */
const renderPdfPages = async (
    pdfBlob: Blob,
    isCancelled: () => boolean = () => false,
    onPage?: (img: HTMLImageElement) => void,
): Promise<RenderedPages> => {
    const urls: string[] = [];
    const revoke = () => urls.forEach(u => URL.revokeObjectURL(u));
    const { pdfjsLib, ensureSharedPdfWorker } = await import('../pdfjs');
    ensureSharedPdfWorker();
    const task = pdfjsLib.getDocument({ data: await pdfBlob.arrayBuffer() });
    try {
        const pdf = await task.promise;
        const images: HTMLImageElement[] = [];
        const sizes: { w: number; h: number }[] = [];

        for (let n = 1; n <= pdf.numPages; n++) {
            if (isCancelled()) throw new RenderCancelled();
            const page = await pdf.getPage(n);
            const base = page.getViewport({ scale: 1 });
            const wMm = ptToMm(base.width);
            const hMm = ptToMm(base.height);
            sizes.push({ w: wMm, h: hMm });

            const viewport = page.getViewport({ scale: renderScaleFor(base.width, base.height) });
            const canvas = document.createElement('canvas');
            canvas.width = Math.floor(viewport.width);
            canvas.height = Math.floor(viewport.height);
            const ctx = canvas.getContext('2d');
            if (!ctx) throw new Error('Canvas not available');
            ctx.fillStyle = '#fff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            await page.render({ canvas, canvasContext: ctx, viewport }).promise;

            // PNG keeps thermal text crisp; JPEG keeps big A4/A5 pages light.
            const isNarrow = wMm <= 90;
            const blob = await canvasToBlob(canvas, isNarrow ? 'image/png' : 'image/jpeg', 0.92);
            canvas.width = canvas.height = 0; // free canvas memory on iOS
            const url = URL.createObjectURL(blob);
            urls.push(url);

            const img = document.createElement('img');
            img.className = 'spp-page';
            img.alt = `Page ${n}`;
            img.style.width = `${wMm}mm`;
            img.src = url;
            await img.decode().catch(() => undefined);
            images.push(img);
            onPage?.(img);
        }
        if (isCancelled()) throw new RenderCancelled();
        if (sizes.length === 0) throw new Error('PDF has no pages');
        return { images, sizes, revoke };
    } catch (err) {
        revoke();
        throw err;
    } finally {
        void task.destroy().catch(() => undefined);
    }
};

/**
 * Named @page rules for pages whose size differs from the first, so each
 * prints on its own paper length (e.g. the short KOT after a bill).
 * Browsers without named pages print them on the first page's size.
 */
export const otherPageSizesCss = (rootClass: string, sizes: { w: number; h: number }[]): string =>
    sizes.map((s, i) => {
        if (i === 0 || (s.w === sizes[0].w && s.h === sizes[0].h)) return '';
        const name = `spp-size-${i + 1}`;
        return `@page ${name} { size: ${s.w}mm ${s.h}mm; margin: 0; }\n`
            + `@media print { .${rootClass} .spp-page:nth-child(${i + 1}) { page: ${name}; } }\n`;
    }).join('');

/** Print-only rules: hide the app, show `rootClass`'s page images at paper size. */
const printCss = (rootClass: string, sizes: { w: number; h: number }[]) => `
${pageSizeCss(sizes[0].w, sizes[0].h)}
${otherPageSizesCss(rootClass, sizes)}
@media print {
  html, body { height: auto !important; min-height: 0 !important; overflow: visible !important;
    background: #fff !important; margin: 0 !important; padding: 0 !important; }
  body > *:not(.${rootClass}) { display: none !important; }
  .${rootClass} { position: static !important; display: block !important; background: none !important; }
  .${rootClass} .spp-bar, .${rootClass} .spp-status { display: none !important; }
  .${rootClass} .spp-pages { display: block !important; overflow: visible !important; padding: 0 !important; }
  .${rootClass} .spp-page { display: block !important; max-width: none !important; box-shadow: none !important;
    margin: 0 !important; break-after: page; page-break-after: always; }
  .${rootClass} .spp-page:last-child { break-after: auto; page-break-after: auto; }
}
`;

// ---------------------------------------------------------------------------
// Prepared print: pages built ahead of time, printed straight from a tap

export interface PreparedPrint {
    /** Call from inside a tap/click handler, before any await: opens the print dialog right away. */
    print: () => void;
    /** Free the page images. */
    dispose: () => void;
}

/** Hidden sheet currently attached for printing; detached on the next touch after printing, or before the next print. */
let detachActiveSheet: (() => void) | null = null;

/**
 * Build a bill's page images now, so a later Print tap can open the print
 * dialog at once. Pass `isCancelled` to stop early (resolves to null).
 */
export const preparePrint = async (pdfBlob: Blob, isCancelled: () => boolean = () => false): Promise<PreparedPrint | null> => {
    let rendered: RenderedPages;
    try {
        rendered = await renderPdfPages(pdfBlob, isCancelled);
    } catch (err) {
        if (err instanceof RenderCancelled) return null;
        throw err;
    }

    const root = document.createElement('div');
    root.className = SHEET_CLASS;
    root.setAttribute('aria-hidden', 'true');
    const pages = document.createElement('div');
    pages.className = 'spp-pages';
    pages.append(...rendered.images);
    root.appendChild(pages);

    const style = document.createElement('style');
    style.textContent = `@media screen { .${SHEET_CLASS} { display: none !important; } }\n`
        + printCss(SHEET_CLASS, rendered.sizes);

    let disposed = false;
    let listenTimer: ReturnType<typeof setTimeout> | undefined;
    const detach = () => {
        root.remove();
        style.remove();
        clearTimeout(listenTimer);
        window.removeEventListener('pointerdown', detach, true);
        window.removeEventListener('keydown', detach, true);
        if (detachActiveSheet === detach) detachActiveSheet = null;
    };

    return {
        print: () => {
            if (disposed) return;
            detachActiveSheet?.();
            document.head.appendChild(style);
            document.body.appendChild(root);
            detachActiveSheet = detach;
            // Don't clean up on 'afterprint': phones fire it each time the pages
            // are drawn, and draw them again when a printer or paper size is
            // picked in the print dialog. The bill must still be here then, or
            // the app's screen prints instead. The sheet is invisible on screen,
            // so keep it until the user is back and touches the app. The delay
            // ignores the rest of the tap that started this print.
            listenTimer = setTimeout(() => {
                window.addEventListener('pointerdown', detach, true);
                window.addEventListener('keydown', detach, true);
            }, 1000);
            window.print();
        },
        dispose: () => {
            if (disposed) return;
            disposed = true;
            detach();
            rendered.revoke();
        },
    };
};

// ---------------------------------------------------------------------------
// Full-screen preview with its own Print button

const SCREEN_CSS = `
.${PREVIEW_CLASS} { position: fixed; inset: 0; z-index: 2147483000; display: flex; flex-direction: column;
  background: #3f3f46; font-family: var(--font-sans, system-ui, sans-serif); color: #18181b; }
.${PREVIEW_CLASS} .spp-bar { display: flex; align-items: center; gap: 8px; padding: 10px 12px;
  padding-top: max(10px, env(safe-area-inset-top)); background: #fff; border-bottom: 1px solid #e4e4e7; }
.${PREVIEW_CLASS} .spp-title { flex: 1; min-width: 0; font-size: 15px; font-weight: 600; white-space: nowrap;
  overflow: hidden; text-overflow: ellipsis; }
.${PREVIEW_CLASS} button { font: inherit; font-size: 14px; font-weight: 500; border-radius: 4px; padding: 9px 14px;
  border: 1px solid #d4d4d8; background: #fff; color: #18181b; cursor: pointer; -webkit-tap-highlight-color: transparent; }
.${PREVIEW_CLASS} button:disabled { opacity: .5; }
.${PREVIEW_CLASS} .spp-close { padding: 9px 11px; line-height: 1; }
.${PREVIEW_CLASS} .spp-print { background: var(--primary, #171717); color: var(--primary-foreground, #fff);
  border-color: var(--primary, #171717); padding: 9px 20px; }
.${PREVIEW_CLASS} .spp-pages { flex: 1; overflow: auto; -webkit-overflow-scrolling: touch; padding: 16px;
  padding-bottom: max(16px, env(safe-area-inset-bottom)); display: flex; flex-direction: column; align-items: center; gap: 16px; }
.${PREVIEW_CLASS} .spp-page { display: block; max-width: 100%; height: auto; background: #fff; box-shadow: 0 2px 10px rgba(0,0,0,.35); }
.${PREVIEW_CLASS} .spp-status { color: #fff; font-size: 14px; margin-top: 40px; text-align: center; }
`;

const button = (label: string, className: string, onClick: () => void) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = className;
    b.textContent = label;
    b.addEventListener('click', onClick);
    return b;
};

/** Removes the preview that is open now, if any (keeps its history entry). */
let teardownOpenPreview: (() => void) | null = null;

/** Full-screen print preview for a PDF, with its own Print / Share / Close buttons. */
export const openPrintPreview = async (pdfBlob: Blob, opts: PrintPdfOptions = {}): Promise<void> => {
    // A preview already open is replaced in place: reuse its history entry
    // rather than racing history.back() against a new pushState.
    const reuseEntry = !!teardownOpenPreview && !!history.state?.sellarPrintPreview;
    teardownOpenPreview?.();
    detachActiveSheet?.();

    const fileName = opts.fileName || 'Bill.pdf';
    const objectUrls: string[] = [];
    let revokePages: (() => void) | null = null;
    const prevOverflow = document.body.style.overflow;
    let closed = false;

    const style = document.createElement('style');
    style.textContent = SCREEN_CSS;
    document.head.appendChild(style);

    const root = document.createElement('div');
    root.className = PREVIEW_CLASS;
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', 'Print preview');

    const bar = document.createElement('div');
    bar.className = 'spp-bar';
    const title = document.createElement('div');
    title.className = 'spp-title';
    title.textContent = opts.title || 'Print preview';
    const pages = document.createElement('div');
    pages.className = 'spp-pages';
    const status = document.createElement('div');
    status.className = 'spp-status';
    status.textContent = 'Preparing bill…';
    pages.appendChild(status);

    // Back button closes the preview instead of leaving the page.
    if (!reuseEntry) history.pushState({ sellarPrintPreview: true }, '');

    const teardown = () => {
        if (closed) return;
        closed = true;
        window.removeEventListener('popstate', onPopState);
        root.remove();
        style.remove();
        document.body.style.overflow = prevOverflow;
        objectUrls.forEach(u => URL.revokeObjectURL(u));
        revokePages?.();
        if (teardownOpenPreview === teardown) teardownOpenPreview = null;
    };
    const onPopState = () => teardown();
    const close = () => {
        if (closed) return;
        if (history.state?.sellarPrintPreview) history.back(); // popstate runs teardown
        else teardown();
    };
    window.addEventListener('popstate', onPopState);
    teardownOpenPreview = teardown;

    const share = async () => {
        const file = new File([pdfBlob], fileName, { type: 'application/pdf' });
        try {
            if (navigator.canShare?.({ files: [file] })) {
                await navigator.share({ files: [file], title: fileName });
                return;
            }
        } catch (err) {
            if ((err as Error)?.name === 'AbortError') return; // user closed the share sheet
        }
        const url = URL.createObjectURL(pdfBlob);
        objectUrls.push(url);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        a.click();
    };

    const closeBtn = button('✕', 'spp-close', close);
    closeBtn.setAttribute('aria-label', 'Close print preview');
    const printBtn = button('Print', 'spp-print', () => window.print());
    printBtn.disabled = true;
    bar.append(closeBtn, title, button('Share PDF', 'spp-share', () => void share()), printBtn);
    root.append(bar, pages);
    document.body.appendChild(root);
    document.body.style.overflow = 'hidden';

    try {
        // Pages appear one by one while the rest are still rendering.
        const rendered = await renderPdfPages(pdfBlob, () => closed, img => {
            status.remove();
            pages.appendChild(img);
        });
        revokePages = rendered.revoke;
        style.textContent = SCREEN_CSS + printCss(PREVIEW_CLASS, rendered.sizes);
        printBtn.disabled = false;
    } catch (err) {
        if (err instanceof RenderCancelled) return;
        console.error('Print preview failed:', err);
        if (closed) return;
        status.textContent = 'Could not show the print preview. Tap "Share PDF" to print from another app.';
        pages.prepend(status);
    }
};
