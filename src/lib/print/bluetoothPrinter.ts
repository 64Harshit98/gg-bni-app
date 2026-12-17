// Printing a bill straight to a small Bluetooth receipt printer (PSF-20).
//
// The PSF-20 never shows up in the phone's print dialog: that list only has
// printers an installed Android print service supports, and this one is driven
// by its own app over Bluetooth. Chrome on Android can talk to it directly
// with Web Bluetooth, so the bill is turned into black/white dots here and
// sent as standard ESC/POS raster commands.
//
// Android only: no iPhone browser has Web Bluetooth. Needs https (or localhost).

/** "Transparent UART" service: bytes written to it go straight to the print head's command parser. */
const SERVICE_UUID = '49535343-fe7d-4ae5-8fa9-9fafd205e455';
const WRITE_UUID = '49535343-8841-43f4-a8d4-ecbe34729bb3';

/** 48mm print head at 203 dpi. */
export const HEAD_DOTS = 384;
const ROW_BYTES = HEAD_DOTS / 8;
const DOTS_PER_MM = 8;

/** Paper rows per raster command. */
const BAND_ROWS = 128;
/** Blank stretches this long are fed instead of sent as dots: much less data over Bluetooth. */
const MIN_BLANK_ROWS = 16;
/** Feed after the bill so it clears the tear bar. */
const END_FEED_MM = 10;

/** Bytes per Bluetooth write. If the link refuses the big size, the small one always fits. */
const CHUNK_BYTES = 100;
const SAFE_CHUNK_BYTES = 20;

/** Darker than this (0-255) prints black. High enough to keep small text solid. */
const BLACK_BELOW = 170;
/** White edge cut from each side of the 58mm bill (its own margin is 2mm), so text shrinks less on the 48mm head. */
const SIDE_CROP_MM = 1.5;

// Minimal Web Bluetooth types: TypeScript's DOM library doesn't include them.
interface BtCharacteristic {
    writeValueWithoutResponse?: (data: BufferSource) => Promise<void>;
    writeValue: (data: BufferSource) => Promise<void>;
}
interface BtServer {
    connected: boolean;
    connect: () => Promise<BtServer>;
    getPrimaryService: (uuid: string) => Promise<{ getCharacteristic: (uuid: string) => Promise<BtCharacteristic> }>;
}
interface BtDevice { name?: string; gatt?: BtServer }
interface Bluetooth { requestDevice: (options: object) => Promise<BtDevice> }

const getBluetooth = (): Bluetooth | undefined =>
    typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { bluetooth?: Bluetooth }).bluetooth;

/** True on Android browsers that can reach a Bluetooth printer (Chrome, Edge) on a secure page. */
export const isBluetoothPrintSupported = (): boolean =>
    !!getBluetooth() && /Android/i.test(navigator.userAgent || '');

// ---------------------------------------------------------------------------
// Dots → ESC/POS bytes

/** RGBA pixels (HEAD_DOTS wide) → printer rows: 1 bit per dot, leftmost dot in the top bit, 1 = black. */
export const packRows = (rgba: ArrayLike<number>, rows: number): Uint8Array => {
    const out = new Uint8Array(rows * ROW_BYTES);
    for (let i = 0; i < rows * HEAD_DOTS; i++) {
        const p = i * 4;
        const light = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
        if (light < BLACK_BELOW) out[i >> 3] |= 0x80 >> (i & 7);
    }
    return out;
};

/** ESC J: feed paper by this many dots (255 at most per command). */
const feedDots = (dots: number): number[] => {
    const out: number[] = [];
    for (let left = dots; left > 0; left -= 255) out.push(0x1b, 0x4a, Math.min(255, left));
    return out;
};

/** Packed rows → a full print job: reset, the picture (blank space fed, not sent), then feed to the tear bar. */
export const buildPrintJob = (packed: Uint8Array): Uint8Array => {
    const rows = packed.length / ROW_BYTES;
    const isBlank = (y: number) => {
        for (let i = y * ROW_BYTES; i < (y + 1) * ROW_BYTES; i++) if (packed[i]) return false;
        return true;
    };
    let top = 0;
    let end = rows;
    while (top < end && isBlank(top)) top++;
    while (end > top && isBlank(end - 1)) end--;

    const parts: ArrayLike<number>[] = [[0x1b, 0x40]]; // ESC @ : reset
    let y = top;
    while (y < end) {
        let blank = 0;
        while (y + blank < end && isBlank(y + blank)) blank++;
        if (blank >= MIN_BLANK_ROWS) {
            parts.push(feedDots(blank));
            y += blank;
            continue;
        }
        // Take rows until the band is full or a long blank stretch starts.
        let n = blank;
        let blankRun = 0;
        while (y + n < end && n < BAND_ROWS) {
            blankRun = isBlank(y + n) ? blankRun + 1 : 0;
            n++;
            if (blankRun >= MIN_BLANK_ROWS) { n -= blankRun; break; }
        }
        // GS v 0 : raster picture, ROW_BYTES wide and n rows tall
        parts.push([0x1d, 0x76, 0x30, 0, ROW_BYTES, 0, n & 255, n >> 8]);
        parts.push(packed.subarray(y * ROW_BYTES, (y + n) * ROW_BYTES));
        y += n;
    }
    parts.push(feedDots(END_FEED_MM * DOTS_PER_MM));

    const job = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
    let at = 0;
    for (const p of parts) { job.set(p, at); at += p.length; }
    return job;
};

