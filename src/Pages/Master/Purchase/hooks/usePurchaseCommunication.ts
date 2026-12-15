import { useEffect, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../../../../lib/Firebase';
import { ACTION, State } from '../../../../enums';
import {
    generatePurchasePdf,
    generatePurchasePdfBlob,
    type PurchasePdfData,
} from '../../../../UseComponents/purchasePdfGenerator';
import { getFirestoreOperations } from '../../../../lib/ItemsFirebase';
import { resolveCompanyLogoBase64 } from '../../../../Catalogue/hooks/useCompanyLogo';
import { warmUpMobilePrint } from '../../../../lib/print/pdfPreviewPrint';

interface Params {
    currentUser: any;
    purchaseSettings: any;
    setModal: (modal: { message: string; type: State } | null) => void;
}

export type SavedPurchaseData = { id: string; number: string; invoiceData: any };

// Firestore Timestamp ya Date, dono handle
const toDateSafe = (v: any): Date => (v?.toDate ? v.toDate() : new Date(v));
const n = (v: any) => Number(v) || 0;

export const usePurchaseCommunication = ({ currentUser, setModal }: Params) => {
    const [savedPurchaseData, setSavedPurchaseData] = useState<SavedPurchaseData | null>(null);
    const [printingPdf, setPrintingPdf] = useState(false);
    const [sharingPdf, setSharingPdf] = useState(false);

    const preparePurchasePdfData = async (purchase: any): Promise<PurchasePdfData | null> => {
        if (!currentUser?.companyId) return null;
        const companyId = currentUser.companyId;
        const dbOps = getFirestoreOperations(companyId);
        const [businessInfo, fetchedItems, billSnap, logo] = await Promise.all([
            dbOps.getBusinessInfo(),
            dbOps.syncItems(),
            getDoc(doc(db, 'companies', companyId, 'settings', 'bill')),
            resolveCompanyLogoBase64(companyId),
        ]);
        const billSettings = billSnap.exists() ? billSnap.data() : {};

        const items = (purchase.items || []).map((item: any, index: number) => {
            const full = fetchedItems.find((fi: any) => fi.id === item.productId || fi.id === item.id);
            const qty = n(item.quantity) || 1;
            const rate = n(item.purchasePrice);
            const taxable = n(item.taxableAmount) || rate * qty;
            const taxAmt = n(item.taxAmount);
            return {
                sno: index + 1,
                name: item.name,
                quantity: qty,
                unit: full?.unit || item.unit || 'Pcs',
                hsn: full?.hsnSac || item.hsnSac || 'N/A',
                mrp: n(item.mrp),
                rate,                                              // net purchase rate
                discount1Percent: n(item.purchasediscount ?? item.discount),
                discount2Percent: n(item.purchasediscount2),
                gstPercent: n(item.taxRate),
                taxableAmount: taxable,
                taxAmount: taxAmt,
                amount: n(item.finalPrice) || taxable + taxAmt,    // taxable + GST
            };
        });

        const pm = purchase.paymentMethods || {};
        const paid = Object.entries(pm)
            .filter(([k]) => k !== 'due')
            .reduce((s, [, v]) => s + n(v), 0);

        return {
            documentTitle: purchase.voucherName || 'Purchase Bill',
            printFormat: (billSettings.posPrintFormat || 'A4') as PurchasePdfData['printFormat'],
            taxType: purchase.taxType || 'inclusive',

            companyName: businessInfo?.name || 'Your Company',
            companyAddress: businessInfo?.address || '',
            companyContact: businessInfo?.phoneNumber || '',
            companyEmail: businessInfo?.email || '',
            companyGstin: billSettings.companyGstin || businessInfo?.gstin || '',
            companyState: businessInfo?.state || '',
            companyLogoBase64: logo || undefined,

            supplier: {
                name: purchase.partyName || '',
                address: purchase.partyAddress || '',
                phone: purchase.partyNumber || '',
                gstin: purchase.partyGstin || '',
            },
                        invoice: {
                number: purchase.invoiceNumber,
                date: toDateSafe(purchase.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }),
            },
            transportDetails: purchase.transportDetails || undefined,

            items,
            totalQuantity: items.reduce((s: number, i: any) => s + i.quantity, 0),
            totalMrp: items.reduce((s: number, i: any) => s + i.mrp * i.quantity, 0),

            summary: {
                taxable: n(purchase.taxableAmount),
                gstInputCredit: n(purchase.taxAmount),
                roundOff: n(purchase.roundingOff),
                billDiscount: n(purchase.manualDiscount),
                expenses: (purchase.expenses || []).reduce((s: number, e: any) => s + n(e.amount), 0),
                narration: purchase.narration || '',
                total: n(purchase.totalAmount),
                savings: n(purchase.totalDiscount),  // MRP - cost
            },
            finalAmount: n(purchase.totalAmount),
            paid,
            due: n(pm.due),
        };
    };

    // Phones: load the print helper in the background so Print opens faster.
    useEffect(() => warmUpMobilePrint(), []);

    const handlePrintAction = async (purchase: any) => {
        setPrintingPdf(true);
        try {
            const data = await preparePurchasePdfData(purchase);
            if (!data) throw new Error('Could not prepare PDF data');
            await generatePurchasePdf(data, ACTION.PRINT);
        } catch (err) {
            console.error('Failed to print purchase PDF:', err);
            setModal({ message: 'Failed to print purchase bill. Please try again.', type: State.ERROR });
        } finally {
            setPrintingPdf(false);
        }
    };

    const handleSharePdf = async (purchase: any) => {
        setSharingPdf(true);
        try {
            const data = await preparePurchasePdfData(purchase);
            if (!data) throw new Error('Could not prepare PDF data');
            const blob = await generatePurchasePdfBlob(data);
            const safeNum = String(purchase.invoiceNumber).replace(/[\/\\?%*:|"<>]/g, '-');
            const file = new File([blob], `${safeNum}.pdf`, { type: 'application/pdf' });

            if (!navigator.canShare || !navigator.canShare({ files: [file] })) {
                setModal({ message: 'Sharing PDF files is not supported on this device.', type: State.ERROR });
                return;
            }
            await navigator.share({
                files: [file],
                title: `Purchase ${purchase.invoiceNumber}`,
                text: `Purchase bill #${purchase.invoiceNumber}${purchase.partyName ? ` - ${purchase.partyName}` : ''}`,
            });
        } catch (err: any) {
            if (err?.name !== 'AbortError') {
                console.error('Share purchase PDF error:', err);
                setModal({ message: 'Failed to share purchase bill PDF.', type: State.ERROR });
            }
        } finally {
            setSharingPdf(false);
        }
    };

    return {
        savedPurchaseData, setSavedPurchaseData,
        printingPdf, sharingPdf,
        preparePurchasePdfData,
        handlePrintAction,
        handleSharePdf,
    };
};