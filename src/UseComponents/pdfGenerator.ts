import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { ACTION } from '../enums';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../lib/Firebase';
import { makeBillUpiQr, qrPayAmount, scanToPayLabel } from './upiQr';
import { generateThermalReceipt } from './ThermalpdfGenerator';
import { generateA5Invoice } from './A5PdfGenerator';
import { drawWatermark, shouldDrawWatermark } from '../Components/pdfWatermark';
import { printPdf } from '../lib/print/pdfPreviewPrint';
import { splitAddOns, nameWithBase, reserveAddOnSpace, drawAddOnText } from './addOnText';
import { needsImageText, textToImage, NAME_IMG_W, installUnicodeText } from './textToImage';
import { loyaltyBillLine, type BillLoyalty } from './loyaltyBillLine';
import { settleBillTotal, sumExpenses } from './billTotals';
import { resolveVisibleColumns, normalizeExtras, applyColumnLabels, normalizeLabels, type ColKey, type PdfColumns, type PdfExtras, type PdfColumnLabels } from '../Pages/utils/invcoiceColumns';

export interface InvoiceData {
  printFormat?: 'A4' | 'THERMAL58' | 'THERMAL80' | 'A5';
  enableTriplicate?: boolean;
  enableItemImages?: boolean;
  enableWatermark?: boolean;
  gstScheme?: string;
  taxType?: string;
  companyGstType?: string;
  companyName: string;
  companyAddress: string;
  companyContact: string;
  companyEmail?: string;
  companyGstin?: string;
  companyState?: string;
  placeOfSupply?: string;
  companyLogoBase64?: string;
  msmeNumber?: string;
  signatureBase64?: string;
  billDiscount?: number;
  discountDisplayFormat?: 'amount' | 'percentage';
  enableDiscount2?: boolean;
  upiId?: string;
  ifscCode?: number;
  pdfColumns?: PdfColumns;
  pdfColumnLabels?: PdfColumnLabels;
  thermalColumns?: PdfColumns;
  pdfExtras?: PdfExtras;
  /** 2-inch / 3-inch bills only: print a KOT (items and quantities, no prices) for the kitchen below the bill. */
  printKot?: boolean;
  /** The receipt printer has an auto-cutter: Bluetooth printing cuts after the bill and after the KOT. */
  printerAutoCut?: boolean;

  billTo: {
    name: string;
    address: string;
    email?: string;
    phone: string;
    gstin?: string;
  };
  shipTo?: {
    name: string;
    address: string;
    phone: string;
    gstin?: string;
  };
  expenses?: { name: string; amount: number }[];
  extraExpenseName?: string;
  extraExpenseAmount?: number;
  narration?: string;
  invoice: {
    number: string;
    date: string;
    billedBy: string;
    roNumber?: string;
  };
  finalAmount?: number;
  /** Older callers send the saved total under this name. */
  grandTotal?: number;
  /** Catalogue orders keep their lines without the bill discount. */
  isCatalogue?: boolean;
  previousBalance?: number;
  creditNoteBalance?: number;
  creditNoteUsed?: number;
  creditNoteIssued?: number;
  /** The bill was changed by a return or exchange. Its saved total can have paise (saved before returns rounded), so it is rounded when printed. */
  returned?: boolean;
  /** Cash handed back by a return. Printed as its own row; `advance` already includes it (what was paid). */
  cashRefunded?: number;
  /** Other payment methods used on this bill (Cash, Card, UPI...), without credit note and due. */
  paymentBreakdown?: { label: string; amount: number }[];
  /** Loyalty points on this bill. Set only when Loyalty settings say to print them. */
  loyalty?: BillLoyalty | null;
  advance?: number;
  due?: number;
  items: {
    sno: number;
    name: string;
    hsn: string;
    quantity: number;
    totalPcs?: number;
    unit: string;
    listPrice: number;
    gstPercent?: number;
    taxRate?: number;
    discountAmount: number;
    discount1Amount?: number;   // NEW
    discount2Amount?: number;
    discount1Percent?: number;  // NEW
    discount2Percent?: number;  // NEW
    amount?: number;
    gstAmount?: number;
    taxAmount?: number;
    imageBase64?: string;
    addOns?: { name: string; price?: number }[];
    addOnLines?: { name: string; price?: number }[];
    /** Item-specific points this line earns for the customer (0 / missing = none). */
    itemPoints?: number;
  }[];
  terms: string;
  transportDetails?: {
    transportName?: string;
    grRrNo?: string;
    grRrDate?: string;
    vehicleNo?: string;
    stationFrom?: string;
    pinCode?: string;
  };
  bankDetails?: {
    accountName?: string;
    accountNumber?: string;
    bankName?: string;
    gstin?: string;
    ifsc?: string;
    ifscCode?: string;
  };
}

// Firebase UID jaisi random string (20+ chars, no spaces) ko salesman ka naam nahi maante
const looksLikeUid = (name?: string | null) =>
  /^[A-Za-z0-9_-]{20,}$/.test((name || '').trim());

