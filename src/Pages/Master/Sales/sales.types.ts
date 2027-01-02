import type { SalesItem as OriginalSalesItem, QuantitySlab, AddOnOption, UnitConversion } from '../../../constants/models';

// Moved verbatim from Sales.tsx (was defined inline around L36-60). Extends
// the base SalesItem from constants/models with all the extra fields the
// Sales cart/calculator UI actually reads/writes.
export interface SalesItem extends OriginalSalesItem {
    isEditable: boolean;
    customPrice?: number | string;
    discount2?: number;
    taxableAmount?: number;
    taxAmount?: number;
    taxRate?: number;
    taxType?: 'inclusive' | 'exclusive' | 'none';
    itemTaxType?: 'inclusive' | 'exclusive' | null;
    purchasePrice: number;
    tax: number;
    itemGroupId: string;
    salesPrice: number;
    stock: number;
    amount: number;
    barcode: string;
    restockQuantity: number;
    productId: string;
       unit?: string;
    /** Alternate unit: the unit the cart shows quantity in ('box', 'gm'...). Missing = base unit. Quantity itself is always base. */
    qtyUnit?: string;
    unitConversion?: UnitConversion | null;
    unitMultiplier?: number;
    moq?: number;
    packetSize?: number | undefined;
    isCustomAmount?: boolean;
    isStagedCalcItem?: boolean;
    /** Quick-added on this bill: not in the catalogue yet, created when the bill is saved. */
    isNewItem?: boolean;
    addedAt?: number;   // 👈 NEW:
    tierId?: string;          // 👈 NEW — 
    tierLabel?: string;       // 👈 NEW — "Box of 10" 
    tierQuantity?: number;    // 👈 NEW — 
    quantitySlabs?: QuantitySlab[];  // copied from Item at add-to-cart time
    slabAutoPrice?: number;          // last auto-applied slab price; if customPrice differs, user overrode it
    addOns?: AddOnOption[];          // chosen add-ons (price already included in mrp/salesPrice of this line)
    addOnKey?: string;               // sorted add-on ids joined; same item + same key = same line
    addOnAmount?: number;            // add-ons total per 1 unit. Not part of mrp / discount
    addOnStock?: { itemId: string; qty: number }[]; // linked inventory items this line takes (saved on the invoice, used when the bill is edited)
    pointsPerUnit?: number;          // item's fixed points per unit, copied at add-to-cart time (snapshot)
    itemPoints?: number;             // points this line earns (pointsPerUnit × qty), saved on the bill
    // Customer-wise fixed pricing — set ONLY when the user taps Apply (never automatic)
    customerDiscountPct?: number;      // the agreed % (or effective % for a fixed net price)
    customerDiscountSource?: 'item' | 'category' | 'default';
    customerPricingFor?: string;       // customer doc id the price was applied for
    customerPricingName?: string;      // their name, for the "price set for X" flag
    customerTierId?: string;           // set when the price came from the customer's tier (Gold …)
    customerTierName?: string;
    customerPriceSkip?: string;        // cart-only: 'manual' (hand-edited) or a customer id the user reverted for
    preCustomerPrice?: number | string; // cart-only: price before Apply, restored by Revert
    preCustomerDiscount?: number;
    preCustomerDiscount2?: number;
}

// Formalized shape of the invoice/sale-data object built in
// handleSavePayment (the object passed to runTransaction's set/update for
// the `sales` collection) and consumed by preparePdfData/handleSendWhatsapp/
// handlePrintAction. Based only on fields actually read or written across
// those call sites in Sales.tsx — not an idealized schema. Kept with an
// index signature because a handful of optional/legacy fields (e.g. fields
// copied through from PaymentCompletionData, or added conditionally only in
// the "new invoice" vs "edit" branch of saveOperation) don't have a single
// consistent shape across every call site, and forcing them into named
// fields risked misrepresenting what's actually guaranteed to exist.
/** A tier that asks for a WhatsApp OTP: who allowed its price on the bill, and how. */
export interface SaleTierVerification {
    partyId: string;
    tierId: string;
    tierName: string;
    /** otp = customer gave the WhatsApp code; override = owner applied it without one. */
    method: 'otp' | 'override';
    at: string;          // ISO time
    by: string;          // uid
    byName?: string;
}

export interface SalesInvoice {
    id?: string;
    invoiceNumber?: string;
    createdAt?: any; // Date | Firestore Timestamp | serverTimestamp() sentinel, depending on call site
    updatedAt?: any;
    items: any[];
    subtotal?: number;
    discount?: number;
    manualDiscount?: number;
    /** Change handed back to the customer. */
    revDiscount?: number;
    /** paymentMethods hold the money kept (change already off). Older bills hold the money handed over. */
    paymentsNetOfChange?: boolean;
    roundOff?: number;
    taxableAmount?: number;
    taxAmount?: number;
    gstScheme?: string;
    taxType?: string;
    totalAmount?: number;
    amount?: number; // used in the lighter-weight `invoiceData` shape passed to preparePdfData after a fresh save
    paymentMethods?: Record<string, number> | any;
    dueAmount?: number;
    partyName?: string;
    partyNumber?: string;
    partyAddress?: string;
    partyGstin?: string;
    placeOfSupply?: string;
    shippingState?: string;
    shippingName?: string;
    shippingNumber?: string;
    shippingAddress?: string;
    shippingGST?: string;
    salesmanId?: string;
    salesmanName?: string;
    /** What this bill did to the customer's loyalty points (see lib/loyalty.ts). */
    loyalty?: (import('../../../lib/loyalty').SaleLoyalty & { balance?: number | null }) | null;
    /** How the customer's OTP-protected tier price was allowed on this bill (null when none). */
    tierVerification?: SaleTierVerification | null;
    /** Total item-specific points this bill gives the customer (sum of line itemPoints). */
    itemPointsTotal?: number;
    expenses?: { id?: string | number; name: string; amount: number }[];
    narration?: string;
    /** YYYY-MM-DD by which the due is expected (optional). */
    dueDate?: string;
    transportDetails?: any;
    userId?: string;
    companyId?: string;
    voucherName?: string;
    /** IST month ("2027-01") whose usage counter this bill bumped. Checked by firestore.rules. */
    usageMonth?: string;
    [key: string]: any;
}
