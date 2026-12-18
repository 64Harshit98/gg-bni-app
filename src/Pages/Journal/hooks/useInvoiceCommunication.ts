import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { doc, getDoc } from 'firebase/firestore';
import { db, storage } from '../../../lib/Firebase';
import { ref, uploadBytes, getDownloadURL, deleteObject } from 'firebase/storage';
import { State, ACTION } from '../../../enums';
import { ROUTES } from '../../../constants/routes.constants';
import { generatePdf, generatePdfBlob, compressImage } from '../../../UseComponents/pdfGenerator';
import { getFirestoreOperations } from '../../../lib/ItemsFirebase';
import { resolveCompanyLogoBase64 } from '../../../Catalogue/hooks/useCompanyLogo';
import { botMasterService } from '../../Additional/Whatsapp/WhatsappApi';
import { sendCompanyWhatsappMessage } from '../../Additional/Whatsapp/sendCompanyWhatsappMessage';
import type { Invoice, PdfData } from '../journal.types';
import { useOptionalLoyaltySettings } from '../../../context/SettingsContext';
import { loyaltyForPrint } from '../../../lib/loyalty';
import { fetchPosPreviousBalance } from '../../../lib/partyBalance';
import { creditNoteUsedOf, creditNoteIssuedOf } from '../../../lib/creditNote';
import { isMobilePrintDevice, preparePrint, warmUpMobilePrint, type PreparedPrint } from '../../../lib/print/pdfPreviewPrint';
import { BluetoothPrintError, connectBluetoothPrinter, pdfToPrintJob, printWithRawbt, saveRoute, sendPrintJob, type PrinterRoute } from '../../../lib/print/bluetoothPrinter';

interface UseInvoiceCommunicationParams {
  currentUser: any;
  salesSettings: any;
  isPosBasicPlan: boolean;
  setModal: (modal: { message: string; type: State } | null) => void;
}

