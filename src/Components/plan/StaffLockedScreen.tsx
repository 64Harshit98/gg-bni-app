import { useNavigate } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { logoutUser } from '../../lib/AuthOperations';
import { ROUTES } from '../../constants/routes.constants';
import { usePlanTone } from '../../lib/catalogueArea';

/** Shown to a staff login on a free (owner only) shop. */
const StaffLockedScreen = () => {
    const navigate = useNavigate();
    const cat = usePlanTone() === 'catalogue';
    const signOut = async () => {
        try { await logoutUser(); } finally { navigate(ROUTES.LANDING, { replace: true }); }
    };
    return (
        <div className={`min-h-screen grid place-items-center p-4 text-[#0f172b] ${cat ? 'bg-[#fff7ed]' : 'bg-[#eef2ff]'}`}>
            <div className={`w-full max-w-[420px] bg-white border rounded-sm shadow-sm p-6 text-center ${cat ? 'border-[#f6e1d0]' : 'border-[#dfe6fb]'}`}>
                <span className="mx-auto grid size-12 place-items-center rounded-sm bg-[#fff3dd] text-[#bb4d00]"><Lock className="size-6" /></span>
                <h1 className="mt-3 mb-1 text-lg font-semibold">Staff logins are locked</h1>
                <p className="m-0 text-sm leading-[22px] text-[#45556c]">
                    This shop is on Sellar's free plan, which is for the owner only. Ask the shop owner to upgrade to use your login again.
                </p>
                <button onClick={signOut} className={`mt-5 inline-flex h-10 w-full items-center justify-center rounded-sm px-4 text-sm font-medium text-white ${cat ? 'bg-[#c2410c] hover:bg-[#9a3412]' : 'bg-[#155dfc] hover:bg-[#1447e6]'}`}>
                    Log out
                </button>
            </div>
        </div>
    );
};

export default StaffLockedScreen;
