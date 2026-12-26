// Printing a bill straight to a small 58mm Bluetooth receipt printer
// (PSF-20, Printer001 and similar).
//
// These printers don't show up in the phone's print dialog: that list only has
// printers an installed Android print service supports. So the bill is turned
// into black/white dots here and sent as standard ESC/POS raster commands, by
// one of three routes:
//
// - paired: Bluetooth Classic, for a printer already paired in the phone's
//   Bluetooth settings (Web Serial, Chrome 138+ on Android). Fastest, and the
//   printer is remembered after a reload.
// - nearby: Bluetooth Low Energy (Web Bluetooth). No pairing needed.
// - rawbt: hands the same bytes to the RawBT app, which has its own drivers.
//   The fallback when the browser can't reach the printer itself.
//
// Android only: no iPhone browser has either Bluetooth API. paired and nearby
// need https (or localhost).

import { safeGet, safeRemove, safeSet } from '../safeStorage';

/** 48mm print head at 203 dpi. */
export const HEAD_DOTS = 384;
/** 72mm print head on 80mm (3-inch) printers. */
export const HEAD_DOTS_80 = 576;
const ROW_BYTES = HEAD_DOTS / 8;
const DOTS_PER_MM = 8;

/** Paper rows per raster command. */
const BAND_ROWS = 128;
/** Blank stretches this long are fed instead of sent as dots: much less data over Bluetooth. */
const MIN_BLANK_ROWS = 16;
/** Feed after the bill so it clears the tear bar. */
const END_FEED_MM = 10;
/** Blank paper between two slips (bill, then KOT) that are torn apart by hand, above the KOT's "cut here" line. */
const PAGE_GAP_MM = 12;
/** GS V 65 0: feed the last printed line past the cutter, then cut. Printers without a cutter ignore it. */
const FEED_AND_CUT = [0x1d, 0x56, 65, 0];

/** Darker than this (0-255) prints black. High enough to keep small text solid. */
const BLACK_BELOW = 170;
/** White edge cut from each side of the 58mm bill (its own margin is 2mm), so text shrinks less on the 48mm head. */
const SIDE_CROP_MM = 1.5;

// ---------------------------------------------------------------------------
// Dots → ESC/POS bytes

