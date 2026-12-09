// QR / CODE128 images as PNG data URLs (browser only: uses <canvas>).

import QRCodeLib from 'qrcode';
import JsBarcode from 'jsbarcode';

export const makeQrDataUrl = (value: string, opts: { width: number; margin: number }) =>
    QRCodeLib.toDataURL(value, { width: opts.width, margin: opts.margin, errorCorrectionLevel: 'H' });

/** Throws when the value can't be encoded as CODE128. */
export const makeBarcodeDataUrl = (value: string, opts: Record<string, number | undefined>, canvas = document.createElement('canvas')) => {
    JsBarcode(canvas, value, { format: 'CODE128', displayValue: false, ...opts });
    return canvas.toDataURL('image/png');
};

/** Custom sizes: the layout adds the quiet zone, so the images have no margin of their own. */
export const CUSTOM_QR_OPTIONS = { width: 300, margin: 1 };
export const CUSTOM_BARCODE_OPTIONS = { height: 60, width: 2, margin: 0 };
