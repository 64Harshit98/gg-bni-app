import { useCallback, useEffect, useState } from 'react';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { Loader2 } from 'lucide-react';
import { usePlanTone } from '../../lib/catalogueArea';
import RenewLockScreen from './RenewLockScreen';

interface Props {
    companyId: string;
    pack: string;
}

type State = 'moving' | 'clock' | 'error' | 'locked';

/**
 * A sign-up trial has just run out. The server moves the shop to the free plan
 * (endMyTrial) and the app reloads on it. Usually this shows for a second; the
 * 15-minute job has often moved the shop already.
 */
const TrialEndingScreen = ({ companyId, pack }: Props) => {
    const cat = usePlanTone() === 'catalogue';
    const [state, setState] = useState<State>('moving');

    const move = useCallback(() => {
        setState('moving');
        httpsCallable<unknown, { status: string }>(getFunctions(), 'endMyTrial')({})
            .then(({ data }) => {
                if (data.status === 'moved' || data.status === 'free') window.location.reload();
                // The server says the trial is still running: this device's clock is ahead.
                else if (data.status === 'wait') setState('clock');
                // Paid or activated by hand: a normal plan end, so the renew screen.
                else setState('locked');
            })
            .catch((err) => {
                console.error('endMyTrial failed', err);
                setState('error');
            });
    }, []);

    useEffect(() => { move(); }, [move]);

    if (state === 'locked') return <RenewLockScreen companyId={companyId} pack={pack} />;

    const message = {
        moving: 'Your 3-day trial has ended. Moving your shop to the free plan…',
        clock: "Your trial hasn't ended yet, but this phone's clock says it has. Check the date and time in your phone's settings.",
        error: "We couldn't move your shop to the free plan just now. Check your internet and try again.",
    }[state];

    return (
        <div className={`min-h-screen grid place-items-center p-4 text-[#0f172b] ${cat ? 'bg-[#fff7ed]' : 'bg-[#eef2ff]'}`}>
            <div className={`w-full max-w-[400px] bg-white border rounded-sm shadow-sm p-6 text-center ${cat ? 'border-[#f6e1d0]' : 'border-[#dfe6fb]'}`}>
                {state === 'moving' && <Loader2 className={`mx-auto mb-3 size-6 animate-spin ${cat ? 'text-[#c2410c]' : 'text-[#155dfc]'}`} />}
                <p className="m-0 text-sm leading-[22px] text-[#45556c]">{message}</p>
                {state !== 'moving' && (
                    <button onClick={move}
                        className={`mt-4 h-9 rounded-sm px-4 text-sm font-medium text-white ${cat ? 'bg-[#c2410c] hover:bg-[#9a3412]' : 'bg-[#155dfc] hover:bg-[#1447e6]'}`}>
                        Try again
                    </button>
                )}
            </div>
        </div>
    );
};

export default TrialEndingScreen;
