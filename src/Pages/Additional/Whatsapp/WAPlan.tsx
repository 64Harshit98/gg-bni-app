import React from 'react';
import { useNavigate } from 'react-router-dom';
import { FiSend, FiTrendingUp, FiAward, FiArrowRight, FiCheck } from 'react-icons/fi';
import type { IconType } from 'react-icons';
import { Stepper } from '../../../Components/Stepper';
import { ROUTES } from '../../../constants/routes.constants';
import BackButton from '../../../Components/BackButton';
import { useAuth } from '../../../context/auth-context';
import { ROLES } from '../../../enums';
import Unauthorized from '../../../Pages/Unauthorized'; // path/naam grep se confirm karo
// --- DATA: WhatsApp Plans ---
const WHATSAPP_PLANS = [
    {
        id: 'wa_12k',
        name: '12,000 Messages',
        subtitle: 'Starter Pack',
        duration: 'Year',
        price: 2100,
        perMsg: '≈ ₹0.18 per message',
        tags: ['STARTER'],
        features: [
            '12,000 Messages / Year',
            'Text & Image Support',
            'Basic Reporting',
            'No Setup Fee'
        ],
        recommended: false
    },
    {
        id: 'wa_50k',
        name: '50,000 Messages',
        subtitle: 'Growth Pack',
        duration: 'Year',
        price: 3500,
        perMsg: '≈ ₹0.07 per message',
        tags: ['MOST POPULAR'],
        features: [
            '50,000 Messages / Year',
            'Priority Delivery',
            'Advanced Analytics',
            'Template Management',
            'Dedicated Support'
        ],
        recommended: true
    },
    {
        id: 'wa_unlimited',
        name: 'Unlimited Messages',
        subtitle: 'Enterprise Pack',
        duration: 'Year',
        price: 4200,
        perMsg: 'No limit on messages',
        tags: ['VIP ACCESS'],
        features: [
            'Unlimited Messaging',
            'Full API Access',
            'Custom Sender ID',
            '24/7 Priority Support',
            'Multi-agent Access'
        ],
        recommended: false
    }
];

const PLAN_STYLE: Record<string, { icon: IconType; iconCls: string }> = {
    wa_12k: { icon: FiSend, iconCls: 'bg-sky-50 text-sky-600' },
    wa_50k: { icon: FiTrendingUp, iconCls: 'bg-white/20 text-white' },
    wa_unlimited: { icon: FiAward, iconCls: 'bg-purple-50 text-purple-600' },
};