export const generatePdf = async (data: InvoiceData, action: ACTION.DOWNLOAD | ACTION.PRINT | ACTION.BLOB = ACTION.DOWNLOAD, withDuplicate: boolean = false): Promise<Blob | void> => {
  const isEstimate = (data as any).isEstimate === true;
  // UID aaya ho to "Billed by" hide (A4 / Thermal / A5 sab ke liye)
  if (data.invoice && looksLikeUid(data.invoice.billedBy)) {
    data.invoice = { ...data.invoice, billedBy: '' };
  }
  const keepImages = data.printFormat === 'A4' || (data.printFormat === 'A5' && data.enableItemImages === true);
  if (!keepImages) {
    data.items = data.items.map(item => {
      const { imageBase64, ...rest } = item as any;
      return rest;
    });
  }
  if (data.printFormat === 'THERMAL58' || data.printFormat === 'THERMAL80') {
    return generateThermalReceipt(data, action, data.printFormat === 'THERMAL80' ? 80 : 58, withDuplicate);
  }

  if (data.printFormat === 'A5') {
    data.companyGstType =
      data.companyGstType ||
      data.gstScheme;

    return generateA5Invoice(
      data,
      isEstimate,
      action,
      withDuplicate
    );
  }

  const doc = new jsPDF({
    orientation: 'p',
    unit: 'mm',
    format: 'a4',
    compress: true
  });
  installUnicodeText(doc);
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();

  const margin = 10;
  const contentWidth = pageWidth - (margin * 2);
  const startX = margin;
  const endX = pageWidth - margin;

  const lineColor = '#000000';
  const textColor = '#000000';
  doc.setDrawColor(lineColor);
  doc.setTextColor(textColor);
  doc.setLineWidth(0.1);

  const safeScheme = (data.gstScheme && data.gstScheme.trim() !== '') ? data.gstScheme.toUpperCase() : 'NONE';
  // Upper-case for the EXEMPT / NONE checks below (sales are saved as 'none' / 'exclusive' / 'inclusive');
  // displayTaxType keeps the text printed next to "GST Type" as it was.
  const safeTaxType = (data.taxType && data.taxType.trim() !== '') ? data.taxType.toUpperCase() : 'EXCLUSIVE';
  const lineTaxTypes = Array.from(new Set(
    data.items.map(i => String((i as any).taxType || safeTaxType).toLowerCase())
  ));
  const displayTaxType = lineTaxTypes.length > 1 ? 'mixed' : (lineTaxTypes[0] || safeTaxType.toLowerCase());

  // NEW: exempt (NONE scheme / exempt taxType) bills lose GST columns just like an estimate,
  // but heading/bank/terms/signature stay normal (SCRUM-1266).
  const isTaxExempt = safeScheme === 'NONE' || safeTaxType === 'EXEMPT' || safeTaxType === 'NONE';
  const isComposition = safeScheme === 'COMPOSITION';
  const showGstinDetails = !isEstimate && !isTaxExempt;
  const showTaxColumns = !isEstimate && !isTaxExempt;
  // NEW: POS-Photos toggle
  const showImages = data.enableItemImages === true;
  const hasAnyImage = data.items.some(i => i.imageBase64?.startsWith('data:image'));
  // Item points column: only when at least one line earns points (never on an estimate)
  const showPoints = !isEstimate && data.items.some(i => Number(i.itemPoints) > 0);
  // NEW: Determine IGST based on Place of Supply vs Company State
  const safeCompanyState = (data.companyState || '').trim().toLowerCase();
  const safePos = (data.placeOfSupply || '').trim().toLowerCase();

  // If we have both strings and they don't match, it's an inter-state (IGST) bill
  const isIgst = Boolean(safeCompanyState && safePos && safeCompanyState !== safePos);

  const drawBox = (y: number, h: number) => {
    doc.rect(startX, y, contentWidth, h);
  };

  const now = new Date();
  const generatedAt = now.toLocaleString('en-IN', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit'
  });

  // --- PRE-CALCULATE LAYOUT HEIGHTS ---
  const addressLines = doc.splitTextToSize(data.companyAddress, contentWidth - 50);
  const addressBlockHeight = addressLines.length * 4; // Dynamic height based on address lines

  const headerHeight = 25 + addressBlockHeight; // Expanded box height
  const hasBilledBy = !!(data.invoice.billedBy && data.invoice.billedBy.trim() !== '');
  const metaHeight = hasBilledBy ? 21 : 16; // extra room for "Billed by" line
  const td = data.transportDetails ?? undefined;
  const hasTransport = !!(
    td &&
    typeof td === 'object' &&
    (td.transportName || td.grRrNo || td.vehicleNo || td.stationFrom || td.grRrDate || td.pinCode)
  );
  const transportRowHeight = hasTransport ? 10 : 0;

  const clean = (v?: string) => {
    const s = (v || '').trim();
    return s.toUpperCase() === 'N/A' ? '' : s;
  };
  const splitAddr = (a?: string): string[] =>
    clean(a) ? doc.splitTextToSize(clean(a), contentWidth / 2 - 10) : [];
  const phoneRow = (p?: string) => (clean(p) ? `Phone.No.  : ${clean(p)}` : '');

  const billAddr = splitAddr(data.billTo.address);
  const shipAddr = splitAddr(data.shipTo?.address);
  const billPhone = phoneRow(data.billTo.phone);
  const shipPhone = phoneRow(data.shipTo?.phone);
  const lineHeight = 5;

  const makeParty = (label: string, name: string | undefined, addr: string[], phone: string, gstin?: string) => {
    doc.setFontSize(9); doc.setFont('helvetica', 'bold');
    const labelW = doc.getTextWidth(label) + 2;
    doc.setFont('helvetica', 'normal');
    const nameLines: string[] = doc.splitTextToSize(clean(name) || 'N/A', contentWidth / 2 - labelW - 4);
    const rows = [...addr, ...(phone ? [phone] : []), ...(gstin ? [`GST No. : ${gstin}`] : [])];
    const height = 8 + (nameLines.length - 1) * lineHeight + (rows.length ? rows.length * lineHeight + 1 : 0);
    return { label, labelW, nameLines, rows, height };
  };

  const leftParty = isEstimate
    ? makeParty('Estimate For :', clean(data.billTo.name) || data.shipTo?.name,
      billAddr.length ? billAddr : shipAddr, billPhone || shipPhone)
    : makeParty('Billed to :', data.billTo.name, billAddr, billPhone,
      showGstinDetails ? data.billTo.gstin : '');
  const rightParty = isEstimate
    ? null
    : makeParty('Shipped to :', data.shipTo?.name, shipAddr, shipPhone,
      showGstinDetails ? data.shipTo?.gstin : '');
  const partyHeight = Math.max(leftParty.height, rightParty?.height || 0);

  let totalQty = 0, totalTaxable = 0, totalTaxAmt = 0, grossTotal = 0;
  const hasZeroMrp = data.items.some(item => !item.listPrice || item.listPrice === 0);
  const priceHeader = hasZeroMrp ? 'Sale Price' : 'MRP';

  // 1. Calculate proportional scales for Bill Discount
  const totalBillDiscount = Number(data.billDiscount) || 0;
  const sumPostDiscountAmounts = data.items.reduce((sum, item) => {
    let tAmt = Number((item as any).taxableAmount || (item as any).subtotal || 0);
    let txAmt = Number((item as any).taxAmount || (item as any).gstAmount || 0);
    let fAmt = Number((item as any).finalPrice || item.amount || (item as any).total || 0);
    return sum + (tAmt > 0 || txAmt > 0 ? tAmt + txAmt : fAmt);
  }, 0);

  // POS Sales saves every line with its share of the bill discount already inside
  // (taxableAmount/taxAmount). The saved total tells whether this bill is like that.
  const storedTotalForCheck = Number(data.finalAmount || data.grandTotal || 0);
  const savedTotalKnown = totalBillDiscount > 0 && storedTotalForCheck > 0;
  const discountInsideBySavedTotal = savedTotalKnown && settleBillTotal({
    linesTotal: sumPostDiscountAmounts,
    expensesTotal: sumExpenses(data.expenses, data.extraExpenseAmount),
    billDiscount: totalBillDiscount,
    savedTotal: storedTotalForCheck,
    recompute: false,
    discountInLinesByDefault: false,
  }).discountInLines;
  const discountInLines = discountInsideBySavedTotal && data.isCatalogue !== true;
  // Lines without the discount (purchases, lines rebuilt by a return, catalogue): the
  // discount is taken off once in the totals. Without this, bills whose total is
  // recomputed from the lines (no-GST scheme, estimates) printed the total before it.
  const discountOutsideLines = savedTotalKnown && !discountInLines;
  const linesHaveTax = data.items.some(item => Number(item.taxAmount || item.gstAmount || 0) > 0);

  const colCtx = {
    showTaxColumns, showImages, hasZeroMrp, showPoints,
    showBillDisc: totalBillDiscount > 0,
  };
  let visibleCols: ColKey[] = resolveVisibleColumns(data.pdfColumns, colCtx);
  // GST is charged per line on the value after the bill discount, so a GST bill whose
  // lines carry the discount always shows each line's share, even if the column is off.
  if (discountInLines && linesHaveTax && !visibleCols.includes('billDisc')) {
    visibleCols = resolveVisibleColumns({ ...(data.pdfColumns || {}), billDisc: true }, colCtx);
  }
  // No GST and no Bill Disc. column: print each line BEFORE the bill discount and the
  // discount once in the totals, like the bill on screen. Otherwise the discount
  // would be inside the line amounts with nothing on the bill saying so.
  const printLinesBeforeBillDisc = discountInLines && !linesHaveTax && !visibleCols.includes('billDisc');

  const nameCol = visibleCols.indexOf('name');
  const imageCol = visibleCols.indexOf('image');

  const taxBreakdown: Record<string, { taxable: number, cgst: number, sgst: number, igst: number }> = {};

  const addOnTexts: string[] = [];
  const nameImgs: ({ dataUrl: string; heightMm: number; widthMm: number } | null)[] = [];
  const tableBody = data.items.map((item, itemIdx) => {
    const qty = Number(item.quantity) || 0;
    let mrp = Number((item as any).mrp || item.listPrice || (item as any).salesPrice || (item as any).rate || 0);

    let taxAmt = Number((item as any).taxAmount || item.gstAmount || 0);
    let taxableAmt = Number((item as any).taxableAmount || (item as any).subtotal || 0);
    let finalAmount = Number((item as any).finalPrice || item.amount || (item as any).total || 0);

    if (taxableAmt > 0 || taxAmt > 0) {
      finalAmount = taxableAmt + taxAmt;
    } else if (!taxableAmt && finalAmount > 0) {
      taxableAmt = finalAmount - taxAmt;
    }

    // Sale rate BEFORE bill discount (finalPrice / amount are pre-bill-discount)
    const grossLine = Number((item as any).finalPrice || item.amount || (item as any).total || 0);
    const netUnitRate = qty > 0 ? taxableAmt / qty : 0;
    // GST-inclusive lines: take the tax out, so Sale Price − Discount − Bill Disc. = Taxable
    // (otherwise the GST would show up inside the Bill Disc. column).
    const isInclusive = String((item as any).taxType || safeTaxType).toUpperCase() === 'INCLUSIVE';
    const preTaxRatio = isInclusive && taxableAmt + taxAmt > 0 ? taxableAmt / (taxableAmt + taxAmt) : 1;
    const saleUnitRate = qty > 0 && grossLine > 0 ? (grossLine * preTaxRatio) / qty : netUnitRate;

    if (mrp === 0 && saleUnitRate > 0) {
      mrp = saleUnitRate;
    }

    // FIX: PRICE MARKUP BUG
    const effectiveUnitRate = qty > 0 ? (taxableAmt / qty) : 0;
    if (saleUnitRate > mrp) {
      mrp = saleUnitRate;
    }

    // --- FIX: DISCOUNT 1 + DISCOUNT 2 dono ko ₹ amount mein dikhana ---
    let disc1Amt = Number((item as any).discount1Amount || 0);
    let disc2Amt = Number((item as any).discount2Amount || 0);
    if (disc1Amt < 0) disc1Amt = 0;
    if (disc2Amt < 0) disc2Amt = 0;
    const fmtPct = (n: number) => {
      const v = Number(n) || 0;
      return v % 1 === 0 ? v.toFixed(0) : v.toFixed(1);
    };

    const showDiscount2 = data.enableDiscount2 === true;

    const units = qty > 0 ? qty : 1;
    const itemDiscDisplay = showDiscount2
      ? (data.discountDisplayFormat === 'percentage'
        ? `${fmtPct((item as any).discount1Percent)}% + ${fmtPct((item as any).discount2Percent)}%`
        : `${(disc1Amt / units).toFixed(2)} + ${(disc2Amt / units).toFixed(2)}`)
      : (data.discountDisplayFormat === 'percentage'
        ? `${fmtPct((item as any).discount1Percent)}%`
        : `${((disc1Amt + disc2Amt) / units).toFixed(2)}`);

    // 2. This row's share of the bill discount. When the discount is already inside the
    // line, the share is what came off its taxable value (sale rate × qty − taxable), so
    // Sale Price − Discount − Bill Disc. = Subtotal and GST is on the discounted value.
    // Otherwise pro-rate the entered discount across rows.
    let billDisc = discountInLines
      ? saleUnitRate * qty - taxableAmt
      : (sumPostDiscountAmounts > 0 ? (finalAmount / sumPostDiscountAmounts) * totalBillDiscount : 0);
    if (billDisc < 0) billDisc = 0;

    let taxRate = Number(item.taxRate || item.gstPercent || (item as any).tax || 0);

    if (isEstimate || safeScheme === 'NONE' || safeTaxType === 'EXEMPT' || safeTaxType === 'NONE') {
      taxRate = 0;

      // Preserve the full value for Inclusive items, strip tax for Exclusive
      const itemTaxType = ((item as any).taxType || safeTaxType).toUpperCase();
      if (itemTaxType === 'INCLUSIVE') {
        finalAmount = taxableAmt + taxAmt;
      } else {
        finalAmount = taxableAmt;
      }

      taxAmt = 0;
    }

    // Line before the bill discount (sale rate × qty); the discount gets its own totals row
    if (printLinesBeforeBillDisc && qty > 0) {
      finalAmount = Math.max(finalAmount, Math.round(saleUnitRate * qty * 100) / 100);
    }

    totalQty += qty;
    totalTaxable += taxableAmt;
    totalTaxAmt += taxAmt;
    grossTotal += finalAmount;

    if (taxRate > 0 && !isComposition) {
      const rateKey = taxRate.toString();
      if (!taxBreakdown[rateKey]) {
        taxBreakdown[rateKey] = { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
      }
      taxBreakdown[rateKey].taxable += taxableAmt;
      if (isIgst) {
        taxBreakdown[rateKey].igst += taxAmt;
      } else {
        taxBreakdown[rateKey].cgst += (taxAmt / 2);
        taxBreakdown[rateKey].sgst += (taxAmt / 2);
      }
    }

    // Item name + add-ons (neeche alag line me)
    const { addOnPdfText } = splitAddOns(item);
    const baseName = nameWithBase(item, effectiveUnitRate);
    addOnTexts[itemIdx] = addOnPdfText;
    nameImgs[itemIdx] = needsImageText(baseName) ? textToImage(baseName, NAME_IMG_W, 8, true) : null;
    const nameCell = nameImgs[itemIdx] ? '' : baseName;

    // Item points of this line ('-' when it earns none)
    const pointsCell = Number(item.itemPoints) > 0 ? String(Math.round(Number(item.itemPoints))) : '-';

    // One value per possible column; only the visible ones are printed
    const cells: Record<ColKey, any> = {
      sno: item.sno,
      image: '',
      name: nameCell,
      hsn: item.hsn || (item as any).hsnSac || '',
      qty,
      unit: item.unit || 'PCS',
      price: mrp.toFixed(2),
      salePrice: saleUnitRate.toFixed(2),
      discount: itemDiscDisplay,
      billDisc: billDisc.toFixed(2),
      taxable: taxableAmt.toFixed(2),
      taxRate: isComposition ? '-' : `${taxRate}%`,
      taxAmt: isComposition ? '-' : taxAmt.toFixed(2),
      amount: finalAmount.toFixed(2),
      points: pointsCell,
    };
    return visibleCols.map(k => cells[k]);
  });

  // Emoji / non-Latin text -> pre-rendered once as an image (jsPDF fonts can't draw it)
  const narrationImg = data.narration && data.narration.trim() !== '' && needsImageText(data.narration)
    ? textToImage(data.narration, contentWidth - 18, 8)
    : null;
  const termsImg = data.terms && needsImageText(data.terms)
    ? textToImage(data.terms, contentWidth * 0.50 - 5, 8)
    : null;

  const advance = Number(data.advance) || 0;

  let totalExtraExpenses = Number(data.extraExpenseAmount) || 0;
  if (data.expenses && data.expenses.length > 0) {
    totalExtraExpenses = data.expenses.reduce((sum, exp) => sum + (Number(exp.amount) || 0), 0);
  }

  // --- STRICT MATH FIX ---
  // The bill discount is subtracted only when the printed lines don't already have it
  // (lines printed before it, or lines saved without it).
  const discountInTotalsRow = printLinesBeforeBillDisc || discountOutsideLines;
  const pureCalculated = grossTotal + totalExtraExpenses - (discountInTotalsRow ? totalBillDiscount : 0);
  const storedInvoiceTotal = Number(data.finalAmount || (data as any).grandTotal || 0);
  let invoiceTotal = storedInvoiceTotal;

  // Exempt-mode bills (tax mode 'none' under Regular) keep their saved total: they were saved with
  // zero tax, so there's nothing to strip, and recomputing could only move the total by rounding.
  const isExemptOrEstimate = isEstimate || safeScheme === 'NONE';
  if (isExemptOrEstimate || !invoiceTotal) {
    invoiceTotal = Math.round(pureCalculated);
  } else if (data.returned) {
    // Bills changed by a return before returns were rounded were saved with paise (e.g. 3,698.58)
    invoiceTotal = Math.round(invoiceTotal);
  }

  const rawRoundOff = invoiceTotal - pureCalculated;
  // The bill did not have any discount (in bills created after a return), so the discount amount was included in the round-off.
  // Normal round-off amounts are small, so display it separately only when the amount is <= -1 and matches the discount amount.
  const discountLeakedIntoRoundOff = !discountInTotalsRow &&
    totalBillDiscount >= 1 && rawRoundOff <= -1 && Math.abs(rawRoundOff + totalBillDiscount) < 1;
  const billDiscountRow = discountInTotalsRow || discountLeakedIntoRoundOff ? totalBillDiscount : 0;
  const roundOffAmt = discountLeakedIntoRoundOff ? rawRoundOff + totalBillDiscount : rawRoundOff;

  // Lock the settled amount to a minimum of 0
  let settledAmount = data.due !== undefined ? Number(data.due) : Math.max(0, invoiceTotal - advance);
  // Same old returned bills: their due can carry the same paise
  if (data.returned) settledAmount = Math.max(0, Math.round(settledAmount));

  // An estimate re-prices the items without GST, so its printed total is lower than the
  // invoice's saved total, and the saved `due` (which includes tax) no longer matches it.
  // Keep only what the customer has actually paid on the invoice and derive the due
  // from the printed total, so Grand Total + Previous Balance = Total Balance Due.
  // Cash a return handed back: its own row, and part of what was paid (as in `advance`)
  const cashRefunded = Math.max(0, Number(data.cashRefunded) || 0);
  let paidAmount = advance;
  if (isEstimate) {
    if (storedInvoiceTotal > 0 && data.due !== undefined) {
      paidAmount = Math.max(0, storedInvoiceTotal - Number(data.due)) + cashRefunded;
    }
    settledAmount = Math.max(0, invoiceTotal - paidAmount);
  }

  // UPI QR fixed to the unpaid amount (fully paid bill: plain QR, no amount)
  const billQr = isEstimate ? null : await makeBillUpiQr({
    upiId: data.upiId,
    payeeName: data.companyName,
    amount: qrPayAmount(settledAmount),
    billNumber: data.invoice?.number,
  });

  const prevBal = Number(data.previousBalance) || 0;

  // Calculate currentDue based on the PDF's internal invoiceTotal minus payments.
  const currentDue = settledAmount;
  const extras = normalizeExtras(data.pdfExtras);
  const creditNoteBal = Number(data.creditNoteBalance) || 0;
  const hasCreditNote = extras.creditBalance && creditNoteBal > 0;
  const totalDue = prevBal + currentDue;
  // prevBal can be negative for a "Both" party (you owe them on purchases) — still show it
  const hasPrevOrDue = extras.balance && (prevBal !== 0 || currentDue > 0);
  const showBalanceBox = hasPrevOrDue || hasCreditNote;
  const creditNoteUsed = extras.creditNote ? (Number(data.creditNoteUsed) || 0) : 0;
  const creditNoteIssued = extras.creditNote ? (Number(data.creditNoteIssued) || 0) : 0;
  // Rows of the box on the right of "Amount in words" — only the ones switched on
  const balanceRows: { label: string; value: number; bold?: boolean }[] = [];
  if (hasPrevOrDue) balanceRows.push({ label: 'Previous Balance :', value: prevBal });
  if (hasCreditNote) balanceRows.push({ label: 'Credit Note Bal. :', value: creditNoteBal });
  if (hasPrevOrDue) balanceRows.push({ label: 'Total Balance Due :', value: totalDue, bold: true });
  const wordsH = showBalanceBox ? Math.max(8, balanceRows.length * 6) : 8;
  const leftColW = contentWidth - (showBalanceBox ? 70 : 0);

  // ==========================================
  // --- REUSABLE PAGE RENDERER ---
  // ==========================================
  // NEW: reusable header+meta+transport+party block so it can be redrawn on every page
  const drawHeaderAndParties = (isDuplicate: boolean): number => {
    let cursorY = margin;

    // --- ONLY DIFFERENCE: THE "DUPLICATE" STAMP ---
    if (isDuplicate) {
      doc.setFontSize(10);
      doc.setFont("helvetica", "bold");
      doc.setTextColor(150, 150, 150);
      doc.text("DUPLICATE", pageWidth / 2, cursorY - 2, { align: "center" });
      doc.setTextColor(0, 0, 0);
    }

    // 1. Timestamp & Header
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7);
    doc.text(`Bill generated on ${generatedAt}`, pageWidth - margin, cursorY - 2, { align: "right" });

    drawBox(cursorY, headerHeight);
    if (billQr) {
      doc.addImage(billQr.image, 'PNG', startX + 2, cursorY + 2, 18, 18, undefined, 'FAST');
      doc.setFontSize(6); doc.text(scanToPayLabel(billQr.amount, true), startX + 11, cursorY + 22, { align: 'center' });
    }

    doc.setFontSize(10); doc.setFont('helvetica', 'bold');
    const title = isEstimate ? 'ESTIMATE' : (safeScheme === 'COMPOSITION' || safeScheme === 'NONE') ? 'BILL OF SUPPLY' : 'TAX INVOICE';
    doc.text(title, pageWidth / 2, cursorY + 5, { align: 'center' });

    doc.setFontSize(8);
    if (!isEstimate) doc.text(`Msme No : ${data.msmeNumber || ''}`, endX - 2, cursorY + 5, { align: 'right' });

    if (data.companyLogoBase64) {
      try { doc.addImage(data.companyLogoBase64, 'JPEG', endX - 20, cursorY + 7, 18, 14, undefined, 'FAST'); } catch (e) { }
    }

    doc.setFontSize(16); doc.setFont('helvetica', 'bold');
    doc.text(data.companyName.toUpperCase(), pageWidth / 2, cursorY + 11, { align: 'center' });
    doc.setFontSize(9); doc.setFont('helvetica', 'normal');

    if (!isEstimate) {
      doc.text(addressLines, pageWidth / 2, cursorY + 16, { align: 'center' });
      // Push phone number below the address dynamically
      doc.text(`Phone : ${data.companyContact}`, pageWidth / 2, cursorY + 16 + addressBlockHeight, { align: 'center' });
    }

    if (showGstinDetails) {
      doc.setFont('helvetica', 'bold');
      // Push GSTIN below the phone number
      doc.text(`GSTIN : ${data.companyGstin || ''}  (${safeScheme})`, pageWidth / 2, cursorY + 22 + addressBlockHeight, { align: 'center' });
      doc.setFont('helvetica', 'normal');
    }
    cursorY += headerHeight;

    // 2. Meta Info
    drawBox(cursorY, metaHeight); doc.line(pageWidth / 2, cursorY, pageWidth / 2, cursorY + metaHeight);
    doc.setFontSize(9);
    doc.text(`Invoice No. :  ${data.invoice.number}`, startX + 2, cursorY + 5);
    doc.text(`Date          :  ${data.invoice.date}`, startX + 2, cursorY + 10);
    if (hasBilledBy) {
      doc.text(`Billed by    :  ${data.invoice.billedBy}`, startX + 2, cursorY + 15);
    }

    // UPDATED: Use the specific placeOfSupply string
    const displayPos = data.placeOfSupply || data.billTo.address.split(',').pop()?.trim() || '';
    doc.text(`Place of Supply : ${displayPos}`, (pageWidth / 2) + 2, cursorY + 5);
    if (showGstinDetails) {
      doc.setFont('helvetica', 'bold');
      doc.text(`GST Type: ${safeScheme}${safeScheme === 'REGULAR' ? ` (tax ${displayTaxType})` : ''}`, (pageWidth / 2) + 2, cursorY + 10);
      doc.setFont('helvetica', 'normal');
    }
    cursorY += metaHeight;

    // 3a. Transport Details Row (optional)
    if (hasTransport && td) {
      drawBox(cursorY, transportRowHeight);

      // Dividers — split into 3 equal columns
      const colW = contentWidth / 3;

      doc.setFontSize(7); doc.setFont('helvetica', 'bold');

      // Column 1: Transport Name + GR/RR No
      doc.text('Transport :', startX + 2, cursorY + 3.5);
      doc.setFont('helvetica', 'normal');
      doc.text(td.transportName || '-', startX + 22, cursorY + 3.5);
      doc.setFont('helvetica', 'bold');
      doc.text('GR/RR No :', startX + 2, cursorY + 8);
      doc.setFont('helvetica', 'normal');
      doc.text(td.grRrNo || '-', startX + 22, cursorY + 8);

      // Column 2: GR/RR Date + Vehicle No
      const col2X = startX + colW + 2;
      doc.setFont('helvetica', 'bold');
      doc.text('GR/RR Date :', col2X, cursorY + 3.5);
      doc.setFont('helvetica', 'normal');
      doc.text(td.grRrDate || '-', col2X + 24, cursorY + 3.5);
      doc.setFont('helvetica', 'bold');
      doc.text('Vehicle No :', col2X, cursorY + 8);
      doc.setFont('helvetica', 'normal');
      doc.text(td.vehicleNo || '-', col2X + 24, cursorY + 8);

      // Column 3: Station From + PIN Code
      const col3X = startX + colW * 2 + 2;
      doc.setFont('helvetica', 'bold');
      doc.text('Station From :', col3X, cursorY + 3.5);
      doc.setFont('helvetica', 'normal');
      doc.text(td.stationFrom || '-', col3X + 27, cursorY + 3.5);
      doc.setFont('helvetica', 'bold');
      doc.text('PIN Code :', col3X, cursorY + 8);
      doc.setFont('helvetica', 'normal');
      doc.text(td.pinCode || '-', col3X + 27, cursorY + 8);

      cursorY += transportRowHeight;
    }

    // 3. Parties
    drawBox(cursorY, partyHeight); doc.line(pageWidth / 2, cursorY, pageWidth / 2, cursorY + partyHeight);
    const headerY = cursorY + 5;
    const drawParty = (p: ReturnType<typeof makeParty>, x: number) => {
      doc.setFont('helvetica', 'bold');
      doc.text(p.label, x, headerY);
      doc.setFont('helvetica', 'normal');
      p.nameLines.forEach((t, i) => doc.text(t, x + p.labelW, headerY + i * lineHeight));
      const startY = headerY + p.nameLines.length * lineHeight + 1;
      p.rows.forEach((t, i) => doc.text(t, x, startY + i * lineHeight));
    };
    drawParty(leftParty, startX + 2);
    if (rightParty) drawParty(rightParty, pageWidth / 2 + 2);
    cursorY += partyHeight;

    return cursorY;
  };

  const renderPage = (isDuplicate: boolean) => {
    if (isDuplicate) doc.addPage();
    let cursorY = drawHeaderAndParties(isDuplicate);

    const headerLabel = applyColumnLabels({
      sno: 'S.N.', image: 'Image', name: 'Items', hsn: 'HSN', qty: 'Qty', unit: 'Unit',
      price: priceHeader, salePrice: 'Sale Price', discount: 'Discount', billDisc: 'Bill Disc.',
      taxable: 'Subtotal', taxRate: isIgst ? 'IGST' : 'GST', taxAmt: isIgst ? 'IGST Amt' : 'GST Amt',
      points: 'Points',
      amount: 'Amount',
    }, data.pdfColumnLabels, hasZeroMrp);

    // Styles follow the column key, not a fixed position
    const activeColumnStyles: Record<number, any> = {};
    visibleCols.forEach((k, i) => {
      if (k === 'sno') activeColumnStyles[i] = { cellWidth: 8 };
      if (k === 'image') activeColumnStyles[i] = { cellWidth: 15 };
      if (k === 'name') activeColumnStyles[i] = { cellWidth: 'auto', minCellWidth: 38, halign: 'left' };
      if (k === 'hsn') activeColumnStyles[i] = { cellWidth: 15, fontSize: 7, cellPadding: 0.5 };
      if (k === 'points') activeColumnStyles[i] = { cellWidth: 13, fontSize: 7, cellPadding: 0.5 };
      if (k === 'amount') activeColumnStyles[i] = { cellWidth: showTaxColumns ? 18 : 20, halign: 'right' };
    });

    autoTable(doc, {
      startY: cursorY,
      head: [visibleCols.map(k => headerLabel[k])],
      body: tableBody,
      theme: 'grid',
      styles: {
        fontSize: 8, cellPadding: 1, textColor, lineColor, lineWidth: 0.1, halign: 'center', valign: 'middle', fillColor: false,
        ...(showImages && hasAnyImage ? { minCellHeight: 16 } : {}) // tall row only if a photo exists
      },
      headStyles: { fillColor: false, textColor, fontStyle: 'bold', lineWidth: 0.1, lineColor },
      // @ts-ignore
      columnStyles: activeColumnStyles as any,
      margin: { left: margin, right: margin, top: cursorY + 2 },
      // NEW: autoTable jab bhi khud naya page banaye, header+party dobara draw karo
      didDrawPage: (hookData: any) => {
        if (hookData.pageNumber > 1) {
          drawHeaderAndParties(isDuplicate);
        }
      },
      // NEW: har item ki photo "Image" column (index 1) me draw karo
      didParseCell: (h: any) => {
        if (h.section === 'body' && h.column.index === nameCol && nameImgs[h.row.index]) {
          const img = nameImgs[h.row.index]!;
          h.cell.styles.minCellWidth = img.widthMm + 2;
          h.cell.styles.minCellHeight = Math.max(h.cell.styles.minCellHeight || 0, img.heightMm + 3);
        }
        reserveAddOnSpace(h, nameCol, addOnTexts);
      },
      didDrawCell: (hookData: any) => {
        if (hookData.section === 'body' && hookData.column.index === nameCol) {
          const img = nameImgs[hookData.row.index];
          if (img) {
            const hasAddOn = !!addOnTexts[hookData.row.index];
            // add-on text neeche aata hai, isliye uske sath top-align; warna vertically center
            const imgY = hasAddOn
              ? hookData.cell.y + 1.5
              : hookData.cell.y + (hookData.cell.height - img.heightMm) / 2;
            doc.addImage(img.dataUrl, 'PNG', hookData.cell.x + 1, imgY, img.widthMm, img.heightMm);
          }
        }
        drawAddOnText(doc, hookData, nameCol, addOnTexts);
        if (imageCol >= 0 && hookData.column.index === imageCol && hookData.section === 'body') {
          const item = data.items[hookData.row.index];
          const imgSize = 12;
          const x = hookData.cell.x + (hookData.cell.width - imgSize) / 2;
          const y = hookData.cell.y + (hookData.cell.height - imgSize) / 2;
          if (item?.imageBase64 && item.imageBase64.startsWith('data:image')) {
            try {
              doc.addImage(item.imageBase64, item.imageBase64.includes('png') ? 'PNG' : 'JPEG', x, y, imgSize, imgSize, undefined, 'FAST');
            } catch (e) { /* skip broken image */ }
          }
        }
      },
    });
    // @ts-ignore
    let finalY = doc.lastAutoTable.finalY;

    // 5. Bottom Section (Totals)
    if (finalY > pageHeight - 80) { doc.addPage(); finalY = margin; }
    const vBoxX = endX - 25;

    const addRow = (label: string, amt: number, h: number, noTopBorder: boolean = false, noBottomBorder: boolean = false, bold: boolean = false) => {
      doc.line(startX, finalY, startX, finalY + h);                          // left
      doc.line(endX, finalY, endX, finalY + h);                              // right
      if (!noTopBorder) doc.line(startX, finalY, endX, finalY);              // top
      if (!noBottomBorder) doc.line(startX, finalY + h, endX, finalY + h);   // bottom
      doc.line(vBoxX, finalY, vBoxX, finalY + h);
      doc.setFontSize(9); doc.setFont('helvetica', bold ? 'bold' : 'normal');
      doc.text(label, vBoxX - 2, finalY + 4, { align: 'right' });
      doc.text(amt.toLocaleString('en-IN', { minimumFractionDigits: 2 }), endX - 2, finalY + 4, { align: 'right' });
      finalY += h;
    };
    let hasExpensesAbove = false;

    if (data.expenses && data.expenses.length > 0) {
      hasExpensesAbove = true;
      const expH = 6 * data.expenses.length;
      doc.line(startX, finalY, startX, finalY + expH);   // left
      doc.line(endX, finalY, endX, finalY + expH);       // right
      doc.line(startX, finalY, endX, finalY);            // top only (no bottom border)
      doc.line(vBoxX, finalY, vBoxX, finalY + expH);
      doc.setFontSize(9); doc.setFont('helvetica', 'bold');
      data.expenses.forEach(exp => {
        doc.text(`Add : ${exp.name} (+)`, vBoxX - 2, finalY + 4, { align: 'right' });
        doc.text(exp.amount.toLocaleString('en-IN', { minimumFractionDigits: 2 }), endX - 2, finalY + 4, { align: 'right' });
        finalY += 6;
      });
    } else if (data.extraExpenseName && data.extraExpenseAmount) {
      hasExpensesAbove = true;
      const names = data.extraExpenseName.split(',').map(n => n.trim()).filter(Boolean);
      const expH = 6 * names.length;
      doc.line(startX, finalY, startX, finalY + expH);   // left
      doc.line(endX, finalY, endX, finalY + expH);       // right
      doc.line(startX, finalY, endX, finalY);            // top only (no bottom border)
      doc.line(vBoxX, finalY, vBoxX, finalY + expH);
      doc.setFontSize(9); doc.setFont('helvetica', 'bold');
      names.forEach((name, idx) => {
        doc.text(`Add : ${name} (+)`, vBoxX - 2, finalY + 4, { align: 'right' });
        if (idx === names.length - 1) doc.text(data.extraExpenseAmount!.toLocaleString('en-IN', { minimumFractionDigits: 2 }), endX - 2, finalY + 4, { align: 'right' });
        finalY += 6;
      });
    }

    const billDiscName = normalizeLabels(data.pdfColumnLabels).billDisc || 'Bill Discount';
    if (billDiscountRow > 0) addRow(`Less : ${billDiscName} (-)`, billDiscountRow, 6, hasExpensesAbove);
    addRow('Add : Rounded off (+)', roundOffAmt, 6, hasExpensesAbove || billDiscountRow > 0);

    // --- GRAND TOTAL (True Invoice Total) ---
    doc.setFontSize(9); doc.setFont('helvetica', 'bold');
    doc.rect(startX, finalY, contentWidth, 8);
    doc.text('Grand Total', pageWidth / 6, finalY + 5.5);
    doc.text(`${totalQty.toFixed(3)} Unit`, pageWidth / 3, finalY + 5.5);
    doc.text('Rs.', vBoxX - 7, finalY + 5.5);
    doc.rect(vBoxX, finalY, endX - vBoxX, 8);
    doc.text(invoiceTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 }), endX - 2, finalY + 5.5, { align: 'right' });
    finalY += 8;

    // --- ADVANCE & SETTLED AMOUNT ---
    if (paidAmount > 0) {
      const paidBlockTop = finalY;
      const methods = extras.paymentMethods ? (data.paymentBreakdown || []).filter(m => Number(m.amount) > 0) : [];
      // Amount Paid + (Credit Note) + Balance Due
      const rowsInBlock = 2 + (creditNoteUsed > 0 ? 1 : 0);

      addRow('Amount Paid (-)', paidAmount, 6, false, true);
      if (creditNoteUsed > 0) {
        addRow('Paid via Credit Note', Math.min(creditNoteUsed, paidAmount), 6, true, true);
      }

      // More methods than rows: add empty rows (only side borders) so every method gets its own line
      const extraRows = Math.max(0, methods.length - rowsInBlock);
      for (let i = 0; i < extraRows; i++) {
        doc.line(startX, finalY, startX, finalY + 6);
        doc.line(endX, finalY, endX, finalY + 6);
        doc.line(vBoxX, finalY, vBoxX, finalY + 6);
        finalY += 6;
      }

      addRow('Balance Due', settledAmount, 6, true, false, true);

      // Left blank area: one line per payment method
      doc.setFontSize(8); doc.setFont('helvetica', 'normal');
      methods.forEach((m, i) => {
        doc.text(
          `Paid via ${m.label} : ${Number(m.amount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`,
          startX + 2,
          paidBlockTop + i * 6 + 4
        );
      });
    }
    // Always printed when there is one: Amount Paid includes it, so without it the paid
    // figure wouldn't add up to the total
    if (cashRefunded > 0) {
      addRow('Cash Refunded (Return)', cashRefunded, 6, true, false);
    }
    if (creditNoteIssued > 0) {
      addRow('Credit Note Issued (Return)', creditNoteIssued, 6, true, false);
    }
    if (data.narration && data.narration.trim() !== '') {
      const nLines = narrationImg ? [] : doc.splitTextToSize(data.narration, contentWidth - 18);
      const nH = narrationImg ? narrationImg.heightMm + 4 : (nLines.length * 4) + 4;
      if (finalY + nH > pageHeight - margin) { doc.addPage(); finalY = margin; }
      doc.rect(startX, finalY, contentWidth, nH);
      doc.setFontSize(8); doc.setFont('helvetica', 'bold'); doc.text('Remarks:', startX + 2, finalY + 4);
      doc.setFont('helvetica', 'normal');
      if (narrationImg) {
        doc.addImage(narrationImg.dataUrl, 'PNG', startX + 16, finalY + 2, narrationImg.widthMm, narrationImg.heightMm);
      } else {
        doc.text(nLines, startX + 16, finalY + 4);
      }
      finalY += nH;
    }
    if (showTaxColumns) {
      // 1. Updated Headers with dedicated % columns
      const taxHeaders = isIgst
        ? [['Tax Rate', 'Taxable Amt.', 'IGST %', 'IGST Amt.', 'Total Tax']]
        : [['Tax Rate', 'Taxable Amt.', 'CGST %', 'CGST Amt.', 'SGST %', 'SGST Amt.', 'Total Tax']];

      // 2. Map the body to place rates and amounts in separate columns
      const fmt = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2 });
      let taxBody: any[][];
      if (isComposition) {
        // Composition Scheme: show taxable amount only, no tax rate/amount columns
        taxBody = isIgst
          ? [['-', fmt(totalTaxable), '-', '-', '-']]
          : [['-', fmt(totalTaxable), '-', '-', '-', '-', '-']];
      } else {
        taxBody = Object.keys(taxBreakdown).map(rate => {
          const d = taxBreakdown[rate];

          // Format the half rate (e.g., 18 -> 9, 5 -> 2.5)
          const halfRate = (Number(rate) / 2).toFixed(1).replace('.0', '');

          return isIgst
            ? [`${rate}%`, fmt(d.taxable), `${rate}%`, fmt(d.igst), fmt(d.igst)]
            : [`${rate}%`, fmt(d.taxable), `${halfRate}%`, fmt(d.cgst), `${halfRate}%`, fmt(d.sgst), fmt(d.cgst + d.sgst)];
        });

        // 3. Add the totals row (using empty strings '' for the percentage columns)
        if (isIgst) {
          taxBody.push(['TOTAL', fmt(totalTaxable), '', fmt(totalTaxAmt), fmt(totalTaxAmt)]);
        } else {
          taxBody.push(['TOTAL', fmt(totalTaxable), '', fmt(totalTaxAmt / 2), '', fmt(totalTaxAmt / 2), fmt(totalTaxAmt)]);
        }
      }

      // 4. Render the table
      autoTable(doc, {
        startY: finalY + 2, head: taxHeaders, body: taxBody, theme: 'grid',
        styles: { fontSize: 8, cellPadding: 1, textColor, lineColor, lineWidth: 0.1, halign: 'right', fillColor: false },
        headStyles: { fillColor: false, textColor, fontStyle: 'bold', halign: 'right', lineColor, lineWidth: 0.1 },
        columnStyles: { 0: { halign: 'left' } },
        tableWidth: contentWidth * 0.65,
        margin: { left: startX },
      });

      // @ts-ignore
      finalY = Math.max(doc.lastAutoTable.finalY + 2, finalY + 25);
    }

    // Amount in Words & Due
    // Fix: Convert the actual invoice total to words
    doc.rect(startX, finalY, contentWidth, wordsH);
    doc.setFontSize(9); doc.setFont('helvetica', 'bold');
    doc.text(`Rs. ${convertNumberToWords(invoiceTotal)}`, startX + 2, finalY + (showBalanceBox ? 7 : 5.5));
    if (showBalanceBox) {
      const divX = startX + leftColW;
      doc.line(divX, finalY, divX, finalY + wordsH);
      balanceRows.forEach((r, i) => {
        if (i > 0) doc.line(divX, finalY + i * 6, endX, finalY + i * 6);
        doc.setFont('helvetica', r.bold ? 'bold' : 'normal');
        doc.text(r.label, divX + 2, finalY + i * 6 + 4.5);
        doc.text(r.value.toLocaleString('en-IN', { minimumFractionDigits: 2 }), endX - 2, finalY + i * 6 + 4.5, { align: 'right' });
      });
    }
    finalY += wordsH;

    // Total of the points column (lines already reflect returns)
    const billPointsTotal = showPoints && extras.pointsTotal
      ? data.items.reduce((s, i) => s + (Math.round(Number(i.itemPoints)) || 0), 0)
      : 0;
    if (billPointsTotal > 0) {
      doc.rect(startX, finalY, contentWidth, 6);
      doc.setFontSize(8); doc.setFont('helvetica', 'bold');
      doc.text(`Total Points Earned : ${billPointsTotal}`, startX + 2, finalY + 4.2);
      finalY += 6;
    }

    const loyaltyLine = loyaltyBillLine(data.loyalty);
    if (loyaltyLine && !isEstimate && extras.loyalty) {
      doc.rect(startX, finalY, contentWidth, 6);
      doc.setFontSize(8); doc.setFont('helvetica', 'normal');
      doc.text(loyaltyLine, startX + 2, finalY + 4.2);
      finalY += 6;
    }

    if (!isEstimate && safeScheme !== 'NONE') {
      doc.rect(startX, finalY, contentWidth, 10);
      doc.setFont('helvetica', 'bold'); doc.text('BANK DETAIL :', startX + 2, finalY + 4);
      doc.line(startX + 2, finalY + 4.5, startX + 2 + doc.getTextWidth('BANK DETAIL :'), finalY + 4.5);
      doc.text(`A/C Holder Name : ${data.bankDetails?.accountName || ''}   IFSC Code : ${data.bankDetails?.ifsc || data.bankDetails?.ifscCode || ''}`, startX + 35, finalY + 4);
      doc.text(`Bank name : ${data.bankDetails?.bankName || ''} , A/C NO : ${data.bankDetails?.accountNumber || ''}`, startX + 35, finalY + 8);
      finalY += 10;
    }

    if (!isEstimate) {
      if (finalY + 35 > pageHeight - margin) { doc.addPage(); finalY = margin; }
      const [tW, rW, aW] = [contentWidth * 0.50, contentWidth * 0.25, contentWidth * 0.25];
      doc.rect(startX, finalY, tW, 35); doc.rect(startX + tW, finalY, rW, 35); doc.rect(startX + tW + rW, finalY, aW, 35);

      doc.setFontSize(8); doc.setFont('helvetica', 'bold'); doc.text('Terms & Condition', startX + 2, finalY + 4);
      doc.line(startX + 2, finalY + 5, startX + 2 + doc.getTextWidth('Terms & Condition'), finalY + 5);
      doc.setFont('helvetica', 'normal'); doc.text('E. & O. E.', startX + 2, finalY + 8);
      if (termsImg) {
        const maxH = 35 - 11 - 1;
        const scale = termsImg.heightMm > maxH ? maxH / termsImg.heightMm : 1;
        doc.addImage(termsImg.dataUrl, 'PNG', startX + 2, finalY + 11, termsImg.widthMm * scale, termsImg.heightMm * scale);
      } else {
        doc.text(doc.splitTextToSize(data.terms || '', tW - 5), startX + 2, finalY + 12);
      }

      doc.setFont('helvetica', 'bold'); doc.text("Receiver's Signature :", startX + tW + 2, finalY + 4);
      doc.setFontSize(7); doc.text(`for ${data.companyName}`, startX + tW + rW + (aW / 2), finalY + 4, { align: 'center' });
      if (data.signatureBase64) {
        try { doc.addImage(data.signatureBase64, 'JPEG', startX + tW + rW + (aW / 2) - 17.5, finalY + 8, 35, 15, undefined, 'FAST'); } catch (e) { }
      }
      doc.setFontSize(8); doc.text("Authorised Signatory", startX + tW + rW + (aW / 2), finalY + 33, { align: 'center' });
    }

    // Branding
    const by = pageHeight - 15;
    doc.setFontSize(8); doc.setFont('helvetica', 'bold');
    const [pb, lk] = ['Powered by ', 'SELLAR.IN'];
    let bx = (pageWidth / 2) - ((doc.getTextWidth(pb) + doc.getTextWidth(lk)) / 2);
    doc.text(pb, bx, by + 5); bx += doc.getTextWidth(pb);
    doc.setTextColor(0, 102, 204); doc.text(lk, bx, by + 5);
    doc.setDrawColor(0, 102, 204); doc.line(bx, by + 5.5, bx + doc.getTextWidth(lk), by + 5.5);
    doc.link(bx, by + 2, doc.getTextWidth(lk), 4, { url: 'https://www.sellar.in' });
    doc.setTextColor(0); doc.setDrawColor(0);

    doc.setFont('helvetica', 'normal');
    doc.setTextColor(0, 0, 0);
    doc.text("Made with love for a dukandar, by a dukandar", pageWidth / 2, by + 10, { align: 'center' });
    doc.setTextColor(0);
  };

  // --- TRIGGER PAGE GENERATION ---
  renderPage(false);

  if (withDuplicate) {
    renderPage(true);
    // NEW: triplicate mode prints one extra "DUPLICATE" copy (1 original + 2 duplicates)
    if (data.enableTriplicate) {
      renderPage(true);
    }
  }

  // --- STAMP WATERMARK ON EVERY PAGE (handles pages auto-created by autoTable/overflow) ---
  if (shouldDrawWatermark(data.enableWatermark)) {
    const totalPages = (doc as any).getNumberOfPages();
    for (let i = 1; i <= totalPages; i++) {
      doc.setPage(i);
      drawWatermark(doc, pageWidth, pageHeight);
    }
  }

  // --- OUTPUT ---
  if (action === ACTION.PRINT) {
    printPdf(doc, { fileName: `Invoice_${data.invoice.number}.pdf`, title: `Bill ${data.invoice.number}` });
  } else if (action === ACTION.DOWNLOAD) {
    doc.save(`Invoice_${data.invoice.number}.pdf`);
  } else if (action === ACTION.BLOB) {
    return doc.output('blob');
  }
};
const convertNumberToWords = (amount: number): string => {
  const units = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
  const teens = ["Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

  const numToWords = (n: number): string => {
    if (n < 10) return units[n];
    if (n < 20) return teens[n - 10];
    if (n < 100) return tens[Math.floor(n / 10)] + (n % 10 !== 0 ? " " + units[n % 10] : "");
    if (n < 1000) return units[Math.floor(n / 100)] + " Hundred" + (n % 100 !== 0 ? " and " + numToWords(n % 100) : "");
    return "";
  };

  if (amount === 0) return "Zero Only";

  const integerPart = Math.floor(amount);
  const decimalPart = Math.round((amount - integerPart) * 100);

  let str = "";
  let n = integerPart;

  if (Math.floor(n / 10000000) > 0) {
    str += numToWords(Math.floor(n / 10000000)) + " Crore ";
    n %= 10000000;
  }
  if (Math.floor(n / 100000) > 0) {
    str += numToWords(Math.floor(n / 100000)) + " Lakh ";
    n %= 100000;
  }
  if (Math.floor(n / 1000) > 0) {
    str += numToWords(Math.floor(n / 1000)) + " Thousand ";
    n %= 1000;
  }
  if (n > 0) {
    str += numToWords(n);
  }

  str += " Only";

  if (decimalPart > 0) {
    str += " and " + numToWords(decimalPart) + " Paise Only";
  }

  return str.trim();
};
export const compressImage = (
  blob: Blob,
  quality: number = 0.5
): Promise<string> => {
  return new Promise((resolve, reject) => {
    const img = new Image();

    img.onload = () => {
      const canvas = document.createElement('canvas');

      const maxWidth = 300;

      const scale = Math.min(1, maxWidth / img.width);

      canvas.width = img.width * scale;
      canvas.height = img.height * scale;

      const ctx = canvas.getContext('2d');

      if (!ctx) {
        reject('Canvas context not available');
        return;
      }

      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

      resolve(canvas.toDataURL('image/jpeg', quality));
    };

    img.onerror = reject;
    img.src = URL.createObjectURL(blob);
  });
};
export const preparePdfData = async (invoiceData: any) => {
  // 1. Fetch Company Details (Safe Fetch)
  let companyData: any = {
    name: 'My Company',
    address: '',
    phone: '',
    email: '',
    gstin: ''
  };
  let companyLogoBase64: string | undefined = undefined;
  if (invoiceData.companyId) {
    try {
      const companyDoc = await getDoc(doc(db, 'companies', invoiceData.companyId));
      if (companyDoc.exists()) {
        companyData = { ...companyData, ...companyDoc.data() };
      }
      // **NEW: Fetch company logo from business_info**
      const businessInfoDoc = await getDoc(
        doc(db, 'companies', invoiceData.companyId, 'business_info', invoiceData.companyId)
      );


      if (businessInfoDoc.exists()) {
        const businessData = businessInfoDoc.data();

        // Grab state from business_info if it exists
        if (businessData?.state) {
          companyData.state = businessData.state;
        }

        const logoUrl = businessData?.companyLogo;
        if (logoUrl) {
          // Convert logo URL to base64
          try {
            const response = await fetch(logoUrl);
            const blob = await response.blob();

            companyLogoBase64 = await compressImage(blob, 0.5);
          } catch (error) {
            console.error("Error converting logo to base64:", error);
          }
        }
      }
    } catch (error) {
      console.error("Error fetching company for PDF:", error);
    }
  }

  return {
    ...invoiceData,
    companyLogoBase64,
    // --- TRANSPORT DETAILS ---
    transportDetails: invoiceData.transportDetails || undefined,
    // --- TEXT FIELDS (The likely culprits) ---
    companyState: companyData.state, // Fetch this from your companyDoc
    placeOfSupply: invoiceData.placeOfSupply || '',
    type: invoiceData.type || 'SALES',              // Fixes 'undefined' type
    voucherName: invoiceData.voucherName || 'Tax Invoice',
    currency: invoiceData.currency || 'INR',        // Fixes currency crash
    status: invoiceData.status || 'Paid',           // Fixes status crash
    paymentStatus: invoiceData.paymentStatus || 'Paid',
    taxType: invoiceData.taxType || 'exclusive',
    gstScheme: invoiceData.gstScheme || 'regular',
    partyName: invoiceData.partyName || 'Cash Customer',
    invoiceNumber: invoiceData.invoiceNumber || 'INV-000',
    mode: invoiceData.mode || 'print',
    upiId: invoiceData.settings?.upiId || companyData.upiId || '',
    discountDisplayFormat: invoiceData.settings?.discountDisplayFormat || invoiceData.discountDisplayFormat || 'amount',
    enableWatermark: invoiceData.settings?.enableWatermark ?? invoiceData.enableWatermark ?? true,

    // --- OBJECTS ---
    company: companyData,
    settings: invoiceData.settings || {},           // Prevents settings.something crash

    // --- NUMBERS ---
    totalAmount: invoiceData.totalAmount || 0,
    subtotal: invoiceData.subtotal || 0,
    taxAmount: invoiceData.taxAmount || 0,
    roundOff: invoiceData.roundOff || 0,
    advance: invoiceData.advance || invoiceData.advanceAmount || 0,
    due: invoiceData.due || invoiceData.dueAmount || invoiceData.balanceDue || 0,
    expenses: invoiceData.expenses || [],

    // --- ARRAYS ---
    items: (invoiceData.items || []).map((item: any) => {
      // --- NEW: Discount 1 + Discount 2 ko ₹ amount mein nikalna ---
      const baseMrp = Number(item.mrp) || 0;
      const qty = Number(item.quantity) || 1;
      const d1Pct = Number(item.discount) || 0;
      const d2Pct = Number(item.discount2) || 0;

      const priceAfterD1 = baseMrp * (1 - d1Pct / 100);
      const priceAfterD2 = priceAfterD1 * (1 - d2Pct / 100);

      const discount1Amount = (baseMrp - priceAfterD1) * qty;
      let discount2Amount = (priceAfterD1 - priceAfterD2) * qty;

      // Back-calculate discount2Amount from taxableAmount if d2Pct is missing/zero
      if (d2Pct === 0) {
        const taxableAmt = Number(item.taxableAmount) || 0;
        if (taxableAmt > 0) {
          const totalDiscountAmt = (baseMrp * qty) - taxableAmt;
          discount2Amount = Math.max(0, totalDiscountAmt - discount1Amount);
        }
      }

      return {
        ...item,
        name: item.name || 'Item',
        unit: item.unit || 'pcs',
        hsn: item.hsn || '',
        gstRate: item.gstRate || item.tax || 0,
        quantity: item.quantity || 0,
        price: item.price || item.rate || 0,
        amount: item.amount ?? undefined,
        discountAmount: item.discountAmount ?? item.discount ?? 0,
        discount1Amount,   // NEW
        discount2Amount,   // NEW
        discount1Percent: d1Pct,   // NEW
        discount2Percent: d2Pct,   // NEW
        // Ensure these exist for items too
        taxType: item.taxType || 'exclusive'
      };
    })
  };
};
export const generatePdfBlob = async (data: InvoiceData, withDuplicate: boolean = false): Promise<Blob> => {
  const result = await generatePdf(data, ACTION.BLOB, withDuplicate);

  // Ensure we actually got a Blob back
  if (result instanceof Blob) {
    return result;
  }

  throw new Error("Failed to generate PDF Blob");
};