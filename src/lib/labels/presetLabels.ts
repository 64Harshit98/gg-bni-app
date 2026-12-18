// Hand-tuned print layouts for the two built-in sizes (35 × 35 and 28 × 14 mm).
// Moved as-is from PrintQR.handlePrint. Custom sizes use autoFitLayout + renderLabelHtml instead.

import type { BarcodeFormat } from './labelProfiles';
import { escapeHtml } from './renderLabelHtml';

// JsBarcode options. 35x35 is unchanged (margin 8).
// 28x14 "both": no top/bottom margin so the bars use the full box height.
// 28x14 "barcode only": margin 0 (spacing is added in CSS, so the quiet zone is exact).
// NOTE: use `margin: 0`, not `marginTop: 0`. JsBarcode treats a 0 marginTop as "not set".
export const getBarcodeOptions = (compact: boolean, format: BarcodeFormat, height: number) => {
  if (!compact) return { height, width: 2, margin: 8 };
  if (format === 'both') {
    return { height, width: 2, marginTop: 2, marginBottom: 2, marginLeft: 8, marginRight: 8 };
  }
  return { height, width: 2, margin: 0 };
};

// 28 × 14 mm roll: ek row mein kitne labels. Roll ke hisaab se badlo.
export const COMPACT_COLS = 3;
export const COMPACT_GAP_MM = 2.5; // do labels ke beech ka gap
const compactPageWidthMm = COMPACT_COLS * 28 + (COMPACT_COLS - 1) * COMPACT_GAP_MM;

export interface PresetLabelInput {
  isCompact: boolean;
  labelFormat: BarcodeFormat;
  qrDataUrl: string;
  barcodeDataUrl: string;
  /** Already HTML-escaped. */
  cName: string;
  businessAddress: string;
  businessPhone: string;
  show: {
    shopName: boolean;
    productName: boolean;
    mrp: boolean;
    salePrice: boolean;
    barcodeNumber: boolean;
    address: boolean;
    phone: boolean;
  };
  item: { name: string; barcode: string; mrp?: number; salesPrice: number };
}

