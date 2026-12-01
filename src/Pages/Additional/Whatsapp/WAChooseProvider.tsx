import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { FiSmartphone, FiBriefcase, FiArrowRight, FiZap, FiCheck, FiChevronDown } from 'react-icons/fi';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../../../lib/Firebase';
import { useAuth } from '../../../context/auth-context';
import { ROUTES } from '../../../constants/routes.constants';
import BackButton from '../../../Components/BackButton';
import { OFFICIAL_WHATSAPP_PLANS, SELLAR_WHATSAPP_PLANS, readLivePlan } from './SellarWhatsappPlans';
import type { ActiveWhatsappPlan } from './SellarWhatsappPlans';
import WAPlanPurchase from './WAPlanPurchase';

const WAChooseProvider: React.FC = () => {
  const navigate = useNavigate();
  const { currentUser } = useAuth();
  const companyId = currentUser?.companyId;

  const [sellarExpanded, setSellarExpanded] = useState(false);
  const [officialExpanded, setOfficialExpanded] = useState(false);
  const [existingRequestStatus, setExistingRequestStatus] = useState<string | null>(null);
  const [activePlan, setActivePlan] = useState<ActiveWhatsappPlan | null>(null);
  const [officialPlan, setOfficialPlan] = useState<ActiveWhatsappPlan | null>(null);
  const [officialConnected, setOfficialConnected] = useState(false);

  useEffect(() => {
    if (!companyId) return;
    getDoc(doc(db, 'whatsappActivationRequests', companyId))
      .then(snap => {
        if (snap.exists()) setExistingRequestStatus(snap.data().status || 'pending');
      })
      .catch(() => { });
    getDoc(doc(db, 'companies', companyId, 'whatsappStatus', 'current'))
      .then(snap => {
        const x = snap.exists() ? snap.data() : null;
        if (!x) return;
        const official = readLivePlan(x.officialPlan);
        setOfficialPlan(official);
        setOfficialConnected(x.activeTier === 'snapto' && !!x.active);
        if (official) setOfficialExpanded(true);
        const sellar = x.activeTier === 'sellar' && x.active ? readLivePlan(x.sellarPlan) : null;
        if (sellar) {
          setActivePlan(sellar);
          setSellarExpanded(true);
        }
      })
      .catch(() => { });
  }, [companyId]);

  // Paid before auto-activation existed and still waiting on the team.
  const awaitingManualActivation = !activePlan && existingRequestStatus === 'paid';
  // The setup guide only opens once a plan is paid (or the number is already live).
  const canSetUpOfficial = !!officialPlan || officialConnected;

  return (
    <div className="min-h-screen bg-gray-100 flex flex-col items-center px-4 py-8">
      <div className="w-full max-w-lg">
        <div className="relative flex items-center justify-center mb-6">
          <div className="absolute left-0">
            <BackButton />
          </div>
          <h1 className="text-xl font-black text-gray-900">Connect WhatsApp</h1>
        </div>

        <p className="text-center text-sm text-gray-500 mb-8">
          Which WhatsApp number do you want to use to message your customers?
        </p>

        <div className="space-y-4">
          {/* Personal number -> BotMaster QR-linking flow */}
          <button
            onClick={() => navigate(ROUTES.WHATSAPP_PLAN)}
            className="w-full text-left bg-white rounded-sm border border-gray-200 shadow-sm hover:border-emerald-400 hover:shadow-md transition-all p-6 flex items-start gap-4"
          >
            <div className="w-11 h-11 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
              <FiSmartphone size={20} />
            </div>
            <div className="flex-1">
              <h3 className="font-bold text-gray-900">Personal WhatsApp Number</h3>
              <p className="text-xs text-gray-500 mt-1">
                Link your regular WhatsApp (like WhatsApp Web) by scanning a QR code. Quick to set up, no approval needed.
              </p>
            </div>
            <FiArrowRight className="text-gray-300 mt-1 shrink-0" />
          </button>

          {/* Official business number -> pay for a plan, then Snapto (Meta Cloud API) guided setup */}
          <div className="bg-white rounded-sm border border-gray-200 shadow-sm overflow-hidden">
            <button
              onClick={() => setOfficialExpanded(prev => !prev)}
              aria-expanded={officialExpanded}
              className="w-full text-left hover:shadow-md transition-all p-6 flex items-start gap-4"
            >
              <div className="w-11 h-11 rounded-full bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
                <FiBriefcase size={20} />
              </div>
              <div className="flex-1">
                <h3 className="font-bold text-gray-900">WhatsApp Business (Official Number)</h3>
                <p className="text-xs text-gray-500 mt-1">
                  Your own number on Meta's official WhatsApp Business API via Snapto. Pick a plan, then we guide you
                  through each step right here — account, number, message templates. More reliable for scale.
                </p>
              </div>
              <FiChevronDown className={`text-gray-300 mt-1 shrink-0 transition-transform ${officialExpanded ? 'rotate-180' : ''}`} />
            </button>

            {officialExpanded && (
              <div className="border-t border-gray-100 p-6 pt-4 space-y-3">
                {officialConnected && !officialPlan && (
                  <div className="bg-green-50 border border-green-100 rounded-sm p-4 text-sm text-green-800 flex items-center gap-2">
                    <FiCheck className="shrink-0" />
                    Your official WhatsApp number is connected.
                  </div>
                )}
                {canSetUpOfficial && (
                  <button
                    onClick={() => navigate(ROUTES.WHATSAPP_OFFICIAL_SETUP)}
                    className="w-full flex items-center justify-center gap-2 border border-blue-600 text-blue-700 py-2.5 rounded-sm font-bold hover:bg-blue-50 transition-colors"
                  >
                    {officialConnected ? 'Open setup guide' : 'Continue setup'} <FiArrowRight />
                  </button>
                )}
                <WAPlanPurchase kind="official" plans={OFFICIAL_WHATSAPP_PLANS} activePlan={officialPlan} disabled={!companyId} />
                {!canSetUpOfficial && (
                  <p className="text-[11px] text-gray-500 text-center">
                    Once payment is confirmed, the setup guide opens to connect your number.
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Sellar's own shared number -> no setup, activated on payment */}
          <div className="bg-white rounded-sm border border-gray-200 shadow-sm overflow-hidden">
            <button
              onClick={() => setSellarExpanded(prev => !prev)}
              aria-expanded={sellarExpanded}
              className="w-full text-left hover:shadow-md transition-all p-6 flex items-start gap-4"
            >
              <div className="w-11 h-11 rounded-full bg-purple-50 text-purple-600 flex items-center justify-center shrink-0">
                <FiZap size={20} />
              </div>
              <div className="flex-1">
                <h3 className="font-bold text-gray-900">Sellar WhatsApp Number</h3>
                <p className="text-xs text-gray-500 mt-1">
                  No setup needed — pick a plan and we send from our own WhatsApp number.
                </p>
              </div>
              <FiChevronDown className={`text-gray-300 mt-1 shrink-0 transition-transform ${sellarExpanded ? 'rotate-180' : ''}`} />
            </button>

            {sellarExpanded && (
              <div className="border-t border-gray-100 p-6 pt-4 space-y-3">
                {awaitingManualActivation ? (
                  <div className="bg-purple-50 border border-purple-100 rounded-sm p-4 text-sm text-purple-800 flex items-center gap-2">
                    <FiCheck className="shrink-0" />
                    Payment received — we'll activate this shortly.
                  </div>
                ) : (
                  <WAPlanPurchase kind="sellar" plans={SELLAR_WHATSAPP_PLANS} activePlan={activePlan} disabled={!companyId} />
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default WAChooseProvider;
