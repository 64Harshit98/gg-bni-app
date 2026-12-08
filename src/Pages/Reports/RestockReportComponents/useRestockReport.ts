import { useMemo } from 'react';
import { useCatalogueData } from '../../../context/CatalogueDataContext';
import { buildRestockRows } from './restockReport.utils';
import { needsMove } from './stockLocations';

// Items come from the shared CatalogueDataContext (already loaded app-wide),
// so this report costs no extra reads.
const useRestockReport = () => {
  const { items, itemsLoading, itemGroups, itemGroupsLoading } = useCatalogueData();

  const rows = useMemo(() => buildRestockRows(items, itemGroups), [items, itemGroups]);

  const moveItems = useMemo(() => items.filter(needsMove), [items]);

  return { rows, moveItems, itemGroups, loading: itemsLoading || itemGroupsLoading };
};

export default useRestockReport;
