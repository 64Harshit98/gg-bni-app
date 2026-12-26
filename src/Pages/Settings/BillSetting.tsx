import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import SignatureCanvas from 'react-signature-canvas';
import { QRCodeSVG } from 'qrcode.react';
import { db } from '../../lib/Firebase';
import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import { useAuth } from '../../context/auth-context';
import { State, PLANS } from '../../enums';
import { normalizePlan } from '../../context/Plan';
import { Modal } from '../../constants/Modal';
import { useNavigate } from 'react-router';
import BackButton from '../../Components/BackButton';
import { A5_COLUMNS, COLUMN_DEFS, COLUMN_PRESETS, EXTRA_DEFS, MAX_A4_COLUMNS, THERMAL_COLUMNS, THERMAL_OPTIONAL, normalizeColumns, normalizeExtras, normalizeThermalColumns, thermalLimit, thermalPicks, type ColDef, type ColKey, type PdfColumns, type PdfExtras, type PdfColumnLabels, cleanLabel, normalizeLabels, serializeLabels, NON_RENAMABLE, MAX_LABEL_LENGTH } from '../../Pages/utils/invcoiceColumns';
import PlanLockNote from '../../Components/plan/PlanLockNote';
import { isLitePlan } from '../../constants/freePlan';
import {
    BillPaper,
    DEFAULT_TERMS_AND_CONDITIONS,
    PAPER_W,
    SAMPLE_TOTAL,
    ScaledPaper,
    buildUpiUrl,
    type BillSettingsData,
    type BusinessInfoData,
} from './BillPaper';
import {
    forgetPrinter,
    getPrinterPrefs,
    isBluetoothSupported,
    isPrinterConnected,
    onPrinterChange,
    pickPrinter,
    reconnectSavedPrinter,
    setPrinterPrefs,
    type PrintSpeed,
    type PrintWidth,
    type ThermalPrinterPrefs,
} from '../../lib/thermalPrinter/bluetoothPrinter';
import { printTestPage } from '../../lib/thermalPrinter/printDirect';

// --- Interfaces ---
// The raw shape persisted at companies/{companyId}/settings/bill — a single
// doc shared by this page (pos*-prefixed fields) and
// src/Catalogue/Settings/CatalogueBillSetting.tsx (catalogue*-prefixed
// fields), plus a few unprefixed fields both pages read/write directly.
export interface RawBillSettings {
    companyId: string;
    settingType: 'bill';
    upiId: string;
    signatureBase64: string;
    enableDuplicate: boolean;
    enableTriplicate: boolean;
    discountDisplayFormat: 'amount' | 'percentage';
    enableItemImages: boolean;
    enableWatermark: boolean;
    /** POS 2-inch / 3-inch bills printed from Sales get a KOT for the kitchen below them. */
    enableKot: boolean;
    /** The receipt printer has an auto-cutter: Bluetooth printing cuts after the bill and after the KOT. */
    printerAutoCut: boolean;
    pdfColumns: PdfColumns;
    thermalPdfColumns: PdfColumns;
    pdfExtras: PdfExtras;
    pdfColumnLabels: PdfColumnLabels;
    cataloguePdfColumnLabels: PdfColumnLabels;
    posTermsAndConditions: string;
    posPrintFormat: 'A4' | 'A5' | 'THERMAL58' | 'THERMAL80';
    posWhatsappExtraMessage: string;
    catalogueTermsAndConditions: string;
    cataloguePrintFormat: 'A4' | 'A5' | 'THERMAL58' | 'THERMAL80';
    catalogueWhatsappExtraMessage: string;
}

// Same shape SettingsContext.tsx's other getDefault*Settings functions use —
// a plain object keyed by companyId, persisted the first time any user from
// that company loads the app (see SettingsContext.tsx), so consumers that
// read settings/bill directly (e.g. CatalogueBill.tsx's PDF generator) can
// trust the doc always has real values instead of needing their own
// hardcoded fallback text.
export const getDefaultBillSettings = (companyId: string): RawBillSettings => ({
    companyId,
    settingType: 'bill',
    upiId: '',
    signatureBase64: '',
    enableDuplicate: false,
    enableTriplicate: false,
    discountDisplayFormat: 'amount',
    enableItemImages: false,
    enableWatermark: true,
    enableKot: false,
    printerAutoCut: false,
    pdfColumns: normalizeColumns(),
    thermalPdfColumns: normalizeThermalColumns(),
    pdfExtras: normalizeExtras(),
    pdfColumnLabels: {},
    cataloguePdfColumnLabels: {},
    posTermsAndConditions: DEFAULT_TERMS_AND_CONDITIONS,
    posPrintFormat: 'A4',
    posWhatsappExtraMessage: '',
    catalogueTermsAndConditions: DEFAULT_TERMS_AND_CONDITIONS,
    cataloguePrintFormat: 'A4',
    catalogueWhatsappExtraMessage: '',
});

// ─────────────────────────────────────────────────────────────
// UI-ONLY helpers (styling, icons, preview). No data logic here.
// ─────────────────────────────────────────────────────────────

const ICONS: Record<string, string[]> = {
    store: ['M3 9l1.5-5h15L21 9M4 9v11h16V9M3 9h18M10 20v-5h4v5'],
    qr: ['M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 14h2M14 18h2M18 18h2v2'],
    print: ['M6 9V3h12v6M6 18H4a1 1 0 0 1-1-1v-6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6a1 1 0 0 1-1 1h-2', 'M6 14h12v7H6z'],
    pen: ['M3 21c3-1 5-3 6-6l8-8 3 3-8 8c-3 1-5 3-6 6z', 'M14 6l3 3'],
    whatsapp: ['M4 20l1.3-4A8 8 0 1 1 8 18.7z', 'M9 9.5c0 3 2.5 5.5 5.5 5.5l1-1.5-2-1-1 .8a4 4 0 0 1-2.3-2.3l.8-1-1-2z'],
    list: ['M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01'],
    doc: ['M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z', 'M14 3v5h5'],
    copy: ['M10 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2z', 'M16 8V4a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h4'],
    image: ['M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', 'M11 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0z', 'm21 17-5-5-9 8'],
    percent: ['M19 5 5 19', 'M9 6.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z', 'M20 17.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z'],
    check: ['M5 12.5l4.5 4.5L19 7'],
    lock: ['M7 11h10a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2z', 'M8 11V7a4 4 0 0 1 8 0v4'],
    edit: ['M17 3l4 4L8 20H4v-4z'],
    eye: ['M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z', 'M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z'],
    eyeOff: ['M3 3l18 18', 'M10.6 6.1A9.8 9.8 0 0 1 12 6c6.5 0 10 6 10 6a17 17 0 0 1-3.2 3.9', 'M6.6 7.6C3.9 9.3 2 12 2 12s3.5 6 10 6c1.5 0 2.8-.3 4-.8'],
    wallet: ['M19 7V5a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2V6', 'M17.7 13.5a1.2 1.2 0 1 1-2.4 0 1.2 1.2 0 0 1 2.4 0z'],
    undo: ['M9 14 4 9l5-5', 'M4 9h11a5 5 0 0 1 0 10h-3'],
    info: ['M12 3 2 20h20z', 'M12 10v4M12 17h.01'],
    upload: ['M12 21V9M7 14l5-5 5 5M4 3h16'],
};

const Icon: React.FC<{ name: string; size?: number; strokeWidth?: number }> = ({ name, size = 16, strokeWidth = 1.75 }) => (
    <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="shrink-0"
    >
        {(ICONS[name] || []).map((d, i) => (
            <path key={i} d={d} />
        ))}
    </svg>
);

const SECTIONS: { id: string; label: string; icon: string }[] = [
    { id: 'bs-business', label: 'Business details', icon: 'store' },
    { id: 'bs-payment', label: 'UPI payment', icon: 'qr' },
    { id: 'bs-print', label: 'Print', icon: 'print' },
    { id: 'bs-columns', label: 'Bill layout', icon: 'list' },
    { id: 'bs-signature', label: 'Signature', icon: 'pen' },
    { id: 'bs-whatsapp', label: 'WhatsApp message', icon: 'whatsapp' },
    { id: 'bs-terms', label: 'Terms & conditions', icon: 'list' },
];

const scrollToSection = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
};

// UI only: find the nearest scrollable ancestor (app layout may scroll inside a div, not window)
const getScrollParent = (el: HTMLElement | null): HTMLElement | Window => {
    let node = el?.parentElement || null;
    while (node) {
        const { overflowY } = getComputedStyle(node);
        if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) {
            return node;
        }
        node = node.parentElement;
    }
    return window;
};

const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/i;
const PAN_RE = /^[A-Z]{5}\d{4}[A-Z]$/i;
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/i;

const maskAccount = (n: string) => (n && n.length > 4 ? `•••• •••• ${n.slice(-4)}` : n);

// Only thing that can't be expressed as Tailwind utilities: hide the app and
// print just the sample bill (rendered in a portal under <body>).
const PRINT_CSS = `@media print {
  body > *:not(.bs-print-root) { display: none !important; }
  html, body { margin: 0 !important; padding: 0 !important; background: #fff !important; }
  .bs-print-root, .bs-print-root * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}`;

// ───── Shared Tailwind class strings ─────
const CARD = 'bg-white border border-indigo-100 shadow-sm rounded-sm overflow-hidden min-w-0 scroll-mt-[130px] lg:scroll-mt-[90px]';
const OPT = 'grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1.5 items-center px-3.5 py-3 lg:px-[18px] lg:py-3.5 border-b border-indigo-100 last:border-b-0';
const OPT_X = 'col-span-full grid gap-2.5';
const OPT_T = 'flex items-center gap-2 text-sm font-medium leading-5 text-slate-900 [&>svg]:text-slate-500';
const OPT_D = 'text-xs leading-[18px] text-slate-500 mt-0.5';
const BTN = 'inline-flex items-center justify-center gap-2 h-10 px-4 rounded-sm border border-transparent text-sm font-medium whitespace-nowrap transition-colors disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';
const BTN_SM = 'h-8 px-3 text-[13px]';
const BTN_PRIMARY = `${BTN} bg-blue-600 text-white hover:bg-blue-700`;
const BTN_SECONDARY = `${BTN} bg-white text-slate-900 border-slate-400 hover:bg-indigo-50`;
const BTN_DANGER = `${BTN} text-red-600 hover:bg-red-50`;
const BTN_GHOST = `${BTN} text-slate-600 hover:bg-indigo-50 hover:text-slate-900`;
const BTN_LINK = `${BTN} h-6 px-1.5 text-blue-600 hover:bg-blue-50`;
const NOTE = 'flex items-start gap-2 px-3 py-2.5 text-[13px] leading-[19px] font-medium bg-amber-50 text-amber-800 rounded-sm';
const TEXTAREA = 'w-full rounded-sm border border-slate-400 px-3 py-2.5 text-sm leading-[22px] text-slate-900 bg-white resize-y outline-none placeholder:text-slate-500 focus:outline-2 focus:outline focus:outline-offset-1 focus:outline-blue-600';
const RESET_BTN = 'ml-auto hidden lg:block text-xs text-slate-500 hover:text-slate-900 hover:underline';

