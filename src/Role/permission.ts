import { Cata_Permissions } from '../Catalogue/enum/cata_permissions.enum';
import { Permissions, PLANS } from '../enums';

/**
 * Checks if a user's permission list includes a specific permission.
 * @param userPermissions The array of permissions the user has.
 * @param permissionToCheck The specific permission to check for.
 * @returns true if the permission exists in the array, false otherwise.
 */
export const hasPermission = (
    userPermissions: Permissions[],
    permissionToCheck: Permissions
): boolean => {
    // Ensure the user's permission array is valid before checking it.
    if (!userPermissions || userPermissions.length === 0) {
        return false;
    }

    // Check if the specific permission is included in the user's array.
    return userPermissions.includes(permissionToCheck);
};
// 2. Define all user roles
export type Role = 'Owner' | 'Manager' | 'Salesman' | 'agent' | 'agency';

export const Role = {
    Owner: 'Owner' as 'Owner',
    Manager: 'Manager' as 'Manager',
    Salesman: 'Salesman' as 'Salesman',
    Agent: 'agent' as 'agent',
    Agency: 'agency' as 'agency',
};

// KEEP THIS - It defines the shape of your user object
export interface User {
    uid: string;
    name: string;
    role: Role;
    permissions: (Permissions | Cata_Permissions)[];
    // Kept separate from the merged `permissions` array above because
    // Permissions and Cata_Permissions have overlapping string values
    // (e.g. both define 'ManageItems' for two different features) — a
    // flat merged array lets one silently satisfy a check meant for the
    // other. hasPermission/hasCataloguePermission check these instead.
    corePermissions?: Permissions[];
    cataloguePermissions?: Cata_Permissions[];
    companyId?: string;
    ownReferralCode?: string;
    Subscription?: {
        pack: string;
        isActive: boolean;
        expiryDate?: Date;
        /** True once the shop has paid for any plan. Decides lock vs free when a plan ends. */
        hasPaid?: boolean;
        /** A sign-up trial: when it ends the shop moves to the free plan instead of locking. */
        freeAfterTrial?: boolean;
        /** When a sign-up trial ended and the shop moved to the free plan. */
        trialEndedAt?: Date;
    };

    // --- NEW FIELDS FOR ARCHITECTURE ---
    // We lift these up so AppGuard can read them instantly
    plan: PLANS;
    isFirstLogin?: boolean;
}