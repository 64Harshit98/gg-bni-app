import React, { useState, useEffect, useContext, useRef } from 'react';
import { db } from '../../lib/Firebase';
import {
  doc,
  getDoc,
  setDoc,
  serverTimestamp,
} from 'firebase/firestore';
import { Spinner } from '../../constants/Spinner';
import { Modal } from '../../constants/Modal';
import { State } from '../../enums';
import { useAuth } from '../../context/auth-context';
import { isLitePlan } from '../../constants/freePlan';
import PlanLockNote from '../../Components/plan/PlanLockNote';
import { FiCheck } from 'react-icons/fi';
//import { Cata_Permissions } from '../enum/cata_permissions.enum';
//import CataShowWrapper from '../../context/CataShowWrapper';
import { InfoTooltip } from '../../Components/InfoToolTip';
import { ResetSettingsButton } from '../../Components/ResetSettingsButton';
import BackButton from '../../Components/BackButton';
import {
  PackageX,
  BellRing,
  EyeOff,
  ShieldCheck,
  Percent,
  Receipt,
  Truck,
  ClipboardList,
  Hash,
  FileText,
  Search,
  ArrowDownUp,
  BadgePercent,
  Ticket,
  Plus,
  Trash2,
  LayoutGrid,
} from 'lucide-react';
import { type StoreOffer, offerTitle } from '../../Catalogue/Orders/hooks/offers';
import { getItemsByCompany } from '../../lib/ItemsFirebase'; // path/signature check kar lena

export interface CatalogueSalesSettings {
  companyId: string
  settingType: 'catalogueSales'
  allowNegativeInventory: boolean
  enableOutOfStockNotification: boolean
  priceDisplayMode: 'mrp' | 'salePrice' | 'both'
  showDiscountBadge: boolean
  defaultCartQuantity: number
  allowQuantityDecreaseToZero: boolean
  enableLeadPopup: boolean
  minimumOrderValue: number
  voucherPrefix?: string
  currentVoucherNumber?: number
  copyVoucherAfterSaving?: boolean
  gstScheme?: 'regular' | 'composition' | 'none';
  taxType?: 'inclusive' | 'exclusive';
  lockTaxToggle?: boolean;
  enableRounding?: boolean;
  roundingInterval?: number;
  enforceExactMRP?: boolean;
  hidePrice?: boolean;
  cartInsertionOrder?: 'top' | 'bottom';
  requireApproval: boolean;
  enableItemWiseDiscount?: boolean;
  enableDiscount2?: boolean;
  hideOutOfStock?: boolean;
  enableTransportDetails?: boolean;
  enableCustomerPricing?: boolean;
  enableOrderLimits?: boolean;
  maxOrderQtyAll?: number;                         // sab items par limit
  maxOrderQtyByCategory?: Record<string, number>;  // groupId -> max qty
  maxOrderQtyByItem?: Record<string, number>;      // itemId  -> max qty
  offers?: StoreOffer[];                           // product page offers (display only for now)
  catalogueLayout?: 'simple' | 'detailed';         // storefront home/category look. Missing = 'detailed'
}

export const getDefaultCatalogueSalesSettings = (companyId: string): CatalogueSalesSettings => ({
  companyId,
  settingType: 'catalogueSales',
  allowNegativeInventory: true,
  enableOutOfStockNotification: false,
  priceDisplayMode: 'both',
  showDiscountBadge: true,
  defaultCartQuantity: 1,
  allowQuantityDecreaseToZero: false,
  enableLeadPopup: false,
  minimumOrderValue: 0,
  voucherPrefix: 'ORD-',
  currentVoucherNumber: 1,
  copyVoucherAfterSaving: false,
  gstScheme: 'none',
  taxType: 'inclusive',
  lockTaxToggle: false,
  enableRounding: false,
  roundingInterval: 1,
  enforceExactMRP: false,
  hidePrice: false,
  cartInsertionOrder: 'top',
  requireApproval: false,
  enableItemWiseDiscount: false,
  enableDiscount2: false,
  hideOutOfStock: false,
  enableTransportDetails: false,
  enableCustomerPricing: false,
  offers: [],
  catalogueLayout: 'detailed',
});

/* ────────────────────────────────────────────────────────────────────────────
   ToggleRow is exported and may be used by other settings pages, so it is left
   exactly as it was. The Catalogue Sales Settings page below uses its own <Opt> row.
   ──────────────────────────────────────────────────────────────────────────── */
export interface ToggleRowProps {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  tooltip?: string;
  disabled?: boolean;
  icon?: React.ReactNode;
}

export const ToggleRow: React.FC<ToggleRowProps> = ({
  id, label, description, checked, onChange, tooltip, disabled = false, icon
}) => (
  <div className={`flex items-start justify-between gap-4 rounded-sm bg-gray-50/60 border border-gray-100 p-3.5 md:p-4 ${disabled ? 'opacity-50 pointer-events-none' : ''}`}>
    <div className="min-w-0 flex gap-3">
      {icon && (
        <span className="mt-0.5 shrink-0 text-[#F97316]">{icon}</span>
      )}
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <label htmlFor={id} className="text-sm font-semibold text-gray-800 leading-5">{label}</label>
          <InfoTooltip text={tooltip || description} />
        </div>
      </div>
    </div>
    <label htmlFor={id} className="relative inline-flex cursor-pointer items-center">
      <input
        id={id}
        type="checkbox"
        className="peer sr-only"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="h-6 w-11 rounded-full bg-gray-300 transition peer-checked:bg-[#F97316]" />
      <span className="absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white transition peer-checked:translate-x-5" />
    </label>
  </div>
);

/* ────────────────────────────────────────────────────────────────────────────
   SELLAR design tokens (Catalogue orange accent) as Tailwind class strings.
   No embedded <style> / CSS string any more — everything is Tailwind utilities.

   canvas #fff7ed · surface #fff · sunken #fff3e6 · inverse/ink #0f172b
   muted #45556c · subtle #5b6b86 · border #f6e3d0 · control border #7a8aa3
   primary #F97316 (hover #EA580C) · primary text #C2410C · primary soft #ffedd5
   ──────────────────────────────────────────────────────────────────────────── */
const ROOT_BASE =
  "bg-[#fff7ed] font-['Poppins',system-ui,-apple-system,'Segoe_UI',sans-serif] text-sm leading-[22px] text-[#0f172b] antialiased";

const CARD_SHADOW = 'shadow-[0_1px_2px_rgba(124,58,0,.05),0_2px_6px_rgba(124,58,0,.06)]';
const FLOAT_SHADOW = 'shadow-[0_10px_28px_rgba(124,58,0,.14),0_2px_6px_rgba(124,58,0,.08)]';
const FOCUS_RING =
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#F97316]';

const FIELD =
  'flex h-10 items-center gap-2 border border-[#7a8aa3] bg-white px-3 rounded-sm focus-within:outline focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-[#F97316]';
