import { useState, useEffect } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { db, storage } from '../../../../lib/Firebase';
import { ref, uploadBytes, getDownloadURL, deleteObject } from 'firebase/storage';
import { ACTION, State } from '../../../../enums';
import { ROUTES } from '../../../../constants/routes.constants';
import { generatePdfBlob, generatePdf, compressImage } from '../../../../UseComponents/pdfGenerator';
import { getFirestoreOperations } from '../../../../lib/ItemsFirebase';
import { resolveCompanyLogoBase64 } from '../../../../Catalogue/hooks/useCompanyLogo';
import { botMasterService } from '../../../Additional/Whatsapp/WhatsappApi';
import { sendCompanyWhatsappMessage } from '../../../Additional/Whatsapp/sendCompanyWhatsappMessage';
import { calculatePdfItemDiscounts } from '../sales.calculations';
import type { SalesItem } from '../sales.types';
import { useOptionalLoyaltySettings } from '../../../../context/SettingsContext';
import { loyaltyForPrint } from '../../../../lib/loyalty';
import { fetchPosPreviousBalance } from '../../../../lib/partyBalance';
import { creditNoteUsedOf, creditNoteIssuedOf } from '../../../../lib/creditNote';
import { cashRefundedOf, paymentMethodsBeforeRefunds } from '../../../../lib/cashRefund';
import { warmUpMobilePrint } from '../../../../lib/print/pdfPreviewPrint';
import type { PrinterRoute } from '../../../../lib/print/bluetoothPrinter';
import { useBluetoothPrint } from '../../../../lib/print/useBluetoothPrint';
import { isLitePlan } from '../../../../constants/freePlan';
import { watermarkSetting } from '../../../../Components/pdfWatermark';

interface UseSalesCommunicationParams {
    currentUser: any;
    salesSettings: any;
    setModal: (modal: { message: string; type: State } | null) => void;
    navigate: (path: string) => void;
    setItems: React.Dispatch<React.SetStateAction<SalesItem[]>>;
}

