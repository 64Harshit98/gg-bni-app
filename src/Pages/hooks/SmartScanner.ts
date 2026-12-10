import { useState, useRef } from 'react';
import { getFunctions, httpsCallable } from 'firebase/functions';
import Papa from 'papaparse';
import * as pdfjsLib from 'pdfjs-dist';
import { parseRawText, type ParsedData, type ParsedItem } from '../utils/DocumentParser';

// Shape of one item as returned by the backend's coordinate-based band detection
// (see buildItemsFromBands in index.js) — note it has no `id`, ParsedItem needs one.
interface BackendScanItem {
    name: string;
    quantity: number;
    unit: string;
    purchasePrice: number;
    discountPercentage: number;
    totalAmount: number;
    mrp?: number;
    taxRate?: number;
}

// Converts backend's structured items into ParsedItem[], generating the `id`
// that React needs as a key (backend intentionally omits it).
const backendItemsToParsedItems = (items: BackendScanItem[]): ParsedItem[] =>
    items.map(it => ({
        id: crypto.randomUUID(),
        name: it.name,
        quantity: it.quantity,
        unit: it.unit,
        purchasePrice: it.purchasePrice,
        discountPercentage: it.discountPercentage,
        totalAmount: it.totalAmount,
        mrp: it.mrp || 0,
        taxRate: it.taxRate || 0,
    }));

// Vision reads text best when characters are ~20-40px tall. Phone photos are often
// 4000px+ (slow upload, and over the callable's ~10MB limit as base64), while
// WhatsApp-forwarded bills / screenshots can be under 1000px (tiny text).
const TARGET_LONG_SIDE = 2800;
const MIN_LONG_SIDE = 1800;

/**
 * Prepares a photo for OCR: applies the EXIF rotation (phones store portrait
 * photos sideways), scales it into the range above, and re-encodes it as JPEG.
 * Falls back to the original file if the browser can't decode it.
 */
const prepareImageForOcr = async (file: Blob): Promise<string> => {
    try {
        const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions);
        const longSide = Math.max(bitmap.width, bitmap.height);
        const scale = longSide > TARGET_LONG_SIDE
            ? TARGET_LONG_SIDE / longSide
            : longSide < MIN_LONG_SIDE ? Math.min(2, MIN_LONG_SIDE / longSide) : 1;
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(bitmap.width * scale);
        canvas.height = Math.round(bitmap.height * scale);
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('no canvas');
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        // White behind transparent PNG screenshots (otherwise they turn black as JPEG)
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        bitmap.close?.();
        return canvas.toDataURL('image/jpeg', 0.92);
    } catch {
        return fileToBase64(file);
    }
};

pdfjsLib.GlobalWorkerOptions.workerSrc = `https://unpkg.com/pdfjs-dist@${pdfjsLib.version}/build/pdf.worker.min.mjs`;

const MAX_PDF_PAGES = 5;
// Mirrors the shape of a band in the backend's buildBands() (index.js) --
// opaque to the frontend, just carried forward from one page's response
// into the next page's request.
interface ScanBand { key: string; pct: boolean; xStart: number; xEnd: number; }
type ScanResponse = { success: boolean; text: string; items?: BackendScanItem[]; bands?: ScanBand[] };

const renderPageToJpeg = async (pdf: pdfjsLib.PDFDocumentProxy, pageNo: number): Promise<string> => {
    const page = await pdf.getPage(pageNo);
    // Render so the long side lands near TARGET_LONG_SIDE whatever the page size (A4, thermal roll…)
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(4, Math.max(1.5, TARGET_LONG_SIDE / Math.max(base.width, base.height)));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas context failed to initialize.');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await page.render({ canvasContext: ctx, viewport } as any).promise;
    return canvas.toDataURL('image/jpeg', 0.9);
};

