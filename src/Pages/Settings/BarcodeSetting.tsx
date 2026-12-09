import React, { useState, useEffect } from 'react';
import BackButton from '../../Components/BackButton';
import { db } from '../../lib/Firebase';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { getFirestoreOperations } from '../../lib/ItemsFirebase';
import { Spinner } from '../../constants/Spinner';
import { Modal } from '../../constants/Modal';
import { State } from '../../enums';
import { useAuth } from '../../context/auth-context';
import {
    FiCheck,
    FiX,
    FiGrid,
    FiList,
    FiHome,
    FiMapPin,
    FiPhone,
    FiHash,
    FiTag,
    FiFileText,
    FiMaximize,
    FiPlus,
    FiEdit2,
    FiTrash2,
} from 'react-icons/fi';
import { ResetSettingsButton } from '../../Components/ResetSettingsButton';

import {
    getActiveProfile,
    getActiveProfileId,
    getDefaultBarcodeSettings,
    labelFieldsFromSettings,
    listProfiles,
    newCustomProfile,
    PRESET_DESCRIPTIONS,
    PRESET_PROFILE_ID,
    profileSizeLabel,
    profileSummary,
    rowsPerSheet,
    rowWidthMm,
    sanitizeCustomProfile,
    validateProfile,
    type BarcodeFormat,
    type BarcodeSettings,
    type LabelProfile,
} from '../../lib/labels/labelProfiles';
import { computeLabelLayout, SAMPLE_BARCODE_VALUE, type LabelField, type LabelLayout } from '../../lib/labels/autoFitLayout';
import { AutoLabelPreview } from '../../lib/labels/AutoLabelPreview';

// ─── Types (live in lib/labels; re-exported for existing imports) ─────────────

export type { BarcodeFormat, LabelSize, BarcodeSettings, LabelProfile } from '../../lib/labels/labelProfiles';

// ─── Realistic SVG components (matching PrintQR visual style) ─────────────────

/** Barcode SVG — matches PrintQR's JsBarcode CODE128 output style */
const BarcodeSvg: React.FC<{ width?: number; height?: number }> = ({ width = 88, height = 28 }) => (
    <svg width={width} height={height} viewBox="0 0 88 28" fill="none">
        {/* Guard bars + data bars mimicking CODE128 */}
        {[0, 2, 4, 7, 9, 11, 14, 16, 19, 21, 24, 26, 29, 31, 34, 36, 39, 41, 44, 46, 49, 51, 54, 56, 59, 61, 64, 66, 69, 71, 74, 76, 79, 81, 84, 86].map((x, i) => (
            <rect key={i} x={x} y="0" width={i % 5 === 0 ? 2.5 : i % 3 === 0 ? 1.5 : 1} height="22" fill="#1e293b" />
        ))}
        <text x="44" y="27" textAnchor="middle" fontSize="4.5" fill="#64748b" fontFamily="monospace" letterSpacing="0.5">8 90123 45678 9</text>
    </svg>
);

/** QR SVG — mimics a real QR code with finder patterns + data modules */
const QRSvg: React.FC<{ size?: number }> = ({ size = 56 }) => {
    const cell = size / 14;
    // Data module pattern (simplified but realistic looking)
    const dataModules = [
        [3, 3], [3, 4], [4, 3], [5, 3], [5, 5], [3, 5],
        [7, 7], [7, 8], [7, 9], [8, 7], [9, 7], [9, 9], [8, 9],
        [7, 3], [7, 4], [8, 3], [9, 3], [9, 5], [7, 5], [8, 5],
        [3, 7], [3, 8], [4, 7], [5, 7], [5, 9], [3, 9], [4, 9],
        [10, 3], [10, 5], [11, 3], [12, 3], [12, 4], [12, 5],
        [10, 7], [10, 8], [11, 9], [12, 7], [12, 9],
        [10, 10], [10, 12], [11, 11], [12, 10], [12, 12],
        [3, 10], [4, 12], [5, 10], [5, 12], [4, 11],
        [7, 10], [7, 12], [8, 11], [9, 10], [9, 11], [9, 12],
    ];
    return (
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} fill="none">
            {/* Top-left finder */}
            <rect x={0} y={0} width={cell * 7} height={cell * 7} rx="1" stroke="#1e293b" strokeWidth="1.5" fill="none" />
            <rect x={cell * 2} y={cell * 2} width={cell * 3} height={cell * 3} rx="0.5" fill="#1e293b" />
            {/* Top-right finder */}
            <rect x={cell * 7} y={0} width={cell * 7} height={cell * 7} rx="1" stroke="#1e293b" strokeWidth="1.5" fill="none" />
            <rect x={cell * 9} y={cell * 2} width={cell * 3} height={cell * 3} rx="0.5" fill="#1e293b" />
            {/* Bottom-left finder */}
            <rect x={0} y={cell * 7} width={cell * 7} height={cell * 7} rx="1" stroke="#1e293b" strokeWidth="1.5" fill="none" />
            <rect x={cell * 2} y={cell * 9} width={cell * 3} height={cell * 3} rx="0.5" fill="#1e293b" />
            {/* Data modules */}
            {dataModules.map(([col, row], i) => (
                <rect key={i} x={col * cell} y={row * cell} width={cell - 0.5} height={cell - 0.5} fill="#1e293b" rx="0.2" />
            ))}
        </svg>
    );
};

// ─── Realistic 35×35mm Label Preview (matches PrintQR print output) ───────────

const MM_PX = 132 / 35; // 1 mm @ 96dpi ≈ 3.77px

interface LabelCardProps {
    format: BarcodeFormat;
    settings: BarcodeSettings;
    /** Built-in profile to draw (custom sizes use AutoLabelPreview via SizePreview). */
    profile: LabelProfile;
    companyName?: string;
    scale?: number; // CSS scale multiplier for display
}

