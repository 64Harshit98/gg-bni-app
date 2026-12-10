import React from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from './auth-context';
import { Permissions } from '../enums';
import { Cata_Permissions } from '../Catalogue/enum/cata_permissions.enum';
import { planLockedFeature } from './Plan';
import { UPGRADE_FEATURES, upgradeHref } from '../constants/upgradeFeatures';

interface WrapperProps {
    children: React.ReactNode;
    requiredPermission: Permissions | Cata_Permissions;
    mode?: 'hide' | 'disable';
}

const addClass = (existing: any, extra: string) =>
    typeof existing === 'function'
        ? (state: any) => `${existing(state) ?? ''} ${extra}`.trim()
        : `${existing ?? ''} ${extra}`.trim();

const ShowWrapper = ({ children, requiredPermission, mode = 'hide' }: WrapperProps) => {
    const { currentUser, hasPermission, hasCataloguePermission } = useAuth();
    const navigate = useNavigate();

    const isCataloguePerm = Object.values(Cata_Permissions).includes(requiredPermission as any);

    const isAuthorized = isCataloguePerm
        ? hasCataloguePermission(requiredPermission as Cata_Permissions)
        : hasPermission(requiredPermission as Permissions);

    if (!isAuthorized) {
        // Free plan: a paid feature stays on screen, dimmed, and opens the
        // upgrade screen saying what it unlocks.
        const feature = planLockedFeature(currentUser?.plan, requiredPermission, isCataloguePerm);
        if (feature) {
            const goUpgrade = (e: React.SyntheticEvent) => {
                e.preventDefault();
                e.stopPropagation();
                navigate(upgradeHref(feature));
            };
            const hint = `${UPGRADE_FEATURES[feature].title}: upgrade to unlock`;
            const child = React.isValidElement(children)
                ? React.cloneElement(children as React.ReactElement<any>, {
                    className: addClass((children as React.ReactElement<any>).props.className, 'opacity-60'),
                    title: hint,
                    'data-plan-locked': feature,
                })
                : children;
            return (
                <span className="contents" onClickCapture={goUpgrade} title={hint}>
                    {child}
                </span>
            );
        }

        if (mode === 'disable' && React.isValidElement(children)) {
            const child = children as React.ReactElement<any>;
            return React.cloneElement(child, {
                className: addClass(child.props.className, 'opacity-40 grayscale pointer-events-none select-none'),
                onClick: (e: React.MouseEvent) => e.preventDefault(),
                tabIndex: -1,
                'aria-disabled': true,
                title: "You don't have permission to access this",
            });
        }
        if (mode === 'disable') {
            // Fallback agar children single valid element na ho (rare case)
            return (
                <span className="opacity-40 grayscale pointer-events-none select-none contents">
                    {children}
                </span>
            );
        }
        return null;
    }

    return <>{children}</>;
};

export default ShowWrapper;
