import React, { useState, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import { updateProfile } from 'firebase/auth';
import { db, auth } from '../../../lib/Firebase';
import { useAuth } from '../../../context/auth-context';
import { ROUTES } from '../../../constants/routes.constants';
import { Stepper } from '../../../Components/Stepper';
import { botMasterService, BMS_FIXED_PASSWORD } from './WhatsappApi';
import BackButton from '../../../Components/BackButton';
import { FiUser, FiMapPin, FiPhone, FiLock, FiCheck, FiArrowRight } from 'react-icons/fi';
import type { IconType } from 'react-icons';

// --- Types ---
interface ProfileData {
    name: string;
    email: string;
    streetAddress: string;
    city: string;
    state: string;
    postalCode: string;
    phoneNumber: string;
    authToken?: string;
    customerUid?: string;
}

interface PlanData {
    id: string;
    name: string;
    subtitle?: string; // sent by WhatsAppSubscriptionPage inside the plan object
    price: number;
    duration: string;
    features: string[];
}

const LABEL = 'block text-xs font-bold text-gray-500 uppercase tracking-wider mb-1.5';
const INPUT =
    'w-full p-3 bg-gray-50 border border-gray-200 rounded-sm text-sm text-gray-800 font-medium placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 transition-all';

const SectionTitle: React.FC<{ icon: IconType; title: string; hint?: string }> = ({ icon: Icon, title, hint }) => (
    <div className="flex items-center gap-3">
        <span className="w-9 h-9 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
            <Icon size={18} />
        </span>
        <div>
            <h2 className="text-base font-extrabold text-gray-900 leading-tight">{title}</h2>
            {hint && <p className="text-xs text-gray-500">{hint}</p>}
        </div>
    </div>
);

// --- Hook to Fetch & Save Profile Data ---
const useProfileData = (userId?: string, companyId?: string) => {
    const [profile, setProfile] = useState<Partial<ProfileData>>({});
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        if (!userId || !companyId) {
            setLoading(false);
            return;
        }
        const fetchProfileData = async () => {
            setLoading(true);
            try {
                const userDocRef = doc(db, 'companies', companyId, 'users', userId);
                const businessDocRef = doc(db, 'companies', companyId, 'business_info', companyId);

                const [userDocSnap, businessDocSnap] = await Promise.all([
                    getDoc(userDocRef),
                    getDoc(businessDocRef),
                ]);

                const userData = userDocSnap.exists() ? userDocSnap.data() : {};
                const businessData = businessDocSnap.exists() ? businessDocSnap.data() : {};

                // businessData's keys don't match ProfileData's — map them explicitly
                // instead of spreading raw Firestore field names (botMasterToken etc.)
                // straight into a shape that expects authToken/customerUid/phoneNumber.
                // business_info.phoneNumber is stored as a plain 10-digit number (no country
                // code), but this flow's phoneNumber always carries the "91" prefix — normalize
                // when falling back to it.
                const fallbackPhone = businessData.phoneNumber ? `91${businessData.phoneNumber}` : '';

                setProfile({
                    ...userData,
                    ...businessData,
                    // Prefer the number already linked for WhatsApp; if this is the first time
                    // through this flow, default to the company's existing contact number
                    // (same one used on invoices/QR codes) instead of leaving it blank.
                    phoneNumber: businessData.whatsappNumber || fallbackPhone,
                    authToken: businessData.botMasterToken,
                    customerUid: businessData.botMasterCustomerUid
                });
            } catch (err) {
                console.error("Error fetching data:", err);
            } finally {
                setLoading(false);
            }
        };
        fetchProfileData();
    }, [userId, companyId]);

    // Add planData?: PlanData to the parameters
    const saveData = async (data: Partial<ProfileData>, planData?: PlanData) => {
        if (!userId || !companyId || !auth.currentUser) throw new Error("Auth missing");

        const userDocRef = doc(db, 'companies', companyId, 'users', userId);
        const businessDocRef = doc(db, 'companies', companyId, 'business_info', companyId);

        const promises = [];

        // 1. Update personal name
        if (data.name && auth.currentUser.displayName !== data.name) {
            promises.push(updateProfile(auth.currentUser, { displayName: data.name }));
        }
        promises.push(setDoc(userDocRef, { name: data.name }, { merge: true }));

        // 2. Save WhatsApp credentials and Plan details COMPANY-WIDE
        const businessUpdateData: any = {
            streetAddress: data.streetAddress,
            city: data.city,
            state: data.state,
            postalCode: data.postalCode,
            whatsappNumber: data.phoneNumber,
            updatedAt: serverTimestamp()
        };

        if (data.authToken) {
            businessUpdateData.botMasterToken = data.authToken;
        }
        if (data.customerUid) {
            businessUpdateData.botMasterCustomerUid = data.customerUid;
        }

        // --- NEW: Attach the selected plan details ---
        if (planData) {
            businessUpdateData.whatsappPlan = {
                planId: planData.id,
                planName: planData.name,
                planPrice: planData.price,
                duration: planData.duration,
                subscribedAt: serverTimestamp()
            };
        }

        promises.push(setDoc(businessDocRef, businessUpdateData, { merge: true }));

        await Promise.all(promises);
    };

    return { profile, loading, saveData };
};

