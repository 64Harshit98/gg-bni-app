import { useMemo } from 'react';
import { useAuth } from '../context/auth-context';
import { useCatalogueData } from '../context/CatalogueDataContext';
import { useGodowns, useGodownStock, useStockTransfers } from '../Pages/hooks/useStockTransfer';
import { TransferStockModal } from './TransferStockModal';

interface Props {
  onClose: () => void;
  theme: 'blue' | 'orange';
}

// Mounted only while the popup is open, so the stock listeners are not running on every page.
export const StockTransferHost = ({ onClose, theme }: Props) => {
  const { currentUser } = useAuth();
  const companyId = currentUser?.companyId;
  const { items } = useCatalogueData();
  const { godowns } = useGodowns(companyId);
  const { stockRows } = useGodownStock(companyId, godowns);
  const { transferStock } = useStockTransfers(companyId, null);

  const itemOptions = useMemo(
    () =>
      items
        .filter((i) => i.id && !i.isDeleted)
        .map((i) => ({ id: i.id as string, name: i.name, unit: i.unit, barcode: i.barcode })),
    [items],
  );

  return (
    <TransferStockModal
      // The modal sets its defaults only once, when it opens. Remount when the first data
      // arrives, otherwise From/To stay empty because godowns/stock load a moment later.
      key={`${godowns.length}-${stockRows.length > 0}`}
      isOpen
      onClose={onClose}
      items={itemOptions}
      godowns={godowns}
      stockRows={stockRows}
      theme={theme}
      onSave={async (data) => {
        await transferStock(companyId!, data);
      }}
    />
  );
};