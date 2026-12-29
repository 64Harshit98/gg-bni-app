import React, { useLayoutEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { normalizeColumns, resolveVisibleColumns, resolveThermalColumns, normalizeExtras, normalizeLabels, applyColumnLabels, A5_COLUMNS, type ColKey, type PdfColumns, type PdfExtras, type PdfColumnLabels } from '../../Pages/utils/invcoiceColumns';
import { shouldDrawWatermark } from '../../Components/pdfWatermark';

// Sample bill drawn with the same layouts as the real printed bills. Used by the
// Bill settings preview and the bill slideshow on the sign-up business details page.

export interface BillSettingsData {
    upiId?: string;
    termsAndConditions: string;
    signatureBase64?: string;
    printFormat?: 'A4' | 'A5' | 'THERMAL58' | 'THERMAL80';
    whatsappExtraMessage?: string;
    enableDuplicate?: boolean;
    enableTriplicate?: boolean;
    discountDisplayFormat?: 'amount' | 'percentage';
    enableItemImages?: boolean;
    enableWatermark?: boolean;
    /** Print a KOT for the kitchen below 2-inch / 3-inch bills printed from Sales. */
    enableKot?: boolean;
    /** The receipt printer cuts paper itself: Bluetooth printing cuts after the bill and the KOT. */
    printerAutoCut?: boolean;
    pdfColumns?: PdfColumns;
    columnLabels?: PdfColumnLabels;
    thermalColumns?: PdfColumns;
    pdfExtras?: PdfExtras;
}

export const DEFAULT_TERMS_AND_CONDITIONS =
    '1. Goods once sold will not be taken back.\n2. Interest @18% p.a. will be charged if payment is delayed.\n3. Subject to local Jurisdiction only.';

export interface BusinessInfoData {
    companyName: string;
    address: string;
    phone: string;
    email: string;
    gstin: string;
    panNumber: string;
    msmeNumber: string;
    bankName: string;
    accountHolderName: string;
    accountNumber: string;
    ifscCode: string;
    companyLogo: string;
}

// ───── Real bill preview helpers ─────
export const PAPER_W = { A4: 794, A5: 559, THERMAL80: 302, THERMAL58: 219 } as const; // px @96dpi = real mm

const SAMPLE_ITEMS = [
    { name: 'Cotton shirt', qty: 1, rate: 1000, disc: 100, pct: '10%', amount: 900, sale: 900 },
    { name: 'Denim jeans', qty: 1, rate: 499, disc: 41, pct: '8%', amount: 458, sale: 458 },
];
export const SAMPLE_TOTAL = 1358;

const money = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Standard UPI deep-link; any UPI app scans this
export const buildUpiUrl = (upiId: string, payee: string, amount: number) =>
    `upi://pay?pa=${upiId.trim()}&pn=${encodeURIComponent(payee)}&am=${amount.toFixed(2)}&cu=INR`;

// ───── Scales a fixed-size paper down to fit the preview column ─────
export const ScaledPaper: React.FC<{ width: number; children: React.ReactNode }> = ({ width, children }) => {
    const wrapRef = useRef<HTMLDivElement>(null);
    const innerRef = useRef<HTMLDivElement>(null);
    const [scale, setScale] = useState(1);
    const [h, setH] = useState(0);
    useLayoutEffect(() => {
        const w = wrapRef.current;
        if (!w) return;
        const update = () => {
            setScale(Math.min(1, w.clientWidth / width));
            setH(innerRef.current?.offsetHeight || 0);
        };
        update();
        const ro = new ResizeObserver(update);
        ro.observe(w);
        if (innerRef.current) ro.observe(innerRef.current);
        return () => ro.disconnect();
    }, [width, children]);
    return (
        <div
            ref={wrapRef}
            className="overflow-hidden"
            style={{ height: h * scale }}
        >
            <div
                className="mx-auto bg-white border border-slate-200 shadow-lg rounded-sm overflow-hidden"
                style={{ width: width * scale, height: h * scale }}
            >
                <div ref={innerRef} style={{ width, transform: `scale(${scale})`, transformOrigin: 'top left' }}>
                    {children}
                </div>
            </div>
        </div>
    );
};

// ───── Bill paper (same layouts as the real printed bills) ─────
const PAPER = 'relative bg-white text-black font-[Arial,Helvetica,sans-serif] text-[11px] leading-[1.35] p-3.5 overflow-hidden [&_table]:w-full [&_table]:border-collapse';
const WM = 'absolute inset-0 z-0 grid place-items-center text-[100px] font-bold text-black/[0.06] -rotate-[40deg] pointer-events-none select-none';
const WM_THERMAL = 'absolute inset-0 z-0 grid place-items-center text-[34px] font-bold text-black/[0.08] -rotate-[40deg] pointer-events-none select-none';
const GRID_C = 'border border-black px-1 py-1.5 text-center';
const GRID_L = 'border border-black px-1 py-1.5 text-left';
const GRID_R = 'border border-black px-1 py-1.5 text-right';
const TOT = 'flex justify-between px-2 py-1.5 border border-black border-t-0';
const TWO = 'grid grid-cols-2 border border-black border-t-0 [&>div]:p-2 [&>div]:border-r [&>div]:border-black [&>div:last-child]:border-r-0';
const TH_HR = 'border-0 border-t border-dashed border-black my-1.5';

export const BillPaper: React.FC<{ business: BusinessInfoData; settings: BillSettingsData; gstinBad?: boolean; title?: string }> = ({
    business, settings, gstinBad, title = 'BILL OF SUPPLY',
}) => {
    const f = settings.printFormat || 'A4';
    const hasName = !!business.companyName && business.companyName !== 'Not Set';
    const name = hasName ? business.companyName : 'Your company';
    const phone = business.phone && business.phone !== 'Not Set' ? business.phone : '';
    const pct = settings.discountDisplayFormat === 'percentage';
    const disc = (i: (typeof SAMPLE_ITEMS)[0]) => (pct ? i.pct : money(i.disc));
    const terms = (settings.termsAndConditions || '').trim();
    const upi = (settings.upiId || '').trim();
    const today = new Date().toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
    const showPhotos = !!settings.enableItemImages;
    // Default ON: only an explicit `false` hides the watermark (matches the PDF generators).
    const showWatermark = shouldDrawWatermark(settings.enableWatermark);
    const extras = normalizeExtras(settings.pdfExtras);

    const qr = upi ? (
        <div className="inline-grid justify-items-center text-[9px]">
            <QRCodeSVG value={buildUpiUrl(upi, name, SAMPLE_TOTAL)} size={f === 'A4' ? 78 : 72} />
            <div>Scan to Pay</div>
        </div>
    ) : null;
    // Thermal: real PDF jaisa size (58mm → 28mm, 80mm → 32mm) @ 96dpi
    const thermalQr = upi ? (
        <div className="relative z-10 flex flex-col items-center my-1.5 text-[9px] font-bold">
            <div className="bg-white p-1">
                <QRCodeSVG
                    value={buildUpiUrl(upi, name, SAMPLE_TOTAL)}
                    size={f === 'THERMAL80' ? 121 : 106}
                    bgColor="#ffffff"
                    fgColor="#000000"
                />
            </div>
            <div className="mt-1">Scan to Pay Rs. {money(SAMPLE_TOTAL)}</div>
        </div>
    ) : null;
    const logo = business.companyLogo ? (
        <img className="max-w-[100px] max-h-[60px] object-contain ml-auto block" src={business.companyLogo} alt="" />
    ) : null;
    const sig = settings.signatureBase64 ? (
        <img className="max-h-[50px] max-w-[130px] block mx-auto" src={settings.signatureBase64} alt="" />
    ) : null;

    // ── THERMAL 58 / 80 ──
    if (f === 'THERMAL58' || f === 'THERMAL80') {
        const tcols = resolveThermalColumns(settings.thermalColumns, { paperWidth: f === 'THERMAL80' ? 80 : 58, hasZeroMrp: false });
        const custom = normalizeLabels(settings.columnLabels);
        const HEAD: Record<string, string> = {
            name: custom.name || 'Particulars',
            qty: custom.qty?.slice(0, 5) || 'Qty',
            price: custom.price?.slice(0, 8) || 'MRP',
            salePrice: custom.salePrice?.slice(0, 8) || 'Rate',
            discount: custom.discount?.slice(0, 8) || 'Disc',
            amount: custom.amount?.slice(0, 8) || 'Amount',
        };
        const cell = (k: ColKey, i: (typeof SAMPLE_ITEMS)[0]): React.ReactNode => {
            switch (k) {
                case 'name': return i.name;
                case 'qty': return i.qty;
                case 'price': return i.rate.toFixed(2);
                case 'salePrice': return i.sale.toFixed(2);
                case 'discount': return pct
                    ? `${Number(((i.disc / (i.rate * i.qty)) * 100).toFixed(1))}%`
                    : (i.disc / i.qty).toFixed(2);
                case 'amount': return i.amount.toFixed(2);
                default: return '';
            }
        };
        const saved = SAMPLE_ITEMS.reduce((s, i) => s + i.disc, 0);
        const totalQty = SAMPLE_ITEMS.reduce((s, i) => s + i.qty, 0);
        const row = 'flex justify-between gap-2';

        return (
            <div className={`${PAPER} !p-2 !text-[9.3px]`} style={{ width: PAPER_W[f] }}>
                <div className="relative">
                    {showWatermark && <div className={WM_THERMAL}>SELLAR.IN</div>}
                    <div className="text-center font-bold text-[13.3px]">{name.toUpperCase()}</div>
                    {business.address && <div className="text-center">{business.address}</div>}
                    {phone && <div className="text-center">Ph: {phone}</div>}
                    {business.gstin && <div className="text-center font-bold">GSTIN: {business.gstin}</div>}
                    <hr className={TH_HR} />
                    <div className="text-center font-bold">{title}</div>
                    <hr className={TH_HR} />
                    <div className="flex flex-wrap justify-between gap-x-2">
                        <span>Date: {today}</span><span className="ml-auto">Bill No: INV-128</span>
                    </div>
                    <div>Customer: Priya Sharma</div>
                    <hr className={TH_HR} />
                    <table>
                        <thead>
                            <tr>{tcols.map(k => <th key={k} className={k === 'name' ? 'text-left' : 'text-right'}>{HEAD[k]}</th>)}</tr>
                        </thead>
                        <tbody>
                            <tr><td colSpan={tcols.length}><hr className={TH_HR} /></td></tr>
                            {SAMPLE_ITEMS.map(i => (
                                <tr key={i.name}>
                                    {tcols.map(k => <td key={k} className={`py-1 align-top ${k === 'name' ? 'text-left' : 'text-right'}`}>{cell(k, i)}</td>)}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    <hr className={TH_HR} />
                    <div className={`${row} font-bold text-[12px]`}><span className="ml-auto">Grand Total :</span><span>{SAMPLE_TOTAL.toFixed(2)}</span></div>
                    <hr className={TH_HR} />
                    {extras.balance && (
                        <div className="text-[10.7px]">
                            <div className={row}><span className="ml-auto">Previous Bal. :</span><span>250.00</span></div>
                            <div className={`${row} font-bold`}><span className="ml-auto">Total Due :</span><span>250.00</span></div>
                            <hr className={TH_HR} />
                        </div>
                    )}
                    {extras.loyalty && <div>Loyalty points earned on this bill : 13 · Total points : 140</div>}
                    {extras.totalDiscount && <div className="text-center font-bold">You Saved : {saved.toFixed(2)}</div>}
                    {thermalQr}
                    <div className="whitespace-pre-line text-[8px]">{terms || 'E.&O.E.'}</div>
                    <div className="text-center font-bold text-[8px] mt-3">THANK YOU &nbsp; Visit Again</div>
                    <div className="text-center text-[6.7px]">Powered by SELLAR.IN</div>
                </div>

                {settings.enableKot && (
                    <div className="mt-6">
                        {!settings.printerAutoCut && (
                            <div className="flex items-center gap-1 text-[8px] mb-10">
                                <span className="flex-1 border-t border-dashed border-black" />
                                cut here
                                <span className="flex-1 border-t border-dashed border-black" />
                            </div>
                        )}
                        <div className="text-center font-bold text-[18.7px]">KOT</div>
                        <div className="text-center">Kitchen Order Ticket</div>
                        <hr className={TH_HR} />
                        <div className="flex flex-wrap justify-between gap-x-2 text-[10.7px]">
                            <b>Bill No: INV-128</b><span className="ml-auto">{today}</span>
                        </div>
                        <div className="text-[10.7px]">Customer: Priya Sharma</div>
                        <hr className={TH_HR} />
                        <div className={`${row} font-bold text-[10.7px]`}><span>Item</span><span>Qty</span></div>
                        <hr className={TH_HR} />
                        {SAMPLE_ITEMS.map(i => (
                            <div key={i.name} className={`${row} font-bold text-[13.3px] py-2`}><span>{i.name}</span><span>{i.qty}</span></div>
                        ))}
                        <hr className={TH_HR} />
                        <div className={`${row} font-bold text-[10.7px]`}><span>Items: {SAMPLE_ITEMS.length}</span><span>Total Qty: {totalQty}</span></div>
                    </div>
                )}
            </div>
        );
    }

    // ── A5 ──
    if (f === 'A5') {
        return (
            <div className={PAPER} style={{ width: PAPER_W.A5 }}>
                {showWatermark && <div className={WM}>SELLAR.IN</div>}
                <div className="grid grid-cols-[1fr_2fr_1fr] items-center gap-2 p-2 border border-black">
                    <div>{qr}</div>
                    <div className="text-center">
                        <div className="font-bold text-[28px] leading-tight">{name}</div>
                        {business.address && <div className="text-[10px]">{business.address}</div>}
                        {phone && <div className="text-[10px]">Phone : {phone}</div>}
                        {business.gstin && (
                            <div className={`font-bold text-[10px] ${gstinBad ? 'outline outline-2 outline-blue-600 text-amber-700' : ''}`}>
                                GSTIN : {business.gstin}
                            </div>
                        )}
                    </div>
                    <div className="text-right">
                        {business.msmeNumber && <div className="text-[10px]">Msme No : {business.msmeNumber}</div>}
                        {logo}
                    </div>
                </div>
                <div className="grid grid-cols-3 border border-black mt-3 [&>div]:p-2 [&>div]:border-r [&>div]:border-black [&>div]:min-h-[90px] [&>div:last-child]:border-r-0">
                    <div><b>INVOICE DETAILS</b><br /><b>Invoice No : INV-128<br />Date : {today}<br />Place : New Delhi</b></div>
                    <div><b>BILLED TO<br /><br />Priya Sharma<br />Phone : 9811024567</b></div>
                    <div><b>SHIPPED TO<br /><br />Priya Sharma<br />Phone : 9811024567</b></div>
                </div>
                {(() => {
                    const cols = resolveVisibleColumns(
                        { ...normalizeColumns(settings.pdfColumns), image: showPhotos },
                        { showTaxColumns: true, showImages: showPhotos, hasZeroMrp: false, allowed: A5_COLUMNS },
                    );
                    const HEAD = applyColumnLabels({
                        sno: 'S. No.', image: 'Image', name: 'Product', qty: 'Qty.', price: 'Price', salePrice: 'Sale Price',
                        discount: 'Discount', taxRate: 'GST (%)', taxAmt: 'GST Amt', amount: 'Amount',
                    }, settings.columnLabels);
                    const cell = (k: ColKey, i: (typeof SAMPLE_ITEMS)[0], n: number): React.ReactNode => {
                        switch (k) {
                            case 'sno': return n + 1;
                            case 'image': return <span className="inline-block w-10 h-10 bg-gray-200 rounded-sm align-middle" />;
                            case 'name': return i.name;
                            case 'qty': return i.qty;
                            case 'price': return money(i.rate);
                            case 'salePrice': return money(i.sale);
                            case 'discount': return disc(i);
                            case 'taxRate': return '0%';
                            case 'taxAmt': return '0.00';
                            case 'amount': return money(i.amount);
                            default: return '';
                        }
                    };
                    return (
                        <table className="mt-3">
                            <thead>
                                <tr>{cols.map(k => <th key={k} className={GRID_C}>{HEAD[k]}</th>)}</tr>
                            </thead>
                            <tbody>
                                {SAMPLE_ITEMS.map((i, n) => (
                                    <tr key={i.name}>
                                        {cols.map(k => (
                                            <td key={k} className={k === 'name' ? GRID_L : GRID_C}>{cell(k, i, n)}</td>
                                        ))}
                                    </tr>
                                ))}
                                <tr>
                                    <td colSpan={cols.length - 1} className={`${GRID_R} font-bold text-sm`}>GRAND TOTAL</td>
                                    <td className={`${GRID_C} font-bold text-sm`}>{money(SAMPLE_TOTAL)}</td>
                                </tr>
                                {extras.pointsTotal && (
                                    <tr><td colSpan={cols.length} className={`${GRID_L} font-bold`}>Total Points Earned : 15</td></tr>
                                )}
                                {extras.loyalty && (
                                    <tr><td colSpan={cols.length} className={GRID_L}>Loyalty points earned on this bill : 13 · Total points : 140</td></tr>
                                )}
                            </tbody>
                        </table>
                    );
                })()}
                {business.bankName && (
                    <table className="!w-[55%] mt-3.5 ml-auto text-[9px]">
                        <thead><tr><th colSpan={2} className={GRID_C}>BANK DETAIL</th></tr></thead>
                        <tbody>
                            <tr><td className={GRID_L}>Bank : {business.bankName}</td><td className={GRID_L}>A/C No : {business.accountNumber}</td></tr>
                            <tr><td colSpan={2} className={GRID_L}>IFSC : {business.ifscCode}</td></tr>
                        </tbody>
                    </table>
                )}
                <div className="flex justify-between items-end mt-10">
                    <div>
                        <div className="font-bold text-sm mb-1">Terms &amp; Conditions</div>
                        <div className="font-bold whitespace-pre-line text-neutral-600">{terms}</div>
                    </div>
                    <div className="text-center">{sig}<div className="font-bold">Authorised Sign</div></div>
                </div>
                <div className="flex justify-end mt-4 pt-2.5 border-t border-neutral-300">
                    <div className="text-right">Powered by <b className="text-blue-700 underline">SELLAR.IN</b><br />Made with love for a dukandar, by a dukandar</div>
                </div>
            </div>
        );
    }

    // ── A4 ──
    return (
        <div className={PAPER} style={{ width: PAPER_W.A4 }}>
            {showWatermark && <div className={WM}>SELLAR.IN</div>}
            <div className="text-right text-[9px]">Bill generated on {today}</div>
            <div className="grid grid-cols-[1fr_2fr_1fr] items-center gap-2 p-2 border border-black">
                <div>{qr}</div>
                <div className="text-center">
                    <div className="font-bold text-[13px]">{title}</div>
                    <div className="font-bold text-2xl">{name.toUpperCase()}</div>
                    <div>{business.address}</div>
                    {phone && <div>Phone : {phone}</div>}
                    {business.gstin && (
                        <div className={`font-bold mt-1 ${gstinBad ? 'outline outline-2 outline-blue-600 text-amber-700' : ''}`}>
                            GSTIN : {business.gstin} &nbsp; GST Type : REGULAR (Exclusive)
                        </div>
                    )}
                </div>
                <div className="text-right">
                    {business.msmeNumber && <div className="font-bold text-[10px]">Msme No : {business.msmeNumber}</div>}
                    {logo}
                </div>
            </div>
            <div className={TWO}><div>Invoice No. : INV-128<br />Date : {today}</div><div /></div>
            <div className={`${TWO} min-h-[90px]`}>
                <div><b>Billed to :</b><br />Priya Sharma<br />Phone.No. : 9811024567</div>
                <div><b>Shipped to :</b><br />Priya Sharma<br />Phone.No. : 9811024567</div>
            </div>
            {(() => {
                const cols = resolveVisibleColumns(settings.pdfColumns, { showTaxColumns: true, showImages: showPhotos, hasZeroMrp: false, showPoints: true });
                const HEAD = applyColumnLabels({
                    sno: 'S.N.', image: 'Image', name: 'Items', hsn: 'HSN', qty: 'Qty', unit: 'Unit', price: 'MRP',
                    salePrice: 'Sale Price', discount: 'Discount', billDisc: 'Bill Disc.', taxable: 'Subtotal',
                    taxRate: 'IGST', taxAmt: 'IGST Amt', points: 'Points', amount: 'Amount',
                }, settings.columnLabels);
                const cell = (k: ColKey, i: (typeof SAMPLE_ITEMS)[0], n: number): React.ReactNode => {
                    switch (k) {
                        case 'sno': return n + 1;
                        case 'image': return <span className="inline-block w-4 h-4 bg-gray-200 rounded-sm" />;
                        case 'name': return i.name;
                        case 'hsn': return 'N/A';
                        case 'qty': return i.qty;
                        case 'unit': return 'pcs';
                        case 'price': return money(i.rate);
                        case 'salePrice': return money(i.sale);
                        case 'discount': return disc(i);
                        case 'billDisc': return '0.00';
                        case 'taxable': return money(i.amount);
                        case 'taxRate': return '-';
                        case 'taxAmt': return '-';
                        case 'points': return '13';
                        case 'amount': return money(i.amount);
                    }
                };
                return (
                    <table>
                        <thead>
                            <tr>{cols.map(k => <th key={k} className={GRID_C}>{HEAD[k]}</th>)}</tr>
                        </thead>
                        <tbody>
                            {SAMPLE_ITEMS.map((i, n) => (
                                <tr key={i.name}>
                                    {cols.map(k => (
                                        <td key={k} className={k === 'name' ? GRID_L : k === 'amount' ? GRID_R : GRID_C}>{cell(k, i, n)}</td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                );
            })()}
            <div className={TOT}><span>Add : Rounded off (+)</span><span>0.00</span></div>
            <div className={`${TOT} font-bold`}><span>Grand Total &nbsp; 2.000 Unit</span><span>Rs. {money(SAMPLE_TOTAL)}</span></div>
            <div className={TOT}>
                <span>Amount Paid (-){extras.paymentMethods && <small className="ml-2 text-neutral-600">Paid via Cash : 1,000.00</small>}</span>
                <span>{money(SAMPLE_TOTAL)}</span>
            </div>
            {extras.creditNote && <div className={TOT}><span>Paid via Credit Note</span><span>358.00</span></div>}
            <div className={`${TOT} font-bold`}><span>Balance Due</span><span>0.00</span></div>
            <div className={`${TOT} mt-3.5`}>
                <b>Rs. One Thousand Three Hundred and Fifty Eight Only</b>
                <span className="text-right">
                    {extras.balance && <>Previous Balance : 250.00<br /></>}
                    {extras.creditBalance && <>Credit Note Bal. : 100.00<br /></>}
                    {extras.balance && <b>Total Balance Due : 250.00</b>}
                </span>
            </div>
            {extras.pointsTotal && <div className={`${TOT} font-bold`}><span>Total Points Earned : 15</span><span /></div>}
            {extras.loyalty && <div className={TOT}><span>Loyalty points earned on this bill : 13 · Total points : 140</span><span /></div>}
            {business.bankName && (
                <div className={`${TOT} font-bold !justify-start gap-5`}>
                    <span>BANK DETAIL :</span>
                    <span>A/C Holder Name : {business.accountHolderName} &nbsp; IFSC Code : {business.ifscCode}<br />Bank name : {business.bankName} , A/C NO : {business.accountNumber}</span>
                </div>
            )}
            <div className="grid grid-cols-[2fr_1.4fr_1.2fr] border border-black border-t-0 [&>div]:p-2 [&>div]:border-r [&>div]:border-black [&>div]:min-h-[110px] [&>div:last-child]:border-r-0">
                <div><b>Terms &amp; Condition</b><div>E. &amp; O. E.</div><div className="whitespace-pre-line">{terms}</div></div>
                <div><b>Receiver's Signature :</b></div>
                <div className="text-center"><b className="text-[10px]">for {name}</b><div className="min-h-[60px]">{sig}</div><b>Authorised Signatory</b></div>
            </div>
            <div className="text-center mt-5 text-[10px]">Powered by <b className="text-blue-700 underline">SELLAR.IN</b><br />Made with Love in India</div>
        </div>
    );
};
