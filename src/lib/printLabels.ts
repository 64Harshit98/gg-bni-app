import { doc, getDoc } from 'firebase/firestore';
import { db } from './Firebase';
import { getFirestoreOperations } from './ItemsFirebase';
import type { Item } from '../constants/models';
import type { BarcodeSettings } from './labels/labelProfiles';
import { getActiveProfile, getDefaultBarcodeSettings, labelFieldsFromSettings } from './labels/labelProfiles';
import { buildLabelPrintHtml, openLabelPrintWindow, writeLabelPrintWindow } from './labels/printLabelDocument';

export type LabelEntry = { item: Item; quantity: number };

// Same label output as the Print labels page, using the saved default label size and fields
export const printItemLabels = async (companyId: string, entries: LabelEntry[]) => {
  // Popup blocker se bachne ke liye window click ke turant baad (await se pehle) kholo
  const printWindow = openLabelPrintWindow();

  try {
    const businessInfo = await getFirestoreOperations(companyId).getBusinessInfo();

    const settingsSnap = await getDoc(doc(db, 'companies', companyId, 'settings', 'barcode-settings'));
    const barcodeSettings: BarcodeSettings = settingsSnap.exists()
      ? { ...getDefaultBarcodeSettings(companyId), ...(settingsSnap.data() as BarcodeSettings) }
      : getDefaultBarcodeSettings(companyId);

    const html = await buildLabelPrintHtml({
      items: entries.map(({ item, quantity }) => ({
        name: item.name,
        barcode: item.barcode || '',
        mrp: item.mrp,
        salesPrice: item.salesPrice,
        quantity,
      })),
      profile: getActiveProfile(barcodeSettings),
      format: barcodeSettings.labelFormat ?? 'both',
      fields: labelFieldsFromSettings(barcodeSettings), // sale price off, same as the print page default
      business: {
        name: businessInfo.name || 'Your Company',
        address: businessInfo.address || '',
        phone: businessInfo.phoneNumber || '',
      },
    });
    writeLabelPrintWindow(printWindow, html);
  } catch (err) {
    printWindow.close();
    throw err;
  }
};
