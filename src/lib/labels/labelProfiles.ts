// Label sizes ("profiles") for barcode/QR sticker printing.
// The two built-in presets keep their hand-tuned print layouts (see presetLabels.ts).
// Custom profiles are entered by the user and laid out by autoFitLayout.ts.

import type { LabelFields } from './autoFitLayout';

export type BarcodeFormat = 'qr_only' | 'barcode_only' | 'both';
export type LabelSize = '35x35' | '14x28';
export type PaperType = 'roll' | 'sheet';

export const LABEL_SIZES: Record<LabelSize, { label: string; wMm: number; hMm: number; use: string }> = {
    '35x35': { label: '35 × 35 mm', wMm: 35, hMm: 35, use: 'Standard square sticker. Shows address and phone.' },
    '14x28': { label: '28 × 14 mm', wMm: 28, hMm: 14, use: 'Small landscape label. Address and phone are hidden.' },
};

// Unknown/invalid saved value par hamesha 35x35 par fallback
export const getLabelSize = (id?: string) =>
    LABEL_SIZES[(id as LabelSize) in LABEL_SIZES ? (id as LabelSize) : '35x35'];

export interface LabelProfile {
    id: string;
    name: string;
    /** Built-in presets are never stored in Firestore and can't be edited. */
    builtIn?: true;
    /** Only on built-in presets: which hand-tuned layout to use. */
    presetSize?: LabelSize;
    widthMm: number;
    heightMm: number;
    /** Labels across one row of the roll / sheet. */
    columns: number;
    /** Horizontal gap between two labels in a row. */
    gapMm: number;
    /** Left/right margin of a row. */
    sideMarginMm: number;
    /** roll = each printed page is one row of labels; sheet = A4 page with many rows. */
    paper: PaperType;
    /** Sheet only: vertical gap between rows. */
    rowGapMm: number;
    /** Sheet only: margin above the first row. */
    topMarginMm: number;
}

export interface BarcodeSettings {
    settingType: 'barcode';
    labelFormat?: BarcodeFormat;
    /** Legacy preset id. Still written when a preset is chosen, read when activeProfileId is missing. */
    labelSize?: LabelSize;
    /** The company's own label sizes (custom only, presets are not stored). */
    labelProfiles?: LabelProfile[];
    /** Default label size: a preset id or a custom profile id. */
    activeProfileId?: string;
    showMrpOnLabel?: boolean;
    showProductNameOnLabel?: boolean;
    showShopNameOnLabel?: boolean;
    showBarcodeNumber?: boolean;
    showAddressOnLabel?: boolean;
    showPhoneOnLabel?: boolean;
    companyId?: string;
}

// NOTE: activeProfileId is deliberately NOT a default. Saved docs are read as
// { ...defaults, ...saved }, and an old doc with labelSize '14x28' must still resolve to 28×14.
export const getDefaultBarcodeSettings = (companyId: string): BarcodeSettings => ({
    companyId,
    settingType: 'barcode',
    labelFormat: 'both',
    labelSize: '35x35',
    showMrpOnLabel: true,
    showProductNameOnLabel: true,
    showShopNameOnLabel: true,
    showBarcodeNumber: true,
    showAddressOnLabel: true,
    showPhoneOnLabel: true,
});

/** What the saved settings say to print. Sale price has no saved setting (print page chip only). */
export const labelFieldsFromSettings = (s: BarcodeSettings): LabelFields => ({
    shopName: s.showShopNameOnLabel ?? true,
    productName: s.showProductNameOnLabel ?? true,
    mrp: s.showMrpOnLabel ?? true,
    salePrice: false,
    barcodeNumber: s.showBarcodeNumber ?? true,
    address: s.showAddressOnLabel ?? true,
    phone: s.showPhoneOnLabel ?? true,
});

// ─── Built-in presets ─────────────────────────────────────────────────────────

export const PRESET_PROFILE_ID: Record<LabelSize, string> = {
    '35x35': 'preset-35x35',
    '14x28': 'preset-28x14',
};

// Numbers mirror the hand-tuned print CSS: 35×35 = 3 across on a 110 mm page
// (2.5 mm side padding), 28×14 = 3 across with a 2.5 mm gap.
export const BUILT_IN_PROFILES: LabelProfile[] = [
    {
        id: PRESET_PROFILE_ID['35x35'], name: '35 × 35 mm', builtIn: true, presetSize: '35x35',
        widthMm: 35, heightMm: 35, columns: 3, gapMm: 0, sideMarginMm: 2.5, paper: 'roll', rowGapMm: 0, topMarginMm: 0,
    },
    {
        id: PRESET_PROFILE_ID['14x28'], name: '28 × 14 mm', builtIn: true, presetSize: '14x28',
        widthMm: 28, heightMm: 14, columns: 3, gapMm: 2.5, sideMarginMm: 0, paper: 'roll', rowGapMm: 0, topMarginMm: 0,
    },
];

