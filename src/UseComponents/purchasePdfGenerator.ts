import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { ACTION } from '../enums';
import { printPdf } from '../lib/print/pdfPreviewPrint';
import { needsImageText, textToImage, NAME_IMG_W, installUnicodeText } from './textToImage';

// Purchase bill ka apna PDF generator. Sales wale A4/A5/Thermal generators se
// bilkul alag hai, unme koi change nahi.

export interface PurchasePdfData {
  printFormat?: 'A4' | 'A5' | 'THERMAL58' | 'THERMAL80';
  documentTitle?: string;
  taxType?: string; // 'inclusive' | 'exclusive' | 'exempt'
  companyName: string;
  companyAddress?: string;
  companyContact?: string;
  companyEmail?: string;
  companyGstin?: string;
  companyState?: string;
  companyLogoBase64?: string;
  supplier: { name: string; address?: string; phone?: string; gstin?: string };
  invoice: { number: string; date: string };
  transportDetails?: {
    transportName?: string;
    grRrNo?: string;
    grRrDate?: string;
    vehicleNo?: string;
    stationFrom?: string;
    pinCode?: string;
  };
  items: {
    sno: number;
    name: string;
    quantity: number;
    unit?: string;
    hsn?: string;
    mrp: number;
    rate: number;
    discount1Percent?: number;
    discount2Percent?: number;
    gstPercent?: number;
    taxableAmount: number;
    taxAmount: number;
    amount: number;
  }[];
  totalQuantity: number;
  totalMrp: number;
  summary: {
    taxable: number;
    gstInputCredit: number;
    roundOff: number;
    billDiscount: number;
    expenses?: number;
    narration?: string;
    total: number;
    savings: number;
  };
  finalAmount: number;
  paid: number;
  due: number;
}

type PdfAction = ACTION.DOWNLOAD | ACTION.PRINT | ACTION.BLOB;

const fmt = (n: number) =>
  Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// Sales bill jaisa: MRP column, Discount = row ka rupaye amount ((MRP - net rate) x qty)
type PdfItem = PurchasePdfData['items'][number];
const unitPrice = (it: PdfItem) => (it.mrp > 0 ? it.mrp : it.rate);   // MRP nahi hai to rate dikhao
const discAmt = (it: PdfItem) => (it.mrp > 0 ? Math.max(0, (it.mrp - it.rate) * it.quantity) : 0);
const priceHeading = (items: PdfItem[]) => (items.some(i => !(i.mrp > 0)) ? 'Price' : 'MRP');

const output = (doc: jsPDF, action: PdfAction, fileName: string): Blob | void => {
  if (action === ACTION.PRINT) {
    printPdf(doc, { fileName, title: fileName.replace(/\.pdf$/i, '') });
  } else if (action === ACTION.DOWNLOAD) {
    doc.save(fileName);
  } else {
    return doc.output('blob');
  }
};

