export type NotifSeverity = 'info' | 'success' | 'warning' | 'danger';
export type NotifCategory = 'order' | 'payment' | 'sale' | 'stock' | 'due' | 'cheque';

export interface AppNotification {
  type: string;
  title: string;
  message: string;
  category: NotifCategory;
  severity: NotifSeverity;
  dedupeKey?: string;
  link?: string;
  createdAt?: string;
}

// Uses the same 'pdc_notification' event, so the existing listener saves it.
export const notify = (n: AppNotification) =>
  window.dispatchEvent(
    new CustomEvent('pdc_notification', {
      detail: {
        ...n,
        // Firestore doc ids cannot contain "/" (item barcodes might)
        dedupeKey: n.dedupeKey?.replace(/[\/\s]/g, '_'),
        custom: true,
        createdAt: n.createdAt ?? new Date().toISOString(),
      },
    })
  );

export const inr = (n: number) => `₹${Number(n || 0).toLocaleString('en-IN')}`;

interface StockLike {
  id?: string;
  name: string;
  stock?: number;
  godownStock?: Record<string, number>;
}

const todayKey = () => new Date().toISOString().slice(0, 10);

// Call AFTER a sale is saved. `available` must be the list from BEFORE the sale
// (the in-memory list, no Firestore read). Fires only when an item's shop stock
// crosses from positive to zero/negative, so repeat sales don't re-notify.
export const notifyStockAfterSale = (sold: Map<string, number>, available: StockLike[]) => {
  let fired = 0;
  sold.forEach((qty, id) => {
    if (fired >= 5) return; // cap per bill
    const item = available.find((a) => a.id === id);
    if (!item) return;
    const before = Number(item.stock) || 0;
    const after = Math.round((before - qty) * 1000) / 1000;
    if (before <= 0 || after > 0) return;

    const godown = Object.values(item.godownStock ?? {}).reduce(
      (s, v) => s + Math.max(0, Number(v) || 0), 0
    );
    fired++;

    if (godown > 0) {
      notify({
        type: 'STOCK_OUT_SHOP',
        category: 'stock',
        severity: 'warning',
        title: 'Shop stock finished, godown has stock',
        message: `${item.name}: ${after} left in shop, ${godown} available in godown. Transfer stock to the shop.`,
        dedupeKey: `${id}_${todayKey()}`,
      });
    } else {
      notify({
        type: 'STOCK_OUT',
        category: 'stock',
        severity: 'danger',
        title: 'Item out of stock',
        message: `${item.name} is out of stock (${after} left). Please restock.`,
        dedupeKey: `${id}_${todayKey()}`,
      });
    }
  });
};