/** HTML for one built-in label. */
export const buildPresetLabelHtml = ({
  isCompact, labelFormat, qrDataUrl, barcodeDataUrl, cName, businessAddress, businessPhone, show, item,
}: PresetLabelInput): string => {
  const showShopName = show.shopName;
  const showProductName = show.productName;
  const showMrp = show.mrp;
  const showSale = show.salePrice;
  const showBarcodeNum = show.barcodeNumber;
  const showAddress = show.address;
  const showPhone = show.phone;
  const name = escapeHtml(item.name);
  const barcode = escapeHtml(item.barcode);

  // 28 × 14 mm: QR left, text + barcode right (no address/phone)
  if (isCompact) {
    // Barcode only: text on top, wide barcode below with side spacing
    if (labelFormat === 'barcode_only') {
      return `
                <div class="label-container compact compact-single">
                  <div class="compact-text">
                    ${showShopName ? `<p class="company-name">${cName}</p>` : ''}
                    ${showProductName ? `<p class="item-name">${name}</p>` : ''}
                    ${showMrp ? `<p class="item-mrp">${item.mrp && item.mrp > 0 ? `MRP: ₹${item.mrp}` : `Price: ₹${item.salesPrice}`}</p>` : ''}
                    ${showSale && item.mrp && item.mrp > 0 ? `<p class="item-sale">Sale: ₹${item.salesPrice}</p>` : ''}
                  </div>
                  ${barcodeDataUrl ? `<img class="barcode-image" src="${barcodeDataUrl}" alt="Barcode" />` : ''}
                  ${showBarcodeNum ? `<p class="item-barcode">${barcode}</p>` : ''}
                </div>
              `;
    }
    return `
              <div class="label-container compact">
                ${qrDataUrl ? `<img class="qr-image" src="${qrDataUrl}" alt="QR" />` : ''}
                <div class="compact-text">
                  ${showShopName ? `<p class="company-name">${cName}</p>` : ''}
                  ${showProductName ? `<p class="item-name">${name}</p>` : ''}
                  ${showMrp ? `<p class="item-mrp">${item.mrp && item.mrp > 0 ? `MRP: ₹${item.mrp}` : `Price: ₹${item.salesPrice}`}</p>` : ''}
                  ${showSale && item.mrp && item.mrp > 0 ? `<p class="item-sale">Sale: ₹${item.salesPrice}</p>` : ''}
                  ${barcodeDataUrl ? `<img class="barcode-image" src="${barcodeDataUrl}" alt="Barcode" />` : ''}
                  ${showBarcodeNum ? `<p class="item-barcode">${barcode}</p>` : ''}
                </div>
              </div>
            `;
  }

  // "both": QR LEFT, rotated barcode RIGHT, equal heights (14mm each)
  let barcodeAreaHtml = '';
  if (labelFormat === 'both' && barcodeDataUrl && qrDataUrl) {
    barcodeAreaHtml = `
            <div class="barcode-area side-by-side">
              <img class="qr-image" src="${qrDataUrl}" alt="QR" />
              <div class="barcode-rotated-wrapper">
                <img class="barcode-image-rotated" src="${barcodeDataUrl}" alt="Barcode" />
              </div>
            </div>`;
  } else {
    barcodeAreaHtml = `
            <div class="barcode-area">
              ${barcodeDataUrl ? `<img class="barcode-image" src="${barcodeDataUrl}" alt="Barcode" />` : ''}
              ${qrDataUrl ? `<img class="qr-image" src="${qrDataUrl}" alt="QR" />` : ''}
            </div>`;
  }

  return `
            <div class="label-container">
              <div>
                ${showShopName ? `<p class="company-name">${cName}</p>` : ''}
                ${(showAddress || showPhone) ? `
                  <div class="info-row">
                    <p class="business-info info-left">${showAddress ? businessAddress : ''}</p>
                    <p class="business-info info-right">${showPhone ? businessPhone : ''}</p>
                  </div>` : ''}
              </div>
              ${barcodeAreaHtml}
              <div>
                ${showBarcodeNum ? `<p class="item-barcode">${barcode}</p>` : ''}
                ${showProductName ? `<p class="item-name">${name}</p>` : ''}
               ${showMrp ? `<p class="item-mrp">${item.mrp && item.mrp > 0 ? `MRP: ₹${item.mrp}` : `Price: ₹${item.salesPrice}`}</p>` : ''}
               ${showSale && item.mrp && item.mrp > 0 ? `<p class="item-sale">Sale: ₹${item.salesPrice}</p>` : ''}
              </div>
            </div>
          `;
};

