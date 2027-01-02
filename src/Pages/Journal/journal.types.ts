import type { DocumentData } from 'firebase/firestore';
import type { PdfColumns, PdfExtras, PdfColumnLabels } from '../../Pages/utils/invcoiceColumns';
// ─── Sample data shown ONLY while the tutorial is running, so the screen
//     never looks empty behind the walkthrough tooltips ──────────────────
export interface InvoiceItem {
  id: string;
  name: string;
  quantity: number;
  finalPrice: number;
  mrp: number;
  barcode?: string;
  stock?: number;
  gst?: number;
  taxRate?: number;
  hsnSac?: string;
  effectiveUnitPrice?: number;
  unit?: string;
  discount?: number;
  discount2?: number;
  manualDiscount?: number;
  purchasePrice?: number;
  purchasediscount?: number;
  taxType?: string;
  taxAmount?: number;
  taxableAmount?: number;
  salesPrice?: number;
  discountPercentage?: number;
  addOnLines?: { name: string; price?: number }[];
  /** Item-specific points this line earns for the customer. */
  itemPoints?: number;
}

export interface Invoice {
  id: string;
  invoiceNumber: string;
  amount: number;
  time: string;
  status: 'Paid' | 'Unpaid';
  type: 'Debit' | 'Credit';
  partyName: string;
  partyNumber?: string;
  partyAddress?: string;
  partyGstin?: string;
  createdAt: Date;
  dueAmount?: number;
  /** YYYY-MM-DD by which the due is expected (optional). */
  dueDate?: string;
  items?: InvoiceItem[];
  /** As saved. Use keptPaymentMethods (lib/changeReturned) to show or add these up. */
  paymentMethods?: DocumentData;
  /** Change handed back to the customer (the bill doc's revDiscount). */
  changeReturned?: number;
  /** True when paymentMethods already has the change taken off (newer bills). */
  paymentsNetOfChange?: boolean;
  paymentHistory?: any[];
  returnHistory?: DocumentData[];
  returnedItemsSnapshot?: any[];
  salesmanId?: string | null;
  salesmanName?: string;
  manualDiscount?: number;
  taxType?: string;
  gstScheme?: string;
  subtotal?: number;
  taxAmount?: number;
  taxableAmount?: number;
  totalDiscount?: number;
  roundingOff?: number;
  voucherName?: string;
  shippingName?: string;
  shippingNumber?: string;
  shippingAddress?: string;
  shippingGST?: string;
  placeOfSupply?: string;
  expenses?: { name: string; amount: number }[];
  extraExpenseName?: string;
  extraExpenseAmount?: number;
  narration?: string;
  transportDetails?: {
    transportName?: string;
    grRrNo?: string;
    grRrDate?: string;
    vehicleNo?: string;
    stationFrom?: string;
    pinCode?: string;
  };
  /** What this bill did to the customer's loyalty points (see lib/loyalty.ts). */
  loyalty?: import('../../lib/loyalty').SaleLoyalty | null;
  /** Total item-specific points this bill gives the customer. */
  itemPointsTotal?: number;
  /** Set when the bill came from an Excel/CSV import. */
  isImported?: boolean;
  /** True for item-wise imported bills (they never moved stock). */
  readOnly?: boolean;
  importBatchId?: string;
}

export interface PdfData {
  printFormat?: 'A4' | 'A5' | 'THERMAL58' | 'THERMAL80';
  pdfColumns?: PdfColumns;
  pdfColumnLabels?: PdfColumnLabels;
  thermalColumns?: PdfColumns;
  pdfExtras?: PdfExtras;
  enableTriplicate?: boolean;
  enableItemImages?: boolean;
  enableWatermark?: boolean;
  /** The receipt printer has an auto-cutter: Bluetooth printing cuts after the bill. */
  printerAutoCut?: boolean;
  gstScheme: string;
  taxType: string;
  companyName: string;
  companyAddress: string;
  companyContact: string;
  companyEmail: string;
  companyLogoBase64?: string;
  signatureBase64: string;
  companyGstin: string;
  msmeNumber: string;
  panNumber: string;
  placeOfSupply?: string;
  companyState?: string;       // <-- ADD THIS
  billDiscount: number;
  discountDisplayFormat?: 'amount' | 'percentage';
  enableDiscount2?: boolean;
  upiId: string;
  billTo: {
    name: string;
    address: string;
    phone: string;
    gstin: string;
  };
  shipTo?: {
    name: string;
    address: string;
    phone: string;
    gstin?: string;
  };
  expenses: { name: string; amount: number }[];
  extraExpenseName?: string;
  extraExpenseAmount?: number;
  narration?: string;
  transportDetails?: {
    transportName?: string;
    grRrNo?: string;
    grRrDate?: string;
    vehicleNo?: string;
    stationFrom?: string;
    pinCode?: string;
  };
  invoice: {
    number: string;
    date: string;
    billedBy: string;
    roNumber: string;
  };
  items: any[];
  terms: string;
  finalAmount: number;
  advance?: number;
  due?: number;
  previousBalance?: number;
  creditNoteBalance?: number;
  /** Is bill ke payment me credit note se kitna adjust hua */
  creditNoteUsed?: number;
  /** Baaki payment methods (Cash, Card, UPI...) jo is bill me use hue, credit note aur due ke bina */
  paymentBreakdown?: { label: string; amount: number }[];
  /** Return ke baad is bill par kitna credit note issue hua */
  creditNoteIssued?: number;
  /** Bill return / exchange se badla gaya hai: PDF iska total rupee me round karta hai */
  returned?: boolean;
  /** Return par customer ko cash me wapas diya gaya amount (A4 bill par alag row) */
  cashRefunded?: number;
  loyalty?: import('../../UseComponents/loyaltyBillLine').BillLoyalty | null;
  isEstimate?: boolean;
  bankDetails: {
    accountName: string;
    accountNumber: string;
    bankName: string;
    ifsc: string;
  };
}

export const SAMPLE_INVOICES: Invoice[] = [
  {
    id: 'sample-1',
    invoiceNumber: 'INV-1001',
    amount: 2450,
    time: '10:45 AM, 07/07',
    status: 'Paid',
    type: 'Credit',
    partyName: 'Rahul Traders',
    partyNumber: '9876543210',
    createdAt: new Date(),
    dueAmount: 0,
    items: [
      { id: 'i1', name: 'Sample Item A', quantity: 2, finalPrice: 1200, mrp: 700, unit: 'Pcs' },
      { id: 'i2', name: 'Sample Item B', quantity: 1, finalPrice: 1250, mrp: 1250, unit: 'Pcs' },
    ],
    paymentMethods: { cash: 2450, due: 0 },
    paymentHistory: [],
    returnHistory: [],
  },
];
