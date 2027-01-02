import React, { useState } from 'react';
import { FiX, FiUpload, FiDownload, FiAlertTriangle, FiCheckCircle } from 'react-icons/fi';
import { useAuth } from '../../../context/auth-context';
import type { Item } from '../../../constants/models';
import { parseSheetFile } from './parseSheet';
import { buildPreview, fieldsFor, FIELD_LABELS, issuesToCsv, missingRequired, suggestMapping } from './importMapping';
import { findDuplicates, newBatchId, writeExpenses, writeVouchers, type WriteResult } from './importWriter';
import type { ColumnMapping, ImportEntity, ImportField, ImportMode, ImportOptions, ImportPreview, ParsedSheet } from './import.types';

interface Props {
  /** Pass it to lock the entity (Sales page -> 'sales'). Leave out to let the user choose. */
  entity?: ImportEntity;
  availableItems: Item[];
    voucherName?: string;
  onClose: () => void;
  /** Called when the user taps Done after at least one record was saved (use it to refresh a list). */
  onImported?: () => void;
}

type Step = 'upload' | 'map' | 'preview' | 'done';

const BTN = 'inline-flex items-center justify-center gap-2 h-10 px-4 rounded-sm text-sm font-medium whitespace-nowrap transition-colors disabled:opacity-[.45] disabled:cursor-not-allowed';
const PRIMARY = `${BTN} bg-[#155dfc] text-white hover:bg-[#1447e6]`;
const SECONDARY = `${BTN} bg-white text-[#0f172b] border border-[#7a8aa3] hover:bg-[#f5f7ff]`;
const SELECT = 'h-9 px-2 text-sm rounded-sm border border-[#7a8aa3] bg-white text-[#0f172b] outline-none focus:border-[#155dfc]';
const OVERLINE = 'text-[11px] font-semibold uppercase tracking-[.08em] text-[#5b6b86]';
const segCls = (on: boolean) =>
  `h-9 px-3 rounded-sm text-[13px] font-medium border transition-colors ${on ? 'bg-[#e6eeff] border-[#155dfc] text-[#155dfc]' : 'bg-white border-[#7a8aa3] text-[#45556c]'}`;