/** Print CSS for the built-in sizes. */
export const buildPresetCss = (isCompact: boolean): string => `
                                    @page { size: ${isCompact ? `${compactPageWidthMm}mm 14mm` : '110mm 35mm'}; margin: 0; }
            body {
              margin: 0;
              padding-left: 2.5mm;
              padding-right: 2.5mm;
              box-sizing: border-box;
              font-family: sans-serif;
              display: flex;
              flex-wrap: wrap;
              justify-content: space-between;
            }
            .label-container {
              width: 35mm;
              height: 35mm;
              box-sizing: border-box;
              display: flex;
              flex-direction: column;
              align-items: center;
              justify-content: space-between;
              padding: 0.5mm;
              page-break-inside: avoid;
              text-align: center;
              overflow: hidden;
            }
            .company-name { font-size: 7pt; font-weight: bold; margin: 0; text-align: center; }
            .business-info { font-size: 5pt; margin: 0; }
            .info-row {
              display: flex;
              justify-content: space-between;
              align-items: center;
              width: 34mm;
              max-width: 34mm;
              margin-top: 0.5mm;
              gap: 1mm;
              overflow: hidden;
            }
            .info-left { text-align: left; flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: clip; }
            .info-right { text-align: right; flex-shrink: 0; max-width: 12mm; white-space: nowrap; overflow: hidden; text-overflow: clip; }

            /* Default (single-code) barcode area */
            .barcode-area {
              display: flex;
              flex-direction: column;
              justify-content: center;
              align-items: center;
              width: 100%;
              margin-top: -5mm;
              margin-bottom: -4mm;
            }

            /* "both" layout: QR LEFT, rotated barcode RIGHT, equal heights */
            .barcode-area.side-by-side {
              flex-direction: row;
              align-items: center;
              justify-content: center;
              margin-top: -2mm;
              margin-bottom: -1mm;
            }

            /* QR in side-by-side: 14×14mm */
            .barcode-area.side-by-side .qr-image {
              width: 16mm;
              height: 16mm;
            }

            /*
             * Rotated barcode:
             * Natural SVG = 14mm wide × ~6mm tall.
             * After rotate(90deg): visually ~6mm wide × 14mm tall.
             * Container matches the visual footprint.
             */
            .barcode-rotated-wrapper {
              width: 14mm;
              height: 14mm;
              overflow: hidden;
              display: flex;
              align-items: center;
              justify-content: center;
              flex-shrink: 0;
            }
            .barcode-image-rotated {
              width: 14mm;
              height: 14mm;
              transform: rotate(90deg);
              object-fit: contain;
            }

            /* Single-code QR */
            .qr-image { width: 20mm; height: 20mm; object-fit: contain; }
            /* Single-code barcode (horizontal) */
            .barcode-image { width: 30mm; height: 16mm; object-fit: contain; margin-bottom: -6mm; margin-top: -2mm; }

            /* Keep QR/barcode edges crisp instead of letting the browser smooth/blur them
               when scaling down for print — blurred edges are what makes scanners slow to lock on. */
            .qr-image, .barcode-image, .barcode-image-rotated {
              image-rendering: -webkit-optimize-contrast;
              image-rendering: crisp-edges;
              image-rendering: pixelated;
            }

            .item-barcode { font-size: 4pt; font-weight: bold; margin: 0; }
            .item-name { font-size: 6pt; font-weight: bold; margin: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 33mm; display: block; }
                        .item-mrp { font-size: 7pt; font-weight: bold; margin: 0; }
            .item-sale { font-size: 5pt; font-weight: bold; margin: 0; }

                        ${isCompact ? `
                       /* 28 × 14 mm landscape: COMPACT_COLS labels per row, QR left, text + barcode right */
            body {
              padding: 0;
              display: flex;
              flex-wrap: wrap;
              justify-content: flex-start;
              gap: 0 ${COMPACT_GAP_MM}mm;
            }
            .label-container.compact {
              width: 28mm;
              height: 14mm;
              padding: 0.5mm;
              flex-direction: row;
              align-items: center;
              justify-content: flex-start;
              gap: 0.8mm;
              flex-shrink: 0;
              break-inside: avoid;
            }
            .compact .qr-image { width: 11mm; height: 11mm; flex-shrink: 0; }
            .compact-text {
              flex: 1;
              min-width: 0;
              display: flex;
              flex-direction: column;
              align-items: center;
              justify-content: center;
              overflow: hidden;
            }
            .compact .company-name { font-size: 4pt; white-space: nowrap; max-width: 100%; overflow: hidden; }
            .compact .item-name { font-size: 4pt; max-width: 100%; }
            .compact .item-mrp { font-size: 5pt; }
            .compact .item-sale { font-size: 3.5pt; }
                       .compact .barcode-image { width: 100%; height: 4.5mm; margin: 0.3mm 0; object-fit: fill; }
            .compact .item-barcode { font-size: 3pt; }

            /* Barcode only: text on top, 23 x 5 mm barcode below (~2.5mm free on both sides) */
            .label-container.compact.compact-single {
              flex-direction: column;
              align-items: center;
              justify-content: space-between;
              gap: 0.3mm;
            }
            .compact-single .compact-text { flex: 1 1 auto; width: 100%; }
            .compact-single p { line-height: 1.1; }
            .compact-single .barcode-image { width: 23mm; height: 5mm; margin: 0; flex-shrink: 0; object-fit: fill; }
            ` : ''}`;
