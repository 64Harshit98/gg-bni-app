import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildPrintJob, HEAD_DOTS, packRows } from './bluetoothPrinter';

const ROW = HEAD_DOTS / 8;

/** Reads a job the way the printer does: returns the printed rows and the feed at the end. */
const runPrinter = (job: Uint8Array) => {
    expect([...job.slice(0, 2)]).toEqual([0x1b, 0x40]);
    const rows: string[] = [];
    let i = 2;
    while (i < job.length) {
        if (job[i] === 0x1d && job[i + 1] === 0x76) {
            expect([job[i + 4], job[i + 5]]).toEqual([ROW, 0]);
            const n = job[i + 6] + job[i + 7] * 256;
            expect(n).toBeGreaterThan(0);
            for (let r = 0; r < n; r++) rows.push(job.slice(i + 8 + r * ROW, i + 8 + (r + 1) * ROW).join());
            i += 8 + n * ROW;
        } else {
            expect([job[i], job[i + 1]]).toEqual([0x1b, 0x4a]);
            for (let r = 0; r < job[i + 2]; r++) rows.push(new Uint8Array(ROW).join());
            i += 3;
        }
    }
    return rows;
};

describe('packRows', () => {
    it('puts the leftmost dot in the top bit and leaves pale pixels white', () => {
        const px = new Uint8ClampedArray(HEAD_DOTS * 4).fill(255);
        px.set([0, 0, 0, 255], 0); // black, dot 0
        px.set([0, 102, 204, 255], 9 * 4); // link blue, dot 9
        px.set([225, 225, 225, 255], 20 * 4); // pale grey
        const out = packRows(px, 1);
        expect([...out.slice(0, 3)]).toEqual([0x80, 0x40, 0]);
        expect(out.length).toBe(ROW);
    });
});

describe('buildPrintJob', () => {
    it('prints every row in order, with blank ends trimmed and 10mm fed', () => {
        // Ink with short gaps, a long gap, and a block taller than one band
        const inked = [5, 6, 7, 12, 400, 401, ...Array.from({ length: 300 }, (_, k) => 450 + k)];
        const packed = new Uint8Array(900 * ROW);
        inked.forEach(y => { packed[y * ROW + (y % ROW)] = 1 + (y % 255); });

        const expected = Array.from({ length: 750 - 5 }, (_, k) => packed.slice((5 + k) * ROW, (6 + k) * ROW).join());
        const feed = Array.from({ length: 80 }, () => new Uint8Array(ROW).join());
        const job = buildPrintJob(packed);
        expect(runPrinter(job)).toEqual([...expected, ...feed]);
        // The 387-row gap is fed, not sent as dots
        expect(job.length).toBeLessThan(400 * ROW);
    });
    it('only feeds paper for an empty page', () => {
        expect(runPrinter(buildPrintJob(new Uint8Array(50 * ROW)))).toHaveLength(80);
    });

    // A slip with one inked row in the middle of blank paper
    const slip = (mark: number) => {
        const packed = new Uint8Array(40 * ROW);
        packed[20 * ROW] = mark;
        return packed;
    };
    const inkedRow = (mark: number) => { const r = new Uint8Array(ROW); r[0] = mark; return r.join(); };
    const blankRows = (n: number) => Array.from({ length: n }, () => new Uint8Array(ROW).join());
    const CUT = [0x1d, 0x56, 65, 0];

    it('feeds a 12mm tear gap between the bill and the KOT, each trimmed', () => {
        expect(runPrinter(buildPrintJob([slip(1), slip(2)]))).toEqual([
            inkedRow(1), ...blankRows(96), inkedRow(2), ...blankRows(80),
        ]);
    });
    it('cuts after the bill and after the KOT when the printer has an auto-cutter', () => {
        const job = [...buildPrintJob([slip(1), slip(2)], ROW, true)];
        const raster = (mark: number) => [0x1d, 0x76, 0x30, 0, ROW, 0, 1, 0, mark, ...new Array(ROW - 1).fill(0)];
        expect(job).toEqual([0x1b, 0x40, ...raster(1), ...CUT, ...raster(2), ...CUT]);
    });
    it('skips blank pages and does not cut a job with nothing printed', () => {
        expect(runPrinter(buildPrintJob([slip(1), new Uint8Array(40 * ROW)]))).toEqual([inkedRow(1), ...blankRows(80)]);
        expect([...buildPrintJob([new Uint8Array(40 * ROW)], ROW, true)].slice(-4)).not.toEqual(CUT);
    });
});

const named = (name: string) => Object.assign(new Error(name), { name });
const uuid16 = (short: string) => `0000${short}-0000-1000-8000-00805f9b34fb`;
const JOB = Uint8Array.from({ length: 2500 }, (_, i) => i % 251);

