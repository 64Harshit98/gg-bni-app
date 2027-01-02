import React, { useState } from 'react';
import { FiCheck } from 'react-icons/fi';
import { discountPct, perMessageRate } from './SellarWhatsappPlans';
import type { ActiveWhatsappPlan, SellarWhatsappPlan, WhatsappPlanKind } from './SellarWhatsappPlans';
import WACheckoutModal from './WACheckoutModal';

// Plan list + buy button + checkout, shared by the Sellar-number card and the
// official-number card (WAChooseProvider) and the official setup gate
// (WAOfficialSetup). Full class strings per kind so Tailwind keeps them.
const PLAN_ACCENT: Record<WhatsappPlanKind, { selected: string; rate: string; badge: string; btn: string; check: string }> = {
  sellar: {
    selected: 'border-purple-500 ring-2 ring-purple-500 bg-purple-50/40 shadow-lg',
    rate: 'text-purple-700',
    badge: 'bg-purple-100 text-purple-700',
    btn: 'bg-purple-600 hover:bg-purple-700',
    check: 'bg-purple-600 border-purple-600',
  },
  official: {
    selected: 'border-blue-500 ring-2 ring-blue-500 bg-blue-50/40 shadow-lg',
    rate: 'text-blue-700',
    badge: 'bg-blue-100 text-blue-700',
    btn: 'bg-blue-600 hover:bg-blue-700',
    check: 'bg-blue-600 border-blue-600',
  },
};

interface Props {
  kind: WhatsappPlanKind;
  plans: SellarWhatsappPlan[];
  activePlan: ActiveWhatsappPlan | null;
  disabled?: boolean;
}

const fmtDate = (d: Date) => d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

const WAPlanPurchase: React.FC<Props> = ({ kind, plans, activePlan, disabled }) => {
  const accent = PLAN_ACCENT[kind];
  const [selectedPlanId, setSelectedPlanId] = useState<string>(plans.find(p => p.recommended)?.id || plans[0]?.id);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const selectedPlan = plans.find(p => p.id === selectedPlanId);

  return (
    <div className="space-y-5">
      {activePlan && (
        <div className="max-w-2xl mx-auto bg-green-50 border border-green-100 rounded-sm p-4 text-sm text-green-800">
          <p className="font-bold flex items-center gap-2">
            <FiCheck className="shrink-0" />
            Active · {plans.find(p => p.id === activePlan.planId)?.name || 'WhatsApp plan'}
          </p>
          <p className="text-xs mt-1">
            {activePlan.quotaTotal === null
              ? 'Unlimited messages'
              : `${Math.max(0, activePlan.quotaTotal - activePlan.quotaUsed).toLocaleString('en-IN')} of ${activePlan.quotaTotal.toLocaleString('en-IN')} messages left`}
            {activePlan.expiresAt && ` · valid till ${fmtDate(activePlan.expiresAt)}`}
          </p>
          <p className="text-xs mt-2 text-green-700">
            Buying another plan starts a fresh year and adds your unused messages on top.
          </p>
        </div>
      )}
      <div className={`grid grid-cols-1 gap-4 ${plans.length === 2 ? 'md:grid-cols-2' : 'md:grid-cols-3'}`}>
        {plans.map(plan => {
          const isSel = selectedPlanId === plan.id;
          const rate = perMessageRate(plan);
          const off = discountPct(plan);

          return (
            <label
              key={plan.id}
              className={`relative flex flex-col bg-white border rounded-md p-5 cursor-pointer transition-all hover:-translate-y-0.5 hover:shadow-md focus-within:ring-2 ${isSel ? accent.selected : 'border-gray-200 shadow-sm'
                }`}
            >
              <input
                type="radio"
                name={`${kind}Plan`}
                className="sr-only"
                checked={isSel}
                onChange={() => setSelectedPlanId(plan.id)}
              />

              {/* Top row: badges + selected tick */}
              <div className="flex items-start justify-between gap-2 min-h-[24px]">
                <div className="flex flex-wrap gap-1.5">
                  {plan.recommended && (
                    <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-sm ${accent.badge}`}>Popular</span>
                  )}
                  {off > 0 && (
                    <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-sm bg-green-100 text-green-700">
                      {off}% off
                    </span>
                  )}
                </div>
                <span
                  className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 transition-colors ${isSel ? accent.check : 'border-gray-300 bg-white'
                    }`}
                >
                  {isSel && <FiCheck size={12} strokeWidth={3} className="text-white" />}
                </span>
              </div>

              {/* Plan info */}
              <p className="mt-3 text-xs font-bold uppercase tracking-wider text-gray-400">{plan.subtitle}</p>
              <h3 className="mt-1 text-xl font-extrabold text-gray-900">{plan.name}</h3>
              {rate !== null && (
                <p className={`mt-1 text-xs font-semibold ${accent.rate}`}>₹{rate} / message</p>
              )}

              {/* Price (always pinned to the bottom so all cards line up) */}
              <div className="mt-auto pt-4">
                <div className="pt-4 border-t border-gray-100">
                  {plan.mrp > plan.price ? (
                    <span className="block text-xs text-gray-400 line-through">₹{plan.mrp.toLocaleString('en-IN')}</span>
                  ) : (
                    <span className="block text-xs">&nbsp;</span>
                  )}
                  <div className="flex items-baseline gap-1">
                    <span className="text-3xl font-black text-gray-900 leading-none">
                      ₹{plan.price.toLocaleString('en-IN')}
                    </span>
                    <span className="text-sm font-medium text-gray-400">/{plan.duration.toLowerCase()}</span>
                  </div>
                </div>
              </div>
            </label>
          );
        })}
      </div>
      <div className="max-w-md mx-auto w-full space-y-2">
        <button
          onClick={() => setCheckoutOpen(true)}
          disabled={disabled || !selectedPlan}
          className={`w-full text-white py-3 rounded-sm font-bold shadow-sm transition-all active:scale-[0.98] disabled:opacity-50 ${accent.btn}`}
        >
          {selectedPlan ? `${activePlan ? 'Renew' : 'Buy'} ${selectedPlan.subtitle} · ₹${selectedPlan.price.toLocaleString('en-IN')}` : 'Choose a plan'}
        </button>
        <p className="text-xs text-gray-500 text-center">
          Price excludes 18% GST. Have a coupon? Apply it at checkout.
        </p>
      </div>
      {checkoutOpen && selectedPlan && (
        <WACheckoutModal kind={kind} plan={selectedPlan} isRenewal={!!activePlan} onClose={() => setCheckoutOpen(false)} />
      )}
    </div>
  );
};

export default WAPlanPurchase;
