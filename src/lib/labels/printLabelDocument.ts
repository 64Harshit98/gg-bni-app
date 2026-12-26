// One entry point for printing labels: the Print labels page and the purchase-bill
// "Label" button both go through here, so they always print the same size and layout.

import type { BarcodeFormat, LabelProfile } from './labelProfiles';
import { computeLabelLayout, type LabelFields } from './autoFitLayout';
import { buildPresetCss, buildPresetLabelHtml, getBarcodeOptions } from './presetLabels';
import { buildCustomLabelsBody, buildCustomLabelsCss, escapeHtml, renderCustomLabel } from './renderLabelHtml';
import { CUSTOM_BARCODE_OPTIONS, CUSTOM_QR_OPTIONS, makeBarcodeDataUrl, makeQrDataUrl } from './codeImages';

export interface LabelPrintItem {
    name: string;
    barcode: string;
    mrp?: number;
    salesPrice: number;
    quantity: number;
}

export interface BusinessDetails {
    name: string;
    address: string;
    phone: string;
}

export interface LabelPrintOptions {
    items: LabelPrintItem[];
    profile: LabelProfile;
    format: BarcodeFormat;
    fields: LabelFields;
    business: BusinessDetails;
}

const wrapDocument = (css: string, body: string) => `
        <html>
        <head>
          <title>Print Labels</title>
          <style>${css}
          </style>
        </head>
        <body>
          ${body}
          <script>
            window.onload = function() { setTimeout(function() { window.print(); }, 500); }
          </script>
        </body>
        </html>
      `;

/** Full HTML document (with auto-print script) for the label popup. */
export const buildLabelPrintHtml = async ({ items, profile, format, fields, business }: LabelPrintOptions): Promise<string> => {
    const wantQr = format === 'qr_only' || format === 'both';
    const wantBar = format === 'barcode_only' || format === 'both';
    const canvas = document.createElement('canvas');

    if (profile.builtIn) {
        const isCompact = profile.presetSize === '14x28';
        const cName = escapeHtml(business.name || 'Your Company');
        const businessAddress = escapeHtml(business.address || '');
        const businessPhone = escapeHtml(business.phone || '');
        let allLabelsHtml = '';

        for (const item of items) {
            if (!item.barcode) continue;
            const qrDataUrl = wantQr ? await makeQrDataUrl(item.barcode, { width: 300, margin: 2 }) : '';
            let barcodeDataUrl = '';
            if (wantBar) {
                try {
                    barcodeDataUrl = makeBarcodeDataUrl(item.barcode, getBarcodeOptions(isCompact, format, 60), canvas);
                } catch (e) {
                    console.warn(`Could not generate barcode for ${item.name}`, e);
                    continue;
                }
            }
            const html = buildPresetLabelHtml({
                isCompact, labelFormat: format, qrDataUrl, barcodeDataUrl, cName, businessAddress, businessPhone, show: fields, item,
            });
            for (let i = 0; i < item.quantity; i++) allLabelsHtml += html;
        }
        return wrapDocument(buildPresetCss(isCompact), allLabelsHtml);
    }

    // Custom size: one auto-fit layout for every label in this print run
    const layout = computeLabelLayout(profile, format, fields);
    const show = { address: fields.address, phone: fields.phone };
    const labels: string[] = [];

    for (const item of items) {
        if (!item.barcode) continue;
        const qr = wantQr ? await makeQrDataUrl(item.barcode, CUSTOM_QR_OPTIONS) : undefined;
        let barcode: string | undefined;
        if (wantBar) {
            try {
                barcode = makeBarcodeDataUrl(item.barcode, CUSTOM_BARCODE_OPTIONS, canvas);
            } catch (e) {
                console.warn(`Could not generate barcode for ${item.name}`, e);
                continue;
            }
        }
        const html = renderCustomLabel(
            layout,
            {
                shopName: business.name || 'Your Company',
                address: business.address || '',
                phone: business.phone || '',
                itemName: item.name,
                barcode: item.barcode,
                mrp: item.mrp,
                salesPrice: item.salesPrice,
            },
            { qr, barcode },
            show,
        );
        for (let i = 0; i < item.quantity; i++) labels.push(html);
    }
    return wrapDocument(buildCustomLabelsCss(profile), buildCustomLabelsBody(profile, labels));
};

export const openLabelPrintWindow = (): Window => {
    const win = window.open('', '', 'height=600,width=800');
    if (!win) throw new Error('Could not open print window. Please allow pop-ups.');
    return win;
};

export const writeLabelPrintWindow = (win: Window, html: string) => {
    win.document.write(html);
    win.document.close();
};
