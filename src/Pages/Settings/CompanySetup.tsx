import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import BackButton from '../../Components/BackButton';
import { ROUTES } from '../../constants/routes.constants';
import { useAuth } from '../../context/auth-context';
import { useCatalogueData } from '../../context/CatalogueDataContext';
import { useSalesSettings, usePurchaseSettings } from '../../context/SettingsContext';
import { ImportWizard } from '../../Pages/Master/Import/ImportWizard';
import { clearSalesReportCache } from '../Reports/SalesReportComponents/salesReportCache';
import { clearPurchaseReportCache } from '../Reports/PurchaseReportComponents/purchaseReportCache';
import { clearExpenseRangeCache } from '../Reports/ExpenseReport/expenseRangeCache';
import {
  runCompanyReset,
  RESET_STEP_LABEL,
  type ResetKey,
  type ResetProgress,
  type ResetResult,
} from '../../lib/companyReset';
import { ROLES } from '../../enums';

/* ---------- SELLAR design tokens (same as Masters) ---------- */
type Tint = 'blue' | 'green' | 'amber' | 'magenta';

const TINT_CLASS: Record<Tint, string> = {
  blue: 'bg-[#e6eeff] text-[#155dfc]',
  green: 'bg-[#e9faef] text-[#008236]',
  amber: 'bg-[#fff3dd] text-[#bb4d00]',
  magenta: 'bg-[#ffe8f8] text-[#c4009a]',
};

const Icon = ({ paths, className = 'w-5 h-5' }: { paths: string[]; className?: string }) => (
  <svg
    viewBox="0 0 24 24"
    aria-hidden="true"
    className={`${className} flex-none`}
    fill="none"
    stroke="currentColor"
    strokeWidth={1.75}
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {paths.map((d) => (
      <path key={d} d={d} />
    ))}
  </svg>
);

const ICONS = {
  sales: [
    'M2 3h3l2.7 12.4a1 1 0 0 0 1 .8h9.6a1 1 0 0 0 1-.8L21 7H6',
    'M9 19.5a.5.5 0 1 0 0 .01M18 19.5a.5.5 0 1 0 0 .01',
  ],
  purchase: ['M21 8 12 3 3 8v8l9 5 9-5z', 'M3 8l9 5 9-5M12 13v8'],
  expense: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M9 8h6M9 12h6M9 12l5 5'],
  upload: ['M12 16V4', 'm7 9 5-5 5 5', 'M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3'],
  check: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'm8.5 12 2.5 2.5 4.5-5'],
};

type ImportEntity = 'sales' | 'purchase' | 'expense';

const IMPORT_CARDS: {
  entity: ImportEntity;
  title: string;
  desc: string;
  tint: Tint;
  icon: string[];
}[] = [
    {
      entity: 'sales',
      title: 'Import sales',
      desc: 'Bring in past sales bills from an Excel or CSV file',
      tint: 'blue',
      icon: ICONS.sales,
    },
    {
      entity: 'purchase',
      title: 'Import purchases',
      desc: 'Bring in past purchase bills from an Excel or CSV file',
      tint: 'green',
      icon: ICONS.purchase,
    },
    {
      entity: 'expense',
      title: 'Import expenses',
      desc: 'Bring in rent, salary and other expenses from an Excel or CSV file',
      tint: 'amber',
      icon: ICONS.expense,
    },
  ];

const ENTITY_LABEL: Record<ImportEntity, string> = {
  sales: 'Sales',
  purchase: 'Purchases',
  expense: 'Expenses',
};

const RESET_OPTIONS: { key: ResetKey; desc: string }[] = [
  { key: 'sales', desc: 'All sale bills, online orders and the returns inside them. Item stock is not changed.' },
  { key: 'purchases', desc: 'All purchase bills and the returns inside them. Item stock is not changed.' },
  { key: 'expenses', desc: 'All expense entries.' },
  { key: 'items', desc: 'Items, groups, add-ons, godowns and stock transfer history.' },
  { key: 'parties', desc: 'Customers, suppliers, opening balances, party pricing, tiers and merged numbers.' },
  { key: 'returns', desc: 'Customer credit and supplier debit balances go back to 0.' },
  { key: 'loyalty', desc: 'All loyalty balances and history.' },
  { key: 'settings', desc: 'Sales, purchase, item, catalogue and loyalty settings go back to default, including bill prefixes.' },
  { key: 'counters', desc: 'Bill, purchase, online order and barcode numbers restart from 1, for the data you also select above.' },
];