/** RGBA pixels (HEAD_DOTS wide) → printer rows: 1 bit per dot, leftmost dot in the top bit, 1 = black. */
export const packRows = (rgba: ArrayLike<number>, rows: number, headDots: number = HEAD_DOTS): Uint8Array => {
    const out = new Uint8Array(rows * (headDots / 8));
    for (let i = 0; i < rows * headDots; i++) {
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

/**
 * Packed rows of one or more slips (the bill, then the KOT) → a full print
 * job: reset, each picture with its blank ends trimmed (blank space inside
 * fed, not sent), then the paper's end. With autoCut, the printer cuts after
 * every slip; without, slips are fed apart to tear by hand and the last one
 * is fed to the tear bar.
 */
export const buildPrintJob = (pages: Uint8Array | Uint8Array[], rowBytes: number = ROW_BYTES, autoCut: boolean = false): Uint8Array => {
    const parts: ArrayLike<number>[] = [[0x1b, 0x40]]; // ESC @ : reset
    const inked = (Array.isArray(pages) ? pages : [pages]).filter(p => p.some(b => b !== 0));
    inked.forEach((packed, i) => {
        if (i > 0) parts.push(autoCut ? FEED_AND_CUT : feedDots(PAGE_GAP_MM * DOTS_PER_MM));
        pushPicture(parts, packed, rowBytes);
    });
    parts.push(autoCut && inked.length > 0 ? FEED_AND_CUT : feedDots(END_FEED_MM * DOTS_PER_MM));

    const job = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
    let at = 0;
    for (const p of parts) { job.set(p, at); at += p.length; }
    return job;
};

/** One slip's rows → raster commands, blank ends trimmed and long blank stretches fed. */
const pushPicture = (parts: ArrayLike<number>[], packed: Uint8Array, rowBytes: number): void => {
    const rows = packed.length / rowBytes;
    const isBlank = (y: number) => {
        for (let i = y * rowBytes; i < (y + 1) * rowBytes; i++) if (packed[i]) return false;
        return true;
    };
    let top = 0;
    let end = rows;
    while (top < end && isBlank(top)) top++;
    while (end > top && isBlank(end - 1)) end--;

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
                parts.push([0x1d, 0x76, 0x30, 0, rowBytes, 0, n & 255, n >> 8]);
        parts.push(packed.subarray(y * rowBytes, (y + n) * rowBytes));
        y += n;
    }
};

/** Thermal heads can't print grey, so the watermark is a sparse dot pattern over the packed bill. */
const stampWatermark = (packed: Uint8Array, headDots: number): void => {
    const rowBytes = headDots / 8;
    const first = packed.findIndex(b => b !== 0);
    if (first < 0) return;
    let last = packed.length - 1;
    while (!packed[last]) last--;
    // Center on the printed content, not on the full PDF page
    const top = Math.floor(first / rowBytes);
    const height = Math.floor(last / rowBytes) + 1 - top;

    const canvas = document.createElement('canvas');
    canvas.width = headDots;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    const text = 'SELLAR.IN';
    ctx.font = 'bold 100px Arial';
    const widthPerPx = ctx.measureText(text).width / 100;
    // Largest size at which the 45° text still fits
    const size = (0.9 * Math.min(headDots, height)) / ((widthPerPx + 0.75) * Math.SQRT1_2);
    ctx.font = `bold ${size}px Arial`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.translate(headDots / 2, height / 2);
    ctx.rotate(-Math.PI / 4);
    ctx.fillText(text, 0, 0);

    const { data } = ctx.getImageData(0, 0, headDots, height);
    // Every 3rd dot in both directions; a smaller step prints darker
    for (let y = 0; y < height; y += 3) {
        for (let x = 0; x < headDots; x += 3) {
            if (data[(y * headDots + x) * 4 + 3] > 127) {
                packed[(top + y) * rowBytes + (x >> 3)] |= 0x80 >> (x & 7);
            }
        }
    }
};

// ---------------------------------------------------------------------------
// PDF → print job

/**
 * Turn a receipt PDF into the bytes the printer needs. Page 1 is the bill;
 * a page 2 is the kitchen's KOT, printed as its own slip (cut off with autoCut).
 */
export const pdfToPrintJob = async (pdfBlob: Blob, headDots: number = HEAD_DOTS, watermark: boolean = false, autoCut: boolean = false): Promise<Uint8Array> => {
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
                        const scale = headDots / (base.width - cropPt * 2);
            const viewport = page.getViewport({ scale, offsetX: -cropPt * scale });
            const canvas = document.createElement('canvas');
            canvas.width = headDots;
            canvas.height = Math.ceil(base.height * scale);
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (!ctx) throw new Error('Canvas not available');
            await page.render({ canvas, canvasContext: ctx, viewport }).promise;
                                    const packed = packRows(ctx.getImageData(0, 0, headDots, canvas.height).data, canvas.height, headDots);
            if (watermark && n === 1) stampWatermark(packed, headDots); // on the bill, not the KOT
            pages.push(packed);
            canvas.width = canvas.height = 0;
        }
        return buildPrintJob(pages, headDots / 8, autoCut);
    } finally {
        void task.destroy().catch(() => undefined);
    }
};

// ---------------------------------------------------------------------------
// Routes to the printer

export type PrinterRoute = 'paired' | 'nearby' | 'rawbt';

/** Message is safe to show to the user. */
export class BluetoothPrintError extends Error {}

