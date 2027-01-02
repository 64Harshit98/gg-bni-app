// ESC/POS raster encoding for 58 mm / 80 mm thermal receipt printers.
//
// The receipt is sent as a 1-bit image (GS v 0) rather than as printer text,
// so what prints matches the PDF exactly: Hindi/regional names, the UPI QR
// and the layout all come through without the printer needing those fonts.

/** A packed 1-bit image: each row is `bytesPerRow` bytes, MSB = leftmost dot, 1 = black. */
export interface MonoBitmap {
    bytesPerRow: number;
    height: number;
    data: Uint8Array;
}

/**
 * Turns RGBA pixels into a packed 1-bit bitmap. A pixel is black when its
 * luminance is below `threshold` (0-255) and it isn't transparent. Blank rows
 * at the top and bottom are trimmed so the printer doesn't feed empty paper.
 */
export const rgbaToMono = (
    rgba: Uint8ClampedArray | Uint8Array,
    width: number,
    height: number,
    threshold = 160,
): MonoBitmap => {
    const bytesPerRow = Math.ceil(width / 8);
    const out = new Uint8Array(bytesPerRow * height);
    let firstInked = -1;
    let lastInked = -1;

    for (let y = 0; y < height; y++) {
        let rowHasInk = false;
        for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 4;
            const a = rgba[i + 3];
            if (a < 128) continue;
            const lum = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
            if (lum < threshold) {
                out[y * bytesPerRow + (x >> 3)] |= 0x80 >> (x & 7);
                rowHasInk = true;
            }
        }
        if (rowHasInk) {
            if (firstInked === -1) firstInked = y;
            lastInked = y;
        }
    }

    if (firstInked === -1) return { bytesPerRow, height: 0, data: new Uint8Array(0) };
    return {
        bytesPerRow,
        height: lastInked - firstInked + 1,
        data: out.slice(firstInked * bytesPerRow, (lastInked + 1) * bytesPerRow),
    };
};

export interface RasterJobOptions {
    /** Rows per GS v 0 command. Smaller bands are kinder to small printer buffers. */
    bandRows?: number;
    /** Blank lines fed after the receipt so it clears the tear bar. */
    feedLines?: number;
    /** Send a partial-cut command. Printers without a cutter ignore it. */
    cut?: boolean;
}

/** Builds the full byte stream for one receipt: reset, raster bands, feed, cut. */
export const buildRasterJob = (bitmap: MonoBitmap, opts: RasterJobOptions = {}): Uint8Array => {
    const bandRows = Math.max(1, Math.min(opts.bandRows ?? 128, 0xffff));
    const feedLines = Math.max(0, Math.min(opts.feedLines ?? 4, 255));
    const cut = opts.cut ?? true;
    const { bytesPerRow, height, data } = bitmap;

    const parts: number[][] = [];
    parts.push([0x1b, 0x40]); // ESC @  — initialise printer

    for (let y = 0; y < height; y += bandRows) {
        const rows = Math.min(bandRows, height - y);
        // GS v 0 m xL xH yL yH
        parts.push([
            0x1d, 0x76, 0x30, 0x00,
            bytesPerRow & 0xff, (bytesPerRow >> 8) & 0xff,
            rows & 0xff, (rows >> 8) & 0xff,
        ]);
        parts.push(Array.from(data.subarray(y * bytesPerRow, (y + rows) * bytesPerRow)));
    }

    if (feedLines > 0) parts.push([0x1b, 0x64, feedLines]); // ESC d n — feed n lines
    if (cut) parts.push([0x1d, 0x56, 0x42, 0x00]); // GS V 66 0 — partial cut

    const total = parts.reduce((n, p) => n + p.length, 0);
    const job = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
        job.set(p, off);
        off += p.length;
    }
    return job;
};

/** Default printable width in dots (203 dpi): 48 mm on 58 mm paper, 72 mm on 80 mm paper. */
export const defaultDotsForPaper = (paperMm: 58 | 80): number => (paperMm === 80 ? 576 : 384);
