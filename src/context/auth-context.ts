import { createContext, useContext } from 'react';
import type { User } from '../Role/permission';
import { Permissions } from '../enums';
import { getFirestoreOperations } from '../lib/ItemsFirebase'; // Corrected path
import { Cata_Permissions } from '../Catalogue/enum/cata_permissions.enum';

export type StrictContextUser = Omit<User, 'companyId'> & { companyId: string };

export interface AuthContextType {
  currentUser: StrictContextUser | null;
  loading: boolean;
  hasPermission: (perm: Permissions) => boolean;
  hasCataloguePermission: (perm: Cata_Permissions) => boolean;
}

export const AuthContext = createContext<AuthContextType | undefined>(
  undefined,
);

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context as AuthContextType;
};

/** `companyId` of a partner login. Partners have no shop, so there is no shop data to load. */
export const PARTNER_COMPANY_ID = 'PARTNER_ACCOUNT';

/** The signed-in shop user; null for a partner. For providers that listen to a shop's data, which the server refuses to partners. */
export const useShopUser = () => {
  const { currentUser } = useAuth();
  return currentUser?.companyId === PARTNER_COMPANY_ID ? null : currentUser;
};

type DbOperationsType = ReturnType<typeof getFirestoreOperations> | null;

export const DatabaseContext = createContext<DbOperationsType>(null);
export const useDatabase = () => {
  const context = useContext(DatabaseContext);
  return context;
};