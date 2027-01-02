import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { doc, getDoc } from 'firebase/firestore';
import { fetchCataloguePreviousBalance } from '../../../lib/partyBalance';
import { creditNoteUsedOf, creditNoteIssuedOf } from '../../../lib/creditNote';
import { db } from '../../../lib/Firebase';
import { storage } from '../../../lib/Firebase'; // Ensure 'storage' is exported from your Firebase config
import { getFirestoreOperations } from '../../../lib/ItemsFirebase';
import { ref, uploadBytes, getDownloadURL, deleteObject } from 'firebase/storage';
import { botMasterService } from '../../../Pages/Additional/Whatsapp/WhatsappApi';
import { sendCompanyWhatsappMessage } from '../../../Pages/Additional/Whatsapp/sendCompanyWhatsappMessage';
import { ROUTES } from '../../../constants/routes.constants';
import { State } from '../../../enums';
import { ACTION } from '../../../enums/action.enum';
import type { Item } from '../../../constants/models';
import type { Order } from '../orders.types';
import { CatalogueBill, prepareCatalogueBillData } from '../../CatalogueBill/CatalogueBill';
import { warmUpMobilePrint } from '../../../lib/print/pdfPreviewPrint';
import { isLitePlan } from '../../../constants/freePlan';

interface UseOrderCommunicationParams {
    currentUser: any;
    companyInfo: any;
    availableItems: Item[];
    catalogueWhatsappExtra: string;
    setModal: (modal: { message: string; type: State } | null) => void;
}

// ─── Shared bill-building helpers ───────────────────────────────────────────
// Previously each of handlePdfAction/handleSendWhatsapp/handleSendReminder
// independently reimplemented these two blocks. Consolidated here; see the
// notes on computeStatusAwareAmounts below for the one behavior change made
// while doing so (handleSendReminder's due-amount formula was a bug, fixed).

interface BillItem {
    sno: number;
    name: string;
    qty: number;
    unitMultiplier: number;
    tax: number;
    taxType?: string;
    mrp: number;
    price: number;
    total: number;
    imageBase64: string;
    discount: number;
    discount2: number;
    addOnLines?: { name: string; price?: number }[];
    itemPoints?: number;
}

// Builds the per-item array (with base64 images + discount-display math) used
// by the generated PDF. `availableItems`, when non-empty, enables the
// catalog-image fallback + "no image anywhere" warning that only
// handlePdfAction originally had — passing nothing (the default) reproduces
// handleSendWhatsapp/handleSendReminder's simpler behavior exactly.
const buildBillItems = async (
    items: Order['items'],
    convertImageUrlToBase64: (url: string, itemName: string) => Promise<string>,
    availableItems: Item[] = []
): Promise<BillItem[]> => {
    return Promise.all((items || []).map(async (item: any, index: number) => {
        const mrp = Number(item.mrp || 0);
        const salesPrice = Number(item.salesPrice || 0);
        const actualPrice = item.effectiveUnitPrice ?? item.customPrice ?? (salesPrice > 0 ? salesPrice : mrp);

        const catalogItem = availableItems.find(
            master => String(master.id) === String(item.itemId || item.id)
        );
        const catalogImageUrl = catalogItem?.imageUrl;

        let base64Image = "";
        // 1st try: order item ki apni image
        if (item.imageUrl) {
            base64Image = await convertImageUrlToBase64(item.imageUrl, item.name);
        }
        // 2nd try: order ki image nahi thi ya fetch fail hui -> catalogue ki image
        if (!base64Image && catalogImageUrl && catalogImageUrl !== item.imageUrl) {
            base64Image = await convertImageUrlToBase64(catalogImageUrl, item.name);
        }
        if (!base64Image) {
            console.warn(`⚠️ Item [${item.name}] has no image in either the order or the catalogue.`);
        }

        const basePriceForDiscount = mrp > 0 ? mrp : salesPrice;
        const storedDiscount2 = Number(item.discount2 ?? 0);
        let effectiveDiscount1 = Number(item.discount ?? 0);
        if (basePriceForDiscount > 0 && actualPrice > 0 && storedDiscount2 === 0) {
            effectiveDiscount1 = ((basePriceForDiscount - actualPrice) / basePriceForDiscount) * 100;
        }
        return {
            sno: index + 1,
            name: item.name,
            qty: item.quantity,
            unitMultiplier: item.unitMultiplier ?? 1,
            tax: item.tax ?? 0,
            taxType: item.taxType,
            mrp: mrp,
            price: actualPrice,
            total: actualPrice * item.quantity,
            imageBase64: base64Image,
            discount: Number(effectiveDiscount1.toFixed(2)),
            discount2: Number(item.discount2 ?? 0),
            addOnLines: item.addOnLines,
            itemPoints: Number(item.itemPoints) || 0,
        };
    }));
};