const TINTS: Record<string, string> = {
    blue: 'bg-blue-100 text-blue-600',
    green: 'bg-green-100 text-green-700',
    amber: 'bg-amber-100 text-amber-700',
    magenta: 'bg-pink-100 text-pink-700',
};

const CardHeader: React.FC<{ icon: string; tint?: keyof typeof TINTS; title: string; sub: string; onReset?: () => void }> = ({
    icon, tint = 'blue', title, sub, onReset,
}) => (
    <div className="flex items-center gap-3 px-3.5 py-3 lg:px-[18px] lg:py-3.5 border-b border-indigo-100">
        <span className={`w-8 h-8 shrink-0 inline-grid place-items-center rounded-sm ${TINTS[tint]}`}>
            <Icon name={icon} size={18} />
        </span>
        <div className="flex-1 min-w-0">
            <b className="block text-[15px] lg:text-base leading-[22px] font-semibold">{title}</b>
            <small className="block text-xs leading-[18px] text-slate-500 font-normal">{sub}</small>
        </div>
        {onReset && (
            <button type="button" className={RESET_BTN} onClick={onReset}>
                Reset to default
            </button>
        )}
    </div>
);

const ChangedTag: React.FC = () => (
    <span className="ml-2 px-2 py-px rounded-sm bg-white text-blue-600 text-[10px] font-semibold uppercase tracking-wider">Changed</span>
);

const Toggle: React.FC<{ checked: boolean; onChange: (v: boolean) => void }> = ({ checked, onChange }) => (
    <label className="inline-flex cursor-pointer">
        <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} className="sr-only peer" />
        <span className="relative inline-block w-10 h-[22px] rounded-full bg-slate-400 shrink-0 transition-colors peer-checked:bg-blue-600 after:content-[''] after:absolute after:top-[3px] after:left-[3px] after:w-4 after:h-4 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:after:translate-x-[18px] peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-blue-600" />
    </label>
);

// Small tap-to-toggle chip used by the column and extra-row pickers
const Chip: React.FC<{ on: boolean; changed?: boolean; disabled?: boolean; label: string; title?: string; badge?: string; onClick: () => void }> = ({
    on, changed, disabled, label, title, badge, onClick,
}) => (
    <button
        type="button"
        aria-pressed={on}
        disabled={disabled}
        title={title}
        onClick={onClick}
        className={`inline-flex items-center gap-1.5 h-8 px-3 rounded-sm border text-[13px] font-medium ${on
            ? 'bg-blue-50 border-blue-600 text-blue-700'
            : 'bg-white border-slate-400 text-slate-600 hover:bg-indigo-50'
            } ${changed ? 'ring-2 ring-blue-200' : ''} ${disabled ? 'opacity-45 cursor-not-allowed' : ''}`}
    >
        {on && <Icon name="check" size={13} strokeWidth={2.5} />}
        {label}
        {badge && <span className="text-[9px] font-semibold tracking-wide px-1 rounded-sm bg-slate-200 text-slate-600">{badge}</span>}
    </button>
);

const SELECT = 'h-9 px-2.5 rounded-sm border border-slate-400 bg-white text-sm text-slate-900 outline-none focus:outline-2 focus:outline focus:outline-offset-1 focus:outline-blue-600';

// Bluetooth thermal printer for THIS device. Kept in localStorage (see
// lib/thermalPrinter/bluetoothPrinter.ts), not in settings/bill: each phone
// or PC pairs with the printer next to it, so it applies immediately and is
// not part of the page's Save / Discard.
const ThermalPrinterCard: React.FC<{ paperMm: 58 | 80 }> = ({ paperMm }) => {
    const [prefs, setPrefs] = useState<ThermalPrinterPrefs>(getPrinterPrefs);
    const [connected, setConnected] = useState(isPrinterConnected);
    const [busy, setBusy] = useState<'connect' | 'test' | null>(null);
    const [error, setError] = useState('');
    const supported = isBluetoothSupported();

    useEffect(() => {
        const sync = () => {
            setPrefs(getPrinterPrefs());
            setConnected(isPrinterConnected());
        };
        const off = onPrinterChange(sync);
        // Quietly restore the saved printer so the status is accurate.
        if (supported && getPrinterPrefs().deviceId) void reconnectSavedPrinter().then(sync);
        return off;
    }, [supported]);

    const update = (patch: Partial<ThermalPrinterPrefs>) => setPrefs(setPrinterPrefs(patch));

    const handleConnect = async () => {
        setError('');
        setBusy('connect');
        try {
            await pickPrinter();
            update({ enabled: true });
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(null);
        }
    };

    const handleTest = async () => {
        setError('');
        setBusy('test');
        try {
            await printTestPage(paperMm);
        } finally {
            setBusy(null);
        }
    };

    const defaultDots = paperMm === 80 ? 576 : 384;

    return (
        <div className={OPT}>
            <div className={OPT_X}>
                <div>
                    <div className={OPT_T}><Icon name="print" />Bluetooth printer on this device</div>
                    <div className={OPT_D}>
                        Print thermal bills straight to the printer, with no PDF page or print dialog.
                        Saved on this phone or computer right away. You don&rsquo;t need to press Save.
                    </div>
                </div>

                {!supported ? (
                    <div className={NOTE}>
                        <Icon name="info" />
                        <span>
                            This browser can&rsquo;t connect to Bluetooth printers. Use Chrome on Android, or Chrome / Edge
                            on a computer. On iPhone, bills keep opening as a PDF.
                        </span>
                    </div>
                ) : (
                    <>
                        <div className="flex flex-wrap items-center gap-2.5 p-3 rounded-sm border border-indigo-100 bg-indigo-50/60">
                            <span
                                className={`w-2.5 h-2.5 rounded-full shrink-0 ${connected ? 'bg-green-600' : prefs.deviceId ? 'bg-amber-500' : 'bg-slate-400'}`}
                                aria-hidden="true"
                            />
                            <div className="flex-1 min-w-[140px]">
                                <b className="block text-sm font-semibold leading-5">
                                    {prefs.deviceName || 'No printer connected'}
                                </b>
                                <small className="block text-xs text-slate-500">
                                    {connected
                                        ? 'Connected'
                                        : prefs.deviceId
                                            ? 'Saved. Connects when you print.'
                                            : 'Turn the printer on, then tap Connect printer.'}
                                </small>
                            </div>
                            <div className="flex flex-wrap gap-2">
                                <button
                                    type="button"
                                    className={`${prefs.deviceId ? BTN_SECONDARY : BTN_PRIMARY} ${BTN_SM}`}
                                    onClick={handleConnect}
                                    disabled={busy !== null}
                                >
                                    {busy === 'connect' ? 'Connecting…' : prefs.deviceId ? 'Change printer' : 'Connect printer'}
                                </button>
                                {prefs.deviceId && (
                                    <>
                                        <button
                                            type="button"
                                            className={`${BTN_SECONDARY} ${BTN_SM}`}
                                            onClick={handleTest}
                                            disabled={busy !== null}
                                        >
                                            {busy === 'test' ? 'Printing…' : 'Test print'}
                                        </button>
                                        <button
                                            type="button"
                                            className={`${BTN_DANGER} ${BTN_SM}`}
                                            onClick={() => { forgetPrinter(); setError(''); }}
                                            disabled={busy !== null}
                                        >
                                            Forget
                                        </button>
                                    </>
                                )}
                            </div>
                        </div>

                        {error && (
                            <div className={NOTE}>
                                <Icon name="info" />
                                <span>{error}</span>
                            </div>
                        )}

                        <div className="flex items-center justify-between gap-4">
                            <div>
                                <div className="text-sm font-medium leading-5">Print bills directly to this printer</div>
                                <div className={OPT_D}>When off, Print opens the PDF like before.</div>
                            </div>
                            <Toggle
                                checked={prefs.enabled && !!prefs.deviceId}
                                onChange={v => {
                                    if (!prefs.deviceId) return;
                                    update({ enabled: v });
                                }}
                            />
                        </div>

                        <details className="text-sm">
                            <summary className="cursor-pointer select-none text-xs font-medium text-blue-600 hover:underline">
                                Printer not in the list, or prints wrongly?
                            </summary>
                            <div className="grid gap-3 mt-3">
                                <ul className="m-0 pl-4 list-disc text-xs leading-[18px] text-slate-600 grid gap-1">
                                    <li>Turn the printer on and keep it near the phone. Disconnect it from any other phone or app.</li>
                                    <li>In Android settings, allow Chrome to use <b>Nearby devices</b> (and Location on older Android), and turn Bluetooth on.</li>
                                    <li>
                                        Only Bluetooth Low Energy printers appear in the list. If yours never shows up, it only
                                        supports classic Bluetooth. Bills will keep opening as a PDF on that printer.
                                    </li>
                                    <li>Edges cut off or the print looks too small? Change the print width below.</li>
                                    <li>Garbled or half-printed bills? Choose a slower sending speed.</li>
                                </ul>
                                <label className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="text-sm">Print width</span>
                                    <select
                                        className={SELECT}
                                        value={String(prefs.widthDots)}
                                        onChange={e =>
                                            update({ widthDots: e.target.value === 'auto' ? 'auto' : (Number(e.target.value) as PrintWidth) })
                                        }
                                    >
                                        <option value="auto">Automatic ({defaultDots} dots)</option>
                                        <option value="384">384 dots · 2-inch printers</option>
                                        <option value="512">512 dots · some 3-inch printers</option>
                                        <option value="576">576 dots · most 3-inch printers</option>
                                    </select>
                                </label>
                                <label className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="text-sm">Sending speed</span>
                                    <select
                                        className={SELECT}
                                        value={prefs.speed}
                                        onChange={e => update({ speed: e.target.value as PrintSpeed })}
                                    >
                                        <option value="safe">Slow · most reliable</option>
                                        <option value="normal">Normal</option>
                                        <option value="fast">Fast</option>
                                    </select>
                                </label>
                                <div className="flex items-center justify-between gap-4">
                                    <span className="text-sm">Cut paper after each bill</span>
                                    <Toggle checked={prefs.cut} onChange={v => update({ cut: v })} />
                                </div>
                            </div>
                        </details>
                    </>
                )}
            </div>
        </div>
    );
};