// ───────────────────────── A4 / A5 ─────────────────────────
const generateBoxed = (data: PurchasePdfData, action: PdfAction, size: 'a4' | 'a5'): Blob | void => {
  const isA5 = size === 'a5';
  const doc = new jsPDF({ orientation: 'p', unit: 'mm', format: size, compress: true });
  installUnicodeText(doc);

  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = isA5 ? 6 : 10;
  const startX = margin;
  const endX = pageW - margin;
  const cw = endX - startX;
  const lh = isA5 ? 3.6 : 4.2;
  const showTax = (data.taxType || '').toLowerCase() !== 'exempt';

  doc.setDrawColor(0);
  doc.setTextColor(0);
  doc.setLineWidth(0.1);

  let y = margin;

  // ---- Header box ----
  doc.setFontSize(isA5 ? 7 : 8.5);
  const addrLines: string[] = data.companyAddress ? doc.splitTextToSize(data.companyAddress, cw - 44) : [];
  const hasPhone = !!(data.companyContact && String(data.companyContact).trim());
  const hasGstin = showTax && !!data.companyGstin;
  const headerH = 16 + addrLines.length * lh + (hasPhone ? lh : 0) + (hasGstin ? lh : 0) + 2;
  doc.rect(startX, y, cw, headerH);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(isA5 ? 9 : 10);
  doc.text((data.documentTitle || 'PURCHASE BILL').toUpperCase(), pageW / 2, y + 5, { align: 'center' });
  doc.setFontSize(isA5 ? 14 : 16);
  doc.text((data.companyName || '').toUpperCase(), pageW / 2, y + 11.5, { align: 'center' });

  if (data.companyLogoBase64) {
    try { doc.addImage(data.companyLogoBase64, 'JPEG', endX - 20, y + 7, 16, 12, undefined, 'FAST'); } catch { /* skip */ }
  }

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(isA5 ? 7 : 8.5);
  let hy = y + 16.5;
  if (addrLines.length) { doc.text(addrLines, pageW / 2, hy, { align: 'center' }); hy += addrLines.length * lh; }
  if (hasPhone) { doc.text(`Phone : ${data.companyContact}`, pageW / 2, hy, { align: 'center' }); hy += lh; }
  if (hasGstin) {
    doc.setFont('helvetica', 'bold');
    doc.text(`GSTIN : ${data.companyGstin}`, pageW / 2, hy, { align: 'center' });
    doc.setFont('helvetica', 'normal');
  }
  y += headerH;

  // ---- Supplier (left) + Bill details (right) ----
  const half = cw / 2;
  const supAddr: string[] = (data.supplier.address || '').trim()
    ? doc.splitTextToSize(data.supplier.address as string, half - 6)
    : [];
  const supLines = 1 + 1 + supAddr.length + ((data.supplier.phone || '').trim() ? 1 : 0)
    + (showTax && data.supplier.gstin ? 1 : 0);
  const partyH = Math.max(18, supLines * lh + 4);
  doc.rect(startX, y, cw, partyH);
  doc.line(startX + half, y, startX + half, y + partyH);

  let py = y + 5;
  doc.setFont('helvetica', 'bold');
  doc.text('Supplier :', startX + 2, py); py += lh;
  doc.text(data.supplier.name || '-', startX + 2, py); py += lh;
  doc.setFont('helvetica', 'normal');
  if (supAddr.length) { doc.text(supAddr, startX + 2, py); py += supAddr.length * lh; }
  if ((data.supplier.phone || '').trim()) { doc.text(`Phone : ${data.supplier.phone}`, startX + 2, py); py += lh; }
  if (showTax && data.supplier.gstin) { doc.text(`GSTIN : ${data.supplier.gstin}`, startX + 2, py); }

  const rx = startX + half + 2;
  doc.text(`Bill No.  :  ${data.invoice.number}`, rx, y + 5);
  doc.text(`Date      :  ${data.invoice.date}`, rx, y + 5 + lh);
  const taxLabel = (data.taxType || '').toLowerCase();
  doc.text(
    `GST        :  ${taxLabel === 'exempt' ? 'Exempt' : taxLabel === 'inclusive' ? 'Inclusive' : 'Exclusive'}`,
    rx, y + 5 + lh * 2,
  );
  y += partyH;

  // ---- Transport details row (optional, sales bill jaisa) ----
  const td = data.transportDetails;
  const hasTransport = !!(td && (td.transportName || td.grRrNo || td.vehicleNo || td.stationFrom || td.grRrDate || td.pinCode));
  if (hasTransport && td) {
    const trH = 10;
    const colW = cw / 3;
    doc.rect(startX, y, cw, trH);
    doc.setFontSize(7);
    const tCell = (label: string, value: string | undefined, x: number, yy: number, off: number) => {
      doc.setFont('helvetica', 'bold'); doc.text(label, x, yy);
      doc.setFont('helvetica', 'normal'); doc.text(value || '-', x + off, yy);
    };
    tCell('Transport :', td.transportName, startX + 2, y + 3.5, 22);
    tCell('GR/RR No :', td.grRrNo, startX + 2, y + 8, 22);
    tCell('GR/RR Date :', td.grRrDate, startX + colW + 2, y + 3.5, 24);
    tCell('Vehicle No :', td.vehicleNo, startX + colW + 2, y + 8, 24);
    tCell('Station From :', td.stationFrom, startX + colW * 2 + 2, y + 3.5, 27);
    tCell('PIN Code :', td.pinCode, startX + colW * 2 + 2, y + 8, 27);
    doc.setFont('helvetica', 'normal');
    y += trH;
  }

  // ---- Items table ----
  const nameImgs = data.items.map(it => (needsImageText(it.name) ? textToImage(it.name, NAME_IMG_W, 8, true) : null));

  const ph = priceHeading(data.items);
  // Sequence sales bill jaisa: ... MRP, Discount, Subtotal, GST, GST Amt, Amount
  const head = isA5
    ? ['S.N.', 'Product', 'Qty.', ph, 'Discount', ...(showTax ? ['GST (%)', 'GST Amt'] : []), 'Amount']
    : ['S.N.', 'Items', 'HSN', 'Qty', 'Unit', ph, 'Discount',
      ...(showTax ? ['Subtotal', 'GST', 'GST Amt'] : []), 'Amount'];

  const body = data.items.map((it, i) => {
    const nameCell = nameImgs[i] ? '' : it.name;
    const amount = fmt(showTax ? it.amount : it.taxableAmount);
    const disc = fmt(discAmt(it));
    const gst = `${it.gstPercent || 0}%`;
    return isA5
      ? [it.sno, nameCell, it.quantity, fmt(unitPrice(it)), disc,
      ...(showTax ? [gst, fmt(it.taxAmount)] : []), amount]
      : [it.sno, nameCell, it.hsn || '', it.quantity, it.unit || 'Pcs', fmt(unitPrice(it)), disc,
      ...(showTax ? [fmt(it.taxableAmount), gst, fmt(it.taxAmount)] : []), amount];
  });

  autoTable(doc, {
    startY: y,
    head: [head],
    body,
    theme: 'grid',
    styles: {
      fontSize: isA5 ? 7 : 8, cellPadding: 1, textColor: 0, lineColor: 0, lineWidth: 0.1,
      halign: 'center', valign: 'middle', fillColor: false,
    },
    headStyles: { fillColor: false, textColor: 0, fontStyle: 'bold', lineWidth: 0.1, lineColor: 0 },
    columnStyles: {
      0: { cellWidth: 8 },
      1: { halign: 'left', cellWidth: 'auto', minCellWidth: isA5 ? 28 : 40 },
      [head.length - 1]: { halign: 'right' },
    },
    margin: { left: margin, right: margin },
    didParseCell: (h: any) => {
      if (h.section === 'body' && h.column.index === 1 && nameImgs[h.row.index]) {
        const img = nameImgs[h.row.index]!;
        h.cell.styles.minCellWidth = img.widthMm + 2;
        h.cell.styles.minCellHeight = Math.max(h.cell.styles.minCellHeight || 0, img.heightMm + 3);
      }
    },
    didDrawCell: (h: any) => {
      if (h.section === 'body' && h.column.index === 1 && nameImgs[h.row.index]) {
        const img = nameImgs[h.row.index]!;
        doc.addImage(img.dataUrl, 'PNG', h.cell.x + 1, h.cell.y + (h.cell.height - img.heightMm) / 2, img.widthMm, img.heightMm);
      }
    },
  });

  // @ts-ignore
  let finalY: number = (doc as any).lastAutoTable.finalY;

  // ---- Totals row: Qty | MRP Value | Savings ----
  doc.rect(startX, finalY, cw, 6);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(isA5 ? 7 : 8);
  doc.text(`Total Qty : ${data.totalQuantity}`, startX + 2, finalY + 4.2);
  if (data.totalMrp > 0) {
    doc.text(`MRP Value : Rs. ${fmt(data.totalMrp)}`, pageW / 2, finalY + 4.2, { align: 'center' });
  }
  if (data.summary.savings > 0) {
    doc.text(`Savings (MRP - cost) : Rs. ${fmt(data.summary.savings)}`, endX - 2, finalY + 4.2, { align: 'right' });
  }
  doc.setFont('helvetica', 'normal');
  finalY += 6;

  // ---- Remarks box (Total Qty row ke turant neeche, full width) ----
  const narr = (data.summary.narration || '').trim();
  if (narr) {
    const narrImg = needsImageText(narr) ? textToImage(narr, cw - 18, 8) : null;
    const nLines: string[] = narrImg ? [] : doc.splitTextToSize(narr, cw - 18);
    const nH = narrImg ? narrImg.heightMm + 4 : nLines.length * 4 + 4;

    if (finalY + nH > pageH - margin) { doc.addPage(); finalY = margin; }
    doc.rect(startX, finalY, cw, nH);
    doc.setFontSize(isA5 ? 7 : 8);
    doc.setFont('helvetica', 'bold');
    doc.text('Remarks:', startX + 2, finalY + 4);
    doc.setFont('helvetica', 'normal');
    if (narrImg) {
      doc.addImage(narrImg.dataUrl, 'PNG', startX + 16, finalY + 2, narrImg.widthMm, narrImg.heightMm);
    } else {
      doc.text(nLines, startX + 16, finalY + 4);
    }
    finalY += nH;
  }

  // ---- Summary (right) ----
  const s = data.summary;
  const rows: { label: string; value: string; bold?: boolean }[] = [];
  if (showTax) {
    rows.push({ label: 'Taxable Amount', value: fmt(s.taxable) });
    rows.push({ label: 'GST (+)', value: fmt(s.gstInputCredit) });
  }
  if (s.billDiscount > 0) rows.push({ label: 'Bill Discount (-)', value: fmt(s.billDiscount) });
  if ((s.expenses || 0) > 0) rows.push({ label: 'Extra Expense (+)', value: fmt(s.expenses!) });
  if (Math.abs(s.roundOff) > 0.009) rows.push({ label: 'Round Off', value: fmt(s.roundOff) });
  rows.push({ label: 'TOTAL', value: fmt(data.finalAmount), bold: true });
  if (data.paid > 0 || data.due > 0) {
    rows.push({ label: 'Amount Paid (-)', value: fmt(data.paid) });
    rows.push({ label: 'Balance Payable', value: fmt(data.due), bold: true });
  }

  const rowH = 6;
  const needed = rows.length * rowH + 30;
  if (finalY + needed > pageH - margin) { doc.addPage(); finalY = margin; }

  const boxW = cw * (isA5 ? 0.55 : 0.45);
  const bx = endX - boxW;
  let sy = finalY + 2;
  doc.setFontSize(isA5 ? 8 : 9);
  rows.forEach(r => {
    doc.setFont('helvetica', r.bold ? 'bold' : 'normal');
    doc.rect(bx, sy, boxW, rowH);
    doc.text(r.label, bx + 2, sy + 4.2);
    doc.text(r.value, endX - 2, sy + 4.2, { align: 'right' });
    sy += rowH;
  });

  const contentBottom = Math.max(sy, finalY + 20);
  const footerTop = pageH - margin - 12;          // signature line ki fixed position
  if (contentBottom + 4 > footerTop) doc.addPage(); // content neeche tak aa gaya to naye page par
  const fy = footerTop;
  doc.setFontSize(isA5 ? 8 : 9);
  doc.setFont('helvetica', 'bold');
  doc.line(startX, fy, startX + 40, fy);
  doc.text('Received by', startX, fy + 4);
  doc.line(endX - 50, fy, endX, fy);
  doc.text('Authorised Signatory', endX, fy + 4, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.text('Computer generated purchase voucher - Powered by SELLAR.IN', pageW / 2, fy + 10, { align: 'center' });

  return output(doc, action, `Purchase_${data.invoice.number}.pdf`);
};

// ───────────────────────── THERMAL 58 / 80 ─────────────────────────
const generateThermal = (data: PurchasePdfData, action: PdfAction, paperW: 58 | 80): Blob | void => {
  const margin = 2;
  const cw = paperW - margin * 2;
  const colQty = margin + cw * 0.556;
  const colRate = margin + cw * 0.759;
  const colAmt = paperW - margin;
  const nameW = cw * (24 / 54);
  const showTax = (data.taxType || '').toLowerCase() !== 'exempt';

  // Pass 1: bahut lambe page par draw karke asli height nikalo. Pass 2: usi height ka page.
  const draw = (doc: jsPDF): number => {
    installUnicodeText(doc);
    const dash = (yy: number) => {
      doc.setLineWidth(0.1);
      (doc as any).setLineDash([1, 1], 0);
      doc.line(margin, yy, paperW - margin, yy);
      (doc as any).setLineDash([]);
    };
    let y = 5;

    doc.setFontSize(10); doc.setFont('helvetica', 'bold');
    doc.text((data.companyName || '').toUpperCase(), paperW / 2, y, { align: 'center' });
    y += 4;
    doc.setFontSize(7); doc.setFont('helvetica', 'normal');
    if (data.companyAddress) {
      const a = doc.splitTextToSize(data.companyAddress, cw);
      doc.text(a, paperW / 2, y, { align: 'center' }); y += a.length * 3;
    }
    if (data.companyContact) { doc.text(`Ph: ${data.companyContact}`, paperW / 2, y, { align: 'center' }); y += 3; }
    if (showTax && data.companyGstin) {
      doc.setFont('helvetica', 'bold');
      doc.text(`GSTIN: ${data.companyGstin}`, paperW / 2, y, { align: 'center' });
      doc.setFont('helvetica', 'normal'); y += 3;
    }
    y += 1; dash(y); y += 3.5;

    doc.setFont('helvetica', 'bold');
    doc.text((data.documentTitle || 'PURCHASE BILL').toUpperCase(), paperW / 2, y, { align: 'center' });
    y += 1.5; dash(y); y += 4;

    doc.setFont('helvetica', 'normal');
    doc.text(`Date: ${data.invoice.date}`, margin, y);
    doc.text(`Bill No: ${data.invoice.number}`, paperW - margin, y, { align: 'right' });
    y += 3.5;
    if (data.supplier.name) { doc.text(`Supplier: ${data.supplier.name.substring(0, 24)}`, margin, y); y += 3.5; }
    if (showTax && data.supplier.gstin) { doc.text(`GST No: ${data.supplier.gstin}`, margin, y); y += 3.5; }
    dash(y); y += 4;

    doc.setFont('helvetica', 'bold');
    doc.text('Particulars', margin, y);
    doc.text('Qty', colQty, y, { align: 'right' });
    doc.text(priceHeading(data.items), colRate, y, { align: 'right' });
    doc.text('Amount', colAmt, y, { align: 'right' });
    y += 2; dash(y); y += 4;

    doc.setFont('helvetica', 'normal');
    data.items.forEach(it => {
      const img = needsImageText(it.name) ? textToImage(it.name, nameW, 7) : null;
      const nameLines = doc.splitTextToSize(it.name, nameW);

      doc.text(String(it.quantity), colQty, y, { align: 'right' });
      doc.text(fmt(unitPrice(it)), colRate, y, { align: 'right' });
      doc.text(fmt(showTax ? it.amount : it.taxableAmount), colAmt, y, { align: 'right' });

      let rowY: number;
      if (img) {
        const top = y - 2.5;
        doc.addImage(img.dataUrl, 'PNG', margin, top, nameW, img.heightMm);
        rowY = Math.max(y + 1, top + img.heightMm) + 1;
      } else {
        doc.text(nameLines, margin, y);
        rowY = y + nameLines.length * 3;
      }

      // chhoti detail line: Disc (₹) | GST
      const parts: string[] = [];
      if (discAmt(it) > 0) parts.push(`Disc ${fmt(discAmt(it))}`);
      if (showTax && (it.gstPercent || 0) > 0) parts.push(`GST ${it.gstPercent}%`);
      if (parts.length) {
        doc.setFontSize(6);
        doc.text(parts.join(' | '), margin + 1, rowY);
        doc.setFontSize(7);
        rowY += 2.8;
      }
      y = rowY + 1.5;
    });
    y += 1;

    const line = (label: string, value: string, bold = false) => {
      doc.setFont('helvetica', bold ? 'bold' : 'normal');
      doc.text(label, colRate, y, { align: 'right' });
      doc.text(value, colAmt, y, { align: 'right' });
      y += 3.5;
    };
    const s = data.summary;
    doc.text(`Total Qty: ${data.totalQuantity}`, margin, y);
    if (showTax) line('Taxable :', fmt(s.taxable)); else y += 3.5;
    if (showTax) line('GST (+) :', fmt(s.gstInputCredit));
    if (s.billDiscount > 0) line('Discount (-) :', fmt(s.billDiscount));
    if (Math.abs(s.roundOff) > 0.009) line('Round Off :', fmt(s.roundOff));
    y += 0.5; dash(y); y += 4.5;

    doc.setFontSize(9); doc.setFont('helvetica', 'bold');
    doc.text('Total :', margin + cw * 0.704, y, { align: 'right' });
    doc.text(fmt(data.finalAmount), colAmt, y, { align: 'right' });
    y += 2; dash(y); y += 4;

    doc.setFontSize(7);
    if (data.paid > 0 || data.due > 0) {
      line('Paid :', fmt(data.paid));
      line('Balance Payable :', fmt(data.due), true);
      dash(y); y += 4;
    }
    if (data.totalMrp > 0 && s.savings > 0) {
      doc.setFont('helvetica', 'normal');
      doc.text(`Savings (MRP - cost): ${fmt(s.savings)}`, margin, y);
      y += 4;
    }

    doc.setFontSize(6); doc.setFont('helvetica', 'normal');
    doc.text('Purchase voucher - internal copy', paperW / 2, y, { align: 'center' }); y += 3;
    doc.setFontSize(5);
    doc.text('Powered by SELLAR.IN', paperW / 2, y, { align: 'center' });
    return y;
  };

  const probe = new jsPDF({ orientation: 'portrait', unit: 'mm', format: [paperW, 3000] });
  const endY = draw(probe);
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: [paperW, endY + 4] });
  draw(doc);

  return output(doc, action, `PurchaseReceipt_${data.invoice.number}.pdf`);
};

// ───────────────────────── Public API ─────────────────────────
export const generatePurchasePdf = async (
  data: PurchasePdfData,
  action: PdfAction = ACTION.DOWNLOAD,
): Promise<Blob | void> => {
  if (data.printFormat === 'THERMAL58') return generateThermal(data, action, 58);
  if (data.printFormat === 'THERMAL80') return generateThermal(data, action, 80);
  if (data.printFormat === 'A5') return generateBoxed(data, action, 'a5');
  return generateBoxed(data, action, 'a4');
};

export const generatePurchasePdfBlob = async (data: PurchasePdfData): Promise<Blob> => {
  const result = await generatePurchasePdf(data, ACTION.BLOB);
  if (result instanceof Blob) return result;
  throw new Error('Failed to generate purchase PDF blob');
};