import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Package, Pencil, Search, X } from 'lucide-react';
import { ItemEditDrawer } from '../../Components/ItemDrawer';
import { totalStock } from '../Reports/ItemReportComponents/itemIssues';
import { useAuth } from '../../context/auth-context';
import { Permissions } from '../../enums';
import type { Item, ItemGroup } from '../../constants/models';

const PAGE_SIZE = 100;

const inr = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

const ItemThumb: React.FC<{ src?: string | null }> = ({ src }) => {
    const [failedSrc, setFailedSrc] = useState<string | null>(null);

    return (
        <div className="grid h-11 w-11 shrink-0 place-items-center overflow-hidden rounded-sm bg-slate-100 text-slate-400">
            {src && src !== failedSrc ? (
                <img
                    src={src}
                    alt=""
                    loading="lazy"
                    onError={() => setFailedSrc(src)}
                    className="h-full w-full object-cover"
                />
            ) : (
                <Package size={20} />
            )}
        </div>
    );
};

interface Props {
    items: Item[];
    itemGroups: ItemGroup[];
    theme?: 'blue' | 'orange';
    onClose: () => void;
}

const ItemListPanel: React.FC<Props> = ({ items, itemGroups, theme = 'blue', onClose }) => {
    const { hasPermission } = useAuth();
    const canEdit = hasPermission(Permissions.EditItems);

    const [search, setSearch] = useState('');
    const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
    const [selected, setSelected] = useState<Item | null>(null);
    const [isDrawerOpen, setIsDrawerOpen] = useState(false);

    const filtered = useMemo(() => {
        const q = search.trim().toLowerCase();
        return items
            .filter((i: any) => !i.isDeleted)
            .filter((i) => !q || (i.name || '').toLowerCase().includes(q) || String(i.barcode || '').toLowerCase().includes(q))
            .sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { numeric: true }));
    }, [items, search]);

    const groupName = (item: Item) =>
        itemGroups.find((g) => g.id === item.itemGroupId || g.name === item.itemGroupId)?.name ||
        item.itemGroupId ||
        'Uncategorized';

    const openEdit = (item: Item) => {
        if (!canEdit) return;
        setSelected(item);
        setIsDrawerOpen(true);
    };

    const closeEdit = () => {
        setIsDrawerOpen(false);
        setTimeout(() => setSelected(null), 250);
    };

    const focusBorder = theme === 'orange' ? 'focus:border-[#F97316]' : 'focus:border-blue-500';

    return (
        <>
            {/* Invisible (not unmounted) while editing, so scroll position is kept */}
            {createPortal(
                <div
                    className={`fixed inset-0 z-[9999] flex bg-black/40 md:items-center md:justify-center md:p-6 ${isDrawerOpen ? 'invisible' : ''}`}
                    onClick={onClose}
                >
                    <div
                        className="flex h-full w-full flex-col overflow-hidden bg-white md:h-[80vh] md:max-w-2xl md:rounded-sm md:shadow-2xl"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-3">
                            <button onClick={onClose} aria-label="Close item list" className="rounded-sm p-2 text-slate-600 hover:bg-slate-100">
                                <ArrowLeft size={18} />
                            </button>
                            <div className="min-w-0 flex-1">
                                <h2 className="text-base font-bold text-slate-900">Item list</h2>
                                <p className="text-xs text-slate-500">{filtered.length.toLocaleString('en-IN')} items</p>
                            </div>
                        </div>

                        <div className="relative border-b border-slate-200 p-3">
                            <Search size={15} className="pointer-events-none absolute left-6 top-1/2 -translate-y-1/2 text-slate-400" />
                            <input
                                type="text"
                                value={search}
                                onChange={(e) => { setSearch(e.target.value); setVisibleCount(PAGE_SIZE); }}
                                placeholder="Search name or barcode"
                                className={`w-full rounded-sm border border-slate-300 py-2 pl-9 pr-9 text-sm outline-none ${focusBorder}`}
                            />
                            {search && (
                                <button onClick={() => setSearch('')} aria-label="Clear search" className="absolute right-5 top-1/2 -translate-y-1/2 text-slate-400">
                                    <X size={15} />
                                </button>
                            )}
                        </div>

                        <ul className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
                            {filtered.length === 0 && (
                                <li className="px-4 py-10 text-center text-sm text-slate-500">No items found.</li>
                            )}
                            {filtered.slice(0, visibleCount).map((item) => {
                                const stock = totalStock(item);
                                return (
                                    <li
                                        key={item.id || item.name}
                                        onClick={() => openEdit(item)}
                                        className={`flex items-start gap-3 border-b border-slate-100 px-4 py-3 ${canEdit ? 'cursor-pointer hover:bg-slate-50' : ''}`}
                                    >
                                        <ItemThumb src={item.imageUrl} />
                                        <div className="min-w-0 flex-1">
                                            <p title={item.name} className="truncate text-sm font-semibold text-slate-900">{item.name}</p>
                                            <p className="truncate text-xs text-slate-500">
                                                {[item.barcode, groupName(item)].filter(Boolean).join(' · ')}
                                            </p>
                                            <p className="mt-0.5 text-xs text-slate-600">
                                                MRP {inr(Number(item.mrp) || 0)} · Sale {inr(Number(item.salesPrice) || 0)}
                                                {canEdit && ` · Purchase ${inr(Number(item.purchasePrice) || 0)}`}
                                            </p>
                                        </div>
                                        <span className={`shrink-0 rounded-sm px-2 py-0.5 text-xs font-semibold ${stock > 0 ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'}`}>
                                            {stock === 0 ? 'Out of stock' : `${stock.toLocaleString('en-IN')} in stock`}
                                        </span>
                                        {canEdit && <Pencil size={14} className="mt-1 shrink-0 text-slate-400" />}
                                    </li>
                                );
                            })}
                            {filtered.length > visibleCount && (
                                <li className="p-3 text-center">
                                    <button
                                        onClick={() => setVisibleCount((n) => n + PAGE_SIZE)}
                                        className="rounded-sm border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700"
                                    >
                                        Show more
                                    </button>
                                </li>
                            )}
                        </ul>
                    </div>
                </div>,
                document.body,
            )}

            <ItemEditDrawer item={selected} isOpen={isDrawerOpen} onClose={closeEdit} onSaveSuccess={() => { }} />
        </>
    );
};

export default ItemListPanel;