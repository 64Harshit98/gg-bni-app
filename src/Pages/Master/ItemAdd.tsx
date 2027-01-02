import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useLocation } from 'react-router-dom';
import type { ItemGroup, ItemThumb, QuantitySlab, AddOnGroup, CustomField, CustomFieldType } from '../../constants/models';
import { type PriceTierForm, toPriceTierForm, fromPriceTierForm, emptyPriceTierForm } from '../../lib/priceTiers';
import { validateQuantitySlabs, buildAddOnPicks, validateCustomFields, cleanCustomFields, mergeCustomFields, PRESET_CUSTOM_LABELS, canonicalCustomLabel, collectCustomLabels, fieldTypeOf, toIsoDate } from '../../constants/models';
//import { CustomButton } from '../../Components';
import { State } from '../../enums';
import XLSX from 'xlsx-js-style';
import BarcodeScanner from '../../UseComponents/BarcodeScanner';
import { useAuth, useDatabase } from '../../context/auth-context';
import { useCatalogueData } from '../../context/CatalogueDataContext';
import { Spinner } from '../../constants/Spinner';
import { Modal } from '../../constants/Modal';
import { useItemSettings } from '../../context/SettingsContext';
import { IconScanCircle } from '../../constants/Icons';
import { collection, query, where, getDocs, limit, doc, runTransaction, getDoc } from 'firebase/firestore';
import { useGodowns, SHOP_NAME } from '../hooks/useStockTransfer';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import ExcelJS from 'exceljs';
import { db, storage } from '../../lib/Firebase';
import imageCompression from 'browser-image-compression';
import { mergeItemThumbs, photoUploadMetadata, uploadItemThumb } from '../../lib/itemPhotoUpload';
import ReactCrop, { type Crop, centerCrop, makeAspectCrop } from 'react-image-crop';
import 'react-image-crop/dist/ReactCrop.css';
//import { InfoTooltip } from '../../Components/InfoToolTip';
import { VariantPicker } from '../../Components/VariantPicker';
import SearchableSelect from '../../Components/SearchableSelect';
import { useAddOnTemplates } from '../../lib/addOnTemplates';
import { findBarcodeConflict } from '../../lib/barcodeConflicts';
import BackButton from '../../Components/BackButton';
import ItemListPanel from './ItemListPanel';
import useTutorial from '../../Catalogue/hooks/useTutorial';
import { completeTutorial } from '../../Catalogue/hooks/useCompleteTutorial';
import { TutorialStep } from '../../Components/TutorialStep';
import UpgradePrompt from '../../Components/plan/UpgradePrompt';
import { FREE_LIMITS, ITEM_LIMIT_MESSAGE, freeItemSlotsLeft } from '../../constants/freePlan';
import { usePlanUsage } from '../../lib/planUsage';
import UsageMeter from '../../Components/plan/UsageMeter';
import { UnitConversionModal } from '../../Components/UnitConversionModal';
import { validateUnitConversion, alternateUnitsFor, LOOSE_UNITS, parseQty, isLooseUnit, describeConversion, type UnitConversion } from '../../constants/models';
interface ItemAddProps {
  theme?: 'blue' | 'orange';
  routes?: {
    itemAdd: string;
    itemGroup: string;
  };
  // NEW: when used as a popup (e.g. from Purchase page for unlinked scanned items)
  isModal?: boolean;
  prefillData?: {
    name?: string;
    mrp?: number;
    salesPrice?: number;
    purchasePrice?: number;
    discount?: number;
    purchasediscount?: number;
    tax?: number;
    barcode?: string;
    unit?: string;
  };
  onItemCreated?: (item: any) => void; // fired instead of normal reset flow when in modal mode
  onCancel?: () => void; // close button handler for modal mode
}

// SKU / barcode is used as the Firestore document ID, so it must follow these rules.
// Returns an error message, or null when valid.
const validateSkuFormat = (raw: string): string | null => {
  const sku = raw.trim();
  if (!sku) return null; // emptiness is handled separately
  if (sku.length > 100) {
    return 'SKU / Barcode is too long. Maximum 100 characters allowed.';
  }
  if (/\s/.test(sku)) {
    return 'SKU / Barcode format is not valid: spaces are not allowed. Use letters, numbers, hyphen (-) or underscore (_) only.';
  }
  if (sku === '.' || sku === '..' || sku.startsWith('__')) {
    return 'SKU / Barcode format is not valid: it cannot be "." or ".." or start with "__".';
  }
  const bad = sku.match(/[^A-Za-z0-9_-]/g);
  if (bad) {
    const unique = Array.from(new Set(bad)).join(' ');
    return `SKU / Barcode format is not valid: the character(s) "${unique}" are not allowed. Use only letters, numbers, hyphen (-) and underscore (_).`;
  }
  return null;
};

type DiscountMode = 'percent' | 'amount';

// Converts a discount entered as % or as ₹ into a percentage of `base`.
// Returns null when the amount cannot be applied (negative, base missing, or more than base).
const discountToPercent = (value: number, mode: DiscountMode, base: number): number | null => {
  if (!value) return 0;
  if (mode === 'percent') return value;
  if (value < 0 || base <= 0 || value > base) return null;
  return Math.round((value / base) * 100 * 10000) / 10000; // 4 decimals
};

// Bulk import cell: "5" / "5%" = percent, "₹50" / "Rs 50" / "50 INR" = amount
const parseDiscountCell = (raw: string, base: number): { percent: number; ok: boolean } => {
  const s = raw.trim();
  if (!s) return { percent: 0, ok: true };
  const isAmount = /^(₹|rs\.?|inr)/i.test(s) || /(₹|rs\.?|inr)$/i.test(s);
  const num = parseFloat(s.replace(/[^0-9.\-]/g, '')) || 0;
  const percent = discountToPercent(num, isAmount ? 'amount' : 'percent', base);
  return percent === null ? { percent: 0, ok: false } : { percent, ok: true };
};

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

    // THE FIX: Use Google's lh3 image CDN endpoint
    if (fileId) {
      return `https://lh3.googleusercontent.com/d/${fileId}`;
    }
  }

  if (cleanUrl.includes('dropbox.com')) {
    return cleanUrl.replace('dl=0', 'raw=1').replace('www.dropbox.com', 'dl.dropboxusercontent.com');
  }

  return cleanUrl;
};

const UNIT_OPTIONS = [
  { value: 'pcs', label: 'Pieces (1 pcs)' },
  { value: 'box', label: 'Box(10 pcs)' },
  { value: 'pkt', label: 'Packet (Custom)' },
  { value: 'doz', label: 'Dozen (12 pcs)' },
  { value: 'qt', label: 'Quintal(100 pcs)' },
  { value: 'ton', label: 'Ton(1000 pcs)' },
  { value: 'kg', label: 'Kilograms (1 kg)' },
  { value: 'gm', label: 'Grams (1 gm)' },
  { value: 'ltr', label: 'Litres (1 ltr)' },
  { value: 'ml', label: 'Millilitres (1 ml)' },
  { value: 'mtr', label: 'Metres (1 mtr)' },
    { value: 'cm', label: 'Centimetres (1 cm)' },
];

const GST_TYPE_OPTIONS = [
  { value: '', label: 'Company default' },
  { value: 'inclusive', label: 'Inclusive' },
  { value: 'exclusive', label: 'Exclusive' },
];