// Live bill preview. Reads the same state the page already holds — it does
// not touch Firestore or change any setting.
const BillPreview: React.FC<{
    business: BusinessInfoData;
    settings: BillSettingsData;
    gstinBad: boolean;
    onPrintTest: () => void;
}> = ({ business, settings, gstinBad, onPrintTest }) => {
    const fmt = settings.printFormat || 'A4';
    const fmtLabel = fmt === 'THERMAL58' ? '2-inch' : fmt === 'THERMAL80' ? '3-inch' : fmt;

    return (
        <div className={CARD} id="bs-preview">
            <div className="bg-indigo-50/60 p-3.5 grid gap-2.5">
                <div className="flex items-center gap-2">
                    <b className="text-sm flex-1">Bill preview</b>
                    {settings.enableDuplicate && (
                        <span className="text-[11px] font-semibold tracking-wide px-2.5 py-0.5 bg-indigo-50 text-slate-600 border border-indigo-100 rounded-sm whitespace-nowrap">
                            {settings.enableTriplicate ? '3 copies' : '2 copies'}
                        </span>
                    )}
                    <span className="text-[11px] font-semibold tracking-wide px-2.5 py-0.5 bg-blue-100 text-blue-600 border border-blue-100 rounded-sm whitespace-nowrap">
                        {fmtLabel}
                    </span>
                </div>

                <ScaledPaper width={PAPER_W[fmt]}>
                    <BillPaper business={business} settings={settings} gstinBad={gstinBad} />
                </ScaledPaper>

                <div className="text-xs text-slate-500">
                    Same layout as your real printed bill. Updates as you change settings. A newly drawn signature shows here after you save.
                </div>
                <button type="button" aria-label="Print test bill" className={`${BTN_SECONDARY} ${BTN_SM} justify-self-start`} onClick={onPrintTest}>
                    <Icon name="print" />
                    <span className="hidden sm:inline">Print test bill</span>
                </button>
            </div>
        </div>
    );
};

