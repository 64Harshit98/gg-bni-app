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
});

describe('Bluetooth link', () => {
    const named = (name: string) => Object.assign(new Error(name), { name });
    const setup = async (over: { pick?: () => Promise<unknown>; write?: (d: Uint8Array) => Promise<void> } = {}) => {
        const sent: number[] = [];
        const gatt = {
            connected: false,
            connect: vi.fn(async () => { gatt.connected = true; return gatt; }),
            getPrimaryService: async () => ({
                getCharacteristic: async () => ({
                    writeValueWithoutResponse: over.write ?? (async (d: Uint8Array) => { sent.push(...d); }),
                }),
            }),
        };
        const requestDevice = vi.fn(over.pick ?? (async () => ({ name: 'PSF-20-1', gatt })));
        vi.stubGlobal('navigator', { userAgent: 'Android', bluetooth: { requestDevice } });
        vi.resetModules();
        return { mod: await import('./bluetoothPrinter'), requestDevice, gatt, sent };
    };
    beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => undefined); });
    afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

    it('asks for the printer once, then reuses it and reconnects without asking', async () => {
        const { mod, requestDevice, gatt, sent } = await setup();
        const job = Uint8Array.from({ length: 1234 }, (_, i) => i % 251);
        await mod.connectBluetoothPrinter();
        const percents: number[] = [];
        await mod.sendPrintJob(job, p => percents.push(p));
        expect(sent).toEqual([...job]);
        expect(percents[percents.length - 1]).toBe(100);

        await mod.connectBluetoothPrinter();
        gatt.connected = false;
        await mod.connectBluetoothPrinter();
        expect(requestDevice).toHaveBeenCalledTimes(1);
        expect(gatt.connect).toHaveBeenCalledTimes(2);
    });
    it('lists all devices after a cancelled pick', async () => {
        const { mod, requestDevice } = await setup({ pick: async () => { throw named('NotFoundError'); } });
        await expect(mod.connectBluetoothPrinter()).rejects.toThrow(/No printer was chosen/);
        await expect(mod.connectBluetoothPrinter()).rejects.toThrow();
        expect(requestDevice).toHaveBeenLastCalledWith(expect.objectContaining({ acceptAllDevices: true }));
    });
    it('falls back to small writes when the first big one is refused', async () => {
        const got: number[] = [];
        const { mod } = await setup({ write: async d => { if (d.length > 20) throw named('NetworkError'); got.push(...d); } });
        await mod.connectBluetoothPrinter();
        await mod.sendPrintJob(Uint8Array.from({ length: 210 }, (_, i) => i));
        expect(got).toEqual(Array.from({ length: 210 }, (_, i) => i));
    });
    it('stops instead of resending when the link drops halfway', async () => {
        let writes = 0;
        const { mod } = await setup({ write: async () => { if (++writes > 2) throw named('NetworkError'); } });
        await mod.connectBluetoothPrinter();
        await expect(mod.sendPrintJob(new Uint8Array(1000))).rejects.toThrow(/stopped responding/);
        expect(writes).toBe(3);
    });
});