// Replaces handlePdfAction's old duplicated previous-balance fetch (it used
// to compute this twice — once into a dead `previousBalance` variable that
// was never read, once into `wpPreviousBalance` which was actually used).
// Only handlePdfAction calls this.
// Same figure the Catalogue Party Ledger shows for this customer (unpaid orders
// other than this one, skipping "Upcoming", + catalogue "due" opening balances,
// across merged numbers).
const fetchPreviousBalance = (
    companyId: string | undefined,
    customerPhone: string,
    excludeOrderId: string
): Promise<number> =>
    fetchCataloguePreviousBalance(companyId, customerPhone, excludeOrderId).catch((e) => {
        console.error('Previous balance fetch error:', e);
        return 0;
    });
// Customer's unused credit note balance (informational row on A4 bill).
// Same source as Sales/Journal: customers/{last 10 digits of phone}.creditBalance
const fetchCreditNoteBalance = async (
    companyId: string | undefined,
    customerPhone: string
): Promise<number> => {
    if (!companyId || !customerPhone) return 0;
    try {
        const phone = String(customerPhone).replace(/\D/g, '').slice(-10);
        if (!phone) return 0;
        const snap = await getDoc(doc(db, 'companies', companyId, 'customers', phone));
        return snap.exists() ? Number(snap.data().creditBalance || 0) : 0;
    } catch (e) {
        console.error('Credit note balance fetch error:', e);
        return 0;
    }
};
// business_info.name is where the company name is edited; companies/{id}.name
// (companyInfo) keeps the name from signup and goes stale after a rename.
// Same source Journal uses (getBusinessInfo), so the name always matches the PDF.
const resolveCompanyName = async (companyId: string, companyInfo: any): Promise<string> => {
    try {
        const info: any = await getFirestoreOperations(companyId).getBusinessInfo();
        return info?.name || companyInfo?.name || '';
    } catch {
        return companyInfo?.name || '';
    }
};

// The order-total/paid/due formula used for the generated bill and (as of
// this consolidation) the reminder message too. Treats a 'Paid' order as
// fully settled (dueAmount forced to 0) even if the stored paidAmount field
// is stale/lower than totalAmount.
//
// FIX: handleSendReminder previously used a different, non-status-aware
// formula (`due = max(0, totalAmount - paidAmount)` with no status check),
// meaning a 'Paid' order with a stale paidAmount could trigger a WhatsApp
// reminder claiming a balance was still due, even though the bill/list views
// would show it as settled. Unified on this formula so all three send flows
// agree.
const computeStatusAwareAmounts = (order: Order) => {
    const paidAmount = order.status === 'Paid' ? order.totalAmount : Number(order.paidAmount || 0);
    const dueAmount = order.status === 'Paid' ? 0 : Math.max(0, order.totalAmount - Number(order.paidAmount || 0));
    return { paidAmount, advancePaid: paidAmount, dueAmount };
};

interface BuildRawBillDataParams {
    order: Order;
    companyInfo: any;
    businessData: any;
    companyId: string | undefined;
    items: BillItem[];
    grandTotal: number;
    paidAmount: number;
    advancePaid: number;
    dueAmount: number;
    previousBalance?: number;
    creditNoteBalance?: number;
    billingExtras?: {
        billDiscount: number;
        extraExpenseName: string;
        extraExpenseAmount: number;
        extraExpenses: { name: string; amount: number }[];
    };
}