// ---------------------------------------------------------------------------
// PDF → print job

/** Turn a 58mm receipt PDF into the bytes the printer needs. */
export const pdfToPrintJob = async (pdfBlob: Blob): Promise<Uint8Array> => {
    const { pdfjsLib, ensureSharedPdfWorker } = await import('../pdfjs');
    ensureSharedPdfWorker();
    const task = pdfjsLib.getDocument({ data: await pdfBlob.arrayBuffer() });
    try {
        const pdf = await task.promise;
        const pages: Uint8Array[] = [];
        for (let n = 1; n <= pdf.numPages; n++) {
            const page = await pdf.getPage(n);
            const base = page.getViewport({ scale: 1 });
            const cropPt = (SIDE_CROP_MM * 72) / 25.4;
            const scale = HEAD_DOTS / (base.width - cropPt * 2);
            const viewport = page.getViewport({ scale, offsetX: -cropPt * scale });
            const canvas = document.createElement('canvas');
            canvas.width = HEAD_DOTS;
            canvas.height = Math.ceil(base.height * scale);
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (!ctx) throw new Error('Canvas not available');
            await page.render({ canvas, canvasContext: ctx, viewport }).promise;
            pages.push(packRows(ctx.getImageData(0, 0, HEAD_DOTS, canvas.height).data, canvas.height));
            canvas.width = canvas.height = 0;
        }
        const all = new Uint8Array(pages.reduce((sum, p) => sum + p.length, 0));
        let at = 0;
        for (const p of pages) { all.set(p, at); at += p.length; }
        return buildPrintJob(all);
    } finally {
        void task.destroy().catch(() => undefined);
    }
};

// ---------------------------------------------------------------------------
// Bluetooth link

/** Message is safe to show to the user. */
export class BluetoothPrintError extends Error {}

let device: BtDevice | null = null;
let writer: BtCharacteristic | null = null;
/** After a cancelled pick, the next one lists every device in case this printer has another name. */
let showAllDevices = false;

/**
 * Connect to the printer, asking the user to pick it the first time.
 * Call straight from a tap, before any await: the browser only shows its
 * picker then. The printer is remembered until the app is closed or reloaded.
 */
export const connectBluetoothPrinter = async (): Promise<void> => {
    const bluetooth = getBluetooth();
    if (!bluetooth) throw new BluetoothPrintError('This browser cannot print over Bluetooth. Please use Chrome on an Android phone.');

    if (!device) {
        try {
            device = await bluetooth.requestDevice(showAllDevices
                ? { acceptAllDevices: true, optionalServices: [SERVICE_UUID] }
                : { filters: [{ namePrefix: 'PSF' }, { services: [SERVICE_UUID] }], optionalServices: [SERVICE_UUID] });
        } catch (err) {
            console.warn('Bluetooth printer not picked:', err);
            if ((err as Error)?.name === 'NotFoundError') {
                showAllDevices = true;
                throw new BluetoothPrintError('No printer was chosen. Switch the printer on and close its own app, then try again. All nearby Bluetooth devices will be listed this time.');
            }
            throw new BluetoothPrintError('Could not search for the printer. Turn on Bluetooth and allow Chrome to use Nearby devices, then try again.');
        }
    }

    if (device.gatt?.connected && writer) return;
    writer = null;
    try {
        if (!device.gatt) throw new Error('Device has no GATT server');
        const server = await device.gatt.connect();
        const service = await server.getPrimaryService(SERVICE_UUID);
        writer = await service.getCharacteristic(WRITE_UUID);
    } catch (err) {
        console.warn('Bluetooth printer connection failed:', err);
        const wrongDevice = (err as Error)?.name === 'NotFoundError';
        device = null; // pick again next time: it may be the wrong device or out of range
        throw new BluetoothPrintError(wrongDevice
            ? 'That device is not a supported receipt printer. Try again and choose the printer (PSF-20).'
            : 'Could not connect to the printer. Switch it on, close its own app, keep it near the phone and try again.');
    }
};

/** Send a print job to the connected printer. onProgress gets 0-100. */
export const sendPrintJob = async (job: Uint8Array, onProgress?: (percent: number) => void): Promise<void> => {
    const target = writer;
    if (!target) throw new BluetoothPrintError('The printer is not connected. Please try again.');
    const write = (data: Uint8Array<ArrayBuffer>) =>
        target.writeValueWithoutResponse ? target.writeValueWithoutResponse(data) : target.writeValue(data);

    let chunk = CHUNK_BYTES;
    let at = 0;
    while (at < job.length) {
        try {
            await write(job.slice(at, at + chunk));
            at += chunk;
            onProgress?.(Math.min(100, Math.floor((at / job.length) * 100)));
        } catch (err) {
            // Only before anything was sent: part of a failed write later on may
            // already have arrived, and sending it twice would garble the bill.
            if (at === 0 && chunk > SAFE_CHUNK_BYTES && device?.gatt?.connected) {
                chunk = SAFE_CHUNK_BYTES;
                continue;
            }
            console.warn('Bluetooth print stopped:', err);
            writer = null;
            throw new BluetoothPrintError('The printer stopped responding. Check its battery and paper, then print again.');
        }
    }
};
