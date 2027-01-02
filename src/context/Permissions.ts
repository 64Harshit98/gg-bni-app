// utils/permissionSync.ts
import { db } from '../lib/Firebase';
import { doc, setDoc } from 'firebase/firestore';
import { getDefaultPermissions } from '../Pages/Settings/Permissionsetting';

export const syncCompanyPermissions = async (
    companyId: string,
    role: string,
    existingFromDb: any[],
    docExists: boolean,
    syncedDefaults?: any[]   // NEW: doc ka syncedDefaults field (caller se pass hoga)
) => {
    const defaults = getDefaultPermissions(role);
    if (docExists) {
        // Sirf nayi defaults merge hongi; purane docs (stamp nahi) me current defaults ko already-synced maano
        const hasStamp = Array.isArray(syncedDefaults);
        const alreadySynced: any[] = hasStamp ? syncedDefaults! : defaults;
        const newDefaults = defaults.filter(p => !alreadySynced.includes(p));
        const merged = Array.from(new Set([...(existingFromDb || []), ...newDefaults]));
        const changed = newDefaults.length > 0 || !hasStamp;

        if (changed) {
            const docRef = doc(db, 'companies', companyId, 'permissions', role);
            try {
                // Write the MERGED list — writing `defaults` here would wipe any
                // permissions the owner customised for this role.
                await setDoc(docRef, {
    allowedPermissions: merged,
    syncedDefaults: defaults,
    lastAutoSync: new Date()
}, { merge: true });
            
            } catch (err) {
                console.error(`Failed to auto-sync permissions for ${role}`, err);
            }
        }

        return merged;
    }

    // Document doesn't exist yet (first-ever login for this role) — seed it with defaults.
    // Only the owner (or a role allowed to set permissions) may write it: anyone else
    // logs in with the defaults and the doc is saved when the owner next logs in.
    const docRef = doc(db, 'companies', companyId, 'permissions', role);
    try {
        await setDoc(docRef, {
            allowedPermissions: defaults,
            lastAutoSync: new Date()
        }, { merge: true });
    } catch (err) {
        console.error(`Failed to seed permissions for ${role}`, err);
    }

    return defaults;
};