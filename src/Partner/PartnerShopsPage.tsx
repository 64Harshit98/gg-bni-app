// Partner Shops: every shop the partner owns, with plan, renewal date, paid status,
// active tag and the days left to pay while reserved. No sales or bill data.
import { useMemo, useState } from 'react';
import { Clock, Search, Store } from 'lucide-react';
import { EmptyState, ErrorState, Segmented, SkeletonRows, cx, inputCls } from '../Pages/Crm/ui';
import { usePartnerOutlet, type PartnerShop } from './partnerData';

type Filter = 'all' | 'paid' | 'reserved' | 'renew';
const day = (d: Date | null) => (d ? d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const DAY = 86_400_000;

/** Renews within 30 days (or ran out in the last 30). */
const renewSoon = (s: PartnerShop, now: number) => !!s.renewsAt && s.renewsAt.getTime() - now < 30 * DAY && s.renewsAt.getTime() - now > -30 * DAY;

export default function PartnerShopsPage() {
  const { shops } = usePartnerOutlet();
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const now = Date.now();

  const counts = useMemo(() => ({
    all: shops.shops.length,
    paid: shops.shops.filter((s) => s.paid).length,
    reserved: shops.shops.filter((s) => s.reservedDays !== null).length,
    renew: shops.shops.filter((s) => renewSoon(s, now)).length,
  }), [shops.shops, now]);
  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return shops.shops.filter((s) => (filter === 'all' || (filter === 'paid' && s.paid) || (filter === 'reserved' && s.reservedDays !== null) || (filter === 'renew' && renewSoon(s, now)))
      && (!t || s.name.toLowerCase().includes(t) || s.city.toLowerCase().includes(t)));
  }, [shops.shops, filter, q, now]);

  return (
    <div className="mx-auto w-full max-w-5xl space-y-4 p-4 md:p-8">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Shops</h1>
        <p className="text-sm text-slate-500">Shops that signed up with you. A new shop is yours for 30 days to pay; once it pays, it stays yours.</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="max-w-full overflow-x-auto">
          <Segmented label="Show" value={filter} onChange={setFilter} options={[
            { key: 'all', label: `All ${counts.all}` }, { key: 'paid', label: `Paid ${counts.paid}` },
            { key: 'reserved', label: `Waiting to pay ${counts.reserved}` }, { key: 'renew', label: `Renewing soon ${counts.renew}` },
          ]} />
        </div>
        <label className="relative ml-auto w-full sm:w-64">
          <span className="sr-only">Search shops</span>
          <Search size={16} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden />
          <input type="search" name="shop-search" autoComplete="off" className={cx(inputCls, 'pl-8')} placeholder="Shop or city…" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
      </div>

      {shops.error ? <ErrorState text={shops.error} onRetry={() => window.location.reload()} /> : shops.loading ? <SkeletonRows rows={5} /> : (
        <section aria-label="Your shops" className="overflow-hidden rounded-sm border border-line bg-white shadow-card">
          {!shops.shops.length ? (
            <EmptyState icon={Store} title="No shops yet" body="Share your sign-up link. Shops that sign up with your code show here straight away." />
          ) : !list.length ? (
            <p className="px-4 py-8 text-center text-sm text-slate-500">No shops match. Try another filter or search.</p>
          ) : (
            <>
              <ul className="divide-y divide-line md:hidden">
                {list.map((s) => (
                  <li key={s.id} className="px-4 py-3">
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-slate-900">{s.name}</p>
                        <p className="truncate text-xs text-slate-500">{[s.city, s.plan].filter(Boolean).join(', ')}</p>
                      </div>
                      <PaidChip s={s} />
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-600">
                      {s.renewsAt && <span>Renews {day(s.renewsAt)}</span>}
                      <Reserved s={s} />
                      <ActiveTag s={s} />
                    </div>
                  </li>
                ))}
              </ul>
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full text-sm">
                  <thead className="bg-sunken text-left text-xs font-semibold text-slate-600">
                    <tr>
                      <th scope="col" className="px-4 py-2">Shop</th>
                      <th scope="col" className="px-4 py-2">Plan</th>
                      <th scope="col" className="px-4 py-2">Paid</th>
                      <th scope="col" className="px-4 py-2">Renews on</th>
                      <th scope="col" className="px-4 py-2">Active</th>
                      <th scope="col" className="px-4 py-2">Signed up</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {list.map((s) => (
                      <tr key={s.id}>
                        <td className="max-w-[260px] px-4 py-2.5">
                          <p className="truncate font-medium text-slate-900">{s.name}</p>
                          {s.city && <p className="truncate text-xs text-slate-500">{s.city}</p>}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5 text-slate-700">{s.plan}</td>
                        <td className="px-4 py-2.5"><PaidChip s={s} /> <Reserved s={s} /></td>
                        <td className={cx('whitespace-nowrap px-4 py-2.5 tabular-nums', renewSoon(s, now) ? 'font-medium text-amber-800' : 'text-slate-600')}>{day(s.renewsAt)}</td>
                        <td className="px-4 py-2.5"><ActiveTag s={s} /></td>
                        <td className="whitespace-nowrap px-4 py-2.5 tabular-nums text-slate-600">{day(s.signedUpAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      )}
      <p className="text-xs text-slate-500">Active shows once Sellar starts checking daily use, in January.</p>
    </div>
  );
}

function PaidChip({ s }: { s: PartnerShop }) {
  return s.paid
    ? <span className="inline-flex h-6 items-center rounded-sm bg-green-50 px-2 text-xs font-medium text-green-800">Paid</span>
    : s.everPaid
      ? <span className="inline-flex h-6 items-center rounded-sm bg-amber-50 px-2 text-xs font-medium text-amber-800">Plan ended</span>
      : <span className="inline-flex h-6 items-center rounded-sm bg-slate-100 px-2 text-xs font-medium text-slate-700">Not paid</span>;
}

function Reserved({ s }: { s: PartnerShop }) {
  if (s.reservedDays === null) return null;
  return (
    <span className={cx('inline-flex h-6 items-center gap-1 rounded-sm px-2 text-xs font-medium', s.reservedDays <= 5 ? 'bg-red-50 text-red-700' : 'bg-blue-50 text-blue-700')}>
      <Clock size={12} aria-hidden />Reserved: {s.reservedDays} {s.reservedDays === 1 ? 'day' : 'days'} to pay
    </span>
  );
}

function ActiveTag({ s }: { s: PartnerShop }) {
  if (s.active === null) return <span className="text-xs text-slate-500" title="Shown from January">Not checked yet</span>;
  return s.active
    ? <span className="inline-flex h-6 items-center rounded-sm bg-emerald-50 px-2 text-xs font-medium text-emerald-800">Active</span>
    : <span className="inline-flex h-6 items-center rounded-sm bg-slate-100 px-2 text-xs font-medium text-slate-600">Inactive</span>;
}
