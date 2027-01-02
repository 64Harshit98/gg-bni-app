import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useLocation } from 'react-router-dom';
import { ROUTES } from '../../../constants/routes.constants';
import { useAuth, useDatabase } from '../../../context/auth-context';
import BarcodeScanner from '../../../UseComponents/BarcodeScanner';
import PaymentDrawer from '../../../Components/PaymentDrawer';
import { Modal } from '../../../constants/Modal';
import { Permissions, State } from '../../../enums';
import SearchableItemInput from '../../../UseComponents/SearchIteminput';
import { Spinner } from '../../../constants/Spinner';
import {
  FiTrash2, FiEdit, FiCamera, FiX, FiSearch, FiMoreVertical,
  FiFileText, FiMaximize, FiAlertTriangle, FiCheckCircle, FiInfo, FiPackage, FiPlus,
  FiChevronUp, FiChevronRight, FiMinus, FiSliders, FiTrendingUp,
  FiCheck, FiShare2,
} from 'react-icons/fi';
import { ItemEditDrawer } from '../../../Components/ItemDrawer';
import BackButton from '../../../Components/BackButton';
import ItemAdd from '../ItemAdd';
import { TierPickerModal } from '../../../Components/TierPickerModal';
import { hasMultiplePricing } from '../../utils/pricingUtils';
import type { Item } from '../../../constants/models';
import { usePurchaseSettings } from '../../../context/SettingsContext';
import { GenericCartList } from '../../../Components/CartItem';
import { GenericBillFooter } from '../../../Components/Footer';
import { CartLinesCompact } from '../../../Components/CartLinesCompact';
import { QuickItemSheet } from '../../../Components/QuickItemSheet';
import { looksLikeBarcode, normalizeItemName, NEW_ITEM_UNITS, type QuickItemDetails, type NewItemField } from '../../../lib/quickAddItems';
import { IconScanCircle, IconPrint } from '../../../constants/Icons';
import { PurchaseGodownAssignModal } from '../../../Components/PurchaseGodownAssign';
import { ImageCropModal } from '../../../Components/ImageCropModal';
import type { PurchaseItem, PurchaseDocumentData, Purchase } from './purchase.types';
import { calculatePurchaseTotals } from './purchase.calculations';
import { useSupplierPriceAlert } from './hooks/useSupplierPriceAlert';
import { useSupplierPricing } from './hooks/useSupplierPricing';
import type { PriceFlagData } from '../../../Components/PriceFlag';
import { searchParties } from '../../../lib/partySearch';
import {
  usePurchaseCart,
  usePurchaseCatalogueAndSettings,
  usePurchaseGodownAssignment,
  usePurchasePayment,
  usePurchaseSmartScan,
  usePurchaseCommunication,
} from './hooks';
import { normalizeUnit } from './hooks/usePurchaseSmartScan';
import { rememberScanAliases } from '../../../lib/scanAliases';
import useTutorial from '../../../Catalogue/hooks/useTutorial';
import { completeTutorial } from '../../../Catalogue/hooks/useCompleteTutorial';
import { TutorialStep } from '../../../Components/TutorialStep';
import { ScrollChipRow } from '../../../Components/ScrollChipRow';
export type { PurchaseItem, PurchaseDocumentData, Purchase };

const TOTAL_STEPS = 4;
const TUTORIAL_KEY = 'purchaseTutorialDone';

// ─────────────────────────────────────────────────────────────────────────────
// SELLAR design-system class tokens.
// Every colour is a CSS variable from the design system's tokens.css with the
// light-theme value as fallback, so this works whether or not tokens.css is
// loaded (and picks up dark theme automatically when it is).
// ─────────────────────────────────────────────────────────────────────────────
const SHADOW_CARD = '[box-shadow:0_1px_2px_rgba(21,48,140,0.05),0_2px_6px_rgba(21,48,140,0.06)]';
const SHADOW_FLOAT = '[box-shadow:0_10px_28px_rgba(21,48,140,0.14),0_2px_6px_rgba(21,48,140,0.08)]';

const CARD = `bg-[#ffffff] border border-[#dfe6fb] rounded-sm ${SHADOW_CARD}`;

const BTN_BASE =
  'inline-flex items-center justify-center gap-2 h-10 px-4 rounded-sm border border-transparent text-sm font-medium whitespace-nowrap transition-colors cursor-pointer disabled:opacity-[.45] disabled:cursor-not-allowed';
const BTN_PRIMARY = `${BTN_BASE} bg-[#155dfc] text-white hover:bg-[#1447e6]`;
const BTN_SECONDARY = `${BTN_BASE} bg-[#ffffff] text-[#0f172b] border-[#7a8aa3] hover:bg-[#f5f7ff]`;
const BTN_DANGER_SOLID = `${BTN_BASE} bg-[#d5000c] text-white hover:opacity-90`;
const BTN_GHOST = `${BTN_BASE} text-[#45556c] hover:bg-[#f5f7ff] hover:text-[#0f172b]`;
const BTN_CLEAR =
  'inline-flex items-center gap-1.5 h-8 px-3 rounded-sm text-[13px] font-medium text-[#d5000c] hover:bg-[#ffeef0] transition-colors cursor-pointer';

const INPUT =
  'w-full h-10 px-3 text-sm rounded-sm border border-[#7a8aa3] bg-[#ffffff] text-[#0f172b] placeholder:text-[#5b6b86] focus:outline-none focus:ring-2 focus:ring-[#155dfc] focus:border-transparent';

const BADGE =
  'inline-flex items-center h-[22px] px-2 rounded-full text-[11px] font-semibold tracking-wide whitespace-nowrap bg-[#e6eeff] text-[#155dfc]';

const OVERLINE = 'text-[11px] font-semibold uppercase tracking-[.08em] text-[#5b6b86]';

// header "meta" chips (invoice no / date)
const META_CHIP =
  'inline-flex items-center gap-2 h-9 px-3 rounded-sm border border-[#7a8aa3] bg-[#ffffff] text-[13px] text-[#0f172b] focus-within:ring-2 focus-within:ring-[#155dfc]';
const META_LABEL = 'text-[11px] font-semibold uppercase tracking-[.06em] text-[#5b6b86] whitespace-nowrap';
const META_INPUT = 'min-w-0 bg-transparent border-0 outline-none p-0 font-semibold text-[#0f172b] tabular-nums';

// dialogs: centred card on desktop, bottom sheet on mobile
const OVERLAY = 'fixed inset-0 z-[2000] flex items-end sm:items-center justify-center bg-[rgba(2,6,24,0.45)] sm:p-4';
const DIALOG = `w-full sm:max-w-sm bg-[#ffffff] text-[#0f172b] rounded-t-[20px] sm:rounded-sm border border-[#dfe6fb] ${SHADOW_FLOAT} p-5`;

// ── Card-view toolbar tokens (same as Sales card view) ──
const FIELD_CLS =
  'w-full h-12 md:h-[52px] pl-11 pr-10 bg-white border border-[#7a8aa3] rounded-sm text-[15px] font-medium text-[#0f172b] placeholder:text-[#5b6b86] outline-none transition-all focus:border-[#155dfc] focus:ring-4 focus:ring-[#e6eeff]';
const SCAN_BTN_CLS =
  'inline-flex items-center justify-center gap-2 h-12 md:h-[52px] w-12 md:w-auto md:px-4 flex-shrink-0 rounded-sm text-sm font-medium transition-colors bg-[#155dfc] text-white hover:bg-[#1447e6] md:bg-white md:text-[#0f172b] md:border md:border-[#7a8aa3] md:hover:bg-[#f5f7ff]';
const ICON_BTN_CLS =
  'inline-flex items-center justify-center w-10 h-10 rounded-sm text-[#45556c] hover:bg-[#f5f7ff] transition-colors flex-shrink-0';
const SORT_OPTIONS = [
  { value: 'az', label: 'A → Z' },
  { value: 'za', label: 'Z → A' },
  { value: 'price_asc', label: 'Price ↑' },
  { value: 'price_desc', label: 'Price ↓' },
] as const;
const chipCls = (active: boolean) =>
  `inline-flex items-center h-[34px] px-3.5 rounded-full border text-[13px] font-medium whitespace-nowrap flex-shrink-0 cursor-pointer transition-colors ${active
    ? 'bg-[#0f172b] border-[#0f172b] text-white'
    : 'bg-white border-[#7a8aa3] text-[#45556c] hover:bg-[#f5f7ff]'}`;
const SEG_WRAP = 'inline-flex p-[3px] gap-0.5 bg-[#f5f7ff] border border-[#dfe6fb] rounded-sm';
const segBtnCls = (active: boolean) =>
  `inline-flex items-center gap-1.5 h-7 px-3 rounded-sm text-xs font-medium transition-colors ${active
    ? 'bg-white text-[#155dfc] shadow-[0_1px_2px_rgba(21,48,140,0.05),0_2px_6px_rgba(21,48,140,0.06)]'
    : 'text-[#45556c] hover:text-[#0f172b]'}`;

// ── Tutorial sample data (shown only while the tutorial is running) ──
const SAMPLE_SUPPLIER = { name: 'Sample Supplier', phone: '9000000000' };

const SAMPLE_PURCHASE_ITEMS = [
  { id: 'sample-line-1', productId: 'sample-1', name: 'Sample Item A', quantity: 10, unit: 'pcs', mrp: 120, purchasePrice: 96, originalPurchasePrice: 96, discount: 20, purchasediscount: 20, purchasediscount2: 0, taxRate: 12, stock: 40, barcode: '', addedAt: 1 },
  { id: 'sample-line-2', productId: 'sample-2', name: 'Sample Item B', quantity: 5, unit: 'box', mrp: 250, purchasePrice: 200, originalPurchasePrice: 200, discount: 20, purchasediscount: 20, purchasediscount2: 0, taxRate: 18, stock: 12, barcode: '', addedAt: 2 },
  { id: 'sample-line-3', productId: 'sample-3', name: 'Sample Item C', quantity: 20, unit: 'pcs', mrp: 50, purchasePrice: 42.5, originalPurchasePrice: 42.5, discount: 15, purchasediscount: 15, purchasediscount2: 0, taxRate: 5, stock: 80, barcode: '', addedAt: 3 },
] as unknown as PurchaseItem[];

const SAMPLE_GRID_ITEMS = [
  { id: 'sample-1', name: 'Sample Item A', mrp: 120, purchasePrice: 96, salesPrice: 110, unit: 'pcs' },
  { id: 'sample-2', name: 'Sample Item B', mrp: 250, purchasePrice: 200, salesPrice: 230, unit: 'box' },
  { id: 'sample-3', name: 'Sample Item C', mrp: 50, purchasePrice: 42.5, salesPrice: 48, unit: 'pcs' },
  { id: 'sample-4', name: 'Sample Item D', mrp: 80, purchasePrice: 64, salesPrice: 75, unit: 'pcs' },
  { id: 'sample-5', name: 'Sample Item E', mrp: 300, purchasePrice: 240, salesPrice: 280, unit: 'pkt' },
  { id: 'sample-6', name: 'Sample Item F', mrp: 150, purchasePrice: 120, salesPrice: 140, unit: 'pcs' },
] as unknown as Item[];

