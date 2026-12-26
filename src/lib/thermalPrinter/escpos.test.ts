import { describe, expect, it } from 'vitest';
import { buildRasterJob, defaultDotsForPaper, rgbaToMono } from './escpos';

// Builds an RGBA buffer from rows of '#' (black) and '.' (white).
const rgbaFrom = (rows: string[]) => {
    const width = rows[0].length;
    const px = new Uint8ClampedArray(width * rows.length * 4);
    rows.forEach((row, y) =>
        [...row].forEach((ch, x) => {
            const i = (y * width + x) * 4;
            const v = ch === '#' ? 0 : 255;
            px[i] = px[i + 1] = px[i + 2] = v;
            px[i + 3] = 255;
        }),
    );
    return { px, width, height: rows.length };
};

describe('rgbaToMono', () => {
    it('packs black pixels MSB-first and pads rows to whole bytes', () => {
        const { px, width, height } = rgbaFrom(['#........#']);
        const bmp = rgbaToMono(px, width, height);
        expect(bmp.bytesPerRow).toBe(2);
        expect(Array.from(bmp.data)).toEqual([0b10000000, 0b01000000]);
    });

    it('trims blank rows at the top and bottom only', () => {
        const { px, width, height } = rgbaFrom(['........', '#.......', '........', '.......#', '........']);
        const bmp = rgbaToMono(px, width, height);
        expect(bmp.height).toBe(3);
        expect(Array.from(bmp.data)).toEqual([0x80, 0x00, 0x01]);
    });

    it('returns an empty bitmap for a blank page', () => {
        const { px, width, height } = rgbaFrom(['........', '........']);
        expect(rgbaToMono(px, width, height).height).toBe(0);
    });

    it('treats transparent pixels as paper', () => {
        const px = new Uint8ClampedArray([0, 0, 0, 0]);
        expect(rgbaToMono(px, 1, 1).height).toBe(0);
    });

    it('drops light grey (watermark) but keeps dark grey (anti-aliased text)', () => {
        const px = new Uint8ClampedArray([220, 220, 220, 255, 90, 90, 90, 255]);
        const bmp = rgbaToMono(px, 2, 1);
        expect(Array.from(bmp.data)).toEqual([0b01000000]);
    });
});

describe('buildRasterJob', () => {
    const bmp = { bytesPerRow: 2, height: 3, data: new Uint8Array([1, 2, 3, 4, 5, 6]) };

    it('resets, sends one GS v 0 band, feeds and cuts', () => {
        const job = Array.from(buildRasterJob(bmp, { feedLines: 4, cut: true }));
        expect(job).toEqual([
            0x1b, 0x40,
            0x1d, 0x76, 0x30, 0x00, 2, 0, 3, 0, 1, 2, 3, 4, 5, 6,
            0x1b, 0x64, 4,
            0x1d, 0x56, 0x42, 0x00,
        ]);
    });

    it('splits tall images into bands', () => {
        const job = Array.from(buildRasterJob(bmp, { bandRows: 2, feedLines: 0, cut: false }));
        expect(job).toEqual([
            0x1b, 0x40,
            0x1d, 0x76, 0x30, 0x00, 2, 0, 2, 0, 1, 2, 3, 4,
            0x1d, 0x76, 0x30, 0x00, 2, 0, 1, 0, 5, 6,
        ]);
    });

    it('encodes row counts above 255 little-endian', () => {
        const tall = { bytesPerRow: 1, height: 300, data: new Uint8Array(300) };
        const job = buildRasterJob(tall, { bandRows: 1000, feedLines: 0, cut: false });
        expect(Array.from(job.slice(2, 10))).toEqual([0x1d, 0x76, 0x30, 0x00, 1, 0, 300 & 0xff, 300 >> 8]);
    });
});

describe('defaultDotsForPaper', () => {
    it('matches 203 dpi printable widths', () => {
        expect(defaultDotsForPaper(58)).toBe(384);
        expect(defaultDotsForPaper(80)).toBe(576);
    });
});
