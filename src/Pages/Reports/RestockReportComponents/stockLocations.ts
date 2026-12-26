import { roundQty, type Item } from '../../../constants/models';

export const shopStockOf = (item: Pick<Item, 'stock'>) => Number(item.stock) || 0;

export const godownTotalOf = (item: Pick<Item, 'godownStock'>) =>
  roundQty(
    Object.values(item.godownStock || {}).reduce((s, q) => s + Math.max(0, Number(q) || 0), 0),
  );

/** Shop khali (ya negative) hai, par kisi godown me stock hai. */
export const needsMove = (item: Item) => shopStockOf(item) <= 0 && godownTotalOf(item) > 0;

export const moveHintFor = (item: Item): string | null =>
  needsMove(item) ? `${godownTotalOf(item)} in godown` : null;