// Minimal Web Bluetooth / Web Serial types: TypeScript's DOM library doesn't include them.
interface BtCharacteristic {
    uuid: string;
    properties: { write: boolean; writeWithoutResponse: boolean };
    writeValueWithResponse: (data: BufferSource) => Promise<void>;
    writeValueWithoutResponse: (data: BufferSource) => Promise<void>;
}
interface BtServer {
    connected: boolean;
    connect: () => Promise<BtServer>;
    getPrimaryService: (uuid: string) => Promise<{ getCharacteristics: () => Promise<BtCharacteristic[]> }>;
}
interface BtDevice { name?: string; gatt?: BtServer }
interface Bluetooth { requestDevice: (options: object) => Promise<BtDevice> }
interface SerialPortLike {
    writable: WritableStream<Uint8Array> | null;
    open: (options: { baudRate: number; bufferSize?: number }) => Promise<void>;
    close: () => Promise<void>;
    forget?: () => Promise<void>;
}
interface Serial {
    getPorts: () => Promise<SerialPortLike[]>;
    requestPort: (options?: object) => Promise<SerialPortLike>;
}
type PrinterNavigator = Navigator & { bluetooth?: Bluetooth; serial?: Serial };

const nav = (): PrinterNavigator | undefined => (typeof navigator === 'undefined' ? undefined : navigator as PrinterNavigator);

/** The button is offered on Android only: elsewhere the normal print dialog works, or (iPhone) no route exists. */
export const isBluetoothPrintSupported = (): boolean => /Android/i.test(nav()?.userAgent || '');

/** Can this browser use the route? RawBT is an ordinary app link, so it is always possible on Android. */
export const isRouteAvailable = (route: PrinterRoute): boolean =>
    route === 'rawbt' || (route === 'paired' ? !!nav()?.serial : !!nav()?.bluetooth);

const ROUTE_KEY = 'sellar_receipt_printer_route';

/** The route that last printed on this phone, so the next print skips the question. */
export const getSavedRoute = (): PrinterRoute | null => {
    const saved = safeGet(ROUTE_KEY) as PrinterRoute | null;
    return saved && ['paired', 'nearby', 'rawbt'].includes(saved) && isRouteAvailable(saved) ? saved : null;
};
export const saveRoute = (route: PrinterRoute): void => safeSet(ROUTE_KEY, route);

/** An open connection. */
interface Link {
    write: (data: Uint8Array<ArrayBuffer>) => Promise<void>;
    /** Bytes per write; smallChunk is tried if the very first big write is refused. */
    chunk: number;
    smallChunk: number;
    /** Set when an earlier connection is being reused: it may have gone stale, so one reconnect is worth trying. */
    reopen?: () => Promise<Link>;
    /** Forget the connection after a failed write. */
    drop: () => void;
}

let link: Link | null = null;

const isCancelled = (err: unknown) => (err as Error)?.name === 'NotFoundError';
const CONNECT_FAILED = 'Could not connect to the printer. Switch it on, close its own app, keep it near the phone and try again.';

// --- paired: Bluetooth Classic through Web Serial ---

/** Standard Bluetooth "Serial Port" profile, which Classic receipt printers use. */
const SERIAL_PORT_PROFILE = '00001101-0000-1000-8000-00805f9b34fb';

let port: SerialPortLike | null = null;
let portWriter: WritableStreamDefaultWriter<Uint8Array> | null = null;
/** Show the picker even if the browser remembers a printer (the remembered one may be the wrong one). */
let askForPort = false;

const dropPort = () => {
    const old = port;
    try { portWriter?.releaseLock(); } catch { /* already released */ }
    portWriter = null;
    port = null;
    void old?.close().catch(() => undefined);
};

