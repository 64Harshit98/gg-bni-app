import { useState, useEffect, useMemo, useRef } from 'react';
import type { Item, PriceTier } from '../../../../constants/models';
import { isLooseUnit, roundQty } from '../../../../constants/models';
import { State } from '../../../../enums';
import { applyPurchaseRounding } from '../purchase.calculations';
import type { PurchaseItem } from '../purchase.types';
import { MANUAL_PRICE_SKIP, withoutSupplierPrice } from '../../../utils/customerPricing';
import {
    discountFromPrice,
    isNewItemLine,
    newTempProductId,
    normalizeItemName,
    type NewItemField,
    type QuickItemDetails,
} from '../../../../lib/quickAddItems';

interface UsePurchaseCartParams {
    isEditMode: boolean;
    purchaseSettings: any;
    items: PurchaseItem[];
    setItems: React.Dispatch<React.SetStateAction<PurchaseItem[]>>;
    availableItems: Item[];
    setAvailableItems: React.Dispatch<React.SetStateAction<Item[]>>;
    setModal: (modal: { message: string; type: State } | null) => void;
    companyId?: string;
}

// Owns item/cart management — moved verbatim from Purchase.tsx: the
// localStorage draft-save effect, cartItemsAdapter, addItemToCart (the
// base-price resolution here prefers masterPurchasePrice first then mrp —
// see the divergence note at the top of purchase.calculations.ts, preserved
// exactly), the price/discount/discount2/blur handlers (which call
// applyPurchaseRounding from ../purchase.calculations), quantity/delete
// handlers, clear-cart confirm, the duplicate-item-prompt flow, the
// item-edit-drawer flow, and the grid category/sort/search state — all kept
// in this single hook rather than split out, mirroring useSalesCart's
// grouping rationale (the grid state and cart-mutation handlers both
// read/write `items`).
//
// NOTE ON `items`/`setItems`: unlike useSalesCart, this hook does NOT create
// the `items` useState itself — it's lifted to Purchase.tsx and threaded in
// as a param instead. Reason: Purchase.tsx's single combined data-fetch
// effect (in usePurchaseCatalogueAndSettings) needs `setItems` to hydrate the
// cart when editing an existing purchase, while THIS hook's grid memos
// (categories/sortedGridItems) and handleSaveSuccess need
// `availableItems`/`setAvailableItems` FROM that same catalogue hook. That's
// a genuine two-way value dependency (not just a setter each way) — catalogue
// needs cart's setItems, cart needs catalogue's availableItems VALUE — so
// neither hook can be called strictly before the other while each owns its
// half. Lifting the one shared piece of state (`items`) to the component
// (which calls catalogue first, then this hook) breaks the cycle: catalogue
// gets `setItems` as a plain param (no ordering issue, it's just a setter),
// and this hook gets both `items` and catalogue's `availableItems` as
// ordinary params. Behavior is unchanged from the original single-component
// version — only which file declares the `useState` call for `items`.
export const usePurchaseCart = ({
    isEditMode,
    purchaseSettings,
    items,
    setItems,
    availableItems,
    setAvailableItems,
    setModal,
    companyId,
}: UsePurchaseCartParams) => {
    const cartListRef = useRef<HTMLDivElement>(null);

    const [selectedCategory, setSelectedCategory] = useState<string>('All');
    const [gridSearchQuery, setGridSearchQuery] = useState<string>('');
    const [cartSearchQuery, setCartSearchQuery] = useState<string>('');
    const [sortOrder, setSortOrder] = useState<'az' | 'za' | 'price_asc' | 'price_desc'>('az');

    const [duplicateItemPrompt, setDuplicateItemPrompt] = useState<{ item: Item; existingCount: number; tier?: PriceTier } | null>(null);

    const [selectedItemForEdit, setSelectedItemForEdit] = useState<Item | null>(null);
    const [isItemDrawerOpen, setIsItemDrawerOpen] = useState(false);

    const [showClearCartConfirm, setShowClearCartConfirm] = useState(false);

    useEffect(() => {
        if (!isEditMode && companyId) {
            localStorage.setItem(`purchase_cart_draft_${companyId}`, JSON.stringify(items));
        }
    }, [items, isEditMode, companyId]);

    const cartItemsAdapter = useMemo(() => {
        const mapped = items.map(item => ({
            ...item,
            purchasePrice: Number(item.purchasePrice || 0),
            customPrice: item.purchasePrice,
            // GenericCartList will display this as "Discount"
            discount: item.purchasediscount ?? item.discount ?? 0,
            discount2: item.purchasediscount2 ?? 0,
            isEditable: item.isEditable ?? true
        }));
        const q = cartSearchQuery.trim().toLowerCase();
        if (!q) return mapped;

        // 👈 NEW: same "search bumps result to top" behavior as the Orders page search
        return [...mapped].sort((a, b) => {
            const aMatch = (a.name || '').toLowerCase().includes(q);
            const bMatch = (b.name || '').toLowerCase().includes(q);
            if (aMatch && !bMatch) return -1;
            if (!aMatch && bMatch) return 1;
            return 0; // keep original relative order otherwise
        });
    }, [items, cartSearchQuery]);

    // --- LOGIC 1: ADD ITEM ---
    const addItemToCart = (itemToAdd: Item, tier?: PriceTier) => {
        if (!itemToAdd || !itemToAdd.id) {
            setModal({ message: "Cannot add invalid item.", type: State.ERROR });
            return;
        }

        const resolvedTax = itemToAdd.tax ?? itemToAdd.taxRate ?? 0;

        // 👇 NEW: tier ki apni purchase price/mrp/discount use karo agar diya gaya hai
        const mrp = Number((tier?.mrp ?? itemToAdd.mrp) || 0);
        const masterPurchasePrice = Number((tier?.purchasePrice ?? itemToAdd.purchasePrice) || 0);
        const masterPurchaseDiscount = (tier?.purchasediscount ?? (itemToAdd as any).purchasediscount) || 0;
        const globalDefaultDiscount = purchaseSettings?.defaultDiscount ?? 0;

        let finalNetPrice = 0;
        let calculatedDiscount = 0;

        // 2. Logic Implementation
        if (masterPurchasePrice > 0) {
            // Priority 1: Master Purchase Price exists
            finalNetPrice = masterPurchasePrice;
            if (mrp > 0) {
                calculatedDiscount = ((mrp - masterPurchasePrice) / mrp) * 100;
            }
        } else if (mrp > 0) {
            finalNetPrice = mrp;
            calculatedDiscount = 0;
            if (masterPurchaseDiscount > 0) {
                // Priority 2: Master Purchase Discount exists
                calculatedDiscount = masterPurchaseDiscount;
                finalNetPrice = mrp * (1 - (masterPurchaseDiscount / 100));
            } else if (globalDefaultDiscount > 0) {
                // Priority 3: Global Default Discount exists
                calculatedDiscount = globalDefaultDiscount;
                finalNetPrice = mrp * (1 - (globalDefaultDiscount / 100));
            }
        }
        else {
            // No MRP, no purchase price — fall back to salesPrice as base
            const salesPriceBase = Number((itemToAdd as any).salesPrice || 0);
            if (masterPurchaseDiscount > 0 && salesPriceBase > 0) {
                calculatedDiscount = masterPurchaseDiscount;
                finalNetPrice = salesPriceBase * (1 - (masterPurchaseDiscount / 100));
            } else if (globalDefaultDiscount > 0 && salesPriceBase > 0) {
                calculatedDiscount = globalDefaultDiscount;
                finalNetPrice = salesPriceBase * (1 - (globalDefaultDiscount / 100));
            } else {
                // Truly no data — default to salesPrice as-is or 0
                calculatedDiscount = 0;
                finalNetPrice = salesPriceBase;
            }
        }

        const newItemToInsert = {
            id: crypto.randomUUID(),
            productId: itemToAdd.id!,
            name: itemToAdd.name || 'Unnamed Item',
            unit: itemToAdd.unit || '',
            unitConversion: itemToAdd.unitConversion ?? null,
            purchasePrice: finalNetPrice,
            originalPurchasePrice: masterPurchasePrice,
            mrp: mrp,
            barcode: tier?.barcode || itemToAdd.barcode || '',
            quantity: 1,
            unitMultiplier: 1,
            discount: parseFloat(calculatedDiscount.toFixed(2)),
            purchasediscount: parseFloat(calculatedDiscount.toFixed(2)),
            purchasediscount2: 0,
            taxRate: resolvedTax,
            stock: itemToAdd.stock || (itemToAdd as any).Stock || 0,
            isEditable: true,
            addedAt: Date.now(),
            tierId: tier?.id,                                            // 👈 NEW
            tierLabel: tier?.label,                                      // 👈 NEW
            tierQuantity: tier?.quantity || itemToAdd.unitMultiplier || 1, // 👈 NEW
        };

        setItems((prevItems) => {
            // Check the setting, default to 'top' if undefined
            const order = purchaseSettings?.cartInsertionOrder || 'top';
            const newList = order === 'bottom'
                ? [...prevItems, newItemToInsert]
                : [newItemToInsert, ...prevItems];

            // Auto-scroll after state update
            setTimeout(() => {
                if (cartListRef.current) {
                    if (order === 'bottom') {
                        cartListRef.current.scrollTo({ top: cartListRef.current.scrollHeight, behavior: 'smooth' });
                    } else {
                        cartListRef.current.scrollTo({ top: 0, behavior: 'smooth' });
                    }
                }
            }, 50);

            return newList;
        });
    };

    // --- QUICK-ADD: an item that isn't in the catalogue yet ---
    // The line is created blank (or with the sheet's details) and the item itself
    // is only written to the catalogue when the purchase is saved (usePurchasePayment).
    const rateOfNewLine = (mrp: number, rate: number) => {
        const d = discountFromPrice(mrp, rate);
        return { purchasePrice: rate, originalPurchasePrice: 0, discount: d, purchasediscount: d, purchasediscount2: 0 };
    };

    const handleQuickAddItem = (rawName: string, details?: Partial<QuickItemDetails>): string | null => {
        const name = (details?.name ?? rawName ?? '').trim().replace(/\s+/g, ' ');
        if (!name) return null;

        const existing = items.find(i => isNewItemLine(i) && normalizeItemName(i.name) === normalizeItemName(name));
        if (existing && !details) {
            setItems(prev => prev.map(i => i.id === existing.id ? { ...i, quantity: (Number(i.quantity) || 0) + 1 } : i));
            setGridSearchQuery('');
            return existing.id;
        }

        const mrp = Number(details?.mrp) || 0;
        const lineId = crypto.randomUUID();
        const newLine: PurchaseItem = {
            id: lineId,
            productId: newTempProductId(),
            isNewItem: true,
            name,
            unit: 'pcs',
            mrp,
            ...rateOfNewLine(mrp, Number(details?.price) || 0),
            salesPrice: Number(details?.extraPrice) || 0,
            barcode: '',
            quantity: Math.max(1, Number(details?.quantity) || 1),
            unitMultiplier: 1,
            taxRate: Number(details?.tax ?? 0) || 0,
            stock: 0,
            isEditable: true,
            addedAt: Date.now(),
            tierQuantity: 1,
        };

        setItems(prev => {
            const order = purchaseSettings?.cartInsertionOrder || 'top';
            setTimeout(() => {
                if (cartListRef.current) {
                    cartListRef.current.scrollTo({
                        top: order === 'bottom' ? cartListRef.current.scrollHeight : 0,
                        behavior: 'smooth',
                    });
                }
            }, 50);
            return order === 'bottom' ? [...prev, newLine] : [newLine, ...prev];
        });
        setGridSearchQuery('');
        return lineId;
    };

    // Inline NEW strip edits (name / MRP / GST / sale price)
    const handleNewItemFieldChange = (id: string, field: NewItemField, value: string) => {
        setItems(prev => prev.map(i => {
            if (i.id !== id || !isNewItemLine(i)) return i;
            if (field === 'name') return { ...i, name: value };
            const n = parseFloat(value);
            const v = Number.isFinite(n) ? n : 0;
            if (field === 'tax') return { ...i, taxRate: v };
            if (field === 'extraPrice') return { ...i, salesPrice: v };
            // MRP: a rate that's empty (or was just following the MRP) takes the MRP;
            // otherwise the rate stays and the discount is worked out from it
            const rate = Number(i.purchasePrice) || 0;
            const followsMrp = rate <= 0 || rate === (Number(i.mrp) || 0);
            return { ...i, mrp: v, ...rateOfNewLine(v, followsMrp ? v : rate) };
        }));
    };

    // QuickItemSheet "Save" on an existing NEW line
    const applyNewItemDetails = (id: string, d: QuickItemDetails) => {
        setItems(prev => prev.map(i => i.id === id && isNewItemLine(i)
            ? {
                ...i,
                name: d.name.trim().replace(/\s+/g, ' '),
                mrp: d.mrp,
                ...rateOfNewLine(d.mrp, d.price),
                taxRate: d.tax,
                salesPrice: d.extraPrice,
                quantity: Math.max(1, d.quantity || 1),
            }
            : i));
    };

    // NEW line → an item that's already in the catalogue (picked from the name box).
    // A rate already on the line (scanned from the bill, or typed) is the real cost and
    // stays; the MRP comes from the catalogue and the discount is worked out again.
    // A line with no rate yet takes the catalogue's purchase pricing, like a search add.
    const attachLineToItem = (lineId: string, picked: Item) => {
        const inv = picked as any;
        setItems(prev => prev.map(line => {
            if (line.id !== lineId) return line;
            const invMrp = Number(inv.mrp) || 0;
            const invCost = Number(inv.purchasePrice) || 0;
            const lineRate = Number(line.purchasePrice) || 0;

            let mrp: number, rate: number, disc: number;
            if (lineRate > 0) {
                rate = lineRate;
                mrp = invMrp > 0 ? invMrp : (Number(line.mrp) || 0);
                disc = discountFromPrice(mrp, rate);
            } else if (invCost > 0) {
                rate = invCost;
                mrp = invMrp;
                disc = discountFromPrice(mrp, rate);
            } else {
                const d = Number(inv.purchasediscount) || purchaseSettings?.defaultDiscount || 0;
                const base = invMrp > 0 ? invMrp : (Number(inv.salesPrice) || 0);
                mrp = invMrp;
                disc = d;
                rate = parseFloat((base * (1 - d / 100)).toFixed(2));
            }

            const next: PurchaseItem = {
                ...line,
                productId: picked.id!,
                name: picked.name || line.name,
                unit: picked.unit || line.unit,
                barcode: picked.barcode || '',
                mrp,
                purchasePrice: rate,
                originalPurchasePrice: invCost,
                discount: disc,
                purchasediscount: disc,
                purchasediscount2: 0,
                taxRate: inv.tax ?? inv.taxRate ?? line.taxRate ?? 0,
                stock: inv.stock || inv.Stock || 0,
            };
            delete next.isNewItem;
            delete next.scanSuggestionId;
            delete next.salesPrice;
            return next;
        }));
    };

    // --- LOGIC 2: HANDLE PRICE CHANGE (Typing) ---
    const handlePriceChange = (id: string, val: string) => {
        if (val === '' || /^[0-9]*\.?[0-9]*$/.test(val)) {
            setItems(prev => prev.map(item =>
                item.id === id ? { ...item, purchasePrice: val } : item
            ));
        }
    };

    // A hand-edited rate is the user's call: drop any supplier-price tag and never
    // auto-apply the supplier's fixed price over it.
    const asManualRate = (line: PurchaseItem): PurchaseItem =>
        ({ ...withoutSupplierPrice(line), supplierPriceSkip: MANUAL_PRICE_SKIP });

    // --- LOGIC 3: HANDLE DISCOUNT CHANGE (Calc Price from MRP) ---
    const handleDiscountChange = (id: string, v: number | string) => {
        const n = typeof v === 'string' ? parseFloat(v) : v;
        const safeDiscount = isNaN(n) ? 0 : n;

        setItems(prev => prev.map(i => {
            if (i.id === id) {
                const basePrice = (i.mrp && i.mrp > 0) ? i.mrp : (i.originalPurchasePrice || 0);
                const safeDiscount2 = i.purchasediscount2 || 0;

                let newPrice = basePrice * (1 - safeDiscount / 100) * (1 - safeDiscount2 / 100);

                const isRoundingEnabled = purchaseSettings?.roundingOff ?? true;
                newPrice = applyPurchaseRounding(newPrice, isRoundingEnabled);

                return {
                    ...asManualRate(i),
                    discount: safeDiscount,
                    purchasediscount: safeDiscount,
                    purchasePrice: newPrice
                };
            }
            return i;
        }));
    };
    // --- LOGIC 3B: HANDLE SECOND DISCOUNT CHANGE (Compound on top of first discount) ---
    const handleDiscount2Change = (id: string, v: number | string) => {
        const n = typeof v === 'string' ? parseFloat(v) : v;
        const safeDiscount2 = isNaN(n) ? 0 : n;

        setItems(prev => prev.map(i => {
            if (i.id === id) {
                const basePrice = (i.mrp && i.mrp > 0) ? i.mrp : (i.originalPurchasePrice || 0);
                const safeDiscount = i.discount || i.purchasediscount || 0;

                let newPrice = basePrice * (1 - safeDiscount / 100) * (1 - safeDiscount2 / 100);

                const isRoundingEnabled = purchaseSettings?.roundingOff ?? true;
                newPrice = applyPurchaseRounding(newPrice, isRoundingEnabled);

                return {
                    ...asManualRate(i),
                    purchasediscount2: safeDiscount2,
                    purchasePrice: newPrice
                };
            }
            return i;
        }));
    };

    // --- LOGIC 4: HANDLE PRICE BLUR (Calc Discount from MRP) ---
    const handlePriceBlur = (id: string) => {
        setItems(prev => prev.map(i => {
            if (i.id === id) {
                const currentPriceVal = parseFloat(String(i.purchasePrice));

                if (i.purchasePrice === '' || isNaN(currentPriceVal)) {
                    return { ...i, purchasePrice: 0 };
                }

                let d = 0;
                const basePrice = (i.mrp && i.mrp > 0) ? i.mrp : (i.originalPurchasePrice || 0);

                if (basePrice > 0) {
                    d = ((basePrice - currentPriceVal) / basePrice) * 100;
                }

                const finalDiscount = parseFloat(d.toFixed(2));

                // purchasediscount2 left as-is intentionally; only discount1 is recalculated from manual price
                // Blur without a real change keeps the supplier price tag
                const unchanged = i.supplierPricingFor !== undefined
                    && Math.abs(currentPriceVal - Number(i.purchasePrice)) < 0.001
                    && typeof i.purchasePrice === 'number';
                return {
                    ...(unchanged ? i : asManualRate(i)),
                    purchasePrice: currentPriceVal,
                    discount: finalDiscount,
                    purchasediscount: finalDiscount
                };
            }
            return i;
        }));
    };

    const categories = useMemo(() => {
        const groups = new Set(availableItems.map(i => i.itemGroupId || 'uncategorized'));
        return ['All', ...Array.from(groups).sort()];
    }, [availableItems]);
    const sortedGridItems = useMemo(() => {
        const filtered = availableItems.filter(item => {
            const itemGroupId = item.itemGroupId || 'uncategorized';
            const matchesCategory = selectedCategory === 'All' || itemGroupId === selectedCategory;
            const matchesSearch = gridSearchQuery === '' ||
                item.name.toLowerCase().includes(gridSearchQuery.toLowerCase()) ||
                item.barcode?.includes(gridSearchQuery);
            return matchesCategory && matchesSearch;
        });

        const sortFn = (a: Item, b: Item) => {
            switch (sortOrder) {
                case 'az': return a.name.localeCompare(b.name);
                case 'za': return b.name.localeCompare(a.name);
                case 'price_asc': return (a.purchasePrice || a.mrp || 0) - (b.purchasePrice || b.mrp || 0);
                case 'price_desc': return (b.purchasePrice || b.mrp || 0) - (a.purchasePrice || a.mrp || 0);
                default: return 0;
            }
        };
        return [...filtered].sort(sortFn);
    }, [availableItems, selectedCategory, gridSearchQuery, items, sortOrder]);

    const handleQuantityChange = (id: string, newQuantity: number) => {
        setItems((prevItems) =>
            prevItems.map((item) => {
                if (item.id !== id) return item;
                // Loose units (kg, ltr...) keep up to 3 decimals. The cart box resets
                // a too-small value on blur. Every other unit stays exactly as before.
                const quantity = isLooseUnit(item.unit)
                    ? roundQty(Number(newQuantity) || 0)
                    : Math.max(1, newQuantity);
                return { ...item, quantity };
            })
        );
    };

    // Alternate unit: sirf dikhane ka unit badalta hai, quantity (base) wahi rehti hai
    const handleQtyUnitChange = (id: string, unit: string) => {
        setItems(prev => prev.map(i => i.id === id ? { ...i, qtyUnit: unit === 'base' ? undefined : unit } : i));
    };

    const handleDeleteItem = (id: string) => {
        setItems((prevItems) => prevItems.filter((item) => item.id !== id));
    };

    const handleClearCart = () => {
        if (items.length > 0) {
            setModal({
                message: 'Are you sure you want to remove all items from the cart?',
                type: State.ERROR,
            });
            setShowClearCartConfirm(true);
        }
    };

    const handleConfirmClearCart = () => {
        setItems([]);
        setCartSearchQuery('');
        setShowClearCartConfirm(false);
    };

    const handleItemSelected = (item: Item | null, tier?: PriceTier) => {
        if (!item) return;

        const tierId = tier?.id;
        const existingMatches = items.filter(i => i.productId === item.id && (i.tierId || undefined) === tierId);

                if (existingMatches.length > 0) {
            // Purchase Settings: "Ask when item is already in cart" (default ON)
            if (purchaseSettings?.showDuplicateItemPrompt ?? true) {
                setDuplicateItemPrompt({ item, existingCount: existingMatches.length, tier });
            } else if (purchaseSettings?.duplicateItemAction === 'new_line') {
                // Setting OFF + "Add as new line"
                addItemToCart(item, tier);
            } else {
                // Setting OFF + "Increase quantity"
                const lastAdded = existingMatches.reduce((latest, current) =>
                    (current.addedAt || 0) > (latest.addedAt || 0) ? current : latest
                );
                setItems(prev => prev.map(i =>
                    i.id === lastAdded.id ? { ...i, quantity: (Number(i.quantity) || 1) + 1 } : i
                ));
            }
            return;
        }

        addItemToCart(item, tier);
    };

    const handleIncreaseExistingQuantity = () => {
        if (!duplicateItemPrompt) return;
        const targetProductId = duplicateItemPrompt.item.id;
        const targetTierId = duplicateItemPrompt.tier?.id;   // 👈 NEW

        setItems(prev => {
            const matches = prev.filter(i => i.productId === targetProductId && (i.tierId || undefined) === targetTierId);   // 👈 CHANGED
            if (matches.length === 0) return prev;

            const lastAdded = matches.reduce((latest, current) =>
                (current.addedAt || 0) > (latest.addedAt || 0) ? current : latest
            );

            return prev.map(i =>
                i.id === lastAdded.id ? { ...i, quantity: (i.quantity || 1) + 1 } : i
            );
        });

        setDuplicateItemPrompt(null);
    };

    const handleAddAsNewLine = () => {
        if (!duplicateItemPrompt) return;
        addItemToCart(duplicateItemPrompt.item, duplicateItemPrompt.tier);   // 👈 CHANGED
        setDuplicateItemPrompt(null);
    };

    const handleOpenEditDrawer = (item: Item) => {
        const realProductId = (item as any).productId || item.id;
        const masterItem = availableItems.find(a => a.id === realProductId);
        setSelectedItemForEdit(masterItem || item);
        setIsItemDrawerOpen(true);
    };
    const handleCloseEditDrawer = () => { setIsItemDrawerOpen(false); setTimeout(() => setSelectedItemForEdit(null), 300); };
    const handleSaveSuccess = (updatedItemData: Partial<Item>) => {
        // 1. Update the master available items list
        setAvailableItems(prevItems => prevItems.map(item =>
            item.id === selectedItemForEdit?.id ? { ...item, ...updatedItemData, id: item.id } as Item : item
        ));

        // 2. Re-run addItemToCart pricing logic for cart items linked to this product
        const editedProductId = selectedItemForEdit?.id;
        if (!editedProductId) return;

        setItems(prevCartItems => prevCartItems.map(cartItem => {
            if (cartItem.productId !== editedProductId) return cartItem;

            // Build a merged "master item" with the freshly saved fields
            const mergedMaster = {
                ...selectedItemForEdit,
                ...updatedItemData,
                id: editedProductId,
            } as Item;

            const resolvedTax = mergedMaster.tax ?? mergedMaster.taxRate ?? 0;
            const mrp = Number(mergedMaster.mrp || 0);
            const masterPurchasePrice = Number(mergedMaster.purchasePrice || 0);
            const masterPurchaseDiscount = (mergedMaster as any).purchasediscount || 0;
            const globalDefaultDiscount = purchaseSettings?.defaultDiscount ?? 0;

            let finalNetPrice = 0;
            let calculatedDiscount = 0;

            if (masterPurchasePrice > 0) {
                finalNetPrice = masterPurchasePrice;
                if (mrp > 0) {
                    calculatedDiscount = ((mrp - masterPurchasePrice) / mrp) * 100;
                }
            } else if (mrp > 0) {
                finalNetPrice = mrp;
                calculatedDiscount = 0;
                if (masterPurchaseDiscount > 0) {
                    calculatedDiscount = masterPurchaseDiscount;
                    finalNetPrice = mrp * (1 - (masterPurchaseDiscount / 100));
                } else if (globalDefaultDiscount > 0) {
                    calculatedDiscount = globalDefaultDiscount;
                    finalNetPrice = mrp * (1 - (globalDefaultDiscount / 100));
                }
            } else if (masterPurchaseDiscount > 0) {
                calculatedDiscount = masterPurchaseDiscount;
                finalNetPrice = 0;
            }
            // Apply second discount on top, compounded
            const existingDiscount2 = cartItem.purchasediscount2 || 0;
            finalNetPrice = finalNetPrice * (1 - (existingDiscount2 / 100));
            const stock = (updatedItemData as any).stock ?? (updatedItemData as any).Stock ?? cartItem.stock;

            return {
                ...withoutSupplierPrice(cartItem),
                name: mergedMaster.name || cartItem.name,
                mrp,
                purchasePrice: parseFloat(finalNetPrice.toFixed(2)),
                originalPurchasePrice: masterPurchasePrice,
                discount: parseFloat(calculatedDiscount.toFixed(2)),
                purchasediscount: parseFloat(calculatedDiscount.toFixed(2)),
                taxRate: resolvedTax,
                barcode: mergedMaster.barcode || cartItem.barcode,
                stock,
                // preserve cart-specific fields
                id: cartItem.id,
                productId: cartItem.productId,
                quantity: cartItem.quantity,
                unitMultiplier: cartItem.unitMultiplier,
                isEditable: cartItem.isEditable,
            };
        }));
    };

    return {
        items, setItems,
        cartListRef,
        selectedCategory, setSelectedCategory,
        gridSearchQuery, setGridSearchQuery,
        cartSearchQuery, setCartSearchQuery,
        sortOrder, setSortOrder,
        duplicateItemPrompt, setDuplicateItemPrompt,
        selectedItemForEdit, setSelectedItemForEdit,
        isItemDrawerOpen, setIsItemDrawerOpen,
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
    };
};