const LabelCard: React.FC<LabelCardProps> = ({
    format,
    settings,
    profile,
    companyName,
    scale = 1,
}) => {
    const size = { wMm: profile.widthMm, hMm: profile.heightMm };
    const isCompact = profile.presetSize === '14x28';
    const s = scale * (isCompact ? 1.6 : 1); // small label ko preview mein bada dikhane ke liye
    const LABEL_W = Math.round(size.wMm * MM_PX);
    const LABEL_H = Math.round(size.hMm * MM_PX);

        if (isCompact) {
        const hasQr = format === 'qr_only' || format === 'both';
        const hasBarcode = format === 'barcode_only' || format === 'both';
        return (
            <div style={{ width: LABEL_W * s, height: LABEL_H * s, flexShrink: 0 }}>
                <div
                    style={{
                        width: LABEL_W,
                        height: LABEL_H,
                        transform: `scale(${s})`,
                        transformOrigin: 'top left',
                        border: '1px dashed #9aa3b5',
                        borderRadius: 2,
                        display: 'flex',
                        flexDirection: 'row', // landscape: QR left, text + barcode right
                        alignItems: 'center',
                        gap: 3,
                        padding: 2,
                        fontFamily: 'sans-serif',
                        background: '#fff',
                        boxSizing: 'border-box',
                        overflow: 'hidden',
                    }}
                >
                    {hasQr && <QRSvg size={40} />}
                    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
                        {settings.showShopNameOnLabel && (
                            <p style={{ fontSize: 4.5, fontWeight: 'bold', margin: 0, textAlign: 'center', lineHeight: 1.2, width: '100%', whiteSpace: 'nowrap', overflow: 'hidden', color: '#0f172a' }}>
                                {companyName || 'Your Shop Name'}
                            </p>
                        )}
                        {settings.showProductNameOnLabel && (
                            <p style={{ fontSize: 4.5, fontWeight: 'bold', margin: 0, lineHeight: 1.2, width: '100%', textAlign: 'center', whiteSpace: 'nowrap', overflow: 'hidden', color: '#0f172a' }}>Fresh Apple (1 kg)</p>
                        )}
                        {settings.showMrpOnLabel && (
                            <p style={{ fontSize: 5.5, fontWeight: 'bold', margin: 0, lineHeight: 1.2, color: '#0f172a' }}>MRP: ₹100</p>
                        )}
                        {hasBarcode && <BarcodeSvg width={hasQr ? 54 : 96} height={hasQr ? 17 : 24} />}
                        {settings.showBarcodeNumber && (
                            <p style={{ fontSize: 3.5, margin: 0, lineHeight: 1.2, color: '#475569', fontFamily: 'monospace' }}>8901234567890</p>
                        )}
                    </div>
                </div>
            </div>
        );
    }

    const isBoth = format === 'both';
    const qrSize = 44;
    const barcodeNaturalW = qrSize;        // becomes visual height after rotation
    const barcodeNaturalH = qrSize * 0.42; // becomes visual width after rotation
    const rotatedContainerW = barcodeNaturalH;
    const rotatedContainerH = barcodeNaturalW;

    return (
        // Outer box = scaled footprint (for layout)
        <div style={{ width: LABEL_W * s, height: LABEL_H * s, flexShrink: 0 }}>
            {/* Inner box = always real size, only transform scales it */}
            <div
                style={{
                    width: LABEL_W,
                    height: LABEL_H,
                    transform: `scale(${s})`,
                    transformOrigin: 'top left',
                    border: '1px dashed #9aa3b5',
                    borderRadius: 3,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: 4,
                    fontFamily: 'sans-serif',
                    background: '#fff',
                    boxSizing: 'border-box',
                    overflow: 'hidden',
                }}
            >
                {/* Company name (from DB) */}
                {settings.showShopNameOnLabel && (
                    <p style={{ fontSize: 7, fontWeight: 'bold', margin: 0, textAlign: 'center', color: '#0f172a', letterSpacing: '0.04em', lineHeight: 1.2 }}>
                        {companyName || 'Your Shop Name'}
                    </p>
                )}

                {/* Address & Phone row */}
                {(settings.showAddressOnLabel || settings.showPhoneOnLabel) && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', gap: 2 }}>
                        {settings.showAddressOnLabel && (
                            <p style={{ fontSize: 4, margin: 0, color: '#475569', textAlign: 'left', lineHeight: 1.2, flex: 1 }}>
                                123, Main St
                            </p>
                        )}
                        {settings.showPhoneOnLabel && (
                            <p style={{ fontSize: 4, margin: 0, color: '#475569', textAlign: 'right', lineHeight: 1.2 }}>
                                9876543210
                            </p>
                        )}
                    </div>
                )}

                {/* Code area */}
                {isBoth ? (
                    /* "both" layout: QR LEFT, rotated barcode RIGHT, same height */
                    <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', flex: 1, width: '100%', gap: 6 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            <QRSvg size={qrSize} />
                        </div>
                        <div style={{ width: rotatedContainerW, height: rotatedContainerH, position: 'relative', flexShrink: 0, overflow: 'hidden' }}>
                            <div style={{ position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%) rotate(90deg)', width: barcodeNaturalW, height: barcodeNaturalH }}>
                                <BarcodeSvg width={barcodeNaturalW} height={barcodeNaturalH} />
                            </div>
                        </div>
                    </div>
                ) : (
                    /* Single-code layout: centered column */
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', flex: 1, width: '100%' }}>
                        {format === 'barcode_only' && <BarcodeSvg width={80} height={24} />}
                        {format === 'qr_only' && <QRSvg size={qrSize} />}
                    </div>
                )}

                {/* Footer info */}
                <div style={{ width: '100%', textAlign: 'center' }}>
                    {settings.showBarcodeNumber && (
                        <p style={{ fontSize: 4.5, margin: 0, color: '#475569', fontFamily: 'monospace' }}>8901234567890</p>
                    )}
                    {settings.showProductNameOnLabel && (
                        <p style={{ fontSize: 6, fontWeight: 'bold', margin: 0, color: '#0f172a' }}>Fresh Apple (1 kg)</p>
                    )}
                    {settings.showMrpOnLabel && (
                        <p style={{ fontSize: 7, fontWeight: 'bold', margin: 0, color: '#0f172a' }}>MRP: ₹100</p>
                    )}
                </div>
            </div>
        </div>
    );
};

// ─── Preview for any size: hand-drawn card for presets, auto-fit for custom ───

const sampleLabelData = (companyName?: string) => ({
    shopName: companyName || 'Your Shop Name',
    address: '123, Main St',
    phone: '9876543210',
    itemName: 'Fresh Apple (1 kg)',
    barcode: SAMPLE_BARCODE_VALUE,
    mrp: 100,
    salesPrice: 90,
});

const SizePreview: React.FC<{
    format: BarcodeFormat;
    settings: BarcodeSettings;
    profile: LabelProfile;
    layout: LabelLayout | null;
    companyName?: string;
    /** Preset card scale. */
    scale: number;
    /** Custom-size preview box. */
    maxWidthPx: number;
    maxHeightPx: number;
}> = ({ format, settings, profile, layout, companyName, scale, maxWidthPx, maxHeightPx }) =>
    profile.builtIn || !layout ? (
        <LabelCard format={format} settings={settings} profile={profile} companyName={companyName} scale={scale} />
    ) : (
        <AutoLabelPreview
            layout={layout}
            data={sampleLabelData(companyName)}
            format={format}
            show={{ address: settings.showAddressOnLabel ?? true, phone: settings.showPhoneOnLabel ?? true }}
            maxWidthPx={maxWidthPx}
            maxHeightPx={maxHeightPx}
        />
    );

