// Sends a thermal receipt PDF straight to the paired Bluetooth printer, with
// a small on-screen status. Plain DOM (not React) so it works from any print
// call site, and keeps showing even if the billing screen unmounts after Print.

import {
    getPrinterPrefs,
    pickPrinter,
    reconnectSavedPrinter,
    sendToPrinter,
} from './bluetoothPrinter';
import { buildRasterJob, defaultDotsForPaper } from './escpos';
import { pdfToMonoBitmap } from './receiptBitmap';

type Choice = 'primary' | 'pdf' | 'cancel';

// ── Status overlay ──
let panel: HTMLDivElement | null = null;
let hideTimer: number | undefined;

const BTN_BASE =
    'height:40px;padding:0 16px;border-radius:4px;font:500 14px/1 system-ui,sans-serif;cursor:pointer;border:1px solid transparent;';
const BTN_STYLE: Record<Choice, string> = {
    primary: `${BTN_BASE}background:#2563eb;color:#fff;`,
    pdf: `${BTN_BASE}background:#fff;color:#0f172a;border-color:#94a3b8;`,
    cancel: `${BTN_BASE}background:transparent;color:#475569;`,
};

const ensurePanel = (): HTMLDivElement => {
    if (panel && document.body.contains(panel)) return panel;
    panel = document.createElement('div');
    panel.setAttribute('role', 'status');
    panel.setAttribute('aria-live', 'polite');
    panel.style.cssText =
        'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483000;' +
        'width:min(92vw,380px);background:#fff;color:#0f172a;border:1px solid #c7d2fe;border-radius:6px;' +
        'box-shadow:0 10px 30px rgba(15,23,42,.18);padding:14px 16px;font:14px/20px system-ui,sans-serif;';
    document.body.appendChild(panel);
    return panel;
};

const hidePanel = () => {
    window.clearTimeout(hideTimer);
    panel?.remove();
    panel = null;
};

const showStatus = (text: string, autoHideMs?: number) => {
    window.clearTimeout(hideTimer);
    const p = ensurePanel();
    p.replaceChildren();
    const line = document.createElement('div');
    line.style.fontWeight = '500';
    line.textContent = text;
    p.appendChild(line);
    if (autoHideMs) hideTimer = window.setTimeout(hidePanel, autoHideMs);
};

/** Shows a message with buttons and resolves with the one tapped. No primary button when `primaryLabel` is null. */
const ask = (title: string, detail: string, primaryLabel: string | null): Promise<Choice> =>
    new Promise(resolve => {
        window.clearTimeout(hideTimer);
        const p = ensurePanel();
        p.replaceChildren();
        p.setAttribute('role', 'alertdialog');

        const h = document.createElement('div');
        h.style.cssText = 'font-weight:600;font-size:15px;margin-bottom:4px;';
        h.textContent = title;
        const d = document.createElement('div');
        d.style.cssText = 'color:#475569;font-size:13px;margin-bottom:12px;';
        d.textContent = detail;
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;';

        const make = (choice: Choice, label: string) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.textContent = label;
            b.style.cssText = BTN_STYLE[choice];
            b.addEventListener('click', () => {
                p.setAttribute('role', 'status');
                resolve(choice);
            });
            return b;
        };
        const pdf = make('pdf', 'Open PDF instead');
        const primary = primaryLabel ? make('primary', primaryLabel) : null;
        row.append(...(primary ? [primary] : []), pdf, make('cancel', 'Cancel'));
        p.append(h, d, row);
        (primary ?? pdf).focus();
    });

// ── Print job ──
let queue: Promise<void> = Promise.resolve();

