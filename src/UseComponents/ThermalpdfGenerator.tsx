import jsPDF from 'jspdf';
import { ACTION } from '../enums';
import type { InvoiceData } from './pdfGenerator';
import { drawWatermark, shouldDrawWatermark } from '../Components/pdfWatermark';
import { printPdf } from '../lib/print/pdfPreviewPrint';
import { splitAddOns, nameWithBase } from './addOnText';
import { needsImageText, textToImage, installUnicodeText } from './textToImage';
import { loyaltyBillLine } from './loyaltyBillLine';
import { makeBillUpiQr, qrPayAmount, scanToPayLabel } from './upiQr';
import { settleBillTotal, sumExpenses } from './billTotals';
import { resolveThermalColumns, normalizeExtras, normalizeLabels, type ColKey } from '../Pages/utils/invcoiceColumns';
import { isDirectPrintEnabled } from '../lib/thermalPrinter/bluetoothPrinter';
import { printThermalDirect } from '../lib/thermalPrinter/printDirect';

/** Units that need no label next to the quantity on the KOT. */
const PLAIN_UNIT = /^(pcs?|nos?|pieces?|units?|n\/a)?$/i;
/** Space (mm) between two items on the KOT, so the kitchen can tell them apart. */
const KOT_ITEM_GAP = 5.5;
/**
 * Blank paper (mm) between the "cut here" line and the KOT heading. Tearing
 * by hand wanders a few mm, so this keeps the tear clear of any text. The
 * same gap sits above the line: the bill page's empty bottom in a normal
 * print, and the feed between pages over Bluetooth (bluetoothPrinter.ts).
 */
const KOT_TEAR_GAP = 12;

/**
 * KOT (Kitchen Order Ticket): what the kitchen needs to cook. Items, quantity,
 * add-ons and the bill's note, no prices. Drawn on its own page after the
 * bill, so a printer with an auto-cutter can cut between the two. Without
 * one (cutLine), it starts with a "cut here" line to tear along.
 * With draw = false nothing is drawn: it only returns where the slip would
 * end, so the page can be made exactly that tall.
 */
