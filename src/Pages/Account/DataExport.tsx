import { useState } from 'react';
import { collection, getDocs, orderBy, query, where, type DocumentData, type Query } from 'firebase/firestore';
import { Download } from 'lucide-react';
import { db } from '../../lib/Firebase';
import { useAuth } from '../../context/auth-context';
import BackButton from '../../Components/BackButton';
import { ROUTES } from '../../constants/routes.constants';

// Export of a shop's own data. Open on every plan at all times, including
// when a paid plan has ended (the renew screen links here). One Excel file,
// a sheet each for bills, items, customers and orders.

type Range = 'thisMonth' | 'lastMonth' | 'all';

const RANGES: { id: Range; label: string }[] = [
    { id: 'thisMonth', label: 'This month' },
    { id: 'lastMonth', label: 'Last month' },
    { id: 'all', label: 'Everything' },
];

const rangeBounds = (range: Range): { from: Date; to: Date } | null => {
    if (range === 'all') return null;
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth() - (range === 'lastMonth' ? 1 : 0), 1);
    const end = new Date(start.getFullYear(), start.getMonth() + 1, 1);
    return { from: start, to: end };
};

type Stamp = { toDate?: () => Date; seconds?: number } | string | number | null | undefined;
type Line = { name?: string; quantity?: number };

const toDate = (v: unknown): Date | null => {
    if (!v) return null;
    const s = v as Stamp & object;
    const d = typeof s === 'object' && s.toDate ? s.toDate() : new Date(typeof s === 'object' && s.seconds ? s.seconds * 1000 : (v as string | number));
    return Number.isNaN(d.getTime()) ? null : d;
};
const fmt = (v: unknown) => toDate(v)?.toLocaleString('en-IN') ?? '';
const num = (v: unknown) => Number(v) || 0;
const lines = (v: unknown) => (Array.isArray(v) ? (v as Line[]) : []).map(i => `${i.name} x${i.quantity}`).join(', ');

const dated = (q: Query<DocumentData>, range: Range): Query<DocumentData> => {
    const b = rangeBounds(range);
    return b ? query(q, where('createdAt', '>=', b.from), where('createdAt', '<', b.to), orderBy('createdAt')) : query(q, orderBy('createdAt'));
};

const DataExport = () => {
    const { currentUser } = useAuth();
    const companyId = currentUser?.companyId;
    const [range, setRange] = useState<Range>('thisMonth');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const download = async () => {
        if (!companyId) return;
        setBusy(true);
        setError('');
        try {
            const company = (name: string) => collection(db, 'companies', companyId, name);
            const [sales, items, customers, orders] = await Promise.all([
                getDocs(dated(company('sales'), range)),
                getDocs(company('items')),
                getDocs(company('customers')),
                getDocs(dated(company('Orders'), range)),
            ]);

            const XLSX = await import('xlsx');
            const book = XLSX.utils.book_new();
            const add = (name: string, rows: Record<string, unknown>[]) =>
                XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows.length ? rows : [{ Note: 'Nothing here' }]), name);

            add('Bills', sales.docs.map(d => {
                const s = d.data();
                return {
                    'Bill no': s.invoiceNumber || '',
                    Date: fmt(s.createdAt),
                    Customer: s.partyName || '',
                    Phone: s.partyNumber || '',
                    'Taxable amount': num(s.taxableAmount),
                    Tax: num(s.taxAmount),
                    Total: num(s.totalAmount),
                    'Unpaid (udhaar)': num(s.paymentMethods?.due),
                    Items: lines(s.items),
                };
            }));
            add('Items', items.docs.map(d => {
                const i = d.data();
                return {
                    Name: i.name || '', Barcode: i.barcode || d.id, MRP: num(i.mrp), 'Sale price': num(i.salesPrice ?? i.salePrice),
                    'Purchase price': num(i.purchasePrice), Stock: num(i.stock), Unit: i.unit || '', 'GST %': num(i.tax), HSN: i.hsnSac || i.hsn || '',
                    'Live in store': i.isListed ? 'Yes' : 'No',
                };
            }));
            add('Customers', customers.docs.map(d => {
                const c = d.data();
                return { Name: c.name || '', Phone: c.number || d.id, Address: c.address || '', State: c.state || '', GSTIN: c.gstNumber || c.gstin || '', 'Credit balance': num(c.creditBalance) };
            }));
            add('Orders', orders.docs.filter(d => d.data().status !== 'Upcoming').map(d => {
                const o = d.data();
                return {
                    'Order no': o.invoiceNumber || o.orderId || '', Date: fmt(o.createdAt), Status: o.status || '',
                    Customer: o.userName || o.billingDetails?.name || '', Phone: o.userLoginPhone || o.billingDetails?.phone || '',
                    Total: num(o.totalAmount),
                    Items: lines(o.items),
                };
            }));

            const label = RANGES.find(r => r.id === range)?.label.replace(/\s+/g, '-') ?? range;
            XLSX.writeFile(book, `Sellar-${companyId}-${label}.xlsx`);
        } catch (err) {
            console.error('Export failed', err);
            setError('Could not download right now. Check your connection and try again.');
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="min-h-screen bg-[#eef2ff] text-[#0f172b]">
            <div className="sticky top-0 z-10 bg-white border-b border-[#dfe6fb]">
                <div className="mx-auto flex h-14 max-w-[640px] items-center gap-2 px-2">
                    <BackButton to={ROUTES.ACCOUNT} />
                    <h1 className="m-0 text-lg font-semibold">Export my data</h1>
                </div>
            </div>
            <div className="mx-auto grid max-w-[640px] gap-4 p-4">
                <div className="rounded-sm border border-[#dfe6fb] bg-white p-4 shadow-sm">
                    <p className="m-0 text-sm leading-[22px] text-[#45556c]">
                        Download your bills, items, customers and orders as one Excel file. Your data is yours, on every plan.
                    </p>
                    <div className="mt-4 text-[13px] font-medium">Bills and orders from</div>
                    <div className="mt-1.5 grid grid-cols-3 gap-0.5 rounded-sm border border-[#dfe6fb] bg-[#f5f7ff] p-[3px]" role="radiogroup" aria-label="Date range">
                        {RANGES.map(r => (
                            <button key={r.id} role="radio" aria-checked={range === r.id} onClick={() => setRange(r.id)}
                                className={`h-9 rounded-sm text-sm font-medium ${range === r.id ? 'bg-white text-[#155dfc] shadow-sm' : 'text-[#45556c]'}`}>
                                {r.label}
                            </button>
                        ))}
                    </div>
                    <p className="m-0 mt-2 text-xs text-[#5b6b86]">Items and customers are always included in full.</p>
                    {error && <p className="m-0 mt-3 text-sm text-[#d5000c]">{error}</p>}
                    <button onClick={download} disabled={busy}
                        className="mt-4 inline-flex h-10 w-full items-center justify-center gap-2 rounded-sm bg-[#155dfc] px-4 text-sm font-medium text-white hover:bg-[#1447e6] disabled:opacity-50">
                        <Download className="size-4" />{busy ? 'Preparing…' : 'Download Excel'}
                    </button>
                </div>
            </div>
        </div>
    );
};

export default DataExport;