// Shapes the order into whatever prepareCatalogueBillData/CatalogueBill
// expect. previousBalance/billingExtras are omitted from the returned object
// entirely (not zeroed) when not passed, matching handleSendWhatsapp/
// handleSendReminder's original payload shape, which never included those keys.
const buildRawBillData = ({
    order,
    companyInfo,
    businessData,
    companyId,
    items,
    grandTotal,
    paidAmount,
    advancePaid,
    dueAmount,
    previousBalance,
    creditNoteBalance,
    billingExtras,
}: BuildRawBillDataParams): Record<string, any> => {
    const data: Record<string, any> = {
        companyId,
        companyName: companyInfo?.name || "",
        companyAddress: companyInfo?.address || "",
        companyPhone: companyInfo?.ownerPhoneNumber || "",
        placeOfSupply: order.shippingDetails?.state || "",
        companyGstin: businessData.gstin || "",
        panNumber: businessData.panNumber || "",
        msmeNumber: businessData.msmeUdyamNumber || "",

        bankName: businessData.bankName || "",
        accountName: businessData.accountHolderName || "",
        accountNumber: businessData.accountNumber || "",
        ifscCode: businessData.ifscCode || "",

        specialInstruction: order.specialInstruction || "",
        transportDetails: order.transportDetails || null,
        customer: {
            billing: {
                name: order.billingDetails?.name || order.userName || "Customer",
                phone: order.billingDetails?.phone || order.userLoginPhone || "",
                address: order.billingDetails?.address || "",
                city: order.billingDetails?.city || "",
                state: order.billingDetails?.state || "",
                gstin: order.billingDetails?.gstin || "",
            },
            shipping: {
                name: order.shippingDetails?.name || order.billingDetails?.name || "",
                phone: order.shippingDetails?.phone || "",
                address: order.shippingDetails?.address || "",
                city: order.shippingDetails?.city || order.billingDetails?.city || "",
                state: order.shippingDetails?.state || order.billingDetails?.state || "",
                gstin: order.shippingDetails?.gstin || "",
            },
        },

        order: {
            orderId: order.orderId,
            date: order.time,
        },

        // Bill-level scheme/tax mode as saved on the order at checkout/edit
        // time — without these, prepareCatalogueBillData (CatalogueBill.tsx)
        // has no choice but to fall back to the company's CURRENT live sales
        // settings, so a Composition-scheme order printed after the company
        // switches to Regular would silently reprint as Regular.
        gstScheme: order.gstScheme || "",
        taxType: order.taxType || "",

        // Loyalty points line (prepareCatalogueBillData decides whether to print it)
        loyalty: order.loyalty || null,
        partyNumber: order.billingDetails?.phone || order.userLoginPhone || "",

        items,

        grandTotal,
        paidAmount,
        advancePaid,
        dueAmount,
        // Settle-drawer se credit note se hua payment, aur return par issue hua credit note
        creditNoteUsed: creditNoteUsedOf((order as any).paymentMethods),
        creditNoteIssued: creditNoteIssuedOf(order),
        // Credit note ki apni row hai, isliye yahan sirf baaki methods
        paymentBreakdown: Object.entries((order as any).paymentMethods || {})
            .filter(([key, val]) => key !== 'due' && !/credit/i.test(key) && Number(val) > 0)
            .map(([key, val]) => ({
                label: key.toLowerCase() === 'upi' ? 'UPI' : key.charAt(0).toUpperCase() + key.slice(1),
                amount: Number(val),
            })),
    };

    if (previousBalance !== undefined) {
        data.previousBalance = previousBalance;
    }
    if (creditNoteBalance !== undefined) {
        data.creditNoteBalance = creditNoteBalance;
    }
    if (billingExtras) {
        data.billDiscount = billingExtras.billDiscount;
        data.extraExpenseName = billingExtras.extraExpenseName;
        data.extraExpenseAmount = billingExtras.extraExpenseAmount;
        data.extraExpenses = billingExtras.extraExpenses;
    }

    return data;
};

