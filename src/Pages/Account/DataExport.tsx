import { useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { collection, getDocs, orderBy, query, where, type DocumentData, type Query } from 'firebase/firestore';
import { Download, Package, ReceiptText, ShoppingBag, Users, type LucideIcon } from 'lucide-react';
import { db } from '../../lib/Firebase';
import { useAuth } from '../../context/auth-context';
import BackButton from '../../Components/BackButton';
import { ROUTES } from '../../constants/routes.constants';
import { useExcelLocked } from '../../lib/exportLock';
import { upgradeHref } from '../../constants/upgradeFeatures';

// Export of a shop's own data. Open on every plan at all times, including
// when a paid plan has ended (the renew screen links here). Each kind of data
// downloads on its own, or all together as one Excel file with a sheet each.
// Excel is for paid plans: a free (Enterprise Lite) or expired shop gets the
// same data as a PDF, one table per kind (src/lib/exportLock.ts).
// Empty kinds are never written: on a phone most viewers show only the first
// sheet, so an empty "Bills" sheet hid the items behind it.

type Range = 'thisMonth' | 'lastMonth' | 'all';
type Kind = 'bills' | 'items' | 'customers' | 'orders';
type Row = Record<string, unknown>;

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

/** "This month's", "Last month's" or "All". */
const rangeWord = (range: Range) => (range === 'all' ? 'All' : `${RANGES.find(r => r.id === range)!.label}'s`);

const KINDS: { id: Kind; label: string; sheet: string; noun: string; one: string; icon: LucideIcon; dated: boolean; hint: (r: Range) => string }[] = [
    { id: 'bills', label: 'Bills', sheet: 'Bills', noun: 'bills', one: 'bill', icon: ReceiptText, dated: true, hint: r => `${rangeWord(r)} bills, with totals and udhaar` },
    { id: 'items', label: 'Items', sheet: 'Items', noun: 'items', one: 'item', icon: Package, dated: false, hint: () => 'All items, with prices and stock' },
    { id: 'customers', label: 'Customers', sheet: 'Customers', noun: 'customers', one: 'customer', icon: Users, dated: false, hint: () => 'All customers, with phone and balance' },
    { id: 'orders', label: 'Online orders', sheet: 'Orders', noun: 'online orders', one: 'online order', icon: ShoppingBag, dated: true, hint: r => `${rangeWord(r)} online orders` },
];
const kindOf = (id: Kind) => KINDS.find(k => k.id === id)!;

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
const byName = (a: Row, b: Row) => String(a.Name).localeCompare(String(b.Name));

const dated = (q: Query<DocumentData>, range: Range): Query<DocumentData> => {
    const b = rangeBounds(range);
    return b ? query(q, where('createdAt', '>=', b.from), where('createdAt', '<', b.to), orderBy('createdAt')) : query(q, orderBy('createdAt'));
};

const fetchRows = async (companyId: string, kind: Kind, range: Range): Promise<Row[]> => {
    const col = (name: string) => collection(db, 'companies', companyId, name);
    if (kind === 'bills') {
        const snap = await getDocs(dated(col('sales'), range));
        return snap.docs.map(d => {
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
        });
    }
    if (kind === 'items') {
        const snap = await getDocs(col('items'));
        return snap.docs.filter(d => d.data().isDeleted !== true).map(d => {
            const i = d.data();
            return {
                Name: i.name || '', Barcode: i.barcode || d.id, MRP: num(i.mrp), 'Sale price': num(i.salesPrice ?? i.salePrice),
                'Purchase price': num(i.purchasePrice), Stock: num(i.stock), Unit: i.unit || '', 'GST %': num(i.tax), HSN: i.hsnSac || i.hsn || '',
                'Live in store': i.isListed ? 'Yes' : 'No',
            };
        }).sort(byName);
    }
    if (kind === 'customers') {
        const snap = await getDocs(col('customers'));
        return snap.docs.map(d => {
            const c = d.data();
            return { Name: c.name || '', Phone: c.number || d.id, Address: c.address || '', State: c.state || '', GSTIN: c.gstNumber || c.gstin || '', 'Credit balance': num(c.creditBalance) };
        }).sort(byName);
    }
    const snap = await getDocs(dated(col('Orders'), range));
    return snap.docs.filter(d => d.data().status !== 'Upcoming').map(d => {
        const o = d.data();
        return {
            'Order no': o.invoiceNumber || o.orderId || '', Date: fmt(o.createdAt), Status: o.status || '',
            Customer: o.userName || o.billingDetails?.name || '', Phone: o.userLoginPhone || o.billingDetails?.phone || '',
            Total: num(o.totalAmount),
            Items: lines(o.items),
        };
    });
};

const monthTag = (range: Range) => {
    const b = rangeBounds(range);
    return b ? b.from.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }).replace(/\s+/g, '-') : 'All';
};
const todayTag = () => new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/\s+/g, '-');

