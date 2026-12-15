// pdf.js with its worker set up once. Import pdfjsLib from here, not from
// 'pdfjs-dist' directly, so every user (bill scanner, mobile print preview)
// shares the same worker setting.
import * as pdfjsLib from 'pdfjs-dist';
// Served from our own build (hashed, long-cached) instead of a CDN: the worker
// is ~1.2MB, and fetching it from unpkg on a phone was a big part of the wait
// before the first print preview appeared.
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

/**
 * Keep one pdf.js worker alive for the session. Without it pdf.js starts a new
 * worker for every document (download check + parse ~1.2MB each print) and
 * stops it again afterwards. Falls back to workerSrc if module workers aren't
 * available.
 */
export const ensureSharedPdfWorker = (): void => {
    if (pdfjsLib.GlobalWorkerOptions.workerPort || typeof Worker === 'undefined') return;
    try {
        pdfjsLib.GlobalWorkerOptions.workerPort = new Worker(workerUrl, { type: 'module' });
    } catch {
        // Older browsers: pdf.js loads workerSrc itself.
    }
};

export { pdfjsLib };