// Regex parser supplies amount/date/ref (and items only if the backend found none).
const buildExtractedData = (text: string, backendItems: BackendScanItem[]): ParsedData | null => {
    if (!text) return null;
    let data = parseRawText(text);
    // Sellar-layout bills are read exactly by the fixed-column parser (Subtotal + GST %).
    // Every other format keeps using the backend's items, as before.
    if (backendItems.length > 0 && data.strategy !== 'salesStyle') {
        data = { ...data, items: backendItemsToParsedItems(backendItems) };
    }
    // No "Total" printed/detected? Fall back to the sum of the line amounts.
    if (!data.amount && data.items.length > 0) {
        data = { ...data, amount: data.items.reduce((s, i) => s + i.totalAmount, 0).toFixed(2) };
    }
    return data;
};

// Helper to convert the physical File object into a Base64 string for the Cloud Function
const fileToBase64 = (file: Blob): Promise<string> => {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.readAsDataURL(file);
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = error => reject(error);
    });
};

export const useSmartScanner = () => {
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [isScanning, setIsScanning] = useState(false);
    const [scannedData, setScannedData] = useState<ParsedData | null>(null);
    // Image picked by the user, waiting for the "crop or not?" answer
    const [pendingImage, setPendingImage] = useState<File | null>(null);

    // Initialize Firebase Functions
    const functions = getFunctions();
    const scanSmartInvoice = httpsCallable(functions, 'scanSmartInvoice');

    // Runs the actual OCR (this is what processFile used to do)
    const scanFile = async (file: File) => {
        setIsScanning(true);
        let extractedData: ParsedData | null = null;

        try {
            if (file.type === 'text/csv') {
                extractedData = await new Promise((resolve, reject) => {
                    Papa.parse(file, {
                        header: true,
                        complete: (results: any) => {
                            const firstRow = results.data[0] || {};
                            resolve({
                                amount: firstRow['Total'] || firstRow['Amount'] || '',
                                date: firstRow['Date'] || '',
                                referenceNumber: firstRow['Invoice'] || firstRow['Ref'] || '',
                                items: [],
                                rawText: JSON.stringify(firstRow)
                            });
                        },
                        error: reject
                    });
                });
            } else if (file.type === 'application/pdf') {
                const pdf = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
                const texts: string[] = [];
                const items: BackendScanItem[] = [];
                let previousBands: ScanBand[] | undefined;

                for (let p = 1; p <= Math.min(pdf.numPages, MAX_PDF_PAGES); p++) {
                    const res = await scanSmartInvoice({ imageBase64: await renderPageToJpeg(pdf, p), previousBands });
                    const d = res.data as ScanResponse;
                    if (d.text) texts.push(d.text);
                    if (d.items) items.push(...d.items);
                    if (d.bands && d.bands.length > 0) previousBands = d.bands; // reused if next page's own header isn't found
                }
                extractedData = buildExtractedData(texts.join('\n'), items);

            } else if (file.type.startsWith('image/')) {
                const res = await scanSmartInvoice({ imageBase64: await prepareImageForOcr(file) });
                const d = res.data as ScanResponse;
                extractedData = buildExtractedData(d.text, d.items ?? []);

            } else {
                throw new Error("Unsupported file type");
            }

            if (extractedData) setScannedData(extractedData);

        } catch (err) {
            console.error("Smart Scan Failed", err);
            alert("Could not process the document automatically.");
        } finally {
            setIsScanning(false);
        }
    };

    // File input onChange: images wait for the crop prompt, everything else scans directly
    const processFile = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (fileInputRef.current) fileInputRef.current.value = ''; // Reset input (same file can be picked again)
        if (!file) return;

        if (file.type.startsWith('image/')) {
            setPendingImage(file);
            return;
        }
        void scanFile(file);
    };

    // Called by the crop dialog with the original or the cropped image
    const scanPendingImage = (file: File) => {
        setPendingImage(null);
        void scanFile(file);
    };
    const cancelPendingImage = () => setPendingImage(null);

    const clearScannedData = () => setScannedData(null);

    return {
        fileInputRef, isScanning, scannedData, setScannedData, processFile, clearScannedData,
        pendingImage, scanPendingImage, cancelPendingImage,
    };
};