const runJob = async (pdfBlob: Blob, paperMm: 58 | 80, openPdf: () => void): Promise<void> => {
    const prefs = getPrinterPrefs();
    const widthDots = prefs.widthDots === 'auto' ? defaultDotsForPaper(paperMm) : prefs.widthDots;

    showStatus('Preparing bill for printer…');
    // Convert the PDF while the printer connection is being restored.
    const jobPromise = pdfToMonoBitmap(pdfBlob, widthDots).then(bitmap =>
        buildRasterJob(bitmap, { cut: prefs.cut, feedLines: 4 }),
    );
    const connectPromise = reconnectSavedPrinter();

    let job: Uint8Array;
    try {
        job = await jobPromise;
    } catch (err) {
        // Nothing to retry: the bill itself couldn't be turned into an image.
        const choice = await ask('Could not prepare the bill', (err as Error).message, null);
        hidePanel();
        if (choice === 'pdf') openPdf();
        return;
    }

    let connected = await connectPromise;
    const printerLabel = prefs.deviceName ? `“${prefs.deviceName}”` : 'your printer';
    let problem = {
        title: 'Printer not connected',
        detail: `Tap Connect and pick ${printerLabel} to print this bill.`,
        action: 'Connect & print',
    };

    for (;;) {
        if (!connected) {
            const choice = await ask(problem.title, problem.detail, problem.action);
            if (choice !== 'primary') {
                hidePanel();
                if (choice === 'pdf') openPdf();
                return;
            }
            try {
                showStatus('Connecting to printer…');
                // Still inside the tap, so Chrome allows the device picker.
                await pickPrinter(prefs.deviceName);
                connected = true;
            } catch (err) {
                problem = { title: 'Could not connect', detail: (err as Error).message, action: 'Try again' };
                continue;
            }
        }

        try {
            showStatus('Printing…');
            await sendToPrinter(job, f => showStatus(`Printing… ${Math.round(f * 100)}%`));
            showStatus('Bill sent to printer', 2500);
            return;
        } catch (err) {
            const choice = await ask('Print failed', (err as Error).message, 'Try again');
            if (choice !== 'primary') {
                hidePanel();
                if (choice === 'pdf') openPdf();
                return;
            }
            connected = await reconnectSavedPrinter();
            problem = {
                title: 'Printer not connected',
                detail: `Tap Connect and pick ${printerLabel} to print this bill.`,
                action: 'Connect & print',
            };
        }
    }
};

/**
 * Prints a thermal receipt on the paired Bluetooth printer. Jobs run one at a
 * time. `openPdf` is the old print path, offered when the printer can't be
 * reached; it runs from a fresh tap, so the browser allows the new tab.
 */
export const printThermalDirect = (pdfBlob: Blob, paperMm: 58 | 80, openPdf: () => void): Promise<void> => {
    const next = queue.then(() => runJob(pdfBlob, paperMm, openPdf));
    queue = next.catch(() => undefined);
    return next;
};

/** Prints a short test receipt (used by Bill settings). */
export const printTestPage = async (paperMm: 58 | 80): Promise<void> => {
    const { default: jsPDF } = await import('jspdf');
    const doc = new jsPDF({ unit: 'mm', format: [paperMm, 60] });
    const mid = paperMm / 2;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.text('Printer connected', mid, 10, { align: 'center' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.text(`${paperMm} mm paper`, mid, 17, { align: 'center' });
    doc.text(new Date().toLocaleString('en-IN'), mid, 22, { align: 'center' });
    doc.setLineWidth(0.4);
    doc.line(3, 27, paperMm - 3, 27);
    doc.text('Left edge', 3, 33);
    doc.text('Right edge', paperMm - 3, 33, { align: 'right' });
    doc.setFontSize(7);
    doc.text('If both edges show fully, the print width is right.', mid, 40, {
        align: 'center',
        maxWidth: paperMm - 6,
    });
    doc.setFont('helvetica', 'bold');
    doc.text('Powered by SELLAR.IN', mid, 50, { align: 'center' });
    await printThermalDirect(doc.output('blob'), paperMm, () => window.open(doc.output('bloburl'), '_blank'));
};