const load = async (nav: object) => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
    });
    vi.stubGlobal('navigator', { userAgent: 'Linux; Android 14', ...nav });
    vi.resetModules();
    return import('./bluetoothPrinter');
};
beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('nearby printers (Bluetooth LE)', () => {
    type Write = (d: Uint8Array, confirmed: boolean) => Promise<void>;
    /** services: short name → characteristics [uuid, can confirm, can write unconfirmed] */
    const printer = (services: Record<string, [string, boolean, boolean][]>, write?: Write) => {
        const sent: number[] = [];
        const used: string[] = [];
        const gatt = {
            connected: false,
            connect: vi.fn(async () => { gatt.connected = true; return gatt; }),
            getPrimaryService: async (uuid: string) => {
                if (!services[uuid]) throw named('NotFoundError');
                return {
                    getCharacteristics: async () => services[uuid].map(([c, confirm, plain]) => {
                        const run = async (d: Uint8Array, confirmed: boolean) => {
                            await write?.(d, confirmed);
                            used.push(c);
                            sent.push(...d);
                        };
                        return {
                            uuid: c,
                            properties: { write: confirm, writeWithoutResponse: plain },
                            writeValueWithResponse: (d: Uint8Array) => run(d, true),
                            writeValueWithoutResponse: (d: Uint8Array) => run(d, false),
                        };
                    }),
                };
            },
        };
        const requestDevice = vi.fn(async () => ({ name: 'Printer001', gatt }));
        return { bluetooth: { requestDevice }, requestDevice, gatt, sent, used };
    };
    const GENERIC = { [uuid16('18f0')]: [[uuid16('2af0'), false, false], [uuid16('2af1'), true, true]] as [string, boolean, boolean][] };
    const PSF20 = { '49535343-fe7d-4ae5-8fa9-9fafd205e455': [['49535343-8841-43f4-a8d4-ecbe34729bb3', true, true]] as [string, boolean, boolean][] };

    it.each([['Printer001 (18F0/2AF1)', GENERIC, uuid16('2af1')], ['PSF-20', PSF20, '49535343-8841-43f4-a8d4-ecbe34729bb3']])(
        'prints on %s', async (_, services, characteristic) => {
            const p = printer(services);
            const mod = await load(p);
            await mod.connectBluetoothPrinter('nearby');
            const percents: number[] = [];
            await mod.sendPrintJob(JOB, n => percents.push(n));
            expect(p.sent).toEqual([...JOB]);
            expect(new Set(p.used)).toEqual(new Set([characteristic]));
            expect(percents[percents.length - 1]).toBe(100);
        });

    it('asks once, then reuses the printer and reconnects without asking', async () => {
        const p = printer(GENERIC);
        const mod = await load(p);
        await mod.connectBluetoothPrinter('nearby');
        await mod.connectBluetoothPrinter('nearby');
        p.gatt.connected = false;
        await mod.connectBluetoothPrinter('nearby');
        expect(p.requestDevice).toHaveBeenCalledTimes(1);
        expect(p.gatt.connect).toHaveBeenCalledTimes(2);
        mod.forgetPrinter();
        await mod.connectBluetoothPrinter('nearby');
        expect(p.requestDevice).toHaveBeenCalledTimes(2);
    });

    it('uses 20-byte writes when the printer refuses big ones', async () => {
        const p = printer(GENERIC, async d => { if (d.length > 20) throw named('NetworkError'); });
        const mod = await load(p);
        await mod.connectBluetoothPrinter('nearby');
        await mod.sendPrintJob(JOB);
        expect(p.sent).toEqual([...JOB]);
    });

    it('never sends more than 20 bytes at a time when the printer cannot confirm writes', async () => {
        const sizes: number[] = [];
        const p = printer({ [uuid16('ff00')]: [[uuid16('ff02'), false, true]] }, async d => { sizes.push(d.length); });
        const mod = await load(p);
        await mod.connectBluetoothPrinter('nearby');
        await mod.sendPrintJob(JOB.slice(0, 310));
        expect(Math.max(...sizes)).toBe(20);
        expect(p.sent).toEqual([...JOB.slice(0, 310)]);
    });

    it('stops instead of resending when the link drops halfway', async () => {
        let writes = 0;
        const p = printer(GENERIC, async () => { if (++writes > 2) throw named('NetworkError'); });
        const mod = await load(p);
        await mod.connectBluetoothPrinter('nearby');
        await expect(mod.sendPrintJob(JOB)).rejects.toThrow(/stopped responding/);
        expect(writes).toBe(3);
    });

    it('gives up when the printer silently stops taking data', async () => {
        const p = printer(GENERIC, () => new Promise(() => undefined));
        const mod = await load(p);
        await mod.connectBluetoothPrinter('nearby');
        vi.useFakeTimers();
        const result = expect(mod.sendPrintJob(JOB)).rejects.toThrow(/stopped responding/);
        await vi.advanceTimersByTimeAsync(60_000);
        await result;
    });

    it('explains a device that is not a printer, and asks again next time', async () => {
        const p = printer({});
        const mod = await load(p);
        await expect(mod.connectBluetoothPrinter('nearby')).rejects.toThrow(/did not accept a bill/);
        await expect(mod.connectBluetoothPrinter('nearby')).rejects.toThrow(mod.BluetoothPrintError);
        expect(p.requestDevice).toHaveBeenCalledTimes(2);
    });
});

