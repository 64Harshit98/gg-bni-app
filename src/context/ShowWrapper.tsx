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
    /** Shown in place of the children when the free plan locks them. Use it for anything with figures in it: dimming would still show them. */
    locked?: React.ReactNode;
}

const addClass = (existing: any, extra: string) =>
    typeof existing === 'function'
        ? (state: any) => `${existing(state) ?? ''} ${extra}`.trim()
        : `${existing ?? ''} ${extra}`.trim();

const ShowWrapper = ({ children, requiredPermission, mode = 'hide', locked }: WrapperProps) => {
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
            if (locked !== undefined) return <>{locked}</>;
            const goUpgrade = (e: React.SyntheticEvent) => {
                // Only taps on the locked part itself. A tour step inside it draws its
                // Next and Skip buttons elsewhere on the page, but React sends them here too.
                if (!e.currentTarget.contains(e.target as Node)) return;
                e.preventDefault();
                e.stopPropagation();
                navigate(upgradeHref(feature));
            };
            const hint = `${UPGRADE_FEATURES[feature].title}: upgrade to unlock`;
            const element = React.isValidElement(children) ? children as React.ReactElement<any> : null;
            const lockProps = {
                className: addClass(element?.props.className, 'opacity-60'),
                'data-plan-locked': feature,
            };
            // A plain HTML element carries the lock itself. A wrapper around it would break
            // styles that count children, such as the first and last rows of a list.
            if (element && typeof element.type === 'string') {
                return React.cloneElement(element, { ...lockProps, title: hint, onClickCapture: goUpgrade });
            }
            // A component gets no title: many use that name for their own heading.
            const child = element ? React.cloneElement(element, lockProps) : children;
            return (
                // The child selector dims parts that don't take a className themselves.
                <span className="contents [&>*]:opacity-60" data-plan-lock="" onClickCapture={goUpgrade} title={hint}>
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
