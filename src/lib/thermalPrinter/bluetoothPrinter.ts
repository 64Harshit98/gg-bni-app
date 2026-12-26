// Direct printing to Bluetooth Low Energy (BLE) thermal printers through the
// Web Bluetooth API (Chrome / Edge on Android, Chrome on desktop).
//
// The printer choice is stored per device in localStorage, not in Firestore:
// each phone or PC pairs with the printer that sits next to it.

import { safeGetJSON, safeSetJSON } from '../safeStorage';

// ── Minimal Web Bluetooth typings (the DOM lib doesn't ship them) ──
interface BtCharacteristic {
    uuid: string;
    properties: { write: boolean; writeWithoutResponse: boolean };
    writeValueWithResponse(value: BufferSource): Promise<void>;
    writeValueWithoutResponse(value: BufferSource): Promise<void>;
}
interface BtService {
    uuid: string;
    getCharacteristics(): Promise<BtCharacteristic[]>;
}
interface BtServer {
    connected: boolean;
    connect(): Promise<BtServer>;
    disconnect(): void;
    getPrimaryServices(): Promise<BtService[]>;
}
interface BtDevice extends EventTarget {
    id: string;
    name?: string;
    gatt?: BtServer;
}
interface BtApi {
    requestDevice(options: {
        acceptAllDevices?: boolean;
        filters?: { name?: string; namePrefix?: string; services?: string[] }[];
        optionalServices?: string[];
    }): Promise<BtDevice>;
    getDevices?: () => Promise<BtDevice[]>;
    getAvailability?: () => Promise<boolean>;
}

const bluetooth = (): BtApi | undefined =>
    typeof navigator !== 'undefined' ? (navigator as unknown as { bluetooth?: BtApi }).bluetooth : undefined;

// GATT services that cheap ESC/POS BLE printers expose for print data. Web
// Bluetooth only lets a page talk to services it lists up front.
const PRINTER_SERVICES = [
    '000018f0-0000-1000-8000-00805f9b34fb', // most 58/80 mm "BlueTooth Printer" / MTP / RPP models
    'e7810a71-73ae-499d-8c15-faa9aef0c3f2', // many Chinese POS printers
    '49535343-fe7d-4ae5-8fa9-9fafd205e455', // Microchip / ISSC transparent UART
    '0000ff00-0000-1000-8000-00805f9b34fb',
    '0000ffe0-0000-1000-8000-00805f9b34fb', // HM-10 style UART modules
    '0000fee7-0000-1000-8000-00805f9b34fb',
];

// Write characteristics known to accept ESC/POS, tried before any other writable one.
const PREFERRED_CHARACTERISTICS = [
    '00002af1-0000-1000-8000-00805f9b34fb',
    'bef8d6c9-9c21-4c9e-b632-bd58c1009f9f',
    '49535343-8841-43f4-a8d4-ecbe34729bb3',
    '0000ff02-0000-1000-8000-00805f9b34fb',
    '0000ffe1-0000-1000-8000-00805f9b34fb',
];

// ── Per-device settings ──
export type PrintSpeed = 'safe' | 'normal' | 'fast';
export type PrintWidth = 'auto' | 384 | 512 | 576;

export interface ThermalPrinterPrefs {
    /** Send thermal bills straight to the Bluetooth printer instead of opening a PDF. */
    enabled: boolean;
    deviceId: string | null;
    deviceName: string | null;
    speed: PrintSpeed;
    widthDots: PrintWidth;
    /** Feed and cut the paper after each bill. */
    cut: boolean;
}

const PREFS_KEY = 'sellar.thermalPrinter.v1';
const DEFAULT_PREFS: ThermalPrinterPrefs = {
    enabled: false,
    deviceId: null,
    deviceName: null,
    speed: 'normal',
    widthDots: 'auto',
    cut: true,
};

export const getPrinterPrefs = (): ThermalPrinterPrefs => ({
    ...DEFAULT_PREFS,
    ...safeGetJSON<Partial<ThermalPrinterPrefs>>(PREFS_KEY, {}),
});

const listeners = new Set<() => void>();
/** Subscribe to changes in prefs or connection state. Returns an unsubscribe function. */
export const onPrinterChange = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
};
const notify = () => listeners.forEach(fn => fn());

export const setPrinterPrefs = (patch: Partial<ThermalPrinterPrefs>): ThermalPrinterPrefs => {
    const next = { ...getPrinterPrefs(), ...patch };
    safeSetJSON(PREFS_KEY, next);
    notify();
    return next;
};

/** True when this browser can talk to Bluetooth printers at all. */
export const isBluetoothSupported = (): boolean =>
    !!bluetooth() && typeof window !== 'undefined' && window.isSecureContext;

/** True when thermal bills should go to the Bluetooth printer. */
export const isDirectPrintEnabled = (): boolean => {
    const p = getPrinterPrefs();
    return p.enabled && !!p.deviceId && isBluetoothSupported();
};

// ── Connection (kept for the life of the page) ──
let device: BtDevice | null = null;
let characteristic: BtCharacteristic | null = null;

export const isPrinterConnected = (): boolean => !!device?.gatt?.connected && !!characteristic;

const onDisconnected = () => {
    characteristic = null;
    notify();
};

const attach = (d: BtDevice) => {
    if (device && device !== d) device.removeEventListener('gattserverdisconnected', onDisconnected);
    device = d;
    d.removeEventListener('gattserverdisconnected', onDisconnected);
    d.addEventListener('gattserverdisconnected', onDisconnected);
};