const FIELD_INPUT =
  'min-w-0 flex-1 border-0 bg-transparent text-sm text-[#0f172b] outline-none placeholder:text-[#5b6b86]';
const FIELD_LABEL = 'mb-1 flex items-center gap-2 text-xs font-medium text-[#45556c]';

const BTN_BASE =
  'inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-sm border border-transparent px-4 text-sm font-medium leading-5 transition-colors';
const BTN_PRIMARY = `${BTN_BASE} bg-[#F97316] text-white hover:bg-[#EA580C] disabled:cursor-not-allowed disabled:opacity-[.45] disabled:hover:bg-[#F97316] ${FOCUS_RING}`;
const BTN_SECONDARY = `${BTN_BASE} border-[#7a8aa3] bg-white text-[#0f172b] hover:bg-[#fff3e6] ${FOCUS_RING}`;

// Small "example / preview" pill. <b> inside is bold + tabular numbers.
const PREVIEW =
  'mt-2 inline-flex flex-wrap items-center gap-1.5 bg-[#fff3e6] px-3 py-2 text-xs leading-[18px] text-[#45556c] rounded-sm [&_b]:font-semibold [&_b]:tabular-nums [&_b]:text-[#0f172b]';

/* ── Presentational building blocks ────────────────────────────────────────── */
// UI-only: the search box filters which option rows are shown on screen.
const SettingsSearchContext = React.createContext<string>('');
const SectionTextContext = React.createContext<string>('');

interface SectionProps {
  id: string;
  title: string;
  subtitle: string;
  icon: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}

const Section: React.FC<SectionProps> = ({ id, title, subtitle, icon, action, children, className = '' }) => (
  <section
    id={id}
    className={`min-w-0 scroll-mt-[132px] overflow-hidden border border-[#f6e3d0] bg-white p-0 rounded-sm lg:scroll-mt-[88px] ${CARD_SHADOW} ${className}`}
  >
    <div className="flex items-center gap-3 border-b border-[#f6e3d0] px-3.5 py-3 lg:px-[18px] lg:py-3.5">
      <span className="inline-grid h-8 w-8 flex-none place-items-center bg-[#ffedd5] text-[#C2410C] rounded-sm">
        {icon}
      </span>
      <div className="min-w-0">
        <b className="block text-[15px] font-semibold leading-[22px] lg:text-base">{title}</b>
        <small className="block text-xs font-normal leading-[18px] text-[#5b6b86]">{subtitle}</small>
      </div>
      {action && <div className="ml-auto flex-none">{action}</div>}
    </div>
    <SectionTextContext.Provider value={`${title} ${subtitle}`}>{children}</SectionTextContext.Provider>
  </section>
);

interface OptProps {
  id?: string;
  label: string;
  description?: string;
  icon?: React.ReactNode;
  checked?: boolean;
  onChange?: (checked: boolean) => void;
  disabled?: boolean;
  children?: React.ReactNode;
}

const Opt: React.FC<OptProps> = ({ id, label, description, icon, checked, onChange, disabled = false, children }) => {
  const query = useContext(SettingsSearchContext).trim().toLowerCase();
  const sectionText = useContext(SectionTextContext);
  if (query && !`${label} ${description ?? ''} ${sectionText}`.toLowerCase().includes(query)) return null;
  const hasSwitch = Boolean(id && onChange);
  return (
    <div
      data-opt
      className={`grid items-center gap-x-4 gap-y-1.5 border-b border-[#f6e3d0] px-3.5 py-3 last:border-b-0 lg:px-[18px] lg:py-3.5 ${hasSwitch ? 'grid-cols-[minmax(0,1fr)_auto]' : 'grid-cols-[minmax(0,1fr)]'
        } ${disabled ? 'pointer-events-none opacity-[.45]' : ''}`}
    >
      <div className="min-w-0">
        <div className="flex items-center gap-2 text-sm font-medium">
          {icon && <span className="inline-grid text-[#45556c]">{icon}</span>}
          {hasSwitch ? <label htmlFor={id} className="cursor-pointer">{label}</label> : <span>{label}</span>}
        </div>
        {description && <p className="mb-0 mt-0.5 text-xs leading-[18px] text-[#5b6b86]">{description}</p>}
      </div>
      {hasSwitch && (
        <label className="relative inline-flex flex-none cursor-pointer" htmlFor={id}>
          <input
            id={id}
            type="checkbox"
            className="peer absolute inset-0 m-0 h-full w-full cursor-pointer opacity-0"
            checked={checked ?? false}
            onChange={(e) => onChange!(e.target.checked)}
          />
          <span
            aria-hidden="true"
            className="relative block h-[22px] w-10 rounded-full bg-[#7a8aa3] transition-colors after:absolute after:left-[3px] after:top-[3px] after:h-4 after:w-4 after:rounded-full after:bg-white after:shadow-[0_1px_2px_rgba(0,0,0,.2)] after:transition-transform after:content-[''] peer-checked:bg-[#F97316] peer-checked:after:translate-x-[18px] peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[#F97316]"
          />
        </label>
      )}
      {children && <div className="col-span-full">{children}</div>}
    </div>
  );
};

/* Segmented control */
const SegGroup: React.FC<{ large?: boolean; children: React.ReactNode }> = ({ large, children }) => (
  <div
    role="group"
    className={`max-w-full gap-0.5 border border-[#f6e3d0] bg-[#fff3e6] p-[3px] rounded-sm ${large ? 'flex' : 'inline-flex'}`}
  >
    {children}
  </div>
);