describe('paired printers (Bluetooth Classic)', () => {
    const makePort = (opts: { failWrites?: number; failOpen?: boolean } = {}) => {
        const sent: number[] = [];
        let fails = opts.failWrites ?? 0;
        const port = {
            sent,
            writable: null as WritableStream<Uint8Array> | null,
            open: vi.fn(async () => {
                if (opts.failOpen) throw named('NetworkError');
                port.writable = new WritableStream<Uint8Array>({
                    write: d => { if (fails-- > 0) throw named('NetworkError'); sent.push(...d); },
                });
            }),
            close: vi.fn(async () => { port.writable = null; }),
            forget: vi.fn(async () => undefined),
            failNextWrite: () => { fails = 1; },
        };
        return port;
    };
    const serialWith = (known: object[], picked?: object) => ({
        getPorts: vi.fn(async () => known),
        requestPort: vi.fn(async () => { if (!picked) throw named('NotFoundError'); return picked; }),
    });

    it('uses the printer remembered from an earlier visit without asking', async () => {
        const port = makePort();
        const serial = serialWith([port]);
        const mod = await load({ serial });
        await mod.connectBluetoothPrinter('paired');
        await mod.sendPrintJob(JOB);
        await mod.connectBluetoothPrinter('paired');
        await mod.sendPrintJob(JOB);
        expect(port.sent).toEqual([...JOB, ...JOB]);
        expect(serial.requestPort).not.toHaveBeenCalled();
        expect(port.open).toHaveBeenCalledTimes(1);
    });

    it('reconnects once when the printer was switched off between bills', async () => {
        const port = makePort();
        const mod = await load({ serial: serialWith([port]) });
        await mod.connectBluetoothPrinter('paired');
        await mod.sendPrintJob(JOB);
        port.failNextWrite();
        await mod.connectBluetoothPrinter('paired');
        await mod.sendPrintJob(JOB);
        expect(port.sent).toEqual([...JOB, ...JOB]);
        expect(port.open).toHaveBeenCalledTimes(2);
    });

    it('shows the picker again after a wrong device, and remembers only the new one', async () => {
        const wrong = makePort({ failOpen: true });
        const right = makePort();
        const serial = serialWith([wrong], right);
        const mod = await load({ serial });
        await expect(mod.connectBluetoothPrinter('paired')).rejects.toThrow(/Could not connect/);
        await mod.connectBluetoothPrinter('paired');
        await mod.sendPrintJob(JOB);
        expect(right.sent).toEqual([...JOB]);
        expect(wrong.forget).toHaveBeenCalled();
    });

    it('tells the user to pair the printer when none was picked', async () => {
        const mod = await load({ serial: serialWith([]) });
        await expect(mod.connectBluetoothPrinter('paired')).rejects.toThrow(/Bluetooth settings first/);
    });
});

describe('choosing a route', () => {
    it('remembers the route that printed until the printer is changed', async () => {
        const mod = await load({ serial: {}, bluetooth: {} });
        expect(mod.getSavedRoute()).toBeNull();
        mod.saveRoute('paired');
        expect(mod.getSavedRoute()).toBe('paired');
        mod.forgetPrinter();
        expect(mod.getSavedRoute()).toBeNull();
    });
    it('offers only RawBT when the browser has no Bluetooth APIs, and nothing off Android', async () => {
        const mod = await load({});
        expect((['paired', 'nearby', 'rawbt'] as const).filter(mod.isRouteAvailable)).toEqual(['rawbt']);
        expect(mod.isBluetoothPrintSupported()).toBe(true);
        expect((await load({ userAgent: 'iPhone' })).isBluetoothPrintSupported()).toBe(false);
    });
    it('builds a RawBT link carrying the exact bytes', async () => {
        const mod = await load({});
        const job = Uint8Array.from({ length: 20_000 }, (_, i) => (i * 7) % 256);
        const m = mod.rawbtLink(job).match(/^intent:base64,([^#]+)#Intent;scheme=rawbt;package=ru\.a402d\.rawbtprinter;end;$/);
        expect(Uint8Array.from(atob(m![1]), c => c.charCodeAt(0))).toEqual(job);
    });
});
