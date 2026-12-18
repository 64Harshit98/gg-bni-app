import React, { useRef, useState } from 'react';
import { Ticket } from 'lucide-react';
import { offerNote, offerTitle, type StoreOffer } from '../../Catalogue/Orders/hooks/offers';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
const fmtDate = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

const OfferCard: React.FC<{ o: StoreOffer; wide: boolean }> = ({ o, wide }) => {
    const [open, setOpen] = useState(false);
    return (
        <div className={cx('shrink-0 snap-start rounded-sm border border-sf-line bg-white', wide ? 'w-[85%]' : 'w-full')}>
            <div className="flex items-center justify-between gap-2 bg-sf-soft px-3 py-2">
                <b className="truncate text-sm font-semibold text-sf-soft-ink">{offerTitle(o)}</b>
                <button type="button" onClick={() => setOpen((v) => !v)} className="shrink-0 text-[13px] font-medium text-sf-primary hover:underline">
                    {open ? 'View less' : 'View more'}
                </button>
            </div>
            <div className="border-t border-dashed border-sf-line px-3 py-2.5">
                <p className={cx('text-[13px] leading-5 text-slate-600', !open && 'line-clamp-2')}>{offerNote(o)}</p>
                {o.endDate && <p className="mt-1 text-xs text-slate-500">Valid till {fmtDate(o.endDate)}</p>}
            </div>
        </div>
    );
};

export const OffersStrip: React.FC<{ offers: StoreOffer[] }> = ({ offers }) => {
    const ref = useRef<HTMLDivElement>(null);
    const [idx, setIdx] = useState(0);
    if (offers.length === 0) return null;
    const onScroll = () => {
        const el = ref.current;
        if (!el || offers.length < 2) return;
        setIdx(Math.min(offers.length - 1, Math.round(el.scrollLeft / (el.scrollWidth / offers.length))));
    };
    return (
        <div>
            <p className="mb-2 flex items-center gap-1.5 text-[13px] font-medium text-slate-900"><Ticket className="size-4" />Offers</p>
            <div ref={ref} onScroll={onScroll} className="flex snap-x snap-mandatory gap-3 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {offers.map((o) => <OfferCard key={o.id} o={o} wide={offers.length > 1} />)}
            </div>
            {offers.length > 1 && (
                <div className="mt-2 flex items-center justify-center gap-2">
                    <span className="rounded-sm bg-slate-900 px-2 py-0.5 text-xs font-semibold tabular-nums text-white">{idx + 1}/{offers.length}</span>
                    <span className="flex gap-1" aria-hidden>
                        {offers.map((o, i) => <i key={o.id} className={cx('size-1.5 rounded-full', i === idx ? 'bg-slate-900' : 'bg-slate-300')} />)}
                    </span>
                </div>
            )}
        </div>
    );
};