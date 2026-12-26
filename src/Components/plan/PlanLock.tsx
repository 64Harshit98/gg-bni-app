import type { ReactNode } from 'react';
import ShowWrapper from '../../context/ShowWrapper';
import { planLockedFeature } from '../../context/Plan';
import { useAuth } from '../../context/auth-context';
import type { Permissions } from '../../enums';
import { Cata_Permissions } from '../../Catalogue/enum/cata_permissions.enum';

/**
 * Locks its child on the free plan when `permission` is a paid feature, and
 * leaves it exactly as it is on every other plan. For parts that decide who
 * sees them in their own way (owner only, for example).
 */
const PlanLock = ({ permission, children }: { permission: Permissions | Cata_Permissions; children: ReactNode }) => {
    const { currentUser } = useAuth();
    const isCatalogue = (Object.values(Cata_Permissions) as string[]).includes(permission);
    return planLockedFeature(currentUser?.plan, permission, isCatalogue)
        ? <ShowWrapper requiredPermission={permission}>{children}</ShowWrapper>
        : <>{children}</>;
};

export default PlanLock;