const fileName = (what: Kind | 'all', range: Range, ext: 'xlsx' | 'pdf') => {
    if (what === 'all') return `Sellar-Data-${monthTag(range)}.${ext}`;
    const k = kindOf(what);
    return `Sellar-${k.sheet}-${k.dated ? monthTag(range) : todayTag()}.${ext}`;
};

type Sheet = { kind: Kind; rows: Row[] };

/** The PDF a free or expired shop gets: a heading and a table for each kind. */
const writePdf = async (sheets: Sheet[], name: string) => {
    const [{ default: JsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
    const pdf = new JsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
    sheets.forEach((s, i) => {
        if (i > 0) pdf.addPage();
        pdf.setFontSize(14);
        pdf.text(kindOf(s.kind).label, 40, 40);
        const head = Object.keys(s.rows[0]);
        autoTable(pdf, {
            startY: 52,
            head: [head],
            body: s.rows.map(r => head.map(h => String(r[h] ?? ''))),
            styles: { fontSize: 8, cellPadding: 3 },
            headStyles: { fillColor: [21, 93, 252] },
            margin: { left: 40, right: 40 },
        });
    });
    pdf.save(name);
};

const n = (v: number) => v.toLocaleString('en-IN');
const listAnd = (parts: string[]) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);

/** "No bills this month.", "No items yet." */
const emptyLine = (kind: Kind | 'all', range: Range) => {
    const when = range === 'thisMonth' ? 'this month' : range === 'lastMonth' ? 'last month' : 'yet';
    if (kind === 'all') return range === 'all' ? 'Nothing to download yet.' : `Nothing to download for ${when}.`;
    const k = kindOf(kind);
    return `No ${k.noun} ${k.dated ? when : 'yet'}.`;
};

type Note = { tone: 'ok' | 'info' | 'error'; text: string };

// The page sits outside both layouts. Opened from the catalogue Account page (?from=catalogue)
// it takes the catalogue's orange, and Back returns there.
const THEMES = {
    pos: {
        back: ROUTES.ACCOUNT,
        page: 'bg-[#eef2ff]', line: 'border-[#dfe6fb]', divide: 'divide-[#eef2ff]', soft: 'bg-[#f5f7ff]',
        chip: 'bg-[#eef2ff] text-[#155dfc]', text: 'text-[#155dfc]', hover: 'hover:bg-[#f5f7ff]',
        primary: 'bg-[#155dfc] hover:bg-[#1447e6]',
    },
    catalogue: {
        // ROUTES.CATALOGUE_ACCOUNTS is stored without the leading slash; navigating to it
        // as-is resolves to /export/accounts, which the public store route catches ("Store not found")
        back: `/${ROUTES.CATALOGUE_ACCOUNTS.replace(/^\/+/, '')}`,
        page: 'bg-[#fff5ec]', line: 'border-[#f6e1d0]', divide: 'divide-[#f6e1d0]', soft: 'bg-[#fff8f2]',
        chip: 'bg-[#ffedd5] text-[#c2410c]', text: 'text-[#c2410c]', hover: 'hover:bg-[#fff8f2]',
        primary: 'bg-[#c2410c] hover:bg-[#9a3412]',
    },
} as const;

const DataExport = () => {
    const { currentUser } = useAuth();
    const companyId = currentUser?.companyId;
    // ?range=lastMonth: the "Last month's bills" link on Transactions (free plan)
    const [params] = useSearchParams();
    const [range, setRange] = useState<Range>(() => RANGES.find(r => r.id === params.get('range'))?.id ?? 'thisMonth');
    const t = THEMES[params.get('from') === 'catalogue' ? 'catalogue' : 'pos'];
    // 'default' = the first page of this visit (opened by URL or refreshed), so there is no in-app page to go back to
    const location = useLocation();
    const [busy, setBusy] = useState<Kind | 'all' | null>(null);
    const [note, setNote] = useState<Note | null>(null);
    const pdfOnly = useExcelLocked();
    const format = pdfOnly ? 'PDF' : 'Excel';

    const download = async (what: Kind | 'all') => {
        if (!companyId) return;
        setBusy(what);
        setNote(null);
        try {
            const kinds = what === 'all' ? KINDS.map(k => k.id) : [what];
            const sheets = (await Promise.all(kinds.map(async kind => ({ kind, rows: await fetchRows(companyId, kind, range) }))))
                .filter(s => s.rows.length > 0);
            if (!sheets.length) {
                setNote({ tone: 'info', text: emptyLine(what, range) });
                return;
            }
            if (pdfOnly) {
                await writePdf(sheets, fileName(what, range, 'pdf'));
            } else {
                const XLSX = await import('xlsx');
                const book = XLSX.utils.book_new();
                sheets.forEach(s => XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(s.rows), kindOf(s.kind).sheet));
                XLSX.writeFile(book, fileName(what, range, 'xlsx'));
            }

            const counts = sheets.map(s => `${n(s.rows.length)} ${s.rows.length === 1 ? kindOf(s.kind).one : kindOf(s.kind).noun}`);
            setNote({
                tone: 'ok',
                text: sheets.length === 1
                    ? `Downloaded ${counts[0]}.`
                    : pdfOnly
                        ? `Downloaded one PDF with ${listAnd(counts)}, each on its own page.`
                        : `Downloaded one file with ${listAnd(counts)}, each on its own sheet (tabs at the bottom).`,
            });
        } catch (err) {
            console.error('Export failed', err);
            setNote({ tone: 'error', text: 'Could not download right now. Check your connection and try again.' });
        } finally {
            setBusy(null);
        }
    };

    const noteColor = note?.tone === 'ok' ? 'text-[#008236]' : note?.tone === 'error' ? 'text-[#d5000c]' : 'text-[#45556c]';

    return (
        <div className={`min-h-screen ${t.page} text-[#0f172b]`}>
            <div className={`sticky top-0 z-10 bg-white border-b ${t.line}`}>
                <div className="mx-auto flex h-14 max-w-[640px] items-center gap-2 px-2">
                    {/* Back returns to wherever the export was opened from (Account, Transactions, the renew screen).
                        Opened directly (no in-app history), it goes to that side's Account page. */}
                    <BackButton to={location.key === 'default' ? t.back : undefined} />
                    <h1 className="m-0 text-lg font-semibold">Export my data</h1>
                </div>
            </div>
            <div className="mx-auto grid max-w-[640px] gap-4 p-4">
                <div className={`rounded-sm border ${t.line} bg-white p-4 shadow-sm`}>
                    <p className="m-0 text-sm leading-[22px] text-[#45556c]">
                        Download your bills, items, customers and orders as {format}, one kind at a time or all together. Your data is yours, on every plan.
                    </p>
                    {pdfOnly && (
                        <p className="m-0 mt-2 text-xs leading-[18px] text-[#5b6b86]">
                            Excel files come with a paid plan.{' '}
                            <Link to={upgradeHref('excel')} className={`font-semibold ${t.text} underline`}>Upgrade</Link>
                        </p>
                    )}
                    <div className="mt-4 text-[13px] font-medium">Bills and orders from</div>
                    <div className={`mt-1.5 grid grid-cols-3 gap-0.5 rounded-sm border ${t.line} ${t.soft} p-[3px]`} role="radiogroup" aria-label="Date range">
                        {RANGES.map(r => (
                            <button key={r.id} role="radio" aria-checked={range === r.id} onClick={() => { setRange(r.id); setNote(null); }}
                                className={`h-9 rounded-sm text-sm font-medium ${range === r.id ? `bg-white ${t.text} shadow-sm` : 'text-[#45556c]'}`}>
                                {r.label}
                            </button>
                        ))}
                    </div>

                    <ul className={`m-0 mt-4 list-none divide-y ${t.divide} rounded-sm border ${t.line} p-0`}>
                        {KINDS.map(k => {
                            const Icon = k.icon;
                            return (
                                <li key={k.id} className="flex items-center gap-3 px-3 py-3">
                                    <span className={`grid size-9 shrink-0 place-items-center rounded-sm ${t.chip}`}><Icon className="size-[18px]" /></span>
                                    <div className="min-w-0 flex-1">
                                        <div className="text-sm font-semibold">{k.label}</div>
                                        <div className="text-xs leading-[18px] text-[#5b6b86]">{k.hint(range)}</div>
                                    </div>
                                    <button onClick={() => download(k.id)} disabled={busy !== null} aria-label={`Download ${k.noun}`}
                                        className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-sm border ${t.line} bg-white px-3 text-sm font-medium ${t.text} ${t.hover} disabled:opacity-50`}>
                                        <Download className="size-4" />{busy === k.id ? 'Preparing…' : 'Download'}
                                    </button>
                                </li>
                            );
                        })}
                    </ul>

                    {note && <p role="status" className={`m-0 mt-3 text-sm ${noteColor}`}>{note.text}</p>}

                    <button onClick={() => download('all')} disabled={busy !== null}
                        className={`mt-4 inline-flex h-10 w-full items-center justify-center gap-2 rounded-sm ${t.primary} px-4 text-sm font-medium text-white disabled:opacity-50`}>
                        <Download className="size-4" />{busy === 'all' ? 'Preparing…' : 'Download all in one file'}
                    </button>
                    <p className="m-0 mt-2 text-xs text-[#5b6b86]">
                        {pdfOnly ? 'One PDF with a page for each kind.' : 'One Excel file with a sheet for each kind.'} Kinds with nothing in them are left out.
                    </p>
                </div>
            </div>
        </div>
    );
};

export default DataExport;