interface SupplierSuggestion {
  name: string;
  number: string;
  debitBalance?: number;
}
const PurchasePage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { currentUser, loading: authLoading, hasPermission } = useAuth();
  const canEditItems = hasPermission(Permissions.EditItems);
  const dbOperations = useDatabase();
  const { purchaseSettings, loadingSettings: loadingPurchaseSettings } = usePurchaseSettings();

  const purchaseIdToEdit = location.state?.purchaseId as string | undefined;
  const isEditMode = !!purchaseIdToEdit;
  // "Add bill" from the party ledger opens a new purchase with the supplier filled in.
  const prefillParty = (location.state as { prefillParty?: { name: string; number: string } } | null)?.prefillParty;

  const [modal, setModal] = useState<{ message: string; type: State } | null>(null);
  const [tierPickerItem, setTierPickerItem] = useState<Item | null>(null);
  const [isFooterExpanded, setIsFooterExpanded] = useState(false);
  const [isTabletBreakdownOpen, setIsTabletBreakdownOpen] = useState(false);
  const [isMoreOpen, setIsMoreOpen] = useState(false);
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  //const [isMobileSearchOpen, setIsMobileSearchOpen] = useState(false);
  const [showPhotos, setShowPhotos] = useState<boolean | null>(null);

  // Category images for the phone category rail (group id → compressed data URL)
  const [groupImageMap, setGroupImageMap] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!dbOperations) return;
    let cancelled = false;
    dbOperations.getItemGroups()
      .then((groups) => {
        if (cancelled) return;
        const map: Record<string, string> = {};
        groups.forEach((g) => { if (g.id && g.imageUrl) map[g.id] = g.imageUrl; });
        setGroupImageMap(map);
      })
      .catch((err) => console.error('Failed to load category images:', err));
    return () => { cancelled = true; };
  }, [dbOperations]);

  // Tutorial state — declared early so sample data can drive the totals below
  const [tutorialStep, setTutorialStep] = useState(0);
  const activeStep = isEditMode ? 0 : tutorialStep; // no tutorial while editing
  const isTutorialActive = activeStep > 0 && activeStep <= TOTAL_STEPS;

  const [items, setItems] = useState<PurchaseItem[]>(() => {
    if (isEditMode || !currentUser?.companyId) return [];
    try {
      const savedDraft = localStorage.getItem(`purchase_cart_draft_${currentUser.companyId}`); // 👈 company-scoped
      return savedDraft ? JSON.parse(savedDraft) : [];
    } catch (e) {
      console.error("Error parsing purchase draft", e);
      return [];
    }
  });

  const {
    availableItems, setAvailableItems,
    pageIsLoading,
    error,
    invoiceNumber, setInvoiceNumber,
    isInvoiceNumberManuallyEdited,
    invoiceDate, setInvoiceDate,
    billTaxType, setBillTaxType,
    itemGroupMap,
    editModeData,
  } = usePurchaseCatalogueAndSettings({
    currentUser,
    authLoading,
    dbOperations,
    purchaseSettings,
    loadingPurchaseSettings,
    purchaseIdToEdit,
    navigate,
    setItems,
  });

  const {
    cartListRef,
    selectedCategory, setSelectedCategory,
    gridSearchQuery, setGridSearchQuery,
    setCartSearchQuery,
    sortOrder, setSortOrder,
    duplicateItemPrompt, setDuplicateItemPrompt,
    selectedItemForEdit,
    isItemDrawerOpen,
    showClearCartConfirm, setShowClearCartConfirm,
    cartItemsAdapter,
    categories,
    sortedGridItems,
    addItemToCart,
    handleQuickAddItem,
    handleNewItemFieldChange,
    applyNewItemDetails,
    attachLineToItem,
    handlePriceChange,
    handleDiscountChange,
    handleDiscount2Change,
    handlePriceBlur,
    handleQuantityChange,
    handleQtyUnitChange,
    handleDeleteItem,
    handleClearCart,
    handleConfirmClearCart,
    handleItemSelected,
    handleIncreaseExistingQuantity,
    handleAddAsNewLine,
    handleOpenEditDrawer,
    handleCloseEditDrawer,
    handleSaveSuccess,
  } = usePurchaseCart({
    isEditMode,
    purchaseSettings,
    items,
    setItems,
    availableItems,
    setAvailableItems,
    setModal,
    companyId: currentUser?.companyId, // 👈 ADD
  });

  // --- QUICK-ADD (item not in the catalogue yet; created when the purchase is saved) ---
  // List view: typed in the search box, details filled in the cart row.
  // Card view / summary panel: details filled in QuickItemSheet (bottom sheet on phone).
  const [quickSheet, setQuickSheet] = useState<{ mode: 'create'; name: string } | { mode: 'edit'; lineId: string } | null>(null);
    const [focusLineId, setFocusLineId] = useState<string | null>(null);
  // Scanned barcode that was not found: prefilled in the new-item sheet
  const [pendingBarcode, setPendingBarcode] = useState('');
  const catalogueNameSet = useMemo(() => new Set(availableItems.map(a => normalizeItemName(a.name))), [availableItems]);
  const isCatalogueName = (name: string) => catalogueNameSet.has(normalizeItemName(name));
  const gridQuickAddName = gridSearchQuery.trim();
  const canGridQuickAdd = !!gridQuickAddName && !isCatalogueName(gridQuickAddName);

  const handleListQuickAdd = (name: string) => {
    const lineId = handleQuickAddItem(name);
    if (lineId) setFocusLineId(lineId);
  };
  // Barcode ko hook nahi jaanta, isliye yahin line me set karte hain; baaki fields hook ko
  const handleNewItemFieldChangeWithBarcode = (id: string, field: NewItemField, value: string) => {
    if (field === 'barcode' || field === 'unit' || field === 'itemGroupId') {
      setItems(prev => prev.map(l => (l.id === id ? { ...l, [field]: value } : l)));
      return;
    }
    handleNewItemFieldChange(id, field, value);
  };
  const newItemGroupOptions = Object.entries(itemGroupMap || {}).map(([id, name]) => ({ id, name: String(name) }));
  const openGridQuickAdd = () => {
    if (canGridQuickAdd) setQuickSheet({ mode: 'create', name: gridQuickAddName });
  };
  // Card-view search: Enter with no matching item opens the new-item sheet
  const handleGridSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || !canGridQuickAdd || looksLikeBarcode(gridQuickAddName)) return;
    if (sortedGridItems.length > 0) return;
    e.preventDefault();
    openGridQuickAdd();
  };
  const quickSheetLine: PurchaseItem | null | undefined = quickSheet?.mode === 'edit' ? items.find(i => i.id === quickSheet.lineId) : null;
  const handleQuickSheetSubmit = (d: QuickItemDetails) => {
    const code = (d.barcode || '').trim();
    const extra = { unit: d.unit || 'pcs', itemGroupId: d.itemGroupId || '' };
    if (quickSheet?.mode === 'edit') {
      applyNewItemDetails(quickSheet.lineId, d);
      const lineId = quickSheet.lineId;
      setItems(prev => prev.map(l => (l.id === lineId ? { ...l, barcode: code, ...extra } : l)));
      setModal({ message: `"${d.name}" details saved. It will be added to inventory when you record this purchase.`, type: State.SUCCESS });
      setTimeout(() => setModal(null), 2500);
    } else {
      const lineId = handleQuickAddItem(d.name, d);
      if (lineId) setItems(prev => prev.map(l => (l.id === lineId ? { ...l, ...(code ? { barcode: code } : {}), ...extra } : l)));
    }
       setPendingBarcode('');
    setQuickSheet(null);
  };
  const renderQuickItemSheet = () => (
    <QuickItemSheet
      isOpen={!!quickSheet && (quickSheet.mode === 'create' || !!quickSheetLine)}
      mode={quickSheet?.mode ?? 'create'}
      initial={quickSheet?.mode === 'edit' && quickSheetLine
        ? {
          name: quickSheetLine.name,
          price: Number(quickSheetLine.purchasePrice) || 0,
          mrp: Number(quickSheetLine.mrp) || 0,
          tax: Number(quickSheetLine.taxRate) || 0,
          extraPrice: Number(quickSheetLine.salesPrice) || 0,
          quantity: Number(quickSheetLine.quantity) || 1,
          barcode: quickSheetLine.barcode || '',
          unit: (quickSheetLine as any).unit || 'pcs',
          itemGroupId: (quickSheetLine as any).itemGroupId || '',
        }
             : { name: quickSheet?.mode === 'create' ? quickSheet.name : '', tax: 0, quantity: 1, barcode: quickSheet?.mode === 'create' ? pendingBarcode : '', unit: 'pcs', itemGroupId: '' }}
      groups={newItemGroupOptions}
      priceLabel="Purchase rate"
      extraLabel="Sale price"
      isNameTaken={isCatalogueName}
      onSubmit={handleQuickSheetSubmit}
            onClose={() => { setPendingBarcode(''); setQuickSheet(null); }}
    />
  );
  // Card view: "add as new item" tile, first in the grid while searching
  const renderGridQuickAddTile = () => canGridQuickAdd && !isTutorialActive ? (
    <button
      type="button"
      onClick={openGridQuickAdd}
      className="flex flex-col items-center justify-center gap-1.5 min-h-[120px] p-3 rounded-sm border-2 border-dashed border-[#155dfc] bg-white text-[#155dfc] hover:bg-[#e6eeff] transition-colors text-center"
    >
      <FiPlus size={22} />
      <span className="text-[13px] font-semibold leading-4 break-words [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:2] overflow-hidden">Add "{gridQuickAddName}"</span>
      <span className="text-[11px] text-[#45556c] leading-4">New item · set rate</span>
    </button>
  ) : null;

  // "Create purchase" from the Restock report: add the picked items with their
  // order quantities once the catalogue is loaded, then drop the navigation
  // state so a refresh doesn't add them again.
  // Item tile long-press (touch) → opens edit drawer
  const tileHoldTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const tileHoldFired = useRef(false);

  const restockHandled = useRef(false);
  useEffect(() => {
    const restockItems = (location.state as { restockItems?: { id: string; quantity: number }[] } | null)?.restockItems;
    if (restockHandled.current || isEditMode || !restockItems?.length || availableItems.length === 0) return;
    restockHandled.current = true;

    const startedAt = Date.now();
    const quantities = new Map(restockItems.map((r) => [r.id, Math.max(1, Math.round(r.quantity))]));
    restockItems.forEach(({ id }) => {
      const item = availableItems.find((a) => a.id === id);
      if (item) addItemToCart(item);
    });
    // addItemToCart adds each line with quantity 1 — set the order quantity on
    // just the lines added here (existing draft lines keep theirs).
    setItems((prev) =>
      prev.map((line) =>
        line.productId && (line.addedAt ?? 0) >= startedAt && quantities.has(line.productId)
          ? { ...line, quantity: quantities.get(line.productId)! }
          : line,
      ),
    );
    navigate(location.pathname, { replace: true, state: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availableItems, isEditMode]);

  const {
    godowns,
    isGodownAssignOpen, setIsGodownAssignOpen,
    godownAssignments, setGodownAssignments,
    isDrawerOpen, setIsDrawerOpen,
    assignableItemsForGodown,
    handleGodownAssignConfirm,
  } = usePurchaseGodownAssignment({
    currentUser,
    items,
  });

  const {
    fileInputRef, isScanning, scannedData, setScannedData, processFile, clearScannedData,
    pendingImage, scanPendingImage, cancelPendingImage,
    scanResolutions,
    showScannerModal, setShowScannerModal,
    isScannerOpen, setIsScannerOpen,
    handleApplySmartScan,
    handleBarcodeScanned,
  } = usePurchaseSmartScan({
    availableItems,
    items,
    setItems,
    addItemToCart,
        setModal,
    companyId: currentUser?.companyId,
    onUnknownBarcode: (barcode: string) => {
      setPendingBarcode(barcode);
      setQuickSheet({ mode: 'create', name: '' });
    },
  });
  const scanLinkedCount = scanResolutions.filter(r => r.linked).length;

  // NEW row's name box → picked an existing item: link the line to it instead of creating one.
  // A scanned bill name is remembered, so the next bill links it on its own.
  const handleAttachNewItem = (lineId: string, picked: Item) => {
    const line = items.find(i => i.id === lineId);
    attachLineToItem(lineId, picked);
    if (line?.scannedName) rememberScanAliases(currentUser?.companyId, [{ billName: line.scannedName, itemId: picked.id }]);
    setModal({ message: `Linked to "${picked.name}"`, type: State.SUCCESS });
    setTimeout(() => setModal(null), 1200);
  };

  // NEW: for unlinked scanned items — opens the ItemAdd form as a popup instead of the edit drawer
  const [showAddItemModal, setShowAddItemModal] = useState(false);
  const [unlinkedPrefill, setUnlinkedPrefill] = useState<{
    name?: string; mrp?: number; purchasePrice?: number; purchasediscount?: number; tax?: number; barcode?: string; unit?: string;
  } | null>(null);
  const [unlinkedCartItemId, setUnlinkedCartItemId] = useState<string | null>(null);

  // Link an unlinked (Not in DB) cart row to an existing inventory item
  const [linkTargetId, setLinkTargetId] = useState<string | null>(null);
  const [linkSearch, setLinkSearch] = useState('');
  const [linkPicked, setLinkPicked] = useState<Item | null>(null);
  const [linkNameChoice, setLinkNameChoice] = useState<'inventory' | 'supplier'>('inventory');
  const [linkPriceChoice, setLinkPriceChoice] = useState<'bill' | 'inventory'>('bill');
  // Edit clicked on a "Not in DB" row → ask: link to existing or add as new
  const [unlinkedChoiceItem, setUnlinkedChoiceItem] = useState<PurchaseItem | null>(null);

  // Supplier — captured here, passed to the payment drawer as its starting party detailsconst [unlinkedCartItemId, setUnlinkedCartItemId] = useState<string | null>(null);

  // Supplier — captured here, passed to the payment drawer as its starting party details
  const [supplierName, setSupplierName] = useState(prefillParty?.name ?? '');
  const [supplierPhone, setSupplierPhone] = useState(prefillParty?.number ?? '');
  const [showSupplierModal, setShowSupplierModal] = useState(false);
  const [supplierDraft, setSupplierDraft] = useState({ name: '', phone: '' });

  // Supplier popup suggestions (same behaviour as PaymentDrawer, name search only)
  const [supplierSuggestions, setSupplierSuggestions] = useState<SupplierSuggestion[]>([]);
  const [showSupplierSuggestions, setShowSupplierSuggestions] = useState(false);
  const supplierSearchTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const supplierNameWrapRef = useRef<HTMLDivElement>(null);
  const supplierSuggestionsRef = useRef<HTMLDivElement>(null);

  const closeSupplierModal = () => {
    setShowSupplierModal(false);
    setShowSupplierSuggestions(false);
    setSupplierSuggestions([]);
  };

  const openSupplierModal = () => {
    setSupplierDraft({ name: supplierName, phone: supplierPhone });
    setSupplierSuggestions([]);
    setShowSupplierSuggestions(false);
    setShowSupplierModal(true);
  };

  const saveSupplier = () => {
    setSupplierName(supplierDraft.name.trim());
    setSupplierPhone(supplierDraft.phone.trim());
    setPricingSupplier({ name: supplierDraft.name.trim(), number: supplierDraft.phone.trim() });
    closeSupplierModal();
  };
  // Supplier picked at the top or typed in the payment drawer — supplier-wise pricing uses this one
  const [pricingSupplier, setPricingSupplier] = useState({ name: prefillParty?.name ?? '', number: prefillParty?.number ?? '' });
  const handleDrawerPartyInput = (name: string, number: string) =>
    setPricingSupplier(prev => (prev.name === name && prev.number === number ? prev : { name, number }));

  const searchSupplier = async (term: string) => {
    if (!term || term.length < 2 || !currentUser?.companyId) {
      setSupplierSuggestions([]);
      setShowSupplierSuggestions(false);
      return;
    }
    try {
      const hits = await searchParties(currentUser.companyId, 'suppliers', term, 'name');
      const results: SupplierSuggestion[] = hits.map(h => ({
        name: h.name,
        number: h.number,
        debitBalance: h.data.debitBalance,
      }));
      setSupplierSuggestions(results);
      setShowSupplierSuggestions(results.length > 0);
    } catch (err) {
      console.error(err);
    }
  };

  const handleSupplierNameChange = (value: string) => {
    setSupplierDraft(d => ({ ...d, name: value }));
    if (supplierSearchTimeout.current) clearTimeout(supplierSearchTimeout.current);
    supplierSearchTimeout.current = setTimeout(() => searchSupplier(value), 400);
  };

  // One tap: picking a saved supplier sets it (and their pricing) and closes the popup
  const selectSupplierSuggestion = (s: SupplierSuggestion) => {
    const name = (s.name || '').trim();
    const phone = (s.number || '').trim();
    setSupplierDraft({ name, phone });
    setSupplierName(name);
    setSupplierPhone(phone);
    setPricingSupplier({ name, number: phone });
    closeSupplierModal();
  };

  // Outside click pe dropdown band
  useEffect(() => {
    if (!showSupplierSuggestions) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (
        supplierSuggestionsRef.current?.contains(t) ||
        supplierNameWrapRef.current?.contains(t)
      ) return;
      setShowSupplierSuggestions(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [showSupplierSuggestions]);

  // "+ New item" — create a product without leaving the purchase
  const handleOpenNewItem = () => {
    setUnlinkedPrefill(null);
    setUnlinkedCartItemId(null);
    setShowAddItemModal(true);
  };
  const handleAddOrPickTier = (item: Item) => {
    if (hasMultiplePricing(item)) {
      setTierPickerItem(item);
    } else {
      addItemToCart(item);
    }
  };

  const handleItemSelectedWrapper = (item: Item | null) => {
    if (item && hasMultiplePricing(item)) {
      setTierPickerItem(item);
      return;
    }
    handleItemSelected(item);
  };
  const handleAddUnlinkedItemToInventory = (cartItem: PurchaseItem) => {
    const cleanName = cartItem.name.replace(/^⚠️\s*/, '').replace(/\s*\(Not in DB\)\s*$/, '');
    setUnlinkedPrefill({
      name: cleanName,
      mrp: cartItem.mrp,
      purchasePrice: Number(cartItem.purchasePrice) || 0,
      purchasediscount: cartItem.purchasediscount || 0,
      tax: cartItem.taxRate || 0,
      barcode: cartItem.barcode || '',
      unit: normalizeUnit(cartItem.unit),
    });
    setUnlinkedCartItemId(cartItem.id);
    setShowAddItemModal(true);
  };

  const handleUnlinkedItemCreated = (createdItem: any) => {
    // 1. Add to master inventory list so it shows up in the grid/search immediately
    setAvailableItems(prev => [...prev, createdItem as Item]);

    // 2. Re-link the cart's unlinked row to this real product
    setItems(prev => prev.map(ci => {
      if (ci.id !== unlinkedCartItemId) return ci;
      return {
        ...ci,
        name: createdItem.name,
        productId: createdItem.id,
        barcode: createdItem.barcode || ci.barcode,
        taxRate: createdItem.tax ?? ci.taxRate,
        stock: createdItem.stock || 0,
      };
    }));

    // Created from the "+ New item" button (not from a flagged cart row): put it straight into the cart
    if (!unlinkedCartItemId) addItemToCart(createdItem as Item);

    setShowAddItemModal(false);
    setUnlinkedPrefill(null);
    setUnlinkedCartItemId(null);
    setModal({
      message: unlinkedCartItemId
        ? `"${createdItem.name}" added to inventory and linked!`
        : `"${createdItem.name}" added to inventory and to this purchase!`,
      type: State.SUCCESS,
    });
    setTimeout(() => setModal(null), 1500);
  };

  const handleCloseUnlinkedModal = () => {
    setShowAddItemModal(false);
    setUnlinkedPrefill(null);
    setUnlinkedCartItemId(null);
  };

  // ── Link unlinked cart row → existing inventory item ──
  const stripUnlinkedFlag = (name: string) =>
    name.replace(/^⚠️\s*/, '').replace(/\s*\(Not in DB\)\s*$/, '');

  const handleOpenLinkModal = (cartItem: PurchaseItem) => {
    setLinkTargetId(cartItem.id);
    setLinkSearch('');
    setLinkPicked(null);
    setLinkNameChoice('inventory'); // default
    setLinkPriceChoice('bill');     // default
  };

  // Bill's net rate vs inventory's expected cost. Returns null when it looks fine.
  const LINK_MISMATCH_THRESHOLD = 30; // percent
  const getLinkMismatch = (cartItem: PurchaseItem, inv: Item) => {
    const i = inv as any;
    const billNet = Number(cartItem.purchasePrice) || 0;
    const invMrp = Number(i.mrp) || 0;
    const invCost = Number(i.purchasePrice) > 0
      ? Number(i.purchasePrice)
      : invMrp * (1 - (Number(i.purchasediscount) || 0) / 100);
    if (billNet <= 0 || invCost <= 0) return null;
    const diffPct = Math.abs(billNet - invCost) / invCost * 100;
    if (diffPct <= LINK_MISMATCH_THRESHOLD) return null;
    return { billNet, invCost, invMrp, diffPct: Math.round(diffPct) };
  };

  const handleCloseLinkModal = () => {
    setLinkTargetId(null);
    setLinkSearch('');
    setLinkPicked(null);
  };

  const handleConfirmLink = () => {
    if (!linkTargetId || !linkPicked) return;
    const picked = linkPicked as any; // remove `as any` if barcode/tax/stock are typed on Item
    const linkLine = items.find(ci => ci.id === linkTargetId);
    if (linkLine) {
      rememberScanAliases(currentUser?.companyId, [{ billName: linkLine.scannedName || stripUnlinkedFlag(linkLine.name), itemId: picked.id }]);
    }

    setItems(prev => prev.map(ci => {
      if (ci.id !== linkTargetId) return ci;

      const invMrp = Number(picked.mrp) || 0;
      const invPurchasePrice = Number(picked.purchasePrice) || 0;

      let newMrp: number;
      let newNet: number;
      let newDiscount: number;
      let newDiscount2 = ci.purchasediscount2 ?? 0;

      if (linkPriceChoice === 'inventory') {
        // Same pricing rules as addItemToCart (grid add)
        const invDisc = Number(picked.purchasediscount) || 0;
        const globalDisc = purchaseSettings?.defaultDiscount ?? 0;
        const salesBase = Number(picked.salesPrice) || 0;
        newMrp = invMrp;
        if (invPurchasePrice > 0) {
          newNet = invPurchasePrice;
          newDiscount = invMrp > 0 ? ((invMrp - invPurchasePrice) / invMrp) * 100 : 0;
        } else if (invMrp > 0) {
          const d = invDisc > 0 ? invDisc : globalDisc;
          newDiscount = d;
          newNet = invMrp * (1 - d / 100);
        } else {
          const d = invDisc > 0 ? invDisc : globalDisc;
          newDiscount = d;
          newNet = salesBase * (1 - d / 100);
        }
        newNet = parseFloat(newNet.toFixed(2));
        newDiscount = parseFloat(newDiscount.toFixed(2));
        newDiscount2 = 0;
      } else {
        // Bill's net rate stays (real cost). MRP from inventory, discount % re-derived.
        newNet = Number(ci.purchasePrice) || 0;
        newMrp = invMrp > 0 ? invMrp : (Number(ci.mrp) || 0);
        newDiscount = newMrp > 0
          ? Math.max(0, parseFloat((((newMrp - newNet) / newMrp) * 100).toFixed(2)))
          : 0;
      }

      return {
        ...ci,
        isNewItem: false,
        scanSuggestionId: undefined,
        // "(Not in DB)" flag always goes away, so hasUnlinkedItems becomes false
        name: linkNameChoice === 'inventory' ? picked.name : stripUnlinkedFlag(ci.name),
        productId: picked.id,
        barcode: picked.barcode || ci.barcode,
        taxRate: picked.tax ?? picked.taxRate ?? ci.taxRate,
        stock: picked.stock ?? picked.Stock ?? 0,
        unit: picked.unit || ci.unit,
        mrp: newMrp,
        purchasePrice: newNet,
        originalPurchasePrice: invPurchasePrice || ci.originalPurchasePrice,
        discount: newDiscount,
        purchasediscount: newDiscount,
        purchasediscount2: newDiscount2,
        // quantity stays as scanned
      };
    }));

    handleCloseLinkModal();
    setModal({ message: `Linked to "${picked.name}"`, type: State.SUCCESS });
    setTimeout(() => setModal(null), 1500);
  };
  // Sample lines while the tutorial runs, real cart otherwise (same idea as Home's displayData)
  const displayItems = isTutorialActive ? SAMPLE_PURCHASE_ITEMS : items;
  const {
    subtotal,
    taxableAmount,
    taxAmount,
    roundingOffAmount,
    finalAmount,
    totalDiscount,
    totalQuantity,
    totalMrp
  } = useMemo(
    () => calculatePurchaseTotals(displayItems, purchaseSettings, billTaxType),
    [displayItems, purchaseSettings, billTaxType]
  );

  // Card view: optionally pull items that are already in the bill to the top.
  // Array.prototype.filter keeps order, so both groups keep the A-Z / price sort the user chose.
  const selectedOnTop =
    purchaseSettings?.purchaseViewType === 'card' && !!purchaseSettings?.cardSelectedOnTop;
  const gridItemsToShow = useMemo(() => {
    if (isTutorialActive) return SAMPLE_GRID_ITEMS;
    if (!selectedOnTop) return sortedGridItems;
    const inCart = new Set(items.map((l) => l.productId).filter(Boolean));
    const picked = sortedGridItems.filter((it) => inCart.has(it.id));
    const rest = sortedGridItems.filter((it) => !inCart.has(it.id));
    return [...picked, ...rest];
  }, [sortedGridItems, items, selectedOnTop, isTutorialActive]);

  // Card view: a new category should always start from the top of the grid
  const gridScrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    gridScrollRef.current?.scrollTo({ top: 0 });
  }, [selectedCategory]);

  // ── Supplier rate-change alert ──
  // Flags only: a line's rate changes when the user taps "Use ₹x"; "Keep" accepts the new rate.
  const rateAlertEnabled = purchaseSettings?.enablePriceChangeAlert ?? true;
  const rateAlert = useSupplierPriceAlert({
    enabled: rateAlertEnabled,
    companyId: currentUser?.companyId,
    supplierName: editModeData ? (editModeData.partyName || '') : supplierName,
    supplierPhone: editModeData ? (editModeData.partyNumber || '') : supplierPhone,
    items,
    setItems,
    billTaxType,
    editingPurchaseId: purchaseIdToEdit ?? null,
  });
  const [showRateConfirm, setShowRateConfirm] = useState(false);

  // ── Supplier-wise fixed discount (Busy-style party pricing) ──
  // Applied automatically when the supplier has a rule: % off MRP for MRP items, the supplier's
  // fixed rate for items without MRP. Undo in the banner puts the normal rates back.
  const supplierPricingEnabled = !!purchaseSettings?.enableSupplierPricing;
  const supplierPricing = useSupplierPricing({
    enabled: supplierPricingEnabled,
    auto: !isEditMode,
    companyId: currentUser?.companyId,
    supplierName: editModeData ? (editModeData.partyName || '') : pricingSupplier.name,
    supplierPhone: editModeData ? (editModeData.partyNumber || '') : pricingSupplier.number,
    items,
    setItems,
    roundingOff: purchaseSettings?.roundingOff ?? true,
    canOverride: hasPermission(Permissions.OverrideCustomerDiscount),
    availableItems,
  });
  /** All flags for a cart line (supplier price + rate change) and its lock. */
  const decoratePurchaseLine = (l: PurchaseItem): { priceFlag: PriceFlagData[]; lockPricing: boolean } => {
    const sp = supplierPricing.decorate(l);
    const rate = rateAlertEnabled ? rateAlert.decorate(l) : null;
    return { priceFlag: [sp.priceFlag, rate].filter((f): f is PriceFlagData => !!f), lockPricing: sp.lockPricing };
  };

  const {
    savedPurchaseData, setSavedPurchaseData,
    printingPdf, sharingPdf,
    handlePrintAction, handleSharePdf,
  } = usePurchaseCommunication({ currentUser, purchaseSettings, setModal });

  const {
    showPrintQrModal,
    handleProceedToPayment,
    handleSavePurchase,
    handleNavigateToQrPage,
    handleCloseQrModal,
  } = usePurchasePayment({
    currentUser,
    purchaseSettings,
    navigate,
    items,
    setItems,
    availableItems,
    setAvailableItems,
    invoiceNumber,
    setInvoiceNumber,
    isInvoiceNumberManuallyEdited,
    invoiceDate,
    billTaxType,
    editModeData,
    purchaseIdToEdit,
    subtotal,
    taxableAmount,
    taxAmount,
    roundingOffAmount,
    finalAmount,
    totalDiscount,
    setModal,
    godowns,
    setIsGodownAssignOpen,
    setIsDrawerOpen,
    godownAssignments,
    setGodownAssignments,
    rateAudit: rateAlertEnabled ? { supplierId: rateAlert.supplierId, forLine: rateAlert.auditFor } : undefined,
    setSavedPurchaseData,
  });
  // ---------- Tutorial ----------
  const nextStep = useCallback((n: number) => {
    setTutorialStep(n <= TOTAL_STEPS ? n : 0);
  }, []);
  const skipTutorial = useCallback(() => {
    completeTutorial(currentUser, TUTORIAL_KEY, setTutorialStep);
  }, [currentUser]);
  const finishTutorial = skipTutorial;

  useTutorial(currentUser, setTutorialStep, TUTORIAL_KEY);

  const tour = { currentStep: activeStep, onSkip: skipTutorial };
  if (pageIsLoading) return (
    <div className="flex items-center justify-center h-screen bg-[#eef2ff] text-[#45556c]">
      <Spinner /> <p className="ml-2">Loading...</p>
    </div>
  );
  if (error) return (
    <div className="flex flex-col items-center justify-center h-screen bg-[#eef2ff] px-4">
      <div className={`${CARD} p-6 max-w-sm w-full text-center`}>
        <div className="mx-auto mb-3 w-10 h-10 rounded-sm flex items-center justify-center bg-[#ffeef0] text-[#d5000c]">
          <FiAlertTriangle size={20} />
        </div>
        <p className="m-0 text-sm text-[#d5000c]">{error}</p>
        <button onClick={() => navigate(-1)} className={`${BTN_PRIMARY} mt-4`}>Go back</button>
      </div>
    </div>
  );

  const showTaxToggle = true; // Always show the manual tax toggle on the UI
  const displayTaxTotal = showTaxToggle && billTaxType !== 'exempt';
  const isCardView = purchaseSettings?.purchaseViewType === 'card';
  const isCardImageView = isCardView && (showPhotos ?? (purchaseSettings?.cardViewWithPhoto !== false));
  // Filter button par blue dot: Photos/Compact ya sort default se alag ho
  const hasViewChanges =
    isCardImageView !== (purchaseSettings?.cardViewWithPhoto !== false) ||
    sortOrder !== SORT_OPTIONS[0].value;
  // Checks if any item in the current cart has the unlinked warning flag
  const hasUnlinkedItems = items.some(item => item.name.includes('(Not in DB)'));

  // Linked cart lines that have no MRP (flagged under the cart, like the design)
  const missingMrpItems = items.filter(
    i => i.productId && !i.isNewItem && !i.name.includes('(Not in DB)') && !(Number((i as any).mrp) > 0)
  );

  // Before payment: list supplier rates that changed and were not reviewed (never blocks)
  const proceedToPayment = () => {
    if (rateAlertEnabled && rateAlert.unreviewed.length > 0) {
      setShowRateConfirm(true);
      return;
    }
    handleProceedToPayment();
  };
  const rateChangedCount = rateAlert.unreviewed.length;
  const rateSupplierLabel = (editModeData ? editModeData.partyName : supplierName) || 'this supplier';
  // "vs last purchase" summary: amber while changed rates are unreviewed, quiet once checked
  const rateCountsText = [
    rateAlert.counts.up > 0 && `${rateAlert.counts.up} higher`,
    rateAlert.counts.down > 0 && `${rateAlert.counts.down} lower`,
    rateAlert.counts.same > 0 && `${rateAlert.counts.same} same`,
  ].filter(Boolean).join(' · ');
  const rateChangeBanner = (extraCls = '') => {
    if (!rateAlertEnabled || rateAlert.comparisons.size === 0) return null;
    if (rateChangedCount > 0) {
      return (
        <div className={`flex flex-wrap items-start gap-2 p-2.5 rounded-sm text-[13px] leading-[19px] bg-[#fff3dd] text-[#bb4d00] ${extraCls}`} role="status">
          <FiAlertTriangle size={16} className="mt-0.5 flex-shrink-0" aria-hidden />
          <span className="flex-1 min-w-0">
            <b className="font-semibold">vs last purchase from {rateSupplierLabel}: {rateCountsText}.</b>{' '}
            Prices are not changed — check each flagged line.
          </span>
          <button type="button" onClick={rateAlert.keepAll} className="flex-shrink-0 font-semibold underline underline-offset-2 hover:opacity-80">
            Keep all
          </button>
        </div>
      );
    }
    return (
      <div className={`flex items-center gap-2 px-2.5 py-2 rounded-sm text-[13px] leading-[19px] bg-white border border-[#dfe6fb] text-[#45556c] ${extraCls}`} role="status">
        <FiTrendingUp size={15} className="flex-shrink-0 text-[#5b6b86]" aria-hidden />
        <span className="flex-1 min-w-0">
          vs last purchase from {rateSupplierLabel}: <b className="font-semibold text-[#0f172b]">{rateCountsText}</b>
          {rateAlert.counts.up + rateAlert.counts.down > 0 && ' · checked'}
        </span>
      </div>
    );
  };
  const ratePartyNote = rateAlertEnabled && rateAlert.supplierId && rateAlert.comparisons.size > 0
    ? {
      partyId: rateAlert.supplierId,
      message: `Rates were compared with ${rateSupplierLabel}'s last purchase. To compare with another supplier, close this and change the supplier at the top.`,
    }
    : null;
  const renderRateConfirm = () => {
    if (!showRateConfirm) return null;
    const close = () => setShowRateConfirm(false);
    return (
      <div className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-[#020618]/45 sm:p-4" onClick={close}>
        <div className={`${CARD} w-full sm:max-w-md p-5`} onClick={(e) => e.stopPropagation()}>
          <h3 className="m-0 text-lg font-semibold text-[#0f172b]">Rates changed since last purchase</h3>
          <p className="mt-1 mb-3 text-sm text-[#45556c]">
            Compared with the last bill from {rateSupplierLabel}. Nothing has been changed.
          </p>
          <div className="max-h-56 overflow-y-auto border border-[#dfe6fb] rounded-sm divide-y divide-[#dfe6fb]">
            {rateAlert.unreviewed.map(l => {
              const c = rateAlert.comparisons.get(l.id)!;
              return (
                <div key={l.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                  <span className="flex-1 min-w-0 truncate text-[#0f172b]">{l.name}</span>
                  <span className="tabular-nums text-[#5b6b86]">₹{fmtINR(c.lastRate)}</span>
                  <span className="text-[#5b6b86]">→</span>
                  <span className={`tabular-nums font-semibold ${c.direction === 'up' ? 'text-[#d5000c]' : 'text-[#008236]'}`}>
                    ₹{fmtINR(Number(l.purchasePrice) || 0)} ({c.diff > 0 ? '+' : '−'}{Math.abs(c.diffPct)}%)
                  </span>
                </div>
              );
            })}
          </div>
          <div className="flex flex-wrap justify-end gap-2 mt-5">
            <button type="button" className={BTN_GHOST} onClick={close}>Review</button>
            <button type="button" className={BTN_PRIMARY} onClick={() => { close(); handleProceedToPayment(); }}>Continue</button>
          </div>
        </div>
      </div>
    );
  };

  const pageTitle = editModeData ? 'Edit purchase' : (purchaseSettings?.voucherName ?? 'Purchase');
  const actionLabel = isEditMode ? 'Update purchase' : 'Record purchase';
  const disableAction = isTutorialActive || items.length === 0 || hasUnlinkedItems;

  // Shared footer (Components/Footer) — purchase wording passed in as props
  const footerProps = {
    isExpanded: isFooterExpanded,
    onToggleExpand: () => setIsFooterExpanded(!isFooterExpanded),
    totalQuantity,
    subtotal,
    taxAmount,
    finalAmount,
    roundingOffAmount,
    showTaxRow: displayTaxTotal,
    taxLabel: 'GST input credit',
    subtotalLabel: `Items cost (Qty ${totalQuantity})`,
    showNetRow: false,
    extraRows: Number(totalMrp) > 0
      ? [{ label: 'MRP value', value: `₹${Number(totalMrp).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` }]
      : [],
    actionLabel,
    onActionClick: proceedToPayment,
    disableAction,
  };

  const fmtINR = (n: number) =>
    Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  // Tablet (768–1279): same bottom checkout bar as the mobile footer
  const renderTabletCheckoutBar = () => (
    <TutorialStep step={4} {...tour} text="Check the total here, then record the purchase." onNext={finishTutorial} isLast position="top">
      <div className="hidden md:block xl:hidden flex-shrink-0 z-20 bg-[#ffffff] border-t border-[#dfe6fb]">
        {isTabletBreakdownOpen && (
          <div className="px-4 pt-3 space-y-1.5 text-sm">
            <div className="flex justify-between gap-4">
              <span className="text-[#45556c]">Items cost</span>
              <span className="font-medium tabular-nums text-[#0f172b]">₹{fmtINR(subtotal)}</span>
            </div>
            {displayTaxTotal && (
              <div className="flex justify-between gap-4">
                <span className="text-[#45556c]">GST input credit</span>
                <span className="font-medium tabular-nums text-[#155dfc]">+ ₹{fmtINR(taxAmount)}</span>
              </div>
            )}
            {Number(roundingOffAmount) !== 0 && (
              <div className="flex justify-between gap-4">
                <span className="text-[#45556c]">Round off</span>
                <span className="font-medium tabular-nums text-[#0f172b]">₹{fmtINR(roundingOffAmount)}</span>
              </div>
            )}
            {Number(totalMrp) > 0 && (
              <div className="flex justify-between gap-4 border-t border-[#dfe6fb] pt-1.5">
                <span className="text-[#5b6b86]">MRP value</span>
                <span className="tabular-nums text-[#5b6b86]">₹{fmtINR(Number(totalMrp))}</span>
              </div>
            )}
          </div>
        )}
        <div className="flex items-center gap-3 px-4 pt-3 pb-4">
          <button type="button" onClick={() => setIsTabletBreakdownOpen(v => !v)} aria-expanded={isTabletBreakdownOpen}
            className="flex-1 min-w-0 text-left bg-transparent border-0 p-0 cursor-pointer">
            <span className="flex items-center gap-1 text-xs text-[#45556c]">
              <span className="truncate">{totalQuantity} {totalQuantity === 1 ? 'item' : 'items'}</span>
              <FiChevronUp size={14} className={`flex-shrink-0 transition-transform ${isTabletBreakdownOpen ? 'rotate-180' : ''}`} />
            </span>
            <b className="block text-xl leading-[26px] font-semibold tabular-nums text-[#0f172b] truncate">₹{fmtINR(finalAmount)}</b>
          </button>
          <button type="button" onClick={proceedToPayment} disabled={disableAction}
            className={`${BTN_PRIMARY} !h-12 !px-4 !text-[15px]`}>
            {actionLabel}
            <FiChevronRight size={16} />
          </button>
        </div>
      </div>
    </TutorialStep>
  );

  // ── Supplier card (design: supplier first, shown in the summary panel on desktop, on top below xl) ──
  const supplierDisplayName = isTutorialActive
    ? SAMPLE_SUPPLIER.name
    : editModeData ? (editModeData.partyName || '') : supplierName;
  const supplierDisplayPhone = isTutorialActive
    ? SAMPLE_SUPPLIER.phone
    : editModeData ? (editModeData.partyNumber || '') : supplierPhone;

  const renderSupplierCard = () => (
    <TutorialStep step={1} {...tour} text="Add the supplier for this purchase here. You can also add them at payment." onNext={() => nextStep(2)}>
      <div>
        {/* <span className={`block mb-1.5 ${OVERLINE}`}>
        Supplier{purchaseSettings?.requireSupplierName && <span className="text-[#d5000c]"> *</span>}
      </span> */}
        <div className={`${CARD} flex items-center gap-2.5 p-2.5`}>
          <span className="inline-grid place-items-center w-8 h-8 flex-none rounded-sm bg-[#e9faef] text-[#008236]">
            <FiPackage size={18} />
          </span>
          <div className="flex-1 min-w-0">
            {supplierDisplayName ? (
              <>
                <div className="text-sm font-semibold text-[#0f172b] truncate">{supplierDisplayName}</div>
                {supplierDisplayPhone && (
                  <div className="text-xs text-[#5b6b86] truncate">{supplierDisplayPhone}</div>
                )}
              </>
            ) : (
              <>
                <div className="text-sm font-semibold text-[#45556c]">No supplier added</div>
                <div className="text-xs text-[#5b6b86]">Add now, or at payment</div>
              </>
            )}
          </div>
          {!editModeData && (
            <button type="button" onClick={openSupplierModal} className={`${BTN_GHOST} !h-8 !px-3 text-[13px] flex-shrink-0`}>
              {supplierName ? 'Change' : 'Add'}
            </button>
          )}
        </div>
        {supplierPricing.offer && (
          <div
            className={`mt-2 flex items-center gap-2 px-3 py-2 rounded-sm text-[13px] font-medium ${supplierPricing.offer.tone === 'warn'
              ? 'bg-[#fff3dd] text-[#bb4d00]'
              : supplierPricing.offer.tone === 'applied' ? 'bg-[#e9faef] text-[#008236]' : 'bg-[#e6eeff] text-[#155dfc]'}`}
            role="status"
          >
            <span className="flex-1 min-w-0">{supplierPricing.offer.text}</span>
            <button type="button" onClick={supplierPricing.offer.onAction}
              className={`flex-shrink-0 h-8 px-3 rounded-sm text-xs font-semibold ${supplierPricing.offer.tone === 'info' ? 'bg-[#155dfc] text-white hover:bg-[#1447e6]' : 'bg-white border border-current hover:opacity-80'}`}>
              {supplierPricing.offer.actionLabel}
            </button>
          </div>
        )}
      </div>
    </TutorialStep>
  );

  // Desktop (xl+) summary panel — card view also lists the cart lines (like Sales), list view already shows them on the left
  const renderSummaryPanel = (showLines = false) => (
    <aside className="hidden xl:flex xl:w-[360px] flex-shrink-0 flex-col h-full bg-[#ffffff] border-l border-[#dfe6fb] z-10 overflow-hidden">
      {/* Scrollable area: supplier + summary + cart lines + totals breakdown */}
      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-4 p-5">
        {renderSupplierCard()}
        <div className="border-t border-[#dfe6fb]" />
        <div className="flex items-center justify-between">
          <h2 className="m-0 text-base font-semibold text-[#0f172b]">Purchase summary</h2>
          <div className="flex items-center gap-2">
            <span className={BADGE}>{totalQuantity} {totalQuantity === 1 ? 'item' : 'items'}</span>
            {showLines && !isTutorialActive && items.length > 0 && (
              <button type="button" onClick={handleClearCart} className={BTN_CLEAR}><FiTrash2 size={14} /> Clear</button>
            )}
          </div>
        </div>
        {showLines && displayItems.length > 0 && (
          <CartLinesCompact
            items={displayItems}
            getUnitPrice={(i) => Number(i.purchasePrice) || 0}
            onQuantityChange={handleQuantityChange}
            onDelete={handleDeleteItem}
            getPriceFlag={(i) => decoratePurchaseLine(i).priceFlag}
            onEditNewItem={(i) => setQuickSheet({ mode: 'edit', lineId: i.id })}
          />
        )}
        {showLines && rateChangeBanner()}

        {/* Totals breakdown — scrolls with the lines */}
        <div className="border-t border-[#dfe6fb] pt-3 space-y-1.5 text-sm">
          {Number(totalMrp) > 0 && (
            <div className="flex justify-between gap-4">
              <span className="text-[#5b6b86]">MRP value</span>
              <span className="tabular-nums text-[#5b6b86]">₹{fmtINR(Number(totalMrp))}</span>
            </div>
          )}
          <div className="flex justify-between gap-4">
            <span className="text-[#45556c]">Items cost (Qty {totalQuantity})</span>
            <span className="font-medium tabular-nums text-[#0f172b]">₹{fmtINR(subtotal)}</span>
          </div>
          {displayTaxTotal && (
            <div className="flex justify-between gap-4">
              <span className="text-[#155dfc]">GST input credit</span>
              <span className="font-medium tabular-nums text-[#155dfc]">+ ₹{fmtINR(taxAmount)}</span>
            </div>
          )}
          {Number(roundingOffAmount) !== 0 && (
            <div className="flex justify-between gap-4">
              <span className="text-[#45556c]">Round off</span>
              <span className="font-medium tabular-nums text-[#0f172b]">
                {Number(roundingOffAmount) > 0 ? '+' : '−'} ₹{fmtINR(Math.abs(Number(roundingOffAmount)))}
              </span>
            </div>
          )}
          <div className="flex items-center justify-between gap-4 border-t border-[#dfe6fb] pt-3 mt-2">
            <span className="text-sm font-medium text-[#45556c]">Grand total</span>
            <span className="text-2xl font-bold tabular-nums text-[#0f172b]">₹{fmtINR(finalAmount)}</span>
          </div>
          <p className="m-0 pt-1 text-center text-xs text-[#5b6b86]">You choose how it's paid in the next step</p>
        </div>
      </div>

      {/* Sticky: only the Record purchase button */}
      <div className="flex-shrink-0 px-5 pt-3 pb-5 bg-[#ffffff] border-t border-[#dfe6fb] [box-shadow:0_-4px_12px_rgba(21,48,140,0.06)]">
        <TutorialStep step={4} {...tour} text="Check the total here, then record the purchase." onNext={finishTutorial} isLast position="top">
          <div>
            <button
              type="button"
              onClick={proceedToPayment}
              disabled={disableAction}
              className={`${BTN_PRIMARY} w-full !h-12 !text-[15px]`}
            >
              {actionLabel} · ₹{fmtINR(finalAmount)}
            </button>
          </div>
        </TutorialStep>
      </div>
    </aside>
  );

  // ── Header: title + invoice no / date chips + view toggle ─────────────────
  const renderPhotosToggle = () =>
    isCardView ? (
      <div role="group" aria-label="Photos" className={`ml-auto ${SEG_WRAP}`}>
        {([[true, 'Photos'], [false, 'Compact']] as const).map(([val, label]) => (
          <button key={label} type="button" aria-pressed={isCardImageView === val} onClick={() => setShowPhotos(val)} className={segBtnCls(isCardImageView === val)}>
            {label}
          </button>
        ))}
      </div>
    ) : null;

  const renderHeader = () => (
    <header className="flex-shrink-0 bg-[#ffffff] border-b border-[#dfe6fb]">
      {/* MOBILE */}
      <div className="md:hidden">
        {/* Row 1: back + title + supplier */}
        <div className="flex items-center gap-2 h-14 px-2">
          <div className="flex-shrink-0">
            <BackButton />
          </div>
          <h1 className="m-0 flex-1 min-w-0 text-lg font-semibold leading-tight text-[#0f172b]">
            <span className="block truncate">{pageTitle}</span>
            <span className="block text-xs font-normal text-[#5b6b86] truncate">
              {invoiceNumber}{invoiceDate ? ` · ${new Date(`${invoiceDate}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : ''}
            </span>
          </h1>
          {/* Supplier pill — tap = supplier popup */}
          <TutorialStep step={1} {...tour} text="Tap here to add the supplier for this purchase." onNext={() => nextStep(2)}>
            <button
              type="button"
              onClick={openSupplierModal}
              disabled={!!editModeData}
              aria-label="Supplier"
              className="inline-flex items-center gap-1.5 h-9 max-w-[130px] pl-1.5 pr-3 rounded-full bg-[#e9faef] text-[#008236] text-[13px] font-semibold flex-shrink-0"
            >
              <span className="relative w-6 h-6 rounded-full bg-white flex items-center justify-center flex-shrink-0">
                <FiPackage size={14} />
                {!(supplierDisplayName || supplierDisplayPhone) && (
                  <span className="absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-[#008236] text-white flex items-center justify-center">
                    <FiPlus size={9} />
                  </span>
                )}
              </span>
              <span className="truncate">{supplierDisplayName || supplierDisplayPhone || 'Supplier'}</span>
            </button>
          </TutorialStep>
          {/* List view has no second row, so the three dots stay here */}
          {!isCardView && (
            <button type="button" onClick={() => setIsMoreOpen(true)} aria-label="More" className={ICON_BTN_CLS}>
              <FiMoreVertical size={20} />
            </button>
          )}
        </div>

        {/* Row 2 (card view): filter | search + scan | clear cart | three dots */}
        {isCardView && (
          <TutorialStep step={2} {...tour} text="Search for items by name or scan a barcode to add them to this purchase." onNext={() => nextStep(3)} mobileArrowAlign="left">
            <div className="flex items-center gap-2 px-2 pb-3">
              <button
                type="button"
                aria-label="View options"
                onClick={() => setIsFilterOpen(true)}
                className="relative inline-flex items-center justify-center w-10 h-10 flex-shrink-0 rounded-sm border border-[#7a8aa3] bg-white text-[#0f172b]"
              >
                <FiSliders size={18} />
                {hasViewChanges && <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-[#155dfc] ring-2 ring-white" />}
              </button>

              <div className="flex flex-1 min-w-0 items-center h-10 rounded-sm border border-[#7a8aa3] bg-white overflow-hidden transition-all focus-within:border-[#155dfc] focus-within:ring-4 focus-within:ring-[#e6eeff]">
                <FiSearch size={18} className="ml-3 text-[#5b6b86] flex-shrink-0" />
                <input
                  type="text"
                  value={gridSearchQuery}
                  onChange={(e) => setGridSearchQuery(e.target.value)}
                  onKeyDown={handleGridSearchKeyDown}
                  enterKeyHint="search"
                  placeholder="Search item name or barcode"
                  className="flex-1 min-w-0 h-full px-2.5 bg-transparent border-0 outline-none text-[14px] font-medium text-[#0f172b] placeholder:text-[#5b6b86]"
                  autoComplete="off"
                />
                {gridSearchQuery && (
                  <button
                    type="button"
                    onClick={() => setGridSearchQuery('')}
                    aria-label="Clear search"
                    className="p-1 mr-1 rounded-full text-[#5b6b86] hover:text-[#0f172b] hover:bg-[#f5f7ff] flex-shrink-0"
                  >
                    <FiX size={16} />
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Scan item or upload bill"
                  onClick={() => setShowScannerModal(true)}
                  className="h-full w-11 flex-shrink-0 inline-flex items-center justify-center bg-[#155dfc] text-white hover:bg-[#1447e6] transition-colors"
                >
                  <IconScanCircle width={20} height={20} />
                </button>
              </div>

              {items.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearCart}
                  aria-label="Clear cart"
                  className="inline-flex items-center justify-center w-10 h-10 flex-shrink-0 rounded-sm text-[#d5000c] bg-[#ffeef0] hover:bg-[#ffdde1] transition-colors"
                >
                  <FiTrash2 size={18} />
                </button>
              )}

              <button type="button" onClick={() => setIsMoreOpen(true)} aria-label="More" className={ICON_BTN_CLS}>
                <FiMoreVertical size={20} />
              </button>
            </div>
          </TutorialStep>
        )}
      </div>

      {/* DESKTOP / TABLET */}
      <div className="hidden md:flex flex-wrap items-center gap-2 md:gap-3 px-4 py-3 md:px-6 md:py-4">
        <h1 className="m-0 mr-2 text-[22px] leading-[30px] font-semibold text-[#0f172b]">{pageTitle}</h1>
        <label className={META_CHIP}>
          <span className={META_LABEL}>Bill no.</span>
          <input
            type="text"
            value={invoiceNumber}
            onChange={(e) => {
              isInvoiceNumberManuallyEdited.current = true;
              setInvoiceNumber(e.target.value);
            }}
            className={`${META_INPUT} w-24`}
          />
        </label>
        <label className={META_CHIP}>
          <span className={META_LABEL}>Date</span>
          <input
            type="date"
            value={invoiceDate}
            onChange={(e) => setInvoiceDate(e.target.value)}
            className={`${META_INPUT} w-[7.25rem] cursor-pointer`}
          />
        </label>
        {renderPhotosToggle()}
      </div>
    </header>
  );

  // Mobile "More" sheet: inv no / date, sort (card view), clear cart
  const renderMoreSheet = () =>
    !isMoreOpen ? null : (
      <div className="md:hidden fixed inset-0 z-[2000] flex items-end bg-[rgba(2,6,24,0.45)]" onClick={() => setIsMoreOpen(false)}>
        <div className={`w-full bg-[#ffffff] rounded-t-2xl p-4 pb-6 flex flex-col gap-4 ${SHADOW_FLOAT}`} onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center justify-between">
            <h3 className="m-0 text-base font-semibold text-[#0f172b]">More</h3>
            <button type="button" onClick={() => setIsMoreOpen(false)} aria-label="Close" className={ICON_BTN_CLS}><FiX size={18} /></button>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className={`${META_CHIP} min-w-0`}>
              <span className={META_LABEL}>Bill no.</span>
              <input
                type="text"
                value={invoiceNumber}
                onChange={(e) => {
                  isInvoiceNumberManuallyEdited.current = true;
                  setInvoiceNumber(e.target.value);
                }}
                className={`${META_INPUT} w-full`}
              />
            </label>
            <label className={`${META_CHIP} min-w-0`}>
              <span className={META_LABEL}>Date</span>
              <input type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} className={`${META_INPUT} w-full`} />
            </label>
          </div>
          {items.length > 0 && (
            <button type="button" onClick={() => { setIsMoreOpen(false); handleClearCart(); }}
              className="inline-flex items-center justify-center gap-2 h-11 rounded-sm text-sm font-medium text-[#d5000c] bg-[#ffeef0]">
              <FiTrash2 size={16} /> Clear
            </button>
          )}
        </div>
      </div>
    );

  // Phone: filter button sheet — only Photos/Compact + Sort
  const renderFilterSheet = () =>
    !isFilterOpen ? null : (
      <div className="md:hidden fixed inset-0 z-[2000] flex items-end bg-[rgba(2,6,24,0.45)]" onClick={() => setIsFilterOpen(false)}>
        <div className={`w-full bg-[#ffffff] rounded-t-2xl p-4 pb-6 flex flex-col gap-4 ${SHADOW_FLOAT}`} onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center justify-between">
            <h3 className="m-0 text-base font-semibold text-[#0f172b]">View options</h3>
            <button type="button" onClick={() => setIsFilterOpen(false)} aria-label="Close" className={ICON_BTN_CLS}><FiX size={18} /></button>
          </div>

          <div>
            <span className={OVERLINE}>Cards</span>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {([[true, 'Photos'], [false, 'Compact']] as const).map(([val, label]) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => setShowPhotos(val)}
                  className={`h-10 rounded-sm text-[13px] font-medium border transition-colors ${isCardImageView === val ? 'bg-[#e6eeff] border-[#155dfc] text-[#155dfc]' : 'bg-white border-[#7a8aa3] text-[#45556c]'}`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <span className={OVERLINE}>Sort</span>
            <div className="mt-2 grid grid-cols-4 gap-1.5">
              {SORT_OPTIONS.map(opt => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setSortOrder(opt.value)}
                  className={`h-9 rounded-sm text-[13px] font-medium border transition-colors ${sortOrder === opt.value ? 'bg-[#e6eeff] border-[#155dfc] text-[#155dfc]' : 'bg-white border-[#7a8aa3] text-[#45556c]'}`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    );

  // Card-view search + scan (+ New item on desktop)
  const renderGridSearch = () => (
    <div className="flex gap-2 items-center">
      <div className="relative flex-1">
        <FiSearch size={18} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#5b6b86] pointer-events-none" />
        <input
          type="text"
          value={gridSearchQuery}
          onChange={(e) => setGridSearchQuery(e.target.value)}
          onKeyDown={handleGridSearchKeyDown}
          placeholder="Search item name or barcode"
          className={FIELD_CLS}
          autoComplete="off"
        />
        {gridSearchQuery && (
          <button type="button" onClick={() => setGridSearchQuery('')} aria-label="Clear search"
            className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded-full text-[#5b6b86] hover:text-[#0f172b] hover:bg-[#f5f7ff] transition-colors">
            <FiX size={16} />
          </button>
        )}
      </div>
      <button type="button" onClick={() => setShowScannerModal(true)} title="Scan item or upload bill" aria-label="Scan item or upload bill" className={SCAN_BTN_CLS}>
        <IconScanCircle width={20} height={20} />
        <span className="hidden md:inline">Scan</span>
      </button>
      <button type="button" onClick={handleOpenNewItem} title="Create a new item" className={`${BTN_SECONDARY} hidden md:inline-flex !h-[52px]`}>
        <FiPlus size={18} /> New item
      </button>
    </div>
  );

  // Phone only: vertical category rail (same as Sales card view)
  const renderCategoryRail = () => (
    <nav
      aria-label="Categories"
      className="md:hidden w-[88px] flex-shrink-0 overflow-y-auto bg-white border-r border-[#dfe6fb] scrollbar-hide"
    >
      {categories.map((cat) => {
        const label = cat === 'All' ? 'All' : (itemGroupMap[cat] || 'uncategorized');
        const imageUrl = cat === 'All' ? undefined : groupImageMap[cat];
        const active = selectedCategory === cat;
        return (
          <button
            key={cat}
            type="button"
            onClick={() => setSelectedCategory(cat)}
            className={`relative w-full flex flex-col items-center gap-1 px-1 py-3 text-center border-0 cursor-pointer transition-colors ${active ? 'bg-[#e6eeff]' : 'bg-white hover:bg-[#f5f7ff]'}`}
          >
            {active && <span className="absolute left-0 top-0 bottom-0 w-1 rounded-r-full bg-[#155dfc]" />}
            <span className={`w-11 h-11 rounded-sm overflow-hidden flex items-center justify-center text-base font-semibold ${active ? 'bg-white text-[#155dfc]' : 'bg-[#f5f7ff] text-[#45556c]'}`}>
              {imageUrl
                ? <img src={imageUrl} alt="" loading="lazy" className="w-full h-full object-cover" />
                : label.charAt(0).toUpperCase()}
            </span>
            <span className={`text-[11px] leading-[14px] [overflow-wrap:anywhere] line-clamp-2 ${active ? 'font-semibold text-[#155dfc]' : 'font-medium text-[#45556c]'}`}>
              {label}
            </span>
          </button>
        );
      })}
    </nav>
  );

  // ── Shared dialogs ────────────────────────────────────────────────────────
  const renderModal = () =>
    modal && (
      <Modal
        message={modal.message}
        onClose={() => {
          setModal(null);
          setShowClearCartConfirm(false);
        }}
        onConfirm={showClearCartConfirm ? () => {
          handleConfirmClearCart();
          setModal(null);
        } : undefined}
        showConfirmButton={showClearCartConfirm}
        type={modal.type}
      />
    );

  const renderClearCartConfirm = () =>
    showClearCartConfirm && (
      <div className={OVERLAY}>
        <div className={DIALOG}>
          <h3 className="m-0 text-lg font-semibold">Clear cart</h3>
          <p className="mt-2 mb-0 text-sm text-[#45556c]">Are you sure you want to remove all items?</p>
          <div className="flex justify-end gap-3 mt-6">
            <button onClick={() => setShowClearCartConfirm(false)} className={BTN_SECONDARY}>Cancel</button>
            <button onClick={handleConfirmClearCart} className={BTN_DANGER_SOLID}>Clear</button>
          </div>
        </div>
      </div>
    );
  const renderSupplierSuggestions = () => {
    if (!showSupplierSuggestions || supplierSuggestions.length === 0) return null;
    const rect = supplierNameWrapRef.current?.getBoundingClientRect();
    if (!rect) return null;

    return createPortal(
      <div
        ref={supplierSuggestionsRef}
        style={{ position: 'fixed', top: rect.bottom + 4, left: rect.left, width: rect.width, zIndex: 99999 }}
        className="bg-white border border-[#dfe6fb] shadow-[0_10px_28px_rgba(21,48,140,0.14),0_2px_6px_rgba(21,48,140,0.08)] rounded-sm p-1.5 max-h-48 overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {supplierSuggestions.map((s, idx) => (
          <div
            key={idx}
            className="px-2.5 py-2 hover:bg-[#e6eeff] rounded-sm cursor-pointer flex justify-between items-center gap-2"
            onMouseDown={(e) => { e.preventDefault(); selectSupplierSuggestion(s); }}
          >
            <div className="min-w-0">
              <div className="font-semibold text-xs text-[#0f172b] truncate">{s.name}</div>
              <div className="text-[10px] text-[#5b6b86]">{s.number}</div>
            </div>
            {(s.debitBalance ?? 0) > 0 && (
              <span className="text-[11px] font-medium text-[#d5000c] bg-[#ffeef0] px-2 py-0.5 rounded-full whitespace-nowrap">
                Debit: ₹{s.debitBalance}
              </span>
            )}
          </div>
        ))}
      </div>,
      document.body
    );
  };
  // Save ke baad: Sales ke "Bill saved" jaisa popup (Print / Share / Done + barcode)
  const renderSavedModal = () => {
    if (!savedPurchaseData && !showPrintQrModal) return null;

    const inv = savedPurchaseData?.invoiceData;
    const pm = inv?.paymentMethods || {};
    const paid = Object.entries(pm)
      .filter(([k]) => k !== 'due')
      .reduce((s, [, v]) => s + (Number(v) || 0), 0);
    const due = Math.max(Number(pm.due) || 0, 0);
    const total = Number(inv?.totalAmount) || 0;
    const closeAll = () => { setSavedPurchaseData(null); handleCloseQrModal(); };

    return (
      <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[#020618]/60 backdrop-blur-sm p-4">
        <div className={`bg-[#ffffff] border border-[#dfe6fb] rounded-sm ${SHADOW_FLOAT} w-full max-w-sm max-h-[92dvh] overflow-y-auto flex flex-col`}>
          {/* Header: status + bill number */}
          <div className="flex items-center gap-3 px-5 pt-5 pb-4 shrink-0">
            <div className="w-10 h-10 shrink-0 rounded-full bg-[#e9faef] text-[#008236] flex items-center justify-center">
              <FiCheck size={20} strokeWidth={3} />
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="m-0 text-lg font-semibold leading-tight text-[#0f172b]">Purchase saved</h3>
              {savedPurchaseData && (
                <p className="m-0 text-sm text-[#5b6b86] truncate">Bill #{savedPurchaseData.number}</p>
              )}
            </div>
            <button onClick={closeAll} aria-label="Close"
              className="shrink-0 self-start p-1.5 -mr-1.5 rounded-sm text-[#5b6b86] hover:text-[#0f172b] hover:bg-[#f5f7ff] transition-colors">
              <FiX size={20} />
            </button>
          </div>

          {/* Amount summary (supplier ko dena hai, isliye QR nahi) */}
          {savedPurchaseData && (
            <div className="mx-5 shrink-0 rounded-sm border border-[#dfe6fb] bg-[#f5f7ff] p-4 flex flex-col items-center">
              <p className="m-0 text-[11px] font-semibold uppercase tracking-wider text-[#5b6b86]">Purchase total</p>
              <p className="m-0 mt-0.5 text-3xl font-bold leading-tight text-[#0f172b] tabular-nums">₹{fmtINR(total)}</p>
              {inv?.partyName && (
                <p className="m-0 mt-1 text-xs text-[#5b6b86] truncate max-w-full">{inv.partyName}</p>
              )}
              <div className="w-full mt-3 pt-3 border-t border-[#dfe6fb] space-y-1 text-sm">
                <div className="flex justify-between">
                  <span className="text-[#45556c]">Paid</span>
                  <span className="tabular-nums font-medium text-[#0f172b]">₹{fmtINR(paid)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#45556c]">Balance payable</span>
                  <span className={`tabular-nums font-semibold ${due > 0 ? 'text-[#bb4d00]' : 'text-[#008236]'}`}>₹{fmtINR(due)}</span>
                </div>
              </div>
            </div>
          )}

          {/* Actions */}
          <div className="px-5 pt-4 pb-5 flex flex-col gap-2.5 shrink-0">
            {showPrintQrModal && (
              <button type="button"
                onClick={() => { setSavedPurchaseData(null); handleNavigateToQrPage(); }}
                className="w-full h-11 rounded-sm bg-[#ffffff] border border-[#7a8aa3] text-[#0f172b] font-medium hover:bg-[#f5f7ff] transition-colors flex items-center justify-center gap-2">
                <FiMaximize size={16} /> Print barcodes / QR
              </button>
            )}
            <div className={`grid gap-2.5 ${savedPurchaseData ? 'grid-cols-3' : 'grid-cols-1'}`}>
              {savedPurchaseData && (
                <>
                  <button type="button"
                    onClick={() => handlePrintAction(savedPurchaseData.invoiceData)}
                    disabled={printingPdf}
                    className="h-11 rounded-sm bg-[#ffffff] border border-[#7a8aa3] text-[#0f172b] font-medium hover:bg-[#f5f7ff] transition-colors flex items-center justify-center gap-2 disabled:opacity-[.45]">
                    {printingPdf ? <Spinner /> : <><IconPrint /> Print</>}
                  </button>
                  <button type="button"
                    onClick={() => handleSharePdf(savedPurchaseData.invoiceData)}
                    disabled={sharingPdf}
                    className="h-11 rounded-sm bg-[#ffffff] border border-[#7a8aa3] text-[#0f172b] font-medium hover:bg-[#f5f7ff] transition-colors flex items-center justify-center gap-2 disabled:opacity-[.45]">
                    {sharingPdf ? <Spinner /> : <><FiShare2 /> Share</>}
                  </button>
                </>
              )}
              <button type="button" onClick={closeAll}
                className="h-11 rounded-sm bg-[#155dfc] text-white font-medium hover:bg-[#1447e6] transition-colors">
                Done
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  };
  // Drawers / pickers / add-item popup — identical in both views
  const renderCommonOverlays = () => (
    <>
      {renderRateConfirm()}
      {renderSavedModal()}
      <PaymentDrawer
        mode='purchase'
        payingOut
        excludeBillId={purchaseIdToEdit}
        isOpen={isDrawerOpen}
        onClose={() => setIsDrawerOpen(false)}
        subtotal={subtotal}
        totalTax={taxAmount} // Ensure totalTax is passed
        billTotal={finalAmount}
        initialDiscount={editModeData?.manualDiscount}
        initialExpenses={editModeData?.expenses}
        initialNarration={editModeData?.narration}
        initialDueDate={editModeData?.dueDate}
        initialTransportDetails={editModeData?.transportDetails}
        onPaymentComplete={handleSavePurchase}
        isPartyNameEditable={!editModeData}
        initialPartyName={editModeData ? editModeData.partyName : supplierName}
        initialPartyNumber={editModeData ? editModeData.partyNumber : supplierPhone}
        partyPriceNote={ratePartyNote}
        onPartyInput={editModeData ? undefined : handleDrawerPartyInput}
        partyOffer={supplierPricing.offer}
        initialPaymentMethods={editModeData ? editModeData.paymentMethods : undefined}
        totalQuantity={totalQuantity}
        enableCustomerDetails={true}
        enableNarration={purchaseSettings?.enableNarration ?? false}
        enableExtraExpense={purchaseSettings?.enableExtraExpense ?? false}
        enableTransportDetails={purchaseSettings?.enableTransportDetails ?? false}
        requireCustomerName={purchaseSettings?.requireSupplierName}
        requireCustomerMobile={purchaseSettings?.requireSupplierMobile}
        taxMode={billTaxType}
        onTaxModeChange={setBillTaxType}
        isTaxToggleLocked={false}
        totalMrp={totalMrp}
        taxableSubtotal={finalAmount - Number(roundingOffAmount) - taxAmount}
      />

      <PurchaseGodownAssignModal
        isOpen={isGodownAssignOpen}
        items={assignableItemsForGodown}
        godowns={godowns}
        companyId={currentUser?.companyId} // 👈 NEW
        onConfirm={handleGodownAssignConfirm}
        onClose={() => setIsGodownAssignOpen(false)}
      />

      <ItemEditDrawer
        item={selectedItemForEdit}
        isOpen={isItemDrawerOpen}
        onClose={handleCloseEditDrawer}
        onSaveSuccess={handleSaveSuccess}
      />
      {renderQuickItemSheet()}
      <TierPickerModal
        item={tierPickerItem}
        isOpen={!!tierPickerItem}
        onClose={() => setTierPickerItem(null)}
        onSelect={(item, tier) => {
          handleItemSelected(item, tier.id === '__base__' ? undefined : tier);   // 👈 CHANGED
        }}
      />
      {showSupplierModal && (
        <div className={OVERLAY} onClick={closeSupplierModal}>
          <div className={DIALOG} onClick={(e) => e.stopPropagation()}>
            <h3 className="m-0 text-lg font-semibold">Supplier</h3>
            <p className="mt-1 mb-4 text-sm text-[#45556c]">These details are filled in at payment.</p>
            <div className="space-y-4">
              <div ref={supplierNameWrapRef} className="relative">
                <label className={`block mb-1.5 ${OVERLINE}`}>Name</label>
                <input
                  type="text"
                  value={supplierDraft.name}
                  onChange={(e) => handleSupplierNameChange(e.target.value)}
                  onFocus={() => {
                    if (supplierDraft.name.length >= 3) searchSupplier(supplierDraft.name);
                  }}
                  placeholder="Supplier name"
                  className={INPUT}
                  autoComplete="off"
                  autoFocus
                />
              </div>
              <div>
                <label className={`block mb-1.5 ${OVERLINE}`}>Mobile</label>
                <input
                  type="tel"
                  inputMode="tel"
                  value={supplierDraft.phone}
                  onChange={(e) => setSupplierDraft({ ...supplierDraft, phone: e.target.value.replace(/\D/g, '') })}
                  placeholder="9000000000"
                  className={INPUT}
                  autoComplete="off"
                />
              </div>
            </div>
            <div className="flex justify-end gap-3 mt-6">
              <button onClick={closeSupplierModal} className={BTN_SECONDARY}>Cancel</button>
              <button onClick={saveSupplier} className={BTN_PRIMARY}>Save</button>
            </div>
          </div>
          {renderSupplierSuggestions()}
        </div>
      )}
      {unlinkedChoiceItem && (
        <div className={OVERLAY} onClick={() => setUnlinkedChoiceItem(null)}>
          <div className={DIALOG} onClick={(e) => e.stopPropagation()}>
            <h3 className="m-0 text-lg font-semibold">Item not in inventory</h3>
            <p className="mt-1 mb-4 text-sm text-[#45556c]">
              "<b className="text-[#0f172b]">{stripUnlinkedFlag(unlinkedChoiceItem.name)}</b>" from the supplier bill was not found in your inventory.
            </p>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => {
                  const it = unlinkedChoiceItem;
                  setUnlinkedChoiceItem(null);
                  handleOpenLinkModal(it);
                }}
                className={`${BTN_PRIMARY} w-full h-11`}
              >
                Link to existing item
              </button>
              <button
                type="button"
                onClick={() => {
                  const it = unlinkedChoiceItem;
                  setUnlinkedChoiceItem(null);
                  handleAddUnlinkedItemToInventory(it);
                }}
                className={`${BTN_SECONDARY} w-full h-11`}
              >
                Add as new item
              </button>
              <button type="button" onClick={() => setUnlinkedChoiceItem(null)} className={`${BTN_GHOST} w-full h-10 text-[13px]`}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
      {linkTargetId && (() => {
        const target = items.find(i => i.id === linkTargetId);
        const q = linkSearch.trim().toLowerCase();
        const results = q.length >= 1
          ? availableItems.filter(a => a.name?.toLowerCase().includes(q)).slice(0, 8)
          : [];
        const mismatch = target && linkPicked ? getLinkMismatch(target, linkPicked) : null;
        return (
          <div className={OVERLAY} onClick={handleCloseLinkModal}>
            <div className={DIALOG} onClick={(e) => e.stopPropagation()}>
              <h3 className="m-0 text-lg font-semibold">Link to inventory item</h3>
              <p className="mt-1 mb-4 text-sm text-[#45556c]">
                Supplier bill name: <b className="text-[#0f172b]">{target ? stripUnlinkedFlag(target.name) : ''}</b>
              </p>

              {!linkPicked ? (
                <>
                  <input
                    type="text"
                    value={linkSearch}
                    onChange={(e) => setLinkSearch(e.target.value)}
                    placeholder="Search inventory item"
                    className={INPUT}
                    autoComplete="off"
                    autoFocus
                  />
                  <div className="mt-2 max-h-56 overflow-y-auto border border-[#dfe6fb] rounded-sm divide-y divide-[#dfe6fb]">
                    {results.length === 0 ? (
                      <div className="px-3 py-3 text-[13px] text-[#5b6b86]">
                        {q ? 'No matching item in inventory' : 'Type to search your inventory'}
                      </div>
                    ) : results.map(r => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => setLinkPicked(r)}
                        className="w-full text-left px-3 py-2 text-sm text-[#0f172b] hover:bg-[#e6eeff]"
                      >
                        {r.name}
                      </button>
                    ))}
                  </div>
                </>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 p-2.5 rounded-sm bg-[#f5f7ff] border border-[#dfe6fb]">
                    <span className="text-sm font-semibold text-[#0f172b] truncate">{linkPicked.name}</span>
                    <button type="button" onClick={() => setLinkPicked(null)} className={`${BTN_GHOST} !h-7 !px-2 text-[12px]`}>Change</button>
                  </div>
                  <span className={`block mt-3 ${OVERLINE}`}>Which name to show on this bill?</span>
                  {([
                    ['inventory', 'Use inventory name', linkPicked.name],
                    ['supplier', "Keep supplier's name", target ? stripUnlinkedFlag(target.name) : ''],
                  ] as const).map(([val, label, sub]) => (
                    <label key={val} className={`flex items-start gap-2.5 p-2.5 rounded-sm border cursor-pointer ${linkNameChoice === val ? 'border-[#155dfc] bg-[#e6eeff]' : 'border-[#dfe6fb] bg-white'}`}>
                      <input type="radio" name="linkNameChoice" checked={linkNameChoice === val} onChange={() => setLinkNameChoice(val)} className="mt-1" />
                      <span className="min-w-0">
                        <span className="block text-sm font-medium text-[#0f172b]">{label}</span>
                        <span className="block text-xs text-[#5b6b86] truncate">{sub}</span>
                      </span>
                    </label>
                  ))}

                  <span className={`block mt-3 ${OVERLINE}`}>Which pricing to use?</span>
                  {([
                    ['bill', "Keep bill's rate", `Net ₹${fmtINR(Number(target?.purchasePrice) || 0)} from the supplier bill, MRP from inventory`],
                    ['inventory', 'Use inventory pricing', 'MRP, discount and purchase price from inventory'],
                  ] as const).map(([val, label, sub]) => (
                    <label key={val} className={`flex items-start gap-2.5 p-2.5 rounded-sm border cursor-pointer ${linkPriceChoice === val ? 'border-[#155dfc] bg-[#e6eeff]' : 'border-[#dfe6fb] bg-white'}`}>
                      <input type="radio" name="linkPriceChoice" checked={linkPriceChoice === val} onChange={() => setLinkPriceChoice(val)} className="mt-1" />
                      <span className="min-w-0">
                        <span className="block text-sm font-medium text-[#0f172b]">{label}</span>
                        <span className="block text-xs text-[#5b6b86]">{sub}</span>
                      </span>
                    </label>
                  ))}

                  {mismatch && (
                    <div className="flex items-start gap-2 p-2.5 rounded-sm text-[13px] leading-[19px] bg-[#fff3dd] text-[#bb4d00]">
                      <FiAlertTriangle size={16} className="mt-0.5 flex-shrink-0" />
                      <span>
                        <b className="font-semibold">Price looks different.</b>{' '}
                        Bill rate ₹{fmtINR(mismatch.billNet)} vs inventory cost ₹{fmtINR(mismatch.invCost)}
                        {mismatch.invMrp > 0 ? ` (MRP ₹${fmtINR(mismatch.invMrp)})` : ''}, about {mismatch.diffPct}% apart.
                        Are you sure this is the same item?
                      </span>
                    </div>
                  )}
                </div>
              )}

              <div className="flex justify-end gap-3 mt-6">
                <button onClick={handleCloseLinkModal} className={BTN_SECONDARY}>Cancel</button>
                <button onClick={handleConfirmLink} disabled={!linkPicked} className={BTN_PRIMARY}>Link item</button>
              </div>
            </div>
          </div>
        );
      })()}
      {showAddItemModal && (
        <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[rgba(2,6,24,0.45)] px-4">
          <div className={`bg-[#ffffff] rounded-sm ${SHADOW_FLOAT} w-full max-w-2xl h-[90dvh] max-h-[90dvh] flex flex-col overflow-hidden`}>
            <ItemAdd
              isModal
              prefillData={unlinkedPrefill || undefined}
              onItemCreated={handleUnlinkedItemCreated}
              onCancel={handleCloseUnlinkedModal}
            />
          </div>
        </div>
      )}
    </>
  );

  // Smart-scan UI (hidden file input, verify modal, scanning overlay, choose-action modal) — shared by list + card view
  const renderScanOverlays = () => (
    <>
      <input
        type="file"
        accept="image/*,application/pdf"
        ref={fileInputRef}
        onChange={processFile}
        className="hidden"
      />

      {/* CROP PROMPT — shown after an image is picked, before the scan starts */}
      <ImageCropModal
        file={pendingImage}
        onUse={scanPendingImage}
        onCancel={cancelPendingImage}
      />

      {/* SMART SCAN VERIFICATION MODAL */}
      {scannedData && (
        <div className={OVERLAY}>
          <div className={`${DIALOG} sm:!max-w-md`}>
            <h3 className="m-0 mb-4 flex items-center gap-3 text-lg font-semibold">
              <span className="inline-grid place-items-center w-8 h-8 rounded-sm bg-[#e6eeff] text-[#155dfc]">
                <FiFileText size={18} />
              </span>
              Verify extracted items
            </h3>
            <div className="space-y-4">

              <div>
                <label className={`block mb-1.5 ${OVERLINE}`}>Total amount found</label>
                <input
                  type="text"
                  value={scannedData.amount}
                  onChange={(e) => setScannedData({ ...scannedData, amount: e.target.value })}
                  className={INPUT}
                />
              </div>

              {/* --- ITEM LIST PREVIEW --- */}
              {scannedData.items && scannedData.items.length > 0 ? (
                <div className="pt-4 border-t border-[#dfe6fb]">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <label className={OVERLINE}>
                      Items found ({scannedData.items.length})
                    </label>
                    <span className="text-[11px] text-[#45556c]">
                      <b className="font-semibold text-[#008236]">{scanLinkedCount} linked</b>
                      {' · '}
                      <b className="font-semibold text-[#bb4d00]">{scannedData.items.length - scanLinkedCount} new</b>
                    </span>
                  </div>
                  <div className="max-h-64 overflow-y-auto border border-[#dfe6fb] rounded-sm divide-y divide-[#dfe6fb]">
                    {scannedData.items.map((item, idx) => {
                      const res = scanResolutions[idx];
                      return (
                        <div key={item.id ?? idx} className="px-3 py-2 text-xs flex items-center gap-2 bg-[#f5f7ff]">
                          <span className="flex-1 min-w-0">
                            <span className="block font-medium text-[#0f172b] truncate" title={item.name}>{item.name}</span>
                            {res?.linked ? (
                              <span className="block text-[11px] text-[#008236] truncate" title={res.linked.name}>
                                <FiCheckCircle size={11} className="inline -mt-px mr-1" aria-hidden />
                                {res.linkedBy === 'learned' ? 'Linked (remembered)' : 'Linked'}: {res.linked.name}
                              </span>
                            ) : (
                              <span className="block text-[11px] text-[#bb4d00] truncate">
                                New item{res?.suggestion ? ` · looks like ${res.suggestion.name}` : ''}
                              </span>
                            )}
                          </span>
                          <span className="text-[#45556c] flex-shrink-0 text-right tabular-nums">
                            {item.quantity} {item.unit}
                          </span>
                          <span className="text-[#155dfc] font-semibold flex-shrink-0 w-16 text-right tabular-nums">
                            ₹{fmtINR(item.purchasePrice * (1 - (item.discountPercentage || 0) / 100))}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                  <p className="mt-1.5 mb-0 text-[11px] text-[#5b6b86]">
                    New items come in as NEW rows. Rename them, or type in the name box to link an existing item.
                  </p>
                </div>
              ) : (
                <div className="flex items-start gap-2 p-2.5 rounded-sm text-[13px] leading-[19px] bg-[#fff3dd] text-[#bb4d00]">
                  <FiAlertTriangle size={16} className="mt-0.5 flex-shrink-0" />
                  <span>No items could be automatically extracted from this format.</span>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-3 mt-6">
              <button onClick={clearScannedData} className={BTN_SECONDARY}>Cancel</button>
              <button onClick={handleApplySmartScan} className={BTN_PRIMARY}>Apply items to bill</button>
            </div>
          </div>
        </div>
      )}

      {/* FULL SCREEN LOADING OVERLAY */}
      {isScanning && (
        <div className="fixed inset-0 z-[60] flex flex-col items-center justify-center backdrop-blur-sm bg-[#ffffff]/80">
          {/* Animated Spinner */}
          <div className="w-12 h-12 border-4 border-[#dfe6fb] border-t-[#155dfc] rounded-full animate-spin mb-4"></div>

          <h3 className="m-0 text-lg font-semibold text-[#0f172b] animate-pulse">
            Analyzing document...
          </h3>
          <p className="text-sm text-[#45556c] mt-2 mb-0">
            Extracting items, prices, and discounts
          </p>

          {/* Sellar AI Badge */}
          <div className="mt-6 flex items-center gap-2 px-3 py-1.5 rounded-full bg-[#e6eeff] border border-[#dfe6fb]">
            {/* Glowing Dot */}
            <div className="relative flex h-2 w-2">
              <div className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#155dfc] opacity-75"></div>
              <div className="relative inline-flex rounded-full h-2 w-2 bg-[#155dfc]"></div>
            </div>

            <span className="text-[10px] uppercase font-semibold tracking-wider text-[#155dfc]">
              Sellar AI
            </span>
          </div>
        </div>
      )}

      {/* CAMERA SELECTION MODAL */}
      {showScannerModal && (
        <div className={OVERLAY} onClick={() => setShowScannerModal(false)}>
          <div className={DIALOG} onClick={(e) => e.stopPropagation()}>
            <h3 className="m-0 mb-4 text-lg font-semibold text-center">
              Choose action
            </h3>

            <div className="grid grid-cols-2 gap-3">
              {/* OPTION 1: SCAN ITEM BARCODE */}
              <button
                onClick={() => {
                  setShowScannerModal(false);
                  setIsScannerOpen(true);
                }}
                className="flex flex-col items-center justify-center gap-3 p-5 rounded-sm border border-[#dfe6fb] bg-[#ffffff] hover:border-[#155dfc] hover:bg-[#e6eeff] transition-colors"
              >
                <span className="inline-grid place-items-center w-10 h-10 rounded-sm bg-[#e6eeff] text-[#155dfc]">
                  <FiMaximize size={20} />
                </span>
                <span className="text-sm font-medium text-[#0f172b]">
                  Scan item
                </span>
              </button>

              {/* OPTION 2: UPLOAD SMART BILL */}
              <button
                onClick={() => {
                  setShowScannerModal(false);
                  fileInputRef.current?.click();
                }}
                className="flex flex-col items-center justify-center gap-3 p-5 rounded-sm border border-[#dfe6fb] bg-[#ffffff] hover:border-[#155dfc] hover:bg-[#e6eeff] transition-colors"
              >
                <span className="inline-grid place-items-center w-10 h-10 rounded-sm bg-[#e9faef] text-[#008236]">
                  <FiFileText size={20} />
                </span>
                <span className="text-sm font-medium text-[#0f172b]">
                  Upload bill
                </span>
              </button>
            </div>

            <div className="mt-5 flex justify-center">
              <button
                onClick={() => setShowScannerModal(false)}
                className={`${BTN_GHOST} h-9 text-[13px]`}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );

  // Card view: bill-scanned lines that aren't in inventory yet — pinned on top so they're easy to finish
  const pendingBillLines = items.filter(i => i.isNewItem || i.name.includes('(Not in DB)'));
  const renderPendingNewTiles = () => {
    if (isTutorialActive || pendingBillLines.length === 0) return null;
    return (
      <>
        <div className="col-span-full flex flex-wrap items-center gap-x-2 gap-y-0.5 px-1 pt-1">
          <FiAlertTriangle size={14} className="text-[#bb4d00]" aria-hidden />
          <span className={OVERLINE}>Not in inventory · {pendingBillLines.length}</span>
          <span className="text-[11px] text-[#5b6b86]">Link to an existing item, or edit — new items are added when the bill is saved</span>
        </div>
        {pendingBillLines.map(line => {
          const suggested = line.scanSuggestionId
            ? availableItems.find(a => a.id === line.scanSuggestionId)
            : undefined;
          const onLink = () => (suggested ? handleAttachNewItem(line.id, suggested) : handleOpenLinkModal(line));
          const onEdit = () => (line.isNewItem
            ? setQuickSheet({ mode: 'edit', lineId: line.id })
            : setUnlinkedChoiceItem(line));
          return (
            <div
              key={line.id}
              className="flex flex-col gap-1.5 min-h-[100px] p-2 rounded-sm border-2 border-dashed border-[#bb4d00] bg-[#fff3dd] text-left"
            >
              <span className="text-[12px] leading-4 font-semibold text-[#0f172b] break-words [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:2] overflow-hidden">
                {stripUnlinkedFlag(line.name)}
              </span>
              {suggested && (
                <span className="text-[11px] leading-[14px] text-[#45556c] truncate" title={suggested.name}>
                  Looks like {suggested.name}
                </span>
              )}
              <span className="flex items-center justify-between gap-1 text-[11px] font-semibold text-[#bb4d00]">
                <span>NEW · Qty {line.quantity}</span>
                <span className="tabular-nums">₹{(Number(line.purchasePrice) || 0).toLocaleString('en-IN')}</span>
              </span>
              <span className="flex gap-1.5 mt-auto">
                <button
                  type="button"
                  onClick={onLink}
                  className="flex-1 h-8 rounded-sm bg-[#155dfc] text-white text-xs font-semibold hover:bg-[#1447e6] transition-colors"
                >
                  Link
                </button>
                <button
                  type="button"
                  onClick={onEdit}
                  className="flex-1 h-8 rounded-sm bg-white border border-[#bb4d00] text-[#bb4d00] text-xs font-semibold hover:opacity-80 transition-colors"
                >
                  Edit
                </button>
              </span>
            </div>
          );
        })}
        <div className="col-span-full border-t border-[#dfe6fb]" />
      </>
    );
  };

  // --- CARD VIEW RENDER (GRID) ---
  if (isCardView) {
    return (
      <div className="flex flex-col h-full bg-[#eef2ff] w-full overflow-hidden pb-0">
        {renderScanOverlays()}
        {renderModal()}
        {renderClearCartConfirm()}

        <BarcodeScanner continuous isOpen={isScannerOpen} onClose={() => setIsScannerOpen(false)} onScanSuccess={handleBarcodeScanned} />
        {renderHeader()}
        {renderMoreSheet()}
        {renderFilterSheet()}

        <div className="flex-1 flex flex-col xl:flex-row overflow-hidden">
          <div className="flex flex-col w-full xl:flex-1 h-full relative min-w-0 overflow-hidden">
            <div className="flex-shrink-0 bg-[#ffffff] border-b border-[#dfe6fb]">

              {/* Supplier — phone par header pill mein hai; tablet (md–xl) par yahan, desktop par summary panel mein */}
              <div className="hidden md:block xl:hidden px-5 pt-4">{renderSupplierCard()}</div>

              {/* Desktop / tablet: pehle jaisa */}
              <TutorialStep step={2} {...tour} text="Search for items by name or scan a barcode to add them to this purchase." onNext={() => nextStep(3)}>
                <div className="hidden md:block px-5 pt-4">{renderGridSearch()}</div>
              </TutorialStep>
              <div className="hidden md:flex items-center gap-2 px-5 py-3 min-h-[58px] flex-shrink-0">
                <ScrollChipRow>
                  {categories.map((cat) => (
                    <button key={cat} type="button" onClick={() => setSelectedCategory(cat)} className={chipCls(selectedCategory === cat)}>
                      {cat === 'All' ? 'All' : itemGroupMap[cat] || 'uncategorized'}
                    </button>
                  ))}
                </ScrollChipRow>
              </div>

              {/* (phone toolbar removed: search/filter/clear/more are in the header, categories are in the rail) */}

              {/* Items count + sort + Clear — tablet/desktop only (phone par sab filter sheet mein hai) */}
              <div className="hidden md:flex items-center gap-2 px-5 pb-3">
                <span className={OVERLINE}>Items · {sortedGridItems.length}</span>
                <span className="flex-1" />
                <select
                  value={sortOrder}
                  onChange={(e) => setSortOrder(e.target.value as typeof sortOrder)}
                  aria-label="Sort"
                  className="h-8 px-2 bg-white border border-[#7a8aa3] rounded-sm text-xs font-medium text-[#0f172b] outline-none focus:border-[#155dfc] focus:ring-4 focus:ring-[#e6eeff]"
                >
                  {SORT_OPTIONS.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                </select>
                {/* Tablet only — no summary panel here, so Clear lives in the toolbar */}
                {items.length > 0 && (
                  <button type="button" onClick={handleClearCart} className={`${BTN_CLEAR} xl:hidden`}>
                    <FiTrash2 size={14} /> Clear
                  </button>
                )}
              </div>
            </div>
            {/* Rail (left, phone) + card grid (right) */}
            <div className="flex-1 flex min-h-0 overflow-hidden">
              {renderCategoryRail()}

              <TutorialStep step={3} {...tour} text="Tap an item to add it. Tap again to increase the quantity, or use − to reduce it." onNext={() => nextStep(4)} mobileArrowAlign="left">
                <div ref={gridScrollRef} className="flex-1 min-w-0 overflow-y-auto grid grid-cols-2 md:grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] auto-rows-max content-start items-start gap-2 bg-[#eef2ff] px-2 pt-2.5 pb-6 md:px-3">
                  {renderPendingNewTiles()}
                  {renderGridQuickAddTile()}
                  {!isTutorialActive && sortedGridItems.length === 0 ? (
                    <div className="col-span-full text-center text-gray-500 mt-10 py-10 bg-white rounded-sm">
                      {gridSearchQuery ? (
                        <>
                          <p className="text-lg">No items found for "<span className="font-semibold">{gridSearchQuery}</span>"</p>
                          <p className="text-sm mt-2">{canGridQuickAdd ? 'Tap the tile above to add it as a new item' : 'Try searching with different keywords or scan barcode'}</p>
                        </>
                      ) : (
                        <>
                          <p className="text-lg">🔍 Start typing to search items</p>
                          <p className="text-sm mt-2">Search by name or scan barcode to add items</p>
                        </>
                      )}
                    </div>
                  ) : (
                    gridItemsToShow.map(item => {
                      const matchingCartItems = displayItems.filter(i => i.productId === item.id);
                      const lastAddedCartItem = matchingCartItems[matchingCartItems.length - 1];
                      const isSelected = matchingCartItems.length > 0;
                      const quantity = lastAddedCartItem?.quantity || 0;
                      const mrp = item.mrp || 0;
                      const masterPurchasePrice = Number(item.purchasePrice || 0);
                      const masterPurchaseDiscount = (item as any).purchasediscount || 0;
                      const globalDefaultDiscount = purchaseSettings?.defaultDiscount ?? 0;

                      const salesPriceBase = Number((item as any).salesPrice || 0);
                      // const baseForCalc = masterPurchasePrice > 0 ? masterPurchasePrice
                      //   : mrp > 0 ? mrp
                      //   : salesPriceBase;

                      let effectiveDisplayPrice = 0;
                      let effectiveDiscPct = 0;

                      if (lastAddedCartItem) {
                        // Selected: show cart price and badge vs MRP or salesPrice
                        effectiveDisplayPrice = Number(lastAddedCartItem.purchasePrice ?? 0);
                        const badgeBase = mrp > 0 ? mrp : salesPriceBase;
                        effectiveDiscPct = badgeBase > 0 && effectiveDisplayPrice < badgeBase
                          ? Math.round(((badgeBase - effectiveDisplayPrice) / badgeBase) * 100)
                          : 0;
                      } else if (masterPurchasePrice > 0) {
                        effectiveDisplayPrice = masterPurchasePrice;
                        const badgeBase = mrp > 0 ? mrp : salesPriceBase;
                        effectiveDiscPct = badgeBase > 0 && masterPurchasePrice < badgeBase
                          ? Math.round(((badgeBase - masterPurchasePrice) / badgeBase) * 100)
                          : 0;
                      } else if (mrp > 0) {
                        if (masterPurchaseDiscount > 0) {
                          effectiveDisplayPrice = mrp * (1 - masterPurchaseDiscount / 100);
                          effectiveDiscPct = masterPurchaseDiscount;
                        } else if (globalDefaultDiscount > 0) {
                          effectiveDisplayPrice = mrp * (1 - globalDefaultDiscount / 100);
                          effectiveDiscPct = globalDefaultDiscount;
                        } else {
                          effectiveDisplayPrice = mrp;
                          effectiveDiscPct = 0;
                        }
                      } else if (salesPriceBase > 0) {
                        // No MRP, no master purchase price — use salesPrice as base
                        if (masterPurchaseDiscount > 0) {
                          effectiveDisplayPrice = salesPriceBase * (1 - masterPurchaseDiscount / 100);
                          effectiveDiscPct = masterPurchaseDiscount;
                        } else if (globalDefaultDiscount > 0) {
                          effectiveDisplayPrice = salesPriceBase * (1 - globalDefaultDiscount / 100);
                          effectiveDiscPct = globalDefaultDiscount;
                        } else {
                          effectiveDisplayPrice = salesPriceBase;
                          effectiveDiscPct = 0;
                        }
                      }

                      const cp = effectiveDisplayPrice;
                      const discPct = effectiveDiscPct;
                      const lineSubtotal = Math.round((Number(cp) * quantity) * 100) / 100;

                      // ── CARD WITH IMAGE ────────────────────────────────────────────────────
                      const photoUrl: string | undefined = isCardImageView
                        ? ((item as any).image || (item as any).imageUrl || (item as any).thumbnail || (item as any).imageURL)
                        : undefined;
                      const atMin = isSelected && quantity <= 1;

                      const openEdit = () => {
                        const orig = availableItems.find(a => a.id === item.id);
                        if (orig) handleOpenEditDrawer(orig);
                      };
                      // Add one: tile tap, ADD button and "+" all use this
                      const handleAddOne = () => {
                        if (isTutorialActive) return; // sample tiles must never touch the real cart
                        if (isSelected) handleQuantityChange(lastAddedCartItem.id, quantity + 1);
                        else handleAddOrPickTier(item);
                      };
                      const handleTileTap = () => {
                        if (isTutorialActive) return;
                        if (tileHoldFired.current) { tileHoldFired.current = false; return; }
                        handleAddOne();
                      };
                      // "−" button: reduce down to 1, at 1 the line is removed (same as before)
                      const handleMinusOne = () => {
                        if (isTutorialActive) return;
                        if (quantity > 1) handleQuantityChange(lastAddedCartItem.id, quantity - 1);
                        else handleDeleteItem(lastAddedCartItem.id);
                      };

                      // ───────── PHOTO CARD ─────────
                      if (isCardImageView) {
                        return (
                          <div
                            key={item.id}
                            className={`relative flex flex-col min-w-0 overflow-hidden rounded-sm border-2
        ${isSelected ? 'bg-blue-50 border-blue-600' : 'bg-white border-transparent ring-1 ring-gray-200 hover:ring-gray-300'}`}
                          >
                            <button
                              type="button"
                              aria-label={`Add one ${item.name}${isSelected ? `, ${quantity} in bill` : ''}`}
                              onClick={handleTileTap}
                              onPointerDown={(e) => {
                                if (e.pointerType !== 'touch' || !canEditItems) return;
                                tileHoldFired.current = false;
                                clearTimeout(tileHoldTimer.current);
                                tileHoldTimer.current = setTimeout(() => { tileHoldFired.current = true; openEdit(); }, 450);
                              }}
                              onPointerUp={() => clearTimeout(tileHoldTimer.current)}
                              onPointerLeave={() => clearTimeout(tileHoldTimer.current)}
                              onPointerCancel={() => clearTimeout(tileHoldTimer.current)}
                              onContextMenu={(e) => e.preventDefault()}
                              className="flex flex-col w-full p-0 text-left bg-transparent border-0 select-none cursor-pointer [-webkit-touch-callout:none] [-webkit-tap-highlight-color:transparent]"
                            >
                              {/* Square photo box */}
                              <span className="relative block w-full px-1.5 pt-1.5 shrink-0">
                                <span className="relative flex items-center justify-center w-full aspect-square overflow-hidden rounded-sm border border-gray-200 p-2 bg-white">
                                  {photoUrl && (
                                    <img
                                      src={photoUrl}
                                      alt=""
                                      loading="lazy"
                                      className="w-full h-full object-contain block"
                                      onError={(e) => {
                                        (e.currentTarget as HTMLImageElement).style.display = 'none';
                                        const ph = (e.currentTarget as HTMLImageElement).parentElement?.querySelector<HTMLElement>('[data-no-image]');
                                        if (ph) ph.style.display = 'flex';
                                      }}
                                    />
                                  )}
                                  <span data-no-image className="absolute inset-0 items-center justify-center bg-gray-50" style={{ display: photoUrl ? 'none' : 'flex' }}>
                                    <FiCamera size={22} strokeWidth={1.5} className="text-gray-300" />
                                  </span>
                                </span>
                                {/* Discount ribbon: outside the photo box so it doesn't clip */}
                                {discPct > 0 && (
                                  <span className="absolute top-0 left-3 px-1.5 pt-[3px] pb-[7px] bg-blue-600 text-white text-[10px] leading-[12px] font-bold text-center whitespace-nowrap [clip-path:polygon(0_0,100%_0,100%_100%,50%_82%,0_100%)]">
                                    {discPct}%<br />OFF
                                  </span>
                                )}
                              </span>

                              {/* Name */}
                              <span className="block w-full px-1.5 pt-1.5 pb-1">
                                <span
                                  className="block overflow-hidden text-[12px] leading-4 font-semibold text-gray-900 break-words [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:2] h-8"
                                  title={item.name}
                                >
                                  {item.name}
                                </span>
                              </span>
                            </button>

                            {/* Footer: price (left) + ADD / stepper (right) */}
                            <div className="flex items-end justify-between gap-1 min-h-[30px] px-1.5 pb-1.5 mt-auto">
                              <span className="flex flex-col min-w-0 tabular-nums leading-[1.15]">
                                {isSelected ? (
                                  <span className="text-xs font-bold text-blue-600 whitespace-nowrap">
                                    ₹{lineSubtotal.toLocaleString('en-IN')}
                                  </span>
                                ) : (
                                  <>
                                    <span className="text-[13px] font-bold text-gray-900 whitespace-nowrap">₹{Number(cp).toLocaleString('en-IN')}</span>
                                    {discPct > 0 && mrp > 0 && Number(cp) < mrp && (
                                      <span className="truncate text-[10px] text-gray-500 line-through whitespace-nowrap">₹{mrp.toLocaleString('en-IN')}</span>
                                    )}
                                  </>
                                )}
                              </span>

                              {isSelected ? (
                                <span className="flex items-center h-7 flex-shrink-0 rounded-sm bg-blue-600 text-white">
                                  <button
                                    type="button"
                                    aria-label={`${atMin ? 'Remove' : 'One less'} ${item.name}`}
                                    onClick={handleMinusOne}
                                    className="grid place-items-center w-6 h-full rounded-l-sm hover:bg-white/20 transition-colors"
                                  >
                                    <FiMinus size={14} />
                                  </button>
                                  <span className="min-w-[18px] text-center text-xs font-bold tabular-nums">{quantity}</span>
                                  <button
                                    type="button"
                                    aria-label={`One more ${item.name}`}
                                    onClick={handleAddOne}
                                    className="grid place-items-center w-6 h-full rounded-r-sm hover:bg-white/20 transition-colors"
                                  >
                                    <FiPlus size={14} />
                                  </button>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  aria-label={`Add ${item.name}`}
                                  onClick={handleAddOne}
                                  className="h-7 min-w-[56px] px-2 flex-shrink-0 rounded-sm border-[1.5px] border-blue-600 bg-blue-50 text-blue-600 text-xs font-bold hover:bg-blue-600 hover:text-white transition-colors"
                                >
                                  ADD
                                </button>
                              )}
                            </div>

                            {/* Edit: always visible (phone too) */}
                            {canEditItems && (
                              <button
                                type="button"
                                aria-label={`Edit ${item.name}`}
                                onClick={openEdit}
                                className="absolute top-2 right-2 z-[1] grid place-items-center w-[26px] h-[26px] rounded-sm bg-white text-gray-600 border border-gray-200 hover:text-blue-600 hover:border-blue-600 transition-colors"
                              >
                                <FiEdit size={14} />
                              </button>
                            )}
                          </div>
                        );
                      }
                      // ───────── COMPACT CARD (no photo) ─────────
                      return (
                        <div key={item.id} className="relative min-w-0 h-[100px]">
                          <button
                            type="button"
                            aria-label={`Add one ${item.name}${isSelected ? `, ${quantity} in bill` : ''}`}
                            onClick={handleTileTap}
                            onPointerDown={(e) => {
                              if (e.pointerType !== 'touch' || !canEditItems) return;
                              tileHoldFired.current = false;
                              clearTimeout(tileHoldTimer.current);
                              tileHoldTimer.current = setTimeout(() => { tileHoldFired.current = true; openEdit(); }, 450);
                            }}
                            onPointerUp={() => clearTimeout(tileHoldTimer.current)}
                            onPointerLeave={() => clearTimeout(tileHoldTimer.current)}
                            onPointerCancel={() => clearTimeout(tileHoldTimer.current)}
                            onContextMenu={(e) => e.preventDefault()}
                            className={`relative flex flex-col w-full overflow-hidden p-0 text-left rounded-sm border-2 select-none cursor-pointer transition active:scale-[0.97] [-webkit-touch-callout:none] [-webkit-tap-highlight-color:transparent]
        h-[100px]
        ${isSelected ? 'bg-blue-50 border-blue-600' : 'bg-white border-transparent ring-1 ring-gray-200 hover:ring-gray-300'}`}
                          >
                            {/* Name + price row */}
                            <span className="flex flex-col flex-1 min-w-0 gap-1 p-1.5">
                              <span
                                className={`block overflow-hidden text-[12px] leading-4 font-semibold text-gray-900 break-words [display:-webkit-box] [-webkit-box-orient:vertical] ${isSelected ? 'pr-7 [-webkit-line-clamp:2] h-8' : 'pr-7 [-webkit-line-clamp:3] h-12'}`}
                                title={item.name}
                              >
                                {item.name}
                              </span>
                              <span className="flex items-center gap-1 mt-auto min-w-0 tabular-nums h-8">
                                {isSelected ? (
                                  <span className="max-w-[calc(100%-72px)] md:max-w-none truncate text-[11px] md:text-xs leading-4 font-bold text-blue-600 whitespace-nowrap">
                                    ₹{lineSubtotal.toLocaleString('en-IN')}
                                  </span>
                                ) : (
                                  <>
                                    <span className="text-[13px] leading-4 font-bold text-gray-900 whitespace-nowrap">₹{Number(cp).toLocaleString('en-IN')}</span>
                                    {discPct > 0 && mrp > 0 && Number(cp) < mrp && (
                                      <span className="min-w-0 truncate text-[11px] leading-[14px] text-gray-500 line-through whitespace-nowrap">₹{mrp.toLocaleString('en-IN')}</span>
                                    )}
                                  </>
                                )}
                              </span>
                            </span>
                          </button>

                          {/* Qty stepper: bottom-right */}
                          {isSelected && (
                            <span className="absolute z-[1] bottom-2 right-1.5 h-7 flex items-center rounded-sm bg-blue-600 text-white">
                              <button
                                type="button"
                                aria-label={`${atMin ? 'Remove' : 'One less'} ${item.name}`}
                                onClick={handleMinusOne}
                                className="grid place-items-center w-6 md:w-9 h-full rounded-l-sm hover:bg-white/20 transition-colors"
                              >
                                <FiMinus size={14} />
                              </button>
                              <span className="min-w-[20px] md:min-w-[32px] text-center text-xs md:text-sm font-bold tabular-nums">{quantity}</span>
                              <button
                                type="button"
                                aria-label={`One more ${item.name}`}
                                onClick={handleAddOne}
                                className="grid place-items-center w-6 md:w-9 h-full rounded-r-sm hover:bg-white/20 transition-colors"
                              >
                                <FiPlus size={14} />
                              </button>
                            </span>
                          )}

                          {/* Edit: top-right, always visible (phone too) */}
                          {canEditItems && (
                            <button
                              type="button"
                              aria-label={`Edit ${item.name}`}
                              onClick={openEdit}
                              className="grid absolute top-1 right-1 z-[1] place-items-center w-6 h-6 rounded-sm bg-white text-gray-600 border border-gray-200 hover:text-blue-600 hover:border-blue-600 transition-colors"
                            >
                              <FiEdit size={14} />
                            </button>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </TutorialStep>
            </div>
            {/* Mobile footer */}
            <TutorialStep step={4} {...tour} text="Check the total here, then record the purchase." onNext={finishTutorial} isLast position="top">
              <div className="md:hidden flex-shrink-0">
                <GenericBillFooter {...footerProps} />
              </div>
            </TutorialStep>
            {/* Tablet checkout bar */}
            {renderTabletCheckoutBar()}
          </div>

          {/* Right Section — desktop only */}
          {renderSummaryPanel(true)}
        </div>

        {renderCommonOverlays()}
      </div>
    );
  }

  // --- LIST VIEW (Desktop Split / Tablet + Mobile Stack) ---
  return (
    <div className="flex flex-col h-full bg-[#eef2ff] w-full overflow-hidden">
      {renderScanOverlays()}
      {renderModal()}
      {renderClearCartConfirm()}
      {/* Duplicate item popup */}
      {duplicateItemPrompt && (
        <div className="fixed inset-0 z-[2000] flex items-end sm:items-center justify-center bg-[rgba(2,6,24,0.45)] sm:p-4">
          <div className={`${DIALOG} text-center`}>
            <div className="mx-auto mb-4 w-12 h-12 rounded-sm flex items-center justify-center bg-[#e6eeff] text-[#155dfc]">
              <FiInfo size={24} />
            </div>
            <h3 className="m-0 mb-1 text-lg font-semibold">Item already in cart</h3>
            <p className="m-0 mb-6 text-sm text-[#45556c]">
              "<span className="font-medium text-[#0f172b]">{duplicateItemPrompt.item.name}</span>" is already in your cart
              {duplicateItemPrompt.existingCount > 1 ? ` (${duplicateItemPrompt.existingCount} times)` : ''}.
              What would you like to do?
            </p>
            <div className="flex flex-col gap-2">
              <button onClick={handleIncreaseExistingQuantity} className={`${BTN_PRIMARY} w-full h-11`}>
                Increase quantity
              </button>
              <button onClick={handleAddAsNewLine} className={`${BTN_SECONDARY} w-full h-11`}>
                Add as new item
              </button>
              <button onClick={() => setDuplicateItemPrompt(null)} className={`${BTN_GHOST} w-full h-10 text-[13px]`}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      <BarcodeScanner continuous isOpen={isScannerOpen} onClose={() => setIsScannerOpen(false)} onScanSuccess={handleBarcodeScanned} />

      {renderHeader()}
      {renderMoreSheet()}

      <div className="flex-1 flex flex-col xl:flex-row overflow-hidden">

        <div className="flex flex-col w-full xl:flex-1 h-full relative min-w-0">

          {/* Supplier — phone par header pill mein hai; tablet (md–xl) par yahan, desktop par summary panel mein */}
          <div className="hidden md:block xl:hidden flex-shrink-0 px-5 pt-4">{renderSupplierCard()}</div>

          {/* Search row: search field · Scan · New item */}
          <TutorialStep step={2} {...tour} text="Search items by name, scan a barcode or upload a supplier bill. Use New item to create a product." onNext={() => nextStep(3)} mobileArrowAlign="left">
            <div className="flex-shrink-0 px-3 pt-3 md:px-5 md:pt-5">
              <div className="flex gap-2.5 items-end">
                <div className="flex-grow min-w-0">
                  <SearchableItemInput label="Search item" placeholder="Search item name or barcode" items={availableItems} onItemSelected={handleItemSelectedWrapper} isLoading={pageIsLoading} error={error} categories={categories}
                    onAddItem={(query) => navigate(ROUTES.ITEM_ADD, { state: { prefillName: query } })}
                    onQuickAdd={handleListQuickAdd}
                    itemGroupMap={itemGroupMap}
                    onSearchChange={setCartSearchQuery}
                  />
                </div>
                {/* Opens the "Choose action" dialog (scan item / upload bill) */}
                <button
                  onClick={() => setShowScannerModal(true)}
                  className={`${BTN_SECONDARY} !h-12 md:!h-[52px] !px-3 md:!px-4 flex-shrink-0`}
                  title="Scan item or upload bill"
                  aria-label="Scan item or upload bill"
                >
                  <IconScanCircle width={20} height={20} />
                  <span className="hidden md:inline">Scan</span>
                </button>
                <button
                  onClick={handleOpenNewItem}
                  className={`${BTN_SECONDARY} !h-12 md:!h-[52px] !px-3 md:!px-4 flex-shrink-0`}
                  title="Create a new item"
                  aria-label="New item"
                >
                  <FiPlus size={18} />
                  <span className="hidden md:inline">New item</span>
                </button>
              </div>
            </div>
          </TutorialStep>

          <TutorialStep step={3} {...tour} text="Added items appear here. Edit the quantity, rate and discount for each line." onNext={() => nextStep(4)}>
            <div ref={cartListRef} className='flex-grow overflow-y-auto px-3 md:px-5 py-3 bg-[#eef2ff]'>
              {hasUnlinkedItems && (
                <div className="mb-3 flex items-start gap-2 p-2.5 rounded-sm text-[13px] leading-[19px] bg-[#fff3dd] text-[#bb4d00]">
                  <FiAlertTriangle size={16} className="mt-0.5 flex-shrink-0" />
                  <span>
                    <b className="font-semibold">Some scanned items aren't in your inventory yet.</b>{' '}
                    Add them to inventory to record this purchase.
                  </span>
                </div>
              )}

              <div className="flex justify-between items-center mb-2">
                <h3 className="m-0 flex items-center gap-2 text-base font-semibold text-[#0f172b]">
                  Items
                  {displayItems.length > 0 && (
                    <span className={BADGE}>{displayItems.length} {displayItems.length === 1 ? 'line' : 'lines'} · Qty {totalQuantity}</span>
                  )}
                </h3>
                {items.length > 0 && (
                  <button onClick={handleClearCart} className={BTN_CLEAR}>
                    <FiTrash2 size={14} /> Clear
                  </button>
                )}
              </div>

              <div className="flex flex-col gap-2">
                <GenericCartList
                  items={
                    isTutorialActive
                      ? (SAMPLE_PURCHASE_ITEMS as any[]).map(l => ({ ...l, priceFlag: [], lockPricing: false }))
                      : cartItemsAdapter.map(l => ({ ...l, ...decoratePurchaseLine(l as PurchaseItem) }))
                  }
                  availableItems={availableItems}
                  basePriceKey="mrp"
                  priceLabel="MRP"
                  settings={{
                    enableRounding: false,
                    roundingInterval: 0,
                    enableItemWiseDiscount: true,
                    enableDiscount2: purchaseSettings?.enableDiscount2 ?? false,
                    lockDiscount: false,
                    lockPrice: false
                  }}
                  applyRounding={(val) => val}
                  State={State}
                  setModal={setModal}
                  onOpenEditDrawer={canEditItems ? handleOpenEditDrawer : undefined}
                  onItemNotFound={(cartItem) => setUnlinkedChoiceItem(cartItem as PurchaseItem)}
                  onDeleteItem={handleDeleteItem}
                  onDiscountChange={handleDiscountChange}
                  onDiscount2Change={handleDiscount2Change}
                  onCustomPriceChange={handlePriceChange}
                  onCustomPriceBlur={handlePriceBlur}
                  onQuantityChange={(id, qty) => handleQuantityChange(id, qty)}
                  onQtyUnitChange={handleQtyUnitChange}
                  onNewItemFieldChange={handleNewItemFieldChangeWithBarcode}
                  newItemExtraPrice={{ key: 'salesPrice', label: 'Sale' }}
                  newItemUnits={NEW_ITEM_UNITS}
                  newItemGroups={newItemGroupOptions}
                  focusLineId={focusLineId}
                  onAttachNewItem={isTutorialActive ? undefined : handleAttachNewItem}
                  onOpenLinkModal={isTutorialActive ? undefined : (cartItem) => handleOpenLinkModal(cartItem as PurchaseItem)}
                />
              </div>

              {rateChangeBanner('mt-3')}

              {missingMrpItems.length > 0 && (
                <div className="mt-3 flex flex-wrap items-start gap-2 p-2.5 rounded-sm text-[13px] leading-[19px] bg-[#fff3dd] text-[#bb4d00]">
                  <FiAlertTriangle size={16} className="mt-0.5 flex-shrink-0" />
                  <span className="flex-1">
                    <b className="font-semibold">
                      {missingMrpItems[0].name}{missingMrpItems.length > 1 ? ` and ${missingMrpItems.length - 1} more have` : ' has'} no MRP.
                    </b>{' '}
                    Set it so it prints on labels and sale bills — the stock will be added either way.
                  </span>
                  {canEditItems && <button
                    type="button"
                    onClick={() => {
                      const orig = availableItems.find(a => a.id === missingMrpItems[0].productId);
                      if (orig) handleOpenEditDrawer(orig);
                    }}
                    className="flex-shrink-0 font-semibold underline underline-offset-2 hover:opacity-80"
                  >
                    Set MRP
                  </button>}
                </div>
              )}
            </div>
          </TutorialStep>

          {/* Mobile checkout bar */}
          <TutorialStep step={4} {...tour} text="Check the total here, then record the purchase." onNext={finishTutorial} isLast position="top">
            <div className="md:hidden flex-shrink-0">
              <GenericBillFooter {...footerProps} />
            </div>
          </TutorialStep>
          {/* Tablet checkout bar */}
          {renderTabletCheckoutBar()}

        </div>

        {/* Desktop summary */}
        {renderSummaryPanel()}
      </div>

      {renderCommonOverlays()}

      {/* {showPrintQrModal && (
        <div className={OVERLAY}>
          <div className={DIALOG}>
            <div className="mb-3 w-10 h-10 rounded-sm flex items-center justify-center bg-[#e9faef] text-[#008236]">
              <FiCheckCircle size={20} />
            </div>
            <h3 className="m-0 text-lg font-semibold">Purchase saved</h3>
            <p className="mt-2 mb-0 text-sm text-[#45556c]">Print barcodes/QR codes for the items?</p>
            <div className="flex justify-end gap-3 mt-6">
              <button onClick={handleCloseQrModal} className={BTN_SECONDARY}>No</button>
              <button onClick={handleNavigateToQrPage} className={BTN_PRIMARY}>Yes, print</button>
            </div>
          </div>
        </div>
      )}
      {renderCommonOverlays()} */}
    </div>
  );
};

export default PurchasePage;