// --- Main Component ---
const WhatsAppDetailsPage: React.FC = () => {
    const navigate = useNavigate();
    const location = useLocation();
    const { currentUser, loading: authLoading } = useAuth();

    const selectedPlan = location.state?.selectedPlan as PlanData | undefined;

    const companyId = (currentUser as any)?.companyId || currentUser?.uid;
    const { profile, loading: dataLoading, saveData } = useProfileData(currentUser?.uid, companyId);

    const [formData, setFormData] = useState<Partial<ProfileData>>({});
    const [isSaving, setIsSaving] = useState(false);
    const [statusMessage, setStatusMessage] = useState<string>('');

    useEffect(() => {
        if (profile) {
            setFormData(profile);
        }
    }, [profile]);

    const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const { name, value } = e.target;
        setFormData(prev => ({ ...prev, [name]: value }));
    };

    // --- MAIN ACTION: Register & Save ---
    const handleConfirm = async () => {
        // 1. Validation (Password removed)
        if (!formData.phoneNumber) {
            alert("Please enter a valid phone number.");
            return;
        }

        setIsSaving(true);

        try {
            let customerUid = formData.customerUid;
            let newToken = formData.authToken;

            // If this user already completed registration in a previous, abandoned attempt,
            // don't register again — just continue on to Verification with what we saved.
            if (!customerUid || !newToken) {
                setStatusMessage('Registering account...');
                try {
                    // register_customer's response already includes user.auth_token —
                    // this is the persistent token used by session/QR endpoints (not a login JWT).
                    const registerResponse = await botMasterService.registerUser({
                        name: formData.name || "User",
                        email: formData.email || "user@example.com",
                        phone: formData.phoneNumber,
                        password: BMS_FIXED_PASSWORD
                    });
                    customerUid = registerResponse?.user?.uid;
                    newToken = registerResponse?.user?.auth_token;
                } catch (registerError: any) {
                    // Registration failing likely means this phone/email is already registered
                    // (e.g. the user left the signup flow last time right after this step).
                    // Fall back to logging into the existing account instead of failing outright.
                    const loginResponse = await botMasterService.loginCustomer(formData.phoneNumber, BMS_FIXED_PASSWORD);
                    customerUid = loginResponse.user?.uid;
                    newToken = loginResponse.user?.auth_token;

                    if (!newToken || !customerUid) {
                        throw new Error(loginResponse.message || "Registration failed: could not obtain account credentials.");
                    }
                }
            }

            // 2. Save to Firestore
            setStatusMessage('Saving details...');
            await saveData({
                ...formData,
                authToken: newToken,
                customerUid
            }, selectedPlan);

            // 3. Navigate to Verification
            navigate(ROUTES.WHATSAPP_VERIFICATION, {
                state: {
                    phoneNumber: formData.phoneNumber,
                    selectedPlan: selectedPlan,
                    authToken: newToken,
                    customerUid
                }
            });

        } catch (error: any) {
            console.error("Failed to process:", error);
            const errMsg = error.response?.data?.message || error.message || "Unknown error";
            alert(`Registration Error: ${errMsg}`);
        } finally {
            setIsSaving(false);
            setStatusMessage('');
        }
    };

    const handleGlobalStepClick = (stepNumber: number) => {
        if (stepNumber === 1) navigate(ROUTES.WHATSAPP_PLAN || '/whatsapp-plans');
        else if (stepNumber === 2) navigate(ROUTES.WHATSAPP_DETAILS || '/whatsapp-details', { state: { ...location.state } });
    };

    const isLoading = authLoading || dataLoading;

    // "91" + exactly 10 digits. Earlier, clearing the input left "91" in state, which still counted as filled.
    const canSubmit = /^91\d{10}$/.test(formData.phoneNumber || '') && !!selectedPlan && !isSaving;

    if (isLoading) return <div className="min-h-screen flex items-center justify-center text-gray-500">Loading details...</div>;
    if (!currentUser) return <div className="min-h-screen flex items-center justify-center text-red-500">Please log in.</div>;

    return (
        <div className="min-h-screen bg-gradient-to-b from-emerald-50/70 via-gray-100 to-gray-100 font-sans">

            {/* --- Header --- */}
            <div className="pt-3 pb-2 px-4 text-center max-w-6xl mx-auto relative">
                <div className="absolute left-4 top-3">
                    <BackButton />
                </div>
                <span className="inline-block text-[11px] font-bold uppercase tracking-widest text-emerald-700 bg-emerald-100 rounded-full px-3 py-1">
                    WhatsApp Marketing
                </span>
                <h1 className="mt-2 text-2xl sm:text-3xl font-black tracking-tight text-gray-900">
                    Confirm Your <span className="text-emerald-600">Details</span>
                </h1>
            </div>

            {/* --- Stepper --- */}
            <div className="sticky top-0 z-50 backdrop-blur-md bg-gray-100/80 border-b border-gray-200/60">
                <div className="max-w-md mx-auto px-6 py-2">
                    <Stepper
                        totalSteps={3}
                        currentStep={2}
                        onStepClick={handleGlobalStepClick}
                        activeClassName="bg-emerald-600 text-white"
                        completedClassName="bg-emerald-100 text-emerald-600"
                        connectorClassName="bg-emerald-600"
                    />
                    <div className="flex justify-between text-[10px] font-bold text-gray-400 uppercase tracking-wider mt-1 px-1">
                        <span className="cursor-pointer hover:text-emerald-600" onClick={() => handleGlobalStepClick(1)}>Select Plan</span>
                        <span className="text-emerald-600">Details</span>
                        <span className="text-center">Verification</span>
                    </div>
                </div>
            </div>

            <div className="max-w-6xl mx-auto px-4 pb-10 pt-6">
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 lg:gap-8 items-start">

                    {/* Left: form */}
                    <div className="lg:col-span-2 bg-white rounded-md border border-gray-200 shadow-sm divide-y divide-gray-100">

                        {/* Personal details */}
                        <section className="p-6">
                            <SectionTitle icon={FiUser} title="Personal details" hint="Used to create your WhatsApp account." />
                            <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div>
                                    <label className={LABEL}>Full name</label>
                                    <input
                                        type="text"
                                        name="name"
                                        value={formData.name || ''}
                                        onChange={handleChange}
                                        className={INPUT}
                                        placeholder="Enter your name"
                                    />
                                </div>
                                <div>
                                    <label className={LABEL}>Email address</label>
                                    <div className="relative">
                                        <div className="w-full p-3 pr-9 bg-gray-100 border border-gray-200 rounded-sm text-sm text-gray-500 font-medium cursor-not-allowed truncate">
                                            {formData.email}
                                        </div>
                                        <FiLock size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400" />
                                    </div>
                                </div>
                            </div>
                        </section>

                        {/* Address */}
                        <section className="p-6">
                            <SectionTitle icon={FiMapPin} title="Registered address" />
                            <div className="mt-4 space-y-4">
                                <input type="text" name="streetAddress" value={formData.streetAddress || ''} onChange={handleChange} className={INPUT} placeholder="Street address" />
                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                                    <input type="text" name="city" value={formData.city || ''} onChange={handleChange} className={INPUT} placeholder="City" />
                                    <input type="text" name="state" value={formData.state || ''} onChange={handleChange} className={INPUT} placeholder="State" />
                                    <input type="text" name="postalCode" value={formData.postalCode || ''} onChange={handleChange} className={INPUT} placeholder="Postal code" />
                                </div>
                            </div>
                        </section>

                        {/* WhatsApp number */}
                        <section className="p-6">
                            <SectionTitle icon={FiPhone} title="WhatsApp number" hint="Use the number you want to link with WhatsApp." />
                            <div className="mt-4 max-w-md">
                                <div className="flex">
                                    <span className="inline-flex items-center px-4 bg-gray-100 border border-r-0 border-gray-200 rounded-l-sm text-gray-700 text-sm font-bold">
                                        +91
                                    </span>
                                    <input
                                        type="tel"
                                        name="phoneNumber"
                                        value={formData.phoneNumber ? formData.phoneNumber.replace(/^91/, '') : ''}
                                        onChange={(e) => {
                                            const rawNumber = e.target.value.replace(/\D/g, '');
                                            handleChange({
                                                target: { name: 'phoneNumber', value: '91' + rawNumber }
                                            } as any);
                                        }}
                                        className={`${INPUT} rounded-l-none`}
                                        placeholder="9876543210"
                                        maxLength={10}
                                    />
                                </div>
                                <p className="text-xs text-gray-500 mt-1.5">
                                    Enter your 10-digit number. The country code is added automatically.
                                </p>
                            </div>
                        </section>
                    </div>

                    {/* Right: order summary */}
                    <div className="lg:col-span-1 lg:sticky lg:top-24">
                        <div className="bg-white rounded-md border border-gray-200 shadow-md overflow-hidden">

                            {selectedPlan ? (
                                <>
                                    <div className="p-5 bg-gradient-to-br from-emerald-600 to-emerald-700 text-white">
                                        <p className="text-xs font-bold uppercase tracking-wider text-emerald-100">
                                            {selectedPlan.subtitle || 'Selected plan'}
                                        </p>
                                        <h2 className="mt-1 text-xl font-extrabold">{selectedPlan.name}</h2>
                                        <div className="mt-3 flex items-baseline gap-1.5">
                                            <span className="text-3xl font-black leading-none">
                                                ₹{selectedPlan.price.toLocaleString('en-IN')}
                                            </span>
                                            <span className="text-sm font-medium text-emerald-100">
                                                per {selectedPlan.duration.toLowerCase()}
                                            </span>
                                        </div>
                                    </div>

                                    <div className="p-5 pb-4">
                                        {selectedPlan.features.length > 1 && (
                                            <ul className="space-y-2.5 pb-4 border-b border-gray-100">
                                                {selectedPlan.features.slice(1).map((f) => (
                                                    <li key={f} className="flex items-center gap-3 text-sm text-gray-700">
                                                        <span className="w-5 h-5 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center shrink-0">
                                                            <FiCheck size={12} strokeWidth={3} />
                                                        </span>
                                                        {f}
                                                    </li>
                                                ))}
                                            </ul>
                                        )}

                                        <div className="pt-4 space-y-2 text-sm">
                                            <div className="flex justify-between">
                                                <span className="text-gray-600">Subtotal</span>
                                                <span className="font-medium text-gray-900">₹{selectedPlan.price.toLocaleString('en-IN')}</span>
                                            </div>
                                            <div className="flex justify-between">
                                                <span className="text-gray-600">Taxes</span>
                                                <span className="text-xs font-semibold text-emerald-600">Inclusive</span>
                                            </div>
                                            <div className="flex justify-between items-center pt-3 border-t border-gray-100">
                                                <span className="font-bold text-gray-900">Total</span>
                                                <span className="text-xl font-black text-gray-900">₹{selectedPlan.price.toLocaleString('en-IN')}</span>
                                            </div>
                                        </div>
                                    </div>
                                </>
                            ) : (
                                <div className="m-5 text-center py-6 bg-gray-50 rounded-sm border border-dashed border-gray-300">
                                    <p className="text-gray-500 text-sm">No plan selected</p>
                                    <button onClick={() => navigate(-1)} className="text-emerald-600 text-sm font-semibold mt-2 hover:underline">
                                        Go back to plans
                                    </button>
                                </div>
                            )}

                            <div className="px-5 pb-5">
                                <button
                                    onClick={handleConfirm}
                                    disabled={!canSubmit}
                                    className={`w-full font-bold py-3 px-4 rounded-sm transition-all shadow-sm flex items-center justify-center gap-2 ${canSubmit
                                        ? 'bg-emerald-600 hover:bg-emerald-700 text-white active:scale-[0.98]'
                                        : 'bg-gray-300 text-gray-500 cursor-not-allowed'
                                        }`}
                                >
                                    {isSaving ? (
                                        <span className="flex items-center gap-2">
                                            <svg className="animate-spin h-4 w-4 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                                                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                                                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                                            </svg>
                                            {statusMessage || 'Processing...'}
                                        </span>
                                    ) : (
                                        <>Create Account &amp; Proceed <FiArrowRight /></>
                                    )}
                                </button>
                                <p className="text-xs text-center text-gray-400 mt-3">
                                    By proceeding, you agree to our Terms of Service.
                                </p>
                            </div>
                        </div>
                    </div>

                </div>
            </div>

        </div>
    );
};

export default WhatsAppDetailsPage;