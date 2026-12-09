import React, { useState } from 'react';
import { FiCheck } from 'react-icons/fi';
import { discountPct, perMessageRate } from './SellarWhatsappPlans';
import type { ActiveWhatsappPlan, SellarWhatsappPlan, WhatsappPlanKind } from './SellarWhatsappPlans';
import WACheckoutModal from './WACheckoutModal';

// Plan list + buy button + checkout, shared by the Sellar-number card and the
// official-number card (WAChooseProvider) and the official setup gate
// (WAOfficialSetup). Full class strings per kind so Tailwind keeps them.
const PLAN_ACCENT: Record<WhatsappPlanKind, { selected: string; rate: string; badge: string; btn: string }> = {
  sellar: {
    selected: 'border-purple-400 bg-purple-50/50',
    rate: 'text-purple-700',
    badge: 'bg-purple-100 text-purple-700',
    btn: 'bg-purple-600 hover:bg-purple-700',
  },
  official: {
    selected: 'border-blue-400 bg-blue-50/50',
    rate: 'text-blue-700',
    badge: 'bg-blue-100 text-blue-700',
    btn: 'bg-blue-600 hover:bg-blue-700',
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
    <div className="space-y-3">
      {activePlan && (
        <div className="bg-green-50 border border-green-100 rounded-sm p-4 text-sm text-green-800">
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
      <div className="space-y-2">
        {plans.map(plan => (
          <label
            key={plan.id}
            className={`flex items-center justify-between gap-3 border rounded-sm p-3 cursor-pointer transition-colors ${selectedPlanId === plan.id ? accent.selected : 'border-gray-200'}`}
          >
            <div className="flex items-center gap-3">
              <input
                type="radio"
                name={`${kind}Plan`}
                checked={selectedPlanId === plan.id}
                onChange={() => setSelectedPlanId(plan.id)}
              />
              <div>
                <p className="text-sm font-bold text-gray-800">{plan.name}</p>
                <p className="text-xs text-gray-500">
                  {plan.quota === null ? 'Unlimited messages' : `${plan.quota.toLocaleString('en-IN')} messages`} / {plan.duration.toLowerCase()}
                </p>
                {perMessageRate(plan) !== null && (
                  <p className={`text-[11px] font-semibold mt-0.5 ${accent.rate}`}>₹{perMessageRate(plan)} / message</p>
                )}
              </div>
            </div>
            <div className="flex flex-col items-end gap-1 shrink-0">
              <div className="flex items-center gap-1">
                {plan.recommended && (
                  <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-sm ${accent.badge}`}>Popular</span>
                )}
                {discountPct(plan) > 0 && (
                  <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-sm bg-green-100 text-green-700">
                    {discountPct(plan)}% off
                  </span>
                )}
              </div>
              {plan.mrp > plan.price && (
                <span className="text-[11px] text-gray-400 line-through">₹{plan.mrp.toLocaleString('en-IN')}</span>
              )}
              <span className="text-sm font-bold text-gray-800">
                ₹{plan.price.toLocaleString('en-IN')}
                <span className="text-[10px] font-medium text-gray-400">/{plan.duration.toLowerCase()}</span>
              </span>
            </div>
          </label>
        ))}
      </div>
      <button
        onClick={() => setCheckoutOpen(true)}
        disabled={disabled || !selectedPlan}
        className={`w-full text-white py-2.5 rounded-sm font-bold transition-colors disabled:opacity-50 ${accent.btn}`}
      >
        {selectedPlan ? `${activePlan ? 'Renew' : 'Buy'} ${selectedPlan.subtitle} · ₹${selectedPlan.price.toLocaleString('en-IN')}` : 'Choose a plan'}
      </button>
      <p className="text-[11px] text-gray-400 text-center">
        Price excludes 18% GST. Have a coupon? Apply it at checkout.
      </p>
      {checkoutOpen && selectedPlan && (
        <WACheckoutModal kind={kind} plan={selectedPlan} isRenewal={!!activePlan} onClose={() => setCheckoutOpen(false)} />
      )}
    </div>
  );
};

export default WAPlanPurchase;
