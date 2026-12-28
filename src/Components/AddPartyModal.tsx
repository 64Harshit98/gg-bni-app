import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { UserPlus, X } from 'lucide-react';
import { collection, doc, getDoc, increment, serverTimestamp, writeBatch } from 'firebase/firestore';
import { db } from '../lib/Firebase';
import { useAuth } from '../context/auth-context';
import { loadAliases, resolvePhone } from '../Pages/Reports/CustomerReportComponents/customerAliases';
import { clearCustomersCreatedCache, clearOpeningBalanceCache, saveCustomerName } from '../Pages/Reports/CustomerReportComponents/customerReportCache';

export const PARTY_ADDED_EVENT = 'party-added';

interface Props {
    isOpen: boolean;
    onClose: () => void;
    theme?: 'blue' | 'orange';
}

const EMPTY = {
    partyType: 'Customer' as 'Customer' | 'Supplier',
    name: '',
    number: '',
    alternateNumber: '',
    email: '',
    gstNumber: '',
    address: '',
    balanceType: 'due' as 'due' | 'advance',
    amount: '',
    note: '',
};

// Same classes as the Add party dialog in the two Party Ledger pages.
const THEME = {
    blue: {
        line: 'border-line',
        icon: 'bg-blue-50 text-blue-600',
        input: 'focus:border-blue-500 focus:ring-blue-100',
        track: 'bg-sunken',
        on: 'bg-slate-900 text-white',
        off: 'text-slate-600 hover:bg-white',
        hover: 'hover:bg-slate-100',
        button: 'bg-blue-600 hover:bg-blue-700',
    },
    orange: {
        line: 'border-orange-100',
        icon: 'bg-orange-100 text-orange-700',
        input: 'focus:border-orange-500 focus:ring-orange-100',
        track: 'bg-orange-50',
        on: 'bg-orange-700 text-white',
        off: 'text-slate-600 hover:bg-white',
        hover: 'hover:bg-orange-50',
        button: 'bg-orange-700 hover:bg-orange-800',
    },
};

const Field = ({ label, required, optional, children }: {
    label: string; required?: boolean; optional?: boolean; children: ReactNode;
}) => (
    <label className="block text-xs font-medium text-slate-600">
        {label} {required && <span className="text-red-500">*</span>}
        {optional && <span className="font-normal text-slate-400">· optional</span>}
        {children}
    </label>
);