export const PRESET_DESCRIPTIONS: Record<string, string> = {
    [PRESET_PROFILE_ID['35x35']]: LABEL_SIZES['35x35'].use,
    [PRESET_PROFILE_ID['14x28']]: LABEL_SIZES['14x28'].use,
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

export const listProfiles = (settings?: Pick<BarcodeSettings, 'labelProfiles'> | null): LabelProfile[] => [
    ...BUILT_IN_PROFILES,
    ...(settings?.labelProfiles ?? []),
];

/** The saved default profile id, falling back to the legacy labelSize. */
export const getActiveProfileId = (settings?: Pick<BarcodeSettings, 'labelProfiles' | 'activeProfileId' | 'labelSize'> | null): string => {
    const all = listProfiles(settings);
    if (settings?.activeProfileId && all.some((p) => p.id === settings.activeProfileId)) {
        return settings.activeProfileId;
    }
    const legacy = settings?.labelSize && settings.labelSize in PRESET_PROFILE_ID ? settings.labelSize : '35x35';
    return PRESET_PROFILE_ID[legacy];
};

/** Profile to print with. `overrideId` = a one-off choice on the print page. */
export const getActiveProfile = (
    settings?: Pick<BarcodeSettings, 'labelProfiles' | 'activeProfileId' | 'labelSize'> | null,
    overrideId?: string,
): LabelProfile => {
    const all = listProfiles(settings);
    return (
        (overrideId && all.find((p) => p.id === overrideId)) ||
        all.find((p) => p.id === getActiveProfileId(settings)) ||
        BUILT_IN_PROFILES[0]
    );
};

const trimNum = (n: number) => String(Math.round(n * 10) / 10);

/** "50 × 25 mm" */
export const profileSizeLabel = (p: Pick<LabelProfile, 'widthMm' | 'heightMm'>) =>
    `${trimNum(p.widthMm)} × ${trimNum(p.heightMm)} mm`;

/** "50 × 25 mm · 2 per row" */
export const profileSummary = (p: LabelProfile) =>
    `${profileSizeLabel(p)} · ${p.columns} per row${p.paper === 'sheet' ? ' · A4 sheet' : ''}`;

/** Width of one printed row of labels, margins included. */
export const rowWidthMm = (p: LabelProfile) =>
    p.columns * p.widthMm + (p.columns - 1) * p.gapMm + 2 * p.sideMarginMm;

export const A4 = { widthMm: 210, heightMm: 297 };

/** Rows that fit on one A4 page (sheet paper only). */
export const rowsPerSheet = (p: LabelProfile) =>
    Math.max(1, Math.floor((A4.heightMm - 2 * p.topMarginMm + p.rowGapMm) / (p.heightMm + p.rowGapMm)));

export const LIMITS = {
    widthMm: { min: 10, max: 120 },
    heightMm: { min: 8, max: 150 },
    columns: { min: 1, max: 8 },
    gapMm: { min: 0, max: 20 },
    sideMarginMm: { min: 0, max: 20 },
    rowGapMm: { min: 0, max: 20 },
    topMarginMm: { min: 0, max: 30 },
} as const;

/** Most 4-inch thermal label printers print about 104–108 mm wide. */
export const MAX_ROLL_PRINT_WIDTH_MM = 108;

export interface ProfileValidation {
    errors: string[];
    warnings: string[];
}

const FIELD_NAMES: Record<keyof typeof LIMITS, string> = {
    widthMm: 'Width',
    heightMm: 'Height',
    columns: 'Labels per row',
    gapMm: 'Gap between labels',
    sideMarginMm: 'Side margin',
    rowGapMm: 'Gap between rows',
    topMarginMm: 'Top margin',
};

export const validateProfile = (p: LabelProfile): ProfileValidation => {
    const errors: string[] = [];
    const warnings: string[] = [];

    if (!p.name.trim()) errors.push('Give this size a name.');

    (Object.keys(LIMITS) as (keyof typeof LIMITS)[]).forEach((key) => {
        if ((key === 'rowGapMm' || key === 'topMarginMm') && p.paper !== 'sheet') return;
        const v = p[key];
        const { min, max } = LIMITS[key];
        if (!Number.isFinite(v)) errors.push(`${FIELD_NAMES[key]} must be a number.`);
        else if (v < min || v > max) errors.push(`${FIELD_NAMES[key]} must be between ${min} and ${max}${key === 'columns' ? '' : ' mm'}.`);
    });
    if (Number.isFinite(p.columns) && !Number.isInteger(p.columns)) errors.push('Labels per row must be a whole number.');
    if (errors.length) return { errors, warnings };

    const rowW = rowWidthMm(p);
    if (p.paper === 'sheet') {
        if (rowW > A4.widthMm) errors.push(`One row is ${trimNum(rowW)} mm wide, wider than an A4 sheet (210 mm).`);
        if (p.heightMm + 2 * p.topMarginMm > A4.heightMm) errors.push('The label is taller than an A4 sheet.');
    } else if (rowW > MAX_ROLL_PRINT_WIDTH_MM) {
        warnings.push(`One row is ${trimNum(rowW)} mm wide. Most label printers print up to ${MAX_ROLL_PRINT_WIDTH_MM} mm.`);
    }
    return { errors, warnings };
};

const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/** A clean custom profile with every field set (Firestore rejects undefined values). */
export const sanitizeCustomProfile = (p: Partial<LabelProfile> & { id: string }): LabelProfile => ({
    id: p.id,
    name: (p.name ?? '').trim(),
    widthMm: num(p.widthMm, 50),
    heightMm: num(p.heightMm, 25),
    columns: Math.round(num(p.columns, 1)),
    gapMm: num(p.gapMm, 0),
    sideMarginMm: num(p.sideMarginMm, 0),
    paper: p.paper === 'sheet' ? 'sheet' : 'roll',
    rowGapMm: num(p.rowGapMm, 0),
    topMarginMm: num(p.topMarginMm, 0),
});

export const newCustomProfile = (id: string): LabelProfile => ({
    id,
    name: '',
    widthMm: 50,
    heightMm: 25,
    columns: 2,
    gapMm: 2,
    sideMarginMm: 1,
    paper: 'roll',
    rowGapMm: 0,
    topMarginMm: 0,
});
