import React from 'react';
import { Check, Ticket } from 'lucide-react';
import { offerNote, offerTitle, type OfferEvaluation, type StoreOffer } from '../../Catalogue/Orders/hooks/offers';
import { btnClass } from '../storefront/StoreUI';
import { formatINR } from '../storefront/storefront.utils';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
const fmtDate = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

interface Props {
    offers: StoreOffer[];
    evaluate: (o: StoreOffer) => OfferEvaluation;
    appliedId: string | null;
    onApply: (id: string) => void;
    onRemove: () => void;
}

export const CartOffers: React.FC<Props> = ({ offers, evaluate, appliedId, onApply, onRemove }) => (
    <div className="rounded-sm border border-sf-line bg-white p-4 shadow-sf-card md:p-5">
        <h2 className="mb-3 flex items-center gap-2 text-base font-semibold"><Ticket className="size-4" />Offers</h2>
        <div className="grid gap-3">
            {offers.map((o) => {
                const ev = evaluate(o);
                const applied = o.id === appliedId;
                return (
                    <div key={o.id} className={cx('rounded-sm border p-3', applied ? 'border-sf-primary bg-sf-soft' : 'border-sf-line')}>
                        <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                                <b className="block text-sm font-semibold">{offerTitle(o)}</b>
                                <p className="mt-0.5 text-[13px] leading-5 text-slate-600">{offerNote(o)}</p>
                                {o.endDate && <p className="mt-0.5 text-xs text-slate-500">Valid till {fmtDate(o.endDate)}</p>}
                                {applied && ev.applicable && (
                                    <p className="mt-1 flex items-center gap-1 text-[13px] font-medium text-green-700">
                                        <Check className="size-3.5" />Offer applied · You save {formatINR(ev.discount, true)}
                                    </p>
                                )}
                                {!ev.applicable && ev.reason && <p className="mt-1 text-[13px] text-yellow-800">{ev.reason}</p>}
                            </div>
                            {applied
                                ? <button type="button" onClick={onRemove} className={btnClass('ghost', 'sm')}>Remove</button>
                                : <button type="button" disabled={!ev.applicable} onClick={() => onApply(o.id)} className={btnClass('outline', 'sm')}>Apply</button>}
                        </div>
                    </div>
                );
            })}
        </div>
    </div>
);