import React, { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../lib/Firebase';
import { getItemWriteQueue } from '../lib/ItemsFirebase';
import { useDatabase, useShopUser } from './auth-context';
import { Role, type User } from '../Role/permission';
import type { Item, ItemGroup } from '../constants/models';

interface CatalogueDataContextType {
    items: Item[];
    itemsLoading: boolean;
    workers: User[];
    workersLoading: boolean;
    itemGroups: ItemGroup[];
    itemGroupsLoading: boolean;
}

const CatalogueDataContext = createContext<CatalogueDataContextType | undefined>(undefined);

// Single shared source for items/workers/itemGroups, fetched once per
// session instead of by every page that needs them (previously: every one
// of ~16 pages ran its own dbOperations.syncItems()/getWorkers()/itemGroups
// getDocs() on mount). Mirrors the pattern SettingsContext already uses for
// settings docs — one onSnapshot per resource, keyed only off the primitive
// currentUser?.companyId (not the currentUser/dbOperations object refs,
// which get reconstructed on auth token refresh) so it can't be re-fired by
// auth-object churn the way each page's own fetch effect could be.
export const CatalogueDataProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const currentUser = useShopUser();
    const dbOperations = useDatabase();
    const companyId = currentUser?.companyId;

    // What the listener last sent; `items` below is this with unconfirmed writes laid over it
    const [listenedItems, setListenedItems] = useState<Item[]>([]);
    const [itemsLoading, setItemsLoading] = useState(true);

    // Item writes still on their way (bulkUpdateItems) show on every page at
    // once, and drop back off if they fail. See lib/itemWriteQueue.ts.
    const writeQueue = useMemo(() => (companyId ? getItemWriteQueue(companyId) : null), [companyId]);
    const [writesVersion, setWritesVersion] = useState(0);
    useEffect(() => writeQueue?.subscribe(() => setWritesVersion((v) => v + 1)), [writeQueue]);
    const items = useMemo(
        () => (writeQueue ? writeQueue.overlay(listenedItems) : listenedItems),
        // writesVersion: the queue's own state changed
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [listenedItems, writeQueue, writesVersion],
    );

    const [workers, setWorkers] = useState<User[]>([]);
    const [workersLoading, setWorkersLoading] = useState(true);

    const [itemGroups, setItemGroups] = useState<ItemGroup[]>([]);
    const [itemGroupsLoading, setItemGroupsLoading] = useState(true);

    // Rides on dbOperations.listenToItems (see ItemsFirebase.ts): loads the
    // idb-keyval local cache first, then opens a delta onSnapshot listener
    // (only docs changed since the last sync). Replaces every page's own
    // one-shot syncItems() fetch AND the separate useLiveItemsStock hook
    // that only patched the `stock` field on top of it — this is now the
    // single live source for the full item record everywhere.
    useEffect(() => {
        if (!companyId || !dbOperations) {
            setItemsLoading(!!companyId);
            return;
        }
        setItemsLoading(true);
        const queue = getItemWriteQueue(companyId);
        const unsubscribe = dbOperations.listenToItems((liveItems: Item[]) => {
            // Confirmed writes this list now carries stop being laid over it
            queue.reconcile(liveItems);
            setListenedItems(liveItems);
            setItemsLoading(false);
        });
        return () => unsubscribe();
    }, [companyId, dbOperations]);

    // onSnapshot instead of the old one-shot getWorkers() getDocs — also
    // fixes a pre-existing gap where a worker added via AddUserModal never
    // showed up in the salesman list until a full reload, since nothing
    // ever re-ran the one-shot fetch after initial mount.
    useEffect(() => {
        if (!companyId) {
            setWorkers([]);
            setWorkersLoading(false);
            return;
        }
        setWorkersLoading(true);
        const usersRef = collection(db, 'companies', companyId, 'users');
        const q = query(usersRef, where('role', 'in', [Role.Salesman, Role.Manager]));
        const unsubscribe = onSnapshot(q, (snap) => {
            setWorkers(snap.docs.map((d) => ({ uid: d.id, ...d.data() })) as User[]);
            setWorkersLoading(false);
        }, (error) => {
            console.error('Error fetching workers:', error);
            setWorkersLoading(false);
        });
        return () => unsubscribe();
    }, [companyId]);

    // onSnapshot instead of the old one-shot itemGroups getDocs, duplicated
    // (with slightly different query shapes) across Sales/Purchase/Shop/
    // ItemAdd/ItemGroup/Orders/reports. Exposed as the full ItemGroup[] (not
    // pre-reduced to an id->name map) since some consumers (Shop storefront,
    // ItemGroup management page) need the full records, not just names —
    // callers that only need the map derive it locally with a one-line memo.
    useEffect(() => {
        if (!companyId) {
            setItemGroups([]);
            setItemGroupsLoading(false);
            return;
        }
        setItemGroupsLoading(true);
        const groupsRef = collection(db, 'companies', companyId, 'itemGroups');
        const unsubscribe = onSnapshot(groupsRef, (snap) => {
            setItemGroups(snap.docs.map((d) => ({ id: d.id, ...d.data() })) as ItemGroup[]);
            setItemGroupsLoading(false);
        }, (error) => {
            console.error('Error fetching item groups:', error);
            setItemGroupsLoading(false);
        });
        return () => unsubscribe();
    }, [companyId]);

    const contextValue: CatalogueDataContextType = {
        items, itemsLoading,
        workers, workersLoading,
        itemGroups, itemGroupsLoading,
    };

    return (
        <CatalogueDataContext.Provider value={contextValue}>
            {children}
        </CatalogueDataContext.Provider>
    );
};

export const useCatalogueData = () => {
    const context = useContext(CatalogueDataContext);
    if (context === undefined) {
        throw new Error('useCatalogueData must be used within a CatalogueDataProvider');
    }
    return context;
};

// Listed, non-deleted items plus every item group — the same result as
// getItemsByCompany + getItemGroupsByCompany (lib/ItemsFirebase.ts), but taken
// from the shared, delta-synced lists above. Those two helpers re-read every
// listed item on each call (~2,000 reads per open on a large shop); screens in
// the merchant app should use this instead. Only for the signed-in company.
export const useListedItems = () => {
    const { items, itemsLoading, itemGroups, itemGroupsLoading } = useCatalogueData();
    const listed = useMemo(() => items.filter((i) => i.isListed === true && !i.isDeleted), [items]);
    return { items: listed, groups: itemGroups, loading: itemsLoading || itemGroupsLoading };
};
