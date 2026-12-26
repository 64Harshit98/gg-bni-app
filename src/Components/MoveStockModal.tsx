import { useMemo } from 'react';
import { useAuth } from '../context/auth-context';
import { TransferStockModal } from './TransferStockModal';
import { useGodowns, useGodownStock, useStockTransfers, SHOP_ID } from '../Pages/hooks/useStockTransfer';
import type { Item } from '../constants/models';

interface Props {
  item: Item | null;
  onClose: () => void;
  theme?: 'blue' | 'orange';
}

// Opens the Transfer stock modal directly: From = godown with most stock, To = Shop.
export const MoveStockModal = ({ item, onClose, theme = 'blue' }: Props) => {
  const { currentUser } = useAuth();
  const companyId = currentUser?.companyId;
  const { godowns } = useGodowns(companyId);
  const { stockRows, items } = useGodownStock(companyId, godowns);
  const { transferStock } = useStockTransfers(companyId, null);

  // Godown that has the most of this item
  const fromId = useMemo(() => {
    if (!item?.id) return undefined;
    const rows = stockRows
      .filter((r) => r.itemId === item.id && r.godownId !== SHOP_ID)
      .sort((a, b) => b.quantity - a.quantity);
    return rows[0]?.godownId;
  }, [stockRows, item?.id]);

  const itemOptions = useMemo(
    () => items.map((i) => ({ id: i.id, name: i.name, unit: i.unit, barcode: (i as any).barcode })),
    [items],
  );

  if (!item || !companyId) return null;

  return (
    <TransferStockModal
      isOpen={!!item}
      onClose={onClose}
      items={itemOptions}
      godowns={godowns}
      stockRows={stockRows}
      onSave={(data) => transferStock(companyId, data)}
      theme={theme}
      initialFromId={fromId}
      initialToId={SHOP_ID}
      initialItemId={item.id}
    />
  );
};