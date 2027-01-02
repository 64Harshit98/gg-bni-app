import React, { useState, useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ROUTES } from '../constants/routes.constants';
import type { Item, ItemThumb } from '../constants/models';
import { mergeItemThumbs, photoUploadMetadata, uploadItemThumb } from '../lib/itemPhotoUpload';
import { useAuth, useDatabase } from '../context/auth-context';
import { useCatalogueData } from '../context/CatalogueDataContext';
import { useItemSettings } from '../context/SettingsContext';
import { doc, getDoc, collection, query, where, getDocs, limit } from 'firebase/firestore';
import { db, storage } from '../lib/Firebase';
import { ref, uploadBytesResumable, getDownloadURL } from 'firebase/storage';
import {
    FiSave, FiX, FiPackage, FiCamera, FiUpload, FiTag, FiFileText, FiBox, FiGrid, FiAlertTriangle, FiChevronDown,
} from 'react-icons/fi';
import { Spinner } from '../constants/Spinner';
import imageCompression from 'browser-image-compression';
import ReactCrop, { type Crop, centerCrop, makeAspectCrop } from 'react-image-crop';
import 'react-image-crop/dist/ReactCrop.css';
import ShowWrapper from '../context/ShowWrapper';
import { Permissions, State } from '../enums';
import { Modal } from '../constants/Modal';
import { VariantPicker } from './VariantPicker';
import type { QuantitySlab, AddOnGroup, CustomField, ItemTaxType } from '../constants/models';
import { type PriceTierForm, toPriceTierForm, fromPriceTierForm, emptyPriceTierForm } from '../lib/priceTiers';
import { validateQuantitySlabs, buildAddOnPicks, validateCustomFields, cleanCustomFields, PRESET_CUSTOM_LABELS, canonicalCustomLabel, collectCustomLabels, fieldTypeOf } from '../constants/models';
import { useAddOnTemplates } from '../lib/addOnTemplates';
import { findBarcodeConflict } from '../lib/barcodeConflicts';
import { ItemStockLocations } from './ItemStockLocation';
import SearchableSelect from './SearchableSelect';
import { UnitConversionModal } from './UnitConversionModal';
import { formatCompact } from '../lib/formatNumber';
import { validateUnitConversion, alternateUnitsFor, LOOSE_UNITS, isLooseUnit, roundQty, describeConversion, type UnitConversion } from '../constants/models';
import { isLitePlan, LIVE_LIMIT_MESSAGE } from '../constants/freePlan';
import { liveSlotsLeft } from '../lib/planUsage';

interface ItemEditDrawerProps {
    item: Item | null;
    isOpen: boolean;
    onClose: () => void;
    onSaveSuccess: (updatedItem: Partial<Item>) => void;
    itemGroupRoute?: string;
    /** 'panel' renders the form in place (no overlay or slide-in) — used by the product page builder */
    variant?: 'drawer' | 'panel';
    /** The item as it would look if saved now (unsaved edits included). `fresh` marks the first call after the item loads. */
    onDraftChange?: (draft: Item, fresh: boolean) => void;
    /** Close after a successful save (default true) */
    closeOnSave?: boolean;
    /** Force a theme. If not passed, it is detected from the route (CHOME = catalogue orange) */
    theme?: 'catalogue' | 'pos';
}

// Brand colours: blue in POS, the storefront orange inside the Catalogue app
const THEME_VARS = {
    blue: {
        '--dr-primary': '#155dfc', '--dr-primary-hover': '#1447e6', '--dr-soft': '#e6eeff',
        '--dr-canvas': '#eef2ff', '--dr-sunken': '#f5f7ff', '--dr-line': '#dfe6fb',
    },
    orange: {
        '--dr-primary': '#c2410c', '--dr-primary-hover': '#9a3412', '--dr-soft': '#ffedd5',
        '--dr-canvas': '#fff5ec', '--dr-sunken': '#fff8f2', '--dr-line': '#f6e1d0',
    },
} as const;

const unitMultiplierFor = (unit?: string, packetSize?: unknown) => {
    if (unit === 'box') return 10;
    if (unit === 'doz') return 12;
    if (unit === 'qt') return 100;
    if (unit === 'ton') return 1000;
    if (unit === 'pkt') return parseInt(String(packetSize), 10) || 1;
    return 1;
};

// base price x quantity, rounded to 2 decimals. '' when either value is missing.
const calcTierPrice = (base: string, qty: number): string => {
    const b = parseFloat(base);
    if (!b || !qty || qty <= 0) return '';
    return String(Math.round(b * qty * 100) / 100);
};

type DiscountMode = 'percent' | 'amount';

// Converts a discount typed as % or as ₹ into a percentage of `base`.
// Returns null when the amount cannot be applied (negative, base missing, or more than base).
const discountToPercent = (value: number, mode: DiscountMode, base: number): number | null => {
    if (!value) return 0;
    if (mode === 'percent') return value;
    if (value < 0 || base <= 0 || value > base) return null;
    return Math.round((value / base) * 100 * 10000) / 10000; // 4 decimals
};

// Small % / ₹ switch that sits inside the discount input
const DiscountModeToggle: React.FC<{
    mode: DiscountMode;
    onChange: (m: DiscountMode) => void;
    disabled?: boolean;
}> = ({ mode, onChange, disabled }) => (
    <span
        role="group"
        aria-label="Discount type"
        className="absolute right-1 top-1/2 -translate-y-1/2 inline-flex gap-0.5 rounded-sm border border-(--dr-line) bg-(--dr-sunken) p-0.5"
    >
        {(['percent', 'amount'] as const).map(m => (
            <button
                key={m}
                type="button"
                disabled={disabled}
                aria-pressed={mode === m}
                onClick={() => onChange(m)}
                className={`h-6 w-6 rounded-sm text-xs font-semibold disabled:opacity-45 ${mode === m ? 'bg-white text-(--dr-primary) shadow-[0_1px_2px_rgba(21,48,140,0.1)]' : 'text-[#45556c]'}`}
            >
                {m === 'percent' ? '%' : '₹'}
            </button>
        ))}
    </span>
);

// Brought over the formatImageUrl function from ItemAdd ...

// Brought over the formatImageUrl function from ItemAdd to ensure Drive/Dropbox links work seamlessly
const formatImageUrl = (url: string | null | undefined): string | null => {
    if (!url) return null;
    let cleanUrl = url.trim();

    if (cleanUrl.includes('drive.google.com')) {
        let fileId = null;
        const matchFileD = cleanUrl.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);

        if (matchFileD) {
            fileId = matchFileD[1];
        } else {
            const matchIdParam = cleanUrl.match(/[?&]id=([a-zA-Z0-9_-]+)/);
            if (matchIdParam) fileId = matchIdParam[1];
        }

        if (fileId) {
            return `https://lh3.googleusercontent.com/d/${fileId}`;
        }
    }

    if (cleanUrl.includes('dropbox.com')) {
        return cleanUrl.replace('dl=0', 'raw=1').replace('www.dropbox.com', 'dl.dropboxusercontent.com');
    }

    return cleanUrl;
};

/* ------------------------------------------------------------------ */
/*  UI-only helpers (SELLAR design system: Edit item drawer)           */
/* ------------------------------------------------------------------ */

// Shared control styles — border-control outline, 8px radius, brand-blue focus ring
const INPUT_CLS =
    'flex h-10 w-full min-w-0 rounded-sm border border-[#7a8aa3] bg-white px-3 text-sm text-[#0f172b] ' +
    'placeholder:text-[#5b6b86] focus-visible:outline-none focus-visible:border-(--dr-primary) ' +
    'focus-visible:ring-2 focus-visible:ring-(--dr-primary)/40 disabled:cursor-not-allowed disabled:opacity-45';
const INPUT_WARN_CLS = '!border-[#bb4d00]';
const SMALL_INPUT_CLS =
    'w-full h-9 rounded-sm border border-[#7a8aa3] bg-white px-2 py-1 text-sm text-[#0f172b] outline-none ' +
    'focus:border-(--dr-primary) focus:ring-2 focus:ring-(--dr-primary)/40 disabled:opacity-45';
const LABEL_CLS = 'text-xs font-medium text-[#45556c]';
const SMALL_LABEL_CLS = 'text-[10px] font-medium text-[#5b6b86] block mb-1';
const BTN_SECONDARY =
    'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-sm border border-[#7a8aa3] bg-white ' +
    'px-3 h-8 text-xs font-medium text-[#0f172b] hover:bg-(--dr-sunken) ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--dr-primary) focus-visible:ring-offset-2 ' +
    'disabled:pointer-events-none disabled:opacity-45';

// Small "+ Add ..." button that sits in a card header (same look as Add Item)
const ADD_BTN_CLS =
    'inline-flex h-8 shrink-0 items-center gap-1 rounded-sm px-2.5 text-[13px] font-medium text-(--dr-primary) ' +
    'hover:bg-(--dr-sunken) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--dr-primary) ' +
    'disabled:cursor-not-allowed disabled:opacity-45';

type Tone = 'blue' | 'green' | 'amber' | 'magenta';
const TONE_CLS: Record<Tone, string> = {
    blue: 'bg-(--dr-soft) text-(--dr-primary)',
    green: 'bg-[#e9faef] text-[#008236]',
    amber: 'bg-[#fff3dd] text-[#bb4d00]',
    magenta: 'bg-[#ffe8f8] text-[#c4009a]',
};

type CardKey = 'details' | 'pricing' | 'tiers' | 'slabs' | 'addons' | 'tax' | 'stock' | 'organise' | 'custom';
const DEFAULT_OPEN: Record<CardKey, boolean> = {
    details: true, pricing: true, tiers: false, slabs: false, addons: false,
    tax: false, stock: false, organise: false, custom: false,
};

