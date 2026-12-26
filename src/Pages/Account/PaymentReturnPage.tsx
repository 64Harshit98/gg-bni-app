import React from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { CANVAS_DOTS } from '../../Components/StatusShell';
import sellarLogo from '../../assets/sellar-logo-heading.png';
import { ROUTES } from '../../constants/routes.constants';
import { useAuth } from '../../context/auth-context';
import { PLANS } from '../../enums';

// Landing page for the browser redirect ICICI sends after a customer
// completes (or abandons) checkout on its hosted page. Activation itself
// already happened server-side in paymentWebhook — this is purely a
// friendly confirmation screen.
const PaymentReturnPage: React.FC = () => {
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const status = searchParams.get('status');
    const isSuccess = status === 'success';
    const isPending = status === 'pending';

    // Same plan → dashboard mapping PermissionWrapper uses.
    const { currentUser } = useAuth();
    const isCatalogueOnly = currentUser?.plan === PLANS.CATALOGUE_PRO || currentUser?.plan === PLANS.CALC_CATALOG;
    const dashboardRoute = isCatalogueOnly ? ROUTES.CHOME : ROUTES.HOME;

    // paymentWebhook adds ?product= for WhatsApp plan payments.
    const product = searchParams.get('product');
    const next = product === 'whatsapp_official'
        ? { success: ROUTES.WHATSAPP_OFFICIAL_SETUP, successLabel: 'Continue WhatsApp setup', back: ROUTES.WHATSAPP_CHOOSE, backLabel: 'Back to WhatsApp plans' }
        : product === 'whatsapp'
            ? { success: ROUTES.WHATSAPP_CHOOSE, successLabel: 'Go to WhatsApp', back: ROUTES.WHATSAPP_CHOOSE, backLabel: 'Back to WhatsApp plans' }
            : { success: dashboardRoute, successLabel: 'Go to Dashboard', back: ROUTES.SUBSCRIPTION_PAGE, backLabel: 'Back to Subscription' };

    return (
        <div className="fixed inset-0 z-[100] h-screen w-screen overflow-hidden bg-canvas">
            <div aria-hidden="true" className={`pointer-events-none absolute inset-0 ${CANVAS_DOTS}`} />

            <div className="relative z-10 flex h-full w-full items-center justify-center px-4">
                <div className="flex w-full max-w-sm flex-col items-center rounded-sm border border-line bg-white p-8 text-center shadow-float">
                    <img src={sellarLogo} alt="Sellar" className="mb-6 w-40" />

                    {isSuccess ? (
                        <>
                            <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-green-100 text-green-600">
                                <svg className="h-8 w-8" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                                </svg>
                            </div>
                            <h1 className="text-lg font-bold text-gray-900">Payment successful</h1>
                            <p className="mt-1 text-sm text-gray-500">Your plan has been activated.</p>
                        </>
                    ) : isPending ? (
                        <>
                            <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-amber-100 text-amber-600">
                                <svg className="h-8 w-8" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                                </svg>
                            </div>
                            <h1 className="text-lg font-bold text-gray-900">Payment pending</h1>
                            <p className="mt-1 text-sm text-gray-500">We're still confirming your payment. Check back shortly.</p>
                        </>
                    ) : (
                        <>
                            <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-red-100 text-red-600">
                                <svg className="h-8 w-8" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                                </svg>
                            </div>
                            <h1 className="text-lg font-bold text-gray-900">Payment failed</h1>
                            <p className="mt-1 text-sm text-gray-500">Your payment could not be completed. No charges were activated.</p>
                        </>
                    )}

                    <button
                        onClick={() => navigate(isSuccess ? next.success : next.back, { replace: true })}
                        className="mt-6 w-full rounded-sm bg-blue-600 py-2.5 font-semibold text-white transition-colors hover:bg-blue-700"
                    >
                        {isSuccess ? next.successLabel : next.backLabel}
                    </button>
                </div>
            </div>
        </div>
    );
};

export default PaymentReturnPage;