// Owns the PDF/WhatsApp/print/QR communication flow — moved verbatim from
// Sales.tsx (was the sendingPdf/printingPdf/showPrintSubMenu/enableTriplicate/
// savedBillData state, the bill-settings-fetch effect that feeds
// enableTriplicate, and preparePdfData/handleSendWhatsapp/handlePrintAction/
// showSuccessModal/handleCloseQrModal). Mirrors Journal's
// useInvoiceCommunication.ts.
//
// `isDrawerOpen`/`setIsDrawerOpen` (the PaymentDrawer's open state) also live
// here rather than in useSalesPayment: showSuccessModal closes the drawer on
// a successful save, and handleSavePayment (in useSalesPayment) needs to call
// showSuccessModal — putting isDrawerOpen in useSalesPayment would have made
// the two hooks depend on each other's output at hook-creation time. Keeping
// it here and passing setIsDrawerOpen forward into useSalesPayment and
// useSalesCalculator (which also opens the drawer, from the checkout button)
// avoids that cycle. Behavior is unchanged — only which file declares the
// useState.
export const useSalesCommunication = ({
    currentUser,
    salesSettings,
    setModal,
    navigate,
    setItems,
}: UseSalesCommunicationParams) => {
    const [savedBillData, setSavedBillData] = useState<{ id: string, number: string, invoiceData?: any } | null>(null);
    const [sendingPdf, setSendingPdf] = useState(false);
    const [printingPdf, setPrintingPdf] = useState(false);
    const [sharingPdf, setSharingPdf] = useState(false);
    const [showPrintSubMenu, setShowPrintSubMenu] = useState(false);
    const [enableDuplicate, setEnableDuplicate] = useState(false);
    const [enableTriplicate, setEnableTriplicate] = useState(false);
    const [isDrawerOpen, setIsDrawerOpen] = useState(false);
    // UPI ID + payee name for the "Scan to pay" QR in the Bill saved modal
    const [upiPayee, setUpiPayee] = useState<{ upiId: string; payeeName: string }>({ upiId: '', payeeName: '' });
    const loyaltySettings = useOptionalLoyaltySettings();

    useEffect(() => {
        const fetchBillSettings = async () => {
            if (!currentUser?.companyId) return;
            try {
                const companyId = currentUser.companyId;
                const [snap, businessSnap] = await Promise.all([
                    getDoc(doc(db, 'companies', companyId, 'settings', 'bill')),
                    getDoc(doc(db, 'companies', companyId, 'business_info', companyId)),
                ]);
                const bill = snap.exists() ? snap.data() : {};
                const dup = bill.enableDuplicate ?? !!bill.enableTriplicate;
                setEnableDuplicate(dup);
                setEnableTriplicate(dup && !!bill.enableTriplicate);
                setUpiPayee({
                    upiId: String(bill.upiId || '').trim(),
                    payeeName: String((businessSnap.exists() && businessSnap.data().businessName) || ''),
                });
            } catch (err) {
                console.error('Error fetching bill settings for triplicate flag / UPI ID:', err);
            }
        };
        fetchBillSettings();
    }, [currentUser?.companyId]);

    // Phones: load the print helper in the background so Print opens faster.
    useEffect(() => warmUpMobilePrint(), []);

    // skipPhotos: receipt printers never print item photos, so don't download them
    // forPrint: the bill goes to the printer (not WhatsApp / Share), so it may carry the kitchen's KOT
    const preparePdfData = async (invoice: any, skipPhotos: boolean = false, forPrint: boolean = false) => {
        if (!currentUser?.companyId) return null;
        const dbOps = getFirestoreOperations(currentUser.companyId);
        const companyId = currentUser.companyId;
        // PERF: previous balance, credit note and loyalty used to be awaited one
        // after another inside the return object below, each starting only after
        // everything before it had finished. None depends on the others, so all
        // of them now start together with the bill data (same as Journal).
        const previousBalancePromise = fetchPosPreviousBalance(companyId, invoice.partyNumber, { id: invoice.id, kind: 'sale' });
        const creditNotePromise = (async (): Promise<number> => {
            if (!invoice.partyNumber) return 0;
            try {
                const phone = String(invoice.partyNumber).replace(/\D/g, '').slice(-10);
                if (!phone) return 0;
                const snap = await getDoc(doc(db, 'companies', companyId, 'customers', phone));
                return snap.exists() ? Number(snap.data().creditBalance || 0) : 0;
            } catch { return 0; }
        })();
        const loyaltyPromise = loyaltyForPrint(db, companyId, invoice, loyaltySettings);
        const [businessInfo, fetchedItems, billSettingsSnap, companyLogoBase64] = await Promise.all([
            dbOps.getBusinessInfo(),
            dbOps.syncItems(),
            getDoc(doc(db, 'companies', companyId, 'settings', 'bill')),
            resolveCompanyLogoBase64(companyId)
        ]);
        const billSettings = billSettingsSnap.exists() ? billSettingsSnap.data() : {};

        const populatedItems = await Promise.all((invoice.items || []).map(async (item: any, index: number) => {
            const fullItem = fetchedItems.find((fi: any) => fi.id === item.productId || fi.id === item.id);
            const finalTaxRate = item.taxRate || item.tax || fullItem?.tax || 0;
            // NEW: POS-Photos — sirf A4 format ke liye item image fetch + compress karo
            let imageBase64: string | undefined = undefined;
            if (!skipPhotos && billSettings.enableItemImages && (billSettings.posPrintFormat || 'A4') === 'A4') {
                const imageUrl = (fullItem as any)?.image || (fullItem as any)?.imageUrl || (fullItem as any)?.thumbnail || (fullItem as any)?.imageURL;
                if (imageUrl) {
                    try {
                        const res = await fetch(imageUrl);
                        const blob = await res.blob();
                        imageBase64 = await compressImage(blob);
                    } catch (e) {
                        console.error('Item image fetch failed for PDF:', e);
                    }
                }
            }
            // Journal ke preparePdfData jaisa pre-tax line amount (exclusive me finalPrice tax-inclusive hota hai)
            const qtyForPdf = Number(item.quantity) || 1;
            const resolvedTaxType = item.taxType || invoice.taxType || salesSettings?.taxType || '';
            let pdfLineAmount: number;
            if (resolvedTaxType === 'Exclusive' && item.taxableAmount) {
                pdfLineAmount = item.taxableAmount;
            } else if (item.effectiveUnitPrice && item.effectiveUnitPrice > 0) {
                pdfLineAmount = item.effectiveUnitPrice * qtyForPdf;
            } else if (item.finalPrice !== undefined && item.finalPrice !== null && item.finalPrice > 0) {
                pdfLineAmount = item.finalPrice;
            } else {
                pdfLineAmount = (Number(item.mrp) || 0) * qtyForPdf;
            }
            const { itemAmount, discount1Amount, discount2Amount, d1Pct, d2Pct, absoluteDiscount } =
                calculatePdfItemDiscounts({ ...item, finalPrice: pdfLineAmount });
            return {
                sno: index + 1,
                name: item.name,
                addOnLines: item.addOnLines,
                itemPoints: Number(item.itemPoints) || 0,
                quantity: item.quantity,
                unit: fullItem?.unit || item.unit || "Pcs",
                listPrice: item.mrp,
                gstPercent: finalTaxRate,
                hsn: fullItem?.hsnSac || item.hsnSac || "N/A",
                discountAmount: absoluteDiscount,
                discount1Amount,
                discount2Amount,
                discount1Percent: d1Pct,   // NEW
                discount2Percent: d2Pct,   // NEW
                amount: itemAmount,
                taxType: resolvedTaxType,
                taxAmount: item.taxAmount || 0,
                taxableAmount: item.taxableAmount || 0,
                imageBase64,
            };
        }));

        // Cash a return refunded is taken off `cash` by the save (below zero when the customer
        // paid by UPI/card): add it back to show what was paid, and print the refund on its own row
        const cashRefunded = cashRefundedOf(invoice as { returnHistory?: unknown });
        const paidMethods = paymentMethodsBeforeRefunds(invoice.paymentMethods, cashRefunded);

        return {
            printFormat: billSettings.posPrintFormat || 'A4',
            enableTriplicate: billSettings.enableTriplicate || false,
            enableItemImages: billSettings.enableItemImages || false, // NEW
            enableWatermark: watermarkSetting(currentUser?.plan, billSettings.enableWatermark),
            // Free plan bills print the standard layout (choosing columns, their names and rows is paid)
            pdfColumns: isLitePlan(currentUser?.plan) ? undefined : billSettings.pdfColumns,
            pdfColumnLabels: isLitePlan(currentUser?.plan) ? undefined : billSettings.pdfColumnLabels,
            thermalColumns: isLitePlan(currentUser?.plan) ? undefined : billSettings.thermalPdfColumns,
            pdfExtras: isLitePlan(currentUser?.plan) ? undefined : billSettings.pdfExtras,
            // KOT below printed 2-inch / 3-inch bills, when Bill Settings turns it on
            printKot: forPrint && !!billSettings.enableKot && /^THERMAL(58|80)$/.test(billSettings.posPrintFormat || ''),
            printerAutoCut: !!billSettings.printerAutoCut,
            // The bill's own saved scheme / tax mode; live settings only for bills saved without them
            gstScheme: invoice.gstScheme || salesSettings?.gstScheme || '',
            taxType: invoice.taxType || salesSettings?.taxType || '',
            enableDiscount2: salesSettings?.enableDiscount2 || false,
            upiId: billSettings.upiId || '',   //  ADDED: without this, QR never generates
            companyName: businessInfo?.name || 'Your Company',
            companyAddress: businessInfo?.address || 'Your Address',
            companyContact: businessInfo?.phoneNumber || 'Your Phone',
            companyEmail: businessInfo?.email || '',
            // Free plan bills: no shop logo and no custom terms (paid plans unlock them)
            companyLogoBase64: isLitePlan(currentUser?.plan) ? undefined : companyLogoBase64 || undefined,
            signatureBase64: billSettings.signatureBase64 || '',
            companyGstin: billSettings.companyGstin || businessInfo?.gstin || '',
            msmeNumber: billSettings.msmeNumber || '',
            panNumber: billSettings.panNumber || '',
            companyState: businessInfo?.state || '',
            placeOfSupply: invoice.placeOfSupply || '',
            billDiscount: invoice.manualDiscount || 0,
            discountDisplayFormat: billSettings?.discountDisplayFormat || 'amount',
            billTo: { name: invoice.partyName, address: invoice.partyAddress || '', phone: invoice.partyNumber || '', gstin: invoice.partyGstin || '' },
            shipTo: {
                name: invoice.shippingName || '',
                address: invoice.shippingAddress || '',
                phone: invoice.shippingNumber || '',
                gstin: invoice.shippingGST || '',
            },
            narration: invoice.narration || '',
            transportDetails: invoice.transportDetails || undefined,
            invoice: {
                number: invoice.invoiceNumber,
                date: new Date(invoice.createdAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: 'numeric', hour12: true }),
                billedBy: salesSettings?.enableSalesmanSelection ? (invoice.salesmanName || 'N/A') : '',
                roNumber: '',
            },
            items: populatedItems,
            // Strictly from Bill Settings — no hardcoded fallback text.
            // settings/bill is auto-provisioned with real defaults the first
            // time any user from the company loads the app (see
            // SettingsContext.tsx), so this is reliably populated by print time.
            terms: isLitePlan(currentUser?.plan) ? '' : billSettings.posTermsAndConditions || '',
            finalAmount: invoice.amount,
            expenses: invoice.expenses || [],
            advance: (() => {
                // Cash refunded by a return is added back; it prints on its own row (cashRefunded)
                const total = Object.entries(paidMethods)
                    .filter(([k]) => k !== 'due')
                    .reduce((s, [, v]) => s + (Number(v) || 0), 0);
                return total > 0 ? total : 0;
            })(),
            due: invoice.dueAmount || 0,
            creditNoteUsed: creditNoteUsedOf(invoice.paymentMethods),
            creditNoteIssued: creditNoteIssuedOf(invoice),
            cashRefunded,
            returned: ((invoice as { returnHistory?: unknown[] }).returnHistory || []).length > 0,
            // Credit note ki apni row hai, isliye yahan sirf baaki methods
            paymentBreakdown: Object.entries(paidMethods)
                .filter(([key, val]) => key !== 'due' && !/credit/i.test(key) && Number(val) > 0)
                .map(([key, val]) => ({
                    label: key.toLowerCase() === 'upi' ? 'UPI' : key.charAt(0).toUpperCase() + key.slice(1),
                    amount: Number(val),
                })),
            // Same figure the Party Ledger shows (net of purchase dues, merged numbers)
            previousBalance: await previousBalancePromise,
            // Credit note balance (informational row on A4 bill)
            creditNoteBalance: await creditNotePromise,
            loyalty: await loyaltyPromise,
            bankDetails: {
                accountName: billSettings.accountName || businessInfo?.accountHolderName,
                accountNumber: billSettings.accountNumber || businessInfo?.accountNumber,
                bankName: billSettings.bankName || businessInfo?.bankName,
                ifsc: billSettings.ifscCode || '',
            }
        };
    };

    const handleSendWhatsapp = async (invoice: any) => {
        if (!invoice.partyNumber) {
            setModal({ message: "Customer phone number is missing.", type: State.ERROR });
            return;
        }
        setSendingPdf(true);
        try {
            if (!currentUser?.companyId || !currentUser?.uid) throw new Error("User context missing.");

            const businessDocRef = doc(db, 'companies', currentUser.companyId, 'business_info', currentUser.companyId);
            const businessSnap = await getDoc(businessDocRef);
            const { botMasterToken, whatsappNumber } = businessSnap.data() || {};

            if (!botMasterToken || !whatsappNumber) {
                setSendingPdf(false);
                navigate(ROUTES.WHATSAPP_PLAN);
                return;
            }

            const dataForPdf = await preparePdfData(invoice);
            if (!dataForPdf) throw new Error("Failed to prepare invoice data.");
            const pdfBlob = await generatePdfBlob(dataForPdf);

            const safeNum = invoice.invoiceNumber.replace(/[\/\\?%*:|"<>]/g, '-');
            const cleanName = `${safeNum}.pdf`;
            const storageRef = ref(storage, cleanName);
            await uploadBytes(storageRef, pdfBlob);

            const fileUrl = await getDownloadURL(storageRef);
            // --- NEW: Fetch the extra message from bill settings ---
            const billSettingsSnap = await getDoc(doc(db, 'companies', currentUser.companyId, 'settings', 'bill'));
            const billSettingsData = billSettingsSnap.exists() ? billSettingsSnap.data() : {};
            const resolvedExtraMessage = billSettingsData.posWhatsappExtraMessage || '';
            const extraMsg = resolvedExtraMessage ? `\n\n${resolvedExtraMessage}` : '';
            // -------------------------------------------------------

            // Append the extraMsg to the end of your standard message
            const message = `Hello ${invoice.partyName},\n\nHere is your invoice #${invoice.invoiceNumber}.\nAmount: ${invoice.amount.toLocaleString('en-IN', { style: 'currency', currency: 'INR' })}\n\nThank you!${extraMsg}`;
            const response = await botMasterService.sendPdfFromUrl(botMasterToken, whatsappNumber, invoice.partyNumber, message, fileUrl, cleanName);

            let isSuccess = false;
            if (Array.isArray(response) && response.length > 0) {
                if (response[0].status === 'sent' || response[0].status === 'delivered') isSuccess = true;
            } else if (response?.status === 'sent' || response?.status === 'success' || response?.status === 200) {
                isSuccess = true;
            }

            if (isSuccess) {
                setModal({ message: "Invoice sent via WhatsApp!", type: State.SUCCESS });
                setSavedBillData(null);
                setTimeout(async () => {
                    try { await deleteObject(storageRef); } catch (e) { console.warn("Could not auto-delete:", e); }
                }, 60000);
            } else {
                throw new Error("API reported failure.");
            }
        } catch (err: any) {
            console.error("WhatsApp Send Error:", err?.code, err?.message);
            setModal({ message: "Failed to send invoice via WhatsApp. Please try again.", type: State.ERROR });
        } finally {
            setSendingPdf(false);
        }
    };

    // Cloud counterpart of handleSendWhatsapp above — sends the same bill
    // PDF, server-side (covers both the 'snapto' and 'sellar' tiers), via an
    // approved WhatsApp template instead of free-form text.
    const handleSendWhatsappSnapto = async (invoice: any) => {
        if (!invoice.partyNumber) {
            setModal({ message: "Customer phone number is missing.", type: State.ERROR });
            return;
        }
        setSendingPdf(true);
        try {
            if (!currentUser?.companyId) throw new Error("User context missing.");

            const dataForPdf = await preparePdfData(invoice);
            if (!dataForPdf) throw new Error("Failed to prepare invoice data.");
            const pdfBlob = await generatePdfBlob(dataForPdf);

            const safeNum = invoice.invoiceNumber.replace(/[\/\\?%*:|"<>]/g, '-');
            const cleanName = `${safeNum}.pdf`;
            const storageRef = ref(storage, cleanName);
            await uploadBytes(storageRef, pdfBlob);

            const fileUrl = await getDownloadURL(storageRef);
            const formattedAmount = invoice.amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

            await sendCompanyWhatsappMessage({
                to: invoice.partyNumber,
                messageType: 'invoice',
                fileUrl,
                templateVariables: [invoice.partyName, dataForPdf.companyName || '', 'invoice', invoice.invoiceNumber, formattedAmount],
                refCollection: 'sales',
                refId: invoice.id,
            });

            setModal({ message: "Invoice sent via WhatsApp!", type: State.SUCCESS });
            setSavedBillData(null);
            setTimeout(async () => {
                try { await deleteObject(storageRef); } catch (e) { console.warn("Could not auto-delete:", e); }
            }, 60000);
        } catch (err: any) {
            console.error("WhatsApp Send Error:", err);
            setModal({ message: err?.message ? `Failed to send invoice: ${err.message}` : "Failed to send invoice.", type: State.ERROR });
        } finally {
            setSendingPdf(false);
        }
    };

    const handlePrintAction = async (invoice: any, withDuplicate: boolean = false) => {
        setShowPrintSubMenu(false);
        setPrintingPdf(true);
        try {
            const dataForPdf = await preparePdfData(invoice, false, true);
            if (dataForPdf) {
                await generatePdf(dataForPdf, ACTION.PRINT, withDuplicate);
            } else {
                throw new Error("Could not prepare PDF data");
            }
        } catch (err) {
            console.error('Failed to print PDF:', err);
            setModal({ message: 'Failed to print invoice. Please try again.', type: State.ERROR });
        } finally {
            setPrintingPdf(false);
        }
    };

    const { bluetoothPrintStatus, connectAhead, printOverBluetooth, forgetBuiltBill } = useBluetoothPrint(setModal);
    useEffect(() => {
        if (!savedBillData) forgetBuiltBill();
    }, [savedBillData, forgetBuiltBill]);

    const handleBluetoothPrint = (invoice: Parameters<typeof preparePdfData>[0], route: PrinterRoute, connecting?: Promise<void>) =>
        printOverBluetooth(route, [invoice], () => preparePdfData(invoice, true, true), connecting);

    // Opens the OS share sheet with the bill PDF attached (same as Journal's handleSharePdf).
    const handleSharePdf = async (invoice: any) => {
        if (!currentUser?.companyId) return;
        setSharingPdf(true);
        try {
            const dataForPdf = await preparePdfData(invoice);
            if (!dataForPdf) throw new Error('Could not prepare PDF data');

            const pdfBlob = await generatePdfBlob(dataForPdf);
            const safeNum = String(invoice.invoiceNumber).replace(/[\/\\?%*:|"<>]/g, '-');
            const file = new File([pdfBlob], `${safeNum}.pdf`, { type: 'application/pdf' });

            if (!navigator.canShare || !navigator.canShare({ files: [file] })) {
                setModal({ message: 'Sharing PDF files is not supported on this device.', type: State.ERROR });
                return;
            }

            const amountText = Number(invoice.amount || 0).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
            const dueAmt = Number(invoice.dueAmount || 0);
            const dueText = dueAmt > 0
                ? `\nBalance due: ${dueAmt.toLocaleString('en-IN', { style: 'currency', currency: 'INR' })}`
                : '';
            const from = dataForPdf.companyName ? ` from ${dataForPdf.companyName}` : '';

            await navigator.share({
                files: [file],
                title: `Bill ${invoice.invoiceNumber}`,
                text: `Hello ${invoice.partyName || 'Customer'},\n\nHere is your invoice #${invoice.invoiceNumber}${from}.\nAmount: ${amountText}${dueText}\n\nThank you!`,
            });
        } catch (err: any) {
            // User closed the share sheet: not an error
            if (err?.name !== 'AbortError') {
                console.error('Share PDF Error:', err);
                setModal({ message: 'Failed to share bill PDF.', type: State.ERROR });
            }
        } finally {
            setSharingPdf(false);
        }
    };

    const showSuccessModal = (message: string, navigateTo?: string) => {
        sessionStorage.removeItem('sales_cart_draft');
        sessionStorage.removeItem('sales_tax_mode_draft');
        sessionStorage.removeItem('sales_salesman_draft');
        setIsDrawerOpen(false);
        setModal({ message, type: State.SUCCESS });
        setTimeout(() => { setModal(null); if (navigateTo) navigate(navigateTo); else if (!salesSettings?.copyVoucherAfterSaving) setItems([]); }, 1500);
    };
    const handleCloseQrModal = () => { setSavedBillData(null); };

    return {
        savedBillData, setSavedBillData,
        sendingPdf, setSendingPdf,
        printingPdf, setPrintingPdf,
        sharingPdf,
        showPrintSubMenu, setShowPrintSubMenu,
        enableDuplicate,
        enableTriplicate,
        upiPayee,
        isDrawerOpen, setIsDrawerOpen,
        preparePdfData,
        handleSendWhatsapp,
        handleSendWhatsappSnapto,
        handlePrintAction,
        bluetoothPrintStatus,
        connectAhead,
        handleBluetoothPrint,
        handleSharePdf,
        showSuccessModal,
        handleCloseQrModal,
    };
};