const drawKot = (doc: jsPDF, data: InvoiceData, paperWidth: number, startY: number, draw: boolean, cutLine: boolean): number => {
    const margin = 2;
    const right = paperWidth - margin;
    const contentWidth = paperWidth - margin * 2;
    const center = paperWidth / 2;
    const lineStep = (pt: number) => pt * 0.3528 * 1.3;
    const text = (...args: Parameters<jsPDF['text']>) => { if (draw) doc.text(...args); };
    const dashed = (y: number, from = margin, to = right) => {
        if (!draw) return;
        doc.setLineWidth(0.1);
        (doc as any).setLineDash([1, 1], 0);
        doc.line(from, y, to, y);
        (doc as any).setLineDash([]);
    };
    doc.setLineHeightFactor(1.3);

    const items = data.items.map((item) => {
        const qty = Number(item.quantity) || 0;
        const unit = String(item.unit || '').trim();
        const { baseName, addOnList } = splitAddOns(item);
        return {
            name: baseName,
            qtyText: PLAIN_UNIT.test(unit) ? String(qty) : `${qty} ${unit}`,
            qty,
            plainUnit: PLAIN_UNIT.test(unit),
            addOns: addOnList.map(a => a.name),
        };
    });

    let y = startY + 3;

    if (cutLine) {
        // Line to tear the bill off along, with blank paper below it
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6);
        const cutLabel = 'cut here';
        const cutHalf = doc.getTextWidth(cutLabel) / 2 + 1.5;
        dashed(y, margin, center - cutHalf);
        text(cutLabel, center, y + 0.8, { align: 'center' });
        dashed(y, center + cutHalf, right);
        y += KOT_TEAR_GAP;
    }
    y += 5; // baseline of the 14pt heading

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    text('KOT', center, y, { align: 'center' });
    y += 4.5;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    text('Kitchen Order Ticket', center, y, { align: 'center' });
    y += 2;
    dashed(y);
    y += 4.5;

    // Bill number and time
    doc.setFontSize(8);
    doc.setFont('helvetica', 'bold');
    const billText = `Bill No: ${data.invoice.number}`;
    text(billText, margin, y);
    const billWidth = doc.getTextWidth(billText);
    doc.setFont('helvetica', 'normal');
    const dateText = data.invoice.date || '';
    if (dateText) {
        if (billWidth + doc.getTextWidth(dateText) + 2 > contentWidth) y += lineStep(8) + 0.5;
        text(dateText, right, y, { align: 'right' });
    }
    y += lineStep(8) + 0.5;

    if (data.billTo?.name && data.billTo.name !== 'Cash Customer') {
        const customerLines = doc.splitTextToSize(`Customer: ${data.billTo.name}`, contentWidth);
        text(customerLines, margin, y);
        y += customerLines.length * (lineStep(8) + 0.5);
    }

    y -= 1.5;
    dashed(y);
    y += 4;

    // Item rows: big, bold text so the kitchen can read it at a glance
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    const qtyWidth = Math.max(doc.getTextWidth('Qty'), ...items.map(i => doc.getTextWidth(i.qtyText)));
    const nameWidth = contentWidth - qtyWidth - 3;

    doc.setFontSize(8);
    text('Item', margin, y);
    text('Qty', right, y, { align: 'right' });
    y += 1.8;
    dashed(y);
    y += 6;

    items.forEach((item) => {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10);
        text(item.qtyText, right, y, { align: 'right' });

        const nameImg = needsImageText(item.name) ? textToImage(item.name, nameWidth, 10) : null;
        if (nameImg) {
            const imgTop = y - 3.2;
            if (draw) doc.addImage(nameImg.dataUrl, 'PNG', margin, imgTop, nameWidth, nameImg.heightMm);
            y = Math.max(y + lineStep(10), imgTop + nameImg.heightMm + 3.2);
        } else {
            const nameLines = doc.splitTextToSize(item.name, nameWidth);
            text(nameLines, margin, y);
            y += nameLines.length * lineStep(10);
        }

        if (item.addOns.length > 0) {
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(8);
            const addOnLines = item.addOns.flatMap(a => doc.splitTextToSize(`+ ${a}`, nameWidth - 2));
            text(addOnLines, margin + 2, y - 0.5);
            y += addOnLines.length * lineStep(8);
        }
        y += KOT_ITEM_GAP;
    });

    y -= KOT_ITEM_GAP - 0.5;
    dashed(y);
    y += 4;

    // Count: total quantity only when every line is counted in pieces
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    text(`Items: ${items.length}`, margin, y);
    if (items.every(i => i.plainUnit)) {
        const totalQty = items.reduce((s, i) => s + i.qty, 0);
        text(`Total Qty: ${Number(totalQty.toFixed(3))}`, right, y, { align: 'right' });
    }
    y += lineStep(8) + 1;

    if (data.narration?.trim()) {
        y += 1;
        text('Note:', margin, y);
        y += lineStep(8);
        doc.setFont('helvetica', 'normal');
        const noteLines = doc.splitTextToSize(data.narration.trim(), contentWidth);
        text(noteLines, margin, y);
        y += noteLines.length * lineStep(8);
    }

    return y;
};

