import { useEffect } from 'react';
import { doc, onSnapshot, updateDoc } from 'firebase/firestore';
import { auth, db } from '../lib/Firebase';
import { isLitePlan } from '../constants/freePlan';
import { getDeviceId } from '../lib/deviceId';
import { logoutUser } from '../lib/AuthOperations';
import { loginDecision, readActiveLogin, setSignedOutNote, type ActiveLogin } from '../lib/oneLogin';
import { useShopUser } from './auth-context';

/** Free plan: one login at a time. Signing in on another device signs this one out. Paid shops are not checked. */
const OneLoginGuard = () => {
    const shopUser = useShopUser();
    const companyId = shopUser?.companyId;
    const uid = shopUser?.uid;
    const active = isLitePlan(shopUser?.plan);

    useEffect(() => {
        const user = auth.currentUser;
        if (!active || !companyId || !uid || user?.uid !== uid) return;
        let stopped = false;
        let unsubscribe: (() => void) | undefined;

        (async () => {
            const at = new Date((await user.getIdTokenResult()).authTime).getTime();
            if (stopped || !Number.isFinite(at)) return;
            // Storage blocked: the sign-in time stands in for the device, so a reload is still the same login.
            const mine: ActiveLogin = { device: getDeviceId() ?? `login-${at}`, at };
            const ref = doc(db, 'companies', companyId, 'users', uid);
            let claimed = false;

            // Metadata changes too: they are what says that a cached copy was confirmed by the server.
            unsubscribe = onSnapshot(ref, { includeMetadataChanges: true }, (snap) => {
                // Only the server knows which login is the newest; a cached copy can be old.
                if (stopped || !snap.exists() || snap.metadata.fromCache || snap.metadata.hasPendingWrites) return;
                const decision = loginDecision(mine, readActiveLogin(snap.data().activeLogin));
                if (decision === 'claim' && !claimed) {
                    claimed = true;
                    updateDoc(ref, { activeLogin: mine }).catch((err) => console.warn('Could not save the active login:', err));
                } else if (decision === 'signOut') {
                    stopped = true;
                    setSignedOutNote('You were logged out because this account was opened on another phone, computer or browser. The free plan allows one login at a time.');
                    logoutUser().catch((err) => console.error('Sign-out failed:', err));
                }
            }, (err) => console.warn('One-login check stopped:', err));
        })().catch((err) => console.warn('One-login check could not start:', err));

        return () => { stopped = true; unsubscribe?.(); };
    }, [active, companyId, uid]);

    return null;
};

export default OneLoginGuard;