const CompanySetup = () => {
  const { currentUser } = useAuth();
  const companyId = currentUser?.companyId;
  const isOwner = currentUser?.role === ROLES.OWNER;
  const { items: catalogueItems } = useCatalogueData();
  const { salesSettings } = useSalesSettings();
  const { purchaseSettings } = usePurchaseSettings();

  const [activeImport, setActiveImport] = useState<ImportEntity | null>(null);
    const [lastImported, setLastImported] = useState<ImportEntity | null>(null);

  // ---- Factory reset ----
  const [resetSel, setResetSel] = useState<ResetKey[]>([]);
  const [deleteImages, setDeleteImages] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [resetting, setResetting] = useState(false);
  const [progress, setProgress] = useState<ResetProgress | null>(null);
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetDone, setResetDone] = useState<ResetResult | null>(null);

  const allResetKeys = RESET_OPTIONS.map((o) => o.key);
  const toggleReset = (k: ResetKey) =>
    setResetSel((prev) => (prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]));
  const countersAlone =
    resetSel.includes('counters') &&
    !resetSel.some((k) => k === 'sales' || k === 'purchases' || k === 'items');

  const startReset = async () => {
    if (!companyId) return;
    setResetting(true);
    setResetError(null);
    setResetDone(null);
    try {
      const result = await runCompanyReset({
        companyId,
        role: currentUser?.role,
        selected: resetSel,
        deleteImages: deleteImages && resetSel.includes('items'),
        onProgress: setProgress,
      });
      setResetDone(result);
      setResetSel([]);
      setDeleteImages(false);
    } catch (e: any) {
      setResetError(e?.message || 'Reset failed. Some data may already be deleted. Run it again to finish.');
    } finally {
      setResetting(false);
      setProgress(null);
      setConfirmOpen(false);
      setConfirmText('');
    }
  };

  // Reports cache data per date range. Clear the cache of what was just imported,
  // so the report fetches fresh data the next time it opens.
  const handleImported = (entity: ImportEntity) => {
    if (entity === 'sales') clearSalesReportCache(companyId);
    if (entity === 'purchase') clearPurchaseReportCache(companyId);
    if (entity === 'expense') {
      clearExpenseRangeCache(companyId, 'pos');
      clearExpenseRangeCache(companyId, 'catalogue');
    }
    setLastImported(entity);
  };

  // Not the owner: show the same locked page as any other page without access
  if (!isOwner) return <Navigate to={ROUTES.UNAUTHORIZED} replace />;

  return (
    <div className="flex flex-col h-full min-h-0 w-full bg-[#eef2ff] font-poppins">
      {/* Header */}
      <div className="flex-shrink-0 sticky top-0 z-10 bg-white border-b border-[#dfe6fb]">
        <div className="flex items-center gap-3 px-2 h-14 md:h-auto md:px-6 md:py-3.5">
          <div className="flex-shrink-0">
            <BackButton />
          </div>
          <div className="flex-1 min-w-0">
            <div className="hidden md:block text-xs leading-[18px] text-[#5b6b86]">Settings /</div>
            <h1 className="m-0 text-lg leading-6 md:text-[22px] md:leading-[30px] font-semibold text-[#0f172b]">
              Company setup
            </h1>
          </div>
        </div>
      </div>

      {/* Body */}
      <div className="flex-grow min-h-0 p-4 md:px-6 md:py-5 overflow-y-auto">
        <section className="mb-5 md:mb-6">
          <h2
            className="m-0 mb-2 text-[11px] leading-4 font-semibold tracking-[.08em] uppercase text-[#5b6b86]
                         md:mb-3 md:text-base md:leading-6 md:normal-case md:tracking-normal md:text-[#0f172b]"
          >
            Import data
          </h2>
          <p className="m-0 mb-3 text-xs leading-[18px] text-[#5b6b86]">
            Move your existing records into SELLAR using an Excel or CSV file.
          </p>

          {lastImported && (
            <div className="mb-3 flex items-center gap-2 rounded-sm border border-[#bde7c8] bg-[#e9faef] px-3 py-2.5 text-sm text-[#008236]">
              <Icon paths={ICONS.check} className="w-4 h-4" />
              <span className="flex-1">
                {ENTITY_LABEL[lastImported]} imported. Open the report to see the latest data.
              </span>
              <button
                type="button"
                onClick={() => setLastImported(null)}
                className="text-xs font-semibold underline"
              >
                Dismiss
              </button>
            </div>
          )}

          <div
            className="bg-white border border-[#dfe6fb] rounded-sm overflow-hidden divide-y divide-[#dfe6fb]
                         shadow-[0_1px_2px_rgba(21,48,140,0.05),0_2px_6px_rgba(21,48,140,0.06)]
                         md:bg-transparent md:border-0 md:rounded-none md:overflow-visible md:divide-y-0 md:shadow-none
                         md:grid md:grid-cols-2 lg:grid-cols-3 md:gap-3"
          >
            {IMPORT_CARDS.map((c) => (
              <button
                key={c.entity}
                type="button"
                onClick={() => setActiveImport(c.entity)}
                className="flex w-full items-center gap-3 px-4 py-3 text-left bg-white text-[#0f172b] hover:bg-[#f5f7ff] transition-colors
                             md:rounded-sm md:border md:border-[#dfe6fb] md:p-4 md:shadow-[0_1px_2px_rgba(21,48,140,0.05),0_2px_6px_rgba(21,48,140,0.06)]
                             md:hover:-translate-y-0.5 md:hover:shadow-[0_10px_28px_rgba(21,48,140,0.14),0_2px_6px_rgba(21,48,140,0.08)] md:transition-all"
              >
                <span className={`inline-grid place-items-center w-10 h-10 rounded-[10px] flex-none ${TINT_CLASS[c.tint]}`}>
                  <Icon paths={c.icon} />
                </span>
                <span className="flex-1 min-w-0">
                  <span className="block text-[15px] leading-[22px] font-semibold truncate md:whitespace-normal">
                    {c.title}
                  </span>
                  <span className="block text-xs leading-[18px] text-[#5b6b86] md:whitespace-normal">
                    {c.desc}
                  </span>
                </span>
                <Icon paths={ICONS.upload} className="w-4 h-4 text-[#5b6b86]" />
              </button>
            ))}
          </div>
                  </section>

          <section className="mb-5 md:mb-6">
            <h2
              className="m-0 mb-2 text-[11px] leading-4 font-semibold tracking-[.08em] uppercase text-[#5b6b86]
                         md:mb-3 md:text-base md:leading-6 md:normal-case md:tracking-normal md:text-[#0f172b]"
            >
              Factory reset
            </h2>
            <p className="m-0 mb-3 text-xs leading-[18px] text-[#5b6b86]">
              Choose what to delete. This cannot be undone. Your login, users, permissions and business profile are never deleted.
            </p>

            {resetDone && (
              <div className="mb-3 flex items-center gap-2 rounded-sm border border-[#bde7c8] bg-[#e9faef] px-3 py-2.5 text-sm text-[#008236]">
                <Icon paths={ICONS.check} className="w-4 h-4" />
                <span className="flex-1">Reset complete. Reload the app so every page shows the clean data.</span>
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="text-xs font-semibold underline"
                >
                  Reload now
                </button>
              </div>
            )}

            {resetError && (
              <div className="mb-3 rounded-sm border border-[#f5c2c7] bg-[#ffeef0] px-3 py-2.5 text-sm text-[#d5000c]">
                {resetError}
              </div>
            )}

            <div className="bg-white border border-[#dfe6fb] rounded-sm shadow-[0_1px_2px_rgba(21,48,140,0.05),0_2px_6px_rgba(21,48,140,0.06)]">
              <div className="flex items-center justify-between px-4 py-3 border-b border-[#dfe6fb]">
                <span className="text-sm font-semibold text-[#0f172b]">
                  {resetSel.length} of {allResetKeys.length} selected
                </span>
                <button
                  type="button"
                  onClick={() => setResetSel(resetSel.length === allResetKeys.length ? [] : allResetKeys)}
                  className="text-xs font-semibold text-[#155dfc]"
                >
                  {resetSel.length === allResetKeys.length ? 'Clear all' : 'Select all'}
                </button>
              </div>

              <ul className="divide-y divide-[#dfe6fb]">
                {RESET_OPTIONS.map((o) => (
                  <li key={o.key}>
                    <label className="flex cursor-pointer items-start gap-3 px-4 py-3 hover:bg-[#f5f7ff]">
                      <input
                        type="checkbox"
                        checked={resetSel.includes(o.key)}
                        onChange={() => toggleReset(o.key)}
                        className="mt-1 h-4 w-4 shrink-0 accent-[#155dfc]"
                      />
                      <span className="min-w-0">
                        <span className="block text-[15px] leading-[22px] font-semibold text-[#0f172b]">
                          {RESET_STEP_LABEL[o.key]}
                        </span>
                        <span className="block text-xs leading-[18px] text-[#5b6b86]">{o.desc}</span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>

              {resetSel.includes('items') && (
                <label className="flex cursor-pointer items-start gap-3 border-t border-[#dfe6fb] bg-[#fff3dd] px-4 py-3">
                  <input
                    type="checkbox"
                    checked={deleteImages}
                    onChange={(e) => setDeleteImages(e.target.checked)}
                    className="mt-1 h-4 w-4 shrink-0 accent-[#bb4d00]"
                  />
                  <span className="text-xs leading-[18px] text-[#bb4d00]">
                    Also delete item photos from storage. Photos cannot be recovered.
                  </span>
                </label>
              )}

              {countersAlone && (
                <p className="m-0 border-t border-[#dfe6fb] bg-[#fff3dd] px-4 py-2.5 text-xs leading-[18px] text-[#bb4d00]">
                  Bill numbers restart only together with their data. Also select Sales, Purchases or Items.
                </p>
              )}

              <div className="flex justify-end border-t border-[#dfe6fb] px-4 py-3">
                <button
                  type="button"
                  disabled={resetSel.length === 0 || countersAlone || resetting}
                  onClick={() => { setConfirmText(''); setConfirmOpen(true); }}
                  className="h-10 rounded-sm bg-[#d5000c] px-5 text-sm font-medium text-white hover:bg-[#b3000a] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Reset selected data
                </button>
              </div>
            </div>
          </section>
      </div>

      {activeImport && (
        <ImportWizard
          entity={activeImport}
          voucherName={
            activeImport === 'sales'
              ? salesSettings?.voucherName
              : activeImport === 'purchase'
                ? purchaseSettings?.voucherName
                : undefined
          }
          availableItems={activeImport === 'expense' ? [] : catalogueItems}
          onClose={() => setActiveImport(null)}
                   onImported={() => handleImported(activeImport)}
        />
      )}

      {(confirmOpen || resetting) && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[rgba(2,6,24,0.45)] p-0 sm:p-4">
          <div
            role="dialog"
            aria-modal="true"
            className="w-full sm:max-w-md rounded-sm bg-white p-5 shadow-xl"
          >
            {resetting ? (
              <>
                <h2 className="m-0 text-[17px] leading-6 font-semibold text-[#0f172b]">Resetting…</h2>
                <p className="mt-2 mb-3 text-sm text-[#5b6b86]">
                  Please keep this page open.
                </p>
                <div className="h-2 overflow-hidden rounded-full bg-[#f5f7ff]">
                  <div
                    className="h-full rounded-full bg-[#155dfc] transition-all"
                    style={{
                      width: `${progress ? ((progress.stepIndex + 0.5) / progress.stepCount) * 100 : 0}%`,
                    }}
                  />
                </div>
                {progress && (
                  <p className="mt-3 mb-0 text-xs text-[#45556c] tabular-nums">
                    Step {progress.stepIndex + 1} of {progress.stepCount}: {progress.label}
                    {progress.deleted > 0 ? ` · ${progress.deleted} done` : ''}
                  </p>
                )}
              </>
            ) : (
              <>
                <h2 className="m-0 text-[17px] leading-6 font-semibold text-[#d5000c]">Delete this data?</h2>
                <ul className="mt-3 mb-3 list-disc pl-5 text-sm text-[#0f172b]">
                  {resetSel.map((k) => (
                    <li key={k}>{RESET_STEP_LABEL[k]}</li>
                  ))}
                </ul>
                <p className="m-0 mb-3 text-xs leading-[18px] text-[#5b6b86]">
                  This cannot be undone. Deleting sales or purchases does not change item stock.
                  The online store may show old data until you publish the store page again.
                </p>
                <label className="grid gap-1">
                  <span className="text-xs font-medium text-[#45556c]">Type RESET to confirm</span>
                  <input
                    autoFocus
                    value={confirmText}
                    onChange={(e) => setConfirmText(e.target.value)}
                    className="h-10 rounded-sm border border-[#7a8aa3] px-3 text-sm outline-none focus:border-[#155dfc] focus:ring-2 focus:ring-[#155dfc]/30"
                  />
                </label>
                <div className="mt-4 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmOpen(false)}
                    className="h-10 rounded-sm px-4 text-sm font-medium text-[#45556c] hover:bg-[#f5f7ff]"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={confirmText.trim() !== 'RESET'}
                    onClick={startReset}
                    className="h-10 rounded-sm bg-[#d5000c] px-5 text-sm font-medium text-white hover:bg-[#b3000a] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Delete permanently
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default CompanySetup;