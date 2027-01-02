import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { makeBillUpiQr, qrPayAmount, scanToPayLabel } from "./upiQr";
import { ACTION } from "../enums";
import type { InvoiceData } from "./pdfGenerator";
import { drawWatermark, shouldDrawWatermark } from "../Components/pdfWatermark";
import { printPdf } from "../lib/print/pdfPreviewPrint";
import { splitAddOns, reserveAddOnSpace, nameWithBase, drawAddOnText } from './addOnText';
import { needsImageText, textToImage, NAME_IMG_W, installUnicodeText } from './textToImage';
import { loyaltyBillLine } from './loyaltyBillLine';
import { settleBillTotal, sumExpenses } from './billTotals';
import { resolveVisibleColumns, normalizeExtras, applyColumnLabels, A5_COLUMNS, type ColKey } from '../Pages/utils/invcoiceColumns';

const compressBase64Image = (
    base64: string,
    quality: number = 0.4,
    maxSize: number = 120
): Promise<string> => {
    return new Promise((resolve, reject) => {
        const img = new Image();

        img.onload = () => {
            const canvas = document.createElement("canvas");

            const scale = Math.min(
                1,
                maxSize / Math.max(img.width, img.height)
            );

            canvas.width = img.width * scale;
            canvas.height = img.height * scale;

            const ctx = canvas.getContext("2d");

            if (!ctx) {
                reject("Canvas error");
                return;
            }

            ctx.drawImage(
                img,
                0,
                0,
                canvas.width,
                canvas.height
            );

            resolve(
                canvas.toDataURL(
                    "image/jpeg",
                    quality
                )
            );
        };

        img.onerror = reject;
        img.src = base64;
    });
};
export const generateA5Invoice = async (
    data: InvoiceData,
    isEstimate: boolean = false,
    action: ACTION,
    withDuplicate: boolean = false
) => {
    const doc = new jsPDF({
        orientation: "p",
        unit: "mm",
        format: "a5",
        compress: true
    }); // A5 Size
    installUnicodeText(doc);
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const rightMargin = pageWidth - 10;

    // --- MASTER SWITCHES (Ported from A4) ---
    const safeScheme = (data.gstScheme || "").toUpperCase().trim();
    const safeTaxType = (data.taxType || "").toUpperCase().trim();
    // Keep isEstimate as the parameter, just augment it:
    const isExplicitEstimate = isEstimate || (data as any).isEstimate === true;
    // Tax maths / GST columns: no-GST bills drop tax like an estimate does.
    const resolvedIsEstimate = isExplicitEstimate ||
        (safeScheme !== 'COMPOSITION' && (safeTaxType === 'NONE' || safeTaxType === 'EXEMPT' || safeScheme === 'NONE' || safeScheme === 'EXEMPT'));
      // The document itself (ESTIMATE heading, no QR / bank / terms / signature).
    // An exempt tax mode under a GST scheme is still a real bill, as on A4 (SCRUM-1266) —
    // Sales saves those bills with taxType 'none', and they used to print as ESTIMATE here.
    const printAsEstimate = isExplicitEstimate || safeScheme === 'NONE' || safeScheme === 'EXEMPT';
    const showGstinDetails = !resolvedIsEstimate && safeScheme !== 'UNREGISTERED' && safeScheme !== 'NONE' && safeScheme !== '' && safeTaxType !== 'EXEMPT' && safeTaxType !== 'NONE';
    // Tax math is enabled if Composition OR (Regular + Not Exempt)
    // const isTaxEnabled = !resolvedIsEstimate && safeScheme !== 'UNREGISTERED' && safeScheme !== 'NONE' && safeScheme !== '' && (safeScheme === 'COMPOSITION' || (safeTaxType !== 'EXEMPT' && safeTaxType !== 'NONE'));
    // Inter-state (IGST) vs intra-state (CGST+SGST) — same comparison as A4 (pdfGenerator.ts).
    const safeCompanyState = (data.companyState || '').trim().toLowerCase();
    const safePos = (data.placeOfSupply || '').trim().toLowerCase();
    const isIgst = Boolean(safeCompanyState && safePos && safeCompanyState !== safePos);
    // Discount column: 'percentage' => "10%", otherwise amount (default)
    const isPctDiscount = (data as any).discountDisplayFormat === 'percentage';

    const hasImages = data.items.some(
        (item: any) =>
            item.imageBase64 &&
            typeof item.imageBase64 === "string" &&
            item.imageBase64.startsWith("data:image")
    );
    for (const item of data.items as any[]) {
        if (
            item.imageBase64 &&
            item.imageBase64.startsWith("data:image") &&
            !item.compressedImageBase64
        ) {
            try {
                item.compressedImageBase64 =
                    await compressBase64Image(
                        item.imageBase64,
                        0.4,
                        120
                    );
            } catch (err) {
                console.error("Image compression failed", err);
            }
        }
    }
    // --- QR CODE (same UPI QR as A4): fixed to the unpaid amount; fully paid bill = plain QR ---
    const billQr = printAsEstimate ? null : await makeBillUpiQr({
        upiId: data.upiId,
        payeeName: data.companyName,
        // Old returned bills can carry paise in their due; ask for whole rupees like the printed total
        amount: data.returned
            ? Math.max(0, Math.round(qrPayAmount(data.due, data.finalAmount, data.advance)))
            : qrPayAmount(data.due, data.finalAmount, data.advance),
        billNumber: data.invoice?.number,
    });
    // ================= DRAW PAGE HELPER =================
    // NEW: reusable header + 3-box (Invoice Details/Billed To/Shipped To) block,
    // returns the Y position where the items table should start.
    const drawHeaderAndParties = (isDuplicate: boolean = false): number => {
        // --- 1. HEADER (colour fill removed, wrapped in a border box — same plain style as A4) ---
        // Company address + contact sit under the name (same as A4). The text
        // block is centred between the QR (left) and logo (right), so the box
        // height is worked out from the wrapped address before drawing.
        const nameY = 13;
        const lineH = 3;
        const addrStartY = nameY + 4.5;
        doc.setFont("helvetica", "normal");
        doc.setFontSize(7);
        const headerAddrLines: string[] = data.companyAddress
            ? doc.splitTextToSize(data.companyAddress, pageWidth - 60)
            : [];
        const contactY = addrStartY + (headerAddrLines.length * lineH);
        const hasContact = !!(data.companyContact && String(data.companyContact).trim());
        const gstLineY = contactY + (hasContact ? lineH + 0.5 : 0);
        const estimateY = gstLineY + (showGstinDetails ? lineH + 1.5 : 1.5);
        const textBottomY = printAsEstimate
            ? estimateY + 1.5
            : gstLineY + (showGstinDetails ? lineH : 0) - 1.5;
        const headerHeight = Math.max(showGstinDetails && data.companyGstin ? 26 : 24, textBottomY + 2);

        // Border box around the whole header
        doc.setDrawColor(0, 0, 0);
        doc.rect(5, 2, pageWidth - 10, headerHeight - 2);

        if (isDuplicate) {
            doc.setFontSize(9);
            doc.setFont("helvetica", "bold");
            doc.setTextColor(150, 150, 150);
            doc.text("DUPLICATE", pageWidth / 2, 6, { align: "center" });
        }

        // QR code — left side (same as A4)
        if (billQr) {
            doc.addImage(billQr.image, "PNG", 7, 4, 18, 18, undefined, "FAST");
            doc.setFontSize(6);
            doc.setTextColor("#000000");
            doc.text(scanToPayLabel(billQr.amount, true), 16, 24, { align: "center" });
        }

        // MSME number — top right, above the logo (same placement as A4)
        if (!printAsEstimate) {
            doc.setFontSize(7);
            doc.setFont("helvetica", "normal");
            doc.setTextColor("#000000");
            doc.text(`Msme No : ${data.msmeNumber || ""}`, pageWidth - 7, 6, { align: "right" });
        }

        // Company logo — right side, below MSME number (same as A4)
        if (data.companyLogoBase64) {
            try {
                doc.addImage(data.companyLogoBase64, "JPEG", pageWidth - 25, 8, 18, 14, undefined, "FAST");
            } catch (e) {
                console.error("A5 logo render error", e);
            }
        }

        doc.setTextColor("#000000");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(22);
        doc.text(data.companyName || "Giftinguru.com", pageWidth / 2, nameY, { align: "center" });

        // Company address + contact (moved up from the footer)
        doc.setFont("helvetica", "normal");
        doc.setFontSize(7);
        if (headerAddrLines.length) {
            doc.text(headerAddrLines, pageWidth / 2, addrStartY, { align: "center", lineHeightFactor: 1.2 });
        }
        if (hasContact) {
            doc.text(`Phone : ${data.companyContact}`, pageWidth / 2, contactY, { align: "center" });
        }

        // Use the new showGstinDetails switch here
        if (showGstinDetails) {
            let gstText = safeScheme;

            if (safeScheme === "REGULAR" && data.taxType) {
                const types = new Set(
                    data.items.map((i: any) => String(i.taxType || data.taxType).toLowerCase())
                );
                gstText += ` (${types.size > 1 ? "Mixed" : types.has("inclusive") ? "Inclusive" : "Exclusive"})`;
            }

            doc.setFont("helvetica", "bold");
            doc.text(
                data.companyGstin
                    ? `GSTIN : ${data.companyGstin}   GST Type : ${gstText}`
                    : `GST Type : ${gstText}`,
                pageWidth / 2,
                gstLineY,
                { align: "center" }
            );
            doc.setFont("helvetica", "normal");
        }

        if (printAsEstimate) {
            doc.setFont("helvetica", "bold");
            doc.setFontSize(10);
            doc.setTextColor("#000000");
            doc.text("ESTIMATE", pageWidth / 2, estimateY + 1.5, { align: "center" });
        }

        // --- 2. META INFO ROW ---

        let cursorY = headerHeight + 3;

        doc.setTextColor("#000000");
        doc.setFont("helvetica", "normal");
        doc.setFontSize(8);

        // ================= THREE BOX SECTION =================

        const sectionStartY = cursorY;

        const totalWidth = pageWidth - 10;
        const boxWidth = totalWidth / 3;

        const invoiceX = 7;
        const billX = 7 + boxWidth;
        const shipX = 7 + (boxWidth * 2);

        // Pre-wrap every address FIRST, before drawing anything, so the box
        // height can be sized to fit whatever comes out — a long address (or a
        // long "Place" line, which is itself the shipping address) used to
        // overflow the old fixed 26mm box straight through the border and into
        // the row below, since jsPDF's rect() only draws a border, it doesn't
        // clip text to it.
        const placeLines = doc.splitTextToSize(
            `Place : ${data.shipTo?.address || ""}`,
            boxWidth - 6
        );
        const billAddrLines = doc.splitTextToSize(
            data.billTo?.address || "",
            boxWidth - 8
        );
        const shipAddrLines = doc.splitTextToSize(
            data.shipTo?.address || "",
            boxWidth - 8
        );

        // Bottom Y (relative to sectionStartY) each column's content actually
        // reaches, mirroring the same line-height/offset math the text-drawing
        // code below uses (each wrapped line ≈ 3mm at this font size).
        const invoiceBottom = 14 + (placeLines.length * 3);
        const billBottom = 14 + (billAddrLines.length * 3) + (showGstinDetails && data.billTo?.gstin ? 3.5 : 0);
        const shipBottom = 14 + (shipAddrLines.length * 3) + (showGstinDetails ? 3.5 : 0);

        const sectionHeight = Math.max(26, Math.max(invoiceBottom, billBottom, shipBottom) + 3);

        // boxes
        doc.rect(5, sectionStartY, boxWidth, sectionHeight);
        doc.rect(5 + boxWidth, sectionStartY, boxWidth, sectionHeight);
        doc.rect(5 + (boxWidth * 2), sectionStartY, boxWidth, sectionHeight);

        // headings
        doc.setFont("helvetica", "bold");
        doc.setFontSize(8);

        doc.text("INVOICE DETAILS", 7, sectionStartY + 5);
        doc.text("BILLED TO", 7 + boxWidth, sectionStartY + 5);
        doc.text("SHIPPED TO", 7 + (boxWidth * 2), sectionStartY + 5);

        // content
        doc.setFont("helvetica", "normal");
        doc.setFontSize(7);

        // ===== INVOICE DETAILS =====

        doc.setFont("helvetica", "bold");

        doc.text(
            `Invoice No : ${data.invoice.number || ""}`,
            invoiceX,
            sectionStartY + 8
        );

        doc.text(
            `Date : ${data.invoice.date || ""}`,
            invoiceX,
            sectionStartY + 11
        );

        doc.text(
            placeLines,
            invoiceX,
            sectionStartY + 14
        );


        // ===== BILL TO =====

        let billY = sectionStartY + 10;

        doc.text(
            data.billTo?.name || "",
            billX,
            billY
        );

        billY += 4;

        doc.text(
            billAddrLines,
            billX,
            billY
        );

        billY += (billAddrLines.length * 3);

        doc.text(
            `Phone : ${data.billTo?.phone || ""}`,
            billX,
            billY
        );

        if (showGstinDetails && data.billTo?.gstin) {
            billY += 3.5;

            doc.text(
                `GSTIN : ${data.billTo.gstin}`,
                billX,
                billY
            );
        }

        // ===== SHIP TO =====

        let shipY = sectionStartY + 10;

        doc.text(
            data.shipTo?.name || "",
            shipX,
            shipY
        );

        shipY += 4;

        doc.text(
            shipAddrLines,
            shipX,
            shipY
        );

        shipY += (shipAddrLines.length * 3);

        doc.text(
            `Phone : ${data.shipTo?.phone || ""}`,
            shipX,
            shipY
        );

        if (showGstinDetails) {
            shipY += 3.5;

            doc.text(
                `GSTIN : ${data.shipTo?.gstin ||
                ""
                }`,
                shipX,
                shipY
            );
        }


        return sectionStartY + sectionHeight + 5;
    };

    const drawPage = (isDuplicate: boolean = false) => {
        if (isDuplicate) {
            doc.addPage();
        }

        const tableStartY = drawHeaderAndParties(isDuplicate);

        // ================= PRE-CALCULATE MATH & GRAND TOTAL =================
        let calculatedGrandTotal = 0;
        let allRowsSaved = data.items.length > 0; // every row printed from its saved taxable/tax
        let totalQty = 0;
        let totalTaxable = 0;
        let totalTaxAmt = 0;

        const processedItems = data.items.map((item: any, index: number) => {
            const totalPcs = item.totalPcs || item.quantity || 1;
            const qty = Number(item.quantity) || 0;

            let mrp = Number(item.listPrice) || 0;

            if (mrp === 0) {
                const salesPrice = Number(item.price || item.rate || 0);
                if (salesPrice > 0) {
                    mrp = salesPrice;
                } else if (qty > 0) {
                    mrp = Number(item.amount || 0) / qty;
                }
            }
            let rawPrice = mrp;
            let effectiveTaxRate = resolvedIsEstimate ? 0 : Number(item.gstPercent || item.taxRate || 0);

            if (safeScheme === 'COMPOSITION' || safeScheme === 'NONE') {
                effectiveTaxRate = 0;
            }

            let rowTotal = 0;
            let rowDiscountAmt = 0;

            if (item.amount !== undefined && item.amount !== null && Number(item.amount) > 0) {
                rowTotal = Number(item.amount);
                rowDiscountAmt = (mrp * qty) - rowTotal;
                if (rowDiscountAmt < 0) rowDiscountAmt = 0;
            } else {
                const discAmt = Number(item.discountAmount) || 0;
                rowDiscountAmt = discAmt;
                rowTotal = (mrp * qty) - discAmt;
            }

            // Explicit Discount Priority (A4 logic)
            if (item.discountAmount !== undefined && Number(item.discountAmount) > 0) {
                rowDiscountAmt = Number(item.discountAmount);
            }

            let taxableValue = 0;
            let taxAmt = 0;
            let finalRowTotal = 0;

            // Saved line values (POS sales; catalogue rows mapped in CatalogueBill.tsx).
            // POS lines already carry their share of the bill discount, so recomputing tax from
            // `amount` would print tax and totals that differ from the saved bill.
            const savedTaxable = Number(item.taxableAmount) || 0;
            const savedTax = Number(item.taxAmount) || 0;
            const hasSavedValues = savedTaxable > 0 || savedTax > 0;

            if (resolvedIsEstimate || !hasSavedValues) allRowsSaved = false;

            if (!resolvedIsEstimate && hasSavedValues) {
                taxableValue = savedTaxable;
                finalRowTotal = savedTaxable + savedTax;
                // Composition / no-GST bills: no tax column, the row keeps its saved amount
                taxAmt = (safeScheme === 'NONE' || safeScheme === 'COMPOSITION') ? 0 : savedTax;
            } else if (resolvedIsEstimate) {
                finalRowTotal = rowTotal;
                taxableValue = rowTotal;
                taxAmt = 0;
            } else if (safeScheme === 'NONE' || safeScheme === 'COMPOSITION') {
                finalRowTotal = rowTotal;
                taxableValue = rowTotal;
                taxAmt = 0;
            } else {
                if (safeTaxType === 'EXCLUSIVE') {
                    taxableValue = rowTotal;
                    taxAmt = taxableValue * (effectiveTaxRate / 100);
                    finalRowTotal = taxableValue + taxAmt;
                } else {
                    // INCLUSIVE
                    finalRowTotal = rowTotal;
                    taxableValue = finalRowTotal / (1 + (effectiveTaxRate / 100));
                    taxAmt = finalRowTotal - taxableValue;
                }
            }

            // Sale rate BEFORE bill discount. Catalogue rows are skipped: their taxableAmount
            // has no bill discount in it, and their `amount` includes tax.
            const grossLine = Number(item.finalPrice || item.amount || item.total || 0);
            const netUnitRate = qty > 0 ? taxableValue / qty : 0;
            // Catalogue rows me `amount` tax samet hota hai, isliye wahan listPrice
            const enteredLine = (data as any).isCatalogue === true ? Number(item.listPrice || 0) * qty : grossLine;
            const saleUnitRate = qty > 0 && enteredLine > 0 ? enteredLine / qty : netUnitRate;

            totalQty += qty;
            totalTaxable += taxableValue;
            totalTaxAmt += taxAmt;
            calculatedGrandTotal += finalRowTotal;

            const grossAmt = rawPrice * qty;
            const discountPct = item.discountPercent !== undefined && item.discountPercent !== null
                ? Number(item.discountPercent)
                : (grossAmt > 0 ? (rowDiscountAmt / grossAmt) * 100 : 0);

            const { addOnPdfText } = splitAddOns(item);
            const baseName = nameWithBase(item, qty > 0 ? rowTotal / qty : 0);

            return {
                sno: item.sno || (index + 1).toString(),
                name: baseName,
                addOnText: addOnPdfText,
                totalPcs,
                unit: item.unit || "pcs",
                qty,
                rawPrice,
                saleUnitRate,
                effectiveTaxRate,
                taxAmt,
                taxableValue,
                discountAmt: rowDiscountAmt,
                discountPct,
                finalRowTotal,
                itemPoints: Number(item.itemPoints) || 0,
                imageBase64: item.imageBase64
            };
        });

        const nameImgs = processedItems.map(p => {
            const t = `${p.name} (${p.totalPcs} ${p.unit})`;
            return needsImageText(t) ? textToImage(t, NAME_IMG_W, 8, true) : null;
        });

        // --- Column manager: which columns this customer wants ---
        const cols: ColKey[] = resolveVisibleColumns(data.pdfColumns, {
            showTaxColumns: !resolvedIsEstimate,
            showImages: hasImages,
            hasZeroMrp: data.items.some((i: any) => !Number(i.listPrice)),
            allowed: A5_COLUMNS,
        });
        const nameCol = cols.indexOf('name');
        const imageCol = cols.indexOf('image');
        const fmt2 = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const headLabel = applyColumnLabels({
            sno: 'S. No.', image: 'Image', name: 'Product', qty: 'Qty.', price: 'Price',
            salePrice: 'Sale Price', discount: 'Discount',
            taxRate: isIgst ? 'IGST (%)' : 'GST (%)', taxAmt: isIgst ? 'IGST Amt' : 'GST Amt',
            amount: 'Amount',
        }, data.pdfColumnLabels, data.items.some((i: any) => !Number(i.listPrice)));
        // const columnStyles: Record<number, any> = {};
        // cols.forEach((k, i) => {
        //     if (k === 'sno') columnStyles[i] = { cellWidth: 11 };
        //     if (k === 'image') columnStyles[i] = { cellWidth: 14, halign: 'center' };
        //     if (k === 'name') columnStyles[i] = { halign: 'left', cellWidth: 'auto', minCellWidth: hasImages ? 36 : 42 };
        // });

        // GRAND TOTAL is the bill's saved total — not reduced by the advance (that's the
        // balance due, shown by the QR). Recomputed only for estimates or when no total was saved.
        const { total: finalTotalAmountToPrint } = settleBillTotal({
            linesTotal: calculatedGrandTotal,
            expensesTotal: sumExpenses(data.expenses, data.extraExpenseAmount),
            billDiscount: Number(data.billDiscount) || 0,
            savedTotal: isExplicitEstimate ? 0 : Number(data.finalAmount) || 0,
            recompute: isExplicitEstimate,
            // catalogue orders take the discount off after tax, never inside the lines
            discountInLinesByDefault: allRowsSaved && (data as any).isCatalogue !== true,
            roundSaved: !!data.returned,
        });

        // Item points earned on this bill (lines already reflect returns). Never on a real estimate.
        const billPointsTotal = (isExplicitEstimate || !normalizeExtras(data.pdfExtras).pointsTotal)
            ? 0
            : processedItems.reduce((s, p) => s + (Math.round(Number(p.itemPoints)) || 0), 0);
        const footSpan = cols.length - 1;
        // Loyalty line (same text as before) now sits in the table as a thin row too
        const loyaltyFootText = (isExplicitEstimate || !normalizeExtras(data.pdfExtras).loyalty)
            ? ''
            : loyaltyBillLine(data.loyalty);
        const thinRowStyles = {
            halign: "left",
            textColor: [0, 0, 0],
            fontSize: 7,
            lineWidth: 0.2,
            lineColor: [0, 0, 0],
            minCellHeight: 5,
            cellPadding: { top: 1, bottom: 1, left: 2, right: 2 }
        };
        const pointsFootRow: any[] = [
            ...(billPointsTotal > 0
                ? [[{
                    content: `Total Points Earned : ${billPointsTotal}`,
                    colSpan: footSpan + 1,
                    styles: { ...thinRowStyles, fontStyle: "bold" }
                }]]
                : []),
            ...(loyaltyFootText
                ? [[{
                    content: loyaltyFootText,
                    colSpan: footSpan + 1,
                    styles: { ...thinRowStyles, fontStyle: "normal" }
                }]]
                : []),
        ];
        const bodyRows: string[][] = processedItems.map((item, i) => {
            const cells: Record<string, any> = {
                sno: item.sno,
                image: "",
                name: nameImgs[i] ? "" : `${item.name} (${item.totalPcs} ${item.unit})`,
                qty: item.qty,
                price: item.rawPrice.toFixed(2),
                salePrice: item.saleUnitRate.toFixed(2),
                discount: isPctDiscount ? `${Number(item.discountPct.toFixed(2))}%` : fmt2(item.discountAmt / (item.qty || 1)),
                taxRate: `${item.effectiveTaxRate}%`,
                taxAmt: fmt2(item.taxAmt),
                amount: fmt2(item.finalRowTotal),
            };
            return cols.map(k => String(cells[k] ?? ""));
        });

        const textW = (text: string, size: number, style: 'normal' | 'bold' = 'normal') => {
            doc.setFont('helvetica', style);
            doc.setFontSize(size);
            return doc.getTextWidth(text);
        };
        const hasAnyAddOn = processedItems.some(p => p.addOnText);
        const availableW = pageWidth - 10;

        const needW = cols.map((k, i) => {
            if (k === 'image') return 14;

            // header words wrap ho sakte hain, par ek word beech se na toote
            const headW = Math.max(...String(headLabel[k]).split(/\s+/).map(w => textW(w, 8)));
            const bodyW = Math.max(0, ...bodyRows.map(r => textW(r[i], 8)));
            let w = Math.max(headW, bodyW) + 3.5;

            if (k === 'name') {
                const imgW = Math.max(0, ...nameImgs.map(img => (img ? img.widthMm + 2 : 0)));
                w = Math.max(w, imgW, hasAnyAddOn ? 30 : 24);
            }
            // last column mein Grand Total (10pt bold) bhi fit hona chahiye
            if (i === cols.length - 1) {
                w = Math.max(w, textW(fmt2(finalTotalAmountToPrint), 10, 'bold') + 4);
            }
            return w;
        });

        const totalNeed = needW.reduce((s, w) => s + w, 0);
        let colWidths: number[];

        if (totalNeed <= availableW) {
            // bachi hui jagah sab flexible columns mein barabar baanto
            const isFlex = (k: ColKey) => k !== 'sno' && k !== 'image';
            const extra = (availableW - totalNeed) / (cols.filter(isFlex).length || 1);
            colWidths = needW.map((w, i) => (isFlex(cols[i]) ? w + extra : w));
        } else {
            // jagah kam hai: pehle item name wrap hoga
            const othersW = totalNeed - needW[nameCol];
            const nameW = Math.max(24, availableW - othersW);
            const scale = Math.min(1, (availableW - nameW) / othersW);
            colWidths = needW.map((w, i) => (i === nameCol ? nameW : w * scale));
        }

        const columnStyles: Record<number, any> = {};
        cols.forEach((k, i) => {
            columnStyles[i] = {
                cellWidth: colWidths[i],
                ...(k === 'name' ? { halign: 'left' } : {}),
                ...(k === 'image' ? { halign: 'center' } : {}),
            };
        });

        // ================= ITEMS TABLE =================
        autoTable(doc, {
            startY: tableStartY,
            margin: { left: 5, right: 5, top: tableStartY },
            tableWidth: 'auto',
            rowPageBreak: 'avoid',
            theme: 'plain',
            // NEW: autoTable jab khud naya page banaye, header+parties dobara draw karo
            didDrawPage: (hookData: any) => {
                if (hookData.pageNumber > 1) {
                    drawHeaderAndParties(isDuplicate);
                }
            },
            headStyles: {
                fillColor: false,
                textColor: [0, 0, 0],
                lineColor: [0, 0, 0],
                lineWidth: 0.2,
                halign: 'center',
                valign: 'middle',
                fontSize: 8,
                fontStyle: 'normal',
                cellPadding: 1.5
            },
            bodyStyles: {
                fillColor: false,
                lineColor: [0, 0, 0],
                lineWidth: 0.2,
                textColor: [0, 0, 0],
                fontSize: 8,
                cellPadding: 1.5,
                halign: 'center',
                valign: 'middle',
                minCellHeight: hasImages ? 18 : 10
            },
            columnStyles,
            head: [cols.map(k => headLabel[k])],
            body: bodyRows,

            foot: [[
                {
                    content: "GRAND TOTAL",
                    colSpan: footSpan,
                    styles: {
                        halign: "right",
                        fontStyle: "bold",
                        textColor: [0, 0, 0],
                        fontSize: 10,
                        lineWidth: 0.2,
                        lineColor: [0, 0, 0]
                    }
                },
                {
                    content: finalTotalAmountToPrint.toLocaleString("en-IN", {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2
                    }),
                    styles: {
                        halign: "right",
                        fontStyle: "bold",
                        fontSize: 10,
                        textColor: [0, 0, 0],
                        lineWidth: 0.2,
                        lineColor: [0, 0, 0]
                    }
                }
            ], ...pointsFootRow],

            showFoot: "lastPage",

            footStyles: {
                fillColor: false,
                lineWidth: 0.2,
                lineColor: [0, 0, 0],
                minCellHeight: 8
            },

            didParseCell: (h: any) => {
                if (h.section === "body" && h.column.index === nameCol && nameImgs[h.row.index]) {
                    const img = nameImgs[h.row.index]!;
                    h.cell.styles.minCellWidth = img.widthMm + 2;
                    h.cell.styles.minCellHeight = Math.max(h.cell.styles.minCellHeight || 0, img.heightMm + 3);
                }
                reserveAddOnSpace(h, nameCol, processedItems.map(p => p.addOnText), hasImages ? 24 : 30);
            },

            didDrawCell: (hookData) => {
                if (hookData.section === "body" && hookData.column.index === nameCol) {
                    const img = nameImgs[hookData.row.index];
                    if (img) {
                        const hasAddOn = !!processedItems[hookData.row.index]?.addOnText;
                        const imgY = hasAddOn
                            ? hookData.cell.y + 1.5
                            : hookData.cell.y + (hookData.cell.height - img.heightMm) / 2;
                        doc.addImage(img.dataUrl, "PNG", hookData.cell.x + 1, imgY, img.widthMm, img.heightMm);
                    }
                }
                drawAddOnText(doc, hookData, nameCol, processedItems.map(p => p.addOnText));
                if (imageCol < 0) return;

                if (hookData.section === "body" && hookData.column.index === imageCol) {
                    const item = processedItems[hookData.row.index];

                    if (item?.imageBase64 && item.imageBase64.startsWith("data:image")) {
                        try {
                            const imgSize = 14;
                            const x = hookData.cell.x + (hookData.cell.width - imgSize) / 2;
                            const y = hookData.cell.y + (hookData.cell.height - imgSize) / 2;
                            const imageToUse =
                                (item as any).compressedImageBase64 ||
                                item.imageBase64;

                            doc.addImage(
                                imageToUse,
                                "JPEG",
                                x,
                                y,
                                imgSize,
                                imgSize,
                                undefined,
                                "FAST"
                            );
                        } catch (e) {
                            console.error("A5 image render error", e);
                        }
                    }
                }
            },
        });

        // @ts-ignore
        // @ts-ignore
        let finalY = (doc as any).lastAutoTable.finalY + 6;

        // Guard: GST table + Bank table dono ke liye jagah check karo
        if (!printAsEstimate) {
            const gstBankBlockHeight = 26;
            if (finalY + gstBankBlockHeight > pageHeight - 42) {
                doc.addPage();
                finalY = 20;
            }
        }

        let gstTableBottomY = finalY;
        // --- 4. TAX BREAKDOWN TABLE (BEFORE PAYMENT INFO) ---
        if (!resolvedIsEstimate && showGstinDetails) {
            const taxBreakdownData: Record<string, { taxable: number, cgst: number, sgst: number, igst: number }> = {};

            processedItems.forEach(item => {
                if (item.effectiveTaxRate > 0) {
                    const rateKey = item.effectiveTaxRate.toString();
                    if (!taxBreakdownData[rateKey]) {
                        taxBreakdownData[rateKey] = { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
                    }
                    taxBreakdownData[rateKey].taxable += item.taxableValue;
                    if (isIgst) {
                        taxBreakdownData[rateKey].igst += item.taxAmt;
                    } else {
                        taxBreakdownData[rateKey].cgst += (item.taxAmt / 2);
                        taxBreakdownData[rateKey].sgst += (item.taxAmt / 2);
                    }
                }
            });

            if (Object.keys(taxBreakdownData).length > 0) {

                const fmt = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

                autoTable(doc, {
                    startY: finalY,
                    margin: { left: 5 },
                    head: isIgst
                        ? [["Tax Rate", "Taxable Amt.", "IGST", "Total Tax"]]
                        : [["Tax Rate", "Taxable Amt.", "CGST", "SGST", "Total Tax"]],
                    body: isIgst
                        ? [
                            ...Object.keys(taxBreakdownData).map(rate => {
                                const d = taxBreakdownData[rate];
                                return [`${rate}%`, fmt(d.taxable), fmt(d.igst), fmt(d.igst)];
                            }),
                            ["TOTAL", fmt(totalTaxable), fmt(totalTaxAmt), fmt(totalTaxAmt)]
                        ]
                        : [
                            ...Object.keys(taxBreakdownData).map(rate => {
                                const d = taxBreakdownData[rate];
                                return [`${rate}%`, fmt(d.taxable), fmt(d.cgst), fmt(d.sgst), fmt(d.cgst + d.sgst)];
                            }),
                            ["TOTAL", fmt(totalTaxable), fmt(totalTaxAmt / 2), fmt(totalTaxAmt / 2), fmt(totalTaxAmt)]
                        ],
                    theme: 'grid',
                    pageBreak: 'avoid',
                    rowPageBreak: 'avoid',
                    styles: {
                        fontSize: 6,
                        cellPadding: 1,
                        textColor: [0, 0, 0],
                        lineColor: [0, 0, 0],
                        lineWidth: 0.1,
                        halign: 'right',
                        valign: 'middle',
                        minCellHeight: 4,
                        fillColor: false
                    },
                    headStyles: {
                        fillColor: false,
                        textColor: [0, 0, 0],
                        fontStyle: 'bold',
                        lineWidth: 0.1,
                        lineColor: [0, 0, 0],
                        halign: 'right'
                    },
                    columnStyles: {
                        0: { halign: 'left', cellWidth: 15 }
                    },
                    tableWidth: (pageWidth - 10) / 2
                });

                // @ts-ignore
                gstTableBottomY = (doc as any).lastAutoTable.finalY;
            }
        }
        // ===== SMART SPACE CALCULATION =====

        const footerHeight = 12;

        // --- 4. BANK DETAIL ---
        if (!printAsEstimate) {

            const paymentX = (pageWidth / 2) + 4;

            const bd: any = data.bankDetails || {};
            const ifscValue = bd.ifscCode || bd.ifsc || bd.ifsc_code || bd.IFSC || "";

            autoTable(doc, {
                startY: finalY,
                margin: { left: paymentX },
                tableWidth: 62,
                pageBreak: 'avoid',
                rowPageBreak: 'avoid',
                theme: "grid",

                head: [[{ content: "BANK DETAIL", colSpan: 2, styles: { halign: "center", fontStyle: "bold" } }]],

                body: [
                    [
                        `Bank : ${bd.bankName || ""}`,
                        `A/C No : ${bd.accountNumber || ""}`
                    ],
                    [
                        { content: `IFSC : ${ifscValue}`, colSpan: 2, styles: { halign: "left" } }
                    ]
                ],
                styles: {
                    fontSize: 6,
                    cellPadding: 1,
                    lineWidth: 0.1,
                    textColor: [0, 0, 0],
                    lineColor: [0, 0, 0],
                    minCellHeight: 4,
                    fillColor: false
                },

                headStyles: {
                    fillColor: false,
                    textColor: [0, 0, 0],
                    fontSize: 6,
                    fontStyle: 'bold'
                },

                columnStyles: {
                    0: { cellWidth: 26, halign: "left" },
                    1: { cellWidth: 36, halign: "left" }
                }
            });

            const paymentTableBottomY =
                (doc as any).lastAutoTable.finalY;

            finalY =
                Math.max(
                    gstTableBottomY,
                    paymentTableBottomY
                ) + 4;
        }

        // // --- LOYALTY POINTS --- every bill except a real estimate, same as A4 / thermal
        // const loyaltyLine = isExplicitEstimate ? '' : loyaltyBillLine(data.loyalty);
        // if (loyaltyLine) {
        //     doc.setFontSize(7);
        //     doc.setFont("helvetica", "normal");
        //     doc.setTextColor(0, 0, 0);
        //     const loyaltyLines = doc.splitTextToSize(loyaltyLine, pageWidth - 10);
        //     doc.text(loyaltyLines, 5, finalY);
        //     finalY += 4 + (loyaltyLines.length - 1) * 3;
        // }

        // --- 5 & 6. TERMS & CONDITIONS (left) + AUTHORISED SIGNATURE (right) — side by side ---
        if (!printAsEstimate) {

            const footerY = pageHeight - footerHeight;

            const termsImg = data.terms && needsImageText(data.terms)
                ? textToImage(data.terms, pageWidth - 45, 8)
                : null;

            const splitTerms = termsImg ? [] : doc.splitTextToSize(
                data.terms || "",
                pageWidth - 45
            );

            const termsBlockHeight = termsImg
                ? 10 + termsImg.heightMm
                : 10 + (splitTerms.length * 3.5);
            const signBlockHeight = 18; // space needed for signature image + label

            const blockHeight = Math.max(termsBlockHeight, signBlockHeight);
            const desiredBlockTopY = footerY - blockHeight - 4;

            if (desiredBlockTopY > finalY) {
                finalY = desiredBlockTopY;
            }

            if (finalY + blockHeight > footerY - 4) {
                doc.addPage();
                finalY = 20;
            }

            const blockTopY = finalY + 4;

            // Terms & Conditions — left side
            doc.setFontSize(11);
            doc.setTextColor(0, 0, 0);
            doc.text("Terms & Conditions", 5, blockTopY);

            doc.setFontSize(8);
            doc.setTextColor(80, 80, 80);
            if (termsImg) {
                doc.addImage(termsImg.dataUrl, "PNG", 5, blockTopY + 4.5, termsImg.widthMm, termsImg.heightMm);
            } else {
                doc.text(splitTerms, 5, blockTopY + 6);
            }

            // Authorised Signature — right end, terms block gets full left-half width
            const signImageY = footerY - 14;
            const signTextY = footerY - 4;

            if (data.signatureBase64) {
                doc.addImage(data.signatureBase64, "JPEG", rightMargin - 28, signImageY, 28, 10, undefined, "FAST");
            }

            doc.setFontSize(9);
            doc.setTextColor(0, 0, 0);
            doc.text("Authorised Sign", rightMargin, signTextY, { align: "right" });

            finalY = footerY - 4;
        }

        // --- 7. FOOTER (colour fill removed — same plain style as A4) ---
        const footerY = pageHeight - footerHeight;

        doc.setDrawColor(200, 200, 200);
        doc.line(5, footerY, rightMargin, footerY);

        // Company address + contact now print in the header (same as A4).

        // ===== BRANDING =====
        const pbText = "Powered by ";
        const linkText = "SELLAR.IN";

        doc.setFontSize(8);
        doc.setFont("helvetica", "bold");

        const pbWidth = doc.getTextWidth(pbText);
        const linkWidth = doc.getTextWidth(linkText);

        let brandingX = rightMargin - (pbWidth + linkWidth);

        doc.setTextColor(0, 0, 0);
        doc.text(pbText, brandingX, footerY + 5);
        brandingX += pbWidth;

        doc.setTextColor(0, 102, 204);
        doc.text(linkText, brandingX, footerY + 5);

        doc.setDrawColor(0, 102, 204);
        doc.line(brandingX, footerY + 5.5, brandingX + linkWidth, footerY + 5.5);

        doc.link(brandingX, footerY + 2, linkWidth, 4, { url: "https://www.sellar.in" });

        // ===== MADE WITH LOVE =====
        doc.setFont("helvetica", "normal");
        doc.setFontSize(7);
        doc.setTextColor(0, 0, 0);
        doc.text("Made with love for a dukandar, by a dukandar", rightMargin, footerY + 8.5, { align: "right" });

    }; // end drawPage

    // ================= RENDER PAGES =================
       drawPage(false);
    if (withDuplicate) {
        drawPage(true);
        if ((data as any).enableTriplicate) {
            drawPage(true);
        }
    }

    if (shouldDrawWatermark((data as any).enableWatermark)) {
        const totalPages = (doc as any).getNumberOfPages();
        for (let i = 1; i <= totalPages; i++) {
            doc.setPage(i);
            drawWatermark(doc, pageWidth, pageHeight, "SELLAR.IN", { fontSize: 50, centerYOffset: 6 });
        }
    }

    // --- PRINT / DOWNLOAD / BLOB ---
    if (action === ACTION.PRINT) {
        printPdf(doc, { fileName: `Invoice_${data.invoice.number}.pdf`, title: `Bill ${data.invoice.number}` });
    } else if (action === ACTION.BLOB) {
        return doc.output("blob");
    } else {
        doc.save(`Invoice_${data.invoice.number}.pdf`);
    }
};