const BillSettings: React.FC = () => {
    const { currentUser } = useAuth();
    const navigate = useNavigate();
    const sigPadRef = useRef<any>(null);
    const uploadRef = useRef<HTMLInputElement>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [isSaving, setIsSaving] = useState(false);
    const [modal, setModal] = useState<{ message: string; type: State } | null>(null);
    // UI only: reveal/hide the masked account number in the read-only summary.
    const [showAccount, setShowAccount] = useState(false);
    // UI only: last loaded/saved values, used to show "N unsaved changes" + Discard.
    const [savedSettings, setSavedSettings] = useState<BillSettingsData | null>(null);
    const [sigDirty, setSigDirty] = useState(false);
    const [activeSection, setActiveSection] = useState<string>(SECTIONS[0].id);
    const navLockRef = useRef<number | null>(null);

    // Calculator Billing plans (POS Basic, Calc+Catalogue) always print on a
    // 2-inch thermal printer — Journal.tsx forces THERMAL58 at print time
    // regardless of what's saved here, so lock the setting itself to match
    // instead of letting the user pick a format that's silently ignored.
    const currentPlan = normalizePlan((currentUser as any)?.plan);
    const isThermalOnlyPlan = currentPlan === PLANS.POS_BASIC || currentPlan === PLANS.CALC_CATALOG;

    const [businessInfo, setBusinessInfo] = useState<BusinessInfoData>({
        companyName: '',
        address: '',
        phone: '',
        email: '',
        gstin: '',
        panNumber: '',
        msmeNumber: '',
        bankName: '',
        accountHolderName: '',
        accountNumber: '',
        ifscCode: '',
        companyLogo: '',
    });

    const [settings, setSettings] = useState<BillSettingsData>({
        upiId: '',
        termsAndConditions: DEFAULT_TERMS_AND_CONDITIONS,
        signatureBase64: '',
        printFormat: 'A4',
        whatsappExtraMessage: '',
        enableDuplicate: false,
        enableTriplicate: false,
        discountDisplayFormat: 'amount',
        enableItemImages: false,
        enableWatermark: true,
        enableKot: false,
        printerAutoCut: false,
        pdfColumns: normalizeColumns(),
        thermalColumns: normalizeThermalColumns(),
        pdfExtras: normalizeExtras(),
        columnLabels: {},
    });

    const formatAddress = (addr: any): string => {
        if (!addr) return '';
        if (typeof addr === 'string') return addr;
        const { streetAddress, city, state, postalCode, zipCode, pincode } = addr;
        const parts = [streetAddress, city, state].filter(part => part && part.trim() !== '');
        let fullAddress = parts.join(', ');
        const code = postalCode || zipCode || pincode;
        if (code) fullAddress += ` - ${code}`;
        return fullAddress;
    };

    // --- 1. Load Data with Priority Fallback ---
    useEffect(() => {
        const fetchData = async () => {
            if (!currentUser?.companyId) return;

            try {
                setIsLoading(true);
                const companyId = currentUser.companyId;

                const businessDocRef = doc(db, 'companies', companyId, 'business_info', companyId);
                const settingsDocRef = doc(db, 'companies', companyId, 'settings', 'bill');
                const userDocRef = currentUser.uid
                    ? doc(db, 'companies', companyId, 'users', currentUser.uid)
                    : null;

                const [businessSnap, settingsSnap, userSnap] = await Promise.all([
                    getDoc(businessDocRef),
                    getDoc(settingsDocRef),
                    userDocRef ? getDoc(userDocRef) : Promise.resolve(null),
                ]);

                const bData = businessSnap.exists() ? businessSnap.data() : {};
                const sData = settingsSnap.exists() ? settingsSnap.data() : {};
                const uData = userSnap?.exists() ? userSnap.data() : {};
                setBusinessInfo({
                    companyName: bData.businessName || bData.name || 'Not Set',
                    address: formatAddress(bData),
                    phone: bData.phoneNumber || bData.phone || uData.phoneNumber || uData.phone || 'Not Set',
                    email: bData.email || uData.email || 'Not Set',
                    gstin: bData.gstin || '',
                    panNumber: bData.panNumber || '',
                    msmeNumber: bData.msmeUdyamNumber || bData.registrationNumber || '',
                    bankName: bData.bankName || '',
                    accountHolderName: bData.accountHolderName || '',
                    accountNumber: bData.accountNumber || '',
                    ifscCode: bData.ifscCode || '',
                    companyLogo: bData.companyLogo || '',
                });

                const loadedSettings: BillSettingsData = {
                    upiId: sData.upiId || bData.upiId || '',
                    termsAndConditions: sData.posTermsAndConditions || DEFAULT_TERMS_AND_CONDITIONS,
                    signatureBase64: sData.signatureBase64 || '',
                    printFormat: isThermalOnlyPlan
                        ? (sData.posPrintFormat === 'THERMAL80' ? 'THERMAL80' : 'THERMAL58')
                        : (sData.posPrintFormat || 'A4'),
                    whatsappExtraMessage: sData.posWhatsappExtraMessage || '',
                    enableDuplicate: sData.enableDuplicate ?? !!sData.enableTriplicate,
                    enableTriplicate: sData.enableTriplicate || false,
                    discountDisplayFormat: sData.discountDisplayFormat || 'amount',
                    enableItemImages: sData.enableItemImages || false,
                    enableWatermark: sData.enableWatermark ?? true,
                    enableKot: !!sData.enableKot,
                    printerAutoCut: !!sData.printerAutoCut,
                    pdfColumns: normalizeColumns(sData.pdfColumns),
                    thermalColumns: normalizeThermalColumns(sData.thermalPdfColumns),
                    pdfExtras: normalizeExtras(sData.pdfExtras),
                    columnLabels: normalizeLabels(sData.pdfColumnLabels),
                };

                setSettings(loadedSettings);
                setSavedSettings(loadedSettings); // UI only: baseline for "unsaved changes"
            } catch (error) {
                console.error('Error fetching bill settings:', error);
                setModal({ message: 'Failed to load settings.', type: State.ERROR });
            } finally {
                setIsLoading(false);
            }
        };

        fetchData();
    }, [currentUser]);

    useEffect(() => {
        if (isLoading || typeof IntersectionObserver === 'undefined') return;

        const obs = new IntersectionObserver(
            entries => {
                if (navLockRef.current) return;
                entries.forEach(en => {
                    if (en.isIntersecting) setActiveSection(en.target.id);
                });
            },
            { rootMargin: '-25% 0px -65% 0px' }
        );
        SECTIONS.forEach(sec => {
            const el = document.getElementById(sec.id);
            if (el) obs.observe(el);
        });

        // Bottom pe pahunche toh last section active (T&C strip tak nahi pahunchta)
        const lastEl = document.getElementById(SECTIONS[SECTIONS.length - 1].id);
        const scroller = getScrollParent(lastEl);
        const onScroll = () => {
            if (navLockRef.current) return;
            const atBottom =
                scroller === window
                    ? window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4
                    : (scroller as HTMLElement).scrollTop + (scroller as HTMLElement).clientHeight >=
                    (scroller as HTMLElement).scrollHeight - 4;
            if (atBottom) setActiveSection(SECTIONS[SECTIONS.length - 1].id);
        };
        scroller.addEventListener('scroll', onScroll, { passive: true });

        return () => {
            obs.disconnect();
            scroller.removeEventListener('scroll', onScroll);
        };
    }, [isLoading, settings.printFormat]);

    const handleNavClick = (id: string) => {
        setActiveSection(id);
        if (navLockRef.current) window.clearTimeout(navLockRef.current);
        navLockRef.current = window.setTimeout(() => {
            navLockRef.current = null;
        }, 800);
        scrollToSection(id);
    };
    const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        const { name, value } = e.target;
        setSettings(prev => ({ ...prev, [name]: value }));
    };

    const clearSignature = () => {
        sigPadRef.current?.clear();
        setSettings(prev => ({ ...prev, signatureBase64: '' }));
    };

    // --- 2. Save Data ---
    const handleSave = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!currentUser?.companyId) return;

        try {
            setIsSaving(true);

            let currentSignature = settings.signatureBase64;

            // Only touch the signature if the user actually drew / uploaded / cleared it.
            // An empty canvas alone must NOT wipe the saved signature.
            if (sigDirty && sigPadRef.current) {
                currentSignature = sigPadRef.current.isEmpty()
                    ? ''
                    : sigPadRef.current.getCanvas().toDataURL('image/png');
            }

            const dataToSave = {
                // Editable settings (shared)
                upiId: settings.upiId,
                signatureBase64: currentSignature,

                // Editable settings (independent per bill type)
                posTermsAndConditions: settings.termsAndConditions,
                posPrintFormat: isThermalOnlyPlan
                    ? (settings.printFormat === 'THERMAL80' ? 'THERMAL80' : 'THERMAL58')
                    : settings.printFormat,
                posWhatsappExtraMessage: settings.whatsappExtraMessage,
                enableDuplicate: settings.enableDuplicate || false,
                // Triplicate duplicate ke andar hai: duplicate OFF to triplicate bhi OFF
                enableTriplicate: settings.enableDuplicate ? (settings.enableTriplicate || false) : false,
                discountDisplayFormat: settings.discountDisplayFormat || 'amount',
                enableItemImages: settings.enableItemImages || false,
                enableWatermark: settings.enableWatermark ?? true,
                enableKot: !!settings.enableKot,
                printerAutoCut: !!settings.printerAutoCut,
                pdfColumns: normalizeColumns(settings.pdfColumns),
                thermalPdfColumns: normalizeThermalColumns(settings.thermalColumns),
                pdfExtras: normalizeExtras(settings.pdfExtras),
                pdfColumnLabels: serializeLabels(settings.columnLabels),

                // Always sync from businessInfo so these stay fresh
                companyGstin: businessInfo.gstin,
                panNumber: businessInfo.panNumber,
                msmeNumber: businessInfo.msmeNumber,
                accountName: businessInfo.accountHolderName,
                accountNumber: businessInfo.accountNumber,
                bankName: businessInfo.bankName,
                ifscCode: businessInfo.ifscCode,
                updatedAt: serverTimestamp(),
            };

            const docRef = doc(db, 'companies', currentUser.companyId, 'settings', 'bill');
            await setDoc(docRef, dataToSave, { merge: true });

            setSettings(prev => ({ ...prev, signatureBase64: currentSignature }));
            setSavedSettings({ ...settings, signatureBase64: currentSignature }); // UI only
            // Saved signature ab <img> se dikhta hai — canvas clear karo warna double dikhega
            sigPadRef.current?.clear(); // UI only
            setSigDirty(false); // UI only
            setModal({ message: 'Bill settings saved successfully!', type: State.SUCCESS });
        } catch (error) {
            console.error('Error saving bill settings:', error);
            setModal({ message: 'Failed to save settings.', type: State.ERROR });
        } finally {
            setIsSaving(false);
        }
    };

    // ── UI-only handlers (local state only — nothing is written until Save) ──
    const redrawSignature = (dataUrl?: string) => {
        sigPadRef.current?.clear();
        if (dataUrl) sigPadRef.current?.fromDataURL(dataUrl);
    };

    const handleDiscard = () => {
        if (!savedSettings) return;
        setSettings(savedSettings);
        sigPadRef.current?.clear(); // saved signature ab <img> se dikhta hai
        setSigDirty(false);
    };

    const handleClearSignatureClick = () => {
        clearSignature();
        setSigDirty(!!savedSettings?.signatureBase64);
    };

    const handleUploadSignature = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
            redrawSignature(String(reader.result));
            setSigDirty(true);
        };
        reader.readAsDataURL(file);
        e.target.value = '';
    };

    const resetSection = (id: string) => {
        setSettings(prev => {
            switch (id) {
                case 'bs-payment':
                    return { ...prev, upiId: '' };
                case 'bs-print':
                    return {
                        ...prev,
                        printFormat: isThermalOnlyPlan ? 'THERMAL58' : 'A4',
                        enableDuplicate: false,
                        enableTriplicate: false,
                        enableItemImages: false,
                        enableWatermark: true,
                        enableKot: false,
                        printerAutoCut: false,
                        discountDisplayFormat: 'amount',
                    };
                case 'bs-columns':
                    return { ...prev, pdfColumns: normalizeColumns(), thermalColumns: normalizeThermalColumns(), pdfExtras: normalizeExtras(), columnLabels: {} };
                case 'bs-whatsapp':
                    return { ...prev, whatsappExtraMessage: '' };
                case 'bs-terms':
                    return { ...prev, termsAndConditions: DEFAULT_TERMS_AND_CONDITIONS };
                default:
                    return prev;
            }
        });
        if (id === 'bs-signature') handleClearSignatureClick();
    };

    // Prints the same sample bill at its real paper size.
    const handlePrintTestBill = () => {
        const f = settings.printFormat || 'A4';
        const size = f === 'A4' ? 'A4' : f === 'A5' ? 'A5' : f === 'THERMAL58' ? '58mm auto' : '80mm auto';
        const st = document.createElement('style');
        st.textContent = `@page { size: ${size}; margin: 0; }`;
        document.head.appendChild(st);
        const cleanup = () => {
            st.remove();
            window.removeEventListener('afterprint', cleanup);
        };
        window.addEventListener('afterprint', cleanup);
        window.print();
    };

    if (isLoading) {
        return (
            <div className="min-h-screen bg-indigo-50 flex items-center justify-center">
                <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
                <span className="ml-3 text-slate-600 font-medium text-sm">Loading settings...</span>
            </div>
        );
    }

    // ── UI-only view helpers ──
    const FORMAT_OPTIONS: {
        value: 'A4' | 'A5' | 'THERMAL58' | 'THERMAL80';
        title: string;
        desc: string;
        paperW: number;
        lines: number[];
        hidden?: boolean;
    }[] = [
            { value: 'A4', title: 'A4 size', desc: 'Full page · GST invoices, wholesale', paperW: 40, lines: [70, 100, 100, 100, 60], hidden: isThermalOnlyPlan },
            { value: 'A5', title: 'A5 size', desc: 'Half page · Compact invoices', paperW: 32, lines: [70, 100, 100, 60], hidden: isThermalOnlyPlan },
            { value: 'THERMAL58', title: '2-inch thermal', desc: '58 mm roll · Small receipt printers', paperW: 18, lines: [60, 100, 80] },
            { value: 'THERMAL80', title: '3-inch thermal', desc: '80 mm roll · Most counter printers', paperW: 26, lines: [60, 100, 100, 80] },
        ];

    // Details that will print wrongly (display-only checks on read-only data)
    const gstinBad = !!businessInfo.gstin && !GSTIN_RE.test(businessInfo.gstin.trim());
    const panBad = !!businessInfo.panNumber && !PAN_RE.test(businessInfo.panNumber.trim());
    const msmeBad = !!businessInfo.msmeNumber && businessInfo.msmeNumber.trim().length < 8;
    const ifscBad = !!businessInfo.ifscCode && !IFSC_RE.test(businessInfo.ifscCode.trim());
    const fixCount = [gstinBad, panBad, msmeBad, ifscBad].filter(Boolean).length;

    const roField = (label: string, value: string, opts?: { full?: boolean; num?: boolean; hint?: string }) => (
        <div
            className={`px-3.5 py-3 sm:px-[18px] border-b border-indigo-100 min-w-0 sm:[&:nth-child(odd):not(.col-span-full)]:border-r ${opts?.full ? 'col-span-full' : ''}`}
        >
            <dt className="text-[11px] font-semibold tracking-wider uppercase text-slate-500 mb-[3px]">{label}</dt>
            <dd className={`text-sm leading-5 break-words ${value ? 'font-medium text-slate-900' : 'font-normal text-slate-500'} ${opts?.num ? 'tabular-nums' : ''}`}>
                {value || 'Not added'}
            </dd>
            {opts?.hint && (
                <span className="flex items-center gap-1 text-xs leading-[18px] text-amber-700 font-medium mt-0.5">
                    <Icon name="info" size={13} />
                    {opts.hint}
                </span>
            )}
        </div>
    );

    const SUBH = 'col-span-full px-3.5 pt-2.5 pb-1.5 sm:px-[18px] text-[11px] font-semibold tracking-wider uppercase text-slate-500 bg-indigo-50/60';

    const discountExample =
        (settings.discountDisplayFormat ?? 'amount') === 'percentage'
            ? { disc: '10%', after: '₹900' }
            : { disc: '₹100', after: '₹900' };

    const waMessage = (settings.whatsappExtraMessage || '').trim();
    const waLen = (settings.whatsappExtraMessage || '').length;
    const shownCompany =
        businessInfo.companyName && businessInfo.companyName !== 'Not Set' ? businessInfo.companyName : 'your shop';
    const nowTime = new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });

    // Unsaved-change tracking (compares against what was loaded / last saved)
    const base = savedSettings;
    const chg = {
        upi: !!base && (settings.upiId || '') !== (base.upiId || ''),
        size: !!base && settings.printFormat !== base.printFormat,
        duplicate: !!base && !!settings.enableDuplicate !== !!base.enableDuplicate,
        triplicate: !!base && !!settings.enableTriplicate !== !!base.enableTriplicate,
        photos: !!base && !!settings.enableItemImages !== !!base.enableItemImages,
        watermark: !!base && (settings.enableWatermark ?? true) !== (base.enableWatermark ?? true),
        kot: !!base && !!settings.enableKot !== !!base.enableKot,
        autoCut: !!base && !!settings.printerAutoCut !== !!base.printerAutoCut,
        discount: !!base && (settings.discountDisplayFormat ?? 'amount') !== (base.discountDisplayFormat ?? 'amount'),
        columns: !!base && (
            JSON.stringify(normalizeColumns(settings.pdfColumns)) !== JSON.stringify(normalizeColumns(base.pdfColumns)) ||
            JSON.stringify(normalizeThermalColumns(settings.thermalColumns)) !== JSON.stringify(normalizeThermalColumns(base.thermalColumns))
        ),
        extras: !!base && JSON.stringify(normalizeExtras(settings.pdfExtras)) !== JSON.stringify(normalizeExtras(base.pdfExtras)),
        labels: !!base && JSON.stringify(normalizeLabels(settings.columnLabels)) !== JSON.stringify(normalizeLabels(base.columnLabels)),
        signature: !!base && sigDirty,
        whatsapp: !!base && (settings.whatsappExtraMessage || '') !== (base.whatsappExtraMessage || ''),
        terms: !!base && settings.termsAndConditions !== base.termsAndConditions,
    };
    const changeLabels: string[] = [];
    if (chg.upi) changeLabels.push('UPI ID');
    if (chg.size) changeLabels.push('Bill size');
    if (chg.duplicate) changeLabels.push('Duplicate bill');
    if (chg.triplicate) changeLabels.push('Print 3 copies');
    if (chg.photos) changeLabels.push('Item photos');
    if (chg.watermark) changeLabels.push('Watermark');
    if (chg.kot) changeLabels.push('KOT for kitchen');
    if (chg.autoCut) changeLabels.push('Auto-cut');
    if (chg.discount) changeLabels.push('Discount display');
    if (chg.columns || chg.extras || chg.labels) changeLabels.push('Bill layout');
    if (chg.signature) changeLabels.push('Signature');
    if (chg.whatsapp) changeLabels.push('WhatsApp message');
    if (chg.terms) changeLabels.push('Terms & conditions');
    const changeCount = changeLabels.length;

    const optBg = (changed: boolean) => (changed ? 'bg-blue-50' : '');
    const termsContradict = /goods once sold will not be taken back/i.test(settings.termsAndConditions || '');
    const isThermalFmt = settings.printFormat === 'THERMAL58' || settings.printFormat === 'THERMAL80';
    // Free plan: bills print the standard layout, with no logo and no terms. The
    // preview and the Bill layout card show exactly that; choosing them is paid.
    const freeBill = isLitePlan(currentUser?.plan);
    const shown: BillSettingsData = freeBill
        ? { ...settings, pdfColumns: undefined, thermalColumns: undefined, pdfExtras: undefined, termsAndConditions: '', enableWatermark: true }
        : settings;
    const shownBusiness: BusinessInfoData = freeBill ? { ...businessInfo, companyLogo: '' } : businessInfo;
    const paidSection = (id: string) => freeBill && (id === 'bs-columns' || id === 'bs-terms');

    return (
        <div className="min-h-full bg-indigo-50 text-slate-900 flex flex-col relative">
            <style>{PRINT_CSS}</style>

            {/* Print-only, full-size sample bill. Rendered in <body> so app layout can't add blank pages */}
            {createPortal(
                <div className="bs-print-root hidden print:block">
                    <BillPaper business={shownBusiness} settings={shown} />
                </div>,
                document.body
            )}

            {modal && <Modal message={modal.message} onClose={() => setModal(null)} type={modal.type} />}

            {/* Header (+ section chips on mobile) */}
            <div className="sticky top-0 z-10 bg-white border-b border-indigo-100">
                <div className="flex items-center gap-1 lg:gap-3 px-3 py-2.5 lg:px-6 lg:py-3.5 max-w-[1240px] mx-auto">
                    <BackButton className="ml-1" />
                    <div className="min-w-0">
                        <div className="text-xs leading-4 text-slate-500">Settings /</div>
                        <h1 className="m-0 text-xl leading-7 lg:text-[22px] lg:leading-[30px] font-semibold tracking-tight">Bill settings</h1>
                    </div>
                    <span className="hidden lg:block text-xs text-slate-500 self-end pb-1">
                        What prints on your bills and how they&rsquo;re shared
                    </span>
                    <div className="hidden lg:block ml-auto">
                        <button type="button" className={BTN_SECONDARY} onClick={handlePrintTestBill}>
                            <Icon name="print" />
                            Print test bill
                        </button>
                    </div>
                    <button
                        type="button"
                        className="lg:hidden ml-auto w-10 h-10 grid place-items-center rounded-sm text-slate-600 hover:bg-indigo-50"
                        aria-label="Print test bill"
                        onClick={handlePrintTestBill}
                    >
                        <Icon name="print" size={20} />
                    </button>
                    <button
                        type="button"
                        className="lg:hidden w-10 h-10 grid place-items-center rounded-sm text-slate-600 hover:bg-indigo-50"
                        aria-label="Preview bill"
                        onClick={() => scrollToSection('bs-preview')}
                    >
                        <Icon name="eye" size={20} />
                    </button>
                </div>
                <div
                    className="flex lg:hidden gap-1.5 overflow-x-auto px-4 pb-2.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                    role="navigation"
                    aria-label="Bill settings sections"
                >
                    {SECTIONS.map(sec => (
                        <button
                            key={sec.id}
                            type="button"
                            aria-pressed={activeSection === sec.id}
                            onClick={() => handleNavClick(sec.id)}
                            className={`inline-flex items-center h-[30px] px-3 rounded-sm border text-xs font-medium leading-none whitespace-nowrap ${activeSection === sec.id
                                ? 'bg-slate-900 border-slate-900 text-white'
                                : 'bg-white border-slate-400 text-slate-600 hover:bg-indigo-50'
                                }`}
                        >
                            {sec.label}
                            {paidSection(sec.id) && <span className="ml-1"><Icon name="lock" size={11} /></span>}
                        </button>
                    ))}
                </div>
            </div>

            <div className="grid grid-cols-1 gap-3 px-4 pt-3 pb-6 lg:grid-cols-[176px_minmax(0,1fr)] lg:gap-5 lg:px-6 lg:pt-5 xl:grid-cols-[176px_minmax(0,1fr)_360px] max-w-[1240px] w-full mx-auto">
                {/* Section nav (desktop) */}
                <nav className="hidden lg:grid gap-0.5 sticky top-[84px] self-start" aria-label="Bill settings sections">
                    {SECTIONS.map(sec => (
                        <button
                            key={sec.id}
                            type="button"
                            aria-current={activeSection === sec.id}
                            onClick={() => handleNavClick(sec.id)}
                            className={`flex items-center gap-2.5 px-3 py-2 rounded-sm text-[13px] leading-[18px] font-medium text-left ${activeSection === sec.id
                                ? 'bg-blue-100 text-blue-600'
                                : 'text-slate-600 hover:bg-indigo-50 hover:text-slate-900'
                                }`}
                        >
                            <Icon name={sec.icon} />
                            {sec.label}
                            {paidSection(sec.id) && <span className="ml-auto text-slate-400" aria-label="Paid plans"><Icon name="lock" size={13} /></span>}
                            {sec.id === 'bs-business' && fixCount > 0 && (
                                <small className="ml-auto text-[11px] text-amber-700 font-medium">{fixCount} to fix</small>
                            )}
                        </button>
                    ))}
                </nav>

                <div className="grid gap-3 lg:gap-4 min-w-0 content-start">
                    {/* SECTION 1: Business details — read-only, from Business Profile */}
                    <section className={CARD} id="bs-business">
                        <CardHeader icon="store" title="Business details" sub="Printed at the top of every bill · from your Business profile" />
                        <dl className="grid grid-cols-1 sm:grid-cols-2 m-0">
                            <div className="col-span-full flex items-center gap-3.5 px-3.5 py-3 sm:px-[18px] border-b border-indigo-100">
                                <span className="w-14 h-14 shrink-0 grid place-items-center overflow-hidden rounded-sm border border-indigo-100 bg-indigo-50/60 text-slate-500 text-[11px] font-semibold">
                                    {businessInfo.companyLogo ? (
                                        <img src={businessInfo.companyLogo} alt="Company Logo" className="w-full h-full object-contain p-1.5" />
                                    ) : (
                                        'LOGO'
                                    )}
                                </span>
                                <div className="flex-1 min-w-0">
                                    <b className="text-[15px] font-semibold">{businessInfo.companyName}</b>
                                    <div className="text-xs text-slate-500">Logo printed at the top of A4 / A5 bills</div>
                                </div>
                            </div>
                            {roField('Registered address', businessInfo.address, { full: true })}
                            {roField('Phone', businessInfo.phone)}
                            {roField('Email', businessInfo.email)}

                            <div className={SUBH}>Tax &amp; registration</div>
                            {roField('GSTIN', businessInfo.gstin, { num: true, hint: gstinBad ? "Doesn't look like a valid GSTIN" : undefined })}
                            {roField('PAN', businessInfo.panNumber, { num: true, hint: panBad ? "Doesn't look like a valid PAN" : undefined })}
                            {roField('MSME / Udyam no.', businessInfo.msmeNumber, {
                                full: true,
                                hint: msmeBad ? `Looks incomplete — prints as "MSME: ${businessInfo.msmeNumber}"` : undefined,
                            })}

                            <div className={SUBH}>Bank details · printed for bank transfers</div>
                            {roField('Bank name', businessInfo.bankName)}
                            {roField('Account holder', businessInfo.accountHolderName)}
                            <div className="px-3.5 py-3 sm:px-[18px] border-b border-indigo-100 min-w-0 sm:border-r">
                                <dt className="text-[11px] font-semibold tracking-wider uppercase text-slate-500 mb-[3px]">Account number</dt>
                                <dd className={`flex items-center gap-2 text-sm leading-5 tabular-nums ${businessInfo.accountNumber ? 'font-medium text-slate-900' : 'font-normal text-slate-500'}`}>
                                    {businessInfo.accountNumber
                                        ? showAccount ? businessInfo.accountNumber : maskAccount(businessInfo.accountNumber)
                                        : 'Not added'}
                                    {businessInfo.accountNumber && (
                                        <button
                                            type="button"
                                            className={BTN_LINK}
                                            onClick={() => setShowAccount(v => !v)}
                                            aria-label={showAccount ? 'Hide account number' : 'Show account number'}
                                        >
                                            <Icon name={showAccount ? 'eyeOff' : 'eye'} />
                                            {showAccount ? 'Hide' : 'Show'}
                                        </button>
                                    )}
                                </dd>
                            </div>
                            {roField('IFSC', businessInfo.ifscCode, { num: true, hint: ifscBad ? 'IFSC has 11 characters, like SBIN0001234' : undefined })}
                        </dl>
                        <div className="flex flex-wrap items-center gap-2.5 px-3.5 py-3 lg:px-[18px] bg-indigo-50/60 text-xs text-slate-600">
                            <span className="flex flex-1 min-w-[160px] items-center gap-2">
                                <Icon name="lock" />
                                <span className="block">
                                    Read only here.
                                    {fixCount > 0 && (
                                        <> <b>{fixCount} {fixCount === 1 ? 'detail needs' : 'details need'} fixing</b> before {fixCount === 1 ? 'it prints' : 'they print'} correctly.</>
                                    )}
                                </span>
                            </span>
                            <button
                                type="button"
                                className={`${BTN_SECONDARY} ${BTN_SM}`}
                                onClick={() => navigate('/edit-profile')}
                            >
                                <Icon name="edit" />
                                Edit in Business profile
                            </button>
                        </div>
                    </section>

                    {/* SECTION 2: UPI ID */}
                    <section className={CARD} id="bs-payment">
                        <CardHeader
                            icon="qr"
                            tint="green"
                            title="UPI payment"
                            sub="Customers scan the QR on the bill to pay"
                            onReset={() => resetSection('bs-payment')}
                        />
                        <div className={`${OPT} ${optBg(chg.upi)}`}>
                            <div className="grid gap-1.5 min-w-0">
                                <label className="block text-xs font-medium text-slate-600" htmlFor="bs-upi">
                                    UPI ID{chg.upi && <ChangedTag />}
                                </label>
                                <label className="flex items-center gap-2 h-10 px-3 w-full min-w-0 max-w-[360px] rounded-sm border border-slate-400 bg-white text-slate-500 focus-within:outline focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-blue-600">
                                    <Icon name="wallet" />
                                    <input
                                        id="bs-upi"
                                        type="text"
                                        name="upiId"
                                        value={settings.upiId || ''}
                                        onChange={handleChange}
                                        placeholder="e.g. yourname@upi"
                                        className="flex-1 w-0 min-w-0 border-0 outline-none bg-transparent text-sm leading-5 text-slate-900 placeholder:text-slate-500"
                                    />
                                </label>
                                {settings.upiId ? (
                                    <div className="flex items-center gap-1.5 text-xs leading-[18px] text-green-700">
                                        <Icon name="check" />
                                        A QR with the bill amount prints on every bill
                                    </div>
                                ) : (
                                    <div className={OPT_D}>UPI ID displayed on invoices for quick payments.</div>
                                )}
                            </div>
                            <div className="grid justify-items-center gap-1">
                                {(settings.upiId || '').trim() ? (
                                    <div className="p-1.5 bg-white border border-indigo-100 leading-[0] rounded-sm">
                                        <QRCodeSVG value={buildUpiUrl(settings.upiId || '', shownCompany, SAMPLE_TOTAL)} size={84} />
                                    </div>
                                ) : (
                                    <i className="block w-16 h-16 rounded-sm border border-indigo-100 opacity-35 bg-[repeating-conic-gradient(#0f172b_0_25%,#fff_0_50%)] bg-[length:10px_10px]" />
                                )}
                                <span className="text-xs text-slate-500">QR preview</span>
                            </div>
                        </div>
                    </section>

                    {/* SECTION 3: Print preferences */}
                    <section className={CARD} id="bs-print">
                        <CardHeader
                            icon="print"
                            tint="amber"
                            title="Print"
                            sub="Default bill format and what appears on it"
                            onReset={() => resetSection('bs-print')}
                        />

                        <div className={`${OPT} ${optBg(chg.size)}`}>
                            <div className={OPT_X}>
                                <div>
                                    <div className={OPT_T}><Icon name="doc" />Default bill size{chg.size && <ChangedTag />}</div>
                                    <div className={OPT_D}>Used when you press Print. You can still pick another size on the bill.</div>
                                </div>
                                {isThermalOnlyPlan && (
                                    <div className={NOTE}>
                                        <Icon name="info" />
                                        <span>Your plan bills on a 2-Inch Thermal printer only — A4/A5 formats aren't available.</span>
                                    </div>
                                )}
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                    {FORMAT_OPTIONS.filter(o => !o.hidden).map(o => {
                                        const on = settings.printFormat === o.value;
                                        return (
                                            <label
                                                key={o.value}
                                                className={`relative grid grid-cols-[44px_1fr] gap-3 items-center p-3 rounded-sm bg-white cursor-pointer text-left focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-blue-600 ${on
                                                    ? 'border-2 border-blue-600 p-[11px] bg-blue-50'
                                                    : 'border border-slate-400 hover:bg-indigo-50/60'
                                                    }`}
                                            >
                                                <input
                                                    type="radio"
                                                    name="printFormat"
                                                    value={o.value}
                                                    checked={on}
                                                    onChange={handleChange}
                                                    className="sr-only"
                                                />
                                                {on && (
                                                    <span className="absolute top-2.5 right-2.5 w-5 h-5 grid place-items-center rounded-sm bg-blue-600 text-white">
                                                        <Icon name="check" size={12} strokeWidth={3} />
                                                    </span>
                                                )}
                                                <span className="grid place-items-center w-11">
                                                    <span
                                                        className="bg-white border border-indigo-100 rounded-[3px] grid gap-[3px] p-[5px] content-start h-[52px] mx-auto"
                                                        style={{ width: o.paperW }}
                                                    >
                                                        {o.lines.map((w, i) => (
                                                            <i key={i} className="block h-[3px] rounded-sm bg-slate-400" style={{ width: `${w}%` }} />
                                                        ))}
                                                    </span>
                                                </span>
                                                <span>
                                                    <b className="block text-sm font-semibold leading-5">{o.title}</b>
                                                    <small className="block text-xs leading-4 text-slate-500">{o.desc}</small>
                                                </span>
                                            </label>
                                        );
                                    })}
                                </div>
                            </div>
                        </div>

                        {/* KOT for the kitchen: 2-inch / 3-inch bills only */}
                        {isThermalFmt && (
                            <div className={`${OPT} ${optBg(chg.kot)}`}>
                                <div>
                                    <div className={OPT_T}><Icon name="list" />Print KOT for kitchen{chg.kot && <ChangedTag />}</div>
                                    <div className={OPT_D}>
                                        When you print a bill from Sales, a KOT prints after it with items, quantities, add-ons and the note. Prices aren&rsquo;t shown. Give it to the kitchen.
                                    </div>
                                </div>
                                <Toggle
                                    checked={!!settings.enableKot}
                                    onChange={v => setSettings(prev => ({ ...prev, enableKot: v }))}
                                />
                            </div>
                        )}

                        {/* Auto-cutter: 2-inch / 3-inch printers only */}
                        {isThermalFmt && (
                            <div className={`${OPT} ${optBg(chg.autoCut)}`}>
                                <div>
                                    <div className={OPT_T}><Icon name="print" />Printer cuts paper automatically{chg.autoCut && <ChangedTag />}</div>
                                    <div className={OPT_D}>
                                        Turn on if your printer has an auto-cutter. Bluetooth printing then cuts after the bill and after the KOT. When off, tear the KOT off at &ldquo;cut here&rdquo;. For a USB or desktop printer, also turn on &ldquo;cut after every page&rdquo; in the printer&rsquo;s own settings.
                                    </div>
                                </div>
                                <Toggle
                                    checked={!!settings.printerAutoCut}
                                    onChange={v => setSettings(prev => ({ ...prev, printerAutoCut: v }))}
                                />
                            </div>
                        )}

                        {/* Bluetooth thermal printer (per device, saved immediately) */}
                        {isThermalFmt && <ThermalPrinterCard paperMm={settings.printFormat === 'THERMAL80' ? 80 : 58} />}

                        {/* Duplicate toggle */}
                        <div className={`${OPT} ${optBg(chg.duplicate)}`}>
                            <div>
                                <div className={OPT_T}><Icon name="copy" />Enable duplicate bill{chg.duplicate && <ChangedTag />}</div>
                                <div className={OPT_D}>
                                    Ask &ldquo;Bill only&rdquo; or &ldquo;Bill + Duplicate&rdquo; when you press Print. When off, Print goes straight to printing.
                                </div>
                            </div>
                            <Toggle
                                checked={!!settings.enableDuplicate}
                                onChange={v => setSettings(prev => ({
                                    ...prev,
                                    enableDuplicate: v,
                                    // duplicate band to triplicate bhi band
                                    enableTriplicate: v ? prev.enableTriplicate : false,
                                }))}
                            />
                        </div>

                        {/* Triplicate toggle: duplicate ke andar nested */}
                        {settings.enableDuplicate && (
                            <div className={`${OPT} ${optBg(chg.triplicate)} bg-indigo-50/40 pl-8 lg:pl-10 border-l-2 border-l-blue-600`}>
                                <div>
                                    <div className={OPT_T}><Icon name="copy" />Print 3 copies{chg.triplicate && <ChangedTag />}</div>
                                    <div className={OPT_D}>
                                        1 original + 2 copies stamped &ldquo;DUPLICATE&rdquo; — for transporter and your records.
                                    </div>
                                </div>
                                <Toggle
                                    checked={!!settings.enableTriplicate}
                                    onChange={v => setSettings(prev => ({ ...prev, enableTriplicate: v }))}
                                />
                            </div>
                        )}

                        {/* Item images toggle */}
                        <div className={`${OPT} ${optBg(chg.photos)}`}>
                            <div>
                                <div className={OPT_T}><Icon name="image" />Show item photos{chg.photos && <ChangedTag />}</div>
                                <div className={OPT_D}>Small photo next to each item. A4 bills only.</div>
                            </div>
                            <Toggle
                                checked={!!settings.enableItemImages}
                                onChange={v => setSettings(prev => ({ ...prev, enableItemImages: v }))}
                            />
                        </div>

                        {/* Watermark: paid shops choose; free plan bills always carry it (toggle shown locked) */}
                        <div className={`${OPT} ${optBg(chg.watermark)}`}>
                            <div>
                                <div className={OPT_T}><Icon name="doc" />Show watermark{chg.watermark && <ChangedTag />}</div>
                                <div className={OPT_D}>Light &ldquo;SELLAR.IN&rdquo; watermark in the background of printed/PDF bills.</div>
                                {freeBill && (
                                    <div className="mt-2">
                                        <PlanLockNote feature="billLook">Free plan bills always carry the watermark. Turning it off comes with a paid plan.</PlanLockNote>
                                    </div>
                                )}
                            </div>
                            {freeBill ? (
                                <span inert className="opacity-60"><Toggle checked onChange={() => {}} /></span>
                            ) : (
                                <Toggle
                                    checked={settings.enableWatermark ?? true}
                                    onChange={v => setSettings(prev => ({ ...prev, enableWatermark: v }))}
                                />
                            )}
                        </div>

                        {/* Discount display format */}
                        <div className={`${OPT} ${optBg(chg.discount)}`}>
                            <div className={OPT_X}>
                                <div>
                                    <div className={OPT_T}><Icon name="percent" />Show discount as{chg.discount && <ChangedTag />}</div>
                                    <div className={OPT_D}>How the Disc1 + Disc2 column is shown on the printed/PDF bill.</div>
                                </div>
                                <div className="grid gap-2.5 justify-items-start">
                                    <div
                                        className={`inline-flex p-[3px] gap-0.5 rounded-sm border border-indigo-100 ${chg.discount ? 'bg-white' : 'bg-indigo-50/60'}`}
                                        role="group"
                                        aria-label="Discount display format"
                                    >
                                        {[
                                            { label: 'Amount (₹)', value: 'amount' },
                                            { label: 'Percentage (%)', value: 'percentage' },
                                        ].map(opt => {
                                            const on = (settings.discountDisplayFormat ?? 'amount') === opt.value;
                                            return (
                                                <button
                                                    key={opt.value}
                                                    type="button"
                                                    aria-pressed={on}
                                                    onClick={() =>
                                                        setSettings(prev => ({ ...prev, discountDisplayFormat: opt.value as 'amount' | 'percentage' }))
                                                    }
                                                    className={`h-[30px] px-3.5 rounded-sm text-[13px] font-medium leading-none ${on ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-600'
                                                        }`}
                                                >
                                                    {opt.label}
                                                </button>
                                            );
                                        })}
                                    </div>
                                    <div className="inline-flex items-center gap-1.5 w-fit px-3 py-2 rounded-sm bg-indigo-50/60 text-xs text-slate-600">
                                        Shirt ₹1,000 · disc. <b className="text-slate-900 tabular-nums">{discountExample.disc}</b> → {discountExample.after}
                                    </div>
                                </div>
                            </div>
                        </div>
                    </section>

                    {/* SECTION 3b: Bill columns */}
                    <section className={CARD} id="bs-columns">
                        <CardHeader
                            icon="list"
                            title="Bill layout"
                            sub="Choose the columns and extra rows that print on your bills"
                            onReset={freeBill ? undefined : () => resetSection('bs-columns')}
                        />
                        {freeBill && (
                            <div className="px-3.5 py-3 lg:px-[18px] border-b border-indigo-100">
                                <PlanLockNote feature="billLook">Bills on the free plan print the standard layout. Choosing columns and rows comes with a paid plan.</PlanLockNote>
                            </div>
                        )}
                        <div inert={freeBill} className={freeBill ? 'opacity-60 select-none' : undefined}>
                        <div className={SUBH}>Item columns</div>
                        {(() => {
                            const cols = normalizeColumns(shown.pdfColumns);
                            const baseCols = normalizeColumns(base?.pdfColumns);
                            const defs: ColDef[] = COLUMN_DEFS.filter((c: ColDef) => c.key !== 'image');
                            const required = defs.filter((c: ColDef) => c.mandatory);
                            const optional = defs.filter((c: ColDef) => !c.mandatory);
                            const a4Count = defs.filter((c: ColDef) => cols[c.key]).length;
                            const a5Count = defs.filter((c: ColDef) => cols[c.key] && A5_COLUMNS.includes(c.key)).length;
                            const activePreset = COLUMN_PRESETS.find(
                                p => JSON.stringify(normalizeColumns(p.cols)) === JSON.stringify(cols)
                            )?.id;
                            // Thermal receipts: 2-inch fits 1 extra column, 3-inch fits 2
                            if (isThermalFmt) {
                                const limit = thermalLimit(settings.printFormat === 'THERMAL80' ? 80 : 58);
                                const picks = thermalPicks(shown.thermalColumns, limit);
                                const basePicks = thermalPicks(base?.thermalColumns, limit);
                                const tRequired = COLUMN_DEFS.filter((c: ColDef) => THERMAL_COLUMNS.includes(c.key) && c.mandatory);
                                const tLabels: Record<string, string> = { price: 'MRP', salePrice: 'Sale Price', discount: 'Discount' };
                                const setPicks = (next: ColKey[]) =>
                                    setSettings(prev => ({
                                        ...prev,
                                        thermalColumns: { price: next.includes('price'), salePrice: next.includes('salePrice'), discount: next.includes('discount') },
                                    }));
                                const toggle = (k: ColKey) => {
                                    if (picks.includes(k)) setPicks(picks.filter(x => x !== k));
                                    else if (limit === 1) setPicks([k]);          // 2-inch: choosing another replaces the current one
                                    else setPicks([...picks, k]);                  // 3-inch: add (chips are disabled once the limit is reached)
                                };
                                return (
                                    <div className={`${OPT} ${optBg(chg.columns)}`}>
                                        <div className={OPT_X}>
                                            <div className="flex flex-wrap items-center gap-1.5">
                                                <span className="text-[11px] font-semibold tracking-wider uppercase text-slate-500 mr-1">Always printed</span>
                                                {tRequired.map((c: ColDef) => (
                                                    <span key={c.key} className="inline-flex items-center gap-1 h-7 px-2.5 rounded-sm bg-slate-100 text-slate-500 text-xs font-medium">
                                                        <Icon name="lock" size={12} />
                                                        {c.label}
                                                    </span>
                                                ))}
                                            </div>
                                            <div>
                                                <div className="flex items-center gap-2 mb-1.5">
                                                    <span className="text-[11px] font-semibold tracking-wider uppercase text-slate-500">
                                                        {limit === 1 ? 'Choose 1 more column' : `Choose up to ${limit} more columns`}
                                                    </span>
                                                    <span className="text-[11px] text-slate-500">{picks.length} of {limit} selected</span>
                                                </div>
                                                <div className="flex flex-wrap gap-1.5">
                                                    {THERMAL_OPTIONAL.map(k => {
                                                        const on = picks.includes(k);
                                                        const full = !on && limit > 1 && picks.length >= limit;
                                                        return (
                                                            <Chip
                                                                key={k}
                                                                on={on}
                                                                changed={!!base && on !== basePicks.includes(k)}
                                                                disabled={full}
                                                                label={tLabels[k]}
                                                                title={full ? 'Turn off another column first' : undefined}
                                                                onClick={() => toggle(k)}
                                                            />
                                                        );
                                                    })}
                                                </div>
                                            </div>
                                            <div className="text-xs text-slate-500">
                                                {limit === 1
                                                    ? 'The 2-inch roll fits Items, Qty and Amount plus one more column. Picking another one replaces the current one.'
                                                    : 'The 3-inch roll fits Items, Qty and Amount plus two more columns.'}
                                                {' '}Sale Price prints under the heading "Rate". Show the total discount from Rows below the items.
                                            </div>
                                        </div>
                                    </div>
                                );
                            }
                            return (
                                <div className={`${OPT} ${optBg(chg.columns)}`}>
                                    <div className={OPT_X}>
                                        {/* Presets */}
                                        <div className="grid grid-cols-3 gap-2">
                                            {COLUMN_PRESETS.map(p => {
                                                const on = activePreset === p.id;
                                                return (
                                                    <button
                                                        key={p.id}
                                                        type="button"
                                                        aria-pressed={on}
                                                        onClick={() => setSettings(prev => ({ ...prev, pdfColumns: normalizeColumns(p.cols) }))}
                                                        className={`text-left p-2.5 rounded-sm border ${on
                                                            ? 'border-2 border-blue-600 p-[9px] bg-blue-50'
                                                            : 'border-slate-400 bg-white hover:bg-indigo-50/60'}`}
                                                    >
                                                        <b className="block text-[13px] font-semibold leading-4">{p.label}</b>
                                                        <small className="hidden sm:block text-[11px] leading-4 text-slate-500 mt-0.5">{p.desc}</small>
                                                    </button>
                                                );
                                            })}
                                        </div>

                                        {/* Always printed */}
                                        <div className="flex flex-wrap items-center gap-1.5">
                                            <span className="text-[11px] font-semibold tracking-wider uppercase text-slate-500 mr-1">Always printed</span>
                                            {required.map((c: ColDef) => (
                                                <span key={c.key} className="inline-flex items-center gap-1 h-7 px-2.5 rounded-sm bg-slate-100 text-slate-500 text-xs font-medium">
                                                    <Icon name="lock" size={12} />
                                                    {c.label}
                                                </span>
                                            ))}
                                        </div>

                                        {/* Optional columns: tap to toggle */}
                                        <div>
                                            <div className="text-[11px] font-semibold tracking-wider uppercase text-slate-500 mb-1.5">{freeBill ? 'Printed on free plan bills' : 'Tap to show or hide'}</div>
                                            <div className="flex flex-wrap gap-1.5">
                                                {optional.map((c: ColDef) => {
                                                    const on = cols[c.key];
                                                    const changed = !!base && on !== baseCols[c.key];
                                                    // Limit poori ho gayi: sirf band karne ki ijazat, naya on karne ki nahi
                                                    const full = !on && a4Count >= MAX_A4_COLUMNS;
                                                    return (
                                                        <button
                                                            key={c.key}
                                                            type="button"
                                                            aria-pressed={on}
                                                            disabled={full}
                                                            title={full
                                                                ? `Max ${MAX_A4_COLUMNS} columns on A4. Turn off another column first.`
                                                                : `${c.description}${c.taxOnly ? ' · GST bills only' : ''}${c.a4Only ? ' · A4 only' : ''}`}
                                                            onClick={() =>
                                                                setSettings(prev => ({
                                                                    ...prev,
                                                                    pdfColumns: { ...normalizeColumns(prev.pdfColumns), [c.key]: !on },
                                                                }))
                                                            }
                                                            className={`inline-flex items-center gap-1.5 h-8 px-3 rounded-sm border text-[13px] font-medium ${on
                                                                ? 'bg-blue-50 border-blue-600 text-blue-700'
                                                                : 'bg-white border-slate-400 text-slate-600 hover:bg-indigo-50'
                                                                } ${changed ? 'ring-2 ring-blue-200' : ''} ${full ? 'opacity-45 cursor-not-allowed' : ''}`}
                                                        >
                                                            {on && <Icon name="check" size={13} strokeWidth={2.5} />}
                                                            {c.label}
                                                            {c.a4Only && <span className="text-[9px] font-semibold tracking-wide px-1 rounded-sm bg-slate-200 text-slate-600">A4</span>}
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                        </div>

                                        {/* Summary */}
                                        <div className="text-xs text-slate-500">
                                            <b className="text-slate-700">{a4Count}</b> of {MAX_A4_COLUMNS} columns on A4 · <b className="text-slate-700">{a5Count}</b> on A5.
                                            {' '}Chips marked <b>A4</b> don't print on A5. Subtotal, GST % and GST Amt print on GST bills only.
                                        </div>
                                        {!freeBill && a4Count >= MAX_A4_COLUMNS && (
                                            <div className={NOTE}>
                                                <Icon name="info" />
                                                <span>A4 fits {MAX_A4_COLUMNS} columns at most. To add another one, turn off a column first.</span>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            );
                        })()}

                        {(() => {
                            const cols = normalizeColumns(settings.pdfColumns);
                            const isA5 = settings.printFormat === 'A5';
                            const renamable = COLUMN_DEFS.filter((c: ColDef) => {
                                if (NON_RENAMABLE.includes(c.key)) return false;
                                if (isThermalFmt) {
                                    const limit = thermalLimit(settings.printFormat === 'THERMAL80' ? 80 : 58);
                                    return ['name', 'qty', 'amount', ...thermalPicks(settings.thermalColumns, limit)].includes(c.key);
                                }
                                if (isA5 && !A5_COLUMNS.includes(c.key)) return false;
                                if (c.key === 'image') return !isA5 && !!settings.enableItemImages;
                                // Sale Price name is also used when an item has no MRP
                                if (c.key === 'salePrice') return cols.salePrice || cols.price;
                                return cols[c.key];
                            });
                            return (
                                <>
                                    <div className={SUBH}>Column names</div>
                                    <div className={`${OPT} ${optBg(chg.labels)}`}>
                                        <div className={OPT_X}>
                                            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                                                {renamable.map((c: ColDef) => (
                                                    <label key={c.key} className="grid gap-1 min-w-0 text-xs font-medium text-slate-600">
                                                        {c.label}
                                                        <input
                                                            type="text"
                                                            value={settings.columnLabels?.[c.key] || ''}
                                                            placeholder={c.label}
                                                            maxLength={MAX_LABEL_LENGTH}
                                                            onChange={e => {
                                                                const value = cleanLabel(e.target.value);
                                                                setSettings(prev => ({
                                                                    ...prev,
                                                                    columnLabels: { ...prev.columnLabels, [c.key]: value },
                                                                }));
                                                            }}
                                                            className="h-9 w-full min-w-0 px-2.5 rounded-sm border border-slate-400 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline focus:outline-2 focus:outline-blue-600"
                                                        />
                                                    </label>
                                                ))}
                                            </div>
                                            <div className="text-xs text-slate-500">
                                                Type your own heading, or leave a field blank to use the default name. English characters only.
                                            </div>
                                        </div>
                                    </div>
                                </>
                            );
                        })()}

                        <div className={SUBH}>Rows below the items</div>
                        {(() => {
                            const ex = normalizeExtras(shown.pdfExtras);
                            const exBase = normalizeExtras(base?.pdfExtras);
                            const fmtKey = isThermalFmt ? 'THERMAL' : settings.printFormat === 'A5' ? 'A5' : 'A4';
                            const defs = EXTRA_DEFS.filter(d => d.formats.includes(fmtKey));
                            return (
                                <div className={`${OPT} ${optBg(chg.extras)}`}>
                                    <div className={OPT_X}>
                                        <div className="flex flex-wrap gap-1.5">
                                            {defs.map(d => (
                                                <Chip
                                                    key={d.key}
                                                    on={ex[d.key]}
                                                    changed={!!base && ex[d.key] !== exBase[d.key]}
                                                    label={d.label}
                                                    title={d.description}
                                                    onClick={() =>
                                                        setSettings(prev => ({
                                                            ...prev,
                                                            pdfExtras: { ...normalizeExtras(prev.pdfExtras), [d.key]: !ex[d.key] },
                                                        }))
                                                    }
                                                />
                                            ))}
                                        </div>
                                        <div className="text-xs text-slate-500">
                                            Tap a chip to show or hide it. Only rows that apply to <b>{fmtKey === 'THERMAL' ? 'thermal' : fmtKey}</b> bills are listed, and a row prints only when the bill has data for it (no due means no due row).
                                        </div>
                                    </div>
                                </div>
                            );
                        })()}
                        </div>
                    </section>

                    {/* SECTION 4: Digital signature */}
                    <section className={CARD} id="bs-signature">
                        <CardHeader
                            icon="pen"
                            tint="magenta"
                            title="Signature"
                            sub="Printed above “Authorised signatory”"
                            onReset={() => resetSection('bs-signature')}
                        />
                        <div className={`${OPT} ${optBg(chg.signature)}`}>
                            <div className={OPT_X}>
                                {chg.signature && <div><ChangedTag /></div>}
                                <div className="relative min-h-[150px] flex justify-center items-center overflow-hidden rounded-sm border-[1.5px] border-dashed border-slate-400 bg-indigo-50/60">
                                    <SignatureCanvas
                                        ref={sigPadRef}
                                        penColor="black"
                                        onEnd={() => setSigDirty(true)}
                                        canvasProps={{
                                            className: 'signature-canvas',
                                            style: { width: '100%', height: '150px' },
                                        }}
                                        backgroundColor="rgba(255,255,255,0)"
                                    />
                                    {/* Saved signature: canvas pe depend nahi karta. User ne kuch change kiya (sigDirty) to canvas hi source of truth hai */}
                                    {settings.signatureBase64 && !sigDirty && (
                                        <img
                                            src={settings.signatureBase64}
                                            alt="Saved signature"
                                            className="absolute inset-0 w-full h-full object-contain p-2 pointer-events-none"
                                        />
                                    )}
                                    <div className="absolute inset-0 pointer-events-none select-none">
                                        <div className="absolute inset-0 grid place-items-center text-slate-500 opacity-20 text-[34px] font-semibold tracking-wide">
                                            SIGN HERE
                                        </div>
                                        <span className="absolute left-6 right-6 bottom-[34px] border-t border-slate-400" />
                                        <span className="absolute left-6 bottom-2.5 text-[11px] text-slate-500">
                                            Authorised signatory · {shownCompany === 'your shop' ? 'Your shop' : shownCompany}
                                        </span>
                                    </div>
                                </div>
                                <div className="flex flex-wrap items-center gap-2">
                                    <p className="flex-1 min-w-[180px] m-0 text-xs text-slate-500">
                                        Draw with mouse or finger, or upload a photo of your signature or stamp.
                                    </p>
                                    <input
                                        ref={uploadRef}
                                        type="file"
                                        accept="image/*"
                                        className="sr-only"
                                        onChange={handleUploadSignature}
                                        tabIndex={-1}
                                    />
                                    <button type="button" className={`${BTN_SECONDARY} ${BTN_SM}`} onClick={() => uploadRef.current?.click()}>
                                        <Icon name="upload" />
                                        Upload image
                                    </button>
                                    <button type="button" className={`${BTN_DANGER} ${BTN_SM}`} onClick={handleClearSignatureClick}>
                                        <Icon name="undo" />
                                        Clear
                                    </button>
                                </div>
                                {isThermalFmt && (
                                    <div className={NOTE}>
                                        <Icon name="info" />
                                        <span>Note: Signatures are not displayed on Thermal receipts.</span>
                                    </div>
                                )}
                            </div>
                        </div>
                    </section>

                    {/* SECTION 5: WhatsApp message */}
                    <section className={CARD} id="bs-whatsapp">
                        <CardHeader
                            icon="whatsapp"
                            tint="green"
                            title="WhatsApp message"
                            sub="Added below the bill when you share on WhatsApp"
                            onReset={() => resetSection('bs-whatsapp')}
                        />
                        <div className={`${OPT} ${optBg(chg.whatsapp)}`}>
                            <div className={OPT_X}>
                                {chg.whatsapp && <div><ChangedTag /></div>}
                                <div>
                                    <textarea
                                        name="whatsappExtraMessage"
                                        value={settings.whatsappExtraMessage || ''}
                                        onChange={handleChange}
                                        placeholder="e.g., Thank you for shopping with us! Please leave a Google review."
                                        rows={3}
                                        className={TEXTAREA}
                                    />
                                    <div className={`text-[11px] text-right mt-1 ${waLen > 300 ? 'text-amber-700' : 'text-slate-500'}`}>{waLen} / 300</div>
                                </div>
                                <div className="grid p-3 rounded-sm bg-[#efe7de]" aria-label="Message preview">
                                    <div className="justify-self-end max-w-[280px] bg-[#dcf8c6] text-[#111b21] rounded-[10px_10px_2px_10px] px-2.5 py-2 text-xs leading-[17px] shadow-sm whitespace-pre-wrap break-words">
                                        <div className="flex items-center gap-2 bg-black/5 rounded-md px-2 py-1.5 mb-1.5 font-medium">
                                            <Icon name="doc" />
                                            Bill INV-128 · ₹1,357.60.pdf
                                        </div>
                                        Hi Priya, here is your bill from {shownCompany} for ₹1,357.60.
                                        {waMessage && (<><br /><br />{waMessage}</>)}
                                        <div className="text-right text-[10px] text-[#667781]">{nowTime} ✓✓</div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </section>

                    {/* SECTION 6: Terms & conditions */}
                    <section className={CARD} id="bs-terms">
                        <CardHeader
                            icon="list"
                            title="Terms & conditions"
                            sub="Printed at the bottom of every bill"
                            onReset={freeBill ? undefined : () => resetSection('bs-terms')}
                        />
                        <div className={`${OPT} ${optBg(chg.terms)}`}>
                            <div className={OPT_X}>
                                {isLitePlan(currentUser?.plan) && (
                                    <PlanLockNote feature="billLook">Bills on the free plan print without your terms and logo.</PlanLockNote>
                                )}
                                {chg.terms && <div><ChangedTag /></div>}
                                <textarea
                                    name="termsAndConditions"
                                    disabled={isLitePlan(currentUser?.plan)}
                                    value={settings.termsAndConditions}
                                    onChange={handleChange}
                                    rows={5}
                                    className={TEXTAREA}
                                />
                                {termsContradict && (
                                    <div className={NOTE}>
                                        <Icon name="info" />
                                        <span>
                                            Term 1 says goods won&rsquo;t be taken back, but you create sales returns in SELLAR.
                                            Consider &ldquo;Exchange within 7 days with bill.&rdquo;
                                        </span>
                                    </div>
                                )}
                            </div>
                        </div>
                    </section>
                </div>

                {/* Live preview — right column on wide screens, last card on smaller ones */}
                <aside className="lg:col-start-2 xl:col-start-3 xl:row-start-1 xl:sticky xl:top-[84px] xl:self-start min-w-0">
                    <BillPreview
                        business={shownBusiness}
                        settings={shown}
                        gstinBad={gstinBad}
                        onPrintTest={handlePrintTestBill}
                    />
                </aside>
            </div>

            {/* ── Save bar (same pattern as Sales settings) ── */}
            <div className="sticky bottom-0 z-20 mt-auto flex flex-wrap items-center gap-3 px-4 pt-2.5 pb-4 lg:px-6 lg:py-3 bg-white border-t border-indigo-100 shadow-[0_-6px_16px_rgba(21,48,140,0.06)]">
                <span className={`w-2 h-2 rounded-full shrink-0 ${changeCount === 0 ? 'bg-green-700' : 'bg-blue-600'}`} />
                <span className="text-sm font-semibold">
                    {changeCount === 0 ? 'All changes saved' : `${changeCount} unsaved ${changeCount === 1 ? 'change' : 'changes'}`}
                </span>
                {changeCount > 0 && (
                    <span className="flex-1 basis-40 min-w-0 text-xs text-slate-500 truncate">{changeLabels.join(' · ')}</span>
                )}
                <div className="ml-auto flex gap-2">
                    <button type="button" className={BTN_GHOST} onClick={handleDiscard} disabled={changeCount === 0 || isSaving}>
                        Discard
                    </button>
                    <button onClick={handleSave} disabled={isSaving} className={BTN_PRIMARY}>
                        {isSaving ? 'Saving...' : 'Save'}
                    </button>
                </div>
            </div>
        </div>
    );
};

export default BillSettings;