export const generateThermalReceipt = async (
    data: InvoiceData,
    action: ACTION.DOWNLOAD | ACTION.PRINT | ACTION.BLOB,
    paperWidthMm: 58 | 80 = 58,
    withDuplicate: boolean = false
): Promise<Blob | void> => {
    // 58mm (2-inch) or 80mm (3-inch) thermal paper — all column positions
    // below are derived from contentWidth so both sizes share one layout.
    const paperWidth = paperWidthMm;
    const margin = 2;
    const contentWidth = paperWidth - margin * 2;

    // x-positions used by the totals labels ("Sub Total :", taxes...), unchanged
    const colPrice = margin + contentWidth * 0.759;
    const colAmount = paperWidth - margin;
    const colTotalLabel = margin + contentWidth * 0.704;
    const charsPerLine = contentWidth * (18 / 54);

    // --- 1. PRE-CALCULATE DATA & HEIGHT ---
    const isEstimate = (data as any).isEstimate === true;
    const extras = normalizeExtras(data.pdfExtras);

    // --- Column manager: which columns this customer wants on the receipt ---
    const hasZeroMrp = data.items.some(i => !Number((i as any).mrp || i.listPrice || 0));
    // 2-inch: Items + Qty + Amount + 1 optional. 3-inch: up to 2 optional.
    const cols = resolveThermalColumns(data.thermalColumns, { paperWidth, hasZeroMrp });
    const numCols = cols.filter(k => k !== 'name');
    const showPct = data.discountDisplayFormat === 'percentage';
    // 3-inch with two optional columns: narrower columns so the item name still has room
    // Right-edge x-position of each number column, laid out from the right side.
    const COL_W: Record<string, number> = numCols.length >= 4
        ? { qty: 0.10, price: 0.17, salePrice: 0.17, discount: 0.15, amount: 0.20 }
        : { qty: 0.14, price: 0.203, salePrice: 0.203, discount: 0.18, amount: 0.241 };
    const colX: Record<string, number> = {};
    let edge = 1;
    for (let i = numCols.length - 1; i >= 0; i--) {
        colX[numCols[i]] = margin + contentWidth * edge;
        edge -= COL_W[numCols[i]];
    }
    // The item name gets whatever width is left on the left
    const nameWrapWidth = contentWidth * (edge + 0.028);

    // Tax Logic calculations
    const safeScheme = (data.gstScheme && data.gstScheme.trim() !== '') ? data.gstScheme.toUpperCase() : 'NONE';
    const safeTaxType = (data.taxType && data.taxType.trim() !== '') ? data.taxType.toUpperCase() : 'EXCLUSIVE';

    // Master Switches (Matching the A4 Bill)
    const isComposition = safeScheme === 'COMPOSITION';
    const showGstinDetails = !isEstimate && safeScheme !== 'NONE' && safeTaxType !== 'EXEMPT' && safeTaxType !== 'NONE';
    const showTaxDetails = !isEstimate && safeScheme !== 'NONE' && (safeScheme === 'COMPOSITION' || (safeTaxType !== 'EXEMPT' && safeTaxType !== 'NONE'));
    // Inter-state (IGST) vs intra-state (CGST+SGST) — same comparison as A4 (pdfGenerator.ts).
    const safeCompanyState = (data.companyState || '').trim().toLowerCase();
    const safePos = (data.placeOfSupply || '').trim().toLowerCase();
    const isIgst = Boolean(safeCompanyState && safePos && safeCompanyState !== safePos);

    let totalTaxAmt = 0;
    let grossTotal = 0;
    let taxedGrossTotal = 0; // row amounts with tax kept, only to compare with the saved total
    let allRowsSaved = data.items.length > 0;
    const taxBreakdown: Record<string, { taxable: number; cgst: number; sgst: number; igst: number }> = {};

    // Estimate item height requirements
    let itemsAreaHeight = 0;

    const processedItems = data.items.map((item) => {
        const qty = Number(item.quantity) || 0;

        // 1. TRUST EXACT DB SCHEMA
        let mrp = Number((item as any).mrp || item.listPrice || 0);
        let finalAmount = Number((item as any).finalPrice || item.amount || (item as any).total || 0);
        let taxAmt = Number((item as any).taxAmount || 0);
        let taxableAmt = Number((item as any).taxableAmount || (item as any).subtotal || 0);

        // Saved lines: the row amount is taxable + tax, same rule as A4 (pdfGenerator.ts).
        // finalPrice / amount are from before the bill discount, so they don't add up to the saved total.
        const hasSavedValues = taxableAmt > 0 || taxAmt > 0;
        if (hasSavedValues) {
            finalAmount = taxableAmt + taxAmt;
        } else if (!taxableAmt && finalAmount > 0) {
            // Safety fallback if taxableAmount is missing (older bills)
            taxableAmt = finalAmount - taxAmt;
        }
        if (!hasSavedValues) allRowsSaved = false;
        taxedGrossTotal += finalAmount;

        // Fallback for discount
        let discountAmt = Number(item.discountAmount || (item as any).manualDiscount || (item as any).discount || 0);
        if (discountAmt === 0 && mrp > 0 && taxableAmt > 0) {
            discountAmt = (mrp * qty) - taxableAmt;
        }
        // Add-ons are extra charges, not part of the item's own price: compare the MRP with the base price only
        const addOnPerUnit = splitAddOns(item).addOnList.reduce((s: number, a: any) => s + (Number(a.price) || 0), 0);
        if (addOnPerUnit > 0 && mrp > 0 && qty > 0) {
            discountAmt = Math.max(0, (mrp - (taxableAmt / qty - addOnPerUnit)) * qty);
        }

        // --- FIX FOR NEGATIVE DISCOUNT (MARKUP) ---
        if (discountAmt < 0) {
            discountAmt = 0;
            mrp = qty > 0 ? (taxableAmt / qty) : taxableAmt;
        }

        // 2. Tax Formatting
        let taxRate = Number(item.taxRate || item.gstPercent || (item as any).tax || 0);

        // Zero out taxes for Exempt/None/Estimate
        if (!showTaxDetails) {
            taxRate = 0;
            // Same as A4: an inclusive line keeps its full price, an exclusive line drops its tax
            const rowTaxType = String((item as any).taxType || safeTaxType).toUpperCase();
            finalAmount = rowTaxType === 'INCLUSIVE' ? taxableAmt + taxAmt : taxableAmt;
            taxAmt = 0;
        }

        totalTaxAmt += taxAmt;
        grossTotal += finalAmount;

        if (taxRate > 0 && !isComposition) {
            const rateKey = taxRate.toString();
            if (!taxBreakdown[rateKey]) taxBreakdown[rateKey] = { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
            taxBreakdown[rateKey].taxable += taxableAmt;
            if (isIgst) {
                taxBreakdown[rateKey].igst += taxAmt;
            } else {
                taxBreakdown[rateKey].cgst += (taxAmt / 2);
                taxBreakdown[rateKey].sgst += (taxAmt / 2);
            }
        }

        let displayPrice = Number((item as any).mrp || item.listPrice || 0);
        const hasMrp = displayPrice > 0;
        if (displayPrice <= 0) displayPrice = Number((item as any).price || (item as any).rate || 0);
        if (displayPrice <= 0 && qty > 0) displayPrice = Number(item.amount || finalAmount || 0) / qty;

        const { addOnPdfText } = splitAddOns(item);
        const baseName = nameWithBase(item, qty > 0 ? taxableAmt / qty : 0);
        // real wrap width in chars is a bit smaller than the estimate for wide glyphs
        const lines = Math.max(1, Math.ceil(baseName.length / (charsPerLine * 0.85)));
        const addOnLinesEst = addOnPdfText
            ? addOnPdfText.split('\n').reduce((s, l) => s + Math.max(1, Math.ceil((l.length + 2) / charsPerLine)), 0)
            : 0;
        const nameImg = needsImageText(baseName) ? textToImage(baseName, nameWrapWidth, 7) : null;

        // If the name is drawn as an image, its height replaces the text-line estimate
        const nameBlockHeight = nameImg ? Math.max(3, nameImg.heightMm) : lines * 3;
        itemsAreaHeight += nameBlockHeight + (addOnLinesEst * 2.8) + 3;

        return {
            name: baseName, nameImg, addOnText: addOnPdfText, qty, rate: displayPrice, hasMrp, amount: finalAmount,
            // Sale rate BEFORE bill discount
            saleRate: (() => {
                const grossLine = Number((item as any).finalPrice || item.amount || (item as any).total || 0);
                return qty > 0 ? (grossLine || taxableAmt) / qty : 0;
            })(),
            discount: discountAmt,
            discountPct: (mrp * qty) > 0 ? (discountAmt / (mrp * qty)) * 100 : 0,
        };
    });

    const billDiscount = Number(data.billDiscount) || 0;
    // POS bills save expenses as a list; older/other flows send one extraExpenseAmount
    const expenseRows = (data.expenses || [])
        .map(e => ({ name: e.name, amount: Number(e.amount) || 0 }))
        .filter(e => e.amount !== 0);
    const expensesTotal = sumExpenses(data.expenses, data.extraExpenseAmount);
    const expenseLineCount = expenseRows.length > 0 ? expenseRows.length : (expensesTotal !== 0 ? 1 : 0);

    // Printed total is the saved one (recomputed only for estimates, like A4)
    const { total: finalRoundTotal, roundOff: roundOffAmt, discountInLines } = settleBillTotal({
        linesTotal: grossTotal,
        taxedLinesTotal: taxedGrossTotal,
        expensesTotal,
        billDiscount,
        savedTotal: Number(data.finalAmount || (data as any).grandTotal || 0),
        recompute: isEstimate,
        discountInLinesByDefault: allRowsSaved,
        roundSaved: !!data.returned,
    });

    const lineFactor = discountInLines && billDiscount > 0 && grossTotal > 0
        ? (grossTotal + billDiscount) / grossTotal
        : 1;

    // --- Customer due (same maths as the A4 bill) ---
    const advance = Number(data.advance) || 0;
    const prevBal = Number(data.previousBalance) || 0;
    let currentDue = data.due !== undefined ? Number(data.due) : Math.max(0, finalRoundTotal - advance);
    // Old returned bills: their due can carry the same paise as their total
    if (data.returned) currentDue = Math.max(0, Math.round(currentDue));
    if (isEstimate) {
        // An estimate re-prices without GST, so derive the due from what was actually paid
        let paid = advance;
        const storedTotal = Number(data.finalAmount) || 0;
        if (storedTotal > 0 && data.due !== undefined) paid = Math.max(0, storedTotal - Number(data.due));
        currentDue = Math.max(0, finalRoundTotal - paid);
    }
    const dueRows: { label: string; value: number; bold?: boolean }[] = [];
    if (extras.balance && (prevBal !== 0 || currentDue > 0)) {
        if (prevBal !== 0) {
            dueRows.push({ label: 'Previous Bal. :', value: prevBal });
            if (currentDue > 0) dueRows.push({ label: 'This Bill Due :', value: currentDue });
            dueRows.push({ label: 'Total Due :', value: prevBal + currentDue, bold: true });
        } else {
            dueRows.push({ label: 'Balance Due :', value: currentDue, bold: true });
        }
    }
    const dueHeight = dueRows.length > 0 ? dueRows.length * 4 + 5 : 0;

    // --- Total discount: item discounts + bill discount (unless it is already inside the line amounts) ---
    const itemDiscountTotal = processedItems.reduce((s, p) => s + p.discount, 0);
    const totalDiscount = itemDiscountTotal + (discountInLines ? 0 : billDiscount);
    const showTotalDiscount = extras.totalDiscount && totalDiscount > 0.009;
    const discHeight = showTotalDiscount ? 4 : 0;

    // Dynamic Height calculation
    const baseHeight = 75; // Headers & basic layout
    const taxLinesCount = Object.keys(taxBreakdown).length * (isIgst ? 1 : 2); // 1 IGST line, or CGST + SGST per rate
    const taxAreaHeight = 15 + (taxLinesCount * 3) + (expenseLineCount * 3.5);
    const narrationHeight = data.narration ? Math.ceil(data.narration.length / 30) * 3 + 5 : 0;
    const termsHeight = data.terms ? Math.ceil(data.terms.length / 30) * 3 + 10 : 10;
    const loyaltyLine = (isEstimate || !extras.loyalty) ? '' : loyaltyBillLine(data.loyalty);
    const loyaltyHeight = loyaltyLine ? 10 : 0;

    // UPI "Scan to pay" QR fixed to the unpaid amount; fully paid bill = plain QR
    const billQr = isEstimate ? null : await makeBillUpiQr({
        upiId: data.upiId,
        payeeName: data.companyName,
        amount: qrPayAmount(data.returned ? currentDue : data.due, finalRoundTotal, data.advance),
        billNumber: data.invoice?.number,
    });
    const qrSize = paperWidth >= 80 ? 32 : 28;
    const qrHeight = billQr ? qrSize + 8 : 0;

    const calculatedHeight = (baseHeight + itemsAreaHeight + taxAreaHeight + narrationHeight + termsHeight + loyaltyHeight + qrHeight + dueHeight + discHeight) * 1.5 + 12;

    // --- 2. INITIALIZE DOCUMENT ---
    const doc = new jsPDF({
        orientation: 'portrait',
        unit: 'mm',
        format: [paperWidth, calculatedHeight],
    });
    installUnicodeText(doc);
    doc.setLineHeightFactor(1.7); // gap inside wrapped text (default 1.15)
    const LH = 4.3;  // one line of wrapped text
    const ROW = 5.5; // one single row
    // Helper for dashed lines
    const drawDashedLine = (y: number) => {
        doc.setLineWidth(0.1);
        (doc as any).setLineDash([1, 1], 0);
        doc.line(margin, y, paperWidth - margin, y);
        (doc as any).setLineDash([]); // reset
    };

    // Draws one full receipt on the current page and returns where it ends
    const drawReceipt = (isDuplicate: boolean): number => {
        let currentY = 5;

        if (isDuplicate) {
            doc.setFontSize(8);
            doc.setFont('helvetica', 'bold');
            doc.text('DUPLICATE', paperWidth / 2, currentY, { align: 'center' });
            currentY += 4.5;
        }

        // --- HEADER ---

        // --- HEADER ---
        doc.setFontSize(10);
        doc.setFont('helvetica', 'bold');
        doc.text(data.companyName.toUpperCase(), paperWidth / 2, currentY, { align: 'center' });
        currentY += 6.5;

        doc.setFontSize(7);
        doc.setFont('helvetica', 'normal');
        if (data.companyAddress) {
            const addressLines = doc.splitTextToSize(data.companyAddress, contentWidth);
            doc.text(addressLines, paperWidth / 2, currentY, { align: 'center' });
            currentY += addressLines.length * LH;
        }
        if (data.companyContact) {
            doc.text(`Ph: ${data.companyContact}`, paperWidth / 2, currentY, { align: 'center' });
            currentY += LH;
        }

        if (showGstinDetails && data.companyGstin) {
            doc.setFont('helvetica', 'bold');
            doc.text(`GSTIN: ${data.companyGstin}`, paperWidth / 2, currentY, { align: 'center' });
            doc.setFont('helvetica', 'normal');
            currentY += 3;
        }

        currentY += 1;
        drawDashedLine(currentY);
        currentY += 3.5;

        // TITLE
        const title = isEstimate ? 'ESTIMATE' : ((safeScheme === 'COMPOSITION' || safeScheme === 'NONE') ? 'BILL OF SUPPLY' : 'TAX INVOICE');
        doc.setFont('helvetica', 'bold');
        doc.text(title, paperWidth / 2, currentY, { align: 'center' });
        currentY += 1.5;

        drawDashedLine(currentY);
        currentY += 4;

        // --- META INFO ---
        doc.setFontSize(7);
        doc.setFont('helvetica', 'normal');
        const dateText = `Date: ${data.invoice.date}`; // e.g. "Date: 21 Dec 2026, 3:58 pm"
        const billText = `Bill No: ${data.invoice.number}`;
        doc.text(dateText, margin, currentY);
        // Bill number lamba ho to next line par, taaki date se chipke nahi
        if (doc.getTextWidth(dateText) + doc.getTextWidth(billText) + 2 > contentWidth) {
            currentY += 3.5;
        }
        doc.text(billText, paperWidth - margin, currentY, { align: 'right' });
        currentY += 3.5;

        if (data.billTo?.name && data.billTo.name !== 'Cash Customer') {
            doc.text(`Customer: ${data.billTo.name.substring(0, 20)}`, margin, currentY);
            currentY += 3.5;
        }

        if (showGstinDetails && data.billTo?.gstin) {
            doc.text(`GST No: ${data.billTo.gstin}`, margin, currentY);
            currentY += 3.5;
        }

        drawDashedLine(currentY);
        currentY += 4;

        // --- ITEMS TABLE HEADER ---
        doc.setFont('helvetica', 'bold');
        const custom = normalizeLabels(data.pdfColumnLabels);
        // Narrow paper: keep headings short so columns do not overlap
        const heading = (key: ColKey, fallback: string) =>
            custom[key]?.slice(0, key === 'qty' ? 5 : 8) || fallback;
        doc.text(custom.name || 'Particulars', margin, currentY);
        // Heading is "MRP" only when every row is showing its MRP; otherwise "Price"
        const priceHeading = processedItems.length > 0 && processedItems.every((p) => p.hasMrp) ? 'MRP' : 'Price';
        const headLabel: Record<string, string> = {
            qty: heading('qty', 'Qty'), price: heading('price', priceHeading), salePrice: heading('salePrice', 'Rate'),
            discount: heading('discount', 'Disc'), amount: heading('amount', 'Amount'),
        };
        numCols.forEach(k => doc.text(headLabel[k], colX[k], currentY, { align: 'right' }));
        currentY += 3;

        drawDashedLine(currentY);
        currentY += 5;

        // --- ITEMS ---
        doc.setFont('helvetica', 'normal');

        processedItems.forEach((item) => {
            const nameLines = doc.splitTextToSize(item.name, nameWrapWidth);
            const addOnLines = item.addOnText
                ? item.addOnText.split('\n').flatMap((l: string) => doc.splitTextToSize(`+ ${l}`, nameWrapWidth))
                : [];

            const rowCells: Record<string, string> = {
                qty: item.qty.toString(),
                price: item.rate.toFixed(2),
                salePrice: item.saleRate.toFixed(2),
                discount: showPct ? `${Number(item.discountPct.toFixed(1))}%` : (item.discount / (item.qty || 1)).toFixed(2),
                amount: (item.amount * lineFactor).toFixed(2),
            };
            numCols.forEach(k => doc.text(rowCells[k], colX[k], currentY, { align: 'right' }));

            let rowY: number;
            if (item.nameImg) {
                const imgTop = currentY - 2.5;
                doc.addImage(item.nameImg.dataUrl, 'PNG', margin, imgTop, nameWrapWidth, item.nameImg.heightMm);
                // keep at least one text line of height, plus a small breathing gap
                rowY = Math.max(currentY + 1, imgTop + item.nameImg.heightMm) + 1;
            } else {
                doc.text(nameLines, margin, currentY);
                rowY = currentY + (nameLines.length * LH);
            }

            if (addOnLines.length > 0) {
                doc.setFontSize(6);
                doc.text(addOnLines, margin + 1, rowY);
                doc.setFontSize(7);
                rowY += addOnLines.length * 4 + 0.5;
            }

            // uniform gap between item rows so two rows never clip together
            currentY = rowY + 3.5;
        });

        currentY += 1;

        // --- TAX & TOTALS SECTION ---
        if (Object.keys(taxBreakdown).length > 0 || billDiscount > 0 || expensesTotal !== 0 || Math.abs(roundOffAmt) > 0) {
            // Total ke upar dashed line
            drawDashedLine(currentY - 3);
            currentY += 2;

            const totalBeforeDiscount = grossTotal + (discountInLines ? billDiscount : 0);
            doc.text('Total :', colPrice, currentY, { align: 'right' });
            doc.text(totalBeforeDiscount.toFixed(2), colAmount, currentY, { align: 'right' });
            currentY += ROW;

            if (billDiscount > 0) {
                doc.text('Discount (-) :', colPrice, currentY, { align: 'right' });
                doc.text(billDiscount.toFixed(2), colAmount, currentY, { align: 'right' });
                currentY += ROW;
            }
            currentY += 1;
        }

        // Taxes
        if (showTaxDetails) {
            Object.keys(taxBreakdown).forEach((rate) => {
                const tax = taxBreakdown[rate];
                if (isIgst) {
                    doc.text(`IGST @${rate}% :`, colPrice, currentY, { align: 'right' });
                    doc.text(tax.igst.toFixed(2), colAmount, currentY, { align: 'right' });
                    currentY += ROW;
                } else {
                    doc.text(`CGST @${(Number(rate) / 2)}% :`, colPrice, currentY, { align: 'right' });
                    doc.text(tax.cgst.toFixed(2), colAmount, currentY, { align: 'right' });
                    currentY += ROW;

                    doc.text(`SGST @${(Number(rate) / 2)}% :`, colPrice, currentY, { align: 'right' });
                    doc.text(tax.sgst.toFixed(2), colAmount, currentY, { align: 'right' });
                    currentY += ROW;
                }
            });
        }

        if (expenseRows.length > 0) {
            expenseRows.forEach((exp) => {
                doc.text(`${(exp.name || 'Extra').substring(0, 10)} (+) :`, colPrice, currentY, { align: 'right' });
                doc.text(exp.amount.toFixed(2), colAmount, currentY, { align: 'right' });
                currentY += ROW;
            });
        } else if (expensesTotal !== 0) {
            doc.text(`${data.extraExpenseName?.substring(0, 10) || 'Extra'} (+) :`, colPrice, currentY, { align: 'right' });
            doc.text(expensesTotal.toFixed(2), colAmount, currentY, { align: 'right' });
            currentY += ROW;
        }

        if (Math.abs(roundOffAmt) > 0.009) {
            doc.text('Round Off :', colPrice, currentY, { align: 'right' });
            doc.text(roundOffAmt.toFixed(2), colAmount, currentY, { align: 'right' });
            currentY += ROW;
        }

        currentY += 0.5;
        drawDashedLine(currentY);
        currentY += 4.5;

        // GRAND TOTAL
        doc.setFontSize(9);
        doc.setFont('helvetica', 'bold');
        doc.text('Grand Total :', colTotalLabel, currentY, { align: 'right' });
        doc.text(finalRoundTotal.toFixed(2), colAmount, currentY, { align: 'right' });
        currentY += 2;

        drawDashedLine(currentY);
        currentY += 4;


        // --- CUSTOMER DUE ---
        if (dueRows.length > 0) {
            doc.setFontSize(8);
            dueRows.forEach((r) => {
                doc.setFont('helvetica', r.bold ? 'bold' : 'normal');
                doc.text(r.label, colTotalLabel, currentY, { align: 'right' });
                doc.text(r.value.toFixed(2), colAmount, currentY, { align: 'right' });
                currentY += 4;
            });
            currentY += 0.5;
            drawDashedLine(currentY);
            currentY += 4;
        }

        // --- LOYALTY POINTS ---
        if (loyaltyLine) {
            doc.setFontSize(7);
            doc.setFont('helvetica', 'normal');
            const lines = doc.splitTextToSize(loyaltyLine, contentWidth);
            doc.text(lines, margin, currentY);
            currentY += (lines.length * 3) + 2;
        }
        // --- YOU SAVED: always the last line above the QR ---
        if (showTotalDiscount && totalDiscount - billDiscount > 0.009) {
            doc.setFontSize(7);
            doc.setFont('helvetica', 'bold'); // loyalty sets normal, so set bold again
            doc.text(`You Saved : ${totalDiscount.toFixed(2)}`, paperWidth / 2, currentY, { align: 'center' });
            currentY += 3;
        }
        // --- PAYMENT QR ---
        if (billQr) {
            doc.addImage(billQr.image, 'PNG', (paperWidth - qrSize) / 2, currentY, qrSize, qrSize, undefined, 'FAST');
            currentY += qrSize + 4.5;
            doc.setFontSize(7);
            doc.setFont('helvetica', 'bold');
            doc.text(scanToPayLabel(billQr.amount), paperWidth / 2, currentY, { align: 'center' });
            doc.setFont('helvetica', 'normal');
            currentY += 6;
        }

        // --- NARRATION ---
        if (data.narration) {
            doc.setFontSize(7);
            doc.setFont('helvetica', 'normal');
            doc.text('Remarks:', margin, currentY);
            currentY += 3.5;
            const narrationLines = doc.splitTextToSize(data.narration, contentWidth);
            doc.text(narrationLines, margin, currentY);
            currentY += (narrationLines.length * 3) + 2;
        }

        // --- LEFT-ALIGNED FOOTER TERMS ---
        doc.setFontSize(6);
        doc.setFont('helvetica', 'normal');
        if (!isEstimate) {
            const termsLines = doc.splitTextToSize(data.terms || 'E.&O.E.', contentWidth);
            doc.text(termsLines, margin, currentY);
            currentY += (termsLines.length * LH) + 5;
        }

        // Final Greetings
        doc.setFont('helvetica', 'bold');
        doc.text('THANK YOU   Visit Again', paperWidth / 2, currentY, { align: 'center' });
        currentY += 4;

        // Branding
        doc.setFontSize(5);
        doc.setFont('helvetica', 'normal');
        doc.text('Powered by SELLAR.IN', paperWidth / 2, currentY, { align: 'center' });

        return currentY;
    }; // end drawReceipt

    const receiptEndY = drawReceipt(false);

    if (withDuplicate) {
        const duplicateCopies = data.enableTriplicate ? 2 : 1;
        for (let i = 0; i < duplicateCopies; i++) {
            doc.addPage([paperWidth, calculatedHeight], 'portrait');
            drawReceipt(true);
        }
    }

    // --- STAMP WATERMARK ON EVERY PAGE ---
    // Thermal receipt is one continuous page, so center the watermark on the
    // content actually printed (currentY) instead of the estimated page height.
    if (shouldDrawWatermark((data as any).enableWatermark)) {
        const actualHeight = Math.min(calculatedHeight, receiptEndY + 6);
        const totalPages = (doc as any).getNumberOfPages();
        for (let i = 1; i <= totalPages; i++) {
            doc.setPage(i);
            drawWatermark(doc, paperWidth, actualHeight, "SELLAR.IN", { fitRatio: 0.5 });
        }
    }

    // --- KOT FOR THE KITCHEN: its own page, so an auto-cutter cuts it off the bill ---
    // Added after the watermark, which stays on the bill. The page is measured
    // first on a scratch page, so it is exactly as tall as the slip.
    if (data.printKot) {
        const cutLine = !data.printerAutoCut;
        const kotHeight = drawKot(new jsPDF({ unit: 'mm', format: [paperWidth, 100] }), data, paperWidth, 0, false, cutLine) + 6;
        // jsPDF swaps the sides to match the orientation, so name the one these sides already have
        doc.addPage([paperWidth, kotHeight], kotHeight >= paperWidth ? 'portrait' : 'landscape');
        doc.setTextColor(0, 0, 0);
        doc.setDrawColor(0, 0, 0);
        drawKot(doc, data, paperWidth, 0, true, cutLine);
    }
    // --- OUTPUT ROUTING ---
    if (action === ACTION.PRINT) {
        const openPdf = () => printPdf(doc, {
            fileName: `${isEstimate ? 'Estimate' : 'Receipt'}_${data.invoice.number}.pdf`,
            title: `${isEstimate ? 'Estimate' : 'Receipt'} ${data.invoice.number}`,
        });
        // Paired Bluetooth printer (Bill settings → Thermal printer): send the
        // bill straight to it instead of opening the PDF and the print dialog.
        // Not awaited: the cashier can start the next bill while it prints;
        // progress and errors show in printDirect's own status panel.
        if (isDirectPrintEnabled()) {
            printThermalDirect(doc.output('blob'), paperWidthMm, openPdf).catch(err =>
                console.error('Bluetooth print failed:', err),
            );
        } else {
            openPdf();
        }
    } else if (action === ACTION.DOWNLOAD) {
        doc.save(`${isEstimate ? 'Estimate' : 'Receipt'}_${data.invoice.number}.pdf`);
    } else if (action === ACTION.BLOB) {
        return doc.output('blob');
    }
};