const SectionCard: React.FC<{
    icon: React.ReactNode;
    tone?: Tone;
    title: string;
    hint?: string;
    children: React.ReactNode;
    /** pass onToggle to make the card collapsible */
    open?: boolean;
    onToggle?: () => void;
    /** amber pill, shown only while collapsed (e.g. "Required") */
    badge?: string;
    /** button shown in the header, e.g. "+ Add option" */
    action?: React.ReactNode;
}> = ({ icon, tone = 'blue', title, hint, children, open = true, onToggle, badge, action }) => {
    const lead = (
        <>
            <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-sm ${TONE_CLS[tone]}`}>{icon}</span>
            <b className="whitespace-nowrap text-[15px] font-semibold text-[#0f172b]">{title}</b>
            {!open && badge && (
                <span className="inline-flex h-5 items-center rounded-full bg-[#fff3dd] px-2 text-[11px] font-semibold text-[#bb4d00]">{badge}</span>
            )}
            {hint && <small className="ml-auto min-w-0 truncate text-xs text-[#5b6b86]">{hint}</small>}
        </>
    );
    return (
        <section className="rounded-sm border border-(--dr-line) bg-white shadow-[0_1px_2px_rgba(21,48,140,0.05),0_2px_6px_rgba(21,48,140,0.06)] overflow-hidden">
            <div className={`flex items-center gap-2 px-4 py-3 ${open ? 'border-b border-(--dr-line)' : ''}`}>
                {onToggle ? (
                    <button
                        type="button"
                        onClick={onToggle}
                        aria-expanded={open}
                        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--dr-primary)"
                    >
                        {lead}
                    </button>
                ) : (
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">{lead}</div>
                )}
                {action}
                {onToggle && (
                    <button
                        type="button"
                        onClick={onToggle}
                        aria-label={`${open ? 'Collapse' : 'Expand'} ${title}`}
                        className="grid h-6 w-6 shrink-0 place-items-center rounded-sm text-[#5b6b86] hover:bg-(--dr-sunken) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--dr-primary)"
                    >
                        <FiChevronDown size={18} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
                    </button>
                )}
            </div>
            {open && <div className="p-4">{children}</div>}
        </section>
    );
};

const FieldWrap: React.FC<{
    label: React.ReactNode;
    htmlFor?: string;
    hint?: string;
    warn?: string;
    className?: string;
    children: React.ReactNode;
}> = ({ label, htmlFor, hint, warn, className = '', children }) => (
    <div className={`grid gap-1 min-w-0 content-start ${className}`}>
        <label htmlFor={htmlFor} className={LABEL_CLS}>{label}</label>
        {children}
        {warn ? (
            <small className="flex items-start gap-1 text-[11px] leading-[15px] font-medium text-[#bb4d00]">
                <FiAlertTriangle size={12} className="mt-px shrink-0" />
                {warn}
            </small>
        ) : hint ? (
            <small className="text-[11px] leading-[15px] text-[#5b6b86]">{hint}</small>
        ) : null}
    </div>
);

// Renders the image, but swaps in `fallback` when there is no src or the image fails to load
// "Broken image" icon: normal image icon with a slash through it
const BrokenImageIcon: React.FC<{ size?: number }> = ({ size = 24 }) => (
    <svg
        viewBox="0 0 24 24"
        width={size}
        height={size}
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
    >
        <rect x="3" y="3" width="18" height="18" rx="2" />
        <circle cx="8.5" cy="8.5" r="1.5" />
        <path d="M21 15l-5-5L5 21" />
        <path d="M3 3l18 18" />
    </svg>
);

// - no src            -> `fallback` (normal placeholder)
// - src fails to load -> `brokenFallback` (falls back to `fallback` if not given)
const SafeImage: React.FC<{
    src: string | null | undefined;
    alt?: string;
    className?: string;
    fallback: React.ReactNode;
    brokenFallback?: React.ReactNode;
}> = ({ src, alt = '', className, fallback, brokenFallback }) => {
    const [failed, setFailed] = useState(false);

    // New URL (user typing / picking another file) -> give it a fresh chance to load
    useEffect(() => { setFailed(false); }, [src]);

    if (!src) return <>{fallback}</>;
    if (failed) return <>{brokenFallback ?? fallback}</>;
    return <img src={src} alt={alt} className={className} onError={() => setFailed(true)} />;
};

const ImagePreview: React.FC<{ imageUrl: string | null; alt: string }> = ({ imageUrl, alt }) => (
    <SafeImage
        src={imageUrl}
        alt={alt}
        className="w-full h-[110px] md:h-44 object-cover block border-r md:border-r-0 md:border-b border-(--dr-line)"
        fallback={
            <div className="w-full h-[110px] md:h-44 bg-(--dr-sunken) flex items-center justify-center text-[#5b6b86] border-r md:border-r-0 md:border-b border-(--dr-line)">
                <FiPackage size={40} />
            </div>
        }
        brokenFallback={
            <div className="w-full h-[110px] md:h-44 bg-(--dr-sunken) flex flex-col items-center justify-center gap-1.5 text-[#5b6b86] border-r md:border-r-0 md:border-b border-(--dr-line)">
                <BrokenImageIcon size={32} />
                <span className="text-[11px] font-medium">Broken image</span>
            </div>
        }
    />
);

const UNIT_OPTIONS = [
    { value: '', label: 'Select Unit' },
    { value: 'pcs', label: 'Pieces (1 pcs)' },
    { value: 'box', label: 'Box (10 pcs)' },
    { value: 'pkt', label: 'Packet (Custom)' },
    { value: 'doz', label: 'Dozen (12 pcs)' },
    { value: 'qt', label: 'Quintal (100 pcs)' },
    { value: 'ton', label: 'Ton (1000 pcs)' },
    { value: 'kg', label: 'Kilograms (1 kg)' },
    { value: 'gm', label: 'Grams (1 gm)' },
    { value: 'ltr', label: 'Litres (1 ltr)' },
    { value: 'ml', label: 'Millilitres (1 ml)' },
    { value: 'mtr', label: 'Metres (1 mtr)' },
    { value: 'cm', label: 'Centimetres (1 cm)' },
];

export const ItemEditDrawer: React.FC<ItemEditDrawerProps> = ({ item, isOpen, onClose, onSaveSuccess, itemGroupRoute = '/item-group', variant = 'drawer', onDraftChange, closeOnSave = true, theme }) => {
    const isPanel = variant === 'panel';
    const { pathname } = useLocation();
    const isCatalogue = theme ? theme === 'catalogue' : pathname.startsWith(ROUTES.CHOME);
    const themeVars = THEME_VARS[isCatalogue ? 'orange' : 'blue'] as React.CSSProperties;
    const navigate = useNavigate();
    const cameraInputRef = useRef<HTMLInputElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null); // Added ref for the standard file input
    const dbOperations = useDatabase();
    const { currentUser } = useAuth();
    const { itemSettings } = useItemSettings();
    const enablePriceTiers = !!itemSettings?.enablePriceTiers;
    const enableQuantitySlabs = !!itemSettings?.enableQuantitySlabs;
    const enableAddOns = !!(itemSettings as any)?.enableAddOns;
    const enableCustomFields = !!(itemSettings as any)?.enableCustomFields;
    const enableItemPoints = !!(itemSettings as any)?.enableItemPoints;
    const { templates: addOnTemplates, loaded: addOnsLoaded } =
        useAddOnTemplates(enableAddOns ? currentUser?.companyId : undefined);
    const [formData, setFormData] = useState<Partial<Item>>({});
    const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
    const [showCategoryDropdown, setShowCategoryDropdown] = useState(false);
    const [isSaving, setIsSaving] = useState(false);
    const [isFetching, setIsFetching] = useState(false);
    const [openCards, setOpenCards] = useState<Record<CardKey, boolean>>(DEFAULT_OPEN);
    const toggleCard = (k: CardKey) => setOpenCards(p => ({ ...p, [k]: !p[k] }));
    const openCard = (k: CardKey) => setOpenCards(p => (p[k] ? p : { ...p, [k]: true }));

    // Desktop shows the stock-locations card in the left column; phones show it inside the Stock card.
    // Only one is mounted at a time so listeners aren't duplicated.
    const [isDesktop, setIsDesktop] = useState(
        () => typeof window !== 'undefined' && window.matchMedia('(min-width: 768px)').matches
    );
    useEffect(() => {
        const mq = window.matchMedia('(min-width: 768px)');
        const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
        mq.addEventListener('change', onChange);
        return () => mq.removeEventListener('change', onChange);
    }, []);

    // After a transfer the item's shop stock changes in Firestore. Pull it into the form,
    // otherwise "Save changes" would overwrite it with the old value.
    const refreshStockAfterTransfer = async () => {
        const cid = item?.companyId || currentUser?.companyId;
        if (!item?.id || !cid) return;
        try {
            const snap = await getDoc(doc(db, 'companies', cid, 'items', item.id));
            if (snap.exists()) {
                setFormData(prev => ({ ...prev, stock: (snap.data() as any).stock ?? 0 }));
            }
        } catch (e) {
            console.error('Failed to refresh stock after transfer', e);
        }
    };

    const [modal, setModal] = useState<{ message: string; type: State } | null>(null);
    const firstInputRef = useRef<HTMLInputElement>(null);
    // Groups/items for the category picker + VariantPicker now come straight
    // from the shared CatalogueDataContext instead of this drawer re-fetching
    // them every time it opens (it's opened from many pages, many times).
    const { items: allItemsForVariants, itemGroups } = useCatalogueData();

    const [imageFile, setImageFile] = useState<File | null>(null);
    const [imagePreview, setImagePreview] = useState<string | null>(null);
    const [uploadProgress, setUploadProgress] = useState<number | null>(null);
    const [additionalImageFiles, setAdditionalImageFiles] = useState<File[]>([]);
    const [additionalImagePreviews, setAdditionalImagePreviews] = useState<string[]>([]);
    const [existingAdditionalUrls, setExistingAdditionalUrls] = useState<string[]>([]);
    const [unitChangeWarning, setUnitChangeWarning] = useState(false);
    const [unitConv, setUnitConv] = useState<UnitConversion | null>(null);
    const [unitConvDirty, setUnitConvDirty] = useState(false); // write the field only if user changed it
    const [showUnitConv, setShowUnitConv] = useState(false);
    // Discounts are always stored as %, these only drive what the input shows
    const [saleDiscMode, setSaleDiscMode] = useState<DiscountMode>('percent');
    const [purDiscMode, setPurDiscMode] = useState<DiscountMode>('percent');
    const [saleDiscAmt, setSaleDiscAmt] = useState('');
    const [purDiscAmt, setPurDiscAmt] = useState('');
    const [variantIds, setVariantIds] = useState<string[]>([]);
    const [priceTiers, setPriceTiers] = useState<PriceTierForm[]>([]);
    const [quantitySlabs, setQuantitySlabs] = useState<QuantitySlab[]>([]);
    const [customFields, setCustomFields] = useState<CustomField[]>([]);
    const addCustomField = () =>
        setCustomFields(prev => [...prev, { id: crypto.randomUUID(), label: '', value: '', type: 'text' }]);
    const removeCustomField = (id: string) =>
        setCustomFields(prev => prev.filter(f => f.id !== id));
    const knownCustom = collectCustomLabels(allItemsForVariants);
    const customLabelSuggestions: string[] = knownCustom.map(l => l.label);

    const updateCustomField = (id: string, key: 'label' | 'value' | 'type', v: string) =>
        setCustomFields(prev => prev.map(f => {
            if (f.id !== id) return f;
            if (key === 'label') {
                const t = fieldTypeOf(canonicalCustomLabel(v, customLabelSuggestions), knownCustom);
                return { ...f, label: v, ...(t !== 'text' ? { type: t } : {}) };
            }
            return { ...f, [key]: v };
        }));

    const addPresetField = (label: string) =>
        setCustomFields(prev =>
            prev.some(f => f.label.trim().toLowerCase() === label.toLowerCase())
                ? prev
                : [...prev, { id: crypto.randomUUID(), label, value: '', type: fieldTypeOf(label, knownCustom) }]
        );
    const unusedPresets = Array.from(new Set([...PRESET_CUSTOM_LABELS, ...customLabelSuggestions]))
        .filter(l => !customFields.some(f => f.label.trim().toLowerCase() === l.toLowerCase()));
    const [addOnGroupIds, setAddOnGroupIds] = useState<string[]>([]);
    // Older items saved their add-ons inside the item; kept working, removable here
    const [legacyAddOnGroups, setLegacyAddOnGroups] = useState<AddOnGroup[]>([]);
    // groupId -> option ids this item shows. Missing key = all options of the group
    const [addOnPick, setAddOnPick] = useState<Record<string, string[]>>({});
    const [addOnOpenId, setAddOnOpenId] = useState<string | null>(null);
    // groupId -> max choices for THIS item. Missing/0 = the group's own limit
    const [addOnLimit, setAddOnLimit] = useState<Record<string, number>>({});
    const toggleAddOnOption = (g: AddOnGroup, optionId: string) =>
        setAddOnPick(prev => {
            const cur = prev[g.id] ?? g.options.map(o => o.id);
            const next = cur.includes(optionId) ? cur.filter(id => id !== optionId) : [...cur, optionId];
            return next.length === 0 ? prev : { ...prev, [g.id]: next }; // at least one option stays checked
        });
    const selectAllAddOnOptions = (g: AddOnGroup) =>
        setAddOnPick(prev => ({ ...prev, [g.id]: g.options.map(o => o.id) }));
    const [showCropModal, setShowCropModal] = useState(false);
    const [rawImageSrc, setRawImageSrc] = useState<string | null>(null);
    const [crop, setCrop] = useState<Crop>();
    const [completedCrop, setCompletedCrop] = useState<Crop | null>(null);
    const imgRef = useRef<HTMLImageElement>(null);
    const pendingRawFile = useRef<File | null>(null);
    // Which item the form currently holds, so drafts are never reported for half-loaded data
    const [loadedItemId, setLoadedItemId] = useState<string | null>(null);
    const freshDraft = useRef(false);
    const onDraftChangeRef = useRef(onDraftChange);
    onDraftChangeRef.current = onDraftChange;

    useEffect(() => {
        const fetchLiveItemData = async () => {
            const resolvedCompanyId = item?.companyId || currentUser?.companyId;
            if (isOpen && item && item.id && resolvedCompanyId) {
                setIsFetching(true);
                setLoadedItemId(null);
                setModal(null);

                try {
                    const itemRef = doc(db, 'companies', resolvedCompanyId, 'items', item.id);
                    const itemSnap = await getDoc(itemRef);

                    let liveData: Partial<Item> = {};

                    if (itemSnap.exists()) {
                        liveData = itemSnap.data() as Partial<Item>;
                    } else {
                        liveData = { ...item };
                    }

                    setFormData({
                        name: liveData.name || '',
                        mrp: liveData.mrp ?? undefined,
                        salesPrice: liveData.salesPrice ?? undefined,
                        stock: liveData.stock ?? (liveData as any).Stock ?? undefined,
                        itemGroupId: liveData.itemGroupId || '',
                        barcode: liveData.barcode || '',
                        hsnSac: liveData.hsnSac || '',
                        tax: liveData.tax ?? undefined,
                        itemTaxType: liveData.itemTaxType ?? null,
                        purchasePrice: liveData.purchasePrice ?? undefined,
                        discount: liveData.discount ?? undefined,
                        purchasediscount: liveData.purchasediscount ?? undefined,
                        isListed: liveData.isListed ?? false,
                        imageUrl: liveData.imageUrl || '',
                        description: liveData.description || '',
                        unit: liveData.unit || 'pcs',
                        packetSize: (liveData as any).packetSize ?? undefined,
                        moq: (liveData as any).moq ?? 1,
                        restockQuantity: (liveData as any).restockQuantity ?? undefined,
                        salePoints: liveData.salePoints ?? undefined,
                    });

                    setSaleDiscMode('percent');
                    setPurDiscMode('percent');
                    setSaleDiscAmt('');
                    setPurDiscAmt('');
                    setUnitConv(liveData.unitConversion ?? null);
                    setUnitConvDirty(false);
                    setShowUnitConv(false);
                    setPriceTiers(((liveData as any).priceTiers || []).map(toPriceTierForm));   // 👈 NEW
                    setQuantitySlabs(liveData.quantitySlabs || []);
                    setCustomFields(((liveData as any).customFields || []).map((f: CustomField) => ({ ...f, id: f.id || crypto.randomUUID() })));
                    setAddOnGroupIds(liveData.addOnGroupIds || []);
                    setLegacyAddOnGroups(liveData.addOnGroups || []);
                    setAddOnPick(Object.fromEntries((liveData.addOnPicks || []).filter(p => p.optionIds).map(p => [p.groupId, p.optionIds as string[]])));
                    setAddOnLimit(Object.fromEntries((liveData.addOnPicks || []).filter(p => Number(p.maxSelect) > 0).map(p => [p.groupId, Number(p.maxSelect)])));
                    setAddOnOpenId(null);

                    // NEW — existing additional photos (imageUrls minus the cover photo)
                    const savedImageUrls: string[] = (liveData as any).imageUrls || [];
                    setExistingAdditionalUrls(savedImageUrls.filter((u: string) => u && u !== liveData.imageUrl));
                    setAdditionalImageFiles([]);
                    setAdditionalImagePreviews([]);

                    const rawVariants: string[] = (liveData as any).variants || [];
                    const visited = new Set<string>([item.id!]);
                    const fullGroupSet = new Set<string>();
                    const queue: string[] = [...rawVariants];

                    allItemsForVariants.forEach((candidate: any) => {
                        const candidateVariants: string[] = candidate.variants || [];
                        if (
                            candidate.id &&
                            candidate.id !== item.id &&
                            candidateVariants.map(String).includes(String(item.id))
                        ) {
                            if (!visited.has(String(candidate.id))) {
                                queue.push(String(candidate.id));
                            }
                        }
                    });

                    if (queue.length > 0) {
                        while (queue.length > 0) {
                            const batch = queue.splice(0, queue.length);
                            await Promise.all(batch.map(async (vid: string) => {
                                if (visited.has(vid)) return;
                                visited.add(vid);

                                try {
                                    const vRef = doc(db, 'companies', resolvedCompanyId, 'items', vid);
                                    const vSnap = await getDoc(vRef);
                                    if (!vSnap.exists()) return;

                                    fullGroupSet.add(vid);

                                    const vVariants: string[] = vSnap.data().variants || [];
                                    vVariants.forEach((id: string) => {
                                        if (!visited.has(id)) queue.push(id);
                                    });

                                    allItemsForVariants.forEach((candidate: any) => {
                                        const candidateVariants: string[] = (candidate.variants || []).map(String);
                                        if (
                                            candidate.id &&
                                            !visited.has(String(candidate.id)) &&
                                            candidateVariants.includes(vid)
                                        ) {
                                            queue.push(String(candidate.id));
                                        }
                                    });
                                } catch (e) {
                                    console.error("Failed to fetch variant doc", vid, e);
                                }
                            }));
                        }
                    }

                    setVariantIds(Array.from(fullGroupSet));
                    setImagePreview(liveData.imageUrl || null);
                    setImageFile(null);
                    setUploadProgress(null);
                    const existingIds: string[] = liveData.itemGroupIds as string[] ||
                        (liveData.itemGroupId ? [liveData.itemGroupId as string] : []);
                    setSelectedCategories(existingIds);
                    setLoadedItemId(item.id);
                    freshDraft.current = true;
                    setTimeout(() => {
                        firstInputRef.current?.focus();
                    }, 100);

                } catch (err) {
                    console.error("Error fetching live item data:", err);
                    setModal({ message: "Failed to load latest item details.", type: State.ERROR });
                } finally {
                    setIsFetching(false);
                }
            } else if (!isOpen) {
                setOpenCards(DEFAULT_OPEN);
                setLoadedItemId(null);
                setFormData({});
                setModal(null);
                setIsSaving(false);
                setImageFile(null);
                setImagePreview(null);
                setUploadProgress(null);
                setUnitChangeWarning(false);
                setUnitConv(null);
                setUnitConvDirty(false);
                setShowUnitConv(false);
                setSelectedCategories([]);
                setShowCategoryDropdown(false);
                setVariantIds([]);
                setPriceTiers([]);
                setQuantitySlabs([]);
                setCustomFields([]);
                setAddOnGroupIds([]);
                setLegacyAddOnGroups([]);
                setAddOnPick({});
                setAddOnLimit({});
                setAddOnOpenId(null);
                setAdditionalImageFiles([]);
                setAdditionalImagePreviews([]);
                setExistingAdditionalUrls([]);
            }
        };

        fetchLiveItemData();
    }, [isOpen, item]);

    const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
        const { name, value, type } = e.target;
        const isCheckbox = type === 'checkbox';
        const checked = (e.target as HTMLInputElement).checked;

        const isNumericField = ['stock', 'tax', 'packetSize', 'moq', 'restockQuantity', 'salePoints'].includes(name);

        setFormData(prev => ({
            ...prev,
            [name]: isCheckbox
                ? checked
                : (value === '' && isNumericField ? '' : (isNumericField ? parseFloat(value) : value))
        }));
    };

    // Base used to turn a ₹ discount into %: sale price (or MRP if blank) / purchase price (or MRP if blank)
    const saleDiscBase = Number(formData.salesPrice || 0) || Number(formData.mrp || 0);
    const purDiscBase = Number(formData.purchasePrice || 0) || Number(formData.mrp || 0);

    // Going to ₹ shows the current % as an amount. Going back to % needs nothing: formData already holds the % (kept in sync below).
    const switchSaleDiscMode = (m: DiscountMode) => {
        if (m === saleDiscMode) return;
        if (m === 'amount') {
            const pct = Number(formData.discount || 0);
            setSaleDiscAmt(pct > 0 && saleDiscBase > 0 ? String(Math.round(saleDiscBase * pct) / 100) : '');
        }
        setSaleDiscMode(m);
    };
    const switchPurDiscMode = (m: DiscountMode) => {
        if (m === purDiscMode) return;
        if (m === 'amount') {
            const pct = Number(formData.purchasediscount || 0);
            setPurDiscAmt(pct > 0 && purDiscBase > 0 ? String(Math.round(purDiscBase * pct) / 100) : '');
        }
        setPurDiscMode(m);
    };

    // While in ₹ mode keep formData's % in step with the amount (and with price changes),
    // so the summary card, draft preview and save all keep reading a plain %.
    useEffect(() => {
        if (saleDiscMode !== 'amount') return;
        const pct = discountToPercent(Number(saleDiscAmt) || 0, 'amount', saleDiscBase);
        if (pct !== null) setFormData(prev => ({ ...prev, discount: pct }));
    }, [saleDiscMode, saleDiscAmt, saleDiscBase]);
    useEffect(() => {
        if (purDiscMode !== 'amount') return;
        const pct = discountToPercent(Number(purDiscAmt) || 0, 'amount', purDiscBase);
        if (pct !== null) setFormData(prev => ({ ...prev, purchasediscount: pct }));
    }, [purDiscMode, purDiscAmt, purDiscBase]);

    const addPriceTier = () => {
        setPriceTiers(prev => [...prev, emptyPriceTierForm()]);
    };

    const updatePriceTier = (id: string, field: keyof PriceTierForm, value: string) => {
        setPriceTiers(prev =>
            prev.map(t => {
                if (t.id !== id) return t;
                const updated: any = { ...t, [field]: value };

                // Quantity changed -> auto-fill price fields that are empty
                // or still hold the previous auto-calculated value (not manually edited)
                if (field === 'quantity') {
                    const oldQty = parseFloat(String(t.quantity)) || 0;
                    const newQty = parseFloat(value) || 0;
                    const sync = (cur: any, base: string, key: string) => {
                        const curStr = String(cur ?? '');
                        return curStr === '' || curStr === calcTierPrice(base, oldQty)
                            ? calcTierPrice(base, newQty)
                            : (t as any)[key];
                    };
                    updated.mrp = sync(t.mrp, String(formData.mrp ?? ''), 'mrp');
                    updated.salesPrice = sync(t.salesPrice, String(formData.salesPrice ?? ''), 'salesPrice');
                    updated.purchasePrice = sync(t.purchasePrice, String(formData.purchasePrice ?? ''), 'purchasePrice');
                }
                return updated;
            })
        );
    };

    const removePriceTier = (id: string) => {
        setPriceTiers(prev => prev.filter(t => t.id !== id));
    };

    // Keep untouched tier prices in sync when the base prices change
    const prevBaseRef = useRef({
        mrp: String(formData.mrp ?? ''),
        sale: String(formData.salesPrice ?? ''),
        purchase: String(formData.purchasePrice ?? ''),
    });
    useEffect(() => {
        const cur = {
            mrp: String(formData.mrp ?? ''),
            sale: String(formData.salesPrice ?? ''),
            purchase: String(formData.purchasePrice ?? ''),
        };
        const old = prevBaseRef.current;
        prevBaseRef.current = cur;
        if (old.mrp === cur.mrp && old.sale === cur.sale && old.purchase === cur.purchase) return;

        // Item abhi load ho raha hai (form fill ho raha) -> tiers ko mat chhedo
        if (loadedItemId === null || loadedItemId !== item?.id) return;

        setPriceTiers(prev =>
            prev.map(t => {
                const qty = parseFloat(String(t.quantity)) || 0;
                if (!qty) return t;
                const sync = (curVal: any, oldBase: string, newBase: string) => {
                    const curStr = String(curVal ?? '');
                    return curStr === '' || curStr === calcTierPrice(oldBase, qty)
                        ? calcTierPrice(newBase, qty)
                        : curVal;
                };
                return {
                    ...t,
                    mrp: sync(t.mrp, old.mrp, cur.mrp),
                    salesPrice: sync(t.salesPrice, old.sale, cur.sale),
                    purchasePrice: sync(t.purchasePrice, old.purchase, cur.purchase),
                };
            })
        );
    }, [formData.mrp, formData.salesPrice, formData.purchasePrice]);

    const addQuantitySlab = () => {
        setQuantitySlabs(prev => {
            const last = prev[prev.length - 1];
            const nextMin = prev.length === 0 ? 1 : (last.maxQty !== null ? last.maxQty + 1 : last.minQty + 1);
            return [...prev, { id: crypto.randomUUID(), minQty: nextMin, maxQty: null, salesPrice: 0 }];
        });
    };

    const updateQuantitySlab = (id: string, field: 'minQty' | 'maxQty' | 'salesPrice', raw: string) => {
        setQuantitySlabs(prev =>
            prev.map(s => {
                if (s.id !== id) return s;
                if (field === 'maxQty') return { ...s, maxQty: raw === '' ? null : (parseInt(raw, 10) || 0) };
                if (field === 'minQty') return { ...s, minQty: parseInt(raw, 10) || 0 };
                return { ...s, salesPrice: parseFloat(raw) || 0 };
            })
        );
    };

    const removeQuantitySlab = (id: string) => {
        setQuantitySlabs(prev => prev.filter(s => s.id !== id));
    };

    const getCroppedBlob = (image: HTMLImageElement, crop: Crop): Promise<Blob> => {
        const canvas = document.createElement('canvas');
        const scaleX = image.naturalWidth / image.width;
        const scaleY = image.naturalHeight / image.height;
        canvas.width = crop.width;
        canvas.height = crop.height;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(
            image,
            crop.x * scaleX, crop.y * scaleY,
            crop.width * scaleX, crop.height * scaleY,
            0, 0,
            crop.width, crop.height
        );
        return new Promise((resolve, reject) => {
            canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Canvas is empty')), 'image/jpeg', 0.95);
        });
    };

    const applyCompression = async (file: File) => {
        setModal(null);
        setUploadProgress(null);
        const options = { maxSizeMB: 0.05, maxWidthOrHeight: 1920, useWebWorker: true };
        try {
            const compressedFile = await imageCompression(file, options);
            const newFile = new File([compressedFile], compressedFile.name || file.name, { type: compressedFile.type });
            setImageFile(newFile);
            if (imagePreview && imagePreview.startsWith('blob:')) URL.revokeObjectURL(imagePreview);
            setImagePreview(URL.createObjectURL(newFile));
        } catch (error) {
            console.error("Image compression failed:", error);
            setModal({ message: "Image compression failed. Please try a different file.", type: State.ERROR });
        }
    };
    const handleAdditionalFilesChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(e.target.files || []);
        if (!files.length) return;
        try {
            const options = { maxSizeMB: 0.5, maxWidthOrHeight: 1024, useWebWorker: true };
            const compressed = await Promise.all(files.map(f => imageCompression(f, options)));
            setAdditionalImageFiles(prev => [...prev, ...compressed]);
            setAdditionalImagePreviews(prev => [...prev, ...compressed.map(f => URL.createObjectURL(f))]);
        } catch {
            setModal({ message: 'Failed to process one or more images.', type: State.ERROR });
        } finally {
            if (e.target) e.target.value = '';
        }
    };

    const removeNewAdditionalImage = (idx: number) => {
        setAdditionalImageFiles(prev => prev.filter((_, i) => i !== idx));
        setAdditionalImagePreviews(prev => prev.filter((_, i) => i !== idx));
    };

    const removeExistingAdditionalImage = (url: string) => {
        setExistingAdditionalUrls(prev => prev.filter(u => u !== url));
    };

    const handleImageLoaded = (e: React.SyntheticEvent<HTMLImageElement>) => {
        const { width, height } = e.currentTarget;
        const centeredCrop = centerCrop(
            makeAspectCrop({ unit: '%', width: 80 }, 1, width, height),
            width, height
        );
        setCrop(centeredCrop);
    };

    const handleCropConfirm = async () => {
        if (!imgRef.current || !completedCrop || completedCrop.width === 0 || completedCrop.height === 0) {
            if (pendingRawFile.current) await applyCompression(pendingRawFile.current);
            setShowCropModal(false);
            return;
        }
        try {
            const croppedBlob = await getCroppedBlob(imgRef.current, completedCrop);
            const croppedFile = new File([croppedBlob], pendingRawFile.current?.name || 'cropped.jpg', { type: 'image/jpeg' });
            await applyCompression(croppedFile);
        } catch {
            setModal({ message: 'Failed to crop image.', type: State.ERROR });
        } finally {
            setShowCropModal(false);
        }
    };

    const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const objectUrl = URL.createObjectURL(file);
        pendingRawFile.current = file;
        setRawImageSrc(objectUrl);
        setCrop(undefined);
        setCompletedCrop(null);
        setShowCropModal(true);
    };

    const handleSave = async () => {
        const companyId = item?.companyId || currentUser?.companyId;

        if (!item || !item.id || !dbOperations || !companyId) {
            setModal({ message: "Cannot save: Missing item, item ID, or company ID.", type: State.ERROR });
            setIsSaving(false);
            return;
        }

        const currentMRP = Number(formData.mrp || 0);
        const currentSalesPrice = Number(formData.salesPrice || 0);

        if (currentMRP === 0 && currentSalesPrice === 0) {
            setModal({ message: "Both MRP and Sales Price cannot be 0. Please enter at least one.", type: State.ERROR });
            setIsSaving(false);
            return;
        }

        if (formData.unit === 'pkt' && (!formData.packetSize || Number(formData.packetSize) <= 0)) {
            setModal({ message: "Please enter a valid quantity for the Packet.", type: State.ERROR });
            return;
        }

        const unitConvError = unitConv ? validateUnitConversion(String(formData.unit || ''), unitConv) : null;
        if (unitConvError) {
            setModal({ message: unitConvError, type: State.ERROR });
            return;
        }

        if ((itemSettings as any)?.requireRestockQuantity &&
            (formData.restockQuantity === undefined || String(formData.restockQuantity).trim() === '')) {
            openCard('stock');
            setModal({ message: 'Restock Level is required.', type: State.ERROR });
            return;
        }

        // Free plan: at most 25 live products (checked only when going live)
        if (formData.isListed === true && item.isListed !== true && isLitePlan(currentUser?.plan)) {
            const slots = await liveSlotsLeft(db, companyId, currentUser?.plan).catch(() => Infinity);
            if (slots <= 0) {
                setModal({ message: LIVE_LIMIT_MESSAGE, type: State.ERROR });
                setIsSaving(false);
                return;
            }
        }

        // 👇 NEW — same validation jaisi ItemAdd.tsx mein hai
        // Completely empty options (added but never filled) are ignored, same as Add Item
        const isTierEmpty = (t: PriceTierForm) =>
            !String(t.label ?? '').trim() &&
            !String(t.quantity ?? '').trim() &&
            !String(t.mrp ?? '').trim() &&
            !String(t.salesPrice ?? '').trim() &&
            !String(t.purchasePrice ?? '').trim() &&
            !String(t.barcode ?? '').trim();
        const activeTiers = enablePriceTiers
            ? priceTiers.filter(t => !isTierEmpty(t)).map(fromPriceTierForm)
            : [];
        for (const tier of activeTiers) {
            if (!tier.label.trim()) {
                openCard('tiers');
                setModal({ message: 'Every pricing option needs a label (e.g. "Box of 10").', type: State.ERROR });
                return;
            }
            if (!tier.quantity || tier.quantity <= 0) {
                openCard('tiers');
                setModal({ message: `Pricing option "${tier.label}" needs a valid quantity.`, type: State.ERROR });
                return;
            }
            if (tier.mrp === 0 && tier.salesPrice === 0) {
                openCard('tiers');
                setModal({ message: `Pricing option "${tier.label}" needs either MRP or Sales Price.`, type: State.ERROR });
                return;
            }
        }
        const allTierBarcodes = activeTiers.map(t => t.barcode?.trim()).filter(Boolean);
        if (new Set(allTierBarcodes).size !== allTierBarcodes.length) {
            openCard('tiers');
            setModal({ message: 'Two pricing options cannot share the same barcode.', type: State.ERROR });
            return;
        }
        if (allTierBarcodes.includes(String(formData.barcode || '').trim())) {
            openCard('tiers');
            setModal({ message: 'A pricing option barcode cannot be the same as the item barcode.', type: State.ERROR });
            return;
        }

        const activeSlabs = enableQuantitySlabs ? quantitySlabs : [];
        if (activeSlabs.length > 0 && activeTiers.length > 0) {
            openCard('slabs'); openCard('tiers');
            setModal({ message: 'Use either Pricing Options or Quantity Pricing, not both.', type: State.ERROR });
            return;
        }
        const slabError = validateQuantitySlabs(activeSlabs, currentMRP);
        if (slabError) {
            openCard('slabs');
            setModal({ message: slabError, type: State.ERROR });
            return;
        }
        const customError = enableCustomFields ? validateCustomFields(customFields) : null;
        if (customError) {
            openCard('custom');
            setModal({ message: customError, type: State.ERROR });
            return;
        }

        // Discount is stored as %. In ₹ mode, convert against the final prices.
        const finalSaleDiscount = discountToPercent(
            saleDiscMode === 'amount' ? Number(saleDiscAmt) || 0 : Number(formData.discount || 0),
            saleDiscMode, saleDiscBase
        );
        if (finalSaleDiscount === null) {
            setModal({ message: 'Sale discount amount must be more than 0 and not more than the sales price.', type: State.ERROR });
            return;
        }
        const finalPurchaseDiscount = discountToPercent(
            purDiscMode === 'amount' ? Number(purDiscAmt) || 0 : Number(formData.purchasediscount || 0),
            purDiscMode, purDiscBase
        );
        if (finalPurchaseDiscount === null) {
            setModal({ message: 'Purchase discount amount must be more than 0 and not more than the purchase price.', type: State.ERROR });
            return;
        }

        const newBarcode = String(formData.barcode || '').trim();
        const oldBarcode = String((item as any).barcode || '').trim();

        if (!newBarcode) {
            setModal({ message: "Barcode is required and cannot be empty.", type: State.ERROR });
            return;
        }

        // Main + pricing-option barcodes must not clash with any OTHER item's main or pricing-option barcode
        const barcodeConflict = findBarcodeConflict(
            allItemsForVariants,
            item.id,
            [
                { barcode: newBarcode },
                ...activeTiers.map(t => ({ label: t.label, barcode: t.barcode || '' })),
            ],
            [oldBarcode, ...((item as any).priceTiers ?? []).map((t: any) => String(t.barcode || '').trim())]
        );
        if (barcodeConflict) {
            setModal({ message: barcodeConflict, type: State.ERROR });
            return;
        }

        setIsSaving(true);
        setModal(null);
        setUploadProgress(null);

        try {
            // --- DUPLICATE BARCODE CHECK ---
            // Only check if the barcode was actually changed, to avoid unnecessary reads
            if (newBarcode !== oldBarcode) {
                const itemsRef = collection(db, 'companies', companyId, 'items');
                const dupQuery = query(itemsRef, where('barcode', '==', newBarcode), limit(1));
                const dupSnapshot = await getDocs(dupQuery);

                if (!dupSnapshot.empty) {
                    const existingDoc = dupSnapshot.docs[0];
                    const existingData = existingDoc.data();
                    const isSameItem = existingDoc.id === item.id;
                    const isDeleted = existingData.isDeleted || existingData.deleted;

                    if (!isSameItem && !isDeleted) {
                        setModal({ message: `Barcode ${newBarcode} already exists on another item.`, type: State.ERROR });
                        setIsSaving(false);
                        return;
                    }
                }
            }

            // Apply formatting logic in case user pasted a raw Drive/Dropbox link
            let newImageUrl = formData.imageUrl ? formatImageUrl(formData.imageUrl) : null;
            // Thumbnails of photos uploaded in this save (see src/lib/itemPhotoUpload.ts)
            const newThumbs: ItemThumb[] = [];

            if (imageFile) {
                if (!storage) throw new Error("Firebase Storage is not initialized.");

                const storagePath = `companies/${companyId}/items/${item.id}/${Date.now()}_${imageFile.name}`;
                const storageRef = ref(storage, storagePath);
                const thumbUpload = uploadItemThumb(storage, storagePath, imageFile);
                const uploadTask = uploadBytesResumable(storageRef, imageFile, photoUploadMetadata(imageFile));

                await new Promise<void>((resolve, reject) => {
                    uploadTask.on(
                        'state_changed',
                        (snapshot) => {
                            const progress = (snapshot.bytesTransferred / snapshot.totalBytes) * 100;
                            setUploadProgress(progress);
                        },
                        (error) => {
                            console.error("Upload failed:", error);
                            setModal({ message: "Image upload failed. Please check network and security rules.", type: State.ERROR });
                            reject(new Error("Image upload failed. Please check network and security rules."));
                        },
                        async () => {
                            newImageUrl = await getDownloadURL(uploadTask.snapshot.ref);
                            setUploadProgress(null);
                            resolve();
                        }
                    );
                });
                const thumbUrl = await thumbUpload;
                if (thumbUrl && newImageUrl) newThumbs.push({ src: newImageUrl, thumb: thumbUrl });
            }

            // NEW — upload any newly added additional photos
            const newlyUploadedAdditionalUrls: string[] = [];
            for (const file of additionalImageFiles) {
                const extraPath = `companies/${companyId}/items/${item.id}/extra_${Date.now()}_${Math.random().toString(36).slice(2)}`;
                const extraRef = ref(storage, extraPath);
                const thumbUpload = uploadItemThumb(storage, extraPath, file);
                let extraUrl = '';
                await new Promise<void>((resolve, reject) => {
                    const task = uploadBytesResumable(extraRef, file, photoUploadMetadata(file));
                    task.on('state_changed', undefined, reject, async () => {
                        extraUrl = await getDownloadURL(task.snapshot.ref);
                        newlyUploadedAdditionalUrls.push(extraUrl);
                        resolve();
                    });
                });
                const thumbUrl = await thumbUpload;
                if (thumbUrl && extraUrl) newThumbs.push({ src: extraUrl, thumb: thumbUrl });
            }

            const finalImageUrls = [newImageUrl, ...existingAdditionalUrls, ...newlyUploadedAdditionalUrls].filter((u): u is string => Boolean(u));
            const previousThumbs = (item as { thumbs?: ItemThumb[] }).thumbs;

            const currentMultiplier = unitMultiplierFor(formData.unit, formData.packetSize);

            const dataToUpdate: any = {
                name: String(formData.name || ''),
                mrp: Number(formData.mrp || 0),
                salesPrice: Number(formData.salesPrice || 0),
                purchasePrice: Number(formData.purchasePrice || 0),
                purchasediscount: finalPurchaseDiscount,
                stock: isLooseUnit(formData.unit)
                    ? roundQty(Number(formData.stock ?? (formData as any).Stock ?? 0))
                    : Number(formData.stock ?? (formData as any).Stock ?? 0),
                tax: Number(formData.tax || 0),
                taxRate: Number(formData.tax || 0),
                itemTaxType: formData.itemTaxType ?? null,
                hsnSac: String(formData.hsnSac || ''),
                discount: finalSaleDiscount,
                itemGroupId: selectedCategories[0] || '',
                itemGroupIds: selectedCategories,
                barcode: String(formData.barcode || ''),
                isListed: formData.isListed ?? false,
                imageUrl: newImageUrl,
                imageUrls: finalImageUrls,
                // Untouched when there is nothing to add and the item had none (don't write an empty field everywhere)
                ...(newThumbs.length || previousThumbs ? { thumbs: mergeItemThumbs(previousThumbs, newThumbs, finalImageUrls) } : {}),
                description: String(formData.description || ''),
                unit: String(formData.unit || ''),
                unitMultiplier: currentMultiplier,
                packetSize: formData.unit === 'pkt' ? parseInt(String(formData.packetSize), 10) : null,
                // Only touched when the user changed it; untouched items never get this field
                ...(unitConvDirty ? { unitConversion: unitConv } : {}),
                moq: Number(formData.moq || 1),
                restockQuantity: Number(formData.restockQuantity || 0),
                variants: variantIds,
                // When feature is disabled, don't touch existing tiers saved on the item
                ...(enablePriceTiers ? { priceTiers: activeTiers } : {}),
                // Same rule as tiers: if feature is disabled, don't touch existing slabs on the item
                ...(enableQuantitySlabs
                    ? { quantitySlabs: [...activeSlabs].sort((a, b) => a.minQty - b.minQty) }
                    : {}),
                ...(enableAddOns ? {
                    addOnGroupIds,
                    addOnPicks: buildAddOnPicks(addOnGroupIds, addOnPick, addOnLimit, addOnTemplates),
                    addOnGroups: legacyAddOnGroups,
                } : {}),
                // Same rule as tiers/slabs: if the feature is off, existing custom fields are not touched
                ...(enableCustomFields ? { customFields: cleanCustomFields(customFields) } : {}),
                // Same rule as tiers/slabs: if the feature is off, existing points are not touched
                ...(enableItemPoints ? { salePoints: Math.max(0, Math.floor(Number(formData.salePoints || 0))) } : {}),
            };

            await dbOperations.updateItem(item.id, dataToUpdate);

            const previousVariantIds: string[] = (item as any).variants || [];
            const allVariantIds = Array.from(new Set([...variantIds, ...previousVariantIds]));
            const fullGroup = Array.from(new Set([item.id, ...variantIds]));

            for (const variantId of allVariantIds) {
                if (variantId === item.id) continue;

                const variantRef = doc(db, 'companies', companyId, 'items', variantId);
                const variantSnap = await getDoc(variantRef);
                if (!variantSnap.exists()) continue;

                const variantData = variantSnap.data();
                const existingVariants: string[] = variantData.variants || [];

                let updatedVariants: string[];

                if (variantIds.includes(variantId)) {
                    const groupForThisVariant = fullGroup.filter(id => id !== variantId);
                    updatedVariants = groupForThisVariant;
                } else {
                    updatedVariants = existingVariants.filter(id => !fullGroup.includes(id));
                }

                await dbOperations.updateItem(variantId, { variants: updatedVariants });
            }
            const dataForLocalState: Partial<Item> = {
                ...dataToUpdate,
                companyId: companyId,
                updatedAt: undefined
            };

            onSaveSuccess(dataForLocalState);
            if (closeOnSave) onClose();

        } catch (err: any) {
            console.error("Failed to save item:", err);
            setModal({ message: err.message || "Failed to save changes. Please try again.", type: State.ERROR });
        } finally {
            setIsSaving(false);
        }
    };

    // Live draft for the product page builder's preview (same field mapping as handleSave)
    useEffect(() => {
        if (!onDraftChangeRef.current || !item?.id || loadedItemId !== item.id) return;
        const fresh = freshDraft.current;
        freshDraft.current = false;
        onDraftChangeRef.current({
            ...item,
            name: String(formData.name || ''),
            mrp: Number(formData.mrp || 0),
            salesPrice: Number(formData.salesPrice || 0),
            discount: Number(formData.discount || 0),
            stock: Number(formData.stock ?? 0),
            hsnSac: String(formData.hsnSac || ''),
            description: String(formData.description || ''),
            unit: String(formData.unit || ''),
            unitMultiplier: unitMultiplierFor(formData.unit, formData.packetSize),
            packetSize: formData.unit === 'pkt' ? parseInt(String(formData.packetSize), 10) || undefined : undefined,
            moq: Number(formData.moq || 1),
            isListed: formData.isListed ?? false,
            itemGroupId: selectedCategories[0] || '',
            itemGroupIds: selectedCategories,
            imageUrl: imagePreview || '',
            imageUrls: [imagePreview, ...existingAdditionalUrls, ...additionalImagePreviews].filter((u): u is string => Boolean(u)),
            variants: variantIds,
            ...(enablePriceTiers ? { priceTiers: priceTiers.map(fromPriceTierForm) } : {}),
            ...(enableQuantitySlabs ? { quantitySlabs } : {}),
        }, fresh);
    }, [item, loadedItemId, formData, selectedCategories, imagePreview, existingAdditionalUrls, additionalImagePreviews, variantIds, priceTiers, quantitySlabs, enablePriceTiers, enableQuantitySlabs]);

    /* ---------------- UI-only derived values (display only) ---------------- */

    // Drawer now slides in from the right (was a bottom sheet)
    // Phones: bottom sheet that slides up. md+: drawer from the right.
    const drawerClasses = isOpen
        ? 'translate-y-0 md:translate-x-0 opacity-100'
        : 'translate-y-full md:translate-y-0 md:translate-x-full opacity-0 pointer-events-none';
    const overlayClasses = isOpen
        ? 'opacity-100 bg-[#020618]/50'
        : 'opacity-0 bg-transparent pointer-events-none';

    const getUnitLabel = () => {
        if (formData.unit === 'box') return '10 pcs';
        if (formData.unit === 'doz') return '12 pcs';
        if (formData.unit === 'qt') return '100 pcs';
        if (formData.unit === 'ton') return '1000 pcs';
        if (formData.unit === 'pkt') return `${formData.packetSize || 1} pcs`;
        if (formData.unit && LOOSE_UNITS.includes(formData.unit)) return `1 ${formData.unit}`;
        return '1 pcs';
    };

    // Unit shown next to stock quantities. Falls back to 'pcs' when no unit is selected.
    const stockUnit = formData.unit || 'pcs';

    const fmtINR = (n: number) =>
        `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    // Normal amounts stay full (₹4,000.00); only amounts of 1 Cr and above get compacted
    const fmtINRCompact = (n: number) =>
        Math.abs(n) >= 1e7 ? `${n < 0 ? '-' : ''}₹${formatCompact(Math.abs(n))}` : fmtINR(n);
    // Quantities compact from 1 Lakh
    const fmtQty = (n: number) => formatCompact(n, { from: 1e5 });

    const uiMrp = Number(formData.mrp || 0);
    const uiSales = Number(formData.salesPrice || 0);
    const uiPurchase = Number(formData.purchasePrice || 0);
    const uiDiscount = Number(formData.discount || 0);
    const uiStock = Number(formData.stock ?? 0);
    // If Sale price is empty/0, the item sells at MRP
    const uiBase = uiSales > 0 ? uiSales : uiMrp;
    const uiDiscountAmt = (uiBase * uiDiscount) / 100;
    const uiCustomerPays = uiBase - uiDiscountAmt;
    // Profit only makes sense when BOTH an effective price and purchase price are entered
    const uiProfit = uiBase > 0 && uiPurchase > 0 ? uiCustomerPays - uiPurchase : null;
    const GST_SLABS = [0, 0.25, 3, 5, 12, 18, 28];

    const mrpWarn = uiMrp > 0 && uiSales > uiMrp ? 'Sale price is above MRP — check the printed MRP' : uiMrp === 0 && uiSales > 0 ? 'Below sale price — enter the printed MRP' : '';
    const purchaseWarn = uiPurchase === 0 ? 'Add cost to see profit' : '';
    const taxWarn = formData.tax !== undefined && formData.tax !== ('' as any) && Number.isFinite(Number(formData.tax)) && !GST_SLABS.includes(Number(formData.tax))
        ? `${formData.tax}% isn’t a GST slab` : '';
    const stockWarn = uiStock < 0 ? `${Math.abs(uiStock)} more sold than in stock` : '';

    const uiIssueNames = [
        mrpWarn && 'MRP',
        purchaseWarn && 'purchase price',
        taxWarn && 'GST rate',
        stockWarn && 'stock',
    ].filter(Boolean) as string[];
    const uiIssueCount = uiIssueNames.length;

    return (
        <div
            className={isPanel ? 'h-full w-full' : `fixed inset-0 z-1000 flex justify-end items-end md:items-stretch transition-opacity duration-300 ease-in-out ${overlayClasses}`}
            style={themeVars}
            onClick={isPanel ? undefined : onClose}
        >
            <div
                className={isPanel
                    ? 'relative bg-(--dr-canvas) w-full h-full flex flex-col'
                    : `relative bg-(--dr-canvas) shadow-[0_10px_28px_rgba(21,48,140,0.14),0_2px_6px_rgba(21,48,140,0.08)] w-full max-w-[780px] h-[92dvh] md:h-full overflow-hidden rounded-t-sm md:rounded-none flex flex-col transform transition-all duration-300 ease-in-out ${drawerClasses}`}
                onClick={(e) => e.stopPropagation()}
                role="dialog"
                aria-label="Edit item"
            >
                {/* CROP MODAL */}
                {showCropModal && rawImageSrc && (
                    <div className="absolute inset-0 z-50 flex items-center justify-center bg-[#020618]/70 px-4">
                        <div className="bg-white rounded-sm shadow-[0_10px_28px_rgba(21,48,140,0.14)] w-full max-w-md p-4 flex flex-col gap-3">
                            <h3 className="text-base font-semibold text-[#0f172b]">Crop Image</h3>
                            <p className="text-xs text-[#45556c]">Drag to select crop area. Tap <strong>Use Full Image</strong> to skip.</p>
                            <div className="flex justify-center overflow-hidden" style={{ maxHeight: 'calc(80vh - 180px)' }}>
                                <ReactCrop
                                    crop={crop}
                                    onChange={(c) => setCrop(c)}
                                    onComplete={(c) => setCompletedCrop(c)}
                                    aspect={undefined}
                                >
                                    <img
                                        ref={imgRef}
                                        src={rawImageSrc}
                                        alt="Crop preview"
                                        onLoad={handleImageLoaded}
                                        className="max-w-full object-contain"
                                        style={{ maxHeight: 'calc(80vh - 180px)', maxWidth: '100%', width: '100%' }}
                                    />
                                </ReactCrop>
                            </div>
                            <div className="flex justify-end gap-2 mt-1">
                                <button
                                    onClick={() => {
                                        setShowCropModal(false);
                                        pendingRawFile.current = null;
                                        if (cameraInputRef.current) cameraInputRef.current.value = '';
                                        if (fileInputRef.current) fileInputRef.current.value = '';
                                    }}
                                    className="px-3 h-9 text-xs font-medium text-[#45556c] rounded-sm hover:bg-(--dr-sunken)"
                                >
                                    Cancel
                                </button>
                                <button
                                    onClick={async () => { if (pendingRawFile.current) await applyCompression(pendingRawFile.current); setShowCropModal(false); }}
                                    className="px-3 h-9 text-xs font-medium text-[#0f172b] bg-white border border-[#7a8aa3] rounded-sm hover:bg-(--dr-sunken)"
                                >
                                    Use Full Image
                                </button>
                                <button
                                    onClick={handleCropConfirm}
                                    className="px-4 h-9 text-xs font-medium text-white bg-(--dr-primary) rounded-sm hover:bg-(--dr-primary-hover)"
                                >
                                    Crop & Use
                                </button>
                            </div>
                        </div>
                    </div>
                )}

                {showUnitConv && (
                    <UnitConversionModal
                        baseUnit={String(formData.unit || '')}
                        value={unitConv}
                        theme={isCatalogue ? 'orange' : 'blue'}
                        onSave={(c) => { setUnitConv(c); setUnitConvDirty(true); setShowUnitConv(false); }}
                        onClose={() => setShowUnitConv(false)}
                    />
                )}

                {/* grab handle (phone bottom sheet) */}
                {!isPanel && <div className="md:hidden shrink-0 bg-white pt-2"><div className="mx-auto h-1 w-10 rounded-sm bg-[#7a8aa3]/40" /></div>}

                {/* ---------- HEADER ---------- */}
                <div className={`flex items-center gap-3 md:gap-3.5 px-3 md:px-5 pb-3 md:py-4 ${isPanel ? 'pt-[max(12px,env(safe-area-inset-top))]' : 'pt-2'} md:pt-4 bg-white border-b border-(--dr-line)`}>
                    <div className="hidden md:grid h-[52px] w-[52px] shrink-0 place-items-center overflow-hidden rounded-[10px] bg-(--dr-sunken) text-[#5b6b86]">
                        <SafeImage
                            src={imagePreview}
                            className="h-full w-full object-cover"
                            fallback={<FiPackage size={22} />}
                            brokenFallback={<BrokenImageIcon size={22} />}
                        />
                    </div>
                    <div className="min-w-0 flex-1 order-2 md:order-none">
                        {/* Mobile title: "Edit item" + item name caption */}
                        <h2 className="md:hidden text-base font-semibold leading-5 text-[#0f172b]">Edit item</h2>
                        <div className="md:hidden truncate text-xs text-[#5b6b86]">{item?.name || 'Item details'}</div>
                        {/* Desktop title */}
                        <div className="hidden md:block text-xs text-[#5b6b86]">Edit item</div>
                        <h2 className="hidden md:block truncate text-lg font-semibold leading-6 text-[#0f172b]">
                            {item?.name || 'Item details'}
                        </h2>
                        <div className="mt-1 hidden md:flex flex-wrap gap-1.5">
                            {formData.barcode ? (
                                <span className="inline-flex h-[22px] items-center rounded-full bg-(--dr-sunken) px-2.5 text-[11px] font-medium text-[#45556c] border border-(--dr-line)">
                                    {formData.barcode}
                                </span>
                            ) : null}
                            {formData.stock !== undefined && formData.stock !== ('' as any) ? (
                                <span
                                    title={`${uiStock.toLocaleString('en-IN')} ${stockUnit} in stock`}
                                    className={`inline-flex h-[22px] max-w-full items-center gap-1 rounded-full px-2.5 text-[11px] font-semibold uppercase ${uiStock < 0 ? 'bg-[#ffeef0] text-[#d5000c]' : 'bg-(--dr-sunken) text-[#45556c] border border-(--dr-line)'}`}
                                >
                                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${uiStock < 0 ? 'bg-[#d5000c]' : 'bg-[#5b6b86]'}`} />
                                    <span className="truncate">{fmtQty(uiStock)} {stockUnit} in stock</span>
                                </span>
                            ) : null}
                        </div>
                    </div>
                    {!isPanel && (
                        <button
                            onClick={onClose}
                            className="order-1 md:order-none grid h-10 w-10 place-items-center rounded-sm text-[#45556c] hover:bg-(--dr-sunken) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--dr-primary)"
                            aria-label="Close"
                        >
                            <FiX size={20} />
                        </button>
                    )}
                </div>

                {/* ---------- BODY ---------- */}
                <div className="flex-1 overflow-y-auto px-3 py-3 md:px-5 md:py-4">
                    {isFetching ? (
                        <div className="flex flex-col items-center justify-center h-40 space-y-2">
                            <Spinner />
                            <p className="text-[#45556c] text-sm">Loading latest details...</p>
                        </div>
                    ) : (
                        <>
                            {modal && (
                                <div className="mb-4" onClick={(e) => e.stopPropagation()}>
                                    <Modal message={modal.message} onClose={() => setModal(null)} type={modal.type} theme={isCatalogue ? 'catalogue' : 'pos'} />
                                </div>
                            )}

                            <div className={`grid gap-4 items-start ${isPanel ? '' : 'md:grid-cols-[240px_minmax(0,1fr)]'}`}>
                                {/* ===== LEFT COLUMN: photo + summary ===== */}
                                <div className="grid grid-cols-[minmax(0,1fr)] gap-3 content-start min-w-0">
                                    <div className="rounded-sm border border-(--dr-line) bg-white shadow-[0_1px_2px_rgba(21,48,140,0.05),0_2px_6px_rgba(21,48,140,0.06)] overflow-hidden">
                                        <div className="grid grid-cols-[110px_minmax(0,1fr)] items-center md:block">
                                            <ImagePreview imageUrl={imagePreview} alt={formData.name || "Item Preview"} />

                                            {/* CAMERA INPUT (HIDDEN) */}
                                            <input
                                                type="file"
                                                accept="image/*"
                                                capture="environment"
                                                onChange={handleFileChange}
                                                ref={cameraInputRef}
                                                className="hidden"
                                            />
                                            {/* FILE INPUT (HIDDEN — opened by Replace button) */}
                                            <input
                                                type="file"
                                                accept="image/png, image/jpeg"
                                                onChange={handleFileChange}
                                                ref={fileInputRef}
                                                className="hidden"
                                                disabled={isSaving}
                                            />

                                            <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5 p-2.5">
                                                <button
                                                    type="button"
                                                    onClick={() => fileInputRef.current?.click()}
                                                    disabled={isSaving}
                                                    className={BTN_SECONDARY}
                                                >
                                                    <FiUpload size={14} /> <span className="md:hidden">Replace photo</span><span className="hidden md:inline">Replace</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => cameraInputRef.current?.click()}
                                                    disabled={isSaving}
                                                    className={BTN_SECONDARY}
                                                >
                                                    <FiCamera size={14} /> <span className="md:hidden">Take photo</span><span className="hidden md:inline">Camera</span>
                                                </button>
                                            </div>
                                        </div>

                                        {/* OPTION TO REMOVE LOCAL FILE IF SELECTED */}
                                        {imageFile && (
                                            <div className="px-3 pb-2.5 -mt-1">
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setImageFile(null);
                                                        setImagePreview(formData.imageUrl || null);
                                                        if (cameraInputRef.current) cameraInputRef.current.value = '';
                                                        if (fileInputRef.current) fileInputRef.current.value = '';
                                                    }}
                                                    className="text-xs font-medium text-[#d5000c] hover:underline"
                                                >
                                                    Remove Selected File
                                                </button>
                                            </div>
                                        )}

                                        {/* URL INPUT */}
                                        <div className="border-t border-(--dr-line) px-3 py-2.5">
                                            <label htmlFor="edit-imageUrl" className={`${LABEL_CLS} mb-1 block`}>Or paste image link</label>
                                            <input
                                                id="edit-imageUrl"
                                                type="text"
                                                name="imageUrl"
                                                value={formData.imageUrl || ''}
                                                onChange={(e) => {
                                                    const url = e.target.value;
                                                    setFormData(prev => ({ ...prev, imageUrl: url }));
                                                    if (!imageFile) {
                                                        setImagePreview(url);
                                                    }
                                                }}
                                                disabled={!!imageFile || isSaving}
                                                className={INPUT_CLS}
                                                placeholder="https://example.com/image.jpg"
                                            />
                                        </div>

                                        {/* Additional photos for catalogue slider */}
                                        <div className="border-t border-(--dr-line) px-3 py-2.5">
                                            <div className="mb-1.5 flex items-baseline justify-between gap-2">
                                                <span className={LABEL_CLS}>More photos</span>
                                                <span className="truncate text-[11px] text-[#5b6b86]">Shown in the catalogue slider</span>
                                            </div>
                                            {/* "Add photos" button + count, thumbnails below (same as Add Item) */}
                                            <div className="flex flex-wrap items-center gap-2.5">
                                                <label className={`${BTN_SECONDARY} cursor-pointer ${isSaving ? 'pointer-events-none opacity-45' : ''}`}>
                                                    <FiUpload size={14} />Add photos
                                                    <input
                                                        type="file"
                                                        accept="image/*"
                                                        multiple
                                                        aria-label="Add photos"
                                                        onChange={handleAdditionalFilesChange}
                                                        disabled={isSaving}
                                                        className="hidden"
                                                    />
                                                </label>
                                                <span className="text-[11px] text-[#5b6b86]">
                                                    {existingAdditionalUrls.length + additionalImageFiles.length > 0
                                                        ? `${existingAdditionalUrls.length + additionalImageFiles.length} photo${existingAdditionalUrls.length + additionalImageFiles.length > 1 ? 's' : ''}`
                                                        : 'No photos added'}
                                                </span>
                                            </div>
                                            {(existingAdditionalUrls.length > 0 || additionalImagePreviews.length > 0) && (
                                                <div className="mt-2 flex flex-wrap gap-2">
                                                    {existingAdditionalUrls.map((url) => (
                                                        <div key={url} className="relative w-14 h-14">
                                                            <SafeImage
                                                                src={url}
                                                                className="w-full h-full object-cover rounded-sm border border-(--dr-line)"
                                                                fallback={
                                                                    <div className="w-full h-full grid place-items-center rounded-sm border border-(--dr-line) bg-(--dr-sunken) text-[#5b6b86]">
                                                                        <FiPackage size={20} />
                                                                    </div>
                                                                }
                                                                brokenFallback={
                                                                    <div className="w-full h-full grid place-items-center rounded-sm border border-(--dr-line) bg-(--dr-sunken) text-[#5b6b86]">
                                                                        <BrokenImageIcon size={20} />
                                                                    </div>
                                                                }
                                                            />
                                                            <button
                                                                type="button"
                                                                onClick={() => removeExistingAdditionalImage(url)}
                                                                disabled={isSaving}
                                                                aria-label="Remove photo"
                                                                className="absolute -top-1.5 -right-1.5 grid place-items-center bg-[#0f172b] text-white rounded-full w-5 h-5 text-[10px] leading-none"
                                                            >✕</button>
                                                        </div>
                                                    ))}
                                                    {additionalImagePreviews.map((src, idx) => (
                                                        <div key={src + idx} className="relative w-14 h-14">
                                                            <SafeImage
                                                                src={src}
                                                                className="w-full h-full object-cover rounded-sm border border-(--dr-line)"
                                                                fallback={
                                                                    <div className="w-full h-full grid place-items-center rounded-sm border border-(--dr-line) bg-(--dr-sunken) text-[#5b6b86]">
                                                                        <FiPackage size={20} />
                                                                    </div>
                                                                }
                                                                brokenFallback={
                                                                    <div className="w-full h-full grid place-items-center rounded-sm border border-(--dr-line) bg-(--dr-sunken) text-[#5b6b86]">
                                                                        <BrokenImageIcon size={20} />
                                                                    </div>
                                                                }
                                                            />
                                                            <button
                                                                type="button"
                                                                onClick={() => removeNewAdditionalImage(idx)}
                                                                disabled={isSaving}
                                                                aria-label="Remove photo"
                                                                className="absolute -top-1.5 -right-1.5 grid place-items-center bg-[#0f172b] text-white rounded-full w-5 h-5 text-[10px] leading-none"
                                                            >✕</button>
                                                        </div>
                                                    ))}
                                                </div>
                                            )}
                                        </div>
                                    </div>

                                    {/* AT THE COUNTER summary (display only) */}
                                    <div className="hidden md:grid grid-cols-[minmax(0,1fr)] min-w-0 rounded-sm border border-(--dr-line) bg-white p-3.5 gap-2 shadow-[0_1px_2px_rgba(21,48,140,0.05),0_2px_6px_rgba(21,48,140,0.06)]">
                                        <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#5b6b86]">At the counter</div>
                                        <div className="min-w-0">
                                            <span className="block truncate text-2xl font-semibold tabular-nums text-[#0f172b]" title={fmtINR(uiBase)}>{fmtINRCompact(uiBase)}</span>
                                            <span className="text-xs text-[#5b6b86]">per {getUnitLabel()}</span>
                                        </div>
                                        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px]">
                                            <dt className="text-[#45556c] whitespace-nowrap">{uiSales > 0 ? 'Sale price' : 'MRP (no sale price)'}</dt>
                                            <dd className="m-0 min-w-0 truncate text-right font-semibold tabular-nums" title={fmtINR(uiBase)}>{fmtINRCompact(uiBase)}</dd>
                                            <dt className="text-[#45556c] whitespace-nowrap">Discount {uiDiscount}%</dt>
                                            <dd className="m-0 min-w-0 truncate text-right font-semibold tabular-nums" title={fmtINR(uiDiscountAmt)}>{fmtINRCompact(uiDiscountAmt)}</dd>
                                            <dt className="text-[#45556c]">Profit</dt>
                                            <dd
                                                className={`m-0 min-w-0 truncate text-right font-semibold tabular-nums ${uiProfit === null ? 'text-[#5b6b86] font-normal' : uiProfit < 0 ? 'text-[#d5000c]' : 'text-[#008236]'}`}
                                                title={uiProfit === null ? undefined : fmtINR(uiProfit)}
                                            >
                                                {uiProfit === null ? (uiBase <= 0 ? 'needs price' : 'needs cost') : fmtINRCompact(uiProfit)}
                                            </dd>
                                            <dt className="text-[#45556c]">In stock</dt>
                                            <dd className={`m-0 min-w-0 truncate text-right font-semibold tabular-nums ${uiStock < 0 ? 'text-[#d5000c]' : ''}`} title={`${uiStock.toLocaleString('en-IN')} ${stockUnit}`}>{fmtQty(uiStock)} {stockUnit}</dd>
                                        </dl>
                                    </div>

                                    {/* STOCK LOCATIONS + TRANSFER (desktop) */}
                                    {isDesktop && isOpen && item?.id && (
                                        <div className="rounded-sm overflow-hidden">
                                            <ItemStockLocations
                                                itemId={item.id}
                                                itemName={String(formData.name || item.name || '')}
                                                unit={formData.unit}
                                                barcode={formData.barcode}
                                                theme={isCatalogue ? 'orange' : 'blue'}
                                                onTransferred={refreshStockAfterTransfer}
                                            />
                                        </div>
                                    )}

                                    {uiIssueCount > 0 && (
                                        <div className="flex items-start gap-2 rounded-sm bg-[#fff3dd] px-3 py-2 text-xs text-[#bb4d00]">
                                            <FiAlertTriangle size={14} className="mt-px shrink-0" />
                                            <span><b>{uiIssueCount} {uiIssueCount === 1 ? 'thing' : 'things'} to check</b> — {uiIssueNames.join(', ')}. You can still save.</span>
                                        </div>
                                    )}
                                </div>

                                {/* ===== RIGHT COLUMN: grouped form cards ===== */}
                                <div className="grid gap-3 content-start min-w-0">

                                    {/* ---------- DETAILS ---------- */}
                                    <SectionCard icon={<FiTag size={16} />} tone="amber" title="Details" hint="Name is required"
                                        open={openCards.details} onToggle={() => toggleCard('details')}>
                                        <div className="grid grid-cols-2 gap-x-4 gap-y-3">
                                            <FieldWrap className="col-span-2" label={<>Item name <em className="not-italic text-[#d5000c]">*</em></>} htmlFor="edit-name">
                                                <input
                                                    ref={firstInputRef}
                                                    type="text" id="edit-name" name="name"
                                                    value={formData.name || ''} onChange={handleChange}
                                                    className={`${INPUT_CLS} font-semibold`}
                                                    disabled={isSaving}
                                                />
                                            </FieldWrap>

                                            <FieldWrap label="Barcode" htmlFor="edit-barcode">
                                                <input
                                                    type="text" id="edit-barcode" name="barcode"
                                                    value={formData.barcode || ''} onChange={handleChange}
                                                    className={INPUT_CLS}
                                                    disabled={isSaving}
                                                />
                                            </FieldWrap>

                                            <FieldWrap label="Unit" htmlFor="edit-unit">
                                                <div className="flex gap-2">
                                                    <SearchableSelect
                                                        id="edit-unit"
                                                        className={formData.unit === 'pkt' ? 'w-1/2' : 'w-full'}
                                                        theme={isCatalogue ? 'orange' : 'blue'}
                                                        options={UNIT_OPTIONS.filter(u => u.value !== '')}
                                                        value={formData.unit || ''}
                                                        onChange={(v) => {
                                                            if (v !== formData.unit && unitConv) {
                                                                setUnitConv(null); // rate was for the old base unit
                                                                setUnitConvDirty(true);
                                                            }
                                                            setFormData(prev => ({
                                                                ...prev,
                                                                unit: v,
                                                                ...(v !== 'pkt' ? { packetSize: undefined } : {}),
                                                            }));
                                                            if (v) setUnitChangeWarning(true);
                                                        }}
                                                        placeholder="Select unit"
                                                        disabled={isSaving}
                                                    />

                                                    {formData.unit === 'pkt' && (
                                                        <input
                                                            type="number"
                                                            name="packetSize"
                                                            value={formData.packetSize ?? ''}
                                                            onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                                            onChange={handleChange}
                                                            placeholder="Qty per pkt"
                                                            className={`${INPUT_CLS} w-1/2`}
                                                            disabled={isSaving}
                                                            min="1"
                                                        />
                                                    )}
                                                </div>
                                                {formData.unit && (alternateUnitsFor(String(formData.unit)).length > 0 || unitConv) && (
                                                    <button
                                                        type="button"
                                                        onClick={() => setShowUnitConv(true)}
                                                        disabled={isSaving}
                                                        className="mt-1 w-fit text-xs font-semibold text-(--dr-primary) hover:underline disabled:opacity-45"
                                                    >
                                                        {unitConv ? `${describeConversion(String(formData.unit), unitConv)} · Edit` : '+ Add alternate unit'}
                                                    </button>
                                                )}
                                            </FieldWrap>

                                            {unitChangeWarning && (
                                                <div className="col-span-2 flex items-start gap-2 rounded-sm bg-[#fff3dd] px-3 py-2 text-[13px] text-[#bb4d00]">
                                                    <FiAlertTriangle size={14} className="mt-0.5 shrink-0" />
                                                    <span>Unit changed — MRP and Sales Price are still the same values. Please review and update them for the new unit.</span>
                                                    <button onClick={() => setUnitChangeWarning(false)} aria-label="Dismiss" className="ml-auto text-[#bb4d00] hover:opacity-70">
                                                        <FiX size={14} />
                                                    </button>
                                                </div>
                                            )}
                                        </div>
                                    </SectionCard>

                                    {/* ---------- PRICING & TAX ---------- */}
                                    <SectionCard icon={<FiFileText size={16} />} title="Pricing" hint="Enter MRP or sales price"
                                        open={openCards.pricing} onToggle={() => toggleCard('pricing')}>
                                        <div className="grid grid-cols-2 md:grid-cols-3 gap-x-3 md:gap-x-4 gap-y-3">
                                            <FieldWrap label="MRP" htmlFor="edit-mrp" warn={mrpWarn} hint="Printed on the pack">
                                                <div className="relative">
                                                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[13px] text-[#5b6b86]">₹</span>
                                                    <input
                                                        id="edit-mrp"
                                                        type="number"
                                                        name="mrp"
                                                        value={formData.mrp ?? ''}
                                                        onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                                        onChange={handleChange}
                                                        className={`${INPUT_CLS} pl-7 ${mrpWarn ? INPUT_WARN_CLS : ''}`}
                                                    />
                                                </div>
                                            </FieldWrap>

                                            <FieldWrap
                                                label="Sale discount"
                                                htmlFor="edit-discount"
                                                hint={saleDiscMode === 'amount' && Number(saleDiscAmt) > 0
                                                    ? (discountToPercent(Number(saleDiscAmt), 'amount', saleDiscBase) === null
                                                        ? 'Amount is more than the price'
                                                        : `≈ ${Number(formData.discount || 0).toFixed(2)}% of ${fmtINRCompact(saleDiscBase)}`)
                                                    : undefined}
                                            >
                                                <div className="relative">
                                                    {saleDiscMode === 'amount' && (
                                                        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[13px] text-[#5b6b86]">₹</span>
                                                    )}
                                                    {saleDiscMode === 'amount' ? (
                                                        <input
                                                            type="number" id="edit-discount" step="0.01" min="0"
                                                            value={saleDiscAmt}
                                                            onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                                            onChange={(e) => setSaleDiscAmt(e.target.value)}
                                                            className={`${INPUT_CLS} pl-7 pr-[68px]`}
                                                            disabled={isSaving}
                                                        />
                                                    ) : (
                                                        <input
                                                            type="number" id="edit-discount" name="discount" step="0.01" min="0"
                                                            value={formData.discount ?? ''}
                                                            onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                                            onChange={handleChange}
                                                            className={`${INPUT_CLS} pr-[68px]`}
                                                            disabled={isSaving}
                                                        />
                                                    )}
                                                    <DiscountModeToggle mode={saleDiscMode} onChange={switchSaleDiscMode} disabled={isSaving} />
                                                </div>
                                            </FieldWrap>

                                            <FieldWrap
                                                label="Sales price"
                                                htmlFor="edit-salesPrice"
                                                hint={uiSales === 0 && uiMrp > 0
                                                    ? `Sale price blank — MRP ${fmtINRCompact(uiMrp)} will be used`
                                                    : uiDiscount > 0
                                                        ? `${uiDiscount}% discount is applied separately at billing`
                                                        : 'What the customer pays'}
                                            >
                                                <div className="relative">
                                                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[13px] text-[#5b6b86]">₹</span>
                                                    <input
                                                        id="edit-salesPrice"
                                                        type="number"
                                                        name="salesPrice"
                                                        value={formData.salesPrice ?? ''}
                                                        onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                                        onChange={handleChange}
                                                        className={`${INPUT_CLS} pl-7 font-semibold`}
                                                    />
                                                </div>
                                            </FieldWrap>

                                            <FieldWrap label="Purchase price" htmlFor="edit-purchasePrice" warn={purchaseWarn} hint="What you pay the supplier">
                                                <div className="relative">
                                                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[13px] text-[#5b6b86]">₹</span>
                                                    <input
                                                        id="edit-purchasePrice"
                                                        type="number"
                                                        name="purchasePrice"
                                                        value={formData.purchasePrice ?? ''}
                                                        onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                                        onChange={handleChange}
                                                        className={`${INPUT_CLS} pl-7 ${purchaseWarn ? INPUT_WARN_CLS : ''}`}
                                                    />
                                                </div>
                                            </FieldWrap>

                                            <FieldWrap
                                                label="Purchase discount"
                                                htmlFor="edit-purchasediscount"
                                                hint={purDiscMode === 'amount' && Number(purDiscAmt) > 0
                                                    ? (discountToPercent(Number(purDiscAmt), 'amount', purDiscBase) === null
                                                        ? 'Amount is more than the price'
                                                        : `≈ ${Number(formData.purchasediscount || 0).toFixed(2)}% of ${fmtINRCompact(purDiscBase)}`)
                                                    : undefined}
                                            >
                                                <div className="relative">
                                                    {purDiscMode === 'amount' && (
                                                        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[13px] text-[#5b6b86]">₹</span>
                                                    )}
                                                    {purDiscMode === 'amount' ? (
                                                        <input
                                                            type="number" id="edit-purchasediscount" step="0.01" min="0"
                                                            value={purDiscAmt}
                                                            onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                                            onChange={(e) => setPurDiscAmt(e.target.value)}
                                                            className={`${INPUT_CLS} pl-7 pr-[68px]`}
                                                            disabled={isSaving}
                                                        />
                                                    ) : (
                                                        <input
                                                            type="number" id="edit-purchasediscount" name="purchasediscount" step="0.01" min="0"
                                                            value={formData.purchasediscount ?? ''}
                                                            onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                                            onChange={handleChange}
                                                            className={`${INPUT_CLS} pr-[68px]`}
                                                            disabled={isSaving}
                                                        />
                                                    )}
                                                    <DiscountModeToggle mode={purDiscMode} onChange={switchPurDiscMode} disabled={isSaving} />
                                                </div>
                                            </FieldWrap>

                                            <FieldWrap label="Your margin" hint="Sales price − purchase price">
                                                <div
                                                    className={`flex min-h-10 min-w-0 flex-wrap items-center justify-between gap-x-2 rounded-sm px-3 py-1 text-sm leading-tight tabular-nums ${uiProfit === null
                                                        ? 'bg-(--dr-sunken) text-[#5b6b86]'
                                                        : uiProfit < 0
                                                            ? 'bg-[#ffeef0] font-semibold text-[#d5000c]'
                                                            : 'bg-[#e9faef] font-semibold text-[#008236]'
                                                        }`}
                                                    title={uiProfit === null ? undefined : fmtINR(uiProfit)}
                                                >
                                                    <span className="min-w-0 break-words">
                                                        {uiProfit === null
                                                            ? (uiBase <= 0 && uiPurchase <= 0 ? 'Add both prices'
                                                                : uiBase <= 0 ? 'Add sales price'
                                                                    : 'Add purchase price')
                                                            : fmtINRCompact(uiProfit)}
                                                    </span>
                                                    {uiProfit !== null && uiBase > 0 && (
                                                        <i className="shrink-0 text-xs font-normal not-italic">{Math.round((uiProfit / uiBase) * 100)}% on sales price</i>
                                                    )}
                                                </div>
                                            </FieldWrap>


                                        </div>
                                    </SectionCard>   {/* end of Pricing card */}

                                    {/* ---------- PRICING OPTIONS (TIERS) ---------- */}
                                    {enablePriceTiers && (
                                        <SectionCard
                                            icon={<FiBox size={16} />}
                                            title={`Pricing options${priceTiers.length ? ` (${priceTiers.length})` : ''}`}
                                            hint="e.g. Box of 10, Combo"
                                            open={openCards.tiers} onToggle={() => toggleCard('tiers')}
                                            action={
                                                <button
                                                    type="button"
                                                    onClick={() => { openCard('tiers'); addPriceTier(); }}
                                                    disabled={quantitySlabs.length > 0 || isSaving}
                                                    title={quantitySlabs.length > 0 ? 'Remove Quantity Pricing slabs to use Pricing Options' : ''}
                                                    className={ADD_BTN_CLS}
                                                >
                                                    <span className="text-base leading-none">+</span>Add option
                                                </button>
                                            }
                                        >
                                            {quantitySlabs.length > 0 && (
                                                <p className="mb-2 text-[11px] text-[#bb4d00]">
                                                    Quantity pricing is in use. Remove it to add pricing options.
                                                </p>
                                            )}
                                            {priceTiers.length === 0 ? (
                                                <p className="text-xs text-[#5b6b86]">
                                                    No extra pricing added. The item will only sell at the single price set above.
                                                </p>
                                            ) : (
                                                <div className="space-y-3">
                                                    {priceTiers.map((tier) => (
                                                        <div key={tier.id} className="border border-(--dr-line) rounded-sm p-3 bg-(--dr-sunken) relative">
                                                            <button
                                                                type="button"
                                                                onClick={() => removePriceTier(tier.id)}
                                                                aria-label="Remove pricing option"
                                                                className="absolute top-2 right-2 text-[#5b6b86] hover:text-[#d5000c]"
                                                            >
                                                                <FiX size={16} />
                                                            </button>

                                                            <div className="grid grid-cols-2 gap-3 mb-2 pr-6">
                                                                <div>
                                                                    <label className={SMALL_LABEL_CLS}>Label</label>
                                                                    <input
                                                                        type="text"
                                                                        value={tier.label}
                                                                        onChange={(e) => updatePriceTier(tier.id, 'label', e.target.value)}
                                                                        placeholder="e.g. Box of 10"
                                                                        className={SMALL_INPUT_CLS}
                                                                    />
                                                                </div>
                                                                <div>
                                                                    <label className={SMALL_LABEL_CLS}>{`Quantity (in ${getUnitLabel()})`}</label>
                                                                    <input
                                                                        type="number"
                                                                        value={tier.quantity}
                                                                        onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                                                        onChange={(e) => updatePriceTier(tier.id, 'quantity', e.target.value)}
                                                                        placeholder="e.g. 10"
                                                                        className={SMALL_INPUT_CLS}
                                                                    />
                                                                </div>
                                                            </div>

                                                            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                                                                <div>
                                                                    <label className={SMALL_LABEL_CLS}>MRP</label>
                                                                    <input
                                                                        type="number"
                                                                        value={tier.mrp}
                                                                        onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                                                        onChange={(e) => updatePriceTier(tier.id, 'mrp', e.target.value)}
                                                                        placeholder="0.00"
                                                                        className={SMALL_INPUT_CLS}
                                                                    />
                                                                </div>
                                                                <div>
                                                                    <label className={SMALL_LABEL_CLS}>Sales price</label>
                                                                    <input
                                                                        type="number"
                                                                        value={tier.salesPrice}
                                                                        onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                                                        onChange={(e) => updatePriceTier(tier.id, 'salesPrice', e.target.value)}
                                                                        placeholder="0.00"
                                                                        className={SMALL_INPUT_CLS}
                                                                    />
                                                                </div>
                                                                <div>
                                                                    <label className={SMALL_LABEL_CLS}>Purchase price</label>
                                                                    <input
                                                                        type="number"
                                                                        value={tier.purchasePrice}
                                                                        onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                                                        onChange={(e) => updatePriceTier(tier.id, 'purchasePrice', e.target.value)}
                                                                        placeholder="0.00"
                                                                        className={SMALL_INPUT_CLS}
                                                                    />
                                                                </div>
                                                                <div>
                                                                    <label className={SMALL_LABEL_CLS}>Barcode (optional)</label>
                                                                    <input
                                                                        type="text"
                                                                        value={tier.barcode}
                                                                        onChange={(e) => updatePriceTier(tier.id, 'barcode', e.target.value)}
                                                                        placeholder="Scan or type"
                                                                        className={SMALL_INPUT_CLS}
                                                                    />
                                                                </div>
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>
                                            )}
                                        </SectionCard>
                                    )}

                                    {/* ---------- QUANTITY PRICING (SLABS) ---------- */}
                                    {enableQuantitySlabs && (
                                        <SectionCard
                                            icon={<FiBox size={16} />}
                                            title={`Quantity pricing${quantitySlabs.length ? ` (${quantitySlabs.length})` : ''}`}
                                            hint="e.g. 1–10 @ ₹100, 11–20 @ ₹95"
                                            open={openCards.slabs} onToggle={() => toggleCard('slabs')}
                                            action={
                                                <button
                                                    type="button"
                                                    onClick={() => { openCard('slabs'); addQuantitySlab(); }}
                                                    disabled={priceTiers.length > 0 || isSaving}
                                                    title={priceTiers.length > 0 ? 'Remove Pricing Options to use Quantity Pricing' : ''}
                                                    className={ADD_BTN_CLS}
                                                >
                                                    <span className="text-base leading-none">+</span>Add slab
                                                </button>
                                            }
                                        >
                                            {priceTiers.length > 0 && (
                                                <p className="mb-2 text-[11px] text-[#bb4d00]">
                                                    Pricing options are in use. Remove them to add quantity pricing.
                                                </p>
                                            )}
                                            {quantitySlabs.length === 0 ? (
                                                <p className="text-xs text-[#5b6b86]">
                                                    No quantity slabs added. The item will always sell at the single price set above.
                                                </p>
                                            ) : (
                                                <div className="space-y-2">
                                                    <div className="grid grid-cols-[1fr_1fr_1fr_24px] gap-2 text-[10px] font-medium text-[#5b6b86]">
                                                        <span>From qty</span>
                                                        <span>To qty (blank = and above)</span>
                                                        <span>Price / unit</span>
                                                        <span></span>
                                                    </div>
                                                    {quantitySlabs.map((slab) => (
                                                        <div key={slab.id} className="grid grid-cols-[1fr_1fr_1fr_24px] gap-2 items-center">
                                                            <input
                                                                type="number"
                                                                min="1"
                                                                value={slab.minQty || ''}
                                                                onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                                                onChange={(e) => updateQuantitySlab(slab.id, 'minQty', e.target.value)}
                                                                placeholder="1"
                                                                disabled={isSaving}
                                                                className={SMALL_INPUT_CLS}
                                                            />
                                                            <input
                                                                type="number"
                                                                min="1"
                                                                value={slab.maxQty ?? ''}
                                                                onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                                                onChange={(e) => updateQuantitySlab(slab.id, 'maxQty', e.target.value)}
                                                                placeholder="And above"
                                                                disabled={isSaving}
                                                                className={SMALL_INPUT_CLS}
                                                            />
                                                            <input
                                                                type="number"
                                                                value={slab.salesPrice || ''}
                                                                onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                                                onChange={(e) => updateQuantitySlab(slab.id, 'salesPrice', e.target.value)}
                                                                placeholder="0.00"
                                                                disabled={isSaving}
                                                                className={SMALL_INPUT_CLS}
                                                            />
                                                            <button
                                                                type="button"
                                                                onClick={() => removeQuantitySlab(slab.id)}
                                                                disabled={isSaving}
                                                                aria-label="Remove slab"
                                                                className="text-[#5b6b86] hover:text-[#d5000c]"
                                                            >
                                                                <FiX size={16} />
                                                            </button>
                                                        </div>
                                                    ))}
                                                    <p className="text-[10px] text-[#5b6b86]">
                                                        The slab price applies to the whole quantity. Quantities outside all slabs use the base sales price.
                                                    </p>
                                                </div>
                                            )}
                                        </SectionCard>
                                    )}

                                    {/* ---------- ADD-ONS ---------- */}
                                    {enableAddOns && (
                                        <SectionCard
                                            icon={<span className="text-base font-semibold leading-none">+</span>}
                                            title="Add-ons"
                                            hint={addOnGroupIds.length > 0 ? `${addOnGroupIds.length} selected` : 'Pick groups from Item groups'}
                                            open={openCards.addons} onToggle={() => toggleCard('addons')}
                                            action={
                                                <button
                                                    type="button"
                                                    onClick={() => { onClose(); navigate(itemGroupRoute); }}
                                                    className="shrink-0 px-1 text-xs font-semibold text-(--dr-primary) hover:underline"
                                                >
                                                    Manage<span className="hidden sm:inline"> add-ons</span>
                                                </button>
                                            }
                                        >
                                            {addOnTemplates.length === 0 ? (
                                                <p className="m-0 text-xs text-[#5b6b86]">No add-on groups yet. Create them in Item groups → Add-ons.</p>
                                            ) : (
                                                <SearchableSelect
                                                    theme={isCatalogue ? 'orange' : 'blue'}
                                                    buttonClassName="!h-9"
                                                    disabled={isSaving}
                                                    options={addOnTemplates
                                                        .filter(t => !addOnGroupIds.includes(t.id))
                                                        .map(t => ({ value: t.id, label: t.name }))}
                                                    value=""
                                                    onChange={(id) => {
                                                        if (id) {
                                                            setAddOnGroupIds(prev => (prev.includes(id) ? prev : [...prev, id]));
                                                            setAddOnOpenId(id); // open its checklist right away
                                                        }
                                                    }}
                                                    placeholder="Add an add-on group…"
                                                    searchPlaceholder="Search add-on group..."
                                                />
                                            )}

                                            {addOnGroupIds.length > 0 && (
                                                <div className="mt-2 flex flex-wrap gap-1.5">
                                                    {addOnGroupIds.map((gid) => {
                                                        const g = addOnTemplates.find(t => t.id === gid);
                                                        const picked = g ? (addOnPick[gid] ?? g.options.map(o => o.id)) : [];
                                                        const partial = !!g && picked.length < g.options.length;
                                                        const open = addOnOpenId === gid;
                                                        return (
                                                            <div
                                                                key={gid}
                                                                className={`inline-flex h-7 items-center rounded-full border pl-2.5 pr-1 text-xs ${open ? 'border-(--dr-primary) bg-(--dr-soft)' : 'border-(--dr-line) bg-(--dr-sunken)'}`}
                                                            >
                                                                <button
                                                                    type="button"
                                                                    disabled={!g}
                                                                    onClick={() => setAddOnOpenId(open ? null : gid)}
                                                                    aria-expanded={open}
                                                                    className="inline-flex items-center gap-1.5"
                                                                >
                                                                    <span className="max-w-[140px] truncate font-semibold text-[#0f172b]">
                                                                        {g ? g.name : addOnsLoaded ? 'Removed group' : '…'}
                                                                    </span>
                                                                    {g && (
                                                                        <span className={`text-[11px] ${partial ? 'font-semibold text-(--dr-primary)' : 'text-[#5b6b86]'}`}>
                                                                            {picked.length}/{g.options.length}
                                                                        </span>
                                                                    )}
                                                                    {g && (
                                                                        <svg
                                                                            viewBox="0 0 24 24"
                                                                            aria-hidden="true"
                                                                            className={`h-3 w-3 fill-none stroke-[#5b6b86] transition-transform ${open ? 'rotate-90' : ''}`}
                                                                            strokeWidth={2.5}
                                                                            strokeLinecap="round"
                                                                            strokeLinejoin="round"
                                                                        >
                                                                            <path d="M9 6l6 6-6 6" />
                                                                        </svg>
                                                                    )}
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    disabled={isSaving}
                                                                    aria-label="Remove add-on group"
                                                                    onClick={() => setAddOnGroupIds(prev => prev.filter(id => id !== gid))}
                                                                    className="ml-1 grid h-5 w-5 place-items-center rounded-full text-[#5b6b86] hover:bg-white hover:text-[#d5000c]"
                                                                ><FiX size={12} /></button>
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            )}

                                            {(() => {
                                                const g = addOnOpenId && addOnGroupIds.includes(addOnOpenId)
                                                    ? addOnTemplates.find(t => t.id === addOnOpenId)
                                                    : undefined;
                                                if (!g) return null;
                                                const gid = g.id;
                                                const picked = addOnPick[gid] ?? g.options.map(o => o.id);
                                                const partial = picked.length < g.options.length;
                                                return (
                                                    <div className="mt-2 grid gap-1.5 rounded-sm bg-(--dr-sunken) p-2.5">
                                                        {g.multiple && (
                                                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#45556c]">
                                                                <label htmlFor={`addon-limit-${gid}`}>Max choices</label>
                                                                <input
                                                                    id={`addon-limit-${gid}`}
                                                                    type="number"
                                                                    min="1"
                                                                    disabled={isSaving}
                                                                    value={addOnLimit[gid] || ''}
                                                                    placeholder={Number(g.maxSelect) > 0 ? `${g.maxSelect}` : '∞'}
                                                                    onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                                                    onChange={(e) => setAddOnLimit(prev => ({ ...prev, [gid]: parseInt(e.target.value, 10) || 0 }))}
                                                                    className="h-7 w-14 rounded-sm border border-[#7a8aa3] bg-white px-2 text-xs text-[#0f172b] outline-none focus:border-(--dr-primary) focus:ring-2 focus:ring-(--dr-primary)/40 disabled:opacity-45"
                                                                />
                                                                <span className="text-[11px] text-[#5b6b86]">Blank = group limit · 1 = choose one</span>
                                                            </div>
                                                        )}

                                                        <div className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
                                                            {g.options.map((o) => (
                                                                <label key={o.id} className="flex min-w-0 cursor-pointer items-center gap-2 text-xs text-[#0f172b]">
                                                                    <input
                                                                        type="checkbox"
                                                                        disabled={isSaving}
                                                                        checked={picked.includes(o.id)}
                                                                        onChange={() => toggleAddOnOption(g, o.id)}
                                                                        className="h-3.5 w-3.5 shrink-0 accent-(--dr-primary)"
                                                                    />
                                                                    <span className="min-w-0 flex-1 truncate" title={o.name}>{o.name}{o.itemId ? ' (item)' : ''}</span>
                                                                    <small className="shrink-0 text-[11px] text-[#5b6b86]">{Number(o.price) > 0 ? `+₹${o.price}` : 'Free'}</small>
                                                                </label>
                                                            ))}
                                                        </div>

                                                        {partial && (
                                                            <button type="button" onClick={() => selectAllAddOnOptions(g)} className="w-fit text-xs font-semibold text-(--dr-primary) hover:underline">
                                                                Select all
                                                            </button>
                                                        )}
                                                    </div>
                                                );
                                            })()}

                                            {legacyAddOnGroups.length > 0 && (
                                                <div className="mt-2 flex flex-wrap gap-1.5">
                                                    {legacyAddOnGroups.map((g) => (
                                                        <span key={g.id} className="inline-flex h-7 items-center gap-1 rounded-full bg-[#fff3dd] pl-2.5 pr-1.5 text-xs font-medium text-[#bb4d00]">
                                                            {g.name} (this item only)
                                                            <button
                                                                type="button"
                                                                disabled={isSaving}
                                                                aria-label="Remove add-on group"
                                                                onClick={() => setLegacyAddOnGroups(prev => prev.filter(x => x.id !== g.id))}
                                                                className="grid h-4 w-4 place-items-center rounded-full hover:bg-white"
                                                            ><FiX size={12} /></button>
                                                        </span>
                                                    ))}
                                                </div>
                                            )}
                                        </SectionCard>
                                    )}

                                    {/* ---------- TAX ---------- */}
                                    <SectionCard icon={<FiFileText size={16} />} title="Tax"
                                        hint={[formData.tax ? `${formData.tax}%` : null, formData.hsnSac ? `HSN ${formData.hsnSac}` : null].filter(Boolean).join(' · ') || undefined}
                                        open={openCards.tax} onToggle={() => toggleCard('tax')}
                                    >
                                        <div className="grid grid-cols-2 gap-x-4 gap-y-3">
                                            <FieldWrap label="Tax (%)" htmlFor="edit-tax" warn={taxWarn}>
                                                <div className="relative">
                                                    <input
                                                        type="number" id="edit-tax" name="tax" step="0.01"
                                                        value={formData.tax ?? ''}
                                                        onChange={handleChange}
                                                        onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                                        className={`${INPUT_CLS} pr-8 ${taxWarn ? INPUT_WARN_CLS : ''}`}
                                                        disabled={isSaving}
                                                    />
                                                    <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[13px] text-[#5b6b86]">%</span>
                                                </div>
                                            </FieldWrap>

                                            <FieldWrap label="HSN code" htmlFor="edit-hsnSac" hint="Needed on GST bills">
                                                <input
                                                    type="text" id="edit-hsnSac" name="hsnSac"
                                                    value={formData.hsnSac || ''}
                                                    onChange={handleChange}
                                                    onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                                    className={INPUT_CLS}
                                                    disabled={isSaving}
                                                    placeholder="e.g. 123456"
                                                />
                                            </FieldWrap>

                                            <FieldWrap label="GST type" htmlFor="edit-itemTaxType" hint="Regular GST bills only">
                                                <select
                                                    id="edit-itemTaxType"
                                                    value={formData.itemTaxType ?? ''}
                                                    onChange={(e) => setFormData(prev => ({ ...prev, itemTaxType: (e.target.value || null) as ItemTaxType | null }))}
                                                    className={INPUT_CLS}
                                                    disabled={isSaving}
                                                >
                                                    <option value="">Company default</option>
                                                    <option value="inclusive">Inclusive</option>
                                                    <option value="exclusive">Exclusive</option>
                                                </select>
                                            </FieldWrap>

                                            {enableItemPoints && (
                                                <FieldWrap label="Points on sale" htmlFor="edit-salePoints" hint="Customer earns this per unit sold">
                                                    <div className="relative">
                                                        <input
                                                            type="number" id="edit-salePoints" name="salePoints" min="0" step="1"
                                                            value={formData.salePoints ?? ''}
                                                            onChange={handleChange}
                                                            onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                                            className={`${INPUT_CLS} pr-10`}
                                                            disabled={isSaving}
                                                            placeholder="0"
                                                        />
                                                        <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[13px] text-[#5b6b86]">pts</span>
                                                    </div>
                                                </FieldWrap>
                                            )}
                                        </div>
                                    </SectionCard>
                                    {/* ---------- STOCK ---------- */}
                                    <SectionCard
                                        icon={<FiBox size={16} />} tone="green" title="Stock"
                                        hint={`${fmtQty(uiStock)} ${stockUnit}`}
                                        badge={stockWarn
                                            ? '1 to check'
                                            : (itemSettings as any)?.requireRestockQuantity && String(formData.restockQuantity ?? '').trim() === ''
                                                ? 'Required' : undefined}
                                        open={openCards.stock} onToggle={() => toggleCard('stock')}
                                    >
                                        <div className="grid grid-cols-2 md:grid-cols-3 gap-x-4 gap-y-0">
                                            <FieldWrap label="In stock" htmlFor="edit-stock" warn={stockWarn}>
                                                <div className="relative">
                                                    <input
                                                        type="number"
                                                        id="edit-stock"
                                                        name="stock"
                                                        step={isLooseUnit(formData.unit) ? 'any' : '1'}
                                                        value={formData.stock ?? ''}
                                                        onChange={handleChange}
                                                        onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                                        className={`${INPUT_CLS} pr-10 font-semibold ${uiStock < 0 ? 'text-[#d5000c] ' + INPUT_WARN_CLS : ''}`}
                                                        disabled={isSaving}
                                                    />
                                                    <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[13px] text-[#5b6b86]">{stockUnit}</span>
                                                </div>
                                            </FieldWrap>
                                            <FieldWrap
                                                label={<>Restock level {(itemSettings as any)?.requireRestockQuantity && <em className="not-italic text-[#d5000c]">*</em>}</>}
                                                htmlFor="edit-restockQuantity"
                                                hint="Warn me when stock drops to this"
                                            >
                                                <div className="relative">
                                                    <input
                                                        id="edit-restockQuantity"
                                                        type="number"
                                                        name="restockQuantity"
                                                        value={formData.restockQuantity ?? ''}
                                                        onChange={handleChange}
                                                        onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                                        className={`${INPUT_CLS} pr-10`}
                                                        disabled={isSaving}
                                                    />
                                                    <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[13px] text-[#5b6b86]">{stockUnit}</span>
                                                </div>
                                            </FieldWrap>

                                            <FieldWrap label="MOQ" htmlFor="edit-moq" hint="Minimum order quantity">
                                                <div className="relative">
                                                    <input
                                                        id="edit-moq"
                                                        type="number"
                                                        name="moq"
                                                        value={formData.moq ?? ''}
                                                        onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                                        onChange={handleChange}
                                                        className={`${INPUT_CLS} pr-10`}
                                                        disabled={isSaving}
                                                    />
                                                    <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[13px] text-[#5b6b86]">{stockUnit}</span>
                                                </div>
                                            </FieldWrap>
                                        </div>

                                        {/* STOCK LOCATIONS + TRANSFER (phone) */}
                                        {!isDesktop && isOpen && item?.id && (
                                            <div className="mt-3 border-t border-(--dr-line) pt-3">
                                                <ItemStockLocations
                                                    compact
                                                    itemId={item.id}
                                                    itemName={String(formData.name || item.name || '')}
                                                    unit={formData.unit}
                                                    barcode={formData.barcode}
                                                    theme={isCatalogue ? 'orange' : 'blue'}
                                                    onTransferred={refreshStockAfterTransfer}
                                                />
                                            </div>
                                        )}
                                    </SectionCard>

                                    {/* ---------- VARIANTS & CATALOGUE ---------- */}
                                    {/* ---------- ORGANISE ---------- */}
                                    <SectionCard
                                        icon={<FiGrid size={16} />} tone="magenta" title="Organise"
                                        hint={itemGroups.find(g => g.id === selectedCategories[0])?.name || undefined}
                                        open={openCards.organise} onToggle={() => toggleCard('organise')}
                                    >
                                        <div className="grid gap-4">

                                            {/* Category */}
                                            <FieldWrap label="Category" htmlFor="edit-category" hint="An item can be in several groups">
                                                <SearchableSelect
                                                    id="edit-category"
                                                    theme={isCatalogue ? 'orange' : 'blue'}
                                                    options={[
                                                        { value: 'ADD_NEW_GROUP', label: '+ Add New Group' },
                                                        { value: '', label: 'Uncategorized' },
                                                        ...itemGroups.map(g => ({ value: g.id as string, label: g.name })),
                                                    ]}
                                                    value={selectedCategories[0] || ''}
                                                    onChange={(val) => {
                                                        if (val === 'ADD_NEW_GROUP') {
                                                            onClose();
                                                            navigate(itemGroupRoute);
                                                            return;
                                                        }
                                                        setSelectedCategories(prev => {
                                                            const rest = prev.slice(1);
                                                            return val ? [val, ...rest] : rest;
                                                        });
                                                    }}
                                                    disabled={isSaving}
                                                    searchPlaceholder="Search category..."
                                                />

                                                {selectedCategories.length > 1 && (
                                                    <div className="mt-1 flex flex-wrap gap-1.5">
                                                        {selectedCategories.slice(1).map((catId) => {
                                                            const group = itemGroups.find(g => g.id === catId);
                                                            if (!group) return null;
                                                            return (
                                                                <span key={catId} className="inline-flex h-7 items-center gap-1 rounded-full bg-(--dr-soft) pl-2.5 pr-1.5 text-xs font-medium text-(--dr-primary)">
                                                                    {group.name}
                                                                    <button
                                                                        type="button"
                                                                        aria-label={`Remove ${group.name}`}
                                                                        onClick={() => setSelectedCategories(prev => prev.filter(id => id !== catId))}
                                                                        className="grid h-4 w-4 place-items-center rounded-full text-(--dr-primary) hover:bg-white"
                                                                    ><FiX size={12} /></button>
                                                                </span>
                                                            );
                                                        })}
                                                    </div>
                                                )}

                                                {!showCategoryDropdown ? (
                                                    <button
                                                        type="button"
                                                        onClick={() => setShowCategoryDropdown(true)}
                                                        className="mt-1 w-fit text-xs font-semibold text-(--dr-primary) hover:underline"
                                                    >
                                                        + Add more category
                                                    </button>
                                                ) : (
                                                    <div className="mt-1 flex gap-2 items-center">
                                                        <SearchableSelect
                                                            className="flex-1"
                                                            theme={isCatalogue ? 'orange' : 'blue'}
                                                            options={[
                                                                { value: 'ADD_NEW_GROUP', label: '+ Add New Group' },
                                                                ...itemGroups
                                                                    .filter(g => !selectedCategories.includes(g.id!))
                                                                    .map(g => ({ value: g.id as string, label: g.name })),
                                                            ]}
                                                            value=""
                                                            onChange={(val) => {
                                                                if (!val) return;
                                                                if (val === 'ADD_NEW_GROUP') {
                                                                    onClose();
                                                                    navigate(itemGroupRoute);
                                                                    return;
                                                                }
                                                                if (!selectedCategories.includes(val)) {
                                                                    setSelectedCategories(prev => [...prev, val]);
                                                                }
                                                                setShowCategoryDropdown(false);
                                                            }}
                                                            placeholder="Add more"
                                                            searchPlaceholder="Search category..."
                                                            disabled={isSaving}
                                                        />
                                                        <button
                                                            type="button"
                                                            onClick={() => setShowCategoryDropdown(false)}
                                                            className="px-2 h-10 text-xs font-medium text-[#45556c] rounded-sm hover:bg-(--dr-sunken)"
                                                        >
                                                            Cancel
                                                        </button>
                                                    </div>
                                                )}
                                            </FieldWrap>

                                            {/* Variants */}
                                            <div className="grid gap-1">
                                                <span className={LABEL_CLS}>Variants</span>
                                                <VariantPicker
                                                    allItems={allItemsForVariants}
                                                    selectedIds={variantIds}
                                                    currentItemBarcode={formData.barcode || ''}
                                                    onChange={setVariantIds}
                                                    activeTheme={{ text: 'text-(--dr-primary)', border: 'border-(--dr-primary)', primaryBg: 'bg-(--dr-primary)', focusRing: 'focus:ring-(--dr-primary)' } as any}
                                                />
                                                <small className="text-[11px] leading-[15px] text-[#5b6b86]">Link other sizes or colours of the same product</small>
                                            </div>

                                            {/* Description */}
                                            <FieldWrap label="Description" htmlFor="edit-description">
                                                <textarea
                                                    id="edit-description" name="description" rows={3}
                                                    value={formData.description || ''}
                                                    onChange={(e) => setFormData(prev => ({ ...prev, description: e.target.value }))}
                                                    className={`${INPUT_CLS} h-auto resize-none py-2.5 leading-5`}
                                                    placeholder="e.g. Fresh Amul butter, 500g pack, ideal for baking and spreads."
                                                    disabled={isSaving}
                                                />
                                            </FieldWrap>

                                            {/* Catalogue listing (unchanged) */}
                                            <ShowWrapper requiredPermission={Permissions.ViewCatalogue}>
                                                <div className="flex items-center gap-3 border-t border-(--dr-line) pt-4">
                                                    <div className="flex-1 min-w-0">
                                                        <label
                                                            htmlFor={`edit-isListed-${item?.id}`}
                                                            className="block text-sm font-medium text-[#0f172b] select-none cursor-pointer"
                                                        >
                                                            List this item on Catalog
                                                        </label>
                                                        <div className="text-xs text-[#5b6b86]">Customers can see and order it from your catalogue link</div>
                                                    </div>
                                                    <input
                                                        type="checkbox"
                                                        id={`edit-isListed-${item?.id}`}
                                                        name="isListed"
                                                        checked={formData.isListed ?? false}
                                                        onChange={handleChange}
                                                        disabled={isSaving}
                                                        className="h-5 w-5 rounded border-[#7a8aa3] accent-(--dr-primary) cursor-pointer"
                                                    />
                                                </div>
                                            </ShowWrapper>
                                        </div>
                                    </SectionCard>

                                    {/* ---------- CUSTOM FIELDS ---------- */}
                                    {enableCustomFields && (
                                        <SectionCard
                                            icon={<FiTag size={16} />} title="Custom fields"
                                            hint={customFields.length ? `${customFields.length} added` : 'e.g. IMEI, Warranty'}
                                            open={openCards.custom} onToggle={() => toggleCard('custom')}
                                        >
                                            <div className="grid gap-3">
                                                {unusedPresets.length > 0 && (
                                                    <div className="flex flex-wrap gap-1.5">
                                                        {unusedPresets.map(l => (
                                                            <button key={l} type="button" onClick={() => addPresetField(l)} disabled={isSaving} className={BTN_SECONDARY}>
                                                                + {l}
                                                            </button>
                                                        ))}
                                                    </div>
                                                )}
                                                <datalist id="dr-cf-labels">
                                                    {customLabelSuggestions.map(l => <option key={l} value={l} />)}
                                                </datalist>

                                                {customFields.length === 0 && (
                                                    <p className="text-[11px] text-[#5b6b86] italic">No custom fields added.</p>
                                                )}

                                                {customFields.map((f) => (
                                                    <div key={f.id} className="relative grid grid-cols-2 md:grid-cols-[1.2fr_1.2fr_0.8fr] gap-3 rounded-sm border border-(--dr-line) bg-(--dr-sunken) p-3 pr-9">
                                                        <button
                                                            type="button"
                                                            onClick={() => removeCustomField(f.id)}
                                                            disabled={isSaving}
                                                            aria-label="Remove field"
                                                            className="absolute right-2 top-2 text-[#5b6b86] hover:text-[#d5000c]"
                                                        >
                                                            <FiX size={16} />
                                                        </button>
                                                        <div>
                                                            <label className={SMALL_LABEL_CLS}>Field name</label>
                                                            <input
                                                                type="text" list="dr-cf-labels" value={f.label}
                                                                onChange={(e) => updateCustomField(f.id, 'label', e.target.value)}
                                                                placeholder="e.g. IMEI Number" disabled={isSaving} className={SMALL_INPUT_CLS}
                                                            />
                                                        </div>
                                                        <div>
                                                            <label className={SMALL_LABEL_CLS}>Value</label>
                                                            <input
                                                                type={f.type === 'date' ? 'date' : f.type === 'number' ? 'number' : 'text'}
                                                                value={f.value}
                                                                onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                                                onChange={(e) => updateCustomField(f.id, 'value', e.target.value)}
                                                                placeholder="e.g. 356938035643809" disabled={isSaving} className={SMALL_INPUT_CLS}
                                                            />
                                                        </div>
                                                        <div>
                                                            <label className={SMALL_LABEL_CLS}>Type</label>
                                                            <select
                                                                value={f.type ?? 'text'}
                                                                onChange={(e) => updateCustomField(f.id, 'type', e.target.value)}
                                                                disabled={isSaving} className={SMALL_INPUT_CLS}
                                                            >
                                                                <option value="text">Text</option>
                                                                <option value="number">Number</option>
                                                                <option value="date">Date</option>
                                                            </select>
                                                        </div>
                                                    </div>
                                                ))}

                                                <button type="button" onClick={addCustomField} disabled={isSaving}
                                                    className="w-fit text-xs font-semibold text-(--dr-primary) hover:underline">
                                                    + Your own field
                                                </button>
                                            </div>
                                        </SectionCard>
                                    )}
                                </div>
                            </div>
                        </>
                    )}
                </div>

                {/* ---------- STICKY FOOTER ---------- */}
                <div className="flex items-center gap-2.5 px-3 md:px-5 pt-3 pb-[max(12px,env(safe-area-inset-bottom))] bg-white border-t border-(--dr-line) shadow-[0_-6px_16px_rgba(21,48,140,0.06)]">
                    <div className="md:hidden mr-auto grid min-w-0">
                        <span className="text-xs text-[#45556c]">Sale price</span>
                        <b className="truncate text-xl leading-6 font-semibold tabular-nums text-[#0f172b]" title={fmtINR(uiBase)}>{fmtINRCompact(uiBase)}</b>
                    </div>
                    <span className="hidden md:block mr-auto" />
                    <button
                        onClick={onClose}
                        disabled={isSaving}
                        className="hidden md:inline-flex h-10 items-center justify-center whitespace-nowrap rounded-sm px-4 text-sm font-medium text-[#0f172b] hover:bg-(--dr-sunken) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--dr-primary) focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-45"
                    >
                        Cancel
                    </button>
                    <button
                        onClick={handleSave}
                        disabled={isSaving || isFetching}
                        className="inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-sm bg-(--dr-primary) px-5 text-sm font-medium text-white transition-colors hover:bg-(--dr-primary-hover) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--dr-primary) focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-45"
                    >
                        {isSaving ? <Spinner /> : <FiSave size={16} />}
                        {isSaving ? (uploadProgress !== null ? 'Uploading...' : 'Saving...') : 'Save changes'}
                    </button>
                </div>
            </div>
        </div>
    );
};