const SegBtn: React.FC<{ active: boolean; large?: boolean; onClick: () => void; children: React.ReactNode }> = ({
  active, large, onClick, children,
}) => (
  <button
    type="button"
    aria-pressed={active}
    onClick={onClick}
    className={`cursor-pointer border-0 font-medium rounded-sm ${FOCUS_RING} ${large ? 'h-9 min-w-0 flex-1 px-1.5 text-xs leading-4 sm:px-3 sm:text-sm' : 'h-7 px-3 text-xs'
      } ${active
        ? large
          ? 'bg-[#0f172b] text-white'
          : `bg-white text-[#C2410C] ${CARD_SHADOW}`
        : 'bg-transparent text-[#45556c]'
      }`}
  >
    {children}
  </button>
);

/* ── Catalogue view previews (static mini wireframes, UI only) ─────────────── */
const PreviewShell: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div aria-hidden="true" className="pointer-events-none overflow-hidden rounded-sm border border-[#f6e3d0] bg-[#fff7ed]">
    <div className="flex h-3.5 items-center gap-1 border-b border-[#f6e3d0] bg-white px-1.5">
      <span className="h-1.5 w-1.5 rounded-sm bg-[#ffedd5]" />
      <span className="h-1 w-8 rounded-full bg-[#f6e3d0]" />
      <span className="ml-auto h-1.5 w-5 rounded-sm border border-[#f6e3d0]" />
    </div>
    <div className="grid gap-1.5 p-1.5">{children}</div>
  </div>
);

const DetailedPreview: React.FC = () => (
  <PreviewShell>
    {/* banner */}
    <div className="flex h-10 flex-col justify-center gap-1 rounded-sm bg-gradient-to-r from-[#F97316] to-[#fdba74] px-2">
      <span className="h-1.5 w-16 rounded-full bg-white" />
      <span className="h-1 w-10 rounded-full bg-white/70" />
      <span className="h-1.5 w-6 rounded-sm bg-white" />
    </div>
    {/* round category tiles */}
    <div className="grid grid-cols-5 gap-1">
      {Array.from({ length: 5 }).map((_, i) => (
        <span key={i} className="aspect-square rounded-sm bg-[#ffedd5]" />
      ))}
    </div>
    {/* pinned products */}
    <span className="h-1.5 w-12 rounded-full bg-[#0f172b]/70" />
    <div className="grid grid-cols-3 gap-1">
      {Array.from({ length: 3 }).map((_, i) => (
        <div key={i} className="grid gap-0.5 rounded-sm border border-[#f6e3d0] bg-white p-0.5">
          <span className="aspect-square rounded-sm bg-[#ffedd5]" />
          <span className="h-0.5 w-full rounded-full bg-[#f6e3d0]" />
          <span className="h-1.5 w-full rounded-sm border border-[#F97316]" />
        </div>
      ))}
    </div>
    {/* facts strip */}
    <div className="grid grid-cols-4 gap-1 rounded-sm border border-[#f6e3d0] bg-white p-1">
      {Array.from({ length: 4 }).map((_, i) => (
        <span key={i} className="flex items-center gap-0.5">
          <span className="h-1.5 w-1.5 rounded-full bg-[#F97316]" />
          <span className="h-0.5 flex-1 rounded-full bg-[#f6e3d0]" />
        </span>
      ))}
    </div>
  </PreviewShell>
);

const SimplePreview: React.FC = () => (
  <PreviewShell>
    {/* centered heading + underline */}
    <div className="grid justify-items-center gap-0.5 pt-0.5">
      <span className="h-1.5 w-16 rounded-full bg-[#0f172b]/70" />
      <span className="h-0.5 w-5 rounded-full bg-[#F97316]" />
    </div>
    {/* category collage cards */}
    <div className="grid grid-cols-3 gap-1">
      {Array.from({ length: 6 }).map((_, i) => (
        <div key={i} className="grid gap-0.5 rounded-sm border border-[#f6e3d0] bg-white p-0.5">
          <span className="grid aspect-square grid-cols-2 gap-px overflow-hidden rounded-sm bg-white">
            <span className="bg-[#ffedd5]" />
            <span className="bg-[#fdba74]/60" />
            <span className="bg-[#fdba74]/60" />
            <span className="bg-[#ffedd5]" />
          </span>
          <span className="flex items-center justify-between">
            <span className="h-0.5 w-5 rounded-full bg-[#C2410C]" />
            <span className="h-2 w-2 rounded-full bg-[#F97316]" />
          </span>
        </div>
      ))}
    </div>
  </PreviewShell>
);

const LayoutChoice: React.FC<{
  active: boolean;
  title: string;
  hint: string;
  onClick: () => void;
  children: React.ReactNode;
}> = ({ active, title, hint, onClick, children }) => (
  <button
    type="button"
    role="radio"
    aria-checked={active}
    onClick={onClick}
    className={`relative flex min-w-0 cursor-pointer flex-col gap-2 rounded-sm border-2 p-2 text-left transition-colors ${FOCUS_RING} ${active ? 'border-[#F97316] bg-[#fff7ed]' : 'border-[#f6e3d0] bg-white hover:border-[#7a8aa3]'
      }`}
  >
    {active && (
      <span className="absolute right-3.5 top-3.5 z-10 inline-grid h-5 w-5 place-items-center rounded-full bg-[#F97316] text-white shadow-sm">
        <FiCheck size={12} />
      </span>
    )}
    {children}
    <span className="px-0.5 pb-0.5">
      <b className="block text-[13px] font-semibold leading-5 text-[#0f172b]">{title}</b>
      <span className="block text-xs leading-[18px] text-[#5b6b86]">{hint}</span>
    </span>
  </button>
);

const NAV_SECTIONS: { id: string; label: string; icon: React.ReactNode }[] = [
  { id: 'pricing', label: 'Pricing & tax', icon: <Percent size={16} strokeWidth={1.75} /> },
  { id: 'offers', label: 'Offers', icon: <Ticket size={16} strokeWidth={1.75} /> },
  { id: 'inventory', label: 'Inventory & stock', icon: <PackageX size={16} strokeWidth={1.75} /> },
  { id: 'access', label: 'Customer access', icon: <ShieldCheck size={16} strokeWidth={1.75} /> },
  { id: 'order', label: 'Order & delivery', icon: <ClipboardList size={16} strokeWidth={1.75} /> },
  { id: 'voucher', label: 'Voucher numbering', icon: <Hash size={16} strokeWidth={1.75} /> },
];

const ico = (Icon: React.ComponentType<{ size?: number; strokeWidth?: number }>) => <Icon size={16} strokeWidth={1.75} />;

const OfferField: React.FC<{ label: string; className?: string; children: React.ReactNode }> = ({ label, className, children }) => (
  <div className={className}>
    <label className={FIELD_LABEL}>{label}</label>
    {children}
  </div>
);

// Display-only helper for the rounding example line.
const formatRupees = (n: number) =>
  `₹${Number.isInteger(n)
    ? n.toLocaleString('en-IN')
    : n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const CatalogueSalesSettings: React.FC = () => {
  const { currentUser } = useAuth();
  const isLite = isLitePlan(currentUser?.plan);

  const [settings, setSettings] = useState<CatalogueSalesSettings | null>(null);
  const loadedVoucherNumber = useRef<number | undefined>(undefined); // value at load time
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [modal, setModal] = useState<{ message: string; type: State } | null>(null);

  // GST number prompt states
  const [showGstModal, setShowGstModal] = useState<boolean>(false);
  const [gstNumberInput, setGstNumberInput] = useState<string>('');
  const [pendingGstScheme, setPendingGstScheme] = useState<'regular' | 'composition' | null>(null);

  // UI only: which section nav item is highlighted
  const [activeSection, setActiveSection] = useState<string>('pricing');

  // UI only: search box
  const [query, setQuery] = useState<string>('');
  const [noMatch, setNoMatch] = useState<boolean>(false);
  const formRef = useRef<HTMLFormElement>(null);
  const [searchOpen, setSearchOpen] = useState<boolean>(false); // phone only: search row open/closed

  // Offers: items for the "selected products" picker
  const [allItems, setAllItems] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    if (!currentUser?.companyId) return;
    getItemsByCompany(currentUser.companyId)
      .then((list) => setAllItems(list.map((i) => ({ id: String(i.id), name: i.name }))))
      .catch((e) => console.error('Failed to load items for offers:', e));
  }, [currentUser?.companyId]);

  const addOffer = () =>
    setSettings((prev) => prev && ({
      ...prev,
      offers: [...(prev.offers ?? []), {
        id: `offer_${Date.now()}`, title: '', description: '', discountType: 'flat', discountValue: 0,
        minOrderValue: 0, minQty: 0, scope: 'cart', itemIds: [], startDate: '', endDate: '',
        perCustomerLimit: 0, totalLimit: 0, usedCount: 0, active: true,
      } as StoreOffer],
    }));
  const updateOffer = (id: string, patch: Partial<StoreOffer>) =>
    setSettings((prev) => prev && ({ ...prev, offers: (prev.offers ?? []).map((o) => (o.id === id ? { ...o, ...patch } : o)) }));
  const removeOffer = (id: string) =>
    setSettings((prev) => prev && ({ ...prev, offers: (prev.offers ?? []).filter((o) => o.id !== id) }));

  useEffect(() => {
    if (!currentUser?.companyId) {
      setIsLoading(true);
      return;
    }

    const fetchOrCreateSettings = async () => {
      setIsLoading(true);
      const companyId = currentUser.companyId!;

      const settingsDocRef = doc(db, 'companies', companyId, 'settings', 'catalogue-sales-settings');

      try {
        const docSnap = await getDoc(settingsDocRef);
        const defaultSettings = getDefaultCatalogueSalesSettings(companyId);

        if (docSnap.exists()) {
          const merged = { ...defaultSettings, ...docSnap.data() } as CatalogueSalesSettings;
          // Show the real next free number (skip numbers already used by an order)
          let n = merged.currentVoucherNumber ?? 1;
          for (let i = 0; i < 50; i++) {
            const reg = await getDoc(doc(db, 'companies', companyId, 'orderInvoiceRegistry',
              encodeURIComponent(`${merged.voucherPrefix ?? 'ORD-'}${n}`)));
            if (!reg.exists()) break;
            n++;
          }
          merged.currentVoucherNumber = n;
          loadedVoucherNumber.current = n;
          setSettings(merged);
        } else {
          await setDoc(settingsDocRef, defaultSettings);
          setSettings(defaultSettings);
        }
      } catch (err) {
        console.error('Failed to fetch/create catalogue sales settings:', err);
        setModal({ message: 'Failed to load settings.', type: State.ERROR });
      } finally {
        setIsLoading(false);
      }
    };

    fetchOrCreateSettings();
  }, [currentUser?.companyId]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!currentUser?.companyId || !settings) {
      setModal({ message: 'Error: Missing data.', type: State.ERROR });
      return;
    }

    const badOffer = (settings.offers ?? []).find((o) =>
      !(o.discountValue > 0) ||
      (o.discountType === 'percent' && o.discountValue > 100) ||
      (o.startDate && o.endDate && o.startDate > o.endDate) ||
      (o.scope === 'items' && o.itemIds.length === 0));
    if (badOffer) {
      setModal({ message: `Offer "${offerTitle(badOffer)}" is incomplete. Check discount value, dates and selected products.`, type: State.ERROR });
      return;
    }

    setIsSaving(true);
    try {
      const companyId = currentUser.companyId;
      const docRef = doc(db, 'companies', companyId, 'settings', 'catalogue-sales-settings');

      // Order-limit fields yahan se nahi likhte: unhe sirf Order Limits modal badalta hai.
      // Warna is page ki purani copy modal ki saved limits ko overwrite kar deti.
      const { enableOrderLimits, maxOrderQtyAll, maxOrderQtyByCategory, maxOrderQtyByItem, currentVoucherNumber, ...rest } = settings;
      // Counter sirf tab likho jab user ne khud "Next Voucher Number" badla ho.
      // Warna is page ki purani copy checkout ke counter ko peeche kar deti hai.
      const counterEdited = currentVoucherNumber !== loadedVoucherNumber.current;
      // usedCount checkout badhata hai: is page ki purani copy usse overwrite na kare
      const freshSnap = await getDoc(docRef);
      const liveUsed = new Map<string, number>(
        ((freshSnap.data()?.offers ?? []) as StoreOffer[]).map((o) => [o.id, o.usedCount ?? 0])
      );
      await setDoc(docRef, {
        ...rest,
        offers: (rest.offers ?? []).map((o) => ({ ...o, usedCount: liveUsed.get(o.id) ?? 0 })),
        ...(counterEdited ? { currentVoucherNumber } : {}),
        companyId,
        settingType: 'catalogueSales',
        updatedAt: new Date()
      }, { merge: true });


      setModal({ message: 'Settings saved successfully!', type: State.SUCCESS });
    } catch (err) {
      console.error('Failed to save settings:', err);
      setModal({ message: 'Failed to save settings. Please try again.', type: State.ERROR });
    } finally {
      setIsSaving(false);
    }
  };

  const handleChange = (field: keyof CatalogueSalesSettings, value: string | number | boolean) => {
    if (!settings) return;

    const numericFields: (keyof CatalogueSalesSettings)[] = [
      'defaultCartQuantity',
      'minimumOrderValue',
      'currentVoucherNumber',
      'roundingInterval',
    ];

    if (numericFields.includes(field)) {
      const numValue = parseFloat(String(value));
      setSettings({ ...settings, [field]: isNaN(numValue) ? 0 : Math.max(0, numValue) });
    } else {
      setSettings({ ...settings, [field]: value });
    }
  };

  const handleCheckboxChange = (field: keyof CatalogueSalesSettings, checked: boolean) => {
    if (settings) {
      setSettings({ ...settings, [field]: checked });
    }
  };

  // Checks business_info for an existing GST number before allowing scheme change
  const checkAndPromptGst = async (newScheme: 'regular' | 'composition') => {
    if (!currentUser?.companyId) return;
    try {
      const companyId = currentUser.companyId;
      const businessInfoRef = doc(db, 'companies', companyId, 'business_info', companyId);
      const snap = await getDoc(businessInfoRef);
      const existingGst = snap.exists() ? snap.data().gstin : undefined;

      if (!existingGst) {
        setPendingGstScheme(newScheme);
        setGstNumberInput('');
        setShowGstModal(true);
      } else {
        handleChange('gstScheme', newScheme);
      }
    } catch (err) {
      console.error('Failed to check business GST info:', err);
      setModal({ message: 'Failed to verify GST details.', type: State.ERROR });
    }
  };

  // Saves entered GST number to business_info and applies the pending scheme
  const handleGstNumberSave = async () => {
    if (!currentUser?.companyId || !pendingGstScheme) return;
    const trimmed = gstNumberInput.trim().toUpperCase();

    if (trimmed.length !== 15) {
      setModal({ message: 'GST number must be exactly 15 characters.', type: State.ERROR });
      return;
    }

    try {
      const companyId = currentUser.companyId;
      const businessInfoRef = doc(db, 'companies', companyId, 'business_info', companyId);
      await setDoc(businessInfoRef, { gstin: trimmed, updatedAt: serverTimestamp() }, { merge: true });

      handleChange('gstScheme', pendingGstScheme);
      setShowGstModal(false);
      setPendingGstScheme(null);
    } catch (err) {
      console.error('Failed to save GST number:', err);
      setModal({ message: 'Failed to save GST number.', type: State.ERROR });
    }
  };

  // UI only: show an empty message when the search matches no option row
  useEffect(() => {
    const hasQuery = query.trim().length > 0;
    const none = hasQuery && !formRef.current?.querySelector('[data-opt]');
    setNoMatch((prev) => (prev === none ? prev : none));
  });

  // UI only: smooth-scroll to a section and highlight its nav item
  const goToSection = (id: string) => {
    setActiveSection(id);
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  if (isLoading || !settings) {
    return (
      <div className={ROOT_BASE}>
        <div className="flex min-h-screen flex-col items-center justify-center text-[#45556c]">
          <Spinner />
          <p className="mt-4">Loading settings...</p>
        </div>
      </div>
    );
  }
  // Display-only preview for the rounding example line

  // Display-only preview for the rounding example line
  const roundingStep = Number(settings.roundingInterval ?? 1) || 1;
  const roundedExample = Math.round(946.7 / roundingStep) * roundingStep;

  return (
    <div className={`${ROOT_BASE} flex min-h-screen w-full flex-col`}>
      {modal && <Modal message={modal.message} onClose={() => setModal(null)} type={modal.type} theme="catalogue" />}

      {showGstModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[rgba(15,23,43,.45)] p-4">
          <div
            className={`grid w-full max-w-[400px] gap-3.5 bg-white p-5 rounded-sm ${FLOAT_SHADOW}`}
            role="dialog"
            aria-modal="true"
            aria-labelledby="gst-title"
          >
            <h3 id="gst-title" className="m-0 text-lg font-semibold leading-[26px]">Enter GST number</h3>
            <p className="m-0 text-[13px] leading-5 text-[#45556c]">
              GST number is required to enable this tax scheme. This will be saved to your business profile.
            </p>
            <div>
              <label htmlFor="gst-number" className={FIELD_LABEL}>GST number</label>
              <div className={FIELD}>
                <input
                  id="gst-number"
                  type="text"
                  className={FIELD_INPUT}
                  value={gstNumberInput}
                  onChange={(e) => setGstNumberInput(e.target.value.toUpperCase().slice(0, 15))}
                  placeholder="e.g., 22AAAAA0000A1Z5"
                  maxLength={15}
                  autoFocus
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-0.5">
              <button
                type="button"
                onClick={() => { setShowGstModal(false); setPendingGstScheme(null); }}
                className={BTN_SECONDARY}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleGstNumberSave}
                className={BTN_PRIMARY}
              >
                Save & continue
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Header + (mobile) section chips */}
      <div className="sticky top-0 z-30 border-b border-[#f6e3d0] bg-white">
        <div className="flex h-14 items-center gap-3 px-2 md:h-auto md:px-6 md:py-3.5">
          <div className="flex-shrink-0">
            <BackButton />
          </div>

          <div className="min-w-0 flex-1">
            <div className="hidden text-xs leading-[18px] text-[#5b6b86] md:block">Settings /</div>
            <h1 className="m-0 text-lg font-semibold leading-6 text-[#0f172b] md:text-[22px] md:leading-[30px]">
              Sales settings
            </h1>
          </div>

          {/* Desktop search field */}
          <label className="hidden h-[38px] w-[300px] items-center gap-2 rounded-sm border border-[#7a8aa3] bg-white px-3 text-[#5b6b86] focus-within:outline focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-[#F97316] md:flex">
            <Search size={16} strokeWidth={1.75} aria-hidden="true" className="flex-none" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape') setQuery(''); }}
              placeholder="Find a setting — e.g. GST, stock, prefix"
              aria-label="Find a setting"
              className="min-w-0 flex-1 border-0 bg-transparent text-sm text-[#0f172b] outline-none placeholder:text-[#5b6b86]"
            />
          </label>

          {/* Mobile search toggle */}
          <button
            type="button"
            aria-label="Search"
            onClick={() => {
              setSearchOpen((o) => !o);
              if (searchOpen) setQuery('');
            }}
            className="inline-grid h-10 w-10 place-items-center rounded-sm text-[#45556c] hover:bg-[#fff3e6] md:hidden"
          >
            <Search size={20} strokeWidth={1.75} />
          </button>
        </div>

        {/* Mobile search field */}
        {searchOpen && (
          <div className="px-4 pb-3 md:hidden">
            <label className="flex h-10 items-center gap-2 rounded-sm border border-[#7a8aa3] bg-white px-3 text-[#5b6b86]">
              <Search size={16} strokeWidth={1.75} aria-hidden="true" className="flex-none" />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Find a setting"
                aria-label="Find a setting"
                className="min-w-0 flex-1 border-0 bg-transparent text-sm text-[#0f172b] outline-none placeholder:text-[#5b6b86]"
              />
            </label>
          </div>
        )}

        <div
          className="flex gap-1.5 overflow-x-auto border-t border-[#f6e3d0] px-4 py-2.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden lg:hidden"
          role="group"
          aria-label="Jump to section"
        >
          {NAV_SECTIONS.map((s) => (
            <button
              key={s.id}
              type="button"
              aria-pressed={activeSection === s.id}
              onClick={() => goToSection(s.id)}
              className={`inline-flex h-[30px] flex-none cursor-pointer items-center whitespace-nowrap border px-3 text-xs font-medium rounded-sm ${FOCUS_RING} ${activeSection === s.id
                ? 'border-[#0f172b] bg-[#0f172b] text-white'
                : 'border-[#7a8aa3] bg-white text-[#45556c]'
                }`}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>

      <main className="min-h-0 w-full flex-grow box-border px-3 pb-44 pt-3 sm:px-4 sm:pt-4 md:pb-6 lg:px-6 lg:pt-6">
        <SettingsSearchContext.Provider value={query}>
          <div className="mx-auto grid max-w-[1120px] grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-[220px_minmax(0,1fr)]">
            {/* Left section navigation (desktop) */}
            <nav className="sticky top-24 hidden gap-0.5 self-start rounded-sm lg:grid" aria-label="Sales settings sections">
              {NAV_SECTIONS.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  aria-current={activeSection === s.id}
                  onClick={() => goToSection(s.id)}
                  className={`flex w-full cursor-pointer items-center gap-2.5 border-0 px-3 py-2 text-left text-[13px] font-medium rounded-sm ${activeSection === s.id
                    ? 'bg-[#ffedd5] text-[#C2410C]'
                    : 'bg-transparent text-[#45556c] hover:bg-white hover:text-[#0f172b]'
                    }`}
                >
                  {s.icon}
                  {s.label}
                </button>
              ))}
              <div className="p-3 text-xs leading-[18px] text-[#5b6b86]">Changes save only when you press Save.</div>
            </nav>

            <form
              ref={formRef}
              onSubmit={handleSave}
              className={`grid min-w-0 content-start gap-3 lg:gap-4 ${query.trim() ? '[&_section:not(:has([data-opt]))]:hidden' : ''
                }`}
            >
              {noMatch && (
                <div className={`min-w-0 border border-[#f6e3d0] bg-white px-4 py-10 text-center text-[#45556c] rounded-sm ${CARD_SHADOW}`}>
                  <b className="mb-1 block text-[15px] font-semibold text-[#0f172b]">No setting found</b>
                  Try a different word — for example “discount”, “GST” or “stock”.
                </div>
              )}

              {/* Pricing & Tax */}
              <Section
                id="pricing"
                title="Pricing & tax"
                subtitle="Discounts and GST scheme"
                icon={<Percent size={18} strokeWidth={1.75} />}
                action={
                  <ResetSettingsButton<CatalogueSalesSettings>
                    defaults={getDefaultCatalogueSalesSettings(currentUser?.companyId ?? '')}
                    onReset={(defaults) =>
                      setSettings((prev) =>
                        prev
                          ? {
                            ...defaults,
                            // Preserve tax/GST settings — Reset to Default should NOT touch these
                            gstScheme: prev.gstScheme,
                            taxType: prev.taxType,
                            lockTaxToggle: prev.lockTaxToggle,
                            // Order numbering bhi preserve: reset se counter 1 par nahi jana chahiye
                            voucherPrefix: prev.voucherPrefix,
                            currentVoucherNumber: prev.currentVoucherNumber,
                          }
                          : defaults
                      )
                    }
                  />
                }
              >
                <Opt
                  id="item-discount"
                  label="Enable Item-wise Discount"
                  description="Allow discounts to be applied to individual cart items."
                  icon={ico(Percent)}
                  checked={settings.enableItemWiseDiscount ?? false}
                  onChange={(checked) => handleCheckboxChange('enableItemWiseDiscount', checked)}
                />
                <Opt
                  id="item-discount-2"
                  label="Enable Second Discount (Disc2)"
                  description="Adds a compounding second discount field (Disc2%) in the order edit cart, on top of the existing item discount."
                  icon={ico(Percent)}
                  checked={settings.enableDiscount2 ?? false}
                  onChange={(checked) => handleCheckboxChange('enableDiscount2', checked)}
                  disabled={!settings.enableItemWiseDiscount}
                />
                <Opt
                  id="customer-pricing"
                  label="Customer-wise fixed discount"
                  description="Give regular customers their agreed discount (set it in Party pricing). In the order edit screen, their discount replaces the item's own discount. Undo puts the normal prices back."
                  icon={ico(BadgePercent)}
                  checked={settings.enableCustomerPricing ?? false}
                  onChange={(checked) => handleCheckboxChange('enableCustomerPricing', checked)}
                />

                {/* GST Scheme */}
                <Opt
                  label="GST Scheme"
                  description="Select the applicable GST tax scheme for your business."
                  icon={ico(FileText)}
                >
                  <SegGroup large>
                    {[
                      { label: 'None', value: 'none' },
                      { label: 'Regular GST', value: 'regular' },
                      { label: 'Composition', value: 'composition' },
                    ].map((opt) => (
                      <SegBtn
                        key={opt.value}
                        large
                        active={settings.gstScheme === opt.value}
                        onClick={() => {
                          if (opt.value !== 'none' && settings.gstScheme === 'none') {
                            checkAndPromptGst(opt.value as 'regular' | 'composition');
                          } else {
                            handleChange('gstScheme', opt.value);
                          }
                        }}
                      >
                        {opt.label}
                      </SegBtn>
                    ))}
                  </SegGroup>
                </Opt>

                {/* Tax Calculation — only for Regular GST */}
                {settings.gstScheme === 'regular' && (
                  <Opt
                    label="Tax Calculation"
                    description="Choose if your item prices include or exclude GST."
                    icon={ico(Percent)}
                  >
                    <SegGroup large>
                      <SegBtn
                        large
                        active={(settings.taxType || 'exclusive') === 'exclusive'}
                        onClick={() => handleChange('taxType', 'exclusive')}
                      >
                        Tax Exclusive — Sales Price excludes GST
                      </SegBtn>
                      <SegBtn
                        large
                        active={(settings.taxType || 'exclusive') === 'inclusive'}
                        onClick={() => handleChange('taxType', 'inclusive')}
                      >
                        Tax Inclusive — Sales Price includes GST
                      </SegBtn>
                    </SegGroup>
                  </Opt>
                )}

                {/* Round off */}
                <Opt
                  id="enable-rounding"
                  label="Round off"
                  description="Round the sale price shown on the catalogue and in the PDF."
                  icon={ico(ArrowDownUp)}
                  checked={settings.enableRounding ?? false}
                  onChange={(checked) => handleCheckboxChange('enableRounding', checked)}
                >
                  {settings.enableRounding && (
                    <>
                      <div className="mb-1.5 text-xs leading-[18px] text-[#5b6b86]">Round to the nearest</div>
                      <SegGroup>
                        {[0.01, 0.1, 0.5, 1, 5, 10].map((value) => (
                          <SegBtn
                            key={value}
                            active={Number(settings.roundingInterval ?? 1) === value}
                            onClick={() => handleChange('roundingInterval', value)}
                          >
                            {value.toFixed(2)}
                          </SegBtn>
                        ))}
                      </SegGroup>
                      <div className={PREVIEW}>
                        {formatRupees(946.7)} → <b>{formatRupees(roundedExample)}</b>
                      </div>
                    </>
                  )}
                </Opt>
              </Section>

              {/* Offers (shown on product pages) */}
              <Section
                id="offers"
                title="Offers"
                subtitle="Shown on product pages"
                icon={<Ticket size={18} strokeWidth={1.75} />}
                action={<button type="button" onClick={addOffer} className={BTN_SECONDARY}><Plus size={16} />Add offer</button>}
              >
                {(settings.offers ?? []).length === 0 && (
                  <Opt label="No offers yet" description="Add an offer like “Flat ₹75 off on orders above ₹15000”." />
                )}
                {(settings.offers ?? []).map((o) => (
                  <Opt
                    key={o.id}
                    id={`offer-active-${o.id}`}
                    label={offerTitle(o)}
                    description={o.active ? 'Active' : 'Hidden from customers'}
                    icon={ico(Ticket)}
                    checked={o.active}
                    onChange={(c) => updateOffer(o.id, { active: c })}
                  >
                    <div className="grid gap-3 pt-2 md:grid-cols-2">
                      <OfferField label="Title (optional)">
                        <div className={FIELD}><input className={FIELD_INPUT} value={o.title} placeholder="FLAT ₹75 OFF"
                          onChange={(e) => updateOffer(o.id, { title: e.target.value })} /></div>
                      </OfferField>
                      <OfferField label="Description (optional)">
                        <div className={FIELD}><input className={FIELD_INPUT} value={o.description} placeholder="Order above ₹15000 and get ₹75 off"
                          onChange={(e) => updateOffer(o.id, { description: e.target.value })} /></div>
                      </OfferField>

                      <div className="grid grid-cols-2 gap-3 md:col-span-2">
                        <OfferField label="Discount type">
                          <SegGroup>
                            <SegBtn active={o.discountType === 'flat'} onClick={() => updateOffer(o.id, { discountType: 'flat' })}>Flat ₹</SegBtn>
                            <SegBtn active={o.discountType === 'percent'} onClick={() => updateOffer(o.id, { discountType: 'percent' })}>Percent %</SegBtn>
                          </SegGroup>
                        </OfferField>
                        <OfferField label={o.discountType === 'percent' ? 'Discount (%)' : 'Discount (₹)'}>
                          <div className={FIELD}><input type="number" min="0" className={FIELD_INPUT} value={o.discountValue || ''}
                            onWheel={(e) => (e.target as HTMLInputElement).blur()}
                            onChange={(e) => updateOffer(o.id, { discountValue: Math.max(0, Number(e.target.value) || 0) })} /></div>
                        </OfferField>
                      </div>

                      <div className="grid grid-cols-2 gap-3 md:col-span-2">
                        <OfferField label="Min. order value (₹)">
                          <div className={FIELD}><input type="number" min="0" className={FIELD_INPUT} value={o.minOrderValue || ''} placeholder="0"
                            onWheel={(e) => (e.target as HTMLInputElement).blur()}
                            onChange={(e) => updateOffer(o.id, { minOrderValue: Math.max(0, Number(e.target.value) || 0) })} /></div>
                        </OfferField>
                        <OfferField label="Min. quantity">
                          <div className={FIELD}><input type="number" min="0" className={FIELD_INPUT} value={o.minQty || ''} placeholder="0"
                            onWheel={(e) => (e.target as HTMLInputElement).blur()}
                            onChange={(e) => updateOffer(o.id, { minQty: Math.max(0, Number(e.target.value) || 0) })} /></div>
                        </OfferField>
                      </div>

                      <OfferField label="Applies on" className="md:col-span-2">
                        <SegGroup>
                          <SegBtn active={o.scope === 'cart'} onClick={() => updateOffer(o.id, { scope: 'cart' })}>Whole cart</SegBtn>
                          <SegBtn active={o.scope === 'items'} onClick={() => updateOffer(o.id, { scope: 'items' })}>Selected products</SegBtn>
                        </SegGroup>
                      </OfferField>
                      {o.scope === 'items' && (
                        <div className="max-h-44 overflow-y-auto rounded-sm border border-[#f6e3d0] p-2 md:col-span-2">
                          {allItems.length === 0 && <p className="text-xs text-[#5b6b86]">No items found.</p>}
                          {allItems.map((it) => (
                            <label key={it.id} className="flex cursor-pointer items-center gap-2 px-1 py-1 text-[13px]">
                              <input type="checkbox" checked={o.itemIds.includes(it.id)}
                                onChange={(e) => updateOffer(o.id, {
                                  itemIds: e.target.checked ? [...o.itemIds, it.id] : o.itemIds.filter((x) => x !== it.id),
                                })} />
                              <span className="truncate">{it.name}</span>
                            </label>
                          ))}
                        </div>
                      )}

                      <div className="grid grid-cols-2 gap-3 md:col-span-2">
                        <OfferField label="Valid from">
                          <div className={FIELD}><input type="date" className={FIELD_INPUT} value={o.startDate}
                            onChange={(e) => updateOffer(o.id, { startDate: e.target.value })} /></div>
                        </OfferField>
                        <OfferField label="Valid till">
                          <div className={FIELD}><input type="date" className={FIELD_INPUT} value={o.endDate} min={o.startDate || undefined}
                            onChange={(e) => updateOffer(o.id, { endDate: e.target.value })} /></div>
                        </OfferField>
                      </div>

                      <OfferField label="Uses per customer (0 = unlimited)">
                        <div className={FIELD}><input type="number" min="0" className={FIELD_INPUT} value={o.perCustomerLimit || ''} placeholder="0"
                          onWheel={(e) => (e.target as HTMLInputElement).blur()}
                          onChange={(e) => updateOffer(o.id, { perCustomerLimit: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} /></div>
                      </OfferField>
                      <OfferField label="Total uses (0 = unlimited)">
                        <div className={FIELD}><input type="number" min="0" className={FIELD_INPUT} value={o.totalLimit || ''} placeholder="0"
                          onWheel={(e) => (e.target as HTMLInputElement).blur()}
                          onChange={(e) => updateOffer(o.id, { totalLimit: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} /></div>
                      </OfferField>

                      <div className="md:col-span-2">
                        <button type="button" onClick={() => removeOffer(o.id)} className={`${BTN_SECONDARY} text-red-700`}>
                          <Trash2 size={16} />Delete offer
                        </button>
                      </div>
                    </div>
                  </Opt>
                ))}
              </Section>

              {/* Inventory / Customer access / Order & delivery / Voucher numbering.
                  2×2 grid on wide screens: each row stretches both cards to the same
                  height, so there is no empty gap under the shorter column. */}
              <div className="grid grid-cols-1 items-stretch gap-3 xl:grid-cols-2 xl:grid-rows-[auto_1fr_auto] xl:gap-4">
                <Section
                  className={query.trim() ? '' : 'xl:col-start-1 xl:row-start-1'}
                  id="inventory"
                  title="Inventory & stock"
                  subtitle="What happens when an item is out of stock"
                  icon={<PackageX size={18} strokeWidth={1.75} />}
                >
                  <Opt
                    id="allow-negative-inventory"
                    label="Allow Negative Inventory"
                    description="Permit catalogue orders for items with no recorded stock."
                    icon={ico(PackageX)}
                    checked={settings.allowNegativeInventory}
                    onChange={(checked) => handleCheckboxChange('allowNegativeInventory', checked)}
                  />
                  <Opt
                    id="hide-out-of-stock"
                    label="Hide Out of Stock Items"
                    description="Hide Out Of Stock Items from Customers."
                    icon={ico(EyeOff)}
                    checked={settings.hideOutOfStock ?? false}
                    onChange={(checked) => handleCheckboxChange('hideOutOfStock', checked)}
                  />
                  <Opt
                    id="enable-out-of-stock-notification"
                    label="Enable 'Notify Me' Button"
                    description="Customers see a 'Notify Me' button instead of 'Add to Cart' for out-of-stock items. Their requests appear in the Pre-Order Requests page."
                    icon={ico(BellRing)}
                    checked={!isLite && (settings.enableOutOfStockNotification ?? false)}
                    onChange={(checked) => handleCheckboxChange('enableOutOfStockNotification', checked)}
                    disabled={isLite}
                  />
                  {isLite && <PlanLockNote feature="requests" className="m-3">Free stores show "Out of stock" without the 'Notify Me' button.</PlanLockNote>}
                </Section>

                <Section
                  className={query.trim() ? '' : 'xl:col-start-2 xl:row-start-1 xl:row-span-2'}
                  id="access"
                  title="Customer access"
                  subtitle="What customers can see on the catalogue"
                  icon={<ShieldCheck size={18} strokeWidth={1.75} />}
                >
                  <Opt
                    id="hide-price"
                    label="Hide Price from Customers"
                    description="Completely hides item prices on the customer-facing catalogue."
                    icon={ico(EyeOff)}
                    checked={settings.hidePrice ?? false}
                    onChange={(checked) => handleCheckboxChange('hidePrice', checked)}
                  />
                  <Opt
                    id="require-approval"
                    label="Require Customer Approval"
                    description="Customers fill a lead form and you manually approve or decline them before they can view prices or add items to cart."
                    icon={ico(ShieldCheck)}
                    checked={settings.requireApproval ?? false}
                    onChange={(checked) => handleCheckboxChange('requireApproval', checked)}
                  />
                  <Opt
                    label="Catalogue view"
                    description="Pick how your shared catalogue home looks. Product pages, cart and checkout work the same in both."
                    icon={ico(LayoutGrid)}
                  >
                    {/* Free store: always Simple (the public store forces it too, storefrontClient.ts).
                        Detailed is built from store page sections, which only paid plans can edit. */}
                    <div
                      role="radiogroup"
                      aria-label="Catalogue view"
                      inert={isLite}
                      className={`grid grid-cols-2 gap-3 ${isLite ? 'opacity-60' : ''}`}
                    >
                      <LayoutChoice
                        active={!isLite && (settings.catalogueLayout ?? 'detailed') === 'detailed'}
                        title="Detailed"
                        hint="Banners, pinned products and your own sections"
                        onClick={() => handleChange('catalogueLayout', 'detailed')}
                      >
                        <DetailedPreview />
                      </LayoutChoice>
                      <LayoutChoice
                        active={isLite || settings.catalogueLayout === 'simple'}
                        title="Simple"
                        hint="One clean grid of your categories"
                        onClick={() => handleChange('catalogueLayout', 'simple')}
                      >
                        <SimplePreview />
                      </LayoutChoice>
                    </div>
                  </Opt>
                  {isLite && <PlanLockNote feature="storeDesign" className="m-3">Free stores use the Simple view. The Detailed view, with your own banners, images and sections, comes with a paid plan.</PlanLockNote>}
                </Section>

                <Section
                  className={query.trim() ? '' : 'xl:col-start-1 xl:row-start-2'}
                  id="order"
                  title="Order & delivery"
                  subtitle="Order limits and transport fields"
                  icon={<ClipboardList size={18} strokeWidth={1.75} />}
                >
                  <Opt
                    label="Minimum Order Value (₹)"
                    description="Customer cannot place an order below this amount. Leave blank or 0 to disable."
                    icon={ico(Receipt)}
                  >
                    <div className={FIELD}>
                      <input
                        id="min-order"
                        type="number"
                        min="0"
                        aria-label="Minimum Order Value"
                        className={FIELD_INPUT}
                        value={settings.minimumOrderValue === 0 ? '' : settings.minimumOrderValue}
                        onWheel={(e) => (e.target as HTMLInputElement).blur()}
                        onChange={(e) => handleChange('minimumOrderValue', e.target.value)}
                        placeholder="0 (no minimum)"
                      />
                    </div>
                  </Opt>
                  <Opt
                    id="enable-transport-details"
                    label="Enable Transport Details"
                    description="Show transport details fields (transporter name, GR/RR No, vehicle no, etc.) on the order edit screen."
                    icon={ico(Truck)}
                    checked={settings.enableTransportDetails ?? false}
                    onChange={(checked) => handleCheckboxChange('enableTransportDetails', checked)}
                  />
                </Section>

                {/* Voucher numbering */}
                <Section
                  className="xl:col-span-2"
                  id="voucher"
                  title="Voucher numbering"
                  subtitle="How catalogue orders are numbered"
                  icon={<Hash size={18} strokeWidth={1.75} />}
                >
                  <Opt label="Numbering">
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      <div>
                        <label htmlFor="voucher-prefix" className={FIELD_LABEL}>
                          Voucher Prefix
                          <InfoTooltip text="Letters added before the order number (e.g., ORD-1)." />
                        </label>
                        <div className={FIELD}>
                          <input
                            type="text"
                            id="voucher-prefix"
                            className={FIELD_INPUT}
                            value={settings.voucherPrefix || ''}
                            onChange={(e) => handleChange('voucherPrefix', e.target.value)}
                            placeholder="e.g., ORD-"
                            style={{ fontWeight: 600 }}
                          />
                        </div>
                      </div>
                      <div>
                        <label htmlFor="current-number" className={FIELD_LABEL}>
                          Next Voucher Number
                          <InfoTooltip text="Sequence number for the next generated order." />
                        </label>
                        <div className={FIELD}>
                          <input
                            type="number"
                            id="current-number"
                            className={FIELD_INPUT}
                            value={settings.currentVoucherNumber ?? 1}
                            onWheel={(e) => (e.target as HTMLInputElement).blur()}
                            onChange={(e) => handleChange('currentVoucherNumber', e.target.value)}
                            min="1"
                            step="1"
                            style={{ fontWeight: 600 }}
                          />
                        </div>
                      </div>
                    </div>
                  </Opt>
                </Section>
              </div>
            </form>
          </div>
        </SettingsSearchContext.Provider>
      </main>

      {/* Save bar: floating card on phone, sticky full-width bar on desktop */}
      <div className="pointer-events-none fixed inset-x-0 bottom-16 z-40 px-3 pb-2 md:pointer-events-auto md:sticky md:inset-x-auto md:bottom-0 md:border-t md:border-[#f6e3d0] md:bg-white md:p-0 md:shadow-[0_-6px_16px_rgba(124,58,0,.06)] md:after:absolute md:after:inset-x-0 md:after:top-full md:after:h-8 md:after:bg-white md:after:content-['']">
        <div className={`pointer-events-auto mx-auto flex max-w-[640px] items-center justify-between gap-3 border border-[#f6e3d0] bg-white py-2.5 pl-4 pr-2.5 rounded-sm ${FLOAT_SHADOW} md:mx-0 md:max-w-none md:rounded-none md:border-0 md:bg-transparent md:px-6 md:py-3 md:shadow-none`}>
          <span className="min-w-0 text-xs leading-[18px] text-[#5b6b86]">Changes save only when you press Save.</span>
          <button
            onClick={handleSave}
            disabled={isSaving || isLoading}
            className={`${BTN_PRIMARY} min-w-[140px]`}
          >
            {isSaving ? <Spinner /> : (<><FiCheck size={16} />Save settings</>)}
          </button>
        </div>
      </div>
    </div>
  );
};

export default CatalogueSalesSettings;