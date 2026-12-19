import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { FiSmartphone, FiBriefcase, FiArrowRight, FiZap, FiCheck, FiChevronDown, FiX } from 'react-icons/fi';
import type { IconType } from 'react-icons';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../../../lib/Firebase';
import { useAuth } from '../../../context/auth-context';
import { ROUTES } from '../../../constants/routes.constants';
import BackButton from '../../../Components/BackButton';
import { OFFICIAL_WHATSAPP_PLANS, SELLAR_WHATSAPP_PLANS, readLivePlan } from './SellarWhatsappPlans';
import type { ActiveWhatsappPlan } from './SellarWhatsappPlans';
import WAPlanPurchase from './WAPlanPurchase';

type Tone = 'emerald' | 'blue' | 'purple' | 'green';

const BADGE_TONES: Record<Tone, string> = {
  emerald: 'bg-emerald-50 text-emerald-700 border-emerald-100',
  blue: 'bg-blue-50 text-blue-700 border-blue-100',
  purple: 'bg-purple-50 text-purple-700 border-purple-100',
  green: 'bg-green-100 text-green-700 border-green-200',
};

const Badge: React.FC<{ tone: Tone; children: React.ReactNode }> = ({ tone, children }) => (
  <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-sm border ${BADGE_TONES[tone]}`}>
    {children}
  </span>
);

type ProviderId = 'personal' | 'official' | 'sellar';

const PROVIDERS: {
  id: ProviderId;
  title: string;
  panelTitle: string;
  badge: string;
  tone: Tone;
  tagline: string;
  points: string[];
  icon: IconType;
  bar: string;
  iconCls: string;
  ring: string;
  btn: string;
  tick: string;
  panelBg: string;
}[] = [
    {
      id: 'personal',
      title: 'Personal WhatsApp Number',
      panelTitle: 'Personal WhatsApp plans',
      badge: 'Quickest start',
      tone: 'emerald',
      tagline: 'Use your own WhatsApp by scanning a QR code, just like WhatsApp Web.',
      points: ['Scan a QR code to link', 'No approval needed', 'Uses your regular WhatsApp'],
      icon: FiSmartphone,
      bar: 'from-emerald-400 to-emerald-600',
      iconCls: 'bg-emerald-50 text-emerald-600',
      ring: 'ring-emerald-500',
      btn: 'bg-emerald-600 hover:bg-emerald-700 text-white',
      tick: 'bg-emerald-100 text-emerald-600',
      panelBg: 'bg-emerald-50/60',
    },
    {
      id: 'official',
      title: 'WhatsApp Business (Official Number)',
      panelTitle: 'WhatsApp Business plans',
      badge: 'Best for growth',
      tone: 'blue',
      tagline: "Send from your own business number using WhatsApp's official Business service.",
      points: ['Your own business number', 'Official and reliable at scale', 'We guide you step by step'],
      icon: FiBriefcase,
      bar: 'from-blue-400 to-blue-600',
      iconCls: 'bg-blue-50 text-blue-600',
      ring: 'ring-blue-500',
      btn: 'bg-blue-600 hover:bg-blue-700 text-white',
      tick: 'bg-blue-100 text-blue-600',
      panelBg: 'bg-blue-50/60',
    },
    {
      id: 'sellar',
      title: 'Sellar WhatsApp Number',
      panelTitle: 'Sellar WhatsApp plans',
      badge: 'Easiest',
      tone: 'purple',
      tagline: "Nothing to set up. Pick a plan and we send messages from Sellar's WhatsApp number.",
      points: ['No setup needed', "Sent from Sellar's number", 'Activated after payment'],
      icon: FiZap,
      bar: 'from-purple-400 to-purple-600',
      iconCls: 'bg-purple-50 text-purple-600',
      ring: 'ring-purple-500',
      btn: 'bg-purple-600 hover:bg-purple-700 text-white',
      tick: 'bg-purple-100 text-purple-600',
      panelBg: 'bg-purple-50/60',
    },
  ];

const WAChooseProvider: React.FC = () => {
  const navigate = useNavigate();
  const { currentUser } = useAuth();
  const companyId = currentUser?.companyId;

  const [selected, setSelected] = useState<ProviderId | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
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
        if (official) setSelected('official');
        const sellar = x.activeTier === 'sellar' && x.active ? readLivePlan(x.sellarPlan) : null;
        if (sellar) {
          setActivePlan(sellar);
          setSelected('sellar');
        }
      })
      .catch(() => { });
  }, [companyId]);

  // Paid before auto-activation existed and still waiting on the team.
  const awaitingManualActivation = !activePlan && existingRequestStatus === 'paid';
  // The setup guide only opens once a plan is paid (or the number is already live).
  const canSetUpOfficial = !!officialPlan || officialConnected;

  const handleSelect = (id: ProviderId) => {
    if (id === 'personal') {
      navigate(ROUTES.WHATSAPP_PLAN);
      return;
    }
    const opening = selected !== id;
    setSelected(opening ? id : null);
    if (opening) {
      setTimeout(() => panelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
    }
  };

  const statusFor = (id: ProviderId): string | null => {
    if (id === 'official') return officialConnected ? 'Connected' : officialPlan ? 'Plan active' : null;
    if (id === 'sellar') return activePlan ? 'Plan active' : null;
    return null;
  };

  return (
    <div className="min-h-screen bg-gradient-to-b from-emerald-50/70 via-gray-100 to-gray-100 px-4 py-8 sm:py-12">
      <div className="w-full max-w-6xl mx-auto">
        {/* Header */}
        <div className="relative text-center mb-10 sm:mb-12">
          <div className="absolute left-0 top-0">
            <BackButton />
          </div>
          <span className="inline-block text-[11px] font-bold uppercase tracking-widest text-emerald-700 bg-emerald-100 rounded-full px-3 py-1">
            WhatsApp Marketing
          </span>
          <h1 className="mt-3 text-3xl sm:text-4xl font-black tracking-tight text-gray-900">
            Connect <span className="text-emerald-600">WhatsApp</span>
          </h1>
          <p className="mt-3 text-sm sm:text-base text-gray-600 max-w-xl mx-auto">
            Choose how you want to send WhatsApp messages to your customers.
            Pick an option to see plans and pricing.
          </p>
        </div>

        {/* Option cards */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 lg:gap-6 items-stretch max-w-md mx-auto lg:max-w-none">
          {PROVIDERS.map(p => {
            const Icon = p.icon;
            const isSelected = selected === p.id;
            const status = statusFor(p.id);
            const isToggle = p.id !== 'personal';

            return (
              <div
                key={p.id}
                onClick={() => handleSelect(p.id)}
                className={`relative flex flex-col bg-white rounded-md border overflow-hidden cursor-pointer transition-all duration-200 hover:-translate-y-1 hover:shadow-xl ${isSelected ? `ring-2 ${p.ring} border-transparent shadow-xl` : 'border-gray-200 shadow-sm'
                  }`}
              >
                <div className={`h-1.5 bg-gradient-to-r ${p.bar}`} />

                <div className="flex flex-col flex-1 p-6">
                  <div className="flex items-start justify-between gap-3">
                    <div className={`w-12 h-12 rounded-xl flex items-center justify-center ${p.iconCls}`}>
                      <Icon size={22} />
                    </div>
                    <div className="flex flex-col items-end gap-1.5">
                      <Badge tone={p.tone}>{p.badge}</Badge>
                      {status && (
                        <Badge tone="green">
                          <span className="inline-flex items-center gap-1"><FiCheck size={10} />{status}</span>
                        </Badge>
                      )}
                    </div>
                  </div>

                  <h3 className="mt-5 text-lg font-extrabold text-gray-900 leading-snug">{p.title}</h3>
                  <p className="mt-2 text-sm text-gray-600">{p.tagline}</p>

                  <ul className="mt-5 space-y-2.5 flex-1">
                    {p.points.map(pt => (
                      <li key={pt} className="flex items-center gap-3 text-sm text-gray-700">
                        <span className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${p.tick}`}>
                          <FiCheck size={12} strokeWidth={3} />
                        </span>
                        {pt}
                      </li>
                    ))}
                  </ul>

                  <button
                    type="button"
                    aria-expanded={isToggle ? isSelected : undefined}
                    className={`mt-6 w-full flex items-center justify-center gap-2 py-3 rounded-sm font-bold shadow-sm transition-colors ${p.btn}`}
                  >
                    {isToggle ? (isSelected ? 'Hide plans' : 'See plans') : 'View plans'}
                    {isToggle ? (
                      <FiChevronDown className={`transition-transform ${isSelected ? 'rotate-180' : ''}`} />
                    ) : (
                      <FiArrowRight />
                    )}
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {/* Full-width plans panel */}
        {selected && selected !== 'personal' && (() => {
          const p = PROVIDERS.find(x => x.id === selected)!;
          const Icon = p.icon;
          return (
            <div
              ref={panelRef}
              className="mt-8 scroll-mt-6 bg-white rounded-md border border-gray-200 shadow-md overflow-hidden"
            >
              <div className={`flex items-center justify-between gap-3 px-6 py-4 border-b border-gray-100 ${p.panelBg}`}>
                <div className="flex items-center gap-3">
                  <div className={`w-9 h-9 rounded-lg flex items-center justify-center ${p.iconCls}`}>
                    <Icon size={18} />
                  </div>
                  <h2 className="text-base sm:text-lg font-extrabold text-gray-900">{p.panelTitle}</h2>
                </div>
                <button
                  type="button"
                  onClick={() => setSelected(null)}
                  aria-label="Close plans"
                  className="p-2 rounded-full text-gray-500 hover:bg-white hover:text-gray-900 transition-colors"
                >
                  <FiX size={18} />
                </button>
              </div>

              <div className="p-6 max-w-5xl mx-auto space-y-5">
                {selected === 'official' && (
                  <>
                    {officialConnected && !officialPlan && (
                      <div className="max-w-xl mx-auto w-full bg-green-50 border border-green-100 rounded-sm p-4 text-sm text-green-800 flex items-center gap-2">
                        <FiCheck className="shrink-0" />
                        Your official WhatsApp number is connected.
                      </div>
                    )}
                    {canSetUpOfficial && (
                      <button
                        onClick={() => navigate(ROUTES.WHATSAPP_OFFICIAL_SETUP)}
                        className="max-w-xl mx-auto w-full flex items-center justify-center gap-2 border border-blue-600 text-blue-700 py-2.5 rounded-sm font-bold hover:bg-blue-50 transition-colors"
                      >
                        {officialConnected ? 'Open setup guide' : 'Continue setup'} <FiArrowRight />
                      </button>
                    )}
                    <WAPlanPurchase kind="official" plans={OFFICIAL_WHATSAPP_PLANS} activePlan={officialPlan} disabled={!companyId} />
                    {!canSetUpOfficial && (
                      <p className="max-w-xl mx-auto text-xs text-gray-500 text-center">
                        Once payment is confirmed, the setup guide opens to connect your number.
                      </p>
                    )}
                  </>
                )}

                {selected === 'sellar' && (
                  awaitingManualActivation ? (
                    <div className="bg-purple-50 border border-purple-100 rounded-sm p-4 text-sm text-purple-800 flex items-center gap-2">
                      <FiCheck className="shrink-0" />
                      Payment received. We'll activate this shortly.
                    </div>
                  ) : (
                    <WAPlanPurchase kind="sellar" plans={SELLAR_WHATSAPP_PLANS} activePlan={activePlan} disabled={!companyId} />
                  )
                )}
              </div>
            </div>
          );
        })()}
      </div>
    </div>
  );
};

export default WAChooseProvider;