const connectPaired = async (): Promise<Link> => {
    const serial = nav()?.serial;
    if (!serial) throw new BluetoothPrintError('This browser cannot use paired printers. Update Chrome and try again, or choose another way to connect.');

    const reused = !!portWriter;
    if (!port) {
        const known = await serial.getPorts().catch(() => [] as SerialPortLike[]);
        if (known.length > 0 && !askForPort) {
            port = known[0];
        } else {
            try {
                port = await serial.requestPort({ filters: [{ bluetoothServiceClassId: SERIAL_PORT_PROFILE }] });
            } catch (err) {
                console.warn('Paired printer not picked:', err);
                throw new BluetoothPrintError(isCancelled(err)
                    ? 'No printer was chosen. If yours was not listed, pair it in the phone\'s Bluetooth settings first (the PIN is usually 0000 or 1234), then try again.'
                    : 'Could not look for paired printers. Turn on Bluetooth and allow Chrome to use Nearby devices, then try again.');
            }
            askForPort = false;
            // Keep only this one, so it is the one remembered after a reload
            for (const other of known) if (other !== port) void other.forget?.().catch(() => undefined);
        }
    }
    if (!portWriter) {
        try {
            // Bluetooth ignores the speed, but the API requires one
            await port.open({ baudRate: 115200, bufferSize: 4096 });
            if (!port.writable) throw new Error('Port is not writable');
            portWriter = port.writable.getWriter();
        } catch (err) {
            console.warn('Paired printer connection failed:', err);
            dropPort();
            askForPort = getSavedRoute() !== 'paired'; // never printed this way yet: may be the wrong device
            throw new BluetoothPrintError(CONNECT_FAILED);
        }
    }
    const writer = portWriter;
    return {
        write: data => writer.write(data),
        chunk: 1024,
        smallChunk: 1024,
        reopen: reused ? () => { dropPort(); return connectPaired(); } : undefined,
        drop: dropPort,
    };
};

// --- nearby: Bluetooth Low Energy through Web Bluetooth ---

const uuid16 = (short: string) => `0000${short}-0000-1000-8000-00805f9b34fb`;

/** Services receipt printers take ESC/POS bytes on, most specific first, with the characteristic to write to. */
const BLE_PROFILES = [
    { service: uuid16('18f0'), write: uuid16('2af1') }, // most generic 58mm printers (Printer001, PT-210…)
    { service: '49535343-fe7d-4ae5-8fa9-9fafd205e455', write: '49535343-8841-43f4-a8d4-ecbe34729bb3' }, // PSF-20
    { service: uuid16('ff00'), write: uuid16('ff02') },
    { service: 'e7810a71-73ae-499d-8c15-faa9aef0c3f2', write: 'bef8d6c9-9c21-4c9e-b632-bd58c1009f9f' },
    { service: uuid16('ffe0'), write: uuid16('ffe1') },
    { service: '6e400001-b5a3-f393-e0a9-e50e24dcca9e', write: '6e400002-b5a3-f393-e0a9-e50e24dcca9e' },
];

let device: BtDevice | null = null;
let characteristic: BtCharacteristic | null = null;

const dropDevice = () => { characteristic = null; };

const findPrinterCharacteristic = async (server: BtServer): Promise<BtCharacteristic | null> => {
    for (const profile of BLE_PROFILES) {
        try {
            const service = await server.getPrimaryService(profile.service);
            const writable = (await service.getCharacteristics())
                .filter(c => c.properties.write || c.properties.writeWithoutResponse);
            const found = writable.find(c => c.uuid === profile.write) ?? writable[0];
            if (found) return found;
        } catch (err) {
            if (!isCancelled(err)) throw err; // NotFoundError: this printer doesn't have that service
        }
    }
    return null;
};