// Owns the "send/print/download bill" communication flow — moved verbatim
// from Orders.tsx (was the selectedOrderForAction/showQrModal/showPrintSubMenu/
// pdfLoadingOrderId/sendingPdf/billType state, the blobToBase64/convertImageUrlToBase64
// helpers, and handlePdfAction/handleSendWhatsapp/handleSendReminder).
export const useOrderCommunication = ({
    currentUser,
    companyInfo,
    availableItems,
    catalogueWhatsappExtra,
    setModal,
}: UseOrderCommunicationParams) => {
    const navigate = useNavigate();

    const [selectedOrderForAction, setSelectedOrderForAction] = useState<Order | null>(null);
    const [pdfLoadingOrderId, setPdfLoadingOrderId] = useState<string | null>(null);
    // Share ka apna loading state, taaki Print button ke saath na ghume
    const [sharingOrderId, setSharingOrderId] = useState<string | null>(null);
    const [showQrModal, setShowQrModal] = useState<Order | null>(null);
    const [sendingPdf, setSendingPdf] = useState(false);
    const [showPrintSubMenu, setShowPrintSubMenu] = useState(false);
    const [enableDuplicate, setEnableDuplicate] = useState(false);
    const [enableTriplicate, setEnableTriplicate] = useState(false);
    const [billType, setBillType] = useState<'estimate' | 'bill'>('bill');

    // Bill settings se duplicate / triplicate flags (shared doc: settings/bill)
    useEffect(() => {
        const fetchBillSettings = async () => {
            if (!currentUser?.companyId) return;
            try {
                const snap = await getDoc(doc(db, 'companies', currentUser.companyId, 'settings', 'bill'));
                if (snap.exists()) {
                    const d = snap.data();
                    // Purane docs mein enableDuplicate nahi hota: triplicate ON tha to duplicate ON maano
                    const dup = d.enableDuplicate ?? !!d.enableTriplicate;
                    setEnableDuplicate(dup);
                    setEnableTriplicate(dup && !!d.enableTriplicate);
                }
            } catch (err) {
                console.error('Error fetching bill settings for duplicate flag:', err);
            }
        };
        fetchBillSettings();
    }, [currentUser?.companyId]);

    // Phones: load the print helper in the background so Print opens faster.
    useEffect(() => warmUpMobilePrint(), []);

    const blobToBase64 = (blob: Blob): Promise<string> => {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(reader.result as string);
            reader.onerror = reject;
            reader.readAsDataURL(blob);
        });
    };

    const convertImageUrlToBase64 = async (url: string, itemName: string): Promise<string> => {
        if (!url) {
            console.warn(`⚠️ [${itemName}] No Image URL provided in the database.`);
            return "";
        }

        try {
            const cacheBuster = url + (url.includes('?') ? '&' : '?') + 'cb=' + new Date().getTime();
            const response = await fetch(cacheBuster, { mode: 'cors' });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const blob = await response.blob();
            return await blobToBase64(blob);
        } catch (err) {
            console.warn(`⚠️ [${itemName}] Direct fetch blocked. Trying Proxy...`);
            try {
                const proxyUrl = `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`;
                const proxyResponse = await fetch(proxyUrl);
                if (!proxyResponse.ok) throw new Error(`Proxy HTTP ${proxyResponse.status}`);
                const blob = await proxyResponse.blob();
                return await blobToBase64(blob);
            } catch (proxyErr) {
                console.error(`❌ [${itemName}] Both direct and proxy fetch failed.`);
                return "";
            }
        }
    };

    const handlePdfAction = async (Order: Order, action: ACTION, withDuplicate: boolean = false) => {
        setPdfLoadingOrderId(Order.id);

        try {
            const businessDocRef = doc(
                db,
                'companies',
                currentUser?.companyId || '',
                'business_info',
                currentUser?.companyId || ''
            );

            const businessSnap = await getDoc(businessDocRef);
            const businessData = businessSnap.exists() ? businessSnap.data() : {};

            const itemsWithBase64 = await buildBillItems(Order.items, convertImageUrlToBase64, availableItems);

            const customerPhone = (Order.billingDetails?.phone || Order.userLoginPhone || '').toString().trim();
            const previousBalance = await fetchPreviousBalance(currentUser?.companyId, customerPhone, Order.id);
            const creditNoteBalance = await fetchCreditNoteBalance(currentUser?.companyId, customerPhone);

            const { paidAmount, advancePaid, dueAmount } = computeStatusAwareAmounts(Order);

            const rawBillData = buildRawBillData({
                order: Order,
                companyInfo,
                businessData,
                companyId: currentUser?.companyId,
                items: itemsWithBase64,
                grandTotal: Order.totalAmount,
                paidAmount,
                advancePaid,
                dueAmount,
                previousBalance,
                creditNoteBalance,
                billingExtras: {
                    billDiscount: Number(Order.manualDiscount || 0),
                    extraExpenseName: (Order.expenses || []).map(e => e.name).join(', '),
                    extraExpenseAmount: (Order.expenses || []).reduce((sum, e) => sum + (parseFloat(String(e.amount)) || 0), 0),
                    extraExpenses: (Order.expenses || []).map(e => ({ name: e.name, amount: parseFloat(String(e.amount)) || 0 })),
                },
            });

            const preparedData = await prepareCatalogueBillData({
                ...rawBillData,
                isEstimate: billType === 'estimate',
                freePlanBill: isLitePlan(currentUser?.plan),
            });

            if (action === ACTION.PRINT) {
                await CatalogueBill(preparedData, "print", withDuplicate);
            } else if (action === ACTION.DOWNLOAD) {
                await CatalogueBill(preparedData, "download");
            }

        } catch (err) {
            console.error("❌ Catalogue bill error:", err);
        } finally {
            setPdfLoadingOrderId(null);
        }
    };

    const handleSendWhatsapp = async (Order: Order, extraMessage?: string) => {
        const phone = Order.userLoginPhone || Order.billingDetails?.phone || '';
        const name = Order.userName || Order.billingDetails?.name || 'Customer';

        if (!phone) {
            setModal({ message: "Customer phone number is missing.", type: State.ERROR });
            return;
        }

        setSendingPdf(true);

        try {
            if (!currentUser?.companyId) throw new Error("User context missing.");

            const businessDocRef = doc(db, 'companies', currentUser.companyId, 'business_info', currentUser.companyId);
            const businessSnap = await getDoc(businessDocRef);
            const businessData = businessSnap.exists() ? businessSnap.data() : {};

            const { botMasterToken, whatsappNumber } = businessData || {};

            if (!botMasterToken || !whatsappNumber) {
                setSendingPdf(false);
                setSelectedOrderForAction(null);
                navigate(ROUTES.WHATSAPP_PLAN || '/whatsapp-plans');
                return;
            }

            const itemsWithBase64 = await buildBillItems(Order.items, convertImageUrlToBase64, availableItems);
            const { paidAmount, advancePaid, dueAmount } = computeStatusAwareAmounts(Order);
            const creditNoteBalance = await fetchCreditNoteBalance(
                currentUser?.companyId,
                (Order.billingDetails?.phone || Order.userLoginPhone || '').toString().trim()
            );

            const rawBillData = buildRawBillData({
                order: Order,
                companyInfo,
                businessData,
                companyId: currentUser?.companyId,
                items: itemsWithBase64,
                grandTotal: Order.totalAmount,
                paidAmount,
                advancePaid,
                dueAmount,
                creditNoteBalance,
            });

            const preparedData = await prepareCatalogueBillData({
                ...rawBillData,
                isEstimate: billType === 'estimate',
                freePlanBill: isLitePlan(currentUser?.plan),
            });

            const pdfBlob = await CatalogueBill(preparedData, "blob");
            if (!pdfBlob) throw new Error("Failed to generate PDF Blob.");

            const safeNum = Order.orderId.replace(/[\/\\?%*:|"<>]/g, '-');
            const cleanName = `${safeNum}.pdf`;
            const storageRef = ref(storage, cleanName);
            await uploadBytes(storageRef, pdfBlob);

            const fileUrl = await getDownloadURL(storageRef);

            const amount = Order.totalAmount;
            const extraMsg = catalogueWhatsappExtra ? `\n\n${catalogueWhatsappExtra}` : '';
            const creditPart = extraMessage ? `\n\n${extraMessage}` : '';
            const message = `Hello ${name},\n\nHere is your order bill #${Order.orderId}.\nAmount: ${Number(amount).toLocaleString('en-IN', { style: 'currency', currency: 'INR' })}${creditPart}\n\nThank you!${extraMsg}`;

            const response = await botMasterService.sendPdfFromUrl(
                botMasterToken,
                whatsappNumber,
                phone,
                message,
                fileUrl,
                cleanName
            );

            let isSuccess = false;
            if (Array.isArray(response) && response.length > 0) {
                const res = response[0];
                if (res.status === 'sent' || res.status === 'delivered') isSuccess = true;
            } else if (response.status === 'sent' || response.status === 'success' || response.status === 200) {
                isSuccess = true;
            }

            if (isSuccess) {
                setModal({ message: "Invoice sent!", type: State.SUCCESS });
                setTimeout(async () => {
                    try { await deleteObject(storageRef); } catch (error) { console.warn("Auto-delete failed:", error); }
                }, 60000); // 1 minute cleanup
            } else {
                throw new Error("API reported failure.");
            }

        } catch (err) {
            console.error("WhatsApp Send Error:", err);
            setModal({ message: "Failed to send WhatsApp invoice.", type: State.ERROR });
        } finally {
            setSendingPdf(false);
            setSelectedOrderForAction(null);
        }
    };

    // Cloud counterpart of handleSendWhatsapp above — same PDF prep, sent
    // server-side (covers both the 'snapto' and 'sellar' tiers) as an
    // approved order-confirmation template instead of free-form text.
    const handleSendWhatsappSnapto = async (Order: Order) => {
        const phone = Order.userLoginPhone || Order.billingDetails?.phone || '';
        const name = Order.userName || Order.billingDetails?.name || 'Customer';

        if (!phone) {
            setModal({ message: "Customer phone number is missing.", type: State.ERROR });
            return;
        }

        setSendingPdf(true);

        try {
            if (!currentUser?.companyId) throw new Error("User context missing.");

            const businessDocRef = doc(db, 'companies', currentUser.companyId, 'business_info', currentUser.companyId);
            const businessSnap = await getDoc(businessDocRef);
            const businessData = businessSnap.exists() ? businessSnap.data() : {};

            const itemsWithBase64 = await buildBillItems(Order.items, convertImageUrlToBase64, availableItems);
            const { paidAmount, advancePaid, dueAmount } = computeStatusAwareAmounts(Order);
            const creditNoteBalance = await fetchCreditNoteBalance(
                currentUser?.companyId,
                (Order.billingDetails?.phone || Order.userLoginPhone || '').toString().trim()
            );

            const rawBillData = buildRawBillData({
                order: Order,
                companyInfo,
                businessData,
                companyId: currentUser?.companyId,
                items: itemsWithBase64,
                grandTotal: Order.totalAmount,
                paidAmount,
                advancePaid,
                dueAmount,
                creditNoteBalance,
            });

            const preparedData = await prepareCatalogueBillData({
                ...rawBillData,
                isEstimate: billType === 'estimate',
                freePlanBill: isLitePlan(currentUser?.plan),
            });

            const pdfBlob = await CatalogueBill(preparedData, "blob");
            if (!pdfBlob) throw new Error("Failed to generate PDF Blob.");

            const safeNum = Order.orderId.replace(/[\/\\?%*:|"<>]/g, '-');
            const cleanName = `${safeNum}.pdf`;
            const storageRef = ref(storage, cleanName);
            await uploadBytes(storageRef, pdfBlob);

            const fileUrl = await getDownloadURL(storageRef);
            const formattedAmount = Number(Order.totalAmount).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

            await sendCompanyWhatsappMessage({
                to: phone,
                messageType: 'order',
                fileUrl,
                templateVariables: [name, await resolveCompanyName(currentUser.companyId, companyInfo), 'order', Order.orderId, formattedAmount],
                refCollection: 'Orders',
                refId: Order.id,
            });

            setModal({ message: "Order sent via WhatsApp!", type: State.SUCCESS });
            setTimeout(async () => {
                try { await deleteObject(storageRef); } catch (error) { console.warn("Auto-delete failed:", error); }
            }, 60000);
        } catch (err: any) {
            console.error("WhatsApp Send Error:", err);
            setModal({ message: err?.message ? `Failed to send order: ${err.message}` : "Failed to send order.", type: State.ERROR });
        } finally {
            setSendingPdf(false);
            setSelectedOrderForAction(null);
        }
    };

    const handleSendReminder = async (Order: Order) => {
        const phone = Order.userLoginPhone || Order.billingDetails?.phone || '';
        const name = Order.userName || Order.billingDetails?.name || 'Customer';

        if (!phone) {
            setModal({ message: "Customer phone number is missing.", type: State.ERROR });
            return;
        }
        if (!currentUser?.companyId) return;

        setSendingPdf(true);

        try {
            const businessDocRef = doc(db, 'companies', currentUser.companyId, 'business_info', currentUser.companyId);
            const businessSnap = await getDoc(businessDocRef);
            const { botMasterToken, whatsappNumber } = businessSnap.data() || {};

            if (!botMasterToken || !whatsappNumber) {
                setSendingPdf(false);
                navigate(ROUTES.WHATSAPP_PLAN || '/whatsapp-plans');
                return;
            }

            // FIX: now uses the same status-aware formula as handlePdfAction/
            // handleSendWhatsapp (see computeStatusAwareAmounts above) instead
            // of a raw paidAmount/dueAmount calc that ignored order.status —
            // previously a 'Paid' order with a stale paidAmount field could
            // trigger a reminder claiming a balance was still due.
            const { paidAmount, dueAmount } = computeStatusAwareAmounts(Order);
            const total = Order.totalAmount;

            const dueAmt = dueAmount.toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
            const totalAmt = total.toLocaleString('en-IN', { style: 'currency', currency: 'INR' });

            const message = `Dear ${name},\n\nThis is a gentle reminder that an amount of ${dueAmt} is still due against your order #${Order.orderId} (Total: ${totalAmt}).\n\nKindly clear the due amount at your earliest convenience. Thank you!`;

            // --- Build the bill PDF, same prep as handlePdfAction/handleSendWhatsapp ---
            const businessData = businessSnap.exists() ? businessSnap.data() : {};

            const itemsWithBase64 = await buildBillItems(Order.items, convertImageUrlToBase64, availableItems);

            const rawBillData = buildRawBillData({
                order: Order,
                companyInfo,
                businessData,
                companyId: currentUser?.companyId,
                items: itemsWithBase64,
                grandTotal: total,
                paidAmount,
                advancePaid: paidAmount,
                dueAmount,
            });

            const preparedData = await prepareCatalogueBillData({
                ...rawBillData,
                isEstimate: billType === 'estimate',
                freePlanBill: isLitePlan(currentUser?.plan),
            });

            const pdfBlob = await CatalogueBill(preparedData, "blob");
            if (!pdfBlob) throw new Error("Failed to generate PDF Blob.");

            const safeNum = Order.orderId.replace(/[\/\\?%*:|"<>]/g, '-');
            const cleanName = `${safeNum}.pdf`;
            const storageRef = ref(storage, cleanName);
            await uploadBytes(storageRef, pdfBlob);

            const fileUrl = await getDownloadURL(storageRef);
            // -------------------------------------------------------------------------------

            const response = await botMasterService.sendPdfFromUrl(
                botMasterToken,
                whatsappNumber,
                phone,
                message,
                fileUrl,
                cleanName
            );

            let isSuccess = false;
            if (Array.isArray(response) && response.length > 0) {
                const res = response[0];
                if (res.status === 'sent' || res.status === 'delivered') isSuccess = true;
            } else if (response?.status === 'sent' || response?.status === 'success' || response?.status === 200) {
                isSuccess = true;
            }

            if (isSuccess) {
                setModal({ message: "Reminder sent via WhatsApp!", type: State.SUCCESS });
                setTimeout(async () => {
                    try { await deleteObject(storageRef); } catch (error) { console.warn("Auto-delete failed:", error); }
                }, 60000);
            } else {
                throw new Error("API reported failure.");
            }
        } catch (err) {
            console.error("Reminder Send Error:", err);
            setModal({ message: "Failed to send reminder.", type: State.ERROR });
        } finally {
            setSendingPdf(false);
        }
    };

    // Cloud counterpart of handleSendReminder above.
    const handleSendReminderSnapto = async (Order: Order) => {
        const phone = Order.userLoginPhone || Order.billingDetails?.phone || '';
        const name = Order.userName || Order.billingDetails?.name || 'Customer';

        if (!phone) {
            setModal({ message: "Customer phone number is missing.", type: State.ERROR });
            return;
        }
        if (!currentUser?.companyId) return;

        setSendingPdf(true);

        try {
            const businessDocRef = doc(db, 'companies', currentUser.companyId, 'business_info', currentUser.companyId);
            const businessSnap = await getDoc(businessDocRef);

            const { paidAmount, dueAmount } = computeStatusAwareAmounts(Order);
            const total = Order.totalAmount;

            const dueAmt = dueAmount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            const totalAmt = total.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

            const businessData = businessSnap.exists() ? businessSnap.data() : {};

            const itemsWithBase64 = await buildBillItems(Order.items, convertImageUrlToBase64, availableItems);

            const rawBillData = buildRawBillData({
                order: Order,
                companyInfo,
                businessData,
                companyId: currentUser?.companyId,
                items: itemsWithBase64,
                grandTotal: total,
                paidAmount,
                advancePaid: paidAmount,
                dueAmount,
            });

            const preparedData = await prepareCatalogueBillData({
                ...rawBillData,
                isEstimate: billType === 'estimate',
                freePlanBill: isLitePlan(currentUser?.plan),
            });

            const pdfBlob = await CatalogueBill(preparedData, "blob");
            if (!pdfBlob) throw new Error("Failed to generate PDF Blob.");

            const safeNum = Order.orderId.replace(/[\/\\?%*:|"<>]/g, '-');
            const cleanName = `${safeNum}.pdf`;
            const storageRef = ref(storage, cleanName);
            await uploadBytes(storageRef, pdfBlob);

            const fileUrl = await getDownloadURL(storageRef);

            await sendCompanyWhatsappMessage({
                to: phone,
                messageType: 'reminder',
                fileUrl,
                templateVariables: [name, await resolveCompanyName(currentUser.companyId, companyInfo), dueAmt, `order #${Order.orderId}`, totalAmt],
                refCollection: 'Orders',
                refId: Order.id,
            });

            setModal({ message: "Reminder sent via WhatsApp!", type: State.SUCCESS });
            setTimeout(async () => {
                try { await deleteObject(storageRef); } catch (error) { console.warn("Auto-delete failed:", error); }
            }, 60000);
        } catch (err: any) {
            console.error("Reminder Send Error:", err);
            setModal({ message: err?.message ? `Failed to send reminder: ${err.message}` : "Failed to send reminder.", type: State.ERROR });
        } finally {
            setSendingPdf(false);
        }
    };

    // Opens the OS share sheet with the order bill PDF attached (Web Share API, files).
    const handleSharePdf = async (Order: Order) => {
        if (!currentUser?.companyId) return;

        setSharingOrderId(Order.id);

        try {
            const businessDocRef = doc(db, 'companies', currentUser.companyId, 'business_info', currentUser.companyId);
            const businessSnap = await getDoc(businessDocRef);
            const businessData = businessSnap.exists() ? businessSnap.data() : {};

            const itemsWithBase64 = await buildBillItems(Order.items, convertImageUrlToBase64, availableItems);

            const customerPhone = (Order.billingDetails?.phone || Order.userLoginPhone || '').toString().trim();
            const [previousBalance, creditNoteBalance] = await Promise.all([
                fetchPreviousBalance(currentUser.companyId, customerPhone, Order.id),
                fetchCreditNoteBalance(currentUser.companyId, customerPhone),
            ]);

            const { paidAmount, advancePaid, dueAmount } = computeStatusAwareAmounts(Order);

            const rawBillData = buildRawBillData({
                order: Order,
                companyInfo,
                businessData,
                companyId: currentUser.companyId,
                items: itemsWithBase64,
                grandTotal: Order.totalAmount,
                paidAmount,
                advancePaid,
                dueAmount,
                previousBalance,
                creditNoteBalance,
                billingExtras: {
                    billDiscount: Number(Order.manualDiscount || 0),
                    extraExpenseName: (Order.expenses || []).map(e => e.name).join(', '),
                    extraExpenseAmount: (Order.expenses || []).reduce((sum, e) => sum + (parseFloat(String(e.amount)) || 0), 0),
                    extraExpenses: (Order.expenses || []).map(e => ({ name: e.name, amount: parseFloat(String(e.amount)) || 0 })),
                },
            });

            const preparedData = await prepareCatalogueBillData({
                ...rawBillData,
                isEstimate: billType === 'estimate',
                freePlanBill: isLitePlan(currentUser?.plan),
            });

            const pdfBlob = await CatalogueBill(preparedData, "blob");
            if (!pdfBlob) throw new Error("Failed to generate PDF Blob.");

            const safeNum = Order.orderId.replace(/[\/\\?%*:|"<>]/g, '-');
            const file = new File([pdfBlob], `${safeNum}.pdf`, { type: 'application/pdf' });

            if (!navigator.canShare || !navigator.canShare({ files: [file] })) {
                setModal({ message: 'Sharing PDF files is not supported on this device.', type: State.ERROR });
                return;
            }

            const name = Order.userName || Order.billingDetails?.name || 'Customer';
            const amountText = Number(Order.totalAmount).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
            const dueText = dueAmount > 0
                ? `\nBalance due: ${dueAmount.toLocaleString('en-IN', { style: 'currency', currency: 'INR' })}`
                : '';
            const companyName = await resolveCompanyName(currentUser.companyId, companyInfo);
            const from = companyName ? ` from ${companyName}` : '';

            await navigator.share({
                files: [file],
                title: `Order ${Order.orderId}`,
                text: `Hello ${name},\n\nHere is your order bill #${Order.orderId}${from}.\nAmount: ${amountText}${dueText}\n\nThank you!`,
            });
        } catch (err: any) {
            // User closed the share sheet: not an error
            if (err?.name !== 'AbortError') {
                console.error('Share PDF Error:', err);
                setModal({ message: 'Failed to share order bill PDF.', type: State.ERROR });
            }
        } finally {
            setSharingOrderId(null);
        }
    };

    return {
        selectedOrderForAction, setSelectedOrderForAction,
        pdfLoadingOrderId, setPdfLoadingOrderId,
        sharingOrderId,
        showQrModal, setShowQrModal,
        sendingPdf, setSendingPdf,
        showPrintSubMenu, setShowPrintSubMenu,
        enableDuplicate,
        enableTriplicate,
        billType, setBillType,
        handlePdfAction,
        handleSendWhatsapp,
        handleSendWhatsappSnapto,
        handleSendReminder,
        handleSendReminderSnapto,
        handleSharePdf,
    };
};