const download = (name: string, text: string) => {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  URL.revokeObjectURL(url);
};
const inr = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const ImportWizard: React.FC<Props> = ({ entity: lockedEntity, availableItems, voucherName, onClose, onImported }) => {
  const { currentUser } = useAuth();
  const [step, setStep] = useState<Step>('upload');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fileName, setFileName] = useState('');
  const [sheet, setSheet] = useState<ParsedSheet | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping>({});
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [result, setResult] = useState<WriteResult | null>(null);
  const [options, setOptions] = useState<ImportOptions>({
    entity: lockedEntity ?? 'sales', mode: 'itemwise', dateFormat: 'DD/MM/YYYY',
    defaultPayMode: 'cash', defaultTaxType: 'exclusive', fixedValues: {}, valueMaps: {}, onMissingItem: 'keep',
  });

  const entity = options.entity;
  const mode: ImportMode = entity === 'expense' ? 'summary' : options.mode;
  const set = (patch: Partial<ImportOptions>) => setOptions(o => ({ ...o, ...patch }));

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setError(''); setBusy(true);
    try {
      const parsed = await parseSheetFile(file);
      setSheet(parsed); setFileName(file.name);
      setMapping(suggestMapping(parsed.headers, entity, mode));
      setStep('map');
    } catch (e: any) {
      setError(e?.message || 'Could not read this file.');
    } finally { setBusy(false); }
  };

  // One field can sit on one column only: choosing it again moves it
  const setColumn = (col: string, field: ImportField | null) =>
    setMapping(prev => {
      const next = { ...prev };
      if (field) Object.keys(next).forEach(k => { if (next[k] === field) next[k] = null; });
      next[col] = field;
      return next;
    });

  const missing = sheet ? missingRequired(mapping, entity, mode) : [];

  const runPreview = async () => {
    if (!sheet || !currentUser?.companyId) return;
    setBusy(true); setError('');
    try {
      const p = buildPreview(sheet, mapping, { ...options, mode }, availableItems);
      p.duplicates = await findDuplicates(currentUser.companyId, p.vouchers);
      setPreview(p); setStep('preview');
    } catch {
      setError('Could not prepare the preview. Please try again.');
    } finally { setBusy(false); }
  };

  const dupKeys = new Set(preview?.duplicates.map(d => d.groupKey));
  const toImport = preview ? preview.vouchers.filter(v => !dupKeys.has(v.groupKey)) : [];
  const importCount = entity === 'expense' ? preview?.expenses.length ?? 0 : toImport.length;
  const errorIssues = preview?.issues.filter(i => i.severity === 'error') ?? [];

  const runImport = async () => {
    if (!preview || !currentUser?.companyId) return;
    setBusy(true); setStep('done');
    const ctx = {
      companyId: currentUser.companyId, uid: currentUser.uid, userName: (currentUser as any).name || '',
      voucherName, batchId: newBatchId(),
    };
    const res = entity === 'expense'
      ? await writeExpenses(preview.expenses, ctx, (done, total) => setProgress({ done, total }))
      : await writeVouchers(toImport, ctx, (done, total) => setProgress({ done, total }));
    setResult(res); setBusy(false);
  };

  const title = entity === 'sales' ? 'Import sales bills' : entity === 'purchase' ? 'Import purchase bills' : 'Import expenses';
  const skippedCsv = () => download('skipped-rows.csv', issuesToCsv([
    ...(preview?.issues ?? []),
    ...(preview?.duplicates ?? []).map(d => ({ rowNumber: 0, field: 'invoiceNumber', severity: 'error', message: `Invoice ${d.invoiceNumber}: ${d.reason === 'exists' ? 'already exists' : 'repeated in this file'}` })),
    ...(result?.skipped ?? []).map(s => ({ rowNumber: 0, field: '', severity: 'error', message: `${s.label}: ${s.reason}` })),
  ]));

  return (
    <div className="fixed inset-0 z-[2100] flex items-end sm:items-center justify-center bg-[rgba(2,6,24,0.45)] sm:p-4" onClick={busy ? undefined : onClose}>
      <div role="dialog" aria-modal="true" aria-label={title}
        className="w-full sm:max-w-3xl max-h-[92dvh] flex flex-col bg-white text-[#0f172b] rounded-t-[20px] sm:rounded-sm border border-[#dfe6fb] shadow-[0_10px_28px_rgba(21,48,140,0.14),0_2px_6px_rgba(21,48,140,0.08)]"
        onClick={e => e.stopPropagation()}>

        <div className="flex items-center gap-2 px-5 pt-4 pb-3 border-b border-[#dfe6fb]">
          <h3 className="m-0 flex-1 text-lg font-semibold">{title}</h3>
          <button type="button" aria-label="Close" disabled={busy} onClick={onClose}
            className="inline-grid place-items-center w-8 h-8 rounded-sm text-[#45556c] hover:bg-[#f5f7ff] disabled:opacity-[.45]"><FiX size={18} /></button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {error && (
            <div className="flex items-start gap-2 p-2.5 rounded-sm text-[13px] bg-[#ffeef0] text-[#d5000c]"><FiAlertTriangle size={16} className="mt-0.5 flex-shrink-0" />{error}</div>
          )}

          {/* ── 1. Upload ── */}
          {step === 'upload' && (
            <>
              {!lockedEntity && (
                <div>
                  <span className={OVERLINE}>What are you importing?</span>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {([['sales', 'Sales bills'], ['purchase', 'Purchase bills'], ['expense', 'Expenses']] as const).map(([v, l]) => (
                      <button key={v} type="button" className={segCls(entity === v)} onClick={() => set({ entity: v })}>{l}</button>
                    ))}
                  </div>
                </div>
              )}
              {entity !== 'expense' && (
                <div>
                  <span className={OVERLINE}>File layout</span>
                  <div className="mt-2 grid sm:grid-cols-2 gap-2">
                    <button type="button" className={`${segCls(mode === 'itemwise')} !h-auto py-2 text-left`} onClick={() => set({ mode: 'itemwise' })}>
                      <b className="block">Item-wise</b>
                      <span className="block text-xs font-normal">Each row is one item line. Rows with the same invoice no., date and party become one bill. Bills are view-only.</span>
                    </button>
                    <button type="button" className={`${segCls(mode === 'summary')} !h-auto py-2 text-left`} onClick={() => set({ mode: 'summary' })}>
                      <b className="block">Summary</b>
                      <span className="block text-xs font-normal">Each row is one bill (date, party, total). Fills the party ledger and dues, not item reports.</span>
                    </button>
                  </div>
                </div>
              )}
              <label className="flex flex-col items-center justify-center gap-2 p-8 rounded-sm border-2 border-dashed border-[#a9b8de] bg-[#f8faff] cursor-pointer hover:border-[#155dfc]">
                <FiUpload size={24} className="text-[#155dfc]" />
                <span className="text-sm font-medium">{busy ? 'Reading file…' : 'Choose an Excel or CSV file'}</span>
                <span className="text-xs text-[#5b6b86]">.xlsx, .xls or .csv · up to 5,000 rows · first sheet is used</span>
                <input type="file" accept=".xlsx,.xls,.csv" className="hidden" disabled={busy} onChange={e => { handleFile(e.target.files?.[0]); e.target.value = ''; }} />
              </label>
              <p className="m-0 text-xs text-[#5b6b86]">Stock is never changed by an import. Imported bills only add to your reports and party ledger.</p>
            </>
          )}

          {/* ── 2. Map columns ── */}
          {step === 'map' && sheet && (
            <>
              <p className="m-0 text-sm text-[#45556c]"><b>{fileName}</b> · {sheet.rows.length} rows. Match each column of your file to a field.</p>
              <div className="border border-[#dfe6fb] rounded-sm divide-y divide-[#dfe6fb] max-h-[40dvh] overflow-y-auto">
                {sheet.headers.map(h => (
                  <div key={h} className="flex items-center gap-3 px-3 py-2">
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium truncate">{h}</div>
                      <div className="text-xs text-[#5b6b86] truncate">e.g. {sheet.rows[0]?.cells[h] || '—'}</div>
                    </div>
                    <select className={`${SELECT} w-44`} value={mapping[h] ?? ''} onChange={e => setColumn(h, (e.target.value || null) as ImportField | null)}>
                      <option value="">Ignore</option>
                      {fieldsFor(entity, mode).map(f => <option key={f} value={f}>{FIELD_LABELS[f]}</option>)}
                    </select>
                  </div>
                ))}
              </div>
              {missing.length > 0 && (
                <div className="flex items-start gap-2 p-2.5 rounded-sm text-[13px] bg-[#fff3dd] text-[#bb4d00]"><FiAlertTriangle size={16} className="mt-0.5 flex-shrink-0" />Map these required fields: {missing.join(', ')}</div>
              )}
              <div className="grid sm:grid-cols-2 gap-3">
                <label className="block"><span className={OVERLINE}>Date format in file</span>
                  <select className={`${SELECT} w-full mt-1`} value={options.dateFormat} onChange={e => set({ dateFormat: e.target.value as ImportOptions['dateFormat'] })}>
                    <option value="DD/MM/YYYY">DD/MM/YYYY</option><option value="MM/DD/YYYY">MM/DD/YYYY</option>
                    <option value="YYYY-MM-DD">YYYY-MM-DD</option><option value="excel-serial">Excel date number</option>
                  </select></label>
                <label className="block"><span className={OVERLINE}>{entity === 'expense' ? 'Paid from (if no column)' : 'Paid by (if no paid columns)'}</span>
                  <select className={`${SELECT} w-full mt-1`} value={options.defaultPayMode} onChange={e => set({ defaultPayMode: e.target.value as ImportOptions['defaultPayMode'] })}>
                    <option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option>
                  </select></label>
                {entity !== 'expense' && (
                  <label className="block"><span className={OVERLINE}>Tax in rates (if no column)</span>
                    <select className={`${SELECT} w-full mt-1`} value={options.defaultTaxType} onChange={e => set({ defaultTaxType: e.target.value as ImportOptions['defaultTaxType'] })}>
                      <option value="exclusive">Exclusive (tax added)</option><option value="inclusive">Inclusive (tax included)</option><option value="exempt">No tax</option>
                    </select></label>
                )}
                {mode === 'itemwise' && (
                  <label className="block"><span className={OVERLINE}>Item not in your items</span>
                    <select className={`${SELECT} w-full mt-1`} value={options.onMissingItem} onChange={e => set({ onMissingItem: e.target.value as ImportOptions['onMissingItem'] })}>
                      <option value="keep">Keep the line with its name</option><option value="skip">Skip the whole bill</option>
                    </select></label>
                )}
              </div>
              {mode === 'itemwise' && entity === 'purchase' && (
                <p className="m-0 text-xs text-[#5b6b86]">Purchase: Discount % is applied on the Rate column.</p>
              )}
            </>
          )}

          {/* ── 3. Preview (dry run) ── */}
          {step === 'preview' && preview && (
            <>
              <div className="grid grid-cols-3 gap-2">
                {[
                  [entity === 'expense' ? 'Expenses ready' : 'Bills ready', String(importCount)],
                  ['Total amount', `₹${inr(entity === 'expense' ? preview.expenses.reduce((s, e) => s + e.amount, 0) : toImport.reduce((s, v) => s + v.totalAmount, 0))}`],
                  ['Will be skipped', String(errorIssues.length + preview.duplicates.length)],
                ].map(([l, v]) => (
                  <div key={l} className="p-3 rounded-sm bg-[#f5f7ff] border border-[#dfe6fb]"><div className={OVERLINE}>{l}</div><b className="text-lg tabular-nums">{v}</b></div>
                ))}
              </div>
              {preview.duplicates.length > 0 && (
                <div className="p-2.5 rounded-sm text-[13px] bg-[#fff3dd] text-[#bb4d00]">
                  {preview.duplicates.length} bill(s) will be skipped because the invoice number already exists or repeats in the file: {preview.duplicates.slice(0, 5).map(d => d.invoiceNumber).join(', ')}{preview.duplicates.length > 5 ? '…' : ''}
                </div>
              )}
              {preview.issues.length > 0 && (
                <div>
                  <div className="flex items-center justify-between mb-1"><span className={OVERLINE}>Issues ({preview.issues.length})</span>
                    <button type="button" onClick={skippedCsv} className="inline-flex items-center gap-1 text-[13px] font-medium text-[#155dfc]"><FiDownload size={14} /> Download skipped rows</button></div>
                  <div className="max-h-40 overflow-y-auto border border-[#dfe6fb] rounded-sm divide-y divide-[#dfe6fb] text-[13px]">
                    {preview.issues.slice(0, 50).map((i, idx) => (
                      <div key={idx} className="px-3 py-1.5 flex gap-2">
                        <span className="text-[#5b6b86] w-14 flex-shrink-0">Row {i.rowNumber}</span>
                        <span className={i.severity === 'error' ? 'text-[#d5000c]' : 'text-[#bb4d00]'}>{i.message}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <div>
                <span className={OVERLINE}>First rows</span>
                <div className="mt-1 border border-[#dfe6fb] rounded-sm divide-y divide-[#dfe6fb] text-[13px]">
                  {(entity === 'expense'
                    ? preview.expenses.slice(0, 5).map(e => [e.date.toLocaleDateString('en-GB'), e.name, e.amount] as const)
                    : toImport.slice(0, 5).map(v => [v.date.toLocaleDateString('en-GB'), `${v.invoiceNumber || 'Auto no.'} · ${v.partyName || 'Walk-in'}${v.lines.length ? ` · ${v.lines.length} items` : ''}`, v.totalAmount] as const)
                  ).map(([d, l, a], idx) => (
                    <div key={idx} className="px-3 py-1.5 flex gap-3"><span className="w-20 text-[#5b6b86]">{d}</span><span className="flex-1 min-w-0 truncate">{l}</span><b className="tabular-nums">₹{inr(a)}</b></div>
                  ))}
                </div>
              </div>
            </>
          )}

          {/* ── 4. Done ── */}
          {step === 'done' && (
            <div className="py-4 text-center">
              {busy || !result ? (
                <>
                  <p className="m-0 mb-3 text-sm font-medium">Importing… please keep this window open.</p>
                  <div className="h-2 rounded-full bg-[#e6eeff] overflow-hidden"><div className="h-full bg-[#155dfc] transition-all" style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} /></div>
                  <p className="m-0 mt-2 text-xs text-[#5b6b86]">{progress.done} of {progress.total}</p>
                </>
              ) : (
                <>
                  <span className="inline-grid place-items-center w-12 h-12 mb-3 rounded-full bg-[#e9faef] text-[#008236]"><FiCheckCircle size={24} /></span>
                  <h4 className="m-0 text-lg font-semibold">{result.saved} imported{result.skipped.length > 0 ? `, ${result.skipped.length} could not be saved` : ''}</h4>
                  <p className="m-0 mt-1 text-xs text-[#5b6b86]">Import ID: {result.batchId}</p>
                  {(result.skipped.length > 0 || errorIssues.length > 0 || (preview?.duplicates.length ?? 0) > 0) && (
                    <button type="button" onClick={skippedCsv} className={`${SECONDARY} mt-4`}><FiDownload size={14} /> Download skipped rows</button>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        <div className="flex justify-between gap-3 px-5 py-3 border-t border-[#dfe6fb]">
          {step === 'map' && <button type="button" className={SECONDARY} onClick={() => setStep('upload')}>Back</button>}
          {step === 'preview' && <button type="button" className={SECONDARY} onClick={() => setStep('map')}>Back</button>}
          {(step === 'upload' || step === 'done') && <span />}
          {step === 'upload' && <button type="button" className={SECONDARY} onClick={onClose}>Cancel</button>}
          {step === 'map' && <button type="button" className={PRIMARY} disabled={busy || missing.length > 0} onClick={runPreview}>{busy ? 'Checking…' : 'Preview'}</button>}
          {step === 'preview' && <button type="button" className={PRIMARY} disabled={busy || importCount === 0} onClick={runImport}>Import {importCount} {entity === 'expense' ? 'expenses' : 'bills'}</button>}
                    {step === 'done' && (
            <button type="button" className={PRIMARY} disabled={busy}
              onClick={() => { if (result && result.saved > 0) onImported?.(); onClose(); }}>Done</button>
          )}
        </div>
      </div>
    </div>
  );
};

export default ImportWizard;