const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const connectNearby = async (): Promise<Link> => {
    const bluetooth = nav()?.bluetooth;
    if (!bluetooth) throw new BluetoothPrintError('This browser cannot search for printers. Please use Chrome, or choose another way to connect.');

    if (!device) {
        try {
            // Not filtered by name or service: these printers have all sorts of
            // names, and many don't announce their service until connected.
            device = await bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: BLE_PROFILES.map(p => p.service) });
        } catch (err) {
            console.warn('Nearby printer not picked:', err);
            throw new BluetoothPrintError(isCancelled(err)
                ? 'No printer was chosen. If yours was not listed, switch it on and close its own app, then try again.'
                : 'Could not search for the printer. Turn on Bluetooth and allow Chrome to use Nearby devices, then try again.');
        }
    }
    if (!device.gatt?.connected || !characteristic) {
        characteristic = null;
        try {
            if (!device.gatt) throw new Error('Device has no GATT server');
            characteristic = await findPrinterCharacteristic(await device.gatt.connect());
        } catch (err) {
            console.warn('Nearby printer connection failed:', err);
            device = null; // pick again next time: it may be the wrong device or out of range
            throw new BluetoothPrintError(CONNECT_FAILED);
        }
        if (!characteristic) {
            device = null;
            throw new BluetoothPrintError('This device did not accept a bill. If it is your printer, choose "Printer paired with this phone" or the RawBT app instead.');
        }
    }

    const target = characteristic;
    if (target.properties.write) {
        // Each write is confirmed by the printer, so nothing is lost when its
        // small buffer fills up or the phone cuts long writes short.
        return { write: data => target.writeValueWithResponse(data), chunk: 180, smallChunk: 20, drop: dropDevice };
    }
    // Unconfirmed writes: 20 bytes always fits, and short pauses let the printer keep up.
    let sent = 0;
    return {
        write: async data => {
            await target.writeValueWithoutResponse(data);
            if (++sent % 10 === 0) await pause(20);
        },
        chunk: 20,
        smallChunk: 20,
        drop: dropDevice,
    };
};

/**
 * Connect to the printer, asking the user to pick it if needed. Call straight
 * from a tap: the browser only shows its picker then.
 */
export const connectBluetoothPrinter = async (route: 'paired' | 'nearby'): Promise<void> => {
    link = null;
    link = await (route === 'paired' ? connectPaired() : connectNearby());
};

/** Forget the chosen printer, so the next print asks how to connect and shows the picker again. */
export const forgetPrinter = (): void => {
    safeRemove(ROUTE_KEY);
    link = null;
    dropPort();
    askForPort = true;
    characteristic = null;
    device = null;
};

/** A printer that is out of paper or battery can stop taking data without an error; give up after this long. */
const WRITE_TIMEOUT_MS = 20_000;

const withTimeout = <T>(work: Promise<T>, ms: number): Promise<T> => {
    let timer: ReturnType<typeof setTimeout>;
    const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Timed out')), ms); });
    return Promise.race([work, limit]).finally(() => clearTimeout(timer));
};

/** Send a print job to the connected printer. onProgress gets 0-100. */
export const sendPrintJob = async (job: Uint8Array, onProgress?: (percent: number) => void): Promise<void> => {
    if (!link) throw new BluetoothPrintError('The printer is not connected. Please try again.');
    let current = link;
    let chunk = current.chunk;
    let at = 0;
    while (at < job.length) {
        try {
            await withTimeout(current.write(job.slice(at, at + chunk)), WRITE_TIMEOUT_MS);
            at += chunk;
            onProgress?.(Math.min(100, Math.floor((at / job.length) * 100)));
        } catch (err) {
            // Only retry before anything was sent: part of a failed write later on
            // may already have arrived, and sending it twice would garble the bill.
            if (at === 0 && chunk > current.smallChunk) {
                chunk = current.smallChunk;
                continue;
            }
            if (at === 0 && current.reopen) {
                current = link = await current.reopen();
                chunk = current.chunk;
                continue;
            }
            console.warn('Bluetooth print stopped:', err);
            current.drop();
            link = null;
            throw new BluetoothPrintError('The printer stopped responding. Check its battery and paper, then print again.');
        }
    }
};

/** Link that opens the RawBT app with this print job (Play Store page if it isn't installed). */
export const rawbtLink = (job: Uint8Array): string => {
    let binary = '';
    for (let i = 0; i < job.length; i += 8192) binary += String.fromCharCode(...job.subarray(i, i + 8192));
    return `intent:base64,${btoa(binary)}#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;`;
};

/** Hand the job to RawBT. False if too long passed since the tap: the browser would ignore it, so ask for another tap. */
export const printWithRawbt = (job: Uint8Array): boolean => {
    if (nav()?.userActivation?.isActive === false) return false;
    window.location.href = rawbtLink(job);
    return true;
};