const WhatsAppSubscriptionPage: React.FC = () => {
    const navigate = useNavigate();
    const { currentUser, loading: authLoading } = useAuth();
    const isOwner = currentUser?.role === ROLES.OWNER;
    //const [expandedPlanId, setExpandedPlanId] = useState<string | null>(null);

    const handleSelectPlan = (plan: typeof WHATSAPP_PLANS[0]) => {
        if (!isOwner) return;
        navigate('/whatsapp-details', { state: { selectedPlan: plan } });
    };

    // const toggleExpand = (id: string) => {
    //     setExpandedPlanId(prev => (prev === id ? null : id));
    // };
    const handleGlobalStepClick = (stepNumber: number) => {
        if (stepNumber === 1) {
            // Navigate back to Plan Selection
            navigate(ROUTES.WHATSAPP_PLAN || '/whatsapp-plans');
        }
        // Step 3 is current page, do nothing
    };
    if (authLoading) return null;

    if (!isOwner) return <Unauthorized />;

    return (
        <div className="min-h-screen bg-gradient-to-b from-emerald-50/70 via-gray-100 to-gray-100 font-sans">

            {/* --- SECTION 1: HEADER (Scrolls Away) --- */}
            <div className="pt-3 pb-2 px-4 text-center max-w-6xl mx-auto relative">
                <div className="absolute left-4 top-3">
                    <BackButton />
                </div>

                <span className="inline-block text-[11px] font-bold uppercase tracking-widest text-emerald-700 bg-emerald-100 rounded-full px-3 py-1">
                    WhatsApp Marketing
                </span>

                <h1 className="mt-2 text-2xl sm:text-3xl font-black tracking-tight text-gray-900">
                    Choose Your <span className="text-emerald-600">Message Plan</span>
                </h1>
            </div>
            <div className="sticky top-0 z-50 backdrop-blur-md bg-gray-100/80 border-b border-gray-200/60 transition-all duration-300">
                <div className="max-w-md mx-auto px-6 py-2">
                    <Stepper
                        totalSteps={3}
                        currentStep={1}
                        onStepClick={handleGlobalStepClick}
                        activeClassName="bg-emerald-600 text-white"
                        completedClassName="bg-emerald-100 text-emerald-600"
                        connectorClassName="bg-emerald-600"
                    />
                    <div className="flex justify-between text-[10px] font-bold text-gray-400 uppercase tracking-wider mt-1 px-1">
                        <span className="text-emerald-600">Select Plan</span>
                        <span className="text-center">Details</span>
                        <span className="text-center">Verification</span>
                    </div>
                </div>
            </div>

            {/* --- SECTION 3: SCROLLABLE CONTENT (Cards) --- */}
            <div className="max-w-6xl mx-auto px-4 pb-8 pt-4 space-y-4">

                {/* Description Text */}
                <p className="text-center text-sm text-gray-600 max-w-xl mx-auto">
                    Pick how many WhatsApp messages you need for the year. All plans are billed once a year.
                </p>

                {/* Cards Grid */}
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 lg:gap-6 items-stretch max-w-md mx-auto lg:max-w-none lg:py-2">
                    {WHATSAPP_PLANS.map((plan) => {
                        const isPopular = plan.recommended;
                        const style = PLAN_STYLE[plan.id];
                        const Icon = style.icon;

                        return (
                            <div
                                key={plan.id}
                                className={`relative flex flex-col bg-white rounded-md overflow-hidden transition-all duration-200 hover:-translate-y-1 hover:shadow-xl ${isPopular
                                    ? 'shadow-xl ring-2 ring-emerald-500 lg:-my-2'
                                    : 'border border-gray-200 shadow-sm'
                                    }`}
                            >
                                {/* Top: icon, pack, messages, price */}
                                <div
                                    className={`relative p-5 ${isPopular
                                        ? 'bg-gradient-to-br from-emerald-600 to-emerald-700 text-white'
                                        : 'bg-gradient-to-br from-gray-50 to-white'
                                        }`}
                                >
                                    {isPopular && (
                                        <span className="absolute top-4 right-4 px-2.5 py-1 rounded-sm text-[10px] font-bold uppercase tracking-wider bg-white text-emerald-700 shadow-sm">
                                            Most popular
                                        </span>
                                    )}

                                    <div className="flex items-center gap-3">
                                        <div className={`w-9 h-9 rounded-lg flex items-center justify-center ${style.iconCls}`}>
                                            <Icon size={18} />
                                        </div>
                                        <p className={`text-xs font-bold uppercase tracking-wider ${isPopular ? 'text-emerald-100' : 'text-gray-400'}`}>
                                            {plan.subtitle}
                                        </p>
                                    </div>

                                    <h3 className={`mt-3 text-xl font-extrabold ${isPopular ? 'text-white' : 'text-gray-900'}`}>
                                        {plan.name}
                                    </h3>
                                    <p className={`text-sm font-medium ${isPopular ? 'text-emerald-100' : 'text-emerald-600'}`}>
                                        {plan.perMsg}
                                    </p>

                                    <div className="mt-3 flex items-baseline gap-1.5">
                                        <span className={`text-3xl font-black leading-none ${isPopular ? 'text-white' : 'text-gray-900'}`}>
                                            ₹{plan.price.toLocaleString('en-IN')}
                                        </span>
                                        <span className={`text-sm font-medium ${isPopular ? 'text-emerald-100' : 'text-gray-400'}`}>
                                            per {plan.duration.toLowerCase()}
                                        </span>
                                    </div>
                                </div>

                                {/* Bottom: features + CTA */}
                                <div className="flex flex-col flex-1 p-5">
                                    <p className="text-xs font-bold uppercase tracking-wider text-gray-400 mb-3">What's included</p>

                                    {/* slice(1): first feature repeats the message count shown above */}
                                    <ul className="space-y-2.5 flex-1">
                                        {plan.features.slice(1).map((feature) => (
                                            <li key={feature} className="flex items-center gap-3 text-sm text-gray-700">
                                                <span className="w-5 h-5 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center shrink-0">
                                                    <FiCheck size={12} strokeWidth={3} />
                                                </span>
                                                {feature}
                                            </li>
                                        ))}
                                    </ul>

                                    <button
                                        onClick={() => handleSelectPlan(plan)}
                                        className={`mt-5 w-full flex items-center justify-center gap-2 py-2.5 rounded-sm font-bold shadow-sm transition-all active:scale-[0.98] ${isPopular
                                            ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                                            : 'bg-gray-900 text-white hover:bg-gray-800'
                                            }`}
                                    >
                                        Choose {plan.subtitle} <FiArrowRight />
                                    </button>
                                </div>
                            </div>
                        );
                    })}
                </div>
            </div>
        </div>
    );
};

export default WhatsAppSubscriptionPage;