export function AddPartyModal({ isOpen, onClose, theme = 'blue' }: Props) {
    const { currentUser } = useAuth();
    const [form, setForm] = useState(EMPTY);
    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        if (isOpen) {
            setForm(EMPTY);
            setError('');
        }
    }, [isOpen]);

    useEffect(() => {
        if (!isOpen) return;
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !saving) onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [isOpen, saving, onClose]);

    if (!isOpen) return null;

    const t = THEME[theme];
    // Orange = Catalogue: customers only, and its ledger reads only balances tagged source 'catalogue'.
    const isCatalogue = theme === 'orange';
    const inputCls = `mt-0.5 h-9 w-full min-w-0 rounded-sm border border-slate-300 bg-white px-2.5 text-sm font-normal text-slate-900 outline-none focus:ring-2 ${t.input}`;
    const set = (key: keyof typeof EMPTY, value: string) => setForm((f) => ({ ...f, [key]: value }));
    const digits = (v: string) => v.replace(/\D/g, '').slice(0, 10);
    const segCls = (on: boolean) =>
        `flex-1 whitespace-nowrap rounded-sm px-3 py-1.5 text-sm font-medium transition ${on ? t.on : t.off}`;

    const validate = () => {
        if (!form.name.trim()) return 'Enter the party name.';
        if (form.number.length !== 10) return 'Phone number must be 10 digits.';
        if (form.alternateNumber && form.alternateNumber.length !== 10) return 'Alternate number must be 10 digits.';
        if (form.alternateNumber === form.number) return 'Alternate number must be different from the phone number.';
        if (form.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) return 'Enter a valid email address.';
        if (form.gstNumber && !/^[0-9]{2}[A-Z0-9]{13}$/.test(form.gstNumber)) return 'GSTIN should be 15 characters, e.g. 09ABCDE1234F1Z5.';
        if (form.amount && !(Number(form.amount) >= 0)) return 'Amount cannot be negative.';
        return '';
    };

    const save = async (e: FormEvent) => {
        e.preventDefault();
        const companyId = currentUser?.companyId;
        if (!companyId || saving) return;
        const problem = validate();
        if (problem) return setError(problem);

        setSaving(true);
        setError('');
        try {
            const phone = form.number;
            const name = form.name.trim();

            const aliases = await loadAliases(companyId);
            if (resolvePhone(aliases, phone) !== phone) {
                return setError('This number is already merged into another party.');
            }

            const [customer, supplier] = await Promise.all(
                ['customers', 'suppliers'].map((c) => getDoc(doc(db, 'companies', companyId, c, phone))),
            );
            const existing = customer.data()?.name || (isCatalogue ? '' : supplier.data()?.name);
            if (existing) return setError(`This number is already saved against "${existing}".`);

            const isCustomer = form.partyType === 'Customer';
            const target = isCustomer ? customer : supplier;
            const amount = Number(form.amount) || 0;
            const balanceField =
                form.balanceType === 'due' ? 'dueBalance' : isCustomer ? 'creditBalance' : 'debitBalance';

            const batch = writeBatch(db);
            batch.set(
                target.ref,
                {
                    name,
                    number: phone,
                    partyType: form.partyType,
                    alternateNumber: form.alternateNumber,
                    email: form.email.trim(),
                    gstNumber: form.gstNumber,
                    address: form.address.trim(),
                    nameEditedAt: Date.now(),
                    ...(target.data()?.createdAt ? {} : { createdAt: serverTimestamp() }),
                    // The Catalogue ledger does not maintain dueBalance, so only advances are added there.
                    ...(amount > 0 && !(isCatalogue && form.balanceType === 'due')
                        ? { [balanceField]: increment(amount) }
                        : {}),
                },
                { merge: true },
            );

            if (amount > 0) {
                batch.set(doc(collection(db, 'companies', companyId, 'openingBalances')), {
                    partyName: name,
                    partyNumber: phone,
                    partyType: form.partyType,
                    amount,
                    dueAmount: form.balanceType === 'due' ? amount : 0,
                    balanceType: form.balanceType,
                    note: form.note.trim(),
                    address: form.address.trim(),
                    gstNumber: form.gstNumber,
                    paymentHistory: [],
                    ...(isCatalogue ? { source: 'catalogue' } : {}),
                    // Credit is added above; this stops the Catalogue ledger's sync adding it again.
                    ...(form.balanceType === 'advance' ? { creditSynced: true } : {}),
                    createdAt: serverTimestamp(),
                });
            }
            await batch.commit();

            if (amount > 0) clearOpeningBalanceCache(companyId);
            if (isCustomer) clearCustomersCreatedCache(companyId);
            // Keeps the Customer report's name cache in step; the party is already saved.
            if (isCustomer) await saveCustomerName(companyId, phone, name).catch(console.error);

            window.dispatchEvent(new Event(PARTY_ADDED_EVENT));
            onClose();
        } catch (err) {
            console.error('Add party failed:', err);
            setError('Could not save the party. Check your connection and try again.');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div
            className="fixed inset-0 z-[9000] flex items-end justify-center bg-black/40 md:items-center md:px-4"
            onClick={() => !saving && onClose()}
        >
            <form
                noValidate
                role="dialog"
                aria-modal="true"
                aria-label="Add party"
                onSubmit={save}
                onClick={(e) => e.stopPropagation()}
               className="flex max-h-[94dvh] w-full flex-col rounded-t-sm bg-white shadow-float md:max-w-lg md:rounded-sm"
            >
                <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-slate-300 md:hidden" />
                <div className={`flex items-center gap-3 border-b px-4 py-2.5 ${t.line}`}>
    <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-sm ${t.icon}`}>
                        <UserPlus size={18} />
                    </span>
                    <div className="min-w-0 flex-1">
                        <h2 className="text-base font-semibold text-slate-900">Add party</h2>
                        <p className="text-xs text-slate-500">
                            {isCatalogue ? 'A customer, with any old balance' : 'A customer or supplier, with any old balance'}
                        </p>
                    </div>
                    <button type="button" onClick={onClose} disabled={saving} aria-label="Close" className={`rounded-sm p-1 text-slate-400 hover:text-slate-600 ${t.hover}`}>
                        <X size={18} />
                    </button>
                </div>

               <div className="grid grid-cols-2 gap-x-3 gap-y-2 overflow-y-auto px-4 py-3">
    <div className="col-span-2">
        <Field label="Party name" required>
            <input autoFocus maxLength={100} value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Ramesh Traders" className={inputCls} />
        </Field>
    </div>
    <Field label="Phone" required>
        <input inputMode="numeric" value={form.number} onChange={(e) => set('number', digits(e.target.value))} placeholder="10 digits" className={inputCls} />
    </Field>
    <Field label="Alternate no." optional>
        <input inputMode="numeric" value={form.alternateNumber} onChange={(e) => set('alternateNumber', digits(e.target.value))} placeholder="10 digits" className={inputCls} />
    </Field>

    {!isCatalogue && (
        <div className={`col-span-2 flex gap-1 rounded-sm p-1 ${t.track}`} role="group" aria-label="Party type">
            {(['Customer', 'Supplier'] as const).map((v) => (
                <button key={v} type="button" onClick={() => set('partyType', v)} className={segCls(form.partyType === v)}>{v}</button>
            ))}
        </div>
    )}

    <Field label="Email" optional>
        <input type="email" value={form.email} onChange={(e) => set('email', e.target.value)} placeholder="name@example.com" className={inputCls} />
    </Field>
    <Field label="GSTIN" optional>
        <input maxLength={15} value={form.gstNumber} onChange={(e) => set('gstNumber', e.target.value.toUpperCase())} placeholder="09ABCDE1234F1Z5" className={inputCls} />
    </Field>
    <div className="col-span-2">
        <Field label="Address" optional>
            <input maxLength={300} value={form.address} onChange={(e) => set('address', e.target.value)} placeholder="Shop no., street, city" className={inputCls} />
        </Field>
    </div>

    <div className="col-span-2">
        <p className="text-xs font-medium text-slate-600">Old balance</p>
        <div className={`mt-0.5 flex gap-1 rounded-sm p-1 ${t.track}`}>
            <button type="button" onClick={() => set('balanceType', 'due')} className={segCls(form.balanceType === 'due')}>They owe you</button>
            <button type="button" onClick={() => set('balanceType', 'advance')} className={segCls(form.balanceType === 'advance')}>You owe them</button>
        </div>
    </div>
    <Field label="Amount (₹)" optional>
        <input type="number" min={0} step="0.01" value={form.amount} onWheel={(e) => e.currentTarget.blur()} onChange={(e) => set('amount', e.target.value)} placeholder="0" className={inputCls} />
    </Field>
    <Field label="Note" optional>
        <input maxLength={500} value={form.note} onChange={(e) => set('note', e.target.value)} placeholder="Last year due" className={inputCls} />
    </Field>
</div>

               <div className={`border-t px-4 py-2.5 ${t.line}`}>
                    {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
                    <div className="flex gap-2 md:justify-end">
                        <button type="button" onClick={onClose} disabled={saving} className={`hidden rounded-sm px-3.5 py-2 text-sm font-medium text-slate-600 md:block ${t.hover}`}>Cancel</button>
                        <button type="submit" disabled={saving} className={`w-full rounded-sm px-4 py-2.5 text-sm font-semibold text-white transition disabled:opacity-50 md:w-auto md:py-2 ${t.button}`}>
                            {saving ? 'Saving…' : 'Add party'}
                        </button>
                    </div>
                </div>
            </form>
        </div>
    );
}