const findWritable = async (server: BtServer): Promise<BtCharacteristic> => {
    const services = await server.getPrimaryServices();
    const writable: BtCharacteristic[] = [];
    for (const svc of services) {
        try {
            const chars = await svc.getCharacteristics();
            writable.push(...chars.filter(c => c.properties.write || c.properties.writeWithoutResponse));
        } catch {
            // Some services refuse enumeration; skip them.
        }
    }
    const preferred = PREFERRED_CHARACTERISTICS
        .map(uuid => writable.find(c => c.uuid.toLowerCase() === uuid))
        .find(Boolean);
    const chosen = preferred ?? writable[0];
    if (!chosen) {
        throw new Error("This Bluetooth device doesn't accept print data. Check that you picked the printer.");
    }
    return chosen;
};

const openGatt = async (d: BtDevice): Promise<void> => {
    if (!d.gatt) throw new Error('This device does not support Bluetooth Low Energy printing.');
    attach(d);
    const server = d.gatt.connected ? d.gatt : await d.gatt.connect();
    characteristic = await findWritable(server);
    notify();
};

const translateError = (err: unknown): Error => {
    const e = err as { name?: string; message?: string };
    if (e?.name === 'NotFoundError') return new Error('No printer was selected.');
    if (e?.name === 'SecurityError') return new Error('Tap the button again to connect the printer.');
    if (e?.name === 'NetworkError') {
        return new Error('Could not reach the printer. Make sure it is on, nearby, and not connected to another phone.');
    }
    if (e?.name === 'NotSupportedError') return new Error('This printer does not support Bluetooth Low Energy printing.');
    return err instanceof Error ? err : new Error(String(e?.message || err));
};

/**
 * Opens Chrome's device picker and connects to the chosen printer. Must be
 * called straight from a tap or click. When `onlyName` is given, the picker
 * lists just that printer (used to reconnect the saved one).
 */
export const pickPrinter = async (onlyName?: string | null): Promise<{ id: string; name: string }> => {
    const bt = bluetooth();
    if (!bt) throw new Error('Bluetooth printing needs Chrome on Android or a desktop browser with Bluetooth.');
    try {
        const d = await bt.requestDevice(
            onlyName
                ? { filters: [{ name: onlyName }], optionalServices: PRINTER_SERVICES }
                : { acceptAllDevices: true, optionalServices: PRINTER_SERVICES },
        );
        await openGatt(d);
        const info = { id: d.id, name: d.name || 'Bluetooth printer' };
        setPrinterPrefs({ deviceId: info.id, deviceName: info.name });
        return info;
    } catch (err) {
        throw translateError(err);
    }
};

/**
 * Reconnects to the saved printer without showing the picker. Works while
 * the page stays open, and after a reload where Chrome remembers the
 * permission (getDevices). Returns false when the picker is needed.
 */
export const reconnectSavedPrinter = async (): Promise<boolean> => {
    if (isPrinterConnected()) return true;
    const { deviceId } = getPrinterPrefs();
    if (!deviceId) return false;

    let d: BtDevice | null = device && device.id === deviceId ? device : null;
    if (!d) {
        const bt = bluetooth();
        if (!bt?.getDevices) return false;
        try {
            const known = await bt.getDevices();
            d = known.find(k => k.id === deviceId) ?? null;
        } catch {
            return false;
        }
    }
    if (!d) return false;

    try {
        await openGatt(d);
        return true;
    } catch {
        return false;
    }
};

export const forgetPrinter = (): void => {
    try {
        device?.gatt?.disconnect();
    } catch {
        // Already disconnected.
    }
    if (device) device.removeEventListener('gattserverdisconnected', onDisconnected);
    device = null;
    characteristic = null;
    setPrinterPrefs({ deviceId: null, deviceName: null, enabled: false });
};

// ── Sending data ──
const CHUNK_BYTES: Record<PrintSpeed, { withResponse: number; withoutResponse: number }> = {
    safe: { withResponse: 20, withoutResponse: 20 },
    normal: { withResponse: 180, withoutResponse: 100 },
    fast: { withResponse: 512, withoutResponse: 180 },
};

const pause = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Sends raw bytes to the connected printer in BLE-sized pieces. */
export const sendToPrinter = async (bytes: Uint8Array, onProgress?: (fraction: number) => void): Promise<void> => {
    const ch = characteristic;
    if (!ch || !device?.gatt?.connected) throw new Error('Printer is not connected.');

    const { speed } = getPrinterPrefs();
    // Prefer acknowledged writes: slower, but the printer can't be overrun.
    const withResponse = ch.properties.write;
    const size = withResponse ? CHUNK_BYTES[speed].withResponse : CHUNK_BYTES[speed].withoutResponse;

    try {
        for (let off = 0; off < bytes.length; off += size) {
            const piece = bytes.slice(off, off + size);
            if (withResponse) {
                await ch.writeValueWithResponse(piece);
            } else {
                await ch.writeValueWithoutResponse(piece);
                // Unacknowledged writes give the printer no way to push back,
                // so leave it a moment every ~2 KB to work through its buffer.
                if ((off / size) % Math.max(1, Math.floor(2048 / size)) === 0) await pause(15);
            }
            onProgress?.(Math.min(1, (off + size) / bytes.length));
        }
    } catch (err) {
        throw translateError(err);
    }
};