const AI_ICONS = {
  tag: (<><path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9z" /><circle cx="7.5" cy="7.5" r="1.5" /></>),
  doc: (<><path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z" /><path d="M14 3v5h5M9 13h6M9 17h4" /></>),
  box: (<><path d="M21 8 12 3 3 8v8l9 5 9-5z" /><path d="M3 8l9 5 9-5M12 13v8" /></>),
  grid: (<><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></>),
  image: (<><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="2" /><path d="m21 17-5-5-9 8" /></>),
  camera: (<><path d="M21 19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h3l2-3h4l2 3h3a2 2 0 0 1 2 2z" /><circle cx="12" cy="13" r="4" /></>),
  link: (<path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1" />),
  search: (<><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>),
  upload: (<path d="M12 21V9M7 14l5-5 5 5M4 3h16" />),
  download: (<path d="M12 3v12M7 10l5 5 5-5M4 21h16" />),
  check: (<path d="M5 12.5l4.5 4.5L19 7" />),
  x: (<path d="M6 6l12 12M18 6 6 18" />),
  plus: (<path d="M12 5v14M5 12h14" />),
  chevron: (<path d="m6 9 6 6 6-6" />),
};

const AiIcon: React.FC<{ name: keyof typeof AI_ICONS; sm?: boolean }> = ({ name, sm }) => (
  <svg className={`ai-ico${sm ? ' ai-ico--sm' : ''}`} viewBox="0 0 24 24" aria-hidden="true">{AI_ICONS[name]}</svg>
);

const ADD_ITEM_CSS = `
.ai-root{
  --canvas:#eef2ff;--surface:#fff;--surface-sunken:#f5f7ff;--surface-inverse:#0f172b;--ink:#0f172b;--ink-muted:#45556c;--ink-subtle:#5b6b86;
  --border:#dfe6fb;--border-control:#7a8aa3;--primary:#155dfc;--primary-hover:#1447e6;--primary-text:#155dfc;--primary-soft:#e6eeff;--primary-soft-ink:#155dfc;
  --success:#008236;--success-soft:#e9faef;--warning:#bb4d00;--warning-soft:#fff3dd;--danger:#d5000c;--danger-soft:#ffeef0;
  --shadow-card:0 1px 2px rgba(21,48,140,.05),0 2px 6px rgba(21,48,140,.06);--shadow-float:0 10px 28px rgba(21,48,140,.14),0 2px 6px rgba(21,48,140,.08);
  font-family:Poppins,system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--ink);background:var(--canvas);
  display:flex;flex-direction:column;position:relative;overflow:hidden;min-height:0;font-size:14px;line-height:22px;
}
.ai-root.ai-orange{--canvas:#fff5ec;--primary:#c2410c;--primary-hover:#9a3412;--primary-text:#c2410c;--primary-soft:#ffedd5;--primary-soft-ink:#c2410c;--warning:#a16207}
.ai-root *{box-sizing:border-box}
.ai-root--page{height:100%;width:100%}
.ai-root--modal{height:100%;width:100%;background:var(--surface)}
.ai-ico{width:20px;height:20px;flex:none;stroke:currentColor;fill:none;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round}
.ai-ico--sm{width:16px;height:16px}
.ai-overline{font-size:11px;line-height:16px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-subtle)}

/* header
   <768px  : phone  -> back button, caption under title, toggle row below, pinned save bar
   768-1279: tablet -> sidebar is on screen, so NO right panel; toggle row below, Save buttons in header
   >=1280px: desktop-> toggle inside header, right panel with preview + save */
.ai-bar{display:flex;align-items:center;gap:8px 12px;min-height:56px;padding:8px 16px;background:var(--surface);border-bottom:1px solid var(--border)}
.ai-bar h1{margin:0;font-size:18px;line-height:24px;font-weight:600;flex:1;min-width:0}
.ai-bar__cap{display:block;font-size:12px;line-height:16px;font-weight:400;color:var(--ink-subtle)}
.ai-bar__meta{display:none;margin-left:auto;font-size:12px;color:var(--ink-subtle)}
.ai-bar--modal{justify-content:space-between}
.ai-bar .ai-bar__back{flex:none}
.ai-bar .ai-seg{display:none}
.ai-bar__save{display:none;gap:8px;flex:none}
.ai-tabs{padding:10px 16px 0}
.ai-tabs .ai-seg{display:flex}
.ai-tabs .ai-seg button{flex:1;height:34px;font-size:13px;justify-content:center}
@media(min-width:768px){
  .ai-bar{padding:12px 20px}
  .ai-bar h1{font-size:20px;line-height:28px}
  .ai-tabs{padding:12px 20px 0}
}
@media(min-width:768px) and (max-width:1279px){
  .ai-bar__save{display:flex}
}
@media(min-width:1280px){
  .ai-bar{padding:16px 24px}
  .ai-bar h1{font-size:22px;line-height:30px;flex:none;min-width:168px}
  .ai-bar__cap{display:none}
  .ai-bar__meta{display:block}
  .ai-bar .ai-seg{display:inline-flex}
  .ai-tabs{display:none}
}
.ai-seg{display:inline-flex;padding:3px;gap:2px;background:var(--surface-sunken);border:1px solid var(--border);border-radius:4px}
.ai-seg button{height:28px;padding:0 12px;border:0;border-radius:4px;background:transparent;color:var(--ink-muted);font-size:12px;font-weight:500;line-height:28px;font-family:inherit;cursor:pointer;display:inline-flex;align-items:center;gap:6px}
.ai-seg button[aria-pressed="true"]{background:var(--surface);color:var(--primary-text);box-shadow:var(--shadow-card)}
.ai-count{min-width:22px;height:20px;padding:0 6px;border-radius:999px;background:var(--surface-sunken);color:var(--ink-muted);font-size:11px;line-height:20px;text-align:center}
.ai-seg button[aria-pressed="true"] .ai-count{background:var(--primary-soft);color:var(--primary-soft-ink)}

/* layout */
.ai-work{flex:1;display:flex;min-height:0}
.ai-left{flex:1;min-width:0;overflow-y:auto;padding:12px 16px 150px;display:flex;flex-direction:column;gap:12px}
.ai-root--modal .ai-left{padding:16px}
.ai-left > *,.ai-left .ai-card{flex-shrink:0}
@media(min-width:768px){.ai-left{padding:20px 20px 24px;gap:14px}}
.ai-right{display:none}
@media(min-width:1280px){
  .ai-right{display:flex;flex-direction:column;gap:10px;width:340px;flex:none;background:var(--surface);border-left:1px solid var(--border);padding:12px 16px 0;overflow-x:hidden;overflow-y:auto;min-height:0}
  .ai-right .ai-card,.ai-right .ai-savepair{flex-shrink:0}
  .ai-right > :last-child{margin-top:auto}
}

/* cards + form */
.ai-card{background:var(--surface);border:1px solid var(--border);border-radius:4px;box-shadow:var(--shadow-card);min-width:0;overflow:hidden}
.ai-fs-h{display:flex;align-items:center;gap:10px;padding:12px 16px;border-bottom:1px solid var(--border)}
.ai-fs-h b{font-size:15px;font-weight:600;white-space:nowrap}
.ai-fs-h small{margin-left:auto;font-size:12px;line-height:15px;color:var(--ink-subtle);text-align:right;overflow-wrap:anywhere}
@media(max-width:767px){.ai-fs-h small{max-width:110px}}
.ai-fs-h--closed{border-bottom-color:transparent}
.ai-fs-toggle{flex:1;min-width:0;display:flex;align-items:center;gap:10px;padding:0;border:0;background:none;font:inherit;color:inherit;text-align:left;cursor:pointer}
.ai-fs-toggle:focus-visible{outline:2px solid var(--primary);outline-offset:4px;border-radius:4px}
.ai-iconbtn.ai-chev{width:24px;height:24px;margin-right:-4px}
.ai-chev .ai-ico{width:16px;height:16px;transition:transform .15s}
.ai-chev[aria-expanded="true"] .ai-ico{transform:rotate(180deg)}
.ai-pill{display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:999px;background:var(--warning-soft);color:var(--warning);font-size:11px;font-weight:600;white-space:nowrap}
.ai-fs-b{padding:14px 16px;display:grid;gap:12px 16px;grid-template-columns:repeat(2,minmax(0,1fr));align-items:start}
@media(min-width:768px){.ai-c3{grid-template-columns:repeat(3,minmax(0,1fr))}}
.ai-full{grid-column:1/-1}
/* Basic details: 1 column on phone so Barcode / Unit never get squeezed, 2 columns from tablet up */
/* Barcode + Unit side by side on every screen, equal width so Unit never gets squeezed */
.ai-basic{grid-template-columns:repeat(2,minmax(0,1fr))}
.ai-basic > *{min-width:0}
.ai-basic .ai-fl,.ai-basic .ai-field{min-width:0;max-width:100%}
.ai-basic .ai-field input{min-width:0;width:100%}
/* SearchableSelect button must never be wider than its column */
.ai-basic button,.ai-basic [role="combobox"]{max-width:100%;min-width:0}
.ai-basic button span,.ai-basic [role="combobox"] span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ai-pair{display:grid;gap:12px;grid-template-columns:minmax(0,1fr);align-items:start}
@media(min-width:1024px){
  .ai-pair{grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
  .ai-pair:not(:has(.ai-fs-h--closed)){align-items:stretch}
}
.ai-fl{display:grid;gap:4px;min-width:0;align-content:start}
.ai-lab{font-size:12px;font-weight:500;color:var(--ink-muted)}
.ai-req::after{content:'*';margin-left:2px;color:var(--danger)}
.ai-hint{font-size:11px;line-height:15px;color:var(--ink-subtle)}
.ai-field{display:flex;align-items:center;gap:8px;height:40px;padding:0 12px;border:1px solid var(--border-control);border-radius:4px;background:var(--surface);color:var(--ink-subtle);min-width:0}
.ai-field input,.ai-field select,.ai-field textarea{flex:1;min-width:0;border:0;outline:0;background:transparent;color:var(--ink);font-size:14px;font-family:inherit;height:100%}
.ai-field input::placeholder,.ai-field textarea::placeholder{color:var(--ink-subtle)}
.ai-field:focus-within{outline:2px solid var(--primary);outline-offset:1px}
.ai-field i{font-style:normal;font-size:13px;color:var(--ink-subtle)}
.ai-field--dis{background:var(--surface-sunken)}
.ai-field--sm{height:36px;padding:0 8px}
.ai-field--area{height:auto;align-items:flex-start;padding:10px 12px}
.ai-field--area textarea{resize:none;height:auto;line-height:20px}
.ai-field select{cursor:pointer}
.ai-field--tags{height:auto;min-height:40px;padding:6px 10px;flex-wrap:wrap}
.ai-margin{background:var(--success-soft);border-color:transparent;color:var(--success);font-weight:600;justify-content:space-between}
.ai-margin--neg{background:var(--danger-soft);color:var(--danger)}
.ai-margin--empty{background:var(--surface-sunken);color:var(--ink-subtle);font-weight:400}
.ai-margin i{color:inherit;font-weight:400;font-size:12px}
.ai-mode{display:inline-flex;flex:none;padding:2px;gap:2px;background:var(--surface-sunken);border:1px solid var(--border);border-radius:4px}
.ai-mode button{width:26px;height:24px;border:0;border-radius:3px;background:transparent;color:var(--ink-muted);font-size:12px;font-weight:600;font-family:inherit;cursor:pointer;line-height:24px;padding:0}
.ai-mode button[aria-pressed="true"]{background:var(--surface);color:var(--primary-text);box-shadow:var(--shadow-card)}

/* image block: edit drawer jaisa */
.ai-img{display:grid;grid-template-columns:minmax(0,1fr);gap:12px 16px;align-items:start}
.ai-photo{display:grid;grid-template-columns:110px minmax(0,1fr);gap:8px 12px;align-items:center}
.ai-photo__btns{display:grid;grid-template-columns:minmax(0,1fr);gap:6px}
.ai-photo__btns .ai-btn{padding:0 8px;gap:6px;font-size:12px}
.ai-photo > .ai-linkbtn{grid-column:1/-1}
.ai-drop{position:relative;width:100%;height:110px;border:1.5px dashed var(--border-control);border-radius:4px;display:grid;place-content:center;justify-items:center;gap:4px;color:var(--ink-subtle);font-size:11px;text-align:center;background:var(--surface-sunken);cursor:pointer;overflow:hidden;transition:background-color .12s}
.ai-drop:hover{background:var(--primary-soft)}
.ai-drop .ai-ico{width:24px;height:24px;color:var(--primary-text)}
.ai-drop__img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
@media(min-width:768px){
  .ai-img{grid-template-columns:220px minmax(0,1fr)}
  .ai-photo{grid-template-columns:minmax(0,1fr)}
  .ai-photo__btns{grid-template-columns:repeat(2,minmax(0,1fr))}
}
.ai-stack{display:grid;gap:10px;min-width:0}
.ai-linkbtn{background:none;border:0;padding:0;font:inherit;font-size:12px;color:var(--danger);cursor:pointer;text-align:left}
.ai-linkbtn:hover{text-decoration:underline}
.ai-linkbtn--primary{color:var(--primary-text);font-weight:500}
.ai-thumbs{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
.ai-thumb{position:relative;width:56px;height:56px}
.ai-thumb img{width:100%;height:100%;object-fit:cover;border-radius:4px;border:1px solid var(--border)}
.ai-thumb button{position:absolute;top:-6px;right:-6px;width:20px;height:20px;border-radius:50%;border:0;background:var(--danger);color:#fff;display:grid;place-items:center;cursor:pointer;padding:0}
.ai-thumb .ai-ico{width:12px;height:12px;stroke-width:2.5}
.ai-file{font-size:12px;color:var(--ink-muted);max-width:100%}

/* tags */
.ai-tag{display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 6px 0 10px;border-radius:999px;background:var(--primary-soft);color:var(--primary-soft-ink);font-size:12px;font-weight:500}
.ai-tag button{border:0;background:none;color:inherit;display:grid;place-items:center;cursor:pointer;padding:0}
.ai-tag .ai-ico{width:14px;height:14px}
.ai-tag button:hover{color:var(--danger)}

/* buttons */
.ai-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;height:40px;padding:0 16px;border-radius:4px;border:1px solid transparent;background:transparent;font-size:14px;font-weight:500;line-height:20px;font-family:inherit;cursor:pointer;white-space:nowrap;transition:background-color .12s,border-color .12s}
.ai-btn--primary{background:var(--primary);color:#fff}
.ai-btn--primary:hover:not([disabled]){background:var(--primary-hover)}
.ai-btn--secondary{background:var(--surface);color:var(--ink);border-color:var(--border-control)}
.ai-btn--secondary:hover:not([disabled]){background:var(--surface-sunken)}
.ai-btn--ghost{color:var(--ink-muted)}
.ai-btn--ghost:hover:not([disabled]){background:var(--surface-sunken);color:var(--ink)}
.ai-btn--sm{height:32px;padding:0 12px;font-size:13px}
.ai-btn--lg{height:44px;padding:0 16px;font-size:14px}
.ai-btn--icon{width:32px;padding:0}
.ai-btn--block{width:100%}
.ai-btn[disabled]{opacity:.45;cursor:not-allowed}
.ai-btn:focus-visible,.ai-seg button:focus-visible,.ai-drop:focus-visible{outline:2px solid var(--primary);outline-offset:2px}
.ai-iconbtn{width:32px;height:32px;display:grid;place-items:center;border:0;border-radius:4px;background:transparent;color:var(--ink-subtle);cursor:pointer}
.ai-iconbtn:hover{background:var(--surface-sunken);color:var(--ink)}

/* chips */
.ai-tint{width:32px;height:32px;flex:none;display:inline-grid;place-items:center;border-radius:4px;background:var(--primary-soft);color:var(--primary-soft-ink)}
.ai-tint .ai-ico{width:18px;height:18px}
.ai-tint--green{background:var(--success-soft);color:var(--success)}
.ai-tint--amber{background:var(--warning-soft);color:var(--warning)}
.ai-badge{display:inline-flex;align-items:center;height:22px;padding:0 8px;border-radius:999px;font-size:11px;font-weight:600;letter-spacing:.03em;background:var(--success-soft);color:var(--success)}

/* tiers + slabs */
.ai-sub{border:1px solid var(--border);border-radius:4px;padding:12px;background:var(--surface-sunken);position:relative;display:grid;gap:10px}
.ai-sub .ai-x{position:absolute;top:6px;right:6px}
.ai-g2{display:grid;gap:12px;grid-template-columns:repeat(2,minmax(0,1fr))}
.ai-g3{display:grid;gap:12px;grid-template-columns:repeat(2,minmax(0,1fr))}
@media(min-width:1024px){.ai-g3{grid-template-columns:repeat(4,minmax(0,1fr))}}
.ai-slab{position:relative;display:grid;gap:8px;grid-template-columns:repeat(2,minmax(0,1fr));align-items:end;padding:10px;border:1px solid var(--border);border-radius:4px;background:var(--surface-sunken)}
.ai-slab__x{position:absolute;top:2px;right:2px;width:24px;height:24px}
.ai-slab__price{grid-column:1/-1}
.ai-slabhead{font-size:11px;font-weight:500;color:var(--ink-subtle)}
.ai-slabhdr{display:none}
.ai-slab__lab{display:block}
@media(min-width:768px){
  .ai-slab{position:static;grid-template-columns:repeat(3,minmax(0,1fr)) 28px;align-items:center;padding:0;border:0;background:none}
  .ai-slab__x{position:static;width:28px;height:28px}
  .ai-slab__price{grid-column:auto}
  .ai-slabhdr{display:grid}
  .ai-slab__lab{display:none}
}
.ai-note{font-size:12px;color:var(--warning)}
.ai-empty{font-size:12px;color:var(--ink-subtle)}

/* alerts */
.ai-alert{padding:10px 14px;border-radius:4px;font-size:13px;font-weight:500;display:flex;align-items:center;justify-content:space-between;gap:8px}
.ai-alert--danger{background:var(--danger-soft);color:var(--danger)}
.ai-alert--success{background:var(--success-soft);color:var(--success)}
.ai-alert--danger .ai-btn--secondary{color:var(--danger);border-color:var(--danger)}
.ai-alert--danger .ai-btn--secondary:hover:not([disabled]){background:var(--surface)}
.ai-alert > span{flex:1;text-align:center}
.ai-alert > button:not(.ai-btn){border:0;background:none;color:inherit;cursor:pointer;display:grid;place-items:center;padding:0}
@media(min-width:768px){
  .ai-alert{margin-top:-8px;margin-bottom:-6px}
}
@media(max-width:767px){
  .ai-alert--danger{position:relative;flex-wrap:wrap;padding:8px 36px 8px 12px;gap:6px}
  .ai-alert--danger > span{flex:1 1 100%;text-align:left}
  .ai-alert--danger > div{width:100%}
  .ai-alert--danger > div > button:not(.ai-btn){position:absolute;top:8px;right:10px;border:0;background:none;color:inherit;cursor:pointer;display:grid;place-items:center;padding:0}
}

/* right panel (desktop >=1280 only) */
.ai-prev{display:flex;flex-direction:column;flex:1 1 auto;min-height:0}
.ai-prev__img{position:relative;flex:none;height:clamp(90px,16vh,150px);background:var(--surface-sunken);display:grid;place-items:center;color:var(--ink-subtle);border-bottom:1px solid var(--border);overflow:hidden}
.ai-prev__img img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}
.ai-prev__b{flex:none;padding:10px 14px;display:grid;gap:6px}
.ai-prev__name{font-size:15px;font-weight:600;line-height:22px;word-break:break-word}
.ai-meta{font-size:12px;color:var(--ink-subtle)}
.ai-price{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
.ai-price b{font-size:20px;line-height:26px;font-weight:600;font-variant-numeric:tabular-nums;letter-spacing:-.01em}
.ai-mrp{color:var(--ink-subtle);text-decoration:line-through;font-size:12px}
.ai-kv{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:3px 12px;font-size:12px;line-height:18px;margin:0}
.ai-kv dt{color:var(--ink-muted);margin:0}
.ai-kv dd{margin:0;text-align:right;font-weight:600;font-variant-numeric:tabular-nums}
.ai-bulk{background:var(--primary-soft);padding:10px 12px;display:grid;gap:8px}
.ai-bulk__h{display:flex;gap:8px;align-items:flex-start}
.ai-bulk__h b{font-size:13px;line-height:18px}
.ai-bulk__h div div{font-size:11px;line-height:15px;color:var(--ink-muted)}
.ai-bulk__btns{display:grid;grid-template-columns:1fr auto;gap:8px}
.ai-right .ai-bulk .ai-tint{width:28px;height:28px}
.ai-right .ai-bulk .ai-btn--sm{height:30px}
@media(min-width:1280px){.ai-bulk.ai-mobonly{display:none}}

/* phone pinned bar (<768 only) */
.ai-savebar{position:fixed;left:0;right:0;bottom:64px;z-index:20;background:var(--surface);border-top:1px solid var(--border);padding:12px 16px;display:grid;grid-template-columns:1fr 1.4fr;gap:8px}
.ai-savepair{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.ai-savepair--sticky{flex:none;margin-top:auto;position:sticky;bottom:0;z-index:2;background:var(--surface);padding:8px 0 12px}
/* Tablet: bar sits at the bottom of the page, form scrolls above it */
@media(min-width:768px) and (max-width:1279px){
  .ai-savebar{
    position:static;bottom:auto;z-index:auto;flex:none;
    display:flex;justify-content:flex-end;gap:8px;
    padding:12px 20px;box-shadow:0 -6px 16px rgba(21,48,140,.06)
  }
  .ai-savebar .ai-btn{min-width:160px}
}
/* Desktop: right panel already has the buttons */
@media(min-width:1280px){.ai-savebar{display:none}}
/* extra room above Save buttons while the last tutorial step is open, so the tooltip never covers them */
.ai-savebar.ai-tutgap{padding-top:44px}
.ai-savepair--sticky.ai-tutgap{padding-top:44px}
.ai-modalbar{border-top:1px solid var(--border);padding:12px 16px;display:flex;justify-content:flex-end;gap:8px;background:var(--surface)}

/* overlays */
.ai-overlay{position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;background:rgba(2,6,24,.5);padding:16px}
.ai-dialog{background:var(--surface);border-radius:4px;box-shadow:var(--shadow-float);width:100%;max-width:512px;padding:20px;display:flex;flex-direction:column;gap:16px;max-height:90vh;overflow:auto}
.ai-dialog--sm{max-width:340px;text-align:center}
.ai-dialog h2,.ai-dialog h3{margin:0;font-size:18px;line-height:26px;font-weight:600}
.ai-dialog p{margin:0;font-size:13px;color:var(--ink-muted)}
.ai-dialog__f{display:flex;justify-content:flex-end;gap:8px}
@media(max-width:767px){.ai-overlay{align-items:flex-end;padding:0}.ai-dialog{border-radius:4px 4px 0 0;max-width:none}.ai-dialog--sm{border-radius:4px 4px 0 0}}
.ai-meter{height:8px;border-radius:999px;background:var(--surface-sunken);overflow:hidden}
.ai-meter div{height:100%;background:var(--primary);border-radius:999px;transition:width .1s}
.ai-opt{display:flex;align-items:flex-start;gap:12px;padding:12px;border:1px solid var(--border-control);border-radius:4px;cursor:pointer;transition:background-color .12s}
.ai-opt:hover{background:var(--surface-sunken)}
.ai-opt--on{border:2px solid var(--primary);background:var(--primary-soft);padding:11px}
.ai-opt input{margin-top:4px;accent-color:var(--primary)}
.ai-opt b{display:block;font-weight:600;font-size:14px}
.ai-opt small{font-size:12px;color:var(--ink-muted)}
.ai-fields{background:var(--surface-sunken);border:1px solid var(--border);border-radius:4px;padding:12px}
.ai-fields__g{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;font-size:13px}
.ai-fields__g label{display:flex;align-items:center;gap:8px;cursor:pointer;text-transform:capitalize}
.ai-fields__g input{accent-color:var(--primary)}
.ai-cropwrap{display:flex;justify-content:center;max-height:60vh;overflow:auto}
.ai-dialog--wide{max-width:720px}
.ai-chips{display:flex;flex-wrap:wrap;gap:6px}
.ai-chip{display:inline-flex;align-items:center;height:24px;padding:0 10px;border-radius:999px;background:var(--danger-soft);color:var(--danger);font-size:12px;font-weight:500}
.ai-failwrap{border:1px solid var(--border);border-radius:4px;max-height:45vh;overflow:auto}
.ai-failtable{width:100%;border-collapse:collapse;font-size:12px;line-height:18px}
.ai-failtable th{position:sticky;top:0;background:var(--surface-sunken);text-align:left;font-weight:600;color:var(--ink-muted);padding:8px 10px;border-bottom:1px solid var(--border);white-space:nowrap}
.ai-failtable td{padding:8px 10px;border-bottom:1px solid var(--border);vertical-align:top;word-break:break-word}
.ai-failtable tr:last-child td{border-bottom:0}
.ai-failtable td:first-child{font-variant-numeric:tabular-nums;color:var(--ink-subtle);white-space:nowrap}
.ai-failtable td:last-child{color:var(--danger)}
`;
const DRAFT_STORAGE_KEY = 'sellar_item_add_draft';
const SAVE_AND_NEW_SEEN_KEY = 'sellar_save_and_new_explained';

// Survives navigating to Item Groups and back (component unmounts, this doesn't).
// File objects can't go in sessionStorage, so the draft never held the photo.
const imageStash: { file: File | null; extra: File[] } = { file: null, extra: [] };
const TOTAL_STEPS = 8;
const TUTORIAL_KEY = 'addItemTutorialDone';

type CardKey = 'basic' | 'pricing' | 'tiers' | 'slabs' | 'addons' | 'tax' | 'stock' | 'organise' | 'custom';
// Only Basic details + Pricing start open
const DEFAULT_OPEN: Record<CardKey, boolean> = {
  basic: true, pricing: true,
  tiers: false, slabs: false, addons: false, tax: false, stock: false, organise: false, custom: false,
};

const ItemAdd: React.FC<ItemAddProps> = ({
  theme = 'blue',
  routes = { itemAdd: '/item-add', itemGroup: '/item-group' },
  isModal = false,
  prefillData,
  onItemCreated,
  onCancel,
}) => {
  const themeStyles = {
    blue: {
      primaryBg: 'bg-blue-600',
      primaryHover: 'hover:bg-blue-600',
      text: 'text-blue-500',
      textHover: 'hover:text-blue-700',
      border: 'border-blue-500',
      focusRing: 'focus:ring-blue-500',
      panelBg: 'bg-blue-50',
      panelBorder: 'border-blue-100',
      panelHeader: 'text-blue-800',
      panelSubText: 'text-blue-600',
      panelBtn: 'text-blue-600 border-blue-200 hover:bg-blue-50',
    },
    orange: {
      primaryBg: 'bg-[#F97316]',
      primaryHover: 'hover:bg-[#ea580c]',
      text: 'text-[#F97316]',
      textHover: 'hover:text-[#c2410c]',
      border: 'border-[#F97316]',
      focusRing: 'focus:ring-[#F97316]',
      panelBg: 'bg-[#F97316]/10',
      panelBorder: 'border-[#F97316]/20',
      panelHeader: 'text-[#ea580c]',
      panelSubText: 'text-[#F97316]',
      panelBtn: 'text-[#F97316] border-[#F97316]/20 hover:bg-[#F97316]/10',
    }
  };

  const activeTheme = themeStyles[theme];
  const navigate = useNavigate();
  const location = useLocation();
  const dbOperations = useDatabase();
  const { currentUser, loading: authLoading } = useAuth();
  const { itemSettings, loadingSettings: loadingItemSettings } = useItemSettings();
  // Add-ons show in both POS and Catalogue when enabled in Item settings
  const addOnsActive = !!(itemSettings as any)?.enableAddOns;
  const enableCustomFields = !!(itemSettings as any)?.enableCustomFields;
  const enableItemPoints = !!(itemSettings as any)?.enableItemPoints;
  const { templates: addOnTemplates, loaded: addOnsLoaded } =
    useAddOnTemplates(addOnsActive ? currentUser?.companyId : undefined);
  // Needed to resolve a Location column value (e.g. "Warehouse A") to a godown id during bulk import.
  const { godowns } = useGodowns(currentUser?.companyId);
  const [itemName, setItemName] = useState<string>('');
  const [itemMRP, setItemMRP] = useState<string>('');
  const [itemSalesPrice, setItemSalesPrice] = useState<string>('');
  const [itemPurchasePrice, setItemPurchasePrice] = useState<string>('');
  const [itemDiscount, setItemDiscount] = useState<string>('');
  const [PurchaseDiscount, setPurchaseDiscount] = useState<string>('');
  const [itemDiscountMode, setItemDiscountMode] = useState<DiscountMode>('percent');
  const [purchaseDiscountMode, setPurchaseDiscountMode] = useState<DiscountMode>('percent');
  const [itemTax, setItemTax] = useState<string>('');
  const [itemTaxType, setItemTaxType] = useState<'' | 'inclusive' | 'exclusive'>('');
  const [itemAmount, setItemAmount] = useState<string>('');
  const [itemPoints, setItemPoints] = useState<string>('');
  const [restockQuantity, setRestockQuantity] = useState<string>('');
  const [itemDescription, setItemDescription] = useState<string>('');
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [showCategoryDropdown, setShowCategoryDropdown] = useState<boolean>(false);
  const [itemBarcode, setItemBarcode] = useState<string>('');
  const [fetchedAutoBarcode, setFetchedAutoBarcode] = useState<string>('');
  const [hsnCode, setHsnCode] = useState<string>('');
  const [itemUnit, setItemUnit] = useState<string>('pcs');
  const [packetSize, setPacketSize] = useState<string>('');
  const [unitConv, setUnitConv] = useState<UnitConversion | null>(null);
  const [showUnitConv, setShowUnitConv] = useState(false);
  const { items: catalogueItems, itemGroups: catalogueItemGroups, itemGroupsLoading: catalogueGroupsLoading } = useCatalogueData();
  const [itemGroups, setItemGroups] = useState<ItemGroup[]>(catalogueItemGroups);
  const [allItems, setAllItems] = useState<any[]>(catalogueItems);
  // Seeds from the shared CatalogueDataContext on mount/update instead of
  // this page re-fetching groups/items itself. `fetchGroups()` below is
  // still used as an explicit one-shot refresh after the bulk CSV import
  // writes many items/groups in a tight loop and needs a deterministic
  // fresh read to keep going — that path is unchanged.
  useEffect(() => { setItemGroups(catalogueItemGroups); }, [catalogueItemGroups]);
  useEffect(() => { setAllItems(catalogueItems); }, [catalogueItems]);
  const [moq, setMoq] = useState<string>('1');
  const [imageUrl, setImageUrl] = useState<string>('');
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [additionalImageFiles, setAdditionalImageFiles] = useState<File[]>([]);
  const [additionalImagePreviews, setAdditionalImagePreviews] = useState<string[]>([]);
  const [itemVariants, setItemVariants] = useState<string[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [pageIsLoading, setPageIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [modal, setModal] = useState<{ message: string; type: State } | null>(null);
  const planUsage = usePlanUsage();
  const [itemLimitNote, setItemLimitNote] = useState<string | null>(null);

  const [isImageCompressing, setIsImageCompressing] = useState(false);
  const [showCropModal, setShowCropModal] = useState(false);
  const [rawImageSrc, setRawImageSrc] = useState<string | null>(null);
  const [crop, setCrop] = useState<Crop>();
  const [completedCrop, setCompletedCrop] = useState<Crop | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const pendingRawFile = useRef<File | null>(null);
  const [isUploading, setIsUploading] = useState<boolean>(false);
  const [uploadProgress, setUploadProgress] = useState<{ current: number; total: number } | null>(null);
  const [importFailures, setImportFailures] = useState<{ row: number; name: string; barcode: string; reason: string }[]>([]);
  const [importReasonSummary, setImportReasonSummary] = useState<string[]>([]);
  const [showFailureDialog, setShowFailureDialog] = useState<boolean>(false);
  const [priceTiers, setPriceTiers] = useState<PriceTierForm[]>([]);
  const [quantitySlabs, setQuantitySlabs] = useState<QuantitySlab[]>([]);
  const [customFields, setCustomFields] = useState<CustomField[]>([]);
  const addCustomField = () =>
    setCustomFields(prev => [...prev, { id: crypto.randomUUID(), label: '', value: '', type: 'text' }]);
  const removeCustomField = (id: string) =>
    setCustomFields(prev => prev.filter(f => f.id !== id));
  const knownCustom = collectCustomLabels(allItems);
  const customLabelSuggestions: string[] = knownCustom.map(l => l.label);

  const updateCustomField = (id: string, key: 'label' | 'value' | 'type', v: string) =>
    setCustomFields(prev => prev.map(f => {
      if (f.id !== id) return f;
      if (key === 'label') {
        // typing a known name (e.g. "Expiry Date") picks its type automatically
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
  // groupId -> option ids this item shows. Missing key = all options of the group
  const [addOnPick, setAddOnPick] = useState<Record<string, string[]>>({});
  const [addOnOpenId, setAddOnOpenId] = useState<string | null>(null); // group whose checklist is open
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
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [showItemList, setShowItemList] = useState(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [openCards, setOpenCards] = useState<Record<CardKey, boolean>>(DEFAULT_OPEN);
  const toggleCard = (k: CardKey) => setOpenCards(p => ({ ...p, [k]: !p[k] }));
  const openCard = (k: CardKey) => setOpenCards(p => (p[k] ? p : { ...p, [k]: true }));
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [showImportModal, setShowImportModal] = useState(false);
  const [importMode, setImportMode] = useState<'create_update' | 'update_only'>('create_update');
  const [updateFields, setUpdateFields] = useState({
    name: true,
    mrp: true,
    salesPrice: true,
    purchasePrice: true,
    stock: true,
    category: true,
    discount: true,
    tax: true,
    hsnCode: true,
    restockQuantity: true,
    moq: true,
    description: true,
    customFields: true,
  });
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const additionalImagesInputRef = useRef<HTMLInputElement>(null);
  const additionalCameraInputRef = useRef<HTMLInputElement>(null);
  const successBannerRef = useRef<HTMLDivElement>(null);
  const leftPaneRef = useRef<HTMLDivElement>(null); // scroll container of the form (.ai-left)
  const keepForNextRef = useRef(false); // "+ Another": carry unit, tax and groups to the next item

  // ---------- Tutorial ----------
  const [tutorialStep, setTutorialStep] = useState(0);
  // No tutorial in popup (modal) mode
  const activeStep = isModal ? 0 : tutorialStep;

  const photoRef = useRef<HTMLDivElement | null>(null);
  const barcodeRef = useRef<HTMLDivElement | null>(null);
  const unitRef = useRef<HTMLDivElement | null>(null);
  const pricingRef = useRef<HTMLDivElement | null>(null);
  const taxStockRef = useRef<HTMLDivElement | null>(null);
  const organiseRef = useRef<HTMLDivElement | null>(null);
  const bulkRef = useRef<HTMLDivElement | null>(null);

  const tutorialRefMap: Record<number, React.RefObject<HTMLDivElement | null>> = {
    1: photoRef,
    2: barcodeRef,
    3: unitRef,
    4: pricingRef,
    5: taxStockRef,
    6: organiseRef,
    7: bulkRef,
    // 8 (Save) is in the fixed bar / side panel, no scrolling needed
  };

  const nextStep = useCallback((n: number) => {
    setTutorialStep(n <= TOTAL_STEPS ? n : 0);
  }, []);

  const skipTutorial = useCallback(() => {
    completeTutorial(currentUser, TUTORIAL_KEY, setTutorialStep);
  }, [currentUser]);

  const finishTutorial = useCallback(() => {
    completeTutorial(currentUser, TUTORIAL_KEY, setTutorialStep);
  }, [currentUser]);

  useTutorial(currentUser, setTutorialStep, TUTORIAL_KEY);

  useEffect(() => {
    if (activeStep === 0) return;
    const target = tutorialRefMap[activeStep];
    if (!target?.current) return;
    setTimeout(() => {
      target.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 80);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeStep]);

  useEffect(() => {
    // NEW: If opened as a popup with prefill data (e.g. from Purchase Smart Scan),
    // seed the form from that instead of the regular saved draft.
    if (isModal && prefillData) {
      if (prefillData.name) setItemName(prefillData.name);
      if (prefillData.mrp) setItemMRP(String(prefillData.mrp));
      if (prefillData.salesPrice) setItemSalesPrice(String(prefillData.salesPrice));
      if (prefillData.purchasePrice) setItemPurchasePrice(String(prefillData.purchasePrice));
      if (prefillData.discount) setItemDiscount(String(prefillData.discount));
      if (prefillData.purchasediscount) setPurchaseDiscount(String(prefillData.purchasediscount));
      if (prefillData.tax) setItemTax(String(prefillData.tax));
      if (prefillData.barcode) setItemBarcode(prefillData.barcode);
      if (prefillData.unit) setItemUnit(prefillData.unit);
      return; // skip loading the regular draft in modal mode
    }
    // FIX: search bar's "+ Add Item" click (Purchase/Sales SearchableItemInput
    // onAddItem) passes the typed query via router state — grab it here.
    const prefillNameFromSearch = (location.state as { prefillName?: string } | null)?.prefillName;
    const draft = sessionStorage.getItem(DRAFT_STORAGE_KEY);
    if (draft) {
      try {
        const parsed = JSON.parse(draft);
        if (parsed.itemName) setItemName(parsed.itemName);
        if (parsed.itemMRP) setItemMRP(parsed.itemMRP);
        if (parsed.priceTiers) setPriceTiers(parsed.priceTiers.map(toPriceTierForm));
        if (parsed.quantitySlabs) setQuantitySlabs(parsed.quantitySlabs);
        if (parsed.customFields) setCustomFields(parsed.customFields);
        if (parsed.itemSalesPrice) setItemSalesPrice(parsed.itemSalesPrice);
        if (parsed.itemPurchasePrice) setItemPurchasePrice(parsed.itemPurchasePrice);
        if (parsed.itemDiscount) setItemDiscount(parsed.itemDiscount);
        if (parsed.PurchaseDiscount) setPurchaseDiscount(parsed.PurchaseDiscount);
        if (parsed.itemDiscountMode) setItemDiscountMode(parsed.itemDiscountMode);
        if (parsed.purchaseDiscountMode) setPurchaseDiscountMode(parsed.purchaseDiscountMode);
        if (parsed.itemTax) setItemTax(parsed.itemTax);
        if (parsed.itemTaxType) setItemTaxType(parsed.itemTaxType);
        if (parsed.itemAmount) setItemAmount(parsed.itemAmount);
        if (parsed.restockQuantity) setRestockQuantity(parsed.restockQuantity);
        if (parsed.itemDescription) setItemDescription(parsed.itemDescription);
        if (parsed.selectedCategories) setSelectedCategories(parsed.selectedCategories);
        if (parsed.itemBarcode) setItemBarcode(parsed.itemBarcode);
        if (parsed.hsnCode) setHsnCode(parsed.hsnCode);
        if (parsed.itemUnit) setItemUnit(parsed.itemUnit);
        if (parsed.packetSize) setPacketSize(parsed.packetSize);
        if (parsed.moq) setMoq(parsed.moq);
        if (parsed.imageUrl) setImageUrl(parsed.imageUrl);
      } catch (e) {
        console.error("Failed to parse draft storage", e);
      }
    }
    // Restore photos that were picked before leaving the page (e.g. "+ Add new group")
    if (imageStash.file) {
      setImageFile(imageStash.file);
      setImagePreview(URL.createObjectURL(imageStash.file));
    }
    if (imageStash.extra.length) {
      setAdditionalImageFiles(imageStash.extra);
      setAdditionalImagePreviews(imageStash.extra.map(f => URL.createObjectURL(f)));
    }

    // FIX: apply AFTER the draft restore so the searched name always wins
    // over a stale/old saved draft — this is the actual missing prefill step.
    if (prefillNameFromSearch) {
      setItemName(prefillNameFromSearch);
    }
  }, []);

  useEffect(() => {
    if (isModal) return; // NEW: don't pollute the normal Add-Item draft when used as a popup
    const draft = {
      itemName, itemMRP, itemSalesPrice, itemPurchasePrice, itemDiscount,
      PurchaseDiscount, itemDiscountMode, purchaseDiscountMode, itemTax, itemAmount, restockQuantity, itemDescription, selectedCategories,
      itemBarcode, hsnCode, itemUnit, packetSize, moq, imageUrl, priceTiers, quantitySlabs, customFields, itemTaxType
    };
    sessionStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft));
  }, [itemName, itemMRP, itemSalesPrice, itemPurchasePrice, itemDiscount, PurchaseDiscount, itemDiscountMode, purchaseDiscountMode, itemTax, itemAmount, restockQuantity, itemDescription, selectedCategories, itemBarcode, hsnCode, itemUnit, packetSize, moq, imageUrl, priceTiers, quantitySlabs, customFields]);

  const getUnitLabel = () => {
    if (activeStep > 0) return '1 pcs'; // tutorial sample data uses "pcs"
    if (itemUnit === 'box') return '10 pcs';
    if (itemUnit === 'doz') return '12 pcs';
    if (itemUnit === 'qt') return '100 pcs';
    if (itemUnit === 'ton') return '1000 pcs';
    if (itemUnit === 'pkt') return `${packetSize || 1} pcs`;
    if (LOOSE_UNITS.includes(itemUnit)) return `1 ${itemUnit}`;
    return '1 pcs';
  };

  useEffect(() => {
    setPageIsLoading(authLoading || loadingItemSettings || !dbOperations);
  }, [authLoading, loadingItemSettings, dbOperations]);

  const isActive = (path: string) => location.pathname === path;

  const fetchGroups = async () => {
    if (!dbOperations) return;
    try {
      setLoading(true);
      const groups = await dbOperations.getItemGroups();
      setItemGroups(groups);
      if (groups.length === 0) setSelectedCategories([]);
      const items = await dbOperations.syncItems();
      setAllItems(items || []);
    } catch (err) {
      setError('Failed to load item categories.');
    } finally {
      setLoading(false);
    }
  };

  const fetchNextBarcode = async (forceRefresh = false) => {
    if (!currentUser?.companyId || !itemSettings?.autoGenerateBarcode) return;

    if (!forceRefresh) {
      // Modal mode never loads the saved draft, so a stale draft barcode must not block
      // fetching one — but a prefilled barcode should be kept as-is.
      if (isModal && prefillData?.barcode) return;
      const draft = !isModal ? sessionStorage.getItem(DRAFT_STORAGE_KEY) : null;
      if (draft) {
        try {
          const parsed = JSON.parse(draft);
          if (parsed.itemBarcode) return;
        } catch (e) { }
      }
    }

    try {
      const counterRef = doc(db, 'companies', currentUser.companyId, 'counters', 'items');
      const snap = await getDoc(counterRef);
      let nextSeq = 1001;
      if (snap.exists()) {
        nextSeq = (snap.data().currentSequence || 1000) + 1;
      }
      const freeBarcode = await findNextFreeBarcode(nextSeq); // skips taken ones
      setItemBarcode(freeBarcode);
      setFetchedAutoBarcode(freeBarcode);
    } catch (e) {
      console.error("Failed to fetch next barcode", e);
    }
  };
  // true if an active (non-deleted) item already uses this barcode
  const isBarcodeTaken = async (code: string): Promise<boolean> => {
    if (!currentUser?.companyId) return false;
    // 1) quick local check (item barcodes + pricing-option barcodes)
    if (findBarcodeConflict(allItems, undefined, [{ barcode: code }])) return true;
    // 2) server check, in case the local list is stale
    try {
      const q = query(
        collection(db, 'companies', currentUser.companyId, 'items'),
        where('barcode', '==', code),
        limit(1)
      );
      const snap = await getDocs(q);
      if (snap.empty) return false;
      const d = snap.docs[0].data();
      return !d.isDeleted && !d.deleted;
    } catch {
      return false;
    }
  };

  // walks upward from startFrom until it finds a barcode nobody uses
  const findNextFreeBarcode = async (startFrom: number): Promise<string> => {
    let n = startFrom;
    for (let i = 0; i < 500; i++) {
      const candidate = String(n);
      if (!(await isBarcodeTaken(candidate))) return candidate;
      n++;
    }
    return String(Date.now()); // last-resort fallback
  };

  // suggestion for a barcode that is taken: 2177 -> 2178, ABC -> ABC-1
  const suggestNextBarcode = async (taken: string): Promise<string> => {
    if (/^\d+$/.test(taken)) return findNextFreeBarcode(Number(taken) + 1);
    for (let i = 1; i <= 500; i++) {
      const candidate = `${taken}-${i}`;
      if (!(await isBarcodeTaken(candidate))) return candidate;
    }
    return `${taken}-${Date.now()}`;
  };

  useEffect(() => { setLoading(catalogueGroupsLoading); }, [catalogueGroupsLoading]);

  useEffect(() => {
    if (dbOperations && currentUser && itemSettings) {
      fetchNextBarcode();
    }
  }, [dbOperations, currentUser, itemSettings]);

  const resetForm = () => {
    const keep = keepForNextRef.current; // true only when "+ Another" / "Save & new" was clicked
    setItemName('');
    setItemMRP('');
    setItemSalesPrice('');
    setItemPurchasePrice('');
    setItemDiscount('');
    setPurchaseDiscount('');
    if (!keep) { setItemDiscountMode('percent'); setPurchaseDiscountMode('percent'); }
    if (!keep) { setItemTax(''); setItemTaxType(''); }
    setItemAmount('');
    setItemPoints('');
    setRestockQuantity('');
    setItemDescription('');
    setHsnCode('');
    if (!keep) {
      setItemUnit('pcs');
      setPacketSize('');
      setUnitConv(null);
    }
    setImageUrl('');
    setImageFile(null);
    setImagePreview(null);
    setAdditionalImageFiles([]);
    setAdditionalImagePreviews([]);
    setMoq('1');
    if (!keep) setSelectedCategories([]);
    setShowCategoryDropdown(false);
    setItemVariants([]);
    setPriceTiers([]);
    setQuantitySlabs([]);
    // "Save & new": keep the field names, clear the values (IMEI field stays ready for the next phone)
    setCustomFields(prev => (keep ? prev.map(f => ({ ...f, value: '' })) : []));
    if (!keep) { setAddOnGroupIds([]); setAddOnPick({}); setAddOnLimit({}); setAddOnOpenId(null); }
    sessionStorage.removeItem(DRAFT_STORAGE_KEY);
    imageStash.file = null;
    imageStash.extra = [];
    if (imageInputRef.current) imageInputRef.current.value = '';
    if (cameraInputRef.current) cameraInputRef.current.value = '';
    fetchNextBarcode();
    keepForNextRef.current = false;
  };

  const reserveSequenceBlock = async (count: number): Promise<number> => {
    if (!currentUser?.companyId) throw new Error("No Company ID");
    const counterRef = doc(db, 'companies', currentUser.companyId, 'counters', 'items');
    try {
      return await runTransaction(db, async (transaction) => {
        const counterDoc = await transaction.get(counterRef);
        let lastSeq = 1000;
        if (counterDoc.exists()) {
          lastSeq = counterDoc.data().currentSequence || 1000;
        }
        const nextSeq = lastSeq + count;
        transaction.set(counterRef, { currentSequence: nextSeq }, { merge: true });
        return lastSeq + 1;
      });
    } catch (e) {
      return Date.now();
    }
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
  const handleAdditionalImagesChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    setIsImageCompressing(true);
    try {
      const options = { maxSizeMB: 0.5, maxWidthOrHeight: 1024, useWebWorker: true };
      const compressed = await Promise.all(files.map(f => imageCompression(f, options)));
      if (!isModal) imageStash.extra = [...imageStash.extra, ...compressed];
      setAdditionalImageFiles(prev => [...prev, ...compressed]);
      setAdditionalImagePreviews(prev => [...prev, ...compressed.map(f => URL.createObjectURL(f))]);
    } catch {
      setModal({ message: 'Failed to process one or more images.', type: State.ERROR });
    } finally {
      setIsImageCompressing(false);
    }
  };

  const removeAdditionalImage = (idx: number) => {
    imageStash.extra = imageStash.extra.filter((_, i) => i !== idx);
    setAdditionalImageFiles(prev => prev.filter((_, i) => i !== idx));
    setAdditionalImagePreviews(prev => prev.filter((_, i) => i !== idx));
  };
  const handleImageChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Show crop modal first before compressing
    const objectUrl = URL.createObjectURL(file);
    pendingRawFile.current = file;
    setRawImageSrc(objectUrl);
    setCrop(undefined);
    setCompletedCrop(null);
    setShowCropModal(true);
  };

  const handleCropConfirm = async () => {
    if (!imgRef.current || !completedCrop || completedCrop.width === 0 || completedCrop.height === 0) {
      // No crop selected — use original file
      if (!pendingRawFile.current) return;
      applyCompression(pendingRawFile.current);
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

  const applyCompression = async (file: File) => {
    setIsImageCompressing(true);
    try {
      const options = { maxSizeMB: 0.5, maxWidthOrHeight: 1024, useWebWorker: true };
      const compressedFile = await imageCompression(file, options);
      if (!isModal) imageStash.file = compressedFile;
      setImageFile(compressedFile);
      setImagePreview(URL.createObjectURL(compressedFile));
    } catch {
      setModal({ message: 'Failed to compress image.', type: State.ERROR });
    } finally {
      setIsImageCompressing(false);
    }
  };

  const handleImageLoaded = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const { width, height } = e.currentTarget;
    // Default to a centered square crop
    const centeredCrop = centerCrop(
      makeAspectCrop({ unit: '%', width: 80 }, 1, width, height),
      width, height
    );
    setCrop(centeredCrop);
  };
  const addPriceTier = () => {
    setPriceTiers(prev => [...prev, emptyPriceTierForm()]);
  };

  // base price x quantity, rounded to 2 decimals. '' when either value is missing.
  const calcTierPrice = (base: string, qty: number): string => {
    const b = parseFloat(base);
    if (!b || !qty || qty <= 0) return '';
    return String(Math.round(b * qty * 100) / 100);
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
          updated.mrp = sync(t.mrp, itemMRP, 'mrp');
          updated.salesPrice = sync(t.salesPrice, itemSalesPrice, 'salesPrice');
          updated.purchasePrice = sync(t.purchasePrice, itemPurchasePrice, 'purchasePrice');
        }
        return updated;
      })
    );
  };

  const removePriceTier = (id: string) => {
    setPriceTiers(prev => prev.filter(t => t.id !== id));
  };

  // Keep untouched tier prices in sync when the base prices change
  const prevBaseRef = useRef({ mrp: itemMRP, sale: itemSalesPrice, purchase: itemPurchasePrice });
  useEffect(() => {
    const old = prevBaseRef.current;
    prevBaseRef.current = { mrp: itemMRP, sale: itemSalesPrice, purchase: itemPurchasePrice };
    if (old.mrp === itemMRP && old.sale === itemSalesPrice && old.purchase === itemPurchasePrice) return;

    setPriceTiers(prev =>
      prev.map(t => {
        const qty = parseFloat(String(t.quantity)) || 0;
        if (!qty) return t;
        const sync = (cur: any, oldBase: string, newBase: string) => {
          const curStr = String(cur ?? '');
          return curStr === '' || curStr === calcTierPrice(oldBase, qty)
            ? calcTierPrice(newBase, qty)
            : cur;
        };
        return {
          ...t,
          mrp: sync(t.mrp, old.mrp, itemMRP),
          salesPrice: sync(t.salesPrice, old.sale, itemSalesPrice),
          purchasePrice: sync(t.purchasePrice, old.purchase, itemPurchasePrice),
        };
      })
    );
  }, [itemMRP, itemSalesPrice, itemPurchasePrice]);

  const addQuantitySlab = () => {
    setQuantitySlabs(prev => {
      // Auto-suggest next "From Qty" = previous "To Qty" + 1
      const last = prev[prev.length - 1];
      const nextMin = prev.length === 0 ? 1 : (last.maxQty !== null ? last.maxQty + 1 : last.minQty + 1);
      return [
        ...prev,
        { id: crypto.randomUUID(), minQty: nextMin, maxQty: null, salesPrice: 0 },
      ];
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
  // A pricing option the user added but never filled in at all
  const isTierEmpty = (t: PriceTierForm) =>
    !String(t.label ?? '').trim() &&
    !String(t.quantity ?? '').trim() &&
    !String(t.mrp ?? '').trim() &&
    !String(t.salesPrice ?? '').trim() &&
    !String(t.purchasePrice ?? '').trim() &&
    !String(t.barcode ?? '').trim();
  const handleAddItem = async () => {
    if (!dbOperations || !currentUser || !itemSettings) {
      setModal({ message: 'App not ready.', type: State.ERROR }); return;
    }
    setError(null); setSuccess(null); setModal(null);

    // Free plan: 100 items
    if (freeItemSlotsLeft(currentUser.plan, planUsage.items) <= 0) {
      setItemLimitNote(ITEM_LIMIT_MESSAGE); return;
    }

    // Open any collapsed card that still has a required field empty, so the error is visible
    const st: any = itemSettings;
    if ((st.requireTax && !itemTax.trim()) || (st.requireHsnCode && !hsnCode.trim())) openCard('tax');
    if ((st.requireStock && !itemAmount.trim()) || (st.requireRestockQuantity && !restockQuantity.trim()) || (st.requireMoq && !moq.trim())) openCard('stock');
    if (st.requireCategory && selectedCategories.length === 0) openCard('organise');

    if (!itemName.trim()) {
      setModal({ message: 'Item Name is required.', type: State.ERROR }); return;
    }

    if (itemSettings.requireBarcode && !itemBarcode.trim()) {
      setModal({ message: 'Barcode is required.', type: State.ERROR }); return;
    }

    const mrpValue = parseFloat(itemMRP) || 0;
    const saleValue = parseFloat(itemSalesPrice) || 0;
    const purchaseValue = parseFloat(itemPurchasePrice) || 0;

    if (mrpValue === 0 && saleValue === 0) {
      setModal({ message: 'Please enter either MRP or Sales Price.', type: State.ERROR }); return;
    }
    // Only validate/save tiers when the feature is enabled in settings
    // Completely empty options are ignored; half-filled ones are still validated below
    const activeTiers = itemSettings.enablePriceTiers
      ? priceTiers.filter(t => !isTierEmpty(t)).map(fromPriceTierForm)
      : [];

    // Validate price tiers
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

    // Check duplicate tier barcodes don't collide with each other or main barcode
    const allTierBarcodes = activeTiers.map(t => t.barcode?.trim()).filter(Boolean);
    if (new Set(allTierBarcodes).size !== allTierBarcodes.length) {
      openCard('tiers');
      setModal({ message: 'Two pricing options cannot share the same barcode.', type: State.ERROR });
      return;
    }
    if (allTierBarcodes.includes(itemBarcode.trim())) {
      openCard('tiers');
      setModal({ message: 'A pricing option barcode cannot be the same as the item barcode.', type: State.ERROR });
      return;
    }
    for (const tier of activeTiers) {
      const tierBarcodeError = tier.barcode ? validateSkuFormat(tier.barcode) : null;
      if (tierBarcodeError) {
        openCard('tiers');
        setModal({ message: `Pricing option "${tier.label}": ${tierBarcodeError}`, type: State.ERROR });
        return;
      }
    }

    // Quantity slabs (volume pricing) — only when enabled in settings
    const activeSlabs = (itemSettings as any).enableQuantitySlabs ? quantitySlabs : [];
    if (activeSlabs.length > 0 && activeTiers.length > 0) {
      openCard('slabs'); openCard('tiers');
      setModal({ message: 'Use either Pricing Options or Quantity Pricing, not both.', type: State.ERROR });
      return;
    }
    const slabError = validateQuantitySlabs(activeSlabs, mrpValue);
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
    if (mrpValue > 0 && saleValue > 0 && saleValue > mrpValue) {
      setModal({ message: 'Sales Price cannot be greater than MRP', type: State.ERROR }); return;
    }

    const pointsValue = enableItemPoints ? Math.floor(parseFloat(itemPoints) || 0) : 0;
    if (pointsValue < 0) {
      openCard('pricing');
      setModal({ message: 'Points on sale cannot be negative.', type: State.ERROR }); return;
    }

    if (itemSettings.requireImage && !imageFile && !imageUrl.trim()) {
      setModal({ message: 'Product Image is required.', type: State.ERROR }); return;
    }
    if (itemSettings.requireCategory && selectedCategories.length === 0) {
      setModal({ message: 'Category is required.', type: State.ERROR }); return;
    }
    if (itemSettings.requirePurchasePrice && !itemPurchasePrice.trim()) {
      setModal({ message: 'Purchase Price is required.', type: State.ERROR }); return;
    }
    if (itemSettings.requireSaleDiscount && !itemDiscount.trim()) {
      setModal({ message: 'Sale Discount is required.', type: State.ERROR }); return;
    }
    if (itemSettings.requirePurchaseDiscount && !PurchaseDiscount.trim()) {
      setModal({ message: 'Purchase Discount is required.', type: State.ERROR }); return;
    }
    if (itemSettings.requireDiscount && !itemDiscount.trim() && !PurchaseDiscount.trim()) {
      setModal({ message: 'Discount is required.', type: State.ERROR }); return;
    }
    if (itemSettings.requireTax && !itemTax.trim()) {
      setModal({ message: 'Tax is required.', type: State.ERROR }); return;
    }
    if (itemSettings.requireHsnCode && !hsnCode.trim()) {
      setModal({ message: 'HSN Code is required.', type: State.ERROR }); return;
    }
    if (itemSettings.requireStock && !itemAmount.trim()) {
      setModal({ message: 'Opening Stock is required.', type: State.ERROR }); return;
    }
    if (itemSettings.requireRestockQuantity && !restockQuantity.trim()) {
      setModal({ message: 'Restock Level is required.', type: State.ERROR }); return;
    }
    if (itemSettings.requireMoq && !moq.trim()) {
      setModal({ message: 'MOQ is required.', type: State.ERROR }); return;
    }
    if (itemSettings.requireUnit && !itemUnit.trim()) {
      setModal({ message: 'Unit is required.', type: State.ERROR }); return;
    }

    if (itemUnit === 'pkt' && (!packetSize.trim() || parseInt(packetSize, 10) <= 0)) {
      setModal({ message: 'Please enter a valid quantity for the Packet.', type: State.ERROR }); return;
    }
    const unitConvError = unitConv ? validateUnitConversion(itemUnit, unitConv) : null;
    if (unitConvError) {
      setModal({ message: unitConvError, type: State.ERROR }); return;
    }

    // Discount can be typed as % or as ₹ — always saved as a percentage
    const salePct = discountToPercent(parseFloat(itemDiscount) || 0, itemDiscountMode, saleValue || mrpValue);
    if (salePct === null) {
      setModal({ message: 'Sale discount amount must be more than 0 and not more than the sales price.', type: State.ERROR }); return;
    }
    const purchasePct = discountToPercent(parseFloat(PurchaseDiscount) || 0, purchaseDiscountMode, purchaseValue || mrpValue);
    if (purchasePct === null) {
      setModal({ message: 'Purchase discount amount must be more than 0 and not more than the purchase price.', type: State.ERROR }); return;
    }
    let finalSaleDiscount = salePct;
    let finalPurchaseDiscount = purchasePct;
    if (mrpValue > 0 && purchaseValue > 0) finalPurchaseDiscount = 0;

    // --- FIX: Fallback to auto-generated barcode if input is empty ---
    let finalBarcode = itemBarcode.trim() || fetchedAutoBarcode;

    // --- STRICT BLOCK: Absolutely no empty strings allowed ---
    if (!finalBarcode) {
      setModal({ message: 'Barcode is required and cannot be empty.', type: State.ERROR });
      return;
    }

    // Format check: show a clear message instead of a generic save failure
    const barcodeFormatError = validateSkuFormat(finalBarcode);
    if (barcodeFormatError) {
      setModal({ message: barcodeFormatError, type: State.ERROR });
      return;
    }

    // NEW: if this barcode is already used, move to the next free one
    if (await isBarcodeTaken(finalBarcode)) {
      const taken = finalBarcode;
      const wasAuto = !itemBarcode.trim() || taken === fetchedAutoBarcode;
      const next = await suggestNextBarcode(taken);
      setItemBarcode(next);
      if (wasAuto) {
        // auto-generated: silently switch and keep saving
        setFetchedAutoBarcode(next);
        finalBarcode = next;
      } else {
        // typed/scanned by the user: don't change it behind their back
        setModal({
          message: `Barcode ${taken} already exists. The next available barcode ${next} has been filled in. Tap Save again to use it.`,
          type: State.ERROR,
        });
        return;
      }
    }

    // Item barcode and pricing-option barcodes must not clash with any existing item's barcodes
    const barcodeConflict = findBarcodeConflict(
      allItems,
      undefined,
      [
        { barcode: finalBarcode },
        ...activeTiers.map(t => ({ label: t.label, barcode: t.barcode || '' })),
      ]
    );
    if (barcodeConflict) {
      setModal({ message: barcodeConflict, type: State.ERROR });
      return;
    }

    setIsSaving(true);

    try {
      const itemsRef = collection(db, 'companies', currentUser.companyId, 'items');
      const q = query(itemsRef, where('barcode', '==', finalBarcode), limit(1));
      const snapshot = await getDocs(q);

      if (!snapshot.empty) {
        const existingDoc = snapshot.docs[0].data();
        if (!existingDoc.isDeleted && !existingDoc.deleted) {
          setModal({ message: `Barcode ${finalBarcode} already exists.`, type: State.ERROR });
          setIsSaving(false);
          return;
        }
      }

      let currentMultiplier = 1;
      if (itemUnit === 'box') currentMultiplier = 10;
      if (itemUnit === 'doz') currentMultiplier = 12;
      if (itemUnit === 'qt') currentMultiplier = 100;
      if (itemUnit === 'ton') currentMultiplier = 1000;
      if (itemUnit === 'pkt') currentMultiplier = parseInt(packetSize, 10) || 1;

      let finalUploadedImageUrl = null;
      // Thumbnails for the storefront cards (see src/lib/itemPhotoUpload.ts)
      const newThumbs: ItemThumb[] = [];
      if (imageFile) {
        const photoPath = `companies/${currentUser.companyId}/items/${finalBarcode}_${Date.now()}`;
        const storageRef = ref(storage, photoPath);
        const [, thumbUrl] = await Promise.all([
          uploadBytes(storageRef, imageFile, photoUploadMetadata(imageFile)),
          uploadItemThumb(storage, photoPath, imageFile),
        ]);
        finalUploadedImageUrl = await getDownloadURL(storageRef);
        if (thumbUrl) newThumbs.push({ src: finalUploadedImageUrl, thumb: thumbUrl });
      } else if (imageUrl.trim()) {
        finalUploadedImageUrl = formatImageUrl(imageUrl);
      }

      const additionalUploadedUrls: string[] = [];
      for (const file of additionalImageFiles) {
        const extraPath = `companies/${currentUser.companyId}/items/${finalBarcode}_extra_${Date.now()}_${Math.random().toString(36).slice(2)}`;
        const extraRef = ref(storage, extraPath);
        const [, thumbUrl] = await Promise.all([
          uploadBytes(extraRef, file, photoUploadMetadata(file)),
          uploadItemThumb(storage, extraPath, file),
        ]);
        const extraUrl = await getDownloadURL(extraRef);
        additionalUploadedUrls.push(extraUrl);
        if (thumbUrl) newThumbs.push({ src: extraUrl, thumb: thumbUrl });
      }

      const newItemData: any = {
        name: itemName.trim(),
        mrp: mrpValue,
        salesPrice: saleValue,
        purchasePrice: purchaseValue,
        discount: finalSaleDiscount,
        purchasediscount: finalPurchaseDiscount,
        tax: parseFloat(itemTax) || 0,
        itemTaxType: itemTaxType || null,
        hsnSac: hsnCode.trim(),
        description: itemDescription.trim(),
        itemGroupId: selectedCategories[0] || '',
        itemGroupIds: selectedCategories,
        stock: parseQty(itemAmount, itemUnit),
        amount: parseQty(itemAmount, itemUnit),
        barcode: finalBarcode,
        restockQuantity: parseQty(restockQuantity, itemUnit),
        moq: parseQty(moq, itemUnit) || 1,
        salePoints: pointsValue,
        unit: itemUnit.trim(),
        unitMultiplier: currentMultiplier,
        packetSize: itemUnit === 'pkt' ? parseInt(packetSize, 10) : null,
        ...(unitConv ? { unitConversion: unitConv } : {}),
        imageUrl: finalUploadedImageUrl,
        imageUrls: [finalUploadedImageUrl, ...additionalUploadedUrls].filter((u): u is string => Boolean(u)),
        ...(newThumbs.length ? { thumbs: newThumbs } : {}),
        isDeleted: false,
        variants: itemVariants,
        priceTiers: activeTiers,
        quantitySlabs: [...activeSlabs].sort((a, b) => a.minQty - b.minQty),
        addOnGroupIds: addOnsActive ? addOnGroupIds : [],
        addOnPicks: addOnsActive ? buildAddOnPicks(addOnGroupIds, addOnPick, addOnLimit, addOnTemplates) : [],
        customFields: enableCustomFields ? cleanCustomFields(customFields) : [],
      };

      await dbOperations.createItem(newItemData, finalBarcode);

      if (finalBarcode === fetchedAutoBarcode) {
        const counterRef = doc(db, 'companies', currentUser.companyId, 'counters', 'items');
        await runTransaction(db, async (transaction) => {
          const counterDoc = await transaction.get(counterRef);
          const currentDBSeq = counterDoc.exists() ? (counterDoc.data().currentSequence || 1000) : 1000;
          const used = parseInt(finalBarcode, 10);
          // jump the counter to the barcode actually used (it may have skipped taken numbers)
          const newSeq = Number.isFinite(used) ? Math.max(currentDBSeq + 1, used) : currentDBSeq + 1;
          transaction.set(counterRef, { currentSequence: newSeq }, { merge: true });
        });
      }

      // NEW: modal mode — hand the created item back to the caller (e.g. Purchase page) and stop here
      if (isModal && onItemCreated) {
        onItemCreated({ ...newItemData, id: finalBarcode });
        setIsSaving(false);
        return;
      }

      const savedAndNew = keepForNextRef.current; // read before resetForm clears it
      if (savedAndNew) {
        setSuccess(`Item "${itemName}" added. The form is ready for your next item — unit, GST rate and categories are kept from this one.`);
        // Explain the button once per device, then the banner above does the job
        try {
          if (!localStorage.getItem(SAVE_AND_NEW_SEEN_KEY)) {
            localStorage.setItem(SAVE_AND_NEW_SEEN_KEY, '1');
            setModal({
              message: `"${itemName}" is saved. Save & new clears the form so you can add the next item straight away, and keeps this item's unit, GST rate and categories so similar items are quicker to add.`,
              type: State.SUCCESS,
            });
          }
        } catch { /* storage blocked — the banner still explains it */ }
      } else {
        setSuccess(`Item "${itemName}" added!`);
      }
      resetForm();
      requestAnimationFrame(() => {
        successBannerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
      setTimeout(() => setSuccess(null), 30000);

    } catch (err: any) {
      setError('Failed to add item.');
      setModal({ message: err.message, type: State.ERROR });
    } finally {
      setIsSaving(false);
    }
  };

  const handleFileSelected = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setPendingFile(file);
    setShowImportModal(true); // Open the modal instead of uploading right away
  };

  const executeImport = async () => {
    if (!pendingFile || !dbOperations || !currentUser || !itemSettings || !currentUser.companyId) return;

    setShowImportModal(false);
    setIsUploading(true);
    setUploadProgress(null);
    setImportFailures([]);
    setImportReasonSummary([]);
    setShowFailureDialog(false);
    setError(null); setSuccess(null); setModal(null);

    try {
      const arrayBuffer = await pendingFile.arrayBuffer();
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(arrayBuffer);

      const worksheet = workbook.worksheets[0];
      if (!worksheet) throw new Error("Excel file is empty.");

      const images = worksheet.getImages();
      const rowImageMap = new Map<number, any>();
      for (const image of images) {
        const rowIndex = image.range.tl.row;
        const imgData = workbook.getImage(Number(image.imageId));
        rowImageMap.set(rowIndex, imgData);
      }

      let headerRowNum = 1;
      for (let r = 1; r <= Math.min(worksheet.rowCount, 15); r++) {
        const firstCell = worksheet.getRow(r).getCell(1).text?.trim().toLowerCase();
        if (firstCell && (firstCell.includes('item name') || firstCell === 'name')) {
          headerRowNum = r;
          break;
        }
      }
      const dataStartRow = headerRowNum + 2;

      // --- HELPER FIX: Extracted to ensure total count perfectly matches loop evaluation ---
      const safeGetVal = (rowObj: any, colIdx: number) => {
        const val = rowObj.getCell(colIdx).value;
        if (val === null || val === undefined) return "";
        if (typeof val === 'object' && 'hyperlink' in val) return (val.hyperlink || val.text || "").toString().trim();
        if (typeof val === 'object' && 'richText' in val) return val.richText.map((rt: any) => rt.text).join('').trim();
        return val.toString().trim();
      };
      // The Item Report export ends with a "TOTAL (443 items)" row. It is not an item, so never import it.
      const isTotalsRow = (name: string) => /^total\s*\(\s*[\d,]+\s*items?\s*\)$/i.test(name.trim());
      // Every non-empty header after column 16 (Description) is a custom field
      const customColumns: { col: number; label: string; type: CustomFieldType }[] = [];
      if (enableCustomFields) {
        const headerRow = worksheet.getRow(headerRowNum);
        for (let c = 17; c <= worksheet.columnCount; c++) {
          const rawHeader = safeGetVal(headerRow, c);
          if (rawHeader.trim().startsWith('■')) continue;   // report-only columns (Opening Bal., Stock In...)
          const cleaned = rawHeader
            .replace(/^[^A-Za-z0-9]+/, '')
            .replace(/^custom\s*:\s*/i, '')
            .trim();
          if (!cleaned || cleaned.toLowerCase() === 'your own field') continue;
          const label = canonicalCustomLabel(cleaned, customLabelSuggestions);
          customColumns.push({ col: c, label, type: fieldTypeOf(label, knownCustom) });
        }
      }

      let processedCount = 0, createdCount = 0, updatedCount = 0, failedCount = 0, skippedCount = 0;
      let totalItems = 0;
      // Breaks down WHY rows failed, since "missing prices or Name" was a
      // catch-all covering several unrelated validation rules — makes the
      // actual rejection reason visible instead of a single opaque count.
      const failReasons = { missingPrice: 0, invalidPricing: 0, purchasePriceRequired: 0, unknownLocation: 0, negativeValue: 0, invalidBarcode: 0, invalidDiscount: 0, planLimit: 0, other: 0 };
      // Free plan: new rows beyond the 100-item limit are refused (updates still apply)
      const itemSlots = freeItemSlotsLeft(currentUser.plan, planUsage.items);
      // Details of every failed row (Excel row number, item name, barcode, reason)
      const failedRows: { row: number; name: string; barcode: string; reason: string }[] = [];

      for (let r = dataStartRow; r <= worksheet.rowCount; r++) {
        const name = safeGetVal(worksheet.getRow(r), 1);
        if (name && !name.toLowerCase().includes('full product name') && !isTotalsRow(name)) totalItems++;
      }
      setUploadProgress({ current: 0, total: totalItems });

      let currentGroups = await dbOperations.getItemGroups();
      const groupMap = new Map<string, string>();
      currentGroups.forEach(g => groupMap.set(g.name.toLowerCase().trim(), g.id!));
      // Maps a "Location" cell value (godown name) to its godown id.
      // "Shop" / blank always means item.stock — never a godown.
      const godownNameMapImport = new Map<string, string>();
      godowns.forEach(g => godownNameMapImport.set(g.name.toLowerCase().trim(), g.id));
      const allExistingItems = await dbOperations.syncItems();
      const itemMapByBarcode = new Map<string, any>();
      const itemMapByName = new Map<string, any>();

      allExistingItems.forEach(item => {
        if (item.barcode) itemMapByBarcode.set(item.barcode.trim(), item);
        if (item.name) itemMapByName.set(item.name.toLowerCase().trim(), item);
      });

      // Only peek at the counter here — do NOT reserve/increment it yet.
      // The DB counter must move only by the number of barcodes that end up
      // actually attached to successfully created items, so the real
      // increment happens once at the end of the import based on that count.
      let nextSeqNumber = 0;
      if (importMode === 'create_update') {
        const counterRef = doc(db, 'companies', currentUser.companyId, 'counters', 'items');
        const counterSnap = await getDoc(counterRef);
        const lastSeq = counterSnap.exists() ? (counterSnap.data().currentSequence || 1000) : 1000;
        nextSeqNumber = lastSeq + 1;
      }
      let barcodesUsed = 0;
      const startSeqNumber = nextSeqNumber;

      for (let rowNum = dataStartRow; rowNum <= worksheet.rowCount; rowNum++) {
        const row = worksheet.getRow(rowNum);
        const rawName = safeGetVal(row, 1);
        if (!rawName || rawName.toLowerCase().includes('full product name') || isTotalsRow(rawName)) continue;

        await new Promise(resolve => setTimeout(resolve, 0));
        setUploadProgress({ current: processedCount + 1, total: totalItems });

        const rowBarcodeStr = safeGetVal(row, 2);
        let rowMRP = parseFloat(safeGetVal(row, 3)) || 0;
        let rowSale = parseFloat(safeGetVal(row, 4)) || 0;
        const rowPurchase = parseFloat(safeGetVal(row, 5)) || 0;
        // Read as text: "5" / "5%" = percent, "₹50" / "Rs 50" = amount (converted below once prices are final)
        const rowSaleDiscountRaw = safeGetVal(row, 6);
        const rowPurchaseDiscountRaw = safeGetVal(row, 7);
        const rowTax = parseFloat(safeGetVal(row, 8)) || 0;
        const rowHsn = safeGetVal(row, 9);
        let csvCategoryValue = safeGetVal(row, 10);

        if (csvCategoryValue && ['uncategorized', 'none', 'n/a', 'null'].includes(csvCategoryValue.toLowerCase())) {
          csvCategoryValue = "";
        }

        const stockVal = parseInt(safeGetVal(row, 11)) || 0;
        const rowLocationStr = safeGetVal(row, 12);
        const rowRestock = parseInt(safeGetVal(row, 13)) || 0;
        const rowMoq = parseInt(safeGetVal(row, 14)) || 1;
        const rowImageUrlStr = safeGetVal(row, 15);
        const rowDescription = safeGetVal(row, 16);
        const rowCustom = customColumns
          .map(c => {
            const cell = row.getCell(c.col).value;
            const value = c.type === 'date'
              ? toIsoDate(cell instanceof Date ? cell : safeGetVal(row, c.col))
              : safeGetVal(row, c.col);
            return { label: c.label, value, type: c.type };
          })
          .filter(c => c.value);
        // Resolve the Location cell. Blank or "Shop" (case-insensitive) → item.stock.
        // Otherwise must match an existing godown name exactly (case-insensitive).
        const trimmedLocation = rowLocationStr.trim().toLowerCase();
        const isShopLocation = !trimmedLocation || trimmedLocation === SHOP_NAME.toLowerCase();
        const targetGodownId = !isShopLocation ? godownNameMapImport.get(trimmedLocation) : undefined;

        // Looked up early (moved ahead of price validation below) so a blank
        // price cell on a row that matches an existing item — e.g. a report
        // export re-uploaded to update stock/other fields — can fall back to
        // that item's current price instead of being rejected outright. Only
        // genuinely new items (no existing match) are held to "must supply a
        // price" below.
        let existingItem = null;
        if (rowBarcodeStr && itemMapByBarcode.has(rowBarcodeStr)) {
          existingItem = itemMapByBarcode.get(rowBarcodeStr);
        } else if (itemMapByName.has(rawName.toLowerCase())) {
          existingItem = itemMapByName.get(rawName.toLowerCase());
        }

        if (rowMRP === 0 && rowSale === 0 && existingItem) {
          rowMRP = existingItem.mrp || 0;
          rowSale = existingItem.salesPrice || 0;
        }

        // Prices are final here, so ₹ discounts can be turned into % of the right base
        const saleDiscParsed = parseDiscountCell(rowSaleDiscountRaw, rowSale || rowMRP);
        const purDiscParsed = parseDiscountCell(rowPurchaseDiscountRaw, rowPurchase || rowMRP);
        const rowSaleDiscount = saleDiscParsed.percent;
        const rowPurchaseDiscount = purDiscParsed.percent;

        // --- STRICT VALIDATION FIX ---
        // Catches bad data early and increments fail count properly
        let rowIsValid = true;
        let rowFailMsg = '';
        if (rowMRP === 0 && rowSale === 0) { rowIsValid = false; failReasons.missingPrice++; rowFailMsg = 'MRP & Sales Price missing'; }
        else if (rowMRP > 0 && rowSale > 0 && rowSale > rowMRP) { rowIsValid = false; failReasons.invalidPricing++; rowFailMsg = `Sales Price ${rowSale} > MRP ${rowMRP}`; }
        else if (itemSettings.requirePurchasePrice && rowPurchase <= 0) { rowIsValid = false; failReasons.purchasePriceRequired++; rowFailMsg = 'Purchase Price required'; }
        else if (trimmedLocation && !isShopLocation && !targetGodownId) { rowIsValid = false; failReasons.unknownLocation++; rowFailMsg = `Unknown location "${rowLocationStr}"`; }
        else if (rowBarcodeStr && !existingItem && validateSkuFormat(rowBarcodeStr)) { rowIsValid = false; failReasons.invalidBarcode++; rowFailMsg = 'Invalid barcode (letters, numbers, - and _ only, max 100)'; }
        else if (!saleDiscParsed.ok || !purDiscParsed.ok) { rowIsValid = false; failReasons.invalidDiscount++; rowFailMsg = 'Discount amount is negative or more than the price'; }

        // --- NEGATIVE VALUE GUARD ---
        // Only checks MRP/Sale/Purchase price and their discounts — the
        // fields that genuinely can't be negative. Stock, tax, restock
        // level, and MOQ are deliberately NOT checked here: this app allows
        // negative stock (e.g. a sale recorded before its matching purchase
        // entry), and a report export of such an item legitimately carries
        // that negative figure through; rejecting the row would block every
        // other field on it from being updated too.
        if (
          rowIsValid && (
            rowMRP < 0 ||
            rowSale < 0 ||
            rowPurchase < 0 ||
            rowSaleDiscount < 0 ||
            rowPurchaseDiscount < 0
          )
        ) {
          rowIsValid = false;
          failReasons.negativeValue++;
          rowFailMsg = 'Negative price or discount';
        }

        if (!rowIsValid) {
          failedCount++;
          processedCount++;
          failedRows.push({ row: rowNum, name: rawName, barcode: rowBarcodeStr, reason: rowFailMsg });
          continue;
        }

        let targetGroupId = "";
        if (csvCategoryValue && (importMode === 'create_update' || updateFields.category)) {
          const categoryLower = csvCategoryValue.toLowerCase();
          if (groupMap.has(categoryLower)) {
            targetGroupId = groupMap.get(categoryLower)!;
          } else {
            try {
              const newGroupId = await dbOperations.createItemGroup({ name: csvCategoryValue, description: 'Auto-created via Bulk Import' });
              if (typeof newGroupId === 'string') {
                groupMap.set(categoryLower, newGroupId);
                targetGroupId = newGroupId;
              }
            } catch (e) { /* fallback */ }
          }
        }

        let finalUploadedImageUrl = null;
        let rowThumbUrl: string | null = null;
        const embeddedImageData = rowImageMap.get(rowNum - 1);

        if (embeddedImageData) {
          try {
            const tempBarcode = rowBarcodeStr || String(nextSeqNumber);
            const imageBlob = new Blob([embeddedImageData.buffer], { type: `image/${embeddedImageData.extension}` });
            const photoPath = `companies/${currentUser.companyId}/items/${tempBarcode}_${Date.now()}.${embeddedImageData.extension}`;
            const storageRef = ref(storage, photoPath);
            const [, thumbUrl] = await Promise.all([
              uploadBytes(storageRef, imageBlob, photoUploadMetadata(imageBlob)),
              uploadItemThumb(storage, photoPath, imageBlob),
            ]);
            finalUploadedImageUrl = await getDownloadURL(storageRef);
            rowThumbUrl = thumbUrl;
          } catch (uploadErr) {
            console.error("Firebase Image Upload Failed:", uploadErr);
          }
        } else if (rowImageUrlStr) {
          finalUploadedImageUrl = formatImageUrl(rowImageUrlStr);
        }
        // Only the cover changes on import; keep thumbnails of the item's other photos.
        const rowThumbsPatch = finalUploadedImageUrl && rowThumbUrl
          ? {
            thumbs: mergeItemThumbs(
              existingItem?.thumbs,
              [{ src: finalUploadedImageUrl, thumb: rowThumbUrl }],
              [finalUploadedImageUrl, ...(existingItem?.imageUrls || [])],
            ),
          }
          : {};

        if (importMode === 'update_only') {
          if (!existingItem) {
            skippedCount++;
            processedCount++;
            continue;
          }

          const updates: any = {};
          if (updateFields.name) updates.name = rawName;
          if (updateFields.mrp) updates.mrp = rowMRP;
          if (updateFields.salesPrice) updates.salesPrice = rowSale;
          if (updateFields.purchasePrice) updates.purchasePrice = rowPurchase;
          if (updateFields.stock) {
            if (targetGodownId) {
              // Godown stock lives in a map — dot-path key updates just that bucket,
              // leaving Shop stock and other godowns untouched.
              updates[`godownStock.${targetGodownId}`] = stockVal;
            } else {
              updates.stock = stockVal;
              updates.amount = stockVal;
            }
          }
          if (updateFields.category && targetGroupId) {
            updates.itemGroupId = targetGroupId;
            updates.itemGroupIds = [targetGroupId];
          }
          if (updateFields.discount) { updates.discount = rowSaleDiscount; updates.purchasediscount = rowPurchaseDiscount; }
          if (finalUploadedImageUrl) {
            updates.imageUrl = finalUploadedImageUrl;
            Object.assign(updates, rowThumbsPatch);
          }
          if (updateFields.tax) updates.tax = rowTax;
          if (updateFields.hsnCode) updates.hsnSac = rowHsn;
          if (updateFields.restockQuantity) updates.restockQuantity = rowRestock;
          if (updateFields.moq) updates.moq = rowMoq;
          if (updateFields.description) updates.description = rowDescription;
          if (updateFields.customFields && rowCustom.length) {
            updates.customFields = mergeCustomFields(existingItem.customFields, rowCustom);
          }

          try {
            await dbOperations.updateItem(existingItem.id, updates);
            updatedCount++;
          } catch (e: any) {
            failedCount++;
            failReasons.other++;
            failedRows.push({ row: rowNum, name: rawName, barcode: existingItem.barcode || rowBarcodeStr, reason: `Save error: ${e?.message || 'unknown error'}` });
          }

        } else {
          let finalRowBarcode = rowBarcodeStr;
          let usedAutoBarcode = false;

          if (!existingItem && !finalRowBarcode) {
            while (itemMapByBarcode.has(String(nextSeqNumber))) nextSeqNumber++; // skip taken
            finalRowBarcode = String(nextSeqNumber);
            nextSeqNumber++;
            usedAutoBarcode = true;
          } else if (existingItem) {
            finalRowBarcode = existingItem.barcode;
          }
          // Decide where the stockVal quantity actually lands:
          // - No godown match → Shop (item.stock), same as before this feature.
          // - Godown match + brand-new item → item.stock starts at 0, all opening
          //   stock goes into godownStock.
          // - Godown match + existing item → Shop stock is left completely untouched;
          //   only that godown's bucket is bumped via a dot-path key.
          let stockFieldValue = stockVal;
          let amountFieldValue = stockVal;
          let includeStockFields = true;
          const godownUpdatePatch: Record<string, any> = {};

          if (targetGodownId) {
            if (existingItem) {
              includeStockFields = false;
              godownUpdatePatch[`godownStock.${targetGodownId}`] = stockVal;
            } else {
              stockFieldValue = 0;
              amountFieldValue = 0;
              godownUpdatePatch.godownStock = { [targetGodownId]: stockVal };
            }
          }
          const itemData: any = {
            name: rawName,
            mrp: rowMRP,
            salesPrice: rowSale,
            purchasePrice: rowPurchase,
            discount: rowSaleDiscount,
            purchasediscount: rowPurchaseDiscount,
            tax: rowTax,
            hsnSac: rowHsn,
            itemGroupId: targetGroupId || '',
            itemGroupIds: targetGroupId ? [targetGroupId] : [],
            ...(includeStockFields ? { stock: stockFieldValue, amount: amountFieldValue } : {}),
            ...godownUpdatePatch,
            stock: stockVal,
            amount: stockVal,
            barcode: finalRowBarcode,
            restockQuantity: rowRestock,
            moq: rowMoq,
            description: rowDescription || (existingItem ? existingItem.description : ''),
            imageUrl: finalUploadedImageUrl || (existingItem ? existingItem.imageUrl : null),
            ...rowThumbsPatch,
            isDeleted: false,
            ...(rowCustom.length
              ? { customFields: mergeCustomFields(existingItem?.customFields, rowCustom) }
              : {}),
          };

          try {
            if (existingItem) {
              await dbOperations.updateItem(existingItem.id, itemData);
              updatedCount++;
            } else if (createdCount >= itemSlots) {
              failedCount++;
              failReasons.planLimit++;
              failedRows.push({ row: rowNum, name: rawName, barcode: finalRowBarcode, reason: `Free plan holds ${FREE_LIMITS.items} items. Upgrade to add more.` });
            } else {
              await dbOperations.createItem(itemData, finalRowBarcode);
              createdCount++;
              if (usedAutoBarcode) barcodesUsed++;

              // --- MAP UPDATE FIX ---
              // Add newly created items to the maps immediately.
              // If there are duplicate barcodes in the same Excel sheet, the next one will trigger an update rather than an overwrite.
              const newItemObj = { ...itemData, id: finalRowBarcode };
              itemMapByBarcode.set(finalRowBarcode, newItemObj);
              itemMapByName.set(rawName.toLowerCase(), newItemObj);
            }
          } catch (e: any) {
            failedCount++;
            failReasons.other++;
            failedRows.push({ row: rowNum, name: rawName, barcode: finalRowBarcode, reason: `Save error: ${e?.message || 'unknown error'}` });
          }
        }
        processedCount++;
      }

      const consumed = nextSeqNumber - startSeqNumber; // includes skipped numbers
      if (consumed > 0) {
        await reserveSequenceBlock(consumed);
      }

      await fetchGroups();
      await fetchNextBarcode(true);

      if (failedCount > 0) {
        // Break down WHY rows failed instead of a single opaque count — the
        // old message ("missing prices or Name") lumped together several
        // unrelated validation rules and made real causes invisible.
        const reasonParts: string[] = [];
        if (failReasons.missingPrice > 0) reasonParts.push(`${failReasons.missingPrice} missing both MRP & Sales Price`);
        if (failReasons.invalidPricing > 0) reasonParts.push(`${failReasons.invalidPricing} Sales Price higher than MRP`);
        if (failReasons.purchasePriceRequired > 0) reasonParts.push(`${failReasons.purchasePriceRequired} missing Purchase Price`);
        if (failReasons.unknownLocation > 0) reasonParts.push(`${failReasons.unknownLocation} unknown Location`);
        if (failReasons.negativeValue > 0) reasonParts.push(`${failReasons.negativeValue} negative values`);
        if (failReasons.invalidDiscount > 0) reasonParts.push(`${failReasons.invalidDiscount} invalid discount`);
        if (failReasons.planLimit > 0) reasonParts.push(`${failReasons.planLimit} over the free plan's ${FREE_LIMITS.items} items`);
        if (failReasons.other > 0) reasonParts.push(`${failReasons.other} save errors`);
        setImportFailures(failedRows);
        setImportReasonSummary(reasonParts);
        setShowFailureDialog(true);
      } else {
        setSuccess(`Completed: ${createdCount} New, ${updatedCount} Updated, ${skippedCount} Skipped.`);
      }
      // Bring the result banner / failed-rows alert (both at the top of the form) into view
      requestAnimationFrame(() => {
        leftPaneRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
        window.scrollTo({ top: 0, behavior: 'smooth' }); // fallback if the page itself scrolls
      });
      setTimeout(() => setSuccess(null), 10000);

    } catch (err: any) {
      setError("File processing failed. Ensure it is a valid Excel file.");
    } finally {
      setIsUploading(false);
      setUploadProgress(null);
      setPendingFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleBarcodeScanned = (barcode: string) => {
    setItemBarcode(barcode);
    setIsScannerOpen(false);
  };

  const handleDownloadFailedRows = () => {
    if (!importFailures.length) return;
    const aoa = [
      ['Excel Row', 'Item Name', 'Barcode', 'Reason'],
      ...importFailures.map(f => [f.row, f.name, f.barcode, f.reason]),
    ];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = [{ wch: 10 }, { wch: 32 }, { wch: 18 }, { wch: 60 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Failed Rows');
    XLSX.writeFile(wb, 'Sellar_Import_Failed_Rows.xlsx');
  };

  const handleDownloadSample = () => {
    const s = (font: any, fill?: any, alignment?: any, border?: any) => ({
      font: { name: 'Arial', ...font },
      fill: fill ?? {},
      alignment: alignment ?? { horizontal: 'center', vertical: 'center', wrapText: true },
      border: border ?? {},
    });

    const solidFill = (rgb: string) => ({ patternType: 'solid', fgColor: { rgb } });
    const thinBorder = (sides: ('top' | 'bottom' | 'left' | 'right')[]) => {
      const b: any = {};
      sides.forEach(side => { b[side] = { style: 'thin', color: { rgb: 'CBD5E1' } }; });
      return b;
    };

    const allBorders = thinBorder(['top', 'bottom', 'left', 'right']);
    const bblr = thinBorder(['bottom', 'left', 'right']);

    const BASE_COLS = [
      { header: '★ Item Name', note: 'Full product name  e.g. Amul Butter 500g', type: 'R', width: 24, field: 'name' },
      { header: '● Barcode', note: 'Optional (Leave blank to auto-generate)', type: 'O', width: 16, field: 'barcode' },
      { header: '● MRP', note: 'Max Retail Price (₹)  Required if Sale Price blank', type: 'O', width: 13, field: 'mrp' },
      { header: '★ Sales Price', note: 'Selling price (₹)  Required if MRP blank', type: 'R', width: 14, field: 'salesPrice' },
      { header: '● Purchase Price', note: 'Your cost price (₹)', type: 'O', width: 17, field: 'purchasePrice' },
      { header: '● Sale Disc', note: 'Percent or amount  e.g. 5 or 5% or ₹10', type: 'O', width: 16, field: 'discount' },
      { header: '● Purchase Disc', note: 'Percent or amount  e.g. 3 or ₹5', type: 'O', width: 16, field: 'purchasediscount' },
      { header: '● Tax (%)', note: 'GST/VAT rate  e.g. 18', type: 'O', width: 10, field: 'tax' },
      { header: '● HSN Code', note: '6-digit HSN / SAC code', type: 'O', width: 13, field: 'hsnCode' },
      { header: '▲ Category', note: 'Group name – new category auto-created', type: 'L', width: 18, field: 'itemGroupId' },
      { header: '● Stock', note: 'Opening stock quantity', type: 'O', width: 10, field: 'stock' },
      { header: '▲ Location', note: `"${SHOP_NAME}" or exact godown name  Leave blank for ${SHOP_NAME}`, type: 'L', width: 18, field: 'location' },
      { header: '● Restock Level', note: 'Alert when stock falls below this', type: 'O', width: 15, field: 'restockQuantity' },
      { header: '● MOQ', note: 'Minimum Order Quantity', type: 'O', width: 10, field: 'moq' },
      { header: '● Image URL', note: 'Web link to image (Optional)', type: 'O', width: 25, field: 'imageUrl' },
      { header: '● Description', note: 'Product details shown on Catalogue page', type: 'O', width: 30, field: 'description' },
    ];

    // Custom fields: every column after Description. Header = field name.
    const customCols = enableCustomFields ? [
      { header: '◆ IMEI Number', note: 'Custom field: header = field name. Format column as Text.', type: 'C', width: 20, field: 'custom1' },
      { header: '◆ Warranty', note: 'Ready-made custom field. Delete the column if not needed.', type: 'C', width: 16, field: 'custom2' },
      { header: '◆ Your own field', note: 'Rename this header to ANY name (e.g. Batch No). Add more columns to the right the same way.', type: 'C', width: 22, field: 'custom3' },
    ] : [];
    const COLS = [...BASE_COLS, ...customCols];

    const TYPE_STYLE: Record<string, { bg: string; txt: string }> = {
      R: { bg: 'FEE2E2', txt: 'DC2626' },
      O: { bg: 'DCFCE7', txt: '15803D' },
      L: { bg: 'E0F2FE', txt: '0369A1' },
      C: { bg: 'F3E8FF', txt: '7E22CE' },
    };

    const colCount = COLS.length;
    const legendRows = [
      { bg: 'FEE2E2', txt: 'DC2626', marker: '★  Required', desc: 'Must be filled in – item will be skipped if missing' },
      { bg: 'DCFCE7', txt: '15803D', marker: '●  Optional', desc: 'Improves data quality; leave blank if not applicable' },
      { bg: 'E0F2FE', txt: '0369A1', marker: '▲  Lookup', desc: 'Accepts text name; new categories created automatically' },
    ];

    const baseSampleRows = [
      ['Amul Butter 500g', '', 250, 240, 190, 0, 2, 5, '0402', 'Dairy', 50, SHOP_NAME, 10, 1, 'https://example.com/amul.jpg', 'Fresh Amul butter, 500g pack, ideal for baking and spreads.'],
      ['Parle-G Biscuit', '1002', 10, 10, 7, '₹1', 0, 0, '', 'Snacks', 200, '', 20, 10, '', 'Classic glucose biscuits, pack of 10.'],
    ];
    const customSample = [['356938035643809', '1 Year', ''], ['', '', '']];
    const sampleRows = baseSampleRows.map((r, i) => [...r, ...(enableCustomFields ? customSample[i] : [])]);

    const totalRows = 12;
    const aoa: any[][] = Array.from({ length: totalRows }, () => Array(colCount).fill(null));

    aoa[0][0] = 'SELLAR  ·  Bulk Item Import Template';
    aoa[1][0] = 'Fill in the rows below and upload this file in Sellar → Items → Bulk Import. Do NOT rename column headers. You can embed images into rows or paste links.';
    aoa[3][0] = 'LEGEND';
    legendRows.forEach((l, i) => {
      aoa[4 + i][0] = l.marker;
      aoa[4 + i][1] = l.desc;
    });

    COLS.forEach((c, i) => { aoa[8][i] = c.header; });
    COLS.forEach((c, i) => { aoa[9][i] = c.note; });
    sampleRows.forEach((row, ri) => {
      row.forEach((val, ci) => { aoa[10 + ri][ci] = val; });
    });

    const ws: any = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = COLS.map(c => ({ wch: c.width }));
    ws['!rows'] = [
      { hpt: 34 }, { hpt: 24 }, { hpt: 8 }, { hpt: 20 }, { hpt: 18 }, { hpt: 18 }, { hpt: 8 }, { hpt: 30 }, { hpt: 22 }, { hpt: 18 }, { hpt: 18 },
    ];

    ws['!merges'] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: colCount - 1 } },
      { s: { r: 1, c: 0 }, e: { r: 1, c: colCount - 1 } },
      { s: { r: 3, c: 0 }, e: { r: 3, c: colCount - 1 } },
      ...legendRows.map((_, i) => ({ s: { r: 4 + i, c: 1 }, e: { r: 4 + i, c: 3 } })),
    ];

    const style = (addr: string, st: any) => {
      if (!ws[addr]) ws[addr] = { t: 's', v: '' };
      ws[addr].s = st;
    };

    style('A1', s({ sz: 15, bold: true, color: { rgb: 'FFFFFF' } }, solidFill('0369A1'), { horizontal: 'center', vertical: 'center' }));
    style('A2', s({ sz: 9, italic: true, color: { rgb: '475569' } }, solidFill('DBEAFE'), { horizontal: 'center', vertical: 'center', wrapText: true }));
    style('A4', s({ sz: 10, bold: true, color: { rgb: '0369A1' } }, solidFill('E0F2FE'), { horizontal: 'left', vertical: 'center' }, allBorders));

    legendRows.forEach((l, i) => {
      const row = 5 + i;
      style(`A${row}`, s({ sz: 9, bold: true, color: { rgb: l.txt } }, solidFill(l.bg), { horizontal: 'left', vertical: 'center' }, bblr));
      style(`B${row}`, s({ sz: 9, color: { rgb: '334155' } }, solidFill(l.bg), { horizontal: 'left', vertical: 'center' }, bblr));
      ['C', 'D'].forEach(col => {
        const addr = `${col}${row}`;
        if (!ws[addr]) ws[addr] = { t: 's', v: '' };
        ws[addr].s = s({ sz: 9 }, solidFill(l.bg), {}, bblr);
      });
    });

    COLS.forEach((c, i) => {
      const { bg, txt } = TYPE_STYLE[c.type];
      const addr = XLSX.utils.encode_cell({ r: 8, c: i });
      style(addr, s({ sz: 9, bold: true, color: { rgb: txt } }, solidFill(bg), { horizontal: 'center', vertical: 'center', wrapText: true }, allBorders));
    });

    COLS.forEach((_c, i) => {
      const addr = XLSX.utils.encode_cell({ r: 9, c: i });
      style(addr, s({ sz: 7, italic: true, color: { rgb: '64748B' } }, solidFill('F8FAFC'), { horizontal: 'center', vertical: 'center', wrapText: true }, bblr));
    });

    sampleRows.forEach((row, ri) => {
      const altBg = ri % 2 === 1 ? 'F1F5F9' : 'FFFFFF';
      if (ri === 0) {
        const bAddr = XLSX.utils.encode_cell({ r: 10, c: 1 });
        ws[bAddr] = { t: 's', v: '' };
        ws[bAddr].s = s({ sz: 8, italic: true, color: { rgb: '94A3B8' } }, solidFill(altBg), { horizontal: 'center', vertical: 'center' }, bblr);
      }
      row.forEach((_val, ci) => {
        const addr = XLSX.utils.encode_cell({ r: 10 + ri, c: ci });
        style(addr, s({ sz: 9, color: { rgb: '1E293B' } }, solidFill(altBg), { horizontal: 'center', vertical: 'center' }, bblr));
      });
    });

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Items');
    XLSX.writeFile(wb, 'Sellar_Items_Import_Template.xlsx');
  };

  // ─────────────────────────────────────────────────────────────────────────────
  // REPLACE everything from the line `const reqClasses = ...` down to the END of the file
  // (including `export default ItemAdd;`) with this block.
  // All state, handlers, validation, import/export logic above that line stays untouched.
  // ─────────────────────────────────────────────────────────────────────────────

  if (pageIsLoading) return <Spinner />;

  // ---- display-only values for the live preview + margin tile (read from existing state, never written) ----
  // ---- Tutorial sample data (display only, never written to state or draft) ----
  const isTut = activeStep > 0;
  const forceBasic = isTut && activeStep >= 1 && activeStep <= 3;
  const forcePricing = activeStep === 4;
  const forceTaxStock = activeStep === 5;
  const forceOrganise = activeStep === 6;

  // header badges for required fields that are still empty (only show while collapsed)
  const s: any = itemSettings;
  const taxRequiredMissing = (s?.requireTax && !itemTax.trim()) || (s?.requireHsnCode && !hsnCode.trim());
  const stockRequiredMissing = (s?.requireStock && !itemAmount.trim()) || (s?.requireRestockQuantity && !restockQuantity.trim()) || (s?.requireMoq && !moq.trim());
  const categoryRequiredMissing = s?.requireCategory && selectedCategories.length === 0;
  const SAMPLE_ITEM = {
    name: 'Amul Butter 500g',
    barcode: '1001',
    unit: 'pcs',
    mrp: '250',
    salesPrice: '240',
    purchasePrice: '190',
    discount: '2',
    purchaseDiscount: '3',
    tax: '5',
    hsn: '0405',
    stock: '50',
    restock: '10',
    moq: '1',
    category: 'Dairy',
    description: 'Fresh Amul butter, 500g pack, ideal for baking and spreads.',
  };
  const dName = isTut ? SAMPLE_ITEM.name : itemName;
  const dBarcode = isTut ? SAMPLE_ITEM.barcode : itemBarcode;
  const dUnit = isTut ? SAMPLE_ITEM.unit : itemUnit;
  const dMrp = isTut ? SAMPLE_ITEM.mrp : itemMRP;
  const dSales = isTut ? SAMPLE_ITEM.salesPrice : itemSalesPrice;
  const dPurchase = isTut ? SAMPLE_ITEM.purchasePrice : itemPurchasePrice;
  const dDiscount = isTut ? SAMPLE_ITEM.discount : itemDiscount;
  const dPurDiscount = isTut ? SAMPLE_ITEM.purchaseDiscount : PurchaseDiscount;
  const dTax = isTut ? SAMPLE_ITEM.tax : itemTax;
  const dHsn = isTut ? SAMPLE_ITEM.hsn : hsnCode;
  const dStock = isTut ? SAMPLE_ITEM.stock : itemAmount;
  const dRestock = isTut ? SAMPLE_ITEM.restock : restockQuantity;
  const dMoq = isTut ? SAMPLE_ITEM.moq : moq;
  const dDesc = isTut ? SAMPLE_ITEM.description : itemDescription;
  const dCategory = isTut ? '__sample' : (selectedCategories[0] || '');

  const toNum = (v: string) => parseFloat(v) || 0;
  const inr = (n: number) => '₹' + n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const pvMrp = toNum(dMrp);
  const pvSale = toNum(dSales);
  const pvCost = toNum(dPurchase);
  const pvPrice = pvSale || pvMrp;
  const pvMargin = pvSale > 0 && pvCost > 0 ? pvSale - pvCost : null;
  const pvMarginPct = pvMargin !== null ? Math.round((pvMargin / pvSale) * 100) : null;
  const pvMarginHint =
    pvSale <= 0 && pvCost <= 0 ? 'Add both prices'
      : pvSale <= 0 ? 'Add sales price'
        : 'Add purchase price';
  const pvOff = pvMrp > 0 && pvSale > 0 && pvSale < pvMrp ? Math.round(((pvMrp - pvSale) / pvMrp) * 100) : 0;
  const pvStock = parseInt(dStock, 10) || 0;
  // live "= x%" hint when the discount is typed in ₹
  const saleDiscPct = discountToPercent(toNum(dDiscount), itemDiscountMode, pvSale || pvMrp);
  const purDiscPct = discountToPercent(toNum(dPurDiscount), purchaseDiscountMode, pvCost || pvMrp);
  const pctHint = (pct: number | null, base: number) =>
    pct === null ? 'Amount is more than the price' : pct > 0 ? `≈ ${pct.toFixed(2)}% of ${inr(base)}` : undefined;
  const pvGroup = isTut
    ? SAMPLE_ITEM.category
    : itemGroups.find(g => g.id === selectedCategories[0])?.name;
  const pvImg = imagePreview || formatImageUrl(imageUrl);
  const saveDisabled = isSaving || pageIsLoading || (loading && itemGroups.length === 0);

  // small layout helper (plain function, NOT a component — keeps inputs from remounting while typing)
  const fl = (label: React.ReactNode, body: React.ReactNode, o?: { req?: boolean; hint?: React.ReactNode; full?: boolean; div?: boolean }) => {
    const cls = `ai-fl${o?.full ? ' ai-full' : ''}`;
    const inner = (
      <>
        <span className={`ai-lab${o?.req ? ' ai-req' : ''}`}>{label}</span>
        {body}
        {o?.hint && <small className="ai-hint">{o.hint}</small>}
      </>
    );
    return o?.div ? <div className={cls}>{inner}</div> : <label className={cls}>{inner}</label>;
  };

  // tutorial / validation can force a card open
  const isCardOpen = (k: CardKey, force = false) => force || openCards[k];

  const cardHead = (
    icon: keyof typeof AI_ICONS, tint: '' | 'green' | 'amber', title: string,
    right?: React.ReactNode, k?: CardKey, opts?: { force?: boolean; badge?: string }
  ) => {
    const open = k ? isCardOpen(k, opts?.force) : true;
    const tintEl = <span className={`ai-tint${tint ? ` ai-tint--${tint}` : ''}`}><AiIcon name={icon} /></span>;
    return (
      <div className={`ai-fs-h${open ? '' : ' ai-fs-h--closed'}`}>
        {k ? (
          <button type="button" className="ai-fs-toggle" aria-expanded={open} onClick={() => toggleCard(k)}>
            {tintEl}
            <b>{title}</b>
            {!open && opts?.badge && <span className="ai-pill">{opts.badge}</span>}
          </button>
        ) : (<>{tintEl}<b>{title}</b></>)}
        {right}
        {k && (
          <button type="button" className="ai-iconbtn ai-chev" aria-expanded={open}
            aria-label={`${open ? 'Collapse' : 'Expand'} ${title}`} onClick={() => toggleCard(k)}>
            <AiIcon name="chevron" />
          </button>
        )}
      </div>
    );
  };

  const discToggle = (mode: DiscountMode, setMode: (m: DiscountMode) => void) => (
    <span className="ai-mode" role="group" aria-label="Discount type">
      <button type="button" aria-pressed={mode === 'percent'} onClick={() => setMode('percent')}>%</button>
      <button type="button" aria-pressed={mode === 'amount'} onClick={() => setMode('amount')}>₹</button>
    </span>
  );

  const segToggle = (
    <div className="ai-seg" role="group">
      <button onClick={() => navigate(routes.itemAdd)} aria-pressed={isActive(routes.itemAdd)}>Add item</button>
      <button onClick={() => navigate(routes.itemGroup)} aria-pressed={isActive(routes.itemGroup)}>
        Item groups <span className="ai-count">{itemGroups.length}</span>
      </button>
    </div>
  );

  // Overlays render on document.body so the bottom nav / save bar can never cover them.
  // The wrapper re-applies .ai-root so CSS variables and button styles still work.
  const portalOverlay = (node: React.ReactNode) =>
    createPortal(
      <div
        className={`ai-root${theme === 'orange' ? ' ai-orange' : ''}`}
        style={{ position: 'static', height: 'auto', overflow: 'visible', background: 'transparent', display: 'block' }}
      >
        <style>{ADD_ITEM_CSS}</style>
        {node}
      </div>,
      document.body
    );

  const renderHeader = () => (
    isModal ? (
      <div className="ai-bar ai-bar--modal">
        <h1>Add item</h1>
        <button onClick={onCancel} className="ai-iconbtn" aria-label="Close"><AiIcon name="x" /></button>
      </div>
    ) : (
      <>
        <div className="ai-bar">
          <div className="ai-bar__back">
            <BackButton />
          </div>
          <h1>
            Add item
            <span className="ai-bar__cap">
              {allItems.length.toLocaleString('en-IN')} {theme === 'orange' ? 'items in catalogue' : 'items'}
            </span>
          </h1>
          {segToggle}
          <div className="ai-bar__meta">
            {theme === 'orange' ? 'Items in catalogue' : 'Total items'}: {allItems.length.toLocaleString('en-IN')}
          </div>
          <button
            type="button"
            onClick={() => setShowItemList(true)}
            className="ai-btn ai-btn--secondary ai-btn--sm"
            style={{ flex: 'none' }}
          >
            <AiIcon name="grid" sm />Item list
          </button>
        </div>
        <div className="ai-tabs">{segToggle}</div>
      </>
    )
  );

  return (
    <div className={`ai-root ${isModal ? 'ai-root--modal' : 'ai-root--page'}${theme === 'orange' ? ' ai-orange' : ''}`}>
      <style>{ADD_ITEM_CSS}</style>

      <BarcodeScanner isOpen={isScannerOpen} onClose={() => setIsScannerOpen(false)} onScanSuccess={handleBarcodeScanned} zIndexClass={isModal ? 'z-[2200]' : undefined} />
      {modal && <Modal message={modal.message} onClose={() => setModal(null)} type={modal.type} theme={theme === 'orange' ? 'catalogue' : 'pos'} />}
      {itemLimitNote && <UpgradePrompt feature="items" message={itemLimitNote} tone={theme === 'orange' ? 'catalogue' : 'pos'} onClose={() => setItemLimitNote(null)} />}

      {showUnitConv && (
        <UnitConversionModal
          baseUnit={itemUnit}
          value={unitConv}
          theme={theme}
          onSave={(c) => { setUnitConv(c); setShowUnitConv(false); }}
          onClose={() => setShowUnitConv(false)}
        />
      )}

      {/* hidden Excel input — single instance, used by the mobile card and the desktop panel */}
      {!isModal && (
        <input type="file" ref={fileInputRef} onChange={handleFileSelected} className="hidden" style={{ display: 'none' }} accept=".xlsx, .xls, .csv" />
      )}

      {/* ---------- Upload progress ---------- */}
      {uploadProgress && portalOverlay(
        <div className="ai-overlay">
          <div className="ai-dialog ai-dialog--sm">
            <h3>Uploading items…</h3>
            <div className="ai-meter">
              <div style={{ width: `${uploadProgress.total ? (uploadProgress.current / uploadProgress.total) * 100 : 0}%` }} />
            </div>
            <p style={{ fontVariantNumeric: 'tabular-nums' }}>{uploadProgress.current} / {uploadProgress.total} processed</p>
          </div>
        </div>
      )}

      {/* ---------- Crop ---------- */}
      {showCropModal && rawImageSrc && portalOverlay(
        <div className="ai-overlay">
          <div className="ai-dialog">
            <h2>Crop image</h2>
            <p>Drag to select the area you want to keep. Choose <strong>Use full image</strong> to skip cropping.</p>
            <div className="ai-cropwrap">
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
                  style={{ maxWidth: '100%', objectFit: 'contain' }}
                />
              </ReactCrop>
            </div>
            <div className="ai-dialog__f">
              <button
                className="ai-btn ai-btn--ghost"
                onClick={() => { setShowCropModal(false); pendingRawFile.current = null; if (imageInputRef.current) imageInputRef.current.value = ''; if (cameraInputRef.current) cameraInputRef.current.value = ''; }}
              >
                Cancel
              </button>
              <button
                className="ai-btn ai-btn--secondary"
                onClick={async () => { if (pendingRawFile.current) await applyCompression(pendingRawFile.current); setShowCropModal(false); }}
              >
                Use full image
              </button>
              <button className="ai-btn ai-btn--primary" onClick={handleCropConfirm}>Crop and use</button>
            </div>
          </div>
        </div>
      )}

      {/* ---------- Bulk import settings ---------- */}
      {showImportModal && portalOverlay(
        <div className="ai-overlay">
          <div className="ai-dialog">
            <h2>Bulk import settings</h2>

            <div style={{ display: 'grid', gap: 8 }}>
              <label className={`ai-opt${importMode === 'create_update' ? ' ai-opt--on' : ''}`}>
                <input type="radio" name="mode" checked={importMode === 'create_update'} onChange={() => setImportMode('create_update')} />
                <div>
                  <b>Add new and update all</b>
                  <small>Creates new items if they don't exist. Fully updates existing items.</small>
                </div>
              </label>
              <label className={`ai-opt${importMode === 'update_only' ? ' ai-opt--on' : ''}`}>
                <input type="radio" name="mode" checked={importMode === 'update_only'} onChange={() => setImportMode('update_only')} />
                <div>
                  <b>Update existing inventory only</b>
                  <small>Skips new items. Matches by barcode or name. Pick the fields to update below.</small>
                </div>
              </label>
            </div>

            {importMode === 'update_only' && (
              <div className="ai-fields">
                <div className="ai-overline" style={{ marginBottom: 8 }}>Fields to update</div>
                <div className="ai-fields__g">
                  {Object.entries(updateFields)
                    .filter(([key]) => key !== 'customFields' || enableCustomFields)
                    .map(([key, value]) => (
                      <label key={key}>
                        <input
                          type="checkbox"
                          checked={value}
                          onChange={(e) => setUpdateFields(prev => ({ ...prev, [key]: e.target.checked }))}
                        />
                        <span>{key.replace(/([A-Z])/g, ' $1').trim()}</span>
                      </label>
                    ))}
                </div>
              </div>
            )}

            <div className="ai-dialog__f">
              <button
                className="ai-btn ai-btn--ghost"
                onClick={() => { setShowImportModal(false); setPendingFile(null); if (fileInputRef.current) fileInputRef.current.value = ''; }}
              >
                Cancel
              </button>
              <button className="ai-btn ai-btn--primary" onClick={executeImport}>Start import</button>
            </div>
          </div>
        </div>
      )}

      {/* ---------- Import errors (compact table) ---------- */}
      {showFailureDialog && importFailures.length > 0 && (
        <div className="ai-overlay">
          <div className="ai-dialog ai-dialog--wide">
            <h2>Import finished with errors</h2>
            <p>{importFailures.length} rows were not imported. Fix them in your Excel file and upload again.</p>

            <div className="ai-chips">
              {importReasonSummary.map(r => <span key={r} className="ai-chip">{r}</span>)}
            </div>

            <div className="ai-failwrap">
              <table className="ai-failtable">
                <thead>
                  <tr><th>Row</th><th>Item</th><th>Barcode</th><th>Reason</th></tr>
                </thead>
                <tbody>
                  {importFailures.slice(0, 50).map((f, i) => (
                    <tr key={`${f.row}-${i}`}>
                      <td>{f.row}</td>
                      <td>{f.name}</td>
                      <td>{f.barcode || '-'}</td>
                      <td>{f.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {importFailures.length > 50 && (
              <p>Showing first 50 of {importFailures.length}. Download the file for the full list.</p>
            )}

            <div className="ai-dialog__f">
              <button className="ai-btn ai-btn--ghost" onClick={() => setShowFailureDialog(false)}>Close</button>
              <button className="ai-btn ai-btn--primary" onClick={handleDownloadFailedRows}>
                <AiIcon name="download" sm />Download failed rows
              </button>
            </div>
          </div>
        </div>
      )}

      {showItemList && (
        <ItemListPanel
          items={allItems}
          itemGroups={itemGroups}
          theme={theme}
          onClose={() => setShowItemList(false)}
        />
      )}

      {renderHeader()}

      <div className="ai-work">

        {/* ================= LEFT: FORM ================= */}
        <div className="ai-left" ref={leftPaneRef}>

          <UsageMeter kind="items" tone={theme === 'orange' ? 'catalogue' : 'pos'} />

          {error && <div className="ai-alert ai-alert--danger"><span>{error}</span></div>}

          {importFailures.length > 0 && (
            <div className="ai-alert ai-alert--danger">
              <span style={{ textAlign: 'left' }}>{importFailures.length} rows could not be imported</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 'none' }}>
                <button type="button" onClick={handleDownloadFailedRows} className="ai-btn ai-btn--secondary ai-btn--sm">
                  <AiIcon name="download" sm />Download failed rows
                </button>
                <button type="button" onClick={() => setImportFailures([])} aria-label="Dismiss"><AiIcon name="x" sm /></button>
              </div>
            </div>
          )}

          {success && (
            <div ref={successBannerRef} className="ai-alert ai-alert--success">
              <span>{success}</span>
              <button onClick={() => setSuccess(null)} aria-label="Dismiss"><AiIcon name="x" sm /></button>
            </div>
          )}

          {/* Bulk import — mobile only, hidden in modal mode */}
          {!isModal && (
            <TutorialStep
              step={7}
              currentStep={activeStep}
              text="Need to add many items at once? Upload an Excel file. Download the Sample first to see the format."
              onNext={() => nextStep(8)}
              onSkip={skipTutorial}
              mobileArrowAlign="left"
            >
              <div ref={bulkRef} className="ai-card ai-bulk ai-mobonly">
                <div className="ai-bulk__h">
                  <span className="ai-tint"><AiIcon name="doc" /></span>
                  <div>
                    <b>Adding many items?</b>
                    <div>Upload an Excel/CSV file.</div>
                  </div>
                </div>
                <div className="ai-bulk__btns">
                  <button onClick={() => fileInputRef.current?.click()} disabled={isUploading} className="ai-btn ai-btn--secondary ai-btn--sm">
                    {isUploading ? <Spinner /> : (<><AiIcon name="upload" sm />Import from Excel</>)}
                  </button>
                  <button type="button" onClick={handleDownloadSample} disabled={isUploading} className="ai-btn ai-btn--ghost ai-btn--sm" style={{ color: 'var(--primary-text)' }}>
                    <AiIcon name="download" sm />Sample
                  </button>
                </div>
              </div>
            </TutorialStep>
          )}

          {/* ---------- Basic details ---------- */}
          <div className="ai-card">
            {cardHead('tag', 'amber', 'Basic details', <small>Name and price are required</small>, 'basic', { force: forceBasic })}
            {isCardOpen('basic', forceBasic) && (
              <div className="ai-fs-b ai-basic">
                <TutorialStep
                  step={1}
                  currentStep={activeStep}
                  text="Enter the item name and add a photo. You can also paste an image link instead of a photo."
                  onNext={() => nextStep(2)}
                  onSkip={skipTutorial}
                  mobileArrowAlign="left"
                >
                  <div ref={photoRef} className="ai-img ai-full">
                    <div className="ai-photo">
                      <div className="ai-drop" role="button" tabIndex={0} onClick={() => imageInputRef.current?.click()}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); imageInputRef.current?.click(); } }}>
                        {isImageCompressing ? (
                          <><Spinner /><span>Compressing…</span></>
                        ) : imagePreview ? (
                          <img src={imagePreview} alt="Preview" className="ai-drop__img" />
                        ) : (
                          <><AiIcon name="image" />Add photo</>
                        )}
                      </div>

                      <div className="ai-photo__btns">
                        <button type="button" className="ai-btn ai-btn--secondary ai-btn--sm"
                          onClick={() => imageInputRef.current?.click()} disabled={isImageCompressing}>
                          <AiIcon name="upload" sm />Upload
                        </button>
                        <button type="button" className="ai-btn ai-btn--secondary ai-btn--sm"
                          onClick={() => cameraInputRef.current?.click()} disabled={isImageCompressing}>
                          <AiIcon name="camera" sm />Camera
                        </button>
                      </div>

                      {imageFile && (
                        <button type="button" className="ai-linkbtn" onClick={() => { imageStash.file = null; setImageFile(null); setImagePreview(null); if (imageInputRef.current) imageInputRef.current.value = ''; if (cameraInputRef.current) cameraInputRef.current.value = ''; }}>
                          Remove selected image
                        </button>
                      )}

                      <input type="file" accept="image/*" ref={imageInputRef} onChange={handleImageChange} style={{ display: 'none' }} />
                      {/* Camera: opens the phone camera directly */}
                      <input type="file" accept="image/*" capture="environment" ref={cameraInputRef} onChange={handleImageChange} style={{ display: 'none' }} />
                    </div>

                    <div className="ai-stack">
                      {fl('Item name',
                        <div className="ai-field">
                          <input type="text" value={dName} onChange={(e) => setItemName(e.target.value)} placeholder="e.g. Amul butter 500 g" />
                        </div>,
                        { req: true })}
                      {fl('Or paste image URL',
                        <div className={`ai-field${imageFile ? ' ai-field--dis' : ''}`}>
                          <AiIcon name="link" sm />
                          <input type="text" value={imageUrl} onChange={(e) => setImageUrl(e.target.value)} disabled={!!imageFile} placeholder="https://example.com/image.jpg" />
                        </div>,
                        { req: !!itemSettings?.requireImage })}
                    </div>
                  </div>
                </TutorialStep>

                <div className="ai-full">
                  <span className="ai-lab">Additional photos <span style={{ color: 'var(--ink-subtle)', fontWeight: 400 }}>(for catalogue slider)</span></span>
                  <div style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="ai-btn ai-btn--secondary ai-btn--sm"
                      onClick={() => additionalImagesInputRef.current?.click()}
                      disabled={isImageCompressing}
                    >
                      <AiIcon name="upload" sm />Add photos
                    </button>
                    <button
                      type="button"
                      className="ai-btn ai-btn--secondary ai-btn--sm"
                      onClick={() => additionalCameraInputRef.current?.click()}
                      disabled={isImageCompressing}
                    >
                      <AiIcon name="camera" sm />Camera
                    </button>
                    <span className="ai-hint">
                      {additionalImageFiles.length > 0
                        ? `${additionalImageFiles.length} photo${additionalImageFiles.length > 1 ? 's' : ''} selected`
                        : 'No photos added'}
                    </span>
                    <input
                      type="file"
                      accept="image/*"
                      multiple
                      ref={additionalImagesInputRef}
                      onChange={(e) => { handleAdditionalImagesChange(e); e.target.value = ''; }}
                      style={{ display: 'none' }}
                    />
                    <input
                      type="file"
                      accept="image/*"
                      capture="environment"
                      ref={additionalCameraInputRef}
                      onChange={(e) => { handleAdditionalImagesChange(e); e.target.value = ''; }}
                      style={{ display: 'none' }}
                    />
                  </div>
                  {additionalImagePreviews.length > 0 && (
                    <div className="ai-thumbs">
                      {additionalImagePreviews.map((src, idx) => (
                        <div key={idx} className="ai-thumb">
                          <img src={src} alt="" />
                          <button type="button" onClick={() => removeAdditionalImage(idx)} aria-label="Remove photo"><AiIcon name="x" /></button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <TutorialStep
                  step={2}
                  currentStep={activeStep}
                  text="Scan the barcode or type it yourself. If you leave it blank, one is generated automatically."
                  onNext={() => nextStep(3)}
                  onSkip={skipTutorial}
                  mobileArrowAlign="left"
                >
                  <div ref={barcodeRef} style={{ minWidth: 0 }}>
                    {fl('Barcode',
                      <div className="ai-field" style={{ paddingRight: 4 }}>
                        <input type="text" value={dBarcode} onChange={(e) => setItemBarcode(e.target.value)} placeholder="Scan or type" />
                        <button type="button" onClick={() => setIsScannerOpen(true)} className="ai-btn ai-btn--ghost ai-btn--icon ai-btn--sm" aria-label="Scan barcode">
                          <IconScanCircle width={18} height={18} />
                        </button>
                      </div>,
                      { req: !!itemSettings?.requireBarcode, hint: 'Letters, numbers, - and _ only. No spaces or / .' })}
                  </div>
                </TutorialStep>

                <TutorialStep
                  step={3}
                  currentStep={activeStep}
                  text="Choose how this item is sold: pieces, box, dozen or a custom packet. MRP and sales price below are per this unit."
                  onNext={() => nextStep(4)}
                  onSkip={skipTutorial}
                  mobileArrowAlign="left"
                >
                  <div ref={unitRef} style={{ minWidth: 0 }}>
                    {fl('Unit',
                      <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'minmax(0,1fr)', minWidth: 0 }}>
                        <SearchableSelect
                          theme={theme}
                          options={UNIT_OPTIONS}
                          value={dUnit}
                          onChange={(v) => {
                            if (v !== itemUnit) setUnitConv(null); // rate was for the old base unit
                            setItemUnit(v);
                            if (v !== 'pkt') setPacketSize('');
                          }}
                          placeholder="Select unit"
                        />
                        {!isTut && itemUnit === 'pkt' && (
                          <div className="ai-field">
                            <input type="number" value={packetSize} onWheel={(e) => (e.target as HTMLInputElement).blur()} onChange={(e) => setPacketSize(e.target.value)} placeholder="Qty per pkt" min="1" />
                          </div>
                        )}
                        {!isTut && itemUnit && (alternateUnitsFor(itemUnit).length > 0 || unitConv) && (
                          <button type="button" onClick={() => setShowUnitConv(true)} className="ai-linkbtn ai-linkbtn--primary">
                            {unitConv ? `${describeConversion(itemUnit, unitConv)} · Edit` : '+ Add alternate unit'}
                          </button>
                        )}
                      </div>,
                      { req: !!(itemSettings as any)?.requireUnit, div: true })}
                  </div>
                </TutorialStep>
              </div>
            )}
          </div>

          {/* ---------- Pricing ---------- */}
          <TutorialStep
            step={4}
            currentStep={activeStep}
            text="Fill in at least one of MRP or Sales price. If you add a purchase price, your margin is shown automatically."
            onNext={() => nextStep(5)}
            onSkip={skipTutorial}
          >
            <div ref={pricingRef} className="ai-card">
              {cardHead('doc', '', 'Pricing', <small>Enter MRP or sales price</small>, 'pricing', { force: forcePricing })}
              {isCardOpen('pricing', forcePricing) && (
                <div className="ai-fs-b ai-c3">
                  {fl(`MRP (${getUnitLabel()})`,
                    <div className="ai-field"><i>₹</i>
                      <input type="number" value={dMrp} onWheel={(e) => (e.target as HTMLInputElement).blur()} onChange={(e) => setItemMRP(e.target.value)} placeholder="0.00" />
                    </div>,
                    { hint: 'Printed on the pack' })}
                  {fl(`Sales price (${getUnitLabel()})`,
                    <div className="ai-field"><i>₹</i>
                      <input type="number" value={dSales} onWheel={(e) => (e.target as HTMLInputElement).blur()} onChange={(e) => setItemSalesPrice(e.target.value)} placeholder="0.00" />
                    </div>,
                    { req: true, hint: 'What the customer pays' })}
                  {fl('Purchase price',
                    <div className="ai-field"><i>₹</i>
                      <input type="number" value={dPurchase} onWheel={(e) => (e.target as HTMLInputElement).blur()} onChange={(e) => setItemPurchasePrice(e.target.value)} placeholder="0.00" />
                    </div>,
                    { req: !!itemSettings?.requirePurchasePrice, hint: 'What you pay the supplier' })}
                  {fl('Sale discount',
                    <div className="ai-field" style={{ paddingRight: 6 }}>
                      {itemDiscountMode === 'amount' && <i>₹</i>}
                      <input type="number" min="0" value={dDiscount} onWheel={(e) => (e.target as HTMLInputElement).blur()} onChange={(e) => setItemDiscount(e.target.value)} placeholder="0" />
                      {discToggle(itemDiscountMode, setItemDiscountMode)}
                    </div>,
                    { req: !!itemSettings?.requireSaleDiscount, hint: itemDiscountMode === 'amount' ? pctHint(saleDiscPct, pvSale || pvMrp) : undefined })}
                  {fl('Purchase discount',
                    <div className="ai-field" style={{ paddingRight: 6 }}>
                      {purchaseDiscountMode === 'amount' && <i>₹</i>}
                      <input type="number" min="0" value={dPurDiscount} onWheel={(e) => (e.target as HTMLInputElement).blur()} onChange={(e) => setPurchaseDiscount(e.target.value)} placeholder="0" />
                      {discToggle(purchaseDiscountMode, setPurchaseDiscountMode)}
                    </div>,
                    { req: !!itemSettings?.requirePurchaseDiscount, hint: purchaseDiscountMode === 'amount' ? pctHint(purDiscPct, pvCost || pvMrp) : undefined })}
                  {fl('Your margin',
                    <div className={`ai-field ai-margin${pvMargin === null ? ' ai-margin--empty' : pvMargin < 0 ? ' ai-margin--neg' : ''}`}>
                      {pvMargin === null ? (
                        <span>{pvMarginHint}</span>
                      ) : (
                        <>
                          <span style={{ fontVariantNumeric: 'tabular-nums' }}>{inr(pvMargin)}</span>
                          <i>{pvMarginPct}% on sales price</i>
                        </>
                      )}
                    </div>,
                    { div: true, hint: 'Sales price − purchase price' })}
                  {enableItemPoints && fl('Points on sale',
                    <div className="ai-field">
                      <input type="number" min="0" step="1" value={itemPoints} onWheel={(e) => (e.target as HTMLInputElement).blur()} onChange={(e) => setItemPoints(e.target.value)} placeholder="0" />
                      <i>pts</i>
                    </div>,
                    { hint: 'Customer earns this many points per unit sold' })}
                </div>
              )}
            </div>
          </TutorialStep>

          {/* ---------- Pricing options (tiers) ---------- */}
          {itemSettings?.enablePriceTiers && (
            <div className="ai-card">
              {cardHead('box', '', `Pricing options${priceTiers.length ? ` (${priceTiers.length})` : ''}`,
                <button
                  type="button"
                  onClick={() => { openCard('tiers'); addPriceTier(); }}
                  disabled={quantitySlabs.length > 0}
                  title={quantitySlabs.length > 0 ? 'Remove Quantity Pricing slabs to use Pricing Options' : ''}
                  className="ai-btn ai-btn--ghost ai-btn--sm"
                  style={{ marginLeft: 'auto', color: 'var(--primary-text)' }}
                >
                  <AiIcon name="plus" sm />Add option
                </button>,
                'tiers'
              )}
              {isCardOpen('tiers') && (
                <div className="ai-fs-b" style={{ gridTemplateColumns: 'minmax(0,1fr)' }}>
                  <span className="ai-hint">e.g. Box of 10, Combo</span>
                  {priceTiers.length === 0 ? (
                    <p className="ai-empty" style={{ margin: 0 }}>No extra pricing added. The item will only sell at the single price set above.</p>
                  ) : (
                    priceTiers.map((tier) => (
                      <div key={tier.id} className="ai-sub">
                        <button type="button" onClick={() => removePriceTier(tier.id)} className="ai-iconbtn ai-x" aria-label="Remove option"><AiIcon name="x" sm /></button>

                        <div className="ai-g2" style={{ paddingRight: 28 }}>
                          {fl('Label',
                            <div className="ai-field ai-field--sm">
                              <input type="text" value={tier.label} onChange={(e) => updatePriceTier(tier.id, 'label', e.target.value)} placeholder="e.g. Box of 10" />
                            </div>)}
                          {fl(`Quantity (in ${getUnitLabel()})`,
                            <div className="ai-field ai-field--sm">
                              <input type="number" value={tier.quantity} onWheel={(e) => (e.target as HTMLInputElement).blur()} onChange={(e) => updatePriceTier(tier.id, 'quantity', e.target.value)} placeholder="e.g. 10" />
                            </div>)}
                        </div>

                        <div className="ai-g3">
                          {fl('MRP',
                            <div className="ai-field ai-field--sm"><i>₹</i>
                              <input type="number" value={tier.mrp} onWheel={(e) => (e.target as HTMLInputElement).blur()} onChange={(e) => updatePriceTier(tier.id, 'mrp', e.target.value)} placeholder="0.00" />
                            </div>)}
                          {fl('Sales price',
                            <div className="ai-field ai-field--sm"><i>₹</i>
                              <input type="number" value={tier.salesPrice} onWheel={(e) => (e.target as HTMLInputElement).blur()} onChange={(e) => updatePriceTier(tier.id, 'salesPrice', e.target.value)} placeholder="0.00" />
                            </div>)}
                          {fl('Purchase price',
                            <div className="ai-field ai-field--sm"><i>₹</i>
                              <input type="number" value={tier.purchasePrice} onWheel={(e) => (e.target as HTMLInputElement).blur()} onChange={(e) => updatePriceTier(tier.id, 'purchasePrice', e.target.value)} placeholder="0.00" />
                            </div>)}
                          {fl('Barcode (optional)',
                            <div className="ai-field ai-field--sm">
                              <input type="text" value={tier.barcode} onChange={(e) => updatePriceTier(tier.id, 'barcode', e.target.value)} placeholder="Scan or type" />
                            </div>)}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          )}

          {/* ---------- Quantity pricing (slabs) ---------- */}
          {(itemSettings as any)?.enableQuantitySlabs && (
            <div className="ai-card">
              {cardHead('box', '', `Quantity pricing${quantitySlabs.length ? ` (${quantitySlabs.length})` : ''}`,
                <button
                  type="button"
                  onClick={() => { openCard('slabs'); addQuantitySlab(); }}
                  disabled={priceTiers.length > 0}
                  title={priceTiers.length > 0 ? 'Remove Pricing Options to use Quantity Pricing' : ''}
                  className="ai-btn ai-btn--ghost ai-btn--sm"
                  style={{ marginLeft: 'auto', color: 'var(--primary-text)' }}
                >
                  <AiIcon name="plus" sm />Add slab
                </button>,
                'slabs'
              )}
              {isCardOpen('slabs') && (
                <div className="ai-fs-b" style={{ gridTemplateColumns: 'minmax(0,1fr)' }}>
                  <span className="ai-hint">e.g. 1–10 @ ₹100, 11–20 @ ₹95</span>
                  {priceTiers.length > 0 && (
                    <p className="ai-note" style={{ margin: 0 }}>Pricing options are in use. Remove them to add quantity pricing.</p>
                  )}
                  {quantitySlabs.length === 0 ? (
                    <p className="ai-empty" style={{ margin: 0 }}>No quantity slabs added. The item will always sell at the single price set above.</p>
                  ) : (
                    <div style={{ display: 'grid', gap: 8 }}>
                      <div className="ai-slab ai-slabhdr">
                        <span className="ai-slabhead">From qty</span>
                        <span className="ai-slabhead">To qty (blank = and above)</span>
                        <span className="ai-slabhead">Price / unit</span>
                        <span />
                      </div>
                      {quantitySlabs.map((slab) => (
                        <div key={slab.id} className="ai-slab">
                          <label className="ai-fl">
                            <span className="ai-slabhead ai-slab__lab">From qty</span>
                            <div className="ai-field ai-field--sm">
                              <input type="number" min="1" value={slab.minQty || ''} onWheel={(e) => (e.target as HTMLInputElement).blur()} onChange={(e) => updateQuantitySlab(slab.id, 'minQty', e.target.value)} placeholder="1" />
                            </div>
                          </label>
                          <label className="ai-fl">
                            <span className="ai-slabhead ai-slab__lab">To qty</span>
                            <div className="ai-field ai-field--sm">
                              <input type="number" min="1" value={slab.maxQty ?? ''} onWheel={(e) => (e.target as HTMLInputElement).blur()} onChange={(e) => updateQuantitySlab(slab.id, 'maxQty', e.target.value)} placeholder="And above" />
                            </div>
                          </label>
                          <label className="ai-fl ai-slab__price">
                            <span className="ai-slabhead ai-slab__lab">Price / unit</span>
                            <div className="ai-field ai-field--sm"><i>₹</i>
                              <input type="number" value={slab.salesPrice || ''} onWheel={(e) => (e.target as HTMLInputElement).blur()} onChange={(e) => updateQuantitySlab(slab.id, 'salesPrice', e.target.value)} placeholder="0.00" />
                            </div>
                          </label>
                          <button type="button" onClick={() => removeQuantitySlab(slab.id)} className="ai-iconbtn ai-slab__x" aria-label="Remove slab"><AiIcon name="x" sm /></button>
                        </div>
                      ))}
                      <p className="ai-hint" style={{ margin: 0 }}>The slab price applies to the whole quantity. Quantities outside all slabs use the base sales price.</p>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* ---------- Add-ons: pick from the groups created in Item groups ---------- */}
          {addOnsActive && (
            <section className="rounded-sm border border-[#dfe6fb] bg-white p-3 shadow-[0_1px_2px_rgba(21,48,140,0.05),0_2px_6px_rgba(21,48,140,0.06)]">
              <div className="flex items-center gap-2.5">
                <button type="button" onClick={() => toggleCard('addons')} aria-expanded={openCards.addons}
                  className="flex min-w-0 flex-1 items-center gap-2.5 text-left">
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-sm bg-[#e6eeff] text-base font-semibold text-[#155dfc]">+</span>
                  <div className="min-w-0">
                    <b className="flex items-center gap-2 text-[15px] font-semibold leading-5 text-[#0f172b]">
                      Add-ons
                      {!openCards.addons && addOnGroupIds.length > 0 && (
                        <span className="rounded-full bg-[#e6eeff] px-2 text-[11px] font-semibold leading-5 text-[#155dfc]">{addOnGroupIds.length} selected</span>
                      )}
                    </b>
                    <small className="block text-[11px] leading-4 text-[#5b6b86]">
                      <span className="sm:hidden">Choose add-on groups for this item</span>
                      <span className="hidden sm:inline">Pick groups created in Item groups, then choose which options this item shows</span>
                    </small>
                  </div>
                </button>
                <button type="button" onClick={() => navigate(routes.itemGroup)}
                  className={`shrink-0 text-[11px] sm:text-xs font-semibold hover:underline ${activeTheme.text}`}>
                  Manage
                  <span className="hidden sm:inline"> add-ons</span>
                </button>
                <button type="button" className="ai-iconbtn ai-chev" aria-expanded={openCards.addons}
                  aria-label={`${openCards.addons ? 'Collapse' : 'Expand'} Add-ons`} onClick={() => toggleCard('addons')}>
                  <AiIcon name="chevron" />
                </button>
              </div>

              {openCards.addons && (
                <>
                  <div className="mt-2.5">
                    {addOnTemplates.length === 0 ? (
                      <p className="m-0 text-xs text-[#5b6b86]">No add-on groups yet. Create them in Item groups → Add-ons.</p>
                    ) : (
                      <SearchableSelect
                        theme={theme}
                        buttonClassName="!h-9"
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
                  </div>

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
                            className={`inline-flex h-7 items-center rounded-full border pl-2.5 pr-1 text-xs ${open ? 'border-[#155dfc] bg-[#e6eeff]' : 'border-[#dfe6fb] bg-[#f5f7ff]'}`}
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
                                <span className={`text-[11px] ${partial ? 'font-semibold text-[#155dfc]' : 'text-[#5b6b86]'}`}>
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
                              aria-label="Remove add-on group"
                              onClick={() => setAddOnGroupIds(prev => prev.filter(id => id !== gid))}
                              className="ml-1 grid h-5 w-5 place-items-center rounded-full text-[#5b6b86] hover:bg-white hover:text-[#d5000c]"
                            >
                              <AiIcon name="x" sm />
                            </button>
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
                      <div className="mt-2 grid gap-1.5 rounded-sm bg-[#f5f7ff] p-2.5">
                        {g.multiple && (
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#45556c]">
                            <span>Max choices</span>
                            <input
                              type="number"
                              min="1"
                              value={addOnLimit[gid] || ''}
                              placeholder={Number(g.maxSelect) > 0 ? `${g.maxSelect}` : '∞'}
                              onWheel={(e) => (e.target as HTMLInputElement).blur()}
                              onChange={(e) => setAddOnLimit(prev => ({ ...prev, [gid]: parseInt(e.target.value, 10) || 0 }))}
                              className="h-7 w-14 rounded-sm border border-[#7a8aa3] bg-white px-2 text-xs text-[#0f172b] outline-none focus:border-[#155dfc] focus:ring-2 focus:ring-[#155dfc]/40"
                            />
                            <span className="text-[11px] text-[#5b6b86]">Blank = group limit · 1 = choose one</span>
                          </div>
                        )}

                        <div className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
                          {g.options.map((o) => (
                            <label key={o.id} className="flex min-w-0 cursor-pointer items-center gap-2 text-xs text-[#0f172b]">
                              <input
                                type="checkbox"
                                checked={picked.includes(o.id)}
                                onChange={() => toggleAddOnOption(g, o.id)}
                                className={`h-3.5 w-3.5 shrink-0 ${theme === 'orange' ? 'accent-[#F97316]' : 'accent-[#155dfc]'}`}
                              />
                              <span className="min-w-0 flex-1 truncate" title={o.name}>{o.name}{o.itemId ? ' (item)' : ''}</span>
                              <small className="shrink-0 text-[11px] text-[#5b6b86]">{Number(o.price) > 0 ? `+₹${o.price}` : 'Free'}</small>
                            </label>
                          ))}
                        </div>

                        {partial && (
                          <button
                            type="button"
                            onClick={() => selectAllAddOnOptions(g)}
                            className={`w-fit text-xs font-semibold hover:underline ${activeTheme.text}`}
                          >
                            Select all
                          </button>
                        )}
                      </div>
                    );
                  })()}
                </>
              )}
            </section>
          )}

          {/* ---------- Tax + Stock ---------- */}
          <TutorialStep
            step={5}
            currentStep={activeStep}
            text="Enter the GST rate and HSN code here. Opening stock and restock level are also set here."
            onNext={() => nextStep(6)}
            onSkip={skipTutorial}
          >
            <div ref={taxStockRef} className="ai-pair">
              <div className="ai-card">
                {cardHead('doc', '', 'Tax',
                  (dTax || dHsn) ? <small>{[dTax ? `${dTax}%` : null, dHsn ? `HSN ${dHsn}` : null].filter(Boolean).join(' · ')}</small> : undefined,
                  'tax', { force: forceTaxStock, badge: taxRequiredMissing ? 'Required' : undefined })}
                {isCardOpen('tax', forceTaxStock) && (
                  <div className="ai-fs-b">
                    {fl('Tax',
                      <div className="ai-field">
                        <input type="number" value={dTax} onWheel={(e) => (e.target as HTMLInputElement).blur()} onChange={(e) => setItemTax(e.target.value)} placeholder="0" />
                        <i>%</i>
                      </div>,
                      { req: !!itemSettings?.requireTax })}
                                       {fl('GST type',
                      <SearchableSelect
                        theme={theme}
                        options={GST_TYPE_OPTIONS}
                        value={itemTaxType}
                        onChange={(v) => setItemTaxType(v as '' | 'inclusive' | 'exclusive')}
                      />,
                      { div: true, hint: 'Regular GST bills only' })}
                    {fl('HSN code',
                      <div className="ai-field">
                        <input type="text" value={dHsn} onChange={(e) => setHsnCode(e.target.value)} placeholder="e.g. 123456" />
                      </div>,
                      { req: !!itemSettings?.requireHsnCode, hint: 'Needed for GST bills' })}
                  </div>
                )}
              </div>

              <div className="ai-card">
                {cardHead('box', 'green', 'Stock',
                  dStock ? <small>{pvStock} {dUnit}</small> : undefined,
                  'stock', { force: forceTaxStock, badge: stockRequiredMissing ? 'Required' : undefined })}
                {isCardOpen('stock', forceTaxStock) && (
                  <div className="ai-fs-b">
                    {fl('Stock',
                      <div className="ai-field">
                        <input type="number" step={isLooseUnit(itemUnit) ? 'any' : undefined} value={dStock} onWheel={(e) => (e.target as HTMLInputElement).blur()} onChange={(e) => setItemAmount(e.target.value)} placeholder="0" />
                      </div>,
                      { req: !!itemSettings?.requireStock, hint: 'Opening stock' })}
                    {fl('Restock level',
                      <div className="ai-field">
                        <input type="number" onWheel={(e) => (e.target as HTMLInputElement).blur()} value={dRestock} onChange={(e) => setRestockQuantity(e.target.value)} placeholder="0" />
                      </div>,
                      { req: !!itemSettings?.requireRestockQuantity, hint: 'Warn me when stock drops to this' })}
                    {fl('MOQ',
                      <div className="ai-field">
                        <input type="number" value={dMoq} onWheel={(e) => (e.target as HTMLInputElement).blur()} onChange={(e) => setMoq(e.target.value)} placeholder="1" />
                      </div>,
                      { req: !!itemSettings?.requireMoq, hint: 'Minimum order quantity' })}
                  </div>
                )}
              </div>
            </div>
          </TutorialStep>

          {/* ---------- Organise ---------- */}
          <TutorialStep
            step={6}
            currentStep={activeStep}
            text="Choose the item's category, link variants and write a description. An item can belong to several groups."
            onNext={() => nextStep(7)}
            onSkip={skipTutorial}
          >
            <div ref={organiseRef} className="ai-card">
              {cardHead('grid', '', 'Organise',
                pvGroup ? <small>{pvGroup}</small> : undefined,
                'organise', { force: forceOrganise, badge: categoryRequiredMissing ? 'Required' : undefined })}
              {isCardOpen('organise', forceOrganise) && (
                <div className="ai-fs-b" style={{ gridTemplateColumns: 'minmax(0,1fr)' }}>

                  {fl('Category',
                    <>
                      <SearchableSelect
                        theme={theme}
                        options={[
                          ...(isTut ? [{ value: '__sample', label: SAMPLE_ITEM.category }] : []),
                          { value: 'ADD_NEW_GROUP', label: '+ Add new group' },
                          ...itemGroups.map(g => ({ value: g.id!, label: g.name })),
                        ]}
                        value={dCategory}
                        onChange={(val) => {
                          if (val === 'ADD_NEW_GROUP') { navigate(routes.itemGroup); return; }
                          setSelectedCategories(prev => {
                            const rest = prev.slice(1); // keep extra categories
                            return val ? [val, ...rest] : rest;
                          });
                        }}
                        placeholder="Select category"
                        searchPlaceholder="Search category..."
                        clearable
                      />

                      {selectedCategories.length > 1 && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                          {selectedCategories.slice(1).map((catId) => {
                            const group = itemGroups.find(g => g.id === catId);
                            if (!group) return null;
                            return (
                              <span key={catId} className="ai-tag">
                                {group.name}
                                <button type="button" onClick={() => setSelectedCategories(prev => prev.filter(id => id !== catId))} aria-label={`Remove ${group.name}`}>
                                  <AiIcon name="x" />
                                </button>
                              </span>
                            );
                          })}
                        </div>
                      )}

                      {!showCategoryDropdown ? (
                        <button type="button" onClick={() => setShowCategoryDropdown(true)} className="ai-linkbtn ai-linkbtn--primary" style={{ marginTop: 4 }}>
                          + Add more category
                        </button>
                      ) : (
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 }}>
                          <div style={{ flex: 1 }}>
                            <SearchableSelect
                              theme={theme}
                              options={[
                                { value: 'ADD_NEW_GROUP', label: '+ Add new group' },
                                ...itemGroups
                                  .filter(g => !selectedCategories.includes(g.id!))
                                  .map(g => ({ value: g.id!, label: g.name })),
                              ]}
                              value=""
                              onChange={(val) => {
                                if (!val) return;
                                if (val === 'ADD_NEW_GROUP') { navigate(routes.itemGroup); return; }
                                if (!selectedCategories.includes(val)) {
                                  setSelectedCategories(prev => [...prev, val]);
                                }
                                setShowCategoryDropdown(false);
                              }}
                              placeholder="Add more"
                              searchPlaceholder="Search category..."
                            />
                          </div>
                          <button type="button" onClick={() => setShowCategoryDropdown(false)} className="ai-btn ai-btn--ghost ai-btn--sm">Cancel</button>
                        </div>
                      )}
                    </>,
                    { div: true, req: !!(itemSettings as any)?.requireCategory, hint: 'An item can be in several groups' })}

                  {fl('Variants',
                    <VariantPicker
                      allItems={allItems}
                      selectedIds={itemVariants}
                      currentItemBarcode={itemBarcode}
                      onChange={setItemVariants}
                      activeTheme={activeTheme}
                    />,
                    { div: true })}

                  {fl('Description',
                    <div className="ai-field ai-field--area">
                      <textarea
                        value={dDesc}
                        onChange={(e) => setItemDescription(e.target.value)}
                        rows={3}
                        placeholder="e.g. Fresh Amul butter, 500g pack, ideal for baking and spreads."
                      />
                    </div>)}
                </div>
              )}
            </div>
          </TutorialStep>

          {/* ---------- Custom fields ---------- */}
          {enableCustomFields && (
            <div className="ai-card">
              {cardHead('tag', '', `Custom fields${customFields.length ? ` (${customFields.length})` : ''}`,
                <button type="button" onClick={() => { openCard('custom'); addCustomField(); }}
                  className="ai-btn ai-btn--ghost ai-btn--sm"
                  style={{ marginLeft: 'auto', color: 'var(--primary-text)' }}>
                  <AiIcon name="plus" sm />Your own field
                </button>,
                'custom'
              )}
              {isCardOpen('custom') && (
                <div className="ai-fs-b" style={{ gridTemplateColumns: 'minmax(0,1fr)' }}>
                  <span className="ai-hint">Tap a ready-made field, or use "Your own field" to type any name.</span>

                  {unusedPresets.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {unusedPresets.map(l => (
                        <button key={l} type="button" onClick={() => addPresetField(l)}
                          className="ai-btn ai-btn--secondary ai-btn--sm">
                          <AiIcon name="plus" sm />{l}
                        </button>
                      ))}
                    </div>
                  )}

                  <datalist id="ai-cf-labels">
                    {customLabelSuggestions.map(l => <option key={l} value={l} />)}
                  </datalist>

                  {customFields.length === 0 ? (
                    <p className="ai-empty" style={{ margin: 0 }}>No custom fields added.</p>
                  ) : (
                    customFields.map((f) => (
                      <div key={f.id} className="ai-sub">
                        <button type="button" onClick={() => removeCustomField(f.id)} className="ai-iconbtn ai-x" aria-label="Remove field">
                          <AiIcon name="x" sm />
                        </button>
                        <div className="ai-g2" style={{ paddingRight: 28, gridTemplateColumns: 'minmax(0,1.2fr) minmax(0,1.2fr) minmax(0,.8fr)' }}>
                          {fl('Field name',
                            <div className="ai-field ai-field--sm">
                              <input type="text" list="ai-cf-labels" value={f.label}
                                onChange={(e) => updateCustomField(f.id, 'label', e.target.value)}
                                placeholder="e.g. IMEI Number" />
                            </div>)}
                          {fl('Value',
                            <div className="ai-field ai-field--sm">
                              <input
                                type={f.type === 'date' ? 'date' : f.type === 'number' ? 'number' : 'text'}
                                value={f.value}
                                onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                onChange={(e) => updateCustomField(f.id, 'value', e.target.value)}
                                placeholder="e.g. 356938035643809" />
                            </div>)}
                          {fl('Type',
                            <div className="ai-field ai-field--sm">
                              <select value={f.type ?? 'text'} onChange={(e) => updateCustomField(f.id, 'type', e.target.value)}>
                                <option value="text">Text</option>
                                <option value="number">Number</option>
                                <option value="date">Date</option>
                              </select>
                            </div>, { div: true })}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* ================= RIGHT: PREVIEW + BULK IMPORT + SAVE (desktop only) ================= */}
        {!isModal && (
          <aside className="ai-right">
            <div className="ai-card ai-prev">
              <div className="ai-prev__img">
                {pvImg ? (
                  <img src={pvImg} alt="" onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }} />
                ) : (
                  <AiIcon name="image" />
                )}
              </div>
              <div className="ai-prev__b">
                <div>
                  <div className="ai-overline">Preview · how it appears in billing</div>
                  <div className="ai-prev__name">{dName.trim() || 'Item name'}</div>
                  <div className="ai-meta">
                    {[dBarcode || null, dUnit, pvGroup || null].filter(Boolean).join(' · ')}
                  </div>
                </div>
                <div className="ai-price">
                  <b>{pvPrice > 0 ? inr(pvPrice) : '₹0'}</b>
                  {pvOff > 0 && <span className="ai-mrp">{inr(pvMrp)}</span>}
                  {pvOff > 0 && <span className="ai-badge">{pvOff}% OFF</span>}
                </div>
                <dl className="ai-kv">
                  <dt>Tax</dt><dd>{toNum(dTax)}%</dd>
                  <dt>Margin per {dUnit}</dt>
                  <dd style={{ color: pvMargin !== null && pvMargin < 0 ? 'var(--danger)' : pvMargin !== null ? 'var(--success)' : undefined }}>
                    {pvMargin !== null ? inr(pvMargin) : '—'}
                  </dd>
                  <dt>Stock value at cost</dt><dd>{pvCost > 0 && pvStock > 0 ? inr(pvCost * pvStock) : '—'}</dd>
                  <dt>Low-stock alert at</dt><dd>{(parseInt(dRestock, 10) || 0) > 0 ? `${parseInt(dRestock, 10)} ${dUnit}` : '—'}</dd>
                </dl>
              </div>
            </div>

            <TutorialStep
              step={7}
              currentStep={activeStep}
              text="Need to add many items at once? Upload an Excel file. Download the Template first to see the format."
              onNext={() => nextStep(8)}
              onSkip={skipTutorial}
            >
              <div className="ai-card ai-bulk">
                <div className="ai-bulk__h">
                  <span className="ai-tint"><AiIcon name="doc" /></span>
                  <div>
                    <b>Adding many items?</b>
                    <div>Upload Excel/CSV missing categories are created automatically, images can be embedded in rows.</div>
                  </div>
                </div>
                <div className="ai-bulk__btns">
                  <button onClick={() => fileInputRef.current?.click()} disabled={isUploading} className="ai-btn ai-btn--secondary ai-btn--sm">
                    {isUploading ? <Spinner /> : (<><AiIcon name="upload" sm />Upload Excel</>)}
                  </button>
                  <button type="button" onClick={handleDownloadSample} disabled={isUploading} className="ai-btn ai-btn--ghost ai-btn--sm" style={{ color: 'var(--primary-text)' }}>
                    <AiIcon name="download" sm />Template
                  </button>
                </div>
              </div>
            </TutorialStep>

            <TutorialStep
              step={8}
              currentStep={activeStep}
              text="Save item saves the item. Save & new clears the form but remembers the unit, tax and category."
              onNext={finishTutorial}
              onSkip={skipTutorial}
              isLast
              position="top"
            >
              <div className={`ai-savepair ai-savepair--sticky${activeStep === 8 ? ' ai-tutgap' : ''}`}>
                <button
                  type="button"
                  onClick={() => { keepForNextRef.current = true; handleAddItem(); }}
                  disabled={saveDisabled}
                  title="Save this item and start another, keeping unit, tax and groups"
                  className="ai-btn ai-btn--secondary ai-btn--lg"
                >
                  Save &amp; new
                </button>
                <button
                  onClick={() => { keepForNextRef.current = false; handleAddItem(); }}
                  disabled={saveDisabled}
                  className="ai-btn ai-btn--primary ai-btn--lg"
                >
                  {isSaving ? <Spinner /> : (<><AiIcon name="check" sm />Save item</>)}
                </button>
              </div>
            </TutorialStep>
          </aside>
        )}
      </div>
      {/* ---------- Mobile pinned save bar (non-modal) ---------- */}
      {
        !isModal && (
          <TutorialStep
            step={8}
            currentStep={activeStep}
            text="Save item saves the item. Save & new clears the form but remembers the unit, tax and category."
            onNext={finishTutorial}
            onSkip={skipTutorial}
            isLast
            position="top"
            mobileArrowAlign="left"
          >
            <div className={`ai-savebar${activeStep === 8 ? ' ai-tutgap' : ''}`}>
              <button
                type="button"
                onClick={() => { keepForNextRef.current = true; handleAddItem(); }}
                disabled={saveDisabled}
                title="Save this item and start another, keeping unit, tax and groups"
                className="ai-btn ai-btn--secondary ai-btn--lg"
              >
                Save &amp; new
              </button>
              <button
                onClick={() => { keepForNextRef.current = false; handleAddItem(); }}
                disabled={saveDisabled}
                className="ai-btn ai-btn--primary ai-btn--lg"
              >
                {isSaving ? <Spinner /> : (<><AiIcon name="check" sm />Save item</>)}
              </button>
            </div>
          </TutorialStep>
        )
      }

      {/* ---------- Modal footer ---------- */}
      {
        isModal && (
          <div className="ai-modalbar">
            <button onClick={onCancel} className="ai-btn ai-btn--ghost">Cancel</button>
            <button onClick={handleAddItem} disabled={saveDisabled} className="ai-btn ai-btn--primary">
              {isSaving ? <Spinner /> : 'Save and add to inventory'}
            </button>
          </div>
        )
      }
    </div >
  );
};

export default ItemAdd;