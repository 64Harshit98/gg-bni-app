import { FiEdit, FiTrash2 } from 'react-icons/fi';
import BarcodeScanner from '../UseComponents/BarcodeScanner';
import { IconScanCircle } from '../constants/Icons';
import { useState, useEffect, useRef, useMemo } from 'react';
import type { Item } from '../constants/models';
import { isLooseUnit, roundQty, qtyAltOf } from '../constants/models';
import { buildItemMatcher, type ItemMatcher } from '../lib/itemNameMatch';
import { Permissions, State } from '../enums';
import ShowWrapper from '../context/ShowWrapper';
import { useFormatNumber } from '../lib/formatNumber';
import { PriceFlag, type PriceFlagData } from './PriceFlag';
import SearchableSelect from './SearchableSelect';

export interface CartItem extends Partial<Item> {
  id: string;
  productId?: string;
  name: string;
  discount?: number;
  discount2?: number;
  customPrice?: number | string;
  quantity: number;
  isEditable?: boolean;
  /** Optional strip under the line that flags a price (never changes it). */
  priceFlag?: PriceFlagData | PriceFlagData[] | null;
  /** Locks Disc%/Disc2/Net Price on this line only; long-press unlock does not apply. */
  lockPricing?: boolean;
  [key: string]: any;
}

interface GenericCartListProps<T extends CartItem> {
  items: T[];
  availableItems: Item[];
  scrollRef?: React.RefObject<HTMLDivElement | null>;
  basePriceKey: keyof T;
  priceLabel: string;
  settings: {
    enableRounding: boolean;
    roundingInterval: number;
    enableItemWiseDiscount: boolean;
    enableDiscount2: boolean;
    lockDiscount: boolean;
    lockPrice: boolean;
    hideMrp?: boolean;
  };
  applyRounding: (amount: number, isRoundingEnabled: boolean, interval?: number) => number;
  State: typeof State;
  setModal: (modal: { message: string; type: State } | null) => void;
  /** Edit icon sirf tab dikhega jab ye pass ho (permission na ho to undefined do). */
  onOpenEditDrawer?: (item: Item) => void;
  /** Click on the item name. Return true if handled (e.g. add-ons popup opened). Gets the cart line itself */
  onNameClick?: (cartItem: T) => boolean | void;
  onItemNotFound?: (cartItem: T) => void;
  onDeleteItem: (id: string) => void;
  onDiscountChange: (id: string, value: number | string) => void;
  onDiscount2Change: (id: string, value: number | string) => void;
  onCustomPriceChange: (id: string, value: string) => void;
  onCustomPriceBlur: (id: string) => void;
  onQuantityChange: (id: string, newQuantity: number) => void;
  onDiscountPressStart?: () => void;
  onDiscountPressEnd?: () => void;
  onDiscountClick?: () => void;
  onPricePressStart?: () => void;
  onPricePressEnd?: () => void;
  onPriceClick?: () => void;
  /** Quick-added (NEW) lines: edit name / MRP / GST / extra price inline. */
  onNewItemFieldChange?: (id: string, field: 'name' | 'mrp' | 'tax' | 'extraPrice' | 'barcode' | 'unit' | 'itemGroupId', value: string) => void;
  /** The second price shown on NEW lines: purchase price (Sales) or sale price (Purchase). */
  newItemExtraPrice?: { key: string; label: string };
  /** Units offered on NEW lines. Pass to show the Unit box. */
  newItemUnits?: readonly string[];
  /** Categories offered on NEW lines (desktop only). Pass to show the Category box. */
  newItemGroups?: { id: string; name: string }[];
  /** Focus this line's Net Price box once (set right after a quick-add). */
  focusLineId?: string | null;
  /** NEW lines: link the line to an item already in the catalogue (name box doubles as a search). */
  onAttachNewItem?: (lineId: string, item: Item) => void;
  /** NEW lines: open the "Link to inventory item" search popup (always-visible Link button). */
  onOpenLinkModal?: (cartItem: T) => void;
  /** Alternate unit: line ka qty-unit badlo ('base' ya alternate unit ka naam). Pass na ho to selector nahi dikhta. */
  onQtyUnitChange?: (id: string, unit: string) => void;
}
// "(Not in DB)" flag ko red color mein dikhane ke liye name ko split karta hai
const NOT_IN_DB_FLAG = '(Not in DB)';
const renderItemName = (name: string, maxLen?: number) => {
  const idx = name.indexOf(NOT_IN_DB_FLAG);
  if (idx === -1) return maxLen ? name.slice(0, maxLen) : name;
  const base = name.slice(0, idx);
  const shownBase = maxLen ? base.slice(0, Math.max(0, maxLen - NOT_IN_DB_FLAG.length)) : base;
  return (
    <>
      {shownBase}
      <span className="text-red-600 font-semibold">{NOT_IN_DB_FLAG}</span>
    </>
  );
};
// Quantity rules per line. Non-loose units behave exactly as before.
const qtyRules = (item: CartItem) => {
  const moq = Number(item.moq) || 1;

  if (!isLooseUnit(item.unit)) {
    return {
      minQty: moq,
      resetTo: moq,
      canDec: (q: number) => q > moq,
      dec: (q: number) => Math.max(moq, (q || 1) - 1),
      inc: (q: number) => (q || 1) + 1,
    };
  }

  // kg / ltr / mtr / cm = 0.5, gm / ml = 50
  const step = ['gm', 'ml'].includes(String(item.unit)) ? 50 : 0.5;
  // default moq of 1 is not a real minimum for loose items
  const minQty = moq > 1 ? moq : 0.001;
  return {
    minQty,
    resetTo: moq > 1 ? moq : 1,
    canDec: (q: number) => roundQty(q - step) >= minQty,
    dec: (q: number) => roundQty(Math.max(minQty, q - step)),
    inc: (q: number) => roundQty((q || 0) + step),
  };
};
// Quantity selector width: 2 buttons (24px each) + digits area (9px per digit, min 2 digits) + padding
const getQtyWidth = (qty: number | string) => {
  const digits = Math.max(String(qty ?? '').length, 2);
  return 48 + digits * 9 + 12; // 2 digit = 78px, 4 digit = 96px, 6 digit = 114px
};
const FloatingInput = ({
  value,
  onChange,
  onBlur,
  locked,
  className,
  ...props
}: {
  value: string;
  onChange: (val: string) => void;
  onBlur: () => void;
  locked: boolean;
  className?: string;
  [key: string]: any;
}) => {
  const [localValue, setLocalValue] = useState<string>(value || '');
  const [isFocused, setIsFocused] = useState(false);

  useEffect(() => {
    const incomingValue = value === null || value === undefined ? '' : String(value);
    if (!isFocused && incomingValue !== localValue) {
      setLocalValue(incomingValue);
    }
  }, [value, isFocused, localValue]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    if (val === '' || /^\d*\.?\d*$/.test(val)) {
      setLocalValue(val);
      onChange(val);
    }
  };

  return (
    <input
      type="text"
      inputMode="decimal"
      value={localValue}
      onChange={handleChange}
      onFocus={() => {
        if (!locked) {
          setIsFocused(true);
          setLocalValue('');
        }
      }}
      onBlur={() => {
        setIsFocused(false);
        setLocalValue(value || '');
        onBlur();
      }}
      readOnly={locked}
      autoComplete="off"
      className={`focus:outline-none bg-transparent ${locked ? 'text-gray-400' : ''} ${className || ''}`}
      {...props}
    />
  );
};