// Owns the PDF/WhatsApp/QR communication flow — moved verbatim from
// Journal.tsx (was the pdfGenerating/invoiceToPrint/showQrModal/sendingPdf/
// showPrintSubMenu/enableTriplicate/billType state, the bill-settings-fetch
// effect that only fed enableTriplicate, and preparePdfData/handlePdfAction/
// handleSendWhatsapp/handleSendReminder/handleShowQr).
export const useInvoiceCommunication = ({
  currentUser,
  salesSettings,
  isPosBasicPlan,
  setModal,
}: UseInvoiceCommunicationParams) => {
  const navigate = useNavigate();
  const loyaltySettings = useOptionalLoyaltySettings();

  const [pdfGenerating, setPdfGenerating] = useState<string | null>(null);
  // Share ka apna loading state, taaki Print button ke saath na ghume
  const [sharingPdfId, setSharingPdfId] = useState<string | null>(null);
  const [invoiceToPrint, setInvoiceToPrint] = useState<Invoice | null>(null);
  const [showQrModal, setShowQrModal] = useState<Invoice | null>(null);
  const [sendingPdf, setSendingPdf] = useState(false);
  const [showPrintSubMenu, setShowPrintSubMenu] = useState(false);
  const [enableDuplicate, setEnableDuplicate] = useState(false);
  const [enableTriplicate, setEnableTriplicate] = useState(false);
  // Bill type toggle for action modal
  const [billType, setBillType] = useState<'estimate' | 'bill'>('bill');

  // NEW: fetch bill settings to know if triplicate printing is enabled
  useEffect(() => {
    const fetchBillSettings = async () => {
      if (!currentUser?.companyId) return;
      try {
        const billSettingsRef = doc(db, 'companies', currentUser.companyId, 'settings', 'bill');
        const snap = await getDoc(billSettingsRef);
        if (snap.exists()) {
          const d = snap.data();
          // Purane docs mein enableDuplicate nahi hota: triplicate ON tha to duplicate ON maano
          const dup = d.enableDuplicate ?? !!d.enableTriplicate;
          setEnableDuplicate(dup);
          setEnableTriplicate(dup && !!d.enableTriplicate);
        }
      } catch (err) {
        console.error('Error fetching bill settings for triplicate flag:', err);
      }
    };
    fetchBillSettings();
  }, [currentUser?.companyId]);

  const preparePdfData = async (invoice: Invoice, forcePosPrint: boolean = false): Promise<PdfData | null> => {
    if (!currentUser?.companyId) return null;

    const dbOps = getFirestoreOperations(currentUser.companyId);

    // --- RESTORED: Identify if it's a purchase bill so we use purchasePrice ---
    const isPurchase = invoice.type === 'Debit';

    // PERF: previousBalance used to be computed with `await` inside the return
    // object below, which meant its two Firestore queries only started after
    // ALL of businessInfo/syncItems/billSettings/companyLogo had already
    // resolved. Starting it here lets it run concurrently with those instead
    // of adding its own round-trip time on top — same queries, same result,
    // just no longer serialized.
    // Same figure the Party Ledger shows: sale dues + opening dues − purchase dues,
    // across merged numbers. On a purchase bill it's flipped to "what you owe them".
    const previousBalancePromise = fetchPosPreviousBalance(
      currentUser.companyId,
      invoice.partyNumber,
      { id: invoice.id, kind: isPurchase ? 'purchase' : 'sale' },
    );

    // Credit note balance (informational row on A4 bill) — sirf sales bills ke liye
    const creditNotePromise = (async (): Promise<number> => {
      if (isPurchase || !currentUser?.companyId || !invoice.partyNumber) return 0;
      try {
        const phone = String(invoice.partyNumber).replace(/\D/g, '').slice(-10);
        if (!phone) return 0;
        const snap = await getDoc(doc(db, 'companies', currentUser.companyId, 'customers', phone));
        return snap.exists() ? Number(snap.data().creditBalance || 0) : 0;
      } catch { return 0; }
    })();

    const [businessInfo, fetchedItems, billSettingsSnap, companyLogoBase64, previousBalance, creditNoteBalance] = await Promise.all([
      dbOps.getBusinessInfo(),
      dbOps.syncItems(),
      getDoc(doc(db, 'companies', currentUser.companyId, 'settings', 'bill')),
      resolveCompanyLogoBase64(currentUser.companyId),
      previousBalancePromise,
      creditNotePromise,
    ]);

    const billSettings = billSettingsSnap.exists() ? billSettingsSnap.data() : {};

    const populatedItems = (invoice.items || []).map((item: any, index: number) => {
      const fullItem: any = fetchedItems.find((fi: any) => fi.id === item.id) || {};
      const finalTaxRate = item.taxRate || item.tax || item.gstPercent || fullItem.tax || 0;
      const resolvedTaxType = item.taxType || invoice.taxType || salesSettings?.taxType || '';

      // --- RESTORED: Bulletproof Line Amount Calculation ---
      let itemAmount = 0;
      if (resolvedTaxType === 'Exclusive' && item.taxableAmount) {
        itemAmount = item.taxableAmount;
      } else if (item.effectiveUnitPrice && item.effectiveUnitPrice > 0) {
        itemAmount = item.effectiveUnitPrice * (Number(item.quantity) || 1);
      } else if (item.finalPrice !== undefined && item.finalPrice !== null && item.finalPrice > 0) {
        itemAmount = item.finalPrice;
      } else {
        itemAmount = (Number(item.mrp) || 0) * (Number(item.quantity) || 1);
      }

      // --- BUG FIXES (SCRUM-1044 & SCRUM-1054) ---
      const qty = Number(item.quantity) || 1;

      // 1. Find the ACTUAL mrp to tell the PDF generator if it should change the header
      const actualMrp = isPurchase
        ? (Number(item.purchasePrice) || 0)
        : (Number(item.mrp) || 0);

      // 2. Determine the base price for calculation (fallback to salesPrice if mrp is 0)
      const basePrice = actualMrp > 0
        ? actualMrp
        : (Number(item.salesPrice) || 0);

      // 3. Calculate absolute currency discount dynamically
      let absoluteDiscount = (basePrice * qty) - itemAmount;
      if (absoluteDiscount < 0) absoluteDiscount = 0;

      // 4. Discount 1 + Discount 2 in ₹ amounts
      const d1Pct = Number(item.discount || item.discountPercentage) || 0;
      const d2Pct = Number(item.discount2) || 0;

      const priceAfterD1 = basePrice * (1 - d1Pct / 100);
      const priceAfterD2 = priceAfterD1 * (1 - d2Pct / 100);

      const discount1Amount = (basePrice - priceAfterD1) * qty;

      // Back-calculate discount2Amount from actual taxableAmount if discount2 pct is missing
      let discount2Amount = (priceAfterD1 - priceAfterD2) * qty;
      if (d2Pct === 0 && itemAmount > 0) {
        // totalDiscount = basePrice*qty - itemAmount
        const totalDiscountAmt = (basePrice * qty) - itemAmount;
        discount2Amount = Math.max(0, totalDiscountAmt - discount1Amount);
      }

      return {
        sno: index + 1,
        name: item.name,
        addOnLines: item.addOnLines,
        quantity: qty,
        unit: fullItem.unit || item.unit || "Pcs",
        hsn: fullItem.hsnSac || item.hsnSac || "N/A",
        listPrice: actualMrp,
        price: basePrice,

        discountAmount: absoluteDiscount,
        discount1Amount,   // NEW
        discount2Amount,   // NEW
        discount1Percent: d1Pct,   // NEW
        discount2Percent: d2Pct,   // NEW
        amount: itemAmount,
        taxType: resolvedTaxType,
        taxAmount: item.taxAmount || 0,
        taxableAmount: item.taxableAmount || 0,
        gstPercent: finalTaxRate,
        taxRate: finalTaxRate,
        imageBase64: undefined as string | undefined,
      };
    });

    // NEW: POS-Photos — setting ON
    // NEW: POS-Photos — sirf A4 format ke liye, aur setting ON hone par hi photos fetch karo
    const isThermalFormat = billSettings.posPrintFormat === 'THERMAL58' || billSettings.posPrintFormat === 'THERMAL80';
    const resolvedPrintFormat = (forcePosPrint || isPosBasicPlan)
      ? (isThermalFormat ? billSettings.posPrintFormat : 'THERMAL58')
      : (billSettings.posPrintFormat || 'A4');
    if (billSettings.enableItemImages && resolvedPrintFormat === 'A4') {
      await Promise.all(populatedItems.map(async (pItem: any, idx: number) => {
        const original = (invoice.items || [])[idx];
        const fullItem: any = fetchedItems.find((fi: any) => fi.id === original?.id) || {};
        const imageUrl = fullItem.image || fullItem.imageUrl || fullItem.thumbnail || fullItem.imageURL;
        if (imageUrl) {
          try {
            const res = await fetch(imageUrl);
            const blob = await res.blob();
            pItem.imageBase64 = await compressImage(blob);
          } catch (e) {
            console.error('Item image fetch failed for PDF:', e);
          }
        }
      }));
    }

    return {
      printFormat: resolvedPrintFormat,
      enableTriplicate: billSettings.enableTriplicate || false,
      enableItemImages: billSettings.enableItemImages || false, // NEW
      enableWatermark: billSettings.enableWatermark ?? true,
      // The bill's own saved scheme; live settings only for bills saved without one
      gstScheme: invoice.gstScheme || salesSettings?.gstScheme || '',
      taxType: invoice.taxType || salesSettings?.taxType || '',
      companyName: businessInfo?.name || '',
      companyAddress: businessInfo?.address || '',
      companyContact: businessInfo?.phoneNumber || '',
      companyEmail: businessInfo?.email || '',
      companyLogoBase64: companyLogoBase64 || undefined,
      signatureBase64: billSettings.signatureBase64 || '',
      companyGstin: billSettings.companyGstin || businessInfo?.gstin || '',
      msmeNumber: businessInfo?.msmeNumber || '',
      panNumber: businessInfo?.panNumber || '',
      companyState: businessInfo?.state || '',         // <-- ADD THIS
      placeOfSupply: invoice.placeOfSupply || '',
      billDiscount: invoice.manualDiscount || 0,
      discountDisplayFormat: billSettings?.discountDisplayFormat || 'amount',
      enableDiscount2: salesSettings?.enableDiscount2 || false,
      upiId: billSettings.upiId || '',
      billTo: {
        name: invoice.partyName,
        address: invoice.partyAddress || '',
        phone: invoice.partyNumber || '',
        gstin: invoice.partyGstin || '',
      },
      shipTo: {
        name: invoice.shippingName || '',
        address: invoice.shippingAddress || '',
        phone: invoice.shippingNumber || '',
        gstin: invoice.shippingGST || '',
      },
      expenses: invoice.expenses || [],
      extraExpenseName: invoice.extraExpenseName || '',
      extraExpenseAmount: invoice.extraExpenseAmount || 0,
      narration: invoice.narration || '',
      transportDetails: invoice.transportDetails || undefined,
      invoice: {
        number: invoice.invoiceNumber,
        date: new Date(invoice.createdAt).toLocaleString('en-IN', {
          day: 'numeric', month: 'short', year: 'numeric',
          hour: 'numeric', minute: 'numeric', hour12: true
        }),
        billedBy: salesSettings?.enableSalesmanSelection ? (invoice.salesmanName || 'N/A') : '',
        roNumber: '',
      },
      advance: (() => {
        const pm = invoice.paymentMethods || {};
        const total = Object.entries(pm)
          .filter(([k]) => k !== 'due')
          .reduce((s, [, v]) => s + (Number(v) || 0), 0);
        return total > 0 ? total : 0;
      })(),
      due: invoice.dueAmount || 0,
      previousBalance,
      creditNoteBalance,
            creditNoteUsed: isPurchase ? 0 : creditNoteUsedOf(invoice.paymentMethods),
      // Credit note ki apni row hai, isliye yahan sirf baaki methods
      paymentBreakdown: Object.entries(invoice.paymentMethods || {})
        .filter(([key, val]) => key !== 'due' && !/credit/i.test(key) && Number(val) > 0)
        .map(([key, val]) => ({
          label: key.toLowerCase() === 'upi' ? 'UPI' : key.charAt(0).toUpperCase() + key.slice(1),
          amount: Number(val),
        })),
      creditNoteIssued: isPurchase ? 0 : creditNoteIssuedOf(invoice),
      // Sales only; purchases never carry loyalty
      loyalty: invoice.type === 'Credit'
        ? await loyaltyForPrint(db, currentUser.companyId, invoice, loyaltySettings)
        : null,
      items: populatedItems,
      // Strictly from Bill Settings — billSettings.termsAndConditions isn't a
      // real field in the persisted doc (posTermsAndConditions/
      // catalogueTermsAndConditions are), so that half of the old fallback
      // was always undefined anyway.
      terms: billSettings.posTermsAndConditions || '',
      finalAmount: invoice.amount,
      isEstimate: (invoice as any).isEstimate || false,
      bankDetails: {
        accountName: businessInfo?.accountHolderName || billSettings.accountName,
        accountNumber: businessInfo?.accountNumber || billSettings.accountNumber,
        bankName: businessInfo?.bankName || billSettings.bankName,
        ifsc: businessInfo?.ifscCode || billSettings.ifscCode || '',
      }
    };
  };

  // Phones: build the bill's print pages while the action sheet is open, so
  // tapping Print opens the print dialog in that same tap (a print started
  // after an await is ignored or blocked on mobile browsers). Kept for the
  // last opened bill only, one entry per Bill/Estimate + duplicate choice.
  const readyPrints = useRef(new Map<string, PreparedPrint>());
  const pendingPrints = useRef(new Set<string>());
  const preparedForId = useRef<string | null>(null);
  const printKey = (id: string, type: 'estimate' | 'bill', withDuplicate: boolean) =>
    `${id}|${type}|${withDuplicate ? 'dup' : 'single'}`;

  const disposePreparedPrints = () => {
    readyPrints.current.forEach(p => p.dispose());
    readyPrints.current.clear();
    pendingPrints.current.clear();
  };

  useEffect(() => {
    warmUpMobilePrint();
    return () => disposePreparedPrints();
  }, []);

  useEffect(() => {
    if (!invoiceToPrint || !currentUser?.companyId || !isMobilePrintDevice()) return;
    const invoice = invoiceToPrint;
    const invoiceId = invoice.id;
    if (preparedForId.current !== invoiceId) {
      disposePreparedPrints();
      preparedForId.current = invoiceId;
    }
    const type = billType;
    // Same choices the sheet offers: a Print button, or Bill only / Bill + Duplicate.
    const variants = isPosBasicPlan || !enableDuplicate ? [false] : [false, true];
    const todo = variants.filter(d => {
      const key = printKey(invoiceId, type, d);
      return !readyPrints.current.has(key) && !pendingPrints.current.has(key);
    });
    if (todo.length === 0) return;
    todo.forEach(d => pendingPrints.current.add(printKey(invoiceId, type, d)));
    const stale = () => preparedForId.current !== invoiceId;

    (async () => {
      try {
        const billOrEstimate: Invoice & { isEstimate: boolean } = { ...invoice, isEstimate: type === 'estimate' };
        const data = await preparePdfData(billOrEstimate, isPosBasicPlan);
        if (!data) return;
        for (const withDuplicate of todo) {
          if (stale()) return;
          const blob = await generatePdf({ ...data }, ACTION.BLOB, withDuplicate);
          if (!(blob instanceof Blob)) continue;
          const prepared = await preparePrint(blob, stale);
          if (!prepared) continue;
          if (stale()) { prepared.dispose(); return; }
          readyPrints.current.set(printKey(invoiceId, type, withDuplicate), prepared);
        }
      } catch (err) {
        // Print still works: it falls back to the print preview.
        console.warn('Could not prepare print pages:', err);
      } finally {
        todo.forEach(d => pendingPrints.current.delete(printKey(invoiceId, type, d)));
      }
    })();
    // preparePdfData is recreated every render; the inputs that change the bill are listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoiceToPrint, billType, enableDuplicate, isPosBasicPlan, currentUser?.companyId]);

  const handlePdfAction = async (invoice: Invoice, action: ACTION.DOWNLOAD | ACTION.PRINT, withDuplicate: boolean = false) => {
    setInvoiceToPrint(null);

    // Pages already built: print now, inside the tap. Must stay before any await.
    if (action === ACTION.PRINT) {
      const ready = readyPrints.current.get(printKey(invoice.id, billType, withDuplicate));
      if (ready) {
        ready.print();
        return;
      }
    }

    setPdfGenerating(invoice.id);

    if (!currentUser?.companyId) {
      setModal({ message: 'User company ID missing.', type: State.ERROR });
      setPdfGenerating(null);
      return;
    }

    try {
      const dataForPdf = await preparePdfData({
        ...invoice,
        isEstimate: billType === 'estimate'
      } as any, isPosBasicPlan);
      if (dataForPdf) {
        await generatePdf(dataForPdf, action, withDuplicate);
      } else {
        throw new Error("Could not prepare PDF data");
      }
    } catch (err) {
      console.error('Failed to generate PDF:', err);
      setModal({ message: 'Failed to process PDF action.', type: State.ERROR });
    } finally {
      setPdfGenerating(null);
    }
  };

  // Text on the Bluetooth print button while it works; null when idle.
  const [bluetoothPrintStatus, setBluetoothPrintStatus] = useState<string | null>(null);

  // Kept while the sheet is open, so trying again or another route is instant.
  const printJob = useRef<{ invoice: Invoice; billType: string; job: Promise<Uint8Array> } | null>(null);
  useEffect(() => {
    if (!invoiceToPrint) printJob.current = null;
  }, [invoiceToPrint]);

  const buildPrintJobOnce = (invoice: Invoice): Promise<Uint8Array> => {
    const kept = printJob.current;
    if (kept && kept.invoice === invoice && kept.billType === billType) return kept.job;
    const job = (async () => {
      const billOrEstimate: Invoice & { isEstimate: boolean } = { ...invoice, isEstimate: billType === 'estimate' };
      const data = await preparePdfData(billOrEstimate, true);
      if (!data) throw new Error('Could not prepare PDF data');
      // The pale watermark can't print in black and white
      const blob = await generatePdf({ ...data, printFormat: 'THERMAL58', enableWatermark: false }, ACTION.BLOB);
      if (!(blob instanceof Blob)) throw new Error('Could not build the bill');
      return pdfToPrintJob(blob);
    })();
    const entry = { invoice, billType, job };
    printJob.current = entry;
    job.catch(() => { if (printJob.current === entry) printJob.current = null; });
    return job;
  };

  // Prints straight to a 58mm Bluetooth receipt printer, skipping the phone's
  // print dialog. Always the 58mm layout, whatever Bill Settings says.
  const handleBluetoothPrint = async (invoice: Invoice, route: PrinterRoute) => {
    if (bluetoothPrintStatus || !currentUser?.companyId) return;
    setBluetoothPrintStatus(route === 'rawbt' ? 'Preparing bill…' : 'Connecting…');
    try {
      // Must start inside the tap, before anything slow: the browser only opens its printer picker then.
      const connecting = route === 'rawbt' ? null : connectBluetoothPrinter(route);
      const building = buildPrintJobOnce(invoice);
      building.catch(() => undefined); // reported below; avoids an unhandled rejection if connecting fails first

      await connecting;
      setBluetoothPrintStatus('Preparing bill…');
      const job = await building;
      if (route === 'rawbt') {
        if (!printWithRawbt(job)) {
          setModal({ message: 'The bill is ready. Tap the button once more to open RawBT.', type: State.INFO });
          return;
        }
        saveRoute(route);
        return;
      }
      setBluetoothPrintStatus('Printing…');
      let shown = 0;
      await sendPrintJob(job, percent => {
        if (percent < shown + 5) return;
        shown = percent;
        setBluetoothPrintStatus(`Printing ${percent}%`);
      });
      saveRoute(route);
      // Close the sheet, unless another bill was opened meanwhile
      setInvoiceToPrint(open => (open?.id === invoice.id ? null : open));
    } catch (err) {
      console.error('Bluetooth print failed:', err);
      setModal({
        message: err instanceof BluetoothPrintError ? err.message : 'Failed to print the bill. Please try again.',
        type: State.ERROR,
      });
    } finally {
      setBluetoothPrintStatus(null);
    }
  };

  const handleSendWhatsapp = async (invoice: Invoice, extraMessage?: string) => {
    if (!invoice.partyNumber) {
      setModal({ message: "Customer phone number is missing.", type: State.ERROR });
      return;
    }

    setSendingPdf(true);

    try {
      if (!currentUser?.companyId || !currentUser?.uid) throw new Error("User context missing.");

      const businessDocRef = doc(db, 'companies', currentUser.companyId, 'business_info', currentUser.companyId);
      const extraMsgSettingsRef = doc(db, 'companies', currentUser.companyId, 'settings', 'bill');

      // PERF: these three used to run one after another (business_info fetch,
      // THEN preparePdfData, THEN — after the PDF was already built and
      // uploaded — a second bill-settings fetch just for the WhatsApp extra
      // message). None of the three depends on either of the others, so
      // running them together removes two full sequential round-trips from
      // the critical path. Same data, same checks, just started concurrently.
      const [businessSnap, dataForPdf, billSettingsSnap] = await Promise.all([
        getDoc(businessDocRef),
        preparePdfData({ ...invoice, isEstimate: billType === 'estimate' } as any, isPosBasicPlan),
        getDoc(extraMsgSettingsRef),
      ]);

      const { botMasterToken, whatsappNumber } = businessSnap.data() || {};

      if (!botMasterToken || !whatsappNumber) {
        setSendingPdf(false);
        navigate(ROUTES.WHATSAPP_PLAN);
        return;
      }

      if (!dataForPdf) throw new Error("Failed to prepare invoice data.");

      const pdfBlob = await generatePdfBlob(dataForPdf);

      const safeNum = invoice.invoiceNumber.replace(/[\/\\?%*:|"<>]/g, '-');
      const cleanName = `${safeNum}.pdf`;
      const storageRef = ref(storage, cleanName);
      await uploadBytes(storageRef, pdfBlob);

      const fileUrl = await getDownloadURL(storageRef);

      const billSettingsData = billSettingsSnap.exists() ? billSettingsSnap.data() : {};
      const resolvedExtraMessage = billSettingsData.posWhatsappExtraMessage || '';
      const extraMsg = resolvedExtraMessage ? `\n\n${resolvedExtraMessage}` : '';

      // Append the extraMsg to the end of your standard message
      const creditPart = extraMessage ? `\n\n${extraMessage}` : '';
      const message = `Hello ${invoice.partyName},\n\nHere is your invoice #${invoice.invoiceNumber}.\nAmount: ${invoice.amount.toLocaleString('en-IN', { style: 'currency', currency: 'INR' })}${creditPart}\n\nThank you!${extraMsg}`;
      const response = await botMasterService.sendPdfFromUrl(
        botMasterToken,
        whatsappNumber,
        invoice.partyNumber,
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
        setModal({ message: "Invoice PDF sent via WhatsApp!", type: State.SUCCESS });
        // Cleanup temp file after 1 minute, same pattern as handleSendReminder.
        // (This used to live in a dead `if (isSuccess)` block checked before
        // isSuccess was ever computed, so it never actually ran — restored
        // here in the branch that's actually reachable.)
        setTimeout(async () => {
          try {
            await deleteObject(storageRef);
          } catch (error) {
            console.warn("Could not auto-delete temp file:", error);
          }
        }, 60000);
        setInvoiceToPrint(null);
      } else {
        throw new Error("API reported failure.");
      }
    } catch (err: any) {
      console.error("WhatsApp Send Error:", err);
      setModal({ message: "Failed to send WhatsApp invoice.", type: State.ERROR });
    } finally {
      setSendingPdf(false);
    }
  };

  // Sends the invoice PDF through the server-side sendCompanyWhatsappMessage
  // Cloud Function — covers both the 'snapto' (company's own account,
  // admin-entered) and 'sellar' (Sellar's shared number) tiers, since the
  // function itself resolves which credential to use. No credential is ever
  // read or held client-side any more.
  const handleSendWhatsappSnapto = async (invoice: Invoice) => {
    if (!invoice.partyNumber) {
      setModal({ message: "Customer phone number is missing.", type: State.ERROR });
      return;
    }

    setSendingPdf(true);

    try {
      if (!currentUser?.companyId) throw new Error("User context missing.");

      const dataForPdf = await preparePdfData({ ...invoice, isEstimate: billType === 'estimate' } as any, isPosBasicPlan);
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

      setModal({ message: "Invoice PDF sent via WhatsApp!", type: State.SUCCESS });
      setTimeout(async () => {
        try {
          await deleteObject(storageRef);
        } catch (error) {
          console.warn("Could not auto-delete temp file:", error);
        }
      }, 60000);
      setInvoiceToPrint(null);
    } catch (err: any) {
      console.error("WhatsApp Send Error:", err);
      setModal({ message: err?.message ? `Failed to send invoice: ${err.message}` : "Failed to send WhatsApp invoice.", type: State.ERROR });
    } finally {
      setSendingPdf(false);
    }
  };

  const handleSendReminder = async (invoice: Invoice) => {
    if (!invoice.partyNumber) {
      setModal({ message: "Customer phone number is missing.", type: State.ERROR });
      return;
    }
    if (!currentUser?.companyId) return;

    setSendingPdf(true);

    try {
      const businessDocRef = doc(db, 'companies', currentUser.companyId, 'business_info', currentUser.companyId);

      // PERF: run the business_info fetch and PDF prep concurrently instead
      // of one after the other — preparePdfData doesn't depend on
      // botMasterToken/whatsappNumber, so there's no need to wait for it.
      const [businessSnap, dataForPdf] = await Promise.all([
        getDoc(businessDocRef),
        preparePdfData({ ...invoice, isEstimate: billType === 'estimate' } as any, isPosBasicPlan),
      ]);

      const { botMasterToken, whatsappNumber } = businessSnap.data() || {};

      if (!botMasterToken || !whatsappNumber) {
        setSendingPdf(false);
        navigate(ROUTES.WHATSAPP_PLAN);
        return;
      }

      if (!dataForPdf) throw new Error("Failed to prepare invoice data.");

      const pdfBlob = await generatePdfBlob(dataForPdf);

      const safeNum = invoice.invoiceNumber.replace(/[\/\\?%*:|"<>]/g, '-');
      const cleanName = `${safeNum}.pdf`;
      const storageRef = ref(storage, cleanName);
      await uploadBytes(storageRef, pdfBlob);

      const fileUrl = await getDownloadURL(storageRef);
      // -------------------------------------------------------------

      const dueAmt = (invoice.dueAmount || 0).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
      const totalAmt = invoice.amount.toLocaleString('en-IN', { style: 'currency', currency: 'INR' });

      const message = `Dear ${invoice.partyName},\n\nThis is a gentle reminder that an amount of ${dueAmt} is still due against your invoice #${invoice.invoiceNumber} (Total: ${totalAmt}).\n\nKindly clear the due amount at your earliest convenience. Thank you!`;

      const response = await botMasterService.sendPdfFromUrl(
        botMasterToken,
        whatsappNumber,
        invoice.partyNumber,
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
        // Cleanup temp file after 1 minute, same pattern as handleSendWhatsapp
        setTimeout(async () => {
          try {
            await deleteObject(storageRef);
          } catch (error) {
            console.warn("Could not auto-delete temp file:", error);
          }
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

  // Cloud counterpart of handleSendReminder above — same PDF prep, sent
  // server-side (covers both the 'snapto' and 'sellar' tiers) as an approved
  // reminder template instead of free-form text.
  const handleSendReminderSnapto = async (invoice: Invoice) => {
    if (!invoice.partyNumber) {
      setModal({ message: "Customer phone number is missing.", type: State.ERROR });
      return;
    }
    if (!currentUser?.companyId) return;

    setSendingPdf(true);

    try {
      const dataForPdf = await preparePdfData({ ...invoice, isEstimate: billType === 'estimate' } as any, isPosBasicPlan);
      if (!dataForPdf) throw new Error("Failed to prepare invoice data.");

      const pdfBlob = await generatePdfBlob(dataForPdf);

      const safeNum = invoice.invoiceNumber.replace(/[\/\\?%*:|"<>]/g, '-');
      const cleanName = `${safeNum}.pdf`;
      const storageRef = ref(storage, cleanName);
      await uploadBytes(storageRef, pdfBlob);

      const fileUrl = await getDownloadURL(storageRef);

      const dueAmt = (invoice.dueAmount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const totalAmt = invoice.amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

      await sendCompanyWhatsappMessage({
        to: invoice.partyNumber,
        messageType: 'reminder',
        fileUrl,
        templateVariables: [invoice.partyName, dataForPdf.companyName || '', dueAmt, `invoice #${invoice.invoiceNumber}`, totalAmt],
        refCollection: 'sales',
        refId: invoice.id,
      });

      setModal({ message: "Reminder sent via WhatsApp!", type: State.SUCCESS });
      setTimeout(async () => {
        try {
          await deleteObject(storageRef);
        } catch (error) {
          console.warn("Could not auto-delete temp file:", error);
        }
      }, 60000);
    } catch (err: any) {
      console.error("Reminder Send Error:", err);
      setModal({ message: err?.message ? `Failed to send reminder: ${err.message}` : "Failed to send reminder.", type: State.ERROR });
    } finally {
      setSendingPdf(false);
    }
  };

  // Opens the OS share sheet with the bill PDF attached (Web Share API, files).
  const handleSharePdf = async (invoice: Invoice) => {
    if (!currentUser?.companyId) return;

    setSharingPdfId(invoice.id);
    try {
      const dataForPdf = await preparePdfData(
        { ...invoice, isEstimate: billType === 'estimate' } as any,
        isPosBasicPlan
      );
      if (!dataForPdf) throw new Error('Could not prepare PDF data');

      const pdfBlob = await generatePdfBlob(dataForPdf);
      const safeNum = invoice.invoiceNumber.replace(/[\/\\?%*:|"<>]/g, '-');
      const file = new File([pdfBlob], `${safeNum}.pdf`, { type: 'application/pdf' });

      if (!navigator.canShare || !navigator.canShare({ files: [file] })) {
        setModal({ message: 'Sharing PDF files is not supported on this device.', type: State.ERROR });
        return;
      }

      const amountText = invoice.amount.toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
      const dueText =
        invoice.status === 'Unpaid' && (invoice.dueAmount || 0) > 0
          ? `\nBalance due: ${(invoice.dueAmount || 0).toLocaleString('en-IN', { style: 'currency', currency: 'INR' })}`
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
      setSharingPdfId(null);
    }
  };

  const handleShowQr = (invoice: Invoice) => {
    setInvoiceToPrint(null);
    setShowQrModal(invoice);
  };

  // Opens the label page with this bill's items queued, one label per piece.
  const handlePrintQr = (invoice: Invoice) => {
    const printableItems = (invoice.items || []).filter(item => Number(item.quantity) > 0);
    if (printableItems.length === 0) {
      setModal({ message: "No items found in this invoice to print.", type: State.ERROR });
      return;
    }
    navigate(ROUTES.PRINTQR, {
      state: {
        prefilledItems: printableItems.map(item => ({
          // PrintQR matches this value against item id, then barcode, so items without a barcode still resolve.
          barcode: item.barcode || (item as any).productId || item.id,
          quantity: Number(item.quantity),
          name: item.name,
        })),
      },
    });
  };

  return {
    pdfGenerating, setPdfGenerating,
    sharingPdfId,
    invoiceToPrint, setInvoiceToPrint,
    showQrModal, setShowQrModal,
    sendingPdf, setSendingPdf,
    showPrintSubMenu, setShowPrintSubMenu,
    enableDuplicate,
    enableTriplicate,
    billType, setBillType,
    preparePdfData,
    handlePdfAction,
    bluetoothPrintStatus,
    handleBluetoothPrint,
    handleSendWhatsapp,
    handleSendWhatsappSnapto,
    handleSendReminder,
    handleSendReminderSnapto,
    handleSharePdf,
    handleShowQr,
    handlePrintQr,
  };
};