// ─── Option config ─────────────────────────────────────────────────────────────

interface FormatOption {
    id: BarcodeFormat;
    title: string;
    use: string;
    recommended?: boolean;
    pros: string[];
    con: string;
}

const FORMAT_OPTIONS: FormatOption[] = [
    {
        id: 'qr_only',
        title: 'QR code only',
        use: 'Customers and staff scan with any phone camera.',
        pros: ['Works with every phone', 'Holds more info (price, name)'],
        con: 'Most counter barcode scanners can’t read it',
    },
    {
        id: 'barcode_only',
        title: 'Barcode only',
        use: 'Classic retail barcode for USB / Bluetooth scanners.',
        pros: ['Works with every barcode scanner', 'Fastest at a busy counter'],
        con: 'Phones need an app to read it',
    },
    {
        id: 'both',
        title: 'Barcode + QR',
        use: 'Both codes on one label — any scanner or phone.',
        recommended: true,
        pros: ['Scans with anything', 'Safe if you change scanners'],
        con: 'Each code is smaller at 35 mm',
    },
];

type ToggleField =
    | 'showShopNameOnLabel'
    | 'showAddressOnLabel'
    | 'showPhoneOnLabel'
    | 'showBarcodeNumber'
    | 'showProductNameOnLabel'
    | 'showMrpOnLabel';

interface ContentOption {
    field: ToggleField;
    label: string;
    desc: string;
    icon: React.ReactNode;
}

const CONTENT_OPTIONS: ContentOption[] = [
    { field: 'showShopNameOnLabel', label: 'Shop name', desc: 'Your store name — at the top of the label.', icon: <FiHome size={16} /> },
    { field: 'showAddressOnLabel', label: 'Address', desc: 'Short address line, left side. Needs space.', icon: <FiMapPin size={16} /> },
    { field: 'showPhoneOnLabel', label: 'Phone number', desc: 'Your business phone number, right side.', icon: <FiPhone size={16} /> },
    { field: 'showBarcodeNumber', label: 'Barcode number', desc: 'Digits under the code — type it in if a scan fails.', icon: <FiHash size={16} /> },
    { field: 'showProductNameOnLabel', label: 'Product name', desc: 'Item name as in your item list.', icon: <FiTag size={16} /> },
    { field: 'showMrpOnLabel', label: 'MRP', desc: 'Required by law on packaged goods.', icon: <FiFileText size={16} /> },
];

// ─── Small UI pieces ───────────────────────────────────────────────────────────

const Toggle: React.FC<{ id: string; checked: boolean; onChange: (v: boolean) => void; label: string }> = ({ id, checked, onChange, label }) => (
    <button
        type="button"
        id={id}
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={`relative shrink-0 w-10 h-[22px] rounded-full border-0 cursor-pointer transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#155dfc]
            ${checked ? 'bg-[#155dfc]' : 'bg-[#7a8aa3]'}`}
    >
        <span
            className={`absolute top-[3px] w-4 h-4 rounded-full bg-white shadow-sm transition-all duration-150
                ${checked ? 'left-[21px]' : 'left-[3px]'}`}
        />
    </button>
);

const SectionHeader: React.FC<{ icon: React.ReactNode; tone: 'blue' | 'green'; title: string; sub: string }> = ({ icon, tone, title, sub }) => (
    <div className="flex items-center gap-3 px-[18px] py-3.5 border-b border-[#dfe6fb]">
        <span
            className={`w-8 h-8 shrink-0 grid place-items-center rounded-sm
                ${tone === 'blue' ? 'bg-[#e6eeff] text-[#155dfc]' : 'bg-[#e9faef] text-[#008236]'}`}
        >
            {icon}
        </span>
        <div className="min-w-0">
            <h2 className="m-0 text-base font-semibold text-[#0f172b] leading-6">{title}</h2>
            <p className="m-0 text-xs text-[#5b6b86] leading-[18px]">{sub}</p>
        </div>
    </div>
);

const TOGGLE_TO_FIELD: Record<ToggleField, LabelField> = {
    showShopNameOnLabel: 'shopName',
    showAddressOnLabel: 'address',
    showPhoneOnLabel: 'phone',
    showBarcodeNumber: 'barcodeNumber',
    showProductNameOnLabel: 'productName',
    showMrpOnLabel: 'mrp',
};

const FIELD_NAME: Record<LabelField, string> = {
    shopName: 'Shop name',
    productName: 'Product name',
    mrp: 'MRP',
    salePrice: 'Sale price',
    barcodeNumber: 'Barcode number',
    address: 'Address',
    phone: 'Phone number',
};

const INPUT_CLASS =
    'h-10 w-full rounded-sm border border-[#7a8aa3] bg-white px-3 text-sm font-semibold tabular-nums text-[#0f172b] outline-none placeholder:font-normal placeholder:text-[#5b6b86] focus:outline focus:outline-2 focus:outline-offset-1 focus:outline-[#155dfc]';

type NumKey = 'widthMm' | 'heightMm' | 'columns' | 'gapMm' | 'sideMarginMm' | 'topMarginMm' | 'rowGapMm';

const NUM_FIELDS: { key: NumKey; label: string; unit: string; hint: string; step: string; sheetOnly?: true }[] = [
    { key: 'widthMm', label: 'Label width', unit: 'mm', hint: 'Across the roll, one sticker.', step: '0.5' },
    { key: 'heightMm', label: 'Label height', unit: 'mm', hint: 'Along the roll, one sticker.', step: '0.5' },
    { key: 'columns', label: 'Labels per row', unit: '', hint: 'Stickers side by side.', step: '1' },
    { key: 'gapMm', label: 'Gap between labels', unit: 'mm', hint: 'Space between two stickers in a row.', step: '0.5' },
    { key: 'sideMarginMm', label: 'Side margin', unit: 'mm', hint: 'Blank edge on the left and right.', step: '0.5' },
    { key: 'topMarginMm', label: 'Top margin', unit: 'mm', hint: 'Blank edge above the first row.', step: '0.5', sheetOnly: true },
    { key: 'rowGapMm', label: 'Gap between rows', unit: 'mm', hint: 'Space between two rows.', step: '0.5', sheetOnly: true },
];