const fmtRs = (n: unknown) => {
  const v = Number(n) || 0;
  return `₹${v.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
};

/** One catalogue item offered in the NEW row's name box. */
const MatchOption = ({ match, active, onPick, onHover }: {
  match: Item; active: boolean; onPick: () => void; onHover: () => void;
}) => {
  const m = match as any;
  const details = [
    Number(m.mrp) > 0 && `MRP ${fmtRs(m.mrp)}`,
    Number(m.purchasePrice) > 0 && `Cost ${fmtRs(m.purchasePrice)}`,
    m.stock !== undefined && `Stock ${Number(m.stock) || 0}`,
  ].filter(Boolean).join(' · ');
  return (
    <button
      type="button"
      role="option"
      aria-selected={active}
      // mousedown, not click: the name box must not lose focus (and close the list) first
      onMouseDown={(e) => { e.preventDefault(); onPick(); }}
      onMouseEnter={onHover}
      className={`w-full flex items-center gap-2 px-2.5 py-2 text-left ${active ? 'bg-blue-50' : 'bg-white hover:bg-blue-50'}`}
    >
      <span className="flex-1 min-w-0">
        <span className="block text-sm font-medium text-gray-800 truncate">{match.name}</span>
        {details && <span className="block text-[11px] text-gray-500 truncate">{details}</span>}
      </span>
      <span className="flex-shrink-0 text-xs font-semibold text-blue-600">Link</span>
    </button>
  );
};

// Phone: the NEW line's name, edited right in the card's top row.
// Typing also searches the catalogue; the list opens under the top row, full card width.
const NewItemNameField = ({
  item,
  matcher,
  onChange,
  onAttach,
}: {
  item: CartItem;
  matcher?: ItemMatcher;
  onChange: (value: string) => void;
  onAttach?: (picked: Item) => void;
}) => {
  const canSearch = !!matcher && !!onAttach;
  const [focused, setFocused] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const query = (item.name || '').trim();
  const matches = useMemo(
    () => (canSearch && query.length >= 2 ? matcher!.rank(query, 5, 0.4).map(m => m.item) : []),
    [canSearch, matcher, query],
  );
  const showList = focused && matches.length > 0;

  useEffect(() => { setActiveIdx(0); }, [query]);

  const pick = (it: Item) => {
    setFocused(false);
    onAttach?.(it);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!showList) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActiveIdx(i => Math.min(matches.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActiveIdx(i => Math.max(0, i - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(matches[activeIdx]); }
    else if (e.key === 'Escape') { setFocused(false); }
  };

  return (
    <>
      <input
        type="text"
        value={item.name}
        onChange={(e) => { onChange(e.target.value); setFocused(true); }}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={onKeyDown}
        placeholder="Item name"
        aria-label="Item name"
        autoComplete="off"
        enterKeyHint={showList ? 'search' : 'next'}
        role={canSearch ? 'combobox' : undefined}
        aria-expanded={canSearch ? showList : undefined}
        aria-autocomplete={canSearch ? 'list' : undefined}
        className="flex-1 min-w-0 h-8 px-2 text-sm font-semibold text-gray-800 border border-amber-300 rounded-sm bg-white outline-none focus:border-blue-500"
      />
      {showList && (
        // anchored to the card (it is `relative`), just under the top row
        <div
          className="absolute inset-x-0 top-[42px] sm:top-[54px] z-30 mx-1 border border-blue-200 rounded-sm bg-white shadow-lg overflow-hidden divide-y divide-gray-100"
          role="listbox"
        >
          <p className="m-0 px-2.5 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-gray-500 bg-gray-50">
            Already in your items? Link it
          </p>
          {matches.map((m, i) => (
            <MatchOption key={m.id} match={m} active={i === activeIdx} onPick={() => pick(m)} onHover={() => setActiveIdx(i)} />
          ))}
          <button
            type="button"
            onMouseDown={() => setFocused(false)}
            className="w-full px-2.5 py-2 text-left text-xs text-amber-700 bg-white hover:bg-amber-50"
          >
            Keep "{query}" as a new item
          </button>
        </div>
      )}
    </>
  );
};

// Inline details for a quick-added (NEW) line. One block for both layouts:
// phone = name on its own row + a sideways-scrolling row of numbers (fits 360px),
// sm+ = everything on one row under the main row.
//
// With `matcher` + `onAttach`, the name box is also a search: typing lists items
// already in the catalogue, and picking one links this line to it (no new item
// is created). Lines from a scanned bill also show their best guess up front.
const NewItemStrip = ({
  item,
  extraPrice,
  onChange,
  matcher,
  suggestion,
  onAttach,
  onOpenLink,
  units,
  groups,
}: {
  item: CartItem;
  extraPrice?: { key: string; label: string };
  onChange: (field: 'name' | 'mrp' | 'tax' | 'extraPrice' | 'barcode' | 'unit' | 'itemGroupId', value: string) => void;
  units?: readonly string[];
  groups?: { id: string; name: string }[];
  matcher?: ItemMatcher;
  suggestion?: Item;
  onAttach?: (picked: Item) => void;
  onOpenLink?: () => void;
}) => {
  const tax = item.tax ?? item.taxRate ?? 0;
  const numBox = 'w-full h-9 px-1.5 text-sm text-right border border-amber-300 rounded-sm bg-white focus:border-blue-500';
  const label = 'absolute -top-1.5 left-1.5 bg-amber-50 px-1 text-[10px] text-gray-500 leading-none z-10';

  const canSearch = !!matcher && !!onAttach;
  // MRP / GST / extra price are optional, so they stay folded until asked for (phone + desktop)
  const [showMore, setShowMore] = useState(false);
  const [isScanOpen, setIsScanOpen] = useState(false);
  const query = (item.name || '').trim();
  // Same name as an existing item: saving would be refused, so offer the link right away
  const exact = canSearch && query ? matcher!.exact(query) : undefined;
  const scannedName: string | undefined = item.scannedName;
  const showSuggestion = canSearch && !exact && !!suggestion;

  const pick = (it: Item) => onAttach?.(it);

  return (
    <div className="border-t border-amber-200 bg-amber-50">
      <div className="px-2.5 sm:px-3 pt-1.5 pb-1.5 flex flex-col gap-1">
        <button
          type="button"
          onClick={() => setShowMore(v => !v)}
          aria-expanded={showMore}
          className="self-start px-0.5 text-xs font-semibold text-blue-600"
        >
          {showMore ? '− Hide details' : `+ MRP, GST, ${extraPrice?.label ?? 'price'}, Barcode${units ? ', Unit' : ''}`}
        </button>
        <div className={`${showMore ? 'flex' : 'hidden'} items-center gap-x-2 gap-y-3 flex-wrap pt-2 pb-1 px-0.5`}>
          <div className="relative w-[78px] flex-shrink-0">
            <label className={label}>MRP</label>
            <FloatingInput
              value={Number(item.mrp) > 0 ? String(item.mrp) : ''}
              onChange={(v) => onChange('mrp', v)}
              onBlur={() => { }}
              locked={false}
              placeholder="0"
              className={numBox}
            />
          </div>
          <div className="relative w-[60px] flex-shrink-0">
            <label className={label}>GST%</label>
            <FloatingInput
              value={String(Number(tax) || 0)}
              onChange={(v) => onChange('tax', v)}
              onBlur={() => { }}
              locked={false}
              placeholder="0"
              className={numBox}
            />
          </div>
          {extraPrice && (
            <div className="relative w-[84px] flex-shrink-0">
              <label className={label}>{extraPrice.label}</label>
              <FloatingInput
                value={Number(item[extraPrice.key]) > 0 ? String(item[extraPrice.key]) : ''}
                onChange={(v) => onChange('extraPrice', v)}
                onBlur={() => { }}
                locked={false}
                placeholder="0"
                className={numBox}
              />
            </div>
          )}
          {units && (
            <div className="relative w-[90px] flex-shrink-0">
              <label className={`${label} z-20`}>Unit</label>
              <SearchableSelect
                options={(units.includes(item.unit || 'pcs') ? [...units] : [item.unit as string, ...units]).map(u => ({ value: u, label: u }))}
                value={item.unit || 'pcs'}
                onChange={(v) => onChange('unit', v || 'pcs')}
                placeholder="pcs"
                buttonClassName="!h-9 !px-2 !border-amber-300"
              />
            </div>
          )}
          <div className="flex items-center gap-1.5 flex-1 min-w-[170px]">
            <div className="relative flex-1 min-w-0">
              <label className={label}>Barcode</label>
              {/* plain input: FloatingInput sirf decimal allow karta hai */}
              <input
                type="text"
                value={item.barcode || ''}
                onChange={(e) => onChange('barcode', e.target.value.replace(/\s/g, ''))}
                placeholder="Optional"
                autoComplete="off"
                aria-label="Barcode"
                className="w-full h-9 px-1.5 text-sm border border-amber-300 rounded-sm bg-white focus:outline-none focus:border-blue-500"
              />
            </div>
            <button
              type="button"
              onClick={() => setIsScanOpen(true)}
              aria-label="Scan barcode"
              title="Scan barcode"
              className="inline-flex items-center justify-center w-9 h-9 flex-shrink-0 rounded-sm border border-amber-300 bg-white text-gray-700 hover:bg-amber-100 transition-colors"
            >
              <IconScanCircle width={18} height={18} />
            </button>
          </div>

          {groups && (
            <div className="relative hidden sm:block w-[150px] flex-shrink-0">
              <label className={`${label} z-20`}>Category</label>
              <SearchableSelect
                options={[{ value: '', label: 'None' }, ...groups.map(g => ({ value: g.id, label: g.name }))]}
                value={item.itemGroupId || ''}
                onChange={(v) => onChange('itemGroupId', v)}
                placeholder="None"
                searchPlaceholder="Search category..."
                buttonClassName="!h-9 !px-2 !border-amber-300"
              />
            </div>
          )}
          <span className="hidden lg:inline text-[11px] text-amber-700 whitespace-nowrap">Saved to items with this bill</span>
        </div>
      </div>

      {scannedName && scannedName !== query && (
        <p className="m-0 px-2.5 sm:px-3 pb-2 -mt-1 text-[11px] text-gray-500 truncate" title={scannedName}>
          On bill: {scannedName}
        </p>
      )}

      {exact && (
        <div className="mx-2.5 sm:mx-3 mb-2.5 flex items-center gap-2 px-2.5 py-2 rounded-sm bg-white border border-red-200 text-xs text-red-700">
          <span className="flex-1 min-w-0"><b className="font-semibold">"{exact.name}"</b> is already in your items.</span>
          <button type="button" onClick={() => pick(exact)} className="flex-shrink-0 h-7 px-2.5 rounded-sm bg-blue-600 text-white font-semibold hover:bg-blue-700">
            Link
          </button>
        </div>
      )}

      {showSuggestion && (
        <div className="mx-2.5 sm:mx-3 mb-2.5 flex items-center gap-2 px-2.5 py-2 rounded-sm bg-white border border-blue-200 text-xs text-gray-700">
          <span className="flex-1 min-w-0 truncate">
            Looks like <b className="font-semibold text-gray-900">{suggestion!.name}</b>
            {Number((suggestion as any).mrp) > 0 && <span className="text-gray-500"> · MRP {fmtRs((suggestion as any).mrp)}</span>}
          </span>
          <button type="button" onClick={() => pick(suggestion!)} className="flex-shrink-0 h-7 px-2.5 rounded-sm bg-blue-600 text-white font-semibold hover:bg-blue-700">
            Link
          </button>
        </div>
      )}

      {/* Suggestion / exact match na mile tab bhi Link ka option hamesha dikhe */}
      {onOpenLink && !exact && !showSuggestion && (
        <div className="mx-2.5 sm:mx-3 mb-2.5 flex items-center gap-2 px-2.5 py-2 rounded-sm bg-white border border-gray-200 text-xs text-gray-600">
          <span className="flex-1 min-w-0 truncate">Already in your inventory?</span>
          <button
            type="button"
            onClick={onOpenLink}
            className="flex-shrink-0 h-7 px-2.5 rounded-sm bg-blue-600 text-white font-semibold hover:bg-blue-700"
          >
            Link
          </button>
        </div>
      )}

      <BarcodeScanner
        isOpen={isScanOpen}
        onClose={() => setIsScanOpen(false)}
        onScanSuccess={(code: string) => {
          onChange('barcode', String(code).trim());
          setIsScanOpen(false);
        }}
      />
    </div>
  );
};

export const GenericCartList = <T extends CartItem>({
  items,
  availableItems,
  scrollRef,
  basePriceKey,
  priceLabel,
  settings,
  applyRounding,
  State,
  setModal,
  onOpenEditDrawer,
  onNameClick,
  onItemNotFound,
  onDeleteItem,
  onDiscountChange,
  onDiscount2Change,
  onCustomPriceChange,
  onCustomPriceBlur,
  onQuantityChange,
  onDiscountPressStart,
  onDiscountPressEnd,
  onDiscountClick,
  onPricePressStart,
  onPricePressEnd,
  onPriceClick,
  onNewItemFieldChange,
  newItemExtraPrice,
  newItemUnits,
  newItemGroups,
  focusLineId,
  onAttachNewItem,
  onOpenLinkModal,
  onQtyUnitChange,
}: GenericCartListProps<T>) => {
  const fmt = useFormatNumber();
  const listRef = useRef<HTMLDivElement | null>(null);
  const hasNewLines = items.some(i => i.isNewItem === true);
  // Only built while a NEW line is on the bill and linking is wired up
  const matcher = useMemo(
    () => (onAttachNewItem && hasNewLines ? buildItemMatcher(availableItems) : undefined),
    [onAttachNewItem, hasNewLines, availableItems],
  );

  // After a quick-add: jump straight to the new line's price (phone keypad opens too).
  // Both layouts render an input; only the visible one (phone card or desktop row) gets focus.
  useEffect(() => {
    if (!focusLineId) return;
    const t = setTimeout(() => {
      const root = listRef.current;
      if (!root) return;
      const inputs = Array.from(root.querySelectorAll<HTMLInputElement>(`[data-price-for="${focusLineId}"]`));
      const visible = inputs.find(el => el.offsetParent !== null);
      if (visible) {
        visible.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        visible.focus();
      }
    }, 120);
    return () => clearTimeout(t);
  }, [focusLineId]);

  const setListRef = (el: HTMLDivElement | null) => {
    listRef.current = el;
    if (scrollRef) (scrollRef as React.MutableRefObject<HTMLDivElement | null>).current = el;
  };

  return (
    <div ref={setListRef} className="flex-1 overflow-y-auto space-y-1 sm:space-y-4 pb-2 px-1 pt-1 sm:pt-4">
      {items.length === 0 ? (
        <div className="flex flex-col items-center justify-center h-40 text-gray-400">
          <p>Cart is empty</p>
        </div>
      ) : (
        items.map((item) => {
          const currentBasePrice = Number(item[basePriceKey]) || 0;
          const currentDiscount = item.discount || 0;
          const currentDiscount2 = item.discount2 || 0;
          const priceAfterFirstDiscount = currentBasePrice * (1 - currentDiscount / 100);
          const priceAfterDiscount = priceAfterFirstDiscount * (1 - currentDiscount2 / 100);

          const calculatedRoundedPrice = (currentDiscount > 0)
            ? applyRounding(priceAfterDiscount, settings.enableRounding, settings.roundingInterval)
            : priceAfterDiscount;

          const qr = qtyRules(item);

          // Alternate unit: quantity hamesha base unit me store hoti hai.
          // Yahan sirf dikhane / type karne ka tareeka badalta hai.
          const alt = onQtyUnitChange ? qtyAltOf(item) : undefined;
          const usingAlt = !!alt && item.qtyUnit === alt.unit;
          const f = usingAlt ? alt!.rate : 1;
          // Bada pack (box): price/MRP selected unit ke hisaab se. Chhoti unit (kg ke saath gm): price per kg hi rehta hai
          const pf = f > 1 ? f : 1;
          // +/- ka step: bada pack = 1 pack, chhoti unit = 50 (50 gm / 50 ml / 50 cm)
          const altStep = f < 1 ? roundQty(50 * f) : f;
          const shownQty = usingAlt ? roundQty(item.quantity / f) : item.quantity;
          const setShownQty = (n: number) => {
            if (!usingAlt || (n as any) === '') return onQuantityChange(item.id, n);
            const base = n * f;
            // countable base (pcs) me kabhi fractional pcs nahi
            onQuantityChange(item.id, isLooseUnit(alt!.baseUnit) ? roundQty(base) : Math.round(base));
          };
          const canDecAlt = roundQty(item.quantity - altStep) >= Math.max(f, qr.minQty);
          const qtyUnitSelect = alt ? (
            <select
              value={usingAlt ? alt.unit : 'base'}
              onChange={(e) => onQtyUnitChange!(item.id, e.target.value)}
              disabled={!item.isEditable}
              title={`${item.quantity} ${alt.baseUnit}`}
              aria-label="Quantity unit"
              className="h-9 w-[58px] flex-shrink-0 rounded border border-slate-300 bg-white px-1 text-xs text-gray-700 focus:border-blue-500"
            >
              <option value="base">{alt.baseUnit}</option>
              <option value={alt.unit}>{alt.unit}</option>
            </select>
          ) : null;

          const displayPrice = item.customPrice !== undefined && item.customPrice !== null
            ? String(item.customPrice)
            : calculatedRoundedPrice.toFixed(2);

          // Alternate unit me price/MRP selected unit ke hisaab se dikhte hain (store base me hi hota hai)
          const shownPrice = pf !== 1 && displayPrice !== ''
            ? String(Math.round((parseFloat(displayPrice) || 0) * pf * 100) / 100)
            : displayPrice;
          const onShownPriceChange = (val: string) => {
            if (pf === 1 || val === '') return onCustomPriceChange(item.id, val);
            const n = parseFloat(val);
            onCustomPriceChange(item.id, isNaN(n) ? '' : String(n / pf));
          };

          // A quick-added item has no saved price to protect: its price is always typed here
          const isNewLine = item.isNewItem === true;
          const discountLocked = settings.lockDiscount || !item.isEditable || !!item.lockPricing;
          const priceLocked = isNewLine ? false : (settings.lockPrice || !item.isEditable || !!item.lockPricing);
          const pricePressProps = isNewLine ? {} : {
            onMouseDown: onPricePressStart,
            onMouseUp: onPricePressEnd,
            onMouseLeave: onPricePressEnd,
            onTouchStart: onPricePressStart,
            onTouchEnd: onPricePressEnd,
            onClick: onPriceClick,
          };
          const isZeroPrice = !isNewLine && displayPrice !== '' && Number(displayPrice) === 0;
          const isUnlinked = typeof item.name === 'string' && item.name.includes('(Not in DB)');
          // floating labels must match the card colour (yellow on NEW lines)
          const labelBg = isNewLine ? 'bg-amber-50' : 'bg-white';

          const netPrice = parseFloat(displayPrice) || 0;
          const lineSubtotal = Math.round(((netPrice + (Number(item.addOnAmount) || 0)) * (item.quantity || 1)) * 100) / 100;
          const handleDiscountChange = (val: string) => {
            if (val === '') {
              onDiscountChange(item.id, val);
              return;
            }
            const numVal = parseFloat(val);
            if (numVal > 100) {
              onDiscountChange(item.id, '100');
            } else {
              onDiscountChange(item.id, val);
            }
          };

          return (
            <div
              key={item.id}
              className={`relative rounded-sm border shadow-sm ${isNewLine ? '' : 'overflow-hidden'} ${isNewLine
                ? 'bg-amber-50 border-amber-300'
                : isZeroPrice
                  ? 'bg-red-50 border-red-200'
                  : isUnlinked
                    ? 'bg-yellow-50 border-yellow-300'
                    : 'bg-white border-gray-100'
                } ${!item.isEditable ? 'opacity-75' : ''}`}
            >

              {/* ════════════════════════════════════════
                  MOBILE / TABLET  (below md breakpoint)
                  3-row card layout
              ════════════════════════════════════════ */}
              <div className="sm:hidden">

                <div className="flex items-center justify-between px-2.5 pt-2 pb-1.5">
                  <div className="flex items-center gap-2 min-w-0 flex-1">

                    <button
                      onClick={() => onDeleteItem(item.id)}
                      disabled={!item.isEditable}
                      className=" flex items-center justify-center w-[26px] h-[26px] text-gray-400 hover:text-red-500 disabled:text-gray-200 disabled:cursor-not-allowed z-20"
                    >
                      <FiTrash2 size={14} />
                    </button>


                    {isNewLine && onNewItemFieldChange ? (
                      <>
                        <span
                          className="text-[10px] font-bold tracking-wide uppercase bg-amber-500 text-white px-1.5 py-0.5 rounded-sm flex-shrink-0"
                          title="New item: saved to your items when this bill is saved"
                        >
                          New
                        </span>
                        <NewItemNameField
                          item={item}
                          matcher={matcher}
                          onChange={(v) => onNewItemFieldChange(item.id, 'name', v)}
                          onAttach={onAttachNewItem ? (picked) => onAttachNewItem(item.id, picked) : undefined}
                        />
                      </>
                    ) : (
                      <>
                        <div className="min-w-0">
                          <h3
                            className={`font-semibold text-gray-800 text-sm ${onNameClick ? 'cursor-pointer hover:text-blue-600' : ''}`}
                            title={item.name}
                            onClick={onNameClick ? () => onNameClick(item) : undefined}
                          >
                            {item.name.slice(0, 30) || 'Unnamed Item'}
                          </h3>
                          {item.addOnText && (
                            <p
                              className={`m-0 mt-0.5 text-[11px] leading-[14px] text-blue-600 [overflow-wrap:anywhere] ${onNameClick ? 'cursor-pointer' : ''}`}
                              onClick={onNameClick ? () => onNameClick(item) : undefined}
                            >
                              + {item.addOnText}
                            </p>
                          )}
                        </div>
                        {item.tierLabel && (
                          <span className="text-[9px] bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded-sm font-semibold flex-shrink-0">
                            {item.tierLabel}
                          </span>
                        )}
                        {item.unit ? (
                          <span className="text-[11px] text-gray-400 flex-shrink-0">{item.unit}</span>
                        ) : null}
                      </>
                    )}
                  </div>


                  <div className="flex items-center gap-1 flex-shrink-0 ml-3">
                    <div className="flex flex-col items-end gap-0.5">
                      <span className="text-[10px] text-gray-500 leading-none">Subtotal</span>
                      <span className="text-xs text-gray-500 leading-none">
                        ₹{lineSubtotal.toLocaleString('en-IN')}
                      </span>
                    </div>
                    {!isNewLine && onOpenEditDrawer && <ShowWrapper requiredPermission={Permissions.ViewTransactions}>
                      <button
                        onClick={() => {
                          const originalItem = availableItems.find(a => a.id === item.productId || a.id === item.id);
                          if (originalItem) onOpenEditDrawer?.(originalItem);
                          else if (onItemNotFound) onItemNotFound(item);
                          else setModal({ message: "Original item not found.", type: State.ERROR });
                        }}
                        className="flex items-center justify-center w-[26px] h-[26px] text-gray-400 hover:text-blue-600 disabled:text-gray-200 disabled:cursor-not-allowed z-20"
                      >
                        <FiEdit size={14} />
                      </button>
                    </ShowWrapper>}
                  </div>
                </div>

                {/* Row 2: MRP | Disc% | Net Price | Qty */}
                <div className={`border-t ${isNewLine ? 'border-amber-200' : 'border-gray-100'} px-2 py-2 flex items-center gap-1 flex-nowrap overflow-x-auto`}>

                  {!settings.hideMrp && (
                    <div className="flex flex-col items-center flex-shrink-0 min-w-[34px]">
                      <span className="text-[9px] text-gray-500 leading-none mb-0.5">{priceLabel}</span>
                      <span className="text-[9px] text-gray-500 leading-none">₹{(currentBasePrice * pf).toFixed()}</span>
                    </div>
                  )}

                  {settings.enableItemWiseDiscount && (
                    <div
                      className="relative w-13 flex-shrink-0"
                      onMouseDown={onDiscountPressStart}
                      onMouseUp={onDiscountPressEnd}
                      onMouseLeave={onDiscountPressEnd}
                      onTouchStart={onDiscountPressStart}
                      onTouchEnd={onDiscountPressEnd}
                      onClick={onDiscountClick}
                    >
                      <label className={`absolute -top-1 left-2 ${labelBg} px-1 text-[10px] text-gray-500 leading-none z-10`}>Disc%</label>                      <FloatingInput
                        value={item.discount !== undefined ? String(item.discount) : ''}
                        onChange={handleDiscountChange}
                        onBlur={() => {
                          if ((item.discount as any) === '' || item.discount === undefined) {
                            onDiscountChange(item.id, 0);
                          }
                        }}
                        locked={discountLocked}
                        placeholder="0"
                        className={`w-full px-1 py-1 text-center text-sm border border-slate-300 rounded h-9 ${discountLocked ? 'bg-gray-50 cursor-not-allowed' : 'focus:border-blue-500'
                          }`}
                      />
                    </div>
                  )}
                  {settings.enableItemWiseDiscount && settings.enableDiscount2 && (
                    <div className="relative w-13 flex-shrink-0">
                      <label className={`absolute -top-1 left-2 ${labelBg} px-1 text-[10px] text-gray-500 leading-none z-10`}>Disc2%</label>
                      <FloatingInput
                        value={item.discount2 !== undefined ? String(item.discount2) : ''}
                        onChange={(val) => onDiscount2Change(item.id, val)}
                        onBlur={() => {
                          if ((item.discount2 as any) === '' || item.discount2 === undefined) {
                            onDiscount2Change(item.id, 0);
                          }
                        }}
                        locked={discountLocked}
                        placeholder="0"
                        className={`w-full px-1 py-1 text-center text-sm border border-slate-300 rounded h-9 ${discountLocked ? 'bg-gray-50 cursor-not-allowed' : 'focus:border-blue-500'
                          }`}
                      />
                    </div>
                  )}
                  <div
                    className="relative flex-1 min-w-[70px]"
                    {...pricePressProps}
                  >
                    <label className={`absolute -top-1 left-3.5 ${labelBg} px-1 text-[10px] text-gray-500 leading-none z-10`}>Net Price</label>
                    <div className={`flex items-center border border-slate-300 rounded px-2 h-9 ${priceLocked ? 'bg-gray-50' : ''}`}>
                      <span className="text-xs text-gray-500 mr-1">₹</span>
                      <FloatingInput
                        value={shownPrice}
                        onChange={onShownPriceChange}
                        onBlur={() => {
                          if (displayPrice === '' || item.customPrice === '') {
                            onCustomPriceChange(item.id, String(calculatedRoundedPrice));
                          }
                          onCustomPriceBlur(item.id);
                        }}
                        locked={priceLocked}
                        data-price-for={item.id}
                        className="w-full text-sm text-right"
                      />
                    </div>
                  </div>

                  <div
                    className="flex items-center border border-slate-300 rounded h-9 flex-shrink-0 transition-[width] duration-150"
                    style={{ width: getQtyWidth(shownQty) }}
                  >
                    <button
                      onClick={() => onQuantityChange(item.id, usingAlt ? roundQty(item.quantity - altStep) : qr.dec(item.quantity))}
                      disabled={(usingAlt ? !canDecAlt : !qr.canDec(item.quantity)) || !item.isEditable}
                      className="text-gray-600 hover:bg-gray-100 disabled:text-gray-300 disabled:cursor-not-allowed text-lg leading-none flex items-center justify-center h-full w-6 flex-shrink-0 border-r border-slate-300"
                    >−</button>
                    <div className="flex-1 min-w-0 h-full flex items-center justify-center">
                      <FloatingInput
                        value={String(shownQty)}
                        onChange={(val) => {
                          const num = parseFloat(val);
                          setShownQty(isNaN(num) ? '' as any : num);
                        }}
                        onBlur={() => {
                          if (!item.quantity || item.quantity < qr.minQty) {
                            onQuantityChange(item.id, qr.resetTo);
                          }
                        }}
                        locked={!item.isEditable}
                        className="w-full min-w-0 text-center text-sm font-semibold"
                      />
                    </div>
                    <button
                      onClick={() => onQuantityChange(item.id, usingAlt ? roundQty(item.quantity + altStep) : qr.inc(item.quantity))}
                      disabled={!item.isEditable}
                      className="text-gray-600 hover:bg-gray-100 disabled:text-gray-300 disabled:cursor-not-allowed text-lg leading-none flex items-center justify-center h-full w-6 flex-shrink-0 border-l border-slate-300"
                    >+</button>
                  </div>
                  {qtyUnitSelect}

                </div>
              </div>

              {/* ════════════════════════════════════════
                  DESKTOP  (md and above)
                  Single row: trash | name+edit | MRP | Disc% | Net Price | Subtotal | Qty
              ════════════════════════════════════════ */}
              <div className={`hidden sm:flex items-center gap-2 px-3 py-2.5 ${isNewLine ? 'bg-amber-50' : 'bg-white'}`}>



                {/* Trash */}
                <button
                  onClick={() => onDeleteItem(item.id)}
                  disabled={!item.isEditable}
                  className="flex items-center justify-center w-[28px] h-[28px] text-gray-400  hover:text-red-500 disabled:text-gray-200 disabled:cursor-not-allowed transition-colors flex-shrink-0"
                >
                  <FiTrash2 size={16} />
                </button>

                {/* Name + unit + edit */}
                <div className="flex items-center gap-1.5 flex-1 min-w-0">
                  {isNewLine && onNewItemFieldChange ? (
                    <>
                      <span
                        className="text-[10px] font-bold tracking-wide uppercase bg-amber-500 text-white px-1.5 py-0.5 rounded-sm flex-shrink-0"
                        title="New item: saved to your items when this bill is saved"
                      >
                        New
                      </span>
                      <NewItemNameField
                        item={item}
                        matcher={matcher}
                        onChange={(v) => onNewItemFieldChange(item.id, 'name', v)}
                        onAttach={onAttachNewItem ? (picked) => onAttachNewItem(item.id, picked) : undefined}
                      />
                    </>
                  ) : (
                    <div className="min-w-0 flex flex-col">
                      <span
                        className={`text-sm font-medium text-gray-800 truncate ${onNameClick ? 'cursor-pointer hover:text-blue-600' : ''}`}
                        onClick={onNameClick ? () => onNameClick(item) : undefined}
                      >
                        {item.name ? renderItemName(item.name) : 'Unnamed Item'}
                      </span>
                      {item.addOnText && (
                        <span
                          className={`text-[11px] leading-[14px] text-blue-600 truncate ${onNameClick ? 'cursor-pointer' : ''}`}
                          title={item.addOnText}
                          onClick={onNameClick ? () => onNameClick(item) : undefined}
                        >
                          + {item.addOnText}
                        </span>
                      )}
                    </div>
                  )}
                  {item.tierLabel && (
                    <span className="text-[9px] bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded-sm font-semibold flex-shrink-0">
                      {item.tierLabel}
                    </span>
                  )}
                  {item.unit && (
                    <span className="text-[11px] text-gray-400 flex-shrink-0">{item.unit}</span>
                  )}
                  {!isNewLine && onOpenEditDrawer && <ShowWrapper requiredPermission={Permissions.ViewTransactions}>
                    <button
                      onClick={() => {
                        const originalItem = availableItems.find(a => a.id === item.productId || a.id === item.id);
                        if (originalItem) onOpenEditDrawer?.(originalItem);
                        else if (onItemNotFound) onItemNotFound(item);
                        else setModal({ message: "Original item not found.", type: State.ERROR });
                      }}
                      className="text-gray-400 hover:text-blue-600 flex-shrink-0 ml-0.5"
                    >
                      <FiEdit size={16} />
                    </button>
                  </ShowWrapper>}

                </div>

                {/* MRP — label above amount */}
                {!settings.hideMrp && (
                  <div className="flex flex-col items-center flex-shrink-0 min-w-[36px]">
                    <span className="text-[10px] text-gray-500 leading-none mb-0.5">{priceLabel}</span>
                    <span className="text-xs text-gray-500 leading-none">₹{fmt(currentBasePrice * pf, 0)}</span>
                  </div>
                )}

                {/* Disc% — floating label box */}
                {settings.enableItemWiseDiscount && (
                  <div
                    className="relative w-14 flex-shrink-0"
                    onMouseDown={onDiscountPressStart}
                    onMouseUp={onDiscountPressEnd}
                    onMouseLeave={onDiscountPressEnd}
                    onTouchStart={onDiscountPressStart}
                    onTouchEnd={onDiscountPressEnd}
                    onClick={onDiscountClick}
                  >
                    <label className={`absolute -top-1 left-2 ${labelBg} px-1 text-[10px] text-gray-500 leading-none z-10`}>Disc%</label>
                    <FloatingInput
                      value={item.discount !== undefined ? String(item.discount) : ''}
                      onChange={(val) => onDiscountChange(item.id, val)}
                      onBlur={() => {
                        if ((item.discount as any) === '' || item.discount === undefined) {
                          onDiscountChange(item.id, 0);
                        }
                      }}
                      locked={discountLocked}
                      placeholder="0"
                      className={`w-full px-1 py-1 text-center text-sm border border-slate-300 rounded h-9 ${discountLocked ? 'bg-gray-50 cursor-not-allowed' : 'focus:border-blue-500'
                        }`}
                    />
                  </div>
                )}
                {/* Disc2% — floating label box */}
                {settings.enableItemWiseDiscount && settings.enableDiscount2 && (
                  <div className="relative w-14 flex-shrink-0">
                    <label className={`absolute -top-1 left-2 ${labelBg} px-1 text-[10px] text-gray-500 leading-none z-10`}>Disc2%</label>
                    <FloatingInput
                      value={item.discount2 !== undefined ? String(item.discount2) : ''}
                      onChange={(val) => onDiscount2Change(item.id, val)}
                      onBlur={() => {
                        if ((item.discount2 as any) === '' || item.discount2 === undefined) {
                          onDiscount2Change(item.id, 0);
                        }
                      }}
                      locked={discountLocked}
                      placeholder="0"
                      className={`w-full px-1 py-1 text-center text-sm border border-slate-300 rounded h-9 ${discountLocked ? 'bg-gray-50 cursor-not-allowed' : 'focus:border-blue-500'
                        }`}
                    />
                  </div>
                )}
                {/* Net Price — floating label box */}
                <div
                  className="relative w-24 flex-shrink-0"
                  {...pricePressProps}
                >
                  <label className={`absolute -top-1 left-3.5 ${labelBg} px-1 text-[10px] text-gray-500 leading-none z-10`}>Net Price</label>
                  <div className={`flex items-center border border-slate-300 rounded px-2 h-9 ${priceLocked ? 'bg-gray-50' : ''}`}>
                    <span className="text-xs text-gray-500 mr-1">₹</span>
                    <FloatingInput
                      value={shownPrice}
                      onChange={onShownPriceChange}
                      onBlur={() => {
                        if (displayPrice === '' || item.customPrice === '') {
                          onCustomPriceChange(item.id, String(calculatedRoundedPrice));
                        }
                        onCustomPriceBlur(item.id);
                      }}
                      locked={priceLocked}
                      data-price-for={item.id}
                      className="w-full text-sm text-right"
                    />
                  </div>
                </div>

                {/* Qty selector */}
                {/* Qty selector */}
                <div
                  className="flex items-center border border-slate-300 rounded h-9 flex-shrink-0 transition-[width] duration-150"
                  style={{ width: getQtyWidth(shownQty) }}
                >
                  <button
                    onClick={() => {
                      if (usingAlt) { onQuantityChange(item.id, roundQty(item.quantity - altStep)); return; }
                      const step = 1;
                      const moq = Number(item.moq) || 1;
                      const currentQty = item.quantity || step;

                      const nextQty = currentQty - step;
                      onQuantityChange(item.id, Math.max(moq, nextQty));
                    }}
                    disabled={(usingAlt ? !canDecAlt : item.quantity <= (Number(item.moq) || 1)) || !item.isEditable}
                    className="text-gray-600 hover:bg-gray-100 disabled:text-gray-300 disabled:cursor-not-allowed text-lg leading-none flex items-center justify-center h-full w-6 flex-shrink-0 border-r border-slate-300"
                  >−</button>
                  <div className="flex-1 min-w-0 h-full flex items-center justify-center">
                    <FloatingInput value={String(shownQty)} onChange={(val) => { const num = parseFloat(val); setShownQty(isNaN(num) ? '' as any : num); }}
                      onBlur={() => {
                        if (!item.quantity || item.quantity < qr.minQty) {
                          onQuantityChange(item.id, qr.resetTo);
                        }
                      }}
                      locked={!item.isEditable}
                      className="w-full min-w-0 text-center text-sm font-semibold"
                    />
                  </div>
                  <button
                    onClick={() => {
                      const step = usingAlt ? altStep : 1;
                      onQuantityChange(item.id, roundQty((item.quantity || step) + step));
                    }}
                    disabled={!item.isEditable}
                    className="text-gray-600 hover:bg-gray-100 disabled:text-gray-300 disabled:cursor-not-allowed text-lg leading-none flex items-center justify-center h-full w-6 flex-shrink-0 border-l border-slate-300"
                  >+</button>
                </div>
                {qtyUnitSelect}
                {/* Subtotal — label above amount, after Net Price */}
                <div className="flex flex-col items-center flex-shrink-0 min-w-[64px]">
                  <span className="text-[10px] text-gray-500 leading-none mb-0.5">Subtotal</span>
                  <span className="text-xs text-gray-500 leading-none">
                    ₹{lineSubtotal.toLocaleString('en-IN')}
                  </span>
                </div>


              </div>
              {isNewLine && onNewItemFieldChange && (
                <NewItemStrip
                  item={item}
                  extraPrice={newItemExtraPrice}
                  units={newItemUnits}
                  groups={newItemGroups}
                  onChange={(field, value) => onNewItemFieldChange(item.id, field, value)}
                  matcher={matcher}
                  suggestion={item.scanSuggestionId ? availableItems.find(a => a.id === item.scanSuggestionId) : undefined}
                  onAttach={onAttachNewItem ? (picked) => onAttachNewItem(item.id, picked) : undefined}
                  onOpenLink={onOpenLinkModal ? () => onOpenLinkModal(item as T) : undefined}
                />
              )}
              {(Array.isArray(item.priceFlag) ? item.priceFlag : item.priceFlag ? [item.priceFlag] : [])
                .map((f, idx) => <PriceFlag key={idx} flag={f} />)}
            </div>

          );
        })
      )}
    </div >
  );
};