/** Add / edit one custom label size, with a live auto-fit preview. */
const ProfileEditor: React.FC<{
    initial: LabelProfile;
    isNew: boolean;
    format: BarcodeFormat;
    settings: BarcodeSettings;
    companyName?: string;
    onCancel: () => void;
    onSave: (p: LabelProfile) => void;
}> = ({ initial, isNew, format, settings, companyName, onCancel, onSave }) => {
    const [name, setName] = useState(initial.name);
    const [paper, setPaper] = useState(initial.paper);
    // Number inputs keep their raw text so a half-typed value ("2.") isn't rewritten
    const [nums, setNums] = useState<Record<NumKey, string>>(() =>
        Object.fromEntries(NUM_FIELDS.map((f) => [f.key, String(initial[f.key])])) as Record<NumKey, string>,
    );

    const toNum = (v: string) => (v.trim() === '' ? Number.NaN : Number(v));
    const draft: LabelProfile = {
        ...initial,
        name,
        paper,
        widthMm: toNum(nums.widthMm),
        heightMm: toNum(nums.heightMm),
        columns: toNum(nums.columns),
        gapMm: toNum(nums.gapMm),
        sideMarginMm: toNum(nums.sideMarginMm),
        topMarginMm: toNum(nums.topMarginMm),
        rowGapMm: toNum(nums.rowGapMm),
    };
    const { errors, warnings } = validateProfile(draft);
    const sizeOk = !errors.some((e) => /width|height/i.test(e) && !/row/i.test(e));
    const layout = sizeOk && Number.isFinite(draft.widthMm) && Number.isFinite(draft.heightMm)
        ? computeLabelLayout(draft, format, labelFieldsFromSettings(settings))
        : null;

    return (
        <div className="border-t border-[#dfe6fb] bg-[#f8faff] p-3.5 lg:p-[18px] flex flex-col gap-4">
            <div className="flex items-center gap-2">
                <h3 className="m-0 flex-1 text-[15px] font-semibold text-[#0f172b]">{isNew ? 'New label size' : `Edit "${initial.name}"`}</h3>
                <button type="button" onClick={onCancel} aria-label="Close" className="grid h-8 w-8 place-items-center rounded-sm text-[#5b6b86] hover:bg-[#eef2ff]">
                    <FiX size={16} />
                </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_220px] gap-4 items-start">
                <div className="flex flex-col gap-3 min-w-0">
                    <div className="grid gap-1">
                        <label htmlFor="lp-name" className="text-[13px] font-medium text-[#45556c]">Name</label>
                        <input
                            id="lp-name"
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            placeholder="e.g. Shelf label 50 × 25"
                            maxLength={40}
                            className={INPUT_CLASS}
                        />
                    </div>

                    <div className="grid gap-1">
                        <span className="text-[13px] font-medium text-[#45556c]">Paper</span>
                        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Paper">
                            {([
                                { id: 'roll', title: 'Label roll', sub: 'Thermal / sticker printer' },
                                { id: 'sheet', title: 'A4 sheet', sub: 'Sticker sheet in a normal printer' },
                            ] as const).map((o) => (
                                <button
                                    key={o.id}
                                    type="button"
                                    role="radio"
                                    aria-checked={paper === o.id}
                                    onClick={() => setPaper(o.id)}
                                    className={`text-left rounded-sm border px-3 py-2 transition-colors ${paper === o.id ? 'border-[#155dfc] ring-1 ring-[#155dfc] bg-[#e6eeff]' : 'border-[#7a8aa3] bg-white hover:bg-[#f5f7ff]'}`}
                                >
                                    <b className="block text-[13px] font-semibold text-[#0f172b]">{o.title}</b>
                                    <span className="block text-[11px] text-[#45556c]">{o.sub}</span>
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                        {NUM_FIELDS.filter((f) => !f.sheetOnly || paper === 'sheet').map((f) => (
                            <div key={f.key} className="grid gap-1 content-start">
                                <label htmlFor={`lp-${f.key}`} className="text-[13px] font-medium text-[#45556c]">{f.label}</label>
                                <div className="relative">
                                    <input
                                        id={`lp-${f.key}`}
                                        type="number"
                                        inputMode="decimal"
                                        step={f.step}
                                        min="0"
                                        value={nums[f.key]}
                                        onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                        onChange={(e) => setNums((prev) => ({ ...prev, [f.key]: e.target.value }))}
                                        className={`${INPUT_CLASS} ${f.unit ? 'pr-10' : ''}`}
                                    />
                                    {f.unit && <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-[#5b6b86]">{f.unit}</span>}
                                </div>
                                <p className="m-0 text-[11px] leading-4 text-[#5b6b86]">{f.hint}</p>
                            </div>
                        ))}
                    </div>

                    {errors.length === 0 && (
                        <p className="m-0 inline-flex self-start rounded-sm bg-[#eef2ff] px-3 py-2 text-xs text-[#45556c]">
                            {paper === 'sheet'
                                ? <>Fits <b className="mx-1 font-semibold text-[#0f172b]">{draft.columns * rowsPerSheet(draft)}</b> labels on one A4 page.</>
                                : <>Each printed row is <b className="mx-1 font-semibold text-[#0f172b] tabular-nums">{Math.round(rowWidthMm(draft) * 10) / 10} mm</b> wide. Set this as the paper width in your printer driver.</>}
                        </p>
                    )}
                </div>

                <div className="flex flex-col gap-2 items-center md:items-stretch">
                    <div className="grid place-items-center rounded-sm bg-white border border-[#dfe6fb] p-3 min-h-[140px] w-full">
                        {layout ? (
                            <AutoLabelPreview
                                layout={layout}
                                data={sampleLabelData(companyName)}
                                format={format}
                                show={{ address: settings.showAddressOnLabel ?? true, phone: settings.showPhoneOnLabel ?? true }}
                                maxWidthPx={190}
                                maxHeightPx={170}
                            />
                        ) : (
                            <span className="text-xs text-[#5b6b86] text-center">Enter a width and height to see the label.</span>
                        )}
                    </div>
                    {layout && layout.dropped.length > 0 && (
                        <p className="m-0 text-xs text-[#bb4d00] leading-[17px]">
                            Doesn&apos;t fit: {layout.dropped.map((f) => FIELD_NAME[f]).join(', ')}.
                        </p>
                    )}
                </div>
            </div>

            {(errors.length > 0 || warnings.length > 0 || (layout?.warnings.length ?? 0) > 0) && (
                <ul className="m-0 pl-0 list-none flex flex-col gap-1 text-xs leading-[17px]">
                    {errors.map((e) => <li key={e} className="text-[#d5000c]">{e}</li>)}
                    {[...warnings, ...(layout?.warnings ?? [])].map((w) => <li key={w} className="text-[#bb4d00]">{w}</li>)}
                </ul>
            )}

            <div className="flex justify-end gap-2">
                <button type="button" onClick={onCancel} className="h-10 px-4 rounded-sm border border-[#7a8aa3] bg-white text-sm font-medium text-[#45556c] hover:bg-[#f5f7ff]">
                    Cancel
                </button>
                <button
                    type="button"
                    disabled={errors.length > 0}
                    onClick={() => onSave(sanitizeCustomProfile(draft))}
                    className="h-10 px-4 rounded-sm bg-[#155dfc] text-sm font-semibold text-white hover:bg-[#1447e6] disabled:opacity-50 disabled:cursor-not-allowed"
                >
                    {isNew ? 'Add size' : 'Update size'}
                </button>
            </div>
        </div>
    );
};

// ─── Main Component ────────────────────────────────────────────────────────────

const BarcodeSetting: React.FC = () => {
    const { currentUser } = useAuth();

    const [settings, setSettings] = useState<BarcodeSettings | null>(null);
    const [savedSettings, setSavedSettings] = useState<BarcodeSettings | null>(null); // baseline for "unsaved changes"
    const [companyName, setCompanyName] = useState<string>('');
    const [isLoading, setIsLoading] = useState(true);
    const [isSaving, setIsSaving] = useState(false);
    const [modal, setModal] = useState<{ message: string; type: State } | null>(null);
    // Custom label size being added / edited
    const [editor, setEditor] = useState<{ profile: LabelProfile; isNew: boolean } | null>(null);

    // ── Fetch ──────────────────────────────────────────────────────────────────
    useEffect(() => {
        if (!currentUser?.companyId) { setIsLoading(true); return; }

        const fetchOrCreate = async () => {
            setIsLoading(true);
            const companyId = currentUser.companyId!;
            const ref = doc(db, 'companies', companyId, 'settings', 'barcode-settings');
            try {
                const snap = await getDoc(ref);
                let data = getDefaultBarcodeSettings(companyId);
                if (snap.exists()) {
                    data = { ...data, ...snap.data() } as BarcodeSettings;
                } else {
                    await setDoc(ref, data);
                }
                setSettings(data);
                setSavedSettings(data);
            } catch (err) {
                console.error('Failed to fetch barcode settings:', err);
                setModal({ message: 'Failed to load settings.', type: State.ERROR });
            } finally {
                setIsLoading(false);
            }
        };

        fetchOrCreate();
    }, [currentUser?.companyId]);

    // ── Company name (same source as PrintQR: getBusinessInfo) ─────────────────
    useEffect(() => {
        const companyId = currentUser?.companyId;
        if (!companyId) return;

        let cancelled = false;
        const loadCompanyName = async () => {
            try {
                const businessInfo = await getFirestoreOperations(companyId).getBusinessInfo();
                if (!cancelled) setCompanyName(businessInfo.name || '');
            } catch (err) {
                // Read-only preview data; failure should not block settings
                console.error('Failed to fetch company name:', err);
            }
        };
        loadCompanyName();

        return () => { cancelled = true; };
    }, [currentUser?.companyId]);
    // ── Save ───────────────────────────────────────────────────────────────────
    const handleSave = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!currentUser?.companyId || !settings) {
            setModal({ message: 'Error: Missing data.', type: State.ERROR }); return;
        }
        setIsSaving(true);
        try {
            const ref = doc(db, 'companies', currentUser.companyId, 'settings', 'barcode-settings');
            await setDoc(ref, { ...settings, updatedAt: new Date() }, { merge: true });
            setSavedSettings(settings);
            setModal({ message: 'Barcode settings saved successfully!', type: State.SUCCESS });
        } catch (err) {
            console.error('Failed to save barcode settings:', err);
            setModal({ message: 'Failed to save settings. Please try again.', type: State.ERROR });
        } finally {
            setIsSaving(false);
        }
    };

    const handleChange = (field: keyof BarcodeSettings, value: any) => {
        if (!settings) return;
        setSettings({ ...settings, [field]: value });
    };

    const handleCheckboxChange = (field: keyof BarcodeSettings, checked: boolean) => {
        if (settings) setSettings({ ...settings, [field]: checked });
    };

    const handleDiscard = () => {
        if (savedSettings) setSettings(savedSettings);
        setEditor(null);
    };

    // ── Label sizes ────────────────────────────────────────────────────────────
    const selectProfile = (p: LabelProfile) => {
        if (!settings) return;
        // Presets also write the legacy labelSize, so older app versions keep printing the same size
        setSettings({ ...settings, activeProfileId: p.id, ...(p.presetSize ? { labelSize: p.presetSize } : {}) });
    };

    const saveProfile = (p: LabelProfile) => {
        if (!settings) return;
        const list = settings.labelProfiles ?? [];
        const labelProfiles = list.some((x) => x.id === p.id) ? list.map((x) => (x.id === p.id ? p : x)) : [...list, p];
        setSettings({ ...settings, labelProfiles, activeProfileId: p.id });
        setEditor(null);
    };

    const deleteProfile = (p: LabelProfile) => {
        if (!settings) return;
        const wasActive = getActiveProfileId(settings) === p.id;
        setSettings({
            ...settings,
            labelProfiles: (settings.labelProfiles ?? []).filter((x) => x.id !== p.id),
            // Back to the last preset used (labelSize), 35 × 35 if none
            ...(wasActive ? { activeProfileId: PRESET_PROFILE_ID[settings.labelSize ?? '35x35'] ?? PRESET_PROFILE_ID['35x35'] } : {}),
        });
        if (editor?.profile.id === p.id) setEditor(null);
    };

    // ── Loading ────────────────────────────────────────────────────────────────
    if (isLoading || !settings) {
        return (
            <div className="flex flex-col min-h-screen items-center justify-center bg-[#eef2ff]">
                <Spinner />
                <p className="mt-4 text-[#45556c]">Loading settings...</p>
            </div>
        );
    }

    // ── Derived (display only) ─────────────────────────────────────────────────
    const currentFormat: BarcodeFormat = settings.labelFormat ?? 'both';
    const currentFormatTitle = FORMAT_OPTIONS.find((o) => o.id === currentFormat)?.title;
    const activeProfile = getActiveProfile(settings);
    const layoutFor = (fmt: BarcodeFormat) =>
        activeProfile.builtIn ? null : computeLabelLayout(activeProfile, fmt, labelFieldsFromSettings(settings));
    const activeLayout = layoutFor(currentFormat);
    const droppedFields = new Set(activeLayout?.dropped ?? []);
    const sizeLabel = activeProfile.builtIn ? activeProfile.name : `${activeProfile.name} · ${profileSizeLabel(activeProfile)}`;
    // 14 × 28 mein address/phone print nahi hote, to unke toggles bhi hide
    const isCompactSize = activeProfile.presetSize === '14x28';
    const visibleContentOptions = CONTENT_OPTIONS.filter(
        (o) => !(isCompactSize && (o.field === 'showAddressOnLabel' || o.field === 'showPhoneOnLabel'))
    );
    const TOTAL_UNITS = visibleContentOptions.length; // 6 (35x35) ya 4 (14x28)
    const linesUsed = visibleContentOptions.filter((o) => settings[o.field] ?? true).length;

    // Unsaved-change tracking (compares against last loaded/saved values)
    const changeLabels: string[] = [];
    if (savedSettings) {
        if ((settings.labelFormat ?? 'both') !== (savedSettings.labelFormat ?? 'both')) {
            changeLabels.push('Code type');
        }
        if (getActiveProfileId(settings) !== getActiveProfileId(savedSettings)) {
            changeLabels.push('Label size');
        }
        if (JSON.stringify(settings.labelProfiles ?? []) !== JSON.stringify(savedSettings.labelProfiles ?? [])) {
            changeLabels.push('Saved label sizes');
        }
        CONTENT_OPTIONS.forEach((o) => {
            if ((settings[o.field] ?? true) !== (savedSettings[o.field] ?? true)) {
                changeLabels.push(o.label);
            }
        });
    }
    const changeCount = changeLabels.length;

    return (
        <div className="flex flex-col min-h-screen bg-[#eef2ff] w-full">
            {modal && <Modal message={modal.message} onClose={() => setModal(null)} type={modal.type} />}

            {/* ── Top Bar ── */}
            <header className="flex items-center gap-3 px-2 md:px-6 h-14 md:h-auto md:py-3.5 bg-white border-b border-[#dfe6fb] sticky top-0 z-30">
                <div className="flex-shrink-0">
                    <BackButton />
                </div>
                <div className="min-w-0 flex-1">
                    <p className="m-0 text-xs text-[#5b6b86] leading-[18px]">Settings</p>
                    <h1 className="m-0 text-lg font-semibold text-[#0f172b] leading-6 truncate">Barcode &amp; label settings</h1>
                </div>
                <ResetSettingsButton<BarcodeSettings>
                    defaults={getDefaultBarcodeSettings(currentUser?.companyId ?? '')}
                    // Keep the company's saved custom sizes; only the choice goes back to 35 × 35
                    onReset={(d) => {
                        setSettings({ ...d, labelProfiles: settings.labelProfiles ?? [], activeProfileId: PRESET_PROFILE_ID['35x35'] });
                        setEditor(null);
                    }}
                />
            </header>

            <main className="flex-grow w-full box-border px-4 pt-4 pb-6">
                <form onSubmit={handleSave} className="max-w-5xl mx-auto">
                    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_340px] gap-3 lg:gap-5 items-start">

                        {/* ── Preview (pinned on mobile, right column on desktop) ── */}
                        <aside className="order-first lg:order-last sticky top-[69px] lg:top-[88px] z-20">
                            <div className="bg-white border border-[#dfe6fb] rounded-sm shadow-[0_1px_2px_rgba(21,48,140,0.05),0_2px_6px_rgba(21,48,140,0.06)] p-3 lg:p-4 flex flex-row lg:flex-col gap-3.5 lg:gap-4 items-center lg:items-stretch">

                                <div className="hidden lg:flex items-center gap-2">
                                    <h2 className="m-0 flex-1 text-sm font-semibold text-[#0f172b]">Label preview</h2>
                                    <span className="inline-flex items-center h-[22px] px-2 rounded-sm bg-[#e6eeff] text-[#155dfc] text-[11px] font-semibold">
                                        {currentFormatTitle}
                                    </span>
                                </div>

                                {/* Stage */}
                                <div className="relative shrink-0 grid place-items-center rounded-sm bg-[#f5f7ff] p-3 lg:p-0 lg:h-[190px]">
                                    <span className="hidden lg:block absolute top-1.5 left-1/2 -translate-x-1/2 text-[11px] text-[#5b6b86]">{activeProfile.widthMm} mm</span>
                                    <span className="hidden lg:block absolute left-1.5 top-1/2 -translate-y-1/2 text-[11px] text-[#5b6b86] [writing-mode:vertical-rl]">{activeProfile.heightMm} mm</span>
                                    <div className="lg:hidden">
                                        <SizePreview format={currentFormat} settings={settings} profile={activeProfile} layout={activeLayout} companyName={companyName} scale={0.85} maxWidthPx={130} maxHeightPx={110} />
                                    </div>
                                    <div className="hidden lg:block">
                                        <SizePreview format={currentFormat} settings={settings} profile={activeProfile} layout={activeLayout} companyName={companyName} scale={1.1} maxWidthPx={270} maxHeightPx={150} />
                                    </div>
                                </div>

                                <div className="min-w-0 flex-1 lg:flex-none flex flex-col gap-2 lg:gap-3.5">
                                    <div className="lg:hidden">
                                        <p className="m-0 text-sm font-semibold text-[#0f172b]">Preview</p>
                                        <p className="m-0 text-xs text-[#45556c] leading-[18px]">{sizeLabel} · {currentFormatTitle}</p>
                                    </div>

                                    {/* Space used */}
                                    <div className="flex flex-col gap-1.5">
                                        <div className="flex justify-between text-[13px] text-[#0f172b]">
                                            <span>Space used</span>
                                            <b className="font-semibold">{linesUsed} of {TOTAL_UNITS} lines</b>
                                        </div>
                                        <div
                                            className="grid gap-[3px]"
                                            style={{ gridTemplateColumns: `repeat(${TOTAL_UNITS}, minmax(0, 1fr))` }}
                                        >
                                            {Array.from({ length: TOTAL_UNITS }).map((_, i) => (
                                                <i
                                                    key={i}
                                                    className={`h-1.5 rounded-sm ${i < linesUsed ? 'bg-[#155dfc]' : 'bg-[#dfe6fb]'}`}
                                                />
                                            ))}
                                        </div>
                                        <p className="m-0 text-xs text-[#5b6b86] leading-[18px]">
                                            Fewer lines = bigger, easier-to-scan codes.
                                        </p>
                                    </div>

                                    {activeLayout && activeLayout.warnings.length > 0 && (
                                        <ul className="m-0 pl-0 list-none flex flex-col gap-1 text-xs leading-[17px] text-[#bb4d00]">
                                            {activeLayout.warnings.map((w) => <li key={w}>{w}</li>)}
                                        </ul>
                                    )}

                                    {/* Desktop-only details */}
                                    <div className="hidden lg:flex items-center gap-3">
                                        <div className="shrink-0 rounded-sm bg-[#f5f7ff] p-2">
                                            <SizePreview format={currentFormat} settings={settings} profile={activeProfile} layout={activeLayout} companyName={companyName} scale={0.75} maxWidthPx={110} maxHeightPx={110} />
                                        </div>
                                        <div className="min-w-0 flex flex-col gap-2">
                                            <p className="m-0 text-xs text-[#45556c] leading-[17px]">
                                                {activeProfile.builtIn ? 'Actual size on screen.' : 'Scaled to fit.'} {profileSizeLabel(activeProfile)} sticker.
                                            </p>
                                            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[13px] m-0">
                                                <dt className="text-[#5b6b86]">Size</dt>
                                                <dd className="m-0 font-medium text-[#0f172b]">{profileSizeLabel(activeProfile)}</dd>
                                                <dt className="text-[#5b6b86]">Per row</dt>
                                                <dd className="m-0 font-medium text-[#0f172b]">{activeProfile.columns}{activeProfile.paper === 'sheet' ? ' · A4 sheet' : ''}</dd>
                                                <dt className="text-[#5b6b86]">Code</dt>
                                                <dd className="m-0 font-medium text-[#0f172b]">{currentFormatTitle}</dd>
                                            </dl>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </aside>

                        {/* ── Left column ── */}
                        <div className="flex flex-col gap-3 lg:gap-4 min-w-0">

                            {/* Card 0: Label size */}
                            <section className="bg-white border border-[#dfe6fb] rounded-sm shadow-[0_1px_2px_rgba(21,48,140,0.05),0_2px_6px_rgba(21,48,140,0.06)] overflow-hidden">
                                <SectionHeader
                                    icon={<FiMaximize size={18} />}
                                    tone="blue"
                                    title="Label size"
                                    sub="Pick a size, or add your own sticker size"
                                />
                                <div className="p-3.5 lg:p-[18px] grid grid-cols-1 sm:grid-cols-2 gap-2 xl:gap-3">
                                    {listProfiles(settings).map((p) => {
                                        const isSelected = activeProfile.id === p.id;
                                        return (
                                            <div
                                                key={p.id}
                                                className={`relative rounded-sm border transition-colors duration-150
                                                    ${isSelected
                                                        ? 'border-[#155dfc] ring-1 ring-[#155dfc] bg-[#e6eeff]'
                                                        : 'border-[#7a8aa3] bg-white hover:bg-[#f5f7ff]'}`}
                                            >
                                                <button
                                                    type="button"
                                                    aria-pressed={isSelected}
                                                    onClick={() => selectProfile(p)}
                                                    className="w-full text-left cursor-pointer p-3 flex flex-col gap-1 bg-transparent"
                                                >
                                                    <b className="text-[15px] font-semibold text-[#0f172b] pr-16 truncate">{p.name}</b>
                                                    <span className="text-xs text-[#45556c] leading-[17px] pr-6">
                                                        {p.builtIn ? PRESET_DESCRIPTIONS[p.id] : profileSummary(p)}
                                                    </span>
                                                </button>
                                                <div className="absolute top-2 right-2 flex items-center gap-1">
                                                    {!p.builtIn && (
                                                        <>
                                                            <button
                                                                type="button"
                                                                onClick={() => setEditor({ profile: p, isNew: false })}
                                                                aria-label={`Edit ${p.name}`}
                                                                className="grid h-7 w-7 place-items-center rounded-sm text-[#45556c] hover:bg-white hover:text-[#155dfc]"
                                                            >
                                                                <FiEdit2 size={14} />
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => deleteProfile(p)}
                                                                aria-label={`Delete ${p.name}`}
                                                                className="grid h-7 w-7 place-items-center rounded-sm text-[#45556c] hover:bg-[#ffeef0] hover:text-[#d5000c]"
                                                            >
                                                                <FiTrash2 size={14} />
                                                            </button>
                                                        </>
                                                    )}
                                                    {isSelected && (
                                                        <span className="w-5 h-5 rounded-full bg-[#155dfc] text-white grid place-items-center">
                                                            <FiCheck size={12} strokeWidth={3} />
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                        );
                                    })}
                                    {!editor?.isNew && (
                                        <button
                                            type="button"
                                            onClick={() => setEditor({ profile: newCustomProfile(crypto.randomUUID()), isNew: true })}
                                            className="rounded-sm border border-dashed border-[#7a8aa3] bg-white p-3 flex items-center gap-3 text-left cursor-pointer hover:bg-[#f5f7ff] hover:border-[#155dfc]"
                                        >
                                            <span className="w-8 h-8 shrink-0 grid place-items-center rounded-sm bg-[#e6eeff] text-[#155dfc]">
                                                <FiPlus size={16} />
                                            </span>
                                            <span className="min-w-0">
                                                <b className="block text-[15px] font-semibold text-[#0f172b]">Custom size</b>
                                                <span className="block text-xs text-[#45556c] leading-[17px]">Enter your sticker&apos;s width, height and labels per row.</span>
                                            </span>
                                        </button>
                                    )}
                                </div>
                                {editor && (
                                    <ProfileEditor
                                        key={editor.profile.id}
                                        initial={editor.profile}
                                        isNew={editor.isNew}
                                        format={currentFormat}
                                        settings={settings}
                                        companyName={companyName}
                                        onCancel={() => setEditor(null)}
                                        onSave={saveProfile}
                                    />
                                )}
                            </section>

                            {/* Card 1: Code type */}
                            <section className="bg-white border border-[#dfe6fb] rounded-sm shadow-[0_1px_2px_rgba(21,48,140,0.05),0_2px_6px_rgba(21,48,140,0.06)] overflow-hidden">
                                <SectionHeader
                                    icon={<FiGrid size={18} />}
                                    tone="blue"
                                    title="Code type"
                                    sub="What gets scanned on your product labels"
                                />
                                <div className="p-3.5 lg:p-[18px]">
                                    <div className="grid grid-cols-1 xl:grid-cols-3 gap-2 xl:gap-3">
                                        {FORMAT_OPTIONS.map((opt) => {
                                            const isSelected = settings.labelFormat === opt.id;
                                            return (
                                                <button
                                                    type="button"
                                                    key={opt.id}
                                                    aria-pressed={isSelected}
                                                    onClick={() => handleChange('labelFormat', opt.id)}
                                                    className={`relative text-left cursor-pointer rounded-sm border p-3 xl:p-3.5 flex flex-row xl:flex-col items-center xl:items-stretch gap-3 xl:gap-2.5 transition-colors duration-150
                                                        ${isSelected
                                                            ? 'border-[#155dfc] ring-1 ring-[#155dfc] bg-[#e6eeff]'
                                                            : 'border-[#7a8aa3] bg-white hover:bg-[#f5f7ff]'}`}
                                                >
                                                    {isSelected && (
                                                        <span className="absolute top-2.5 right-2.5 w-5 h-5 rounded-full bg-[#155dfc] text-white grid place-items-center">
                                                            <FiCheck size={12} strokeWidth={3} />
                                                        </span>
                                                    )}

                                                    {/* Thumbnail */}
                                                    <span className={`shrink-0 grid place-items-center rounded-sm p-1.5 xl:p-2.5 ${isSelected ? 'bg-white' : 'bg-[#f5f7ff]'}`}>
                                                        <span className="xl:hidden">
                                                            <SizePreview format={opt.id} settings={settings} profile={activeProfile} layout={layoutFor(opt.id)} companyName={companyName} scale={0.5} maxWidthPx={70} maxHeightPx={70} />
                                                        </span>
                                                        <span className="hidden xl:block">
                                                            <SizePreview format={opt.id} settings={settings} profile={activeProfile} layout={layoutFor(opt.id)} companyName={companyName} scale={0.72} maxWidthPx={100} maxHeightPx={100} />
                                                        </span>
                                                    </span>

                                                    {/* Text */}
                                                    <span className="flex flex-col gap-1 min-w-0 pr-6 xl:pr-0">
                                                        {opt.recommended && (
                                                            <span className="self-start text-[10px] font-semibold uppercase tracking-[0.06em] text-[#008236] bg-[#e9faef] rounded-sm px-2 py-px">
                                                                Recommended
                                                            </span>
                                                        )}
                                                        <b className="text-[15px] font-semibold text-[#0f172b]">{opt.title}</b>
                                                        <span className="text-xs text-[#45556c] leading-[17px]">{opt.use}</span>

                                                        <ul className="hidden xl:flex flex-col gap-[3px] list-none m-0 mt-1.5 p-0 text-xs leading-4">
                                                            {opt.pros.map((p) => (
                                                                <li key={p} className="flex gap-1.5 items-start text-[#45556c]">
                                                                    <FiCheck size={14} className="shrink-0 mt-px text-[#008236]" />
                                                                    {p}
                                                                </li>
                                                            ))}
                                                            <li className="flex gap-1.5 items-start text-[#45556c]">
                                                                <FiX size={14} className="shrink-0 mt-px text-[#d5000c]" />
                                                                {opt.con}
                                                            </li>
                                                        </ul>
                                                    </span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                    <p className="m-0 mt-3 text-xs text-[#5b6b86]">
                                        Labels print at <b className="font-semibold text-[#45556c]">{sizeLabel}</b>.
                                    </p>
                                </div>
                            </section>

                            {/* Card 2: What's printed */}
                            <section className="bg-white border border-[#dfe6fb] rounded-sm shadow-[0_1px_2px_rgba(21,48,140,0.05),0_2px_6px_rgba(21,48,140,0.06)] overflow-hidden">
                                <SectionHeader
                                    icon={<FiList size={18} />}
                                    tone="green"
                                    title="What’s printed"
                                    sub="Turn lines on or off — the preview updates as you go"
                                />
                                <div>
                                    {visibleContentOptions.map((opt, idx) => {
                                        const checked = settings[opt.field] ?? true;
                                        const inputId = `toggle-${opt.field}`;
                                        return (
                                            <div
                                                key={opt.field}
                                                className={`flex items-center justify-between gap-4 px-[18px] py-3.5 ${idx !== visibleContentOptions.length - 1 ? 'border-b border-[#dfe6fb]' : ''}`}
                                            >
                                                <label htmlFor={inputId} className="min-w-0 flex-1 cursor-pointer">
                                                    <span className="flex items-center gap-2 text-sm font-medium text-[#0f172b]">
                                                        <span className="text-[#45556c] flex">{opt.icon}</span>
                                                        {opt.label}
                                                    </span>
                                                    <span className="block mt-0.5 text-xs text-[#5b6b86] leading-[18px]">{opt.desc}</span>
                                                    {checked && droppedFields.has(TOGGLE_TO_FIELD[opt.field]) && (
                                                        <span className="block mt-0.5 text-xs font-medium text-[#bb4d00] leading-[18px]">
                                                            Doesn&apos;t fit on {profileSizeLabel(activeProfile)}. Use a bigger label or turn off other lines.
                                                        </span>
                                                    )}
                                                </label>
                                                <Toggle
                                                    id={inputId}
                                                    checked={checked}
                                                    label={opt.label}
                                                    onChange={(v) => handleCheckboxChange(opt.field, v)}
                                                />
                                            </div>
                                        );
                                    })}
                                </div>
                            </section>

                            {/* Info note */}
                            <div className="flex gap-2 items-start px-3 py-2.5 rounded-sm bg-[#e6eeff] text-[#155dfc] text-xs leading-[19px]">
                                <FiHome size={16} className="shrink-0 mt-0.5" />
                                <span>Shop name comes from your company. Address, phone and item details in the preview are samples; printed labels use your real details.</span>
                            </div>
                        </div>
                    </div>
                </form>
            </main>

            {/* ── Save bar (same pattern as Bill settings) ── */}
            <div className="sticky bottom-0 z-20 mt-auto flex items-center gap-3 flex-wrap px-4 pt-2.5 pb-4 lg:px-6 lg:py-3 bg-white border-t border-[#dfe6fb] shadow-[0_-6px_16px_rgba(21,48,140,0.06)]">
                <span className={`w-2 h-2 rounded-sm shrink-0 ${changeCount === 0 ? 'bg-[#008236]' : 'bg-[#155dfc]'}`} />
                <span className="text-sm font-semibold text-[#0f172b]">
                    {changeCount === 0
                        ? 'All changes saved'
                        : `${changeCount} unsaved ${changeCount === 1 ? 'change' : 'changes'}`}
                </span>
                {changeCount > 0 && (
                    <span className="text-xs text-[#5b6b86] min-w-0 flex-[1_1_160px] truncate">
                        {changeLabels.join(' · ')}
                    </span>
                )}
                <div className="ml-auto flex gap-2">
                    <button
                        type="button"
                        onClick={handleDiscard}
                        disabled={changeCount === 0 || isSaving}
                        className="h-10 px-4 rounded-sm border border-transparent bg-transparent text-[#45556c] text-sm font-medium cursor-pointer hover:bg-[#f5f7ff] hover:text-[#0f172b] transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                        Discard
                    </button>
                    <button
                        type="button"
                        onClick={handleSave}
                        disabled={isSaving || isLoading}
                        className="h-10 px-4 inline-flex items-center justify-center rounded-sm border border-transparent bg-[#155dfc] text-white text-sm font-medium cursor-pointer hover:bg-[#1447e6] transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                        {isSaving ? 'Saving...' : 'Save'}
                    </button>
                </div>
            </div>
        </div>
    );
};

export default BarcodeSetting;