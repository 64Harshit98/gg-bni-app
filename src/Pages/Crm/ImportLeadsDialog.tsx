// Bulk import from a CSV or Excel file: pick a file, match its columns, check
// every row on the server (duplicates, shops already on Sellar, the 50-a-day cap) without adding
// anything, then import the good rows and download the ones that were skipped.
import { useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, Globe, Upload } from 'lucide-react';
import { crmApi, IMPORT_CHUNK, type ImportRowResult, type ImportStatus, type SyncCounts, type SyncSource } from '../../lib/crm/api';
import {
  IMPORT_FIELDS, MAX_IMPORT_ROWS, TEMPLATE_EXAMPLE, TEMPLATE_HEADERS, guessMapping, prepareRow,
  type ImportField, type PreparedRow,
} from '../../lib/crm/importSheet';
import { normalizeGstin, normalizeIndianPhone } from '../../lib/phone';
import { phoneDisplay } from '../../lib/crm/format';
import type { ViewerKind } from '../../lib/crm/types';
import { downloadCsv } from '../Account/superAdmin/data';
import { Btn, Dialog, Segmented, cx, labelCls } from './ui';

type Step = 'pick' | 'map' | 'checking' | 'review' | 'importing' | 'done';
type Sheet = { fileName: string; headers: string[]; rows: { row: number; raw: Record<string, unknown> }[] };
type Line = PreparedRow & { raw: Record<string, unknown>; status: ImportStatus; message: string; leadId?: string };

const STATUS: Record<ImportStatus, { label: string; cls: string }> = {
  ready: { label: 'Ready', cls: 'bg-green-50 text-green-800' },
  added: { label: 'Added', cls: 'bg-green-50 text-green-800' },
  duplicate: { label: 'Already taken', cls: 'bg-slate-100 text-slate-700' },
  repeated: { label: 'Repeated', cls: 'bg-amber-50 text-amber-800' },
  invalid: { label: 'Fix this row', cls: 'bg-red-50 text-red-700' },
  over_cap: { label: 'Over today’s limit', cls: 'bg-amber-50 text-amber-800' },
};

/** "About 40 seconds left. " once a batch is back, from the speed so far. */
function etaText(p: { done: number; total: number; startedAt: number }) {
  if (!p.done || p.done >= p.total || !p.startedAt) return '';
  const left = ((Date.now() - p.startedAt) / p.done) * (p.total - p.done) / 1000;
  if (left < 10) return 'Almost done. ';
  if (left < 90) return `About ${Math.ceil(left / 10) * 10} seconds left. `;
  return `About ${Math.ceil(left / 60)} minutes left. `;
}

/** UTF-8 (what Google Sheets and "CSV UTF-8" save), else Windows-1252 (Excel's plain "CSV"). */
async function readText(file: File): Promise<string> {
  const bytes = await file.arrayBuffer();
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
}

function syncSummary(c: Record<SyncSource, SyncCounts>) {
  const part = (n: number, one: string, many: string) => `${n.toLocaleString('en-IN')} ${n === 1 ? one : many}`;
  const added = c.website.added + c.signup.added;
  const updated = c.website.updated + c.signup.updated;
  const paid = c.paid?.updated ?? 0;
  if (!added && !updated && !paid) return 'Everything was already here.';
  const parts = [
    added ? `${part(added, 'new lead', 'new leads')} (${c.website.added} from the website, ${c.signup.added} from app sign-ups)` : '',
    updated ? `${part(updated, 'update', 'updates')} added to leads already here` : '',
    paid ? `${part(paid, 'lead', 'leads')} marked Paid` : '',
  ].filter(Boolean);
  return `${parts.join(', ')}.`;
}

async function readSheet(file: File): Promise<Sheet> {
  const XLSX = await import('xlsx');
  // A CSV is plain text: decode it ourselves, or SheetJS reads UTF-8 as Latin-1 and "—" turns into "â€”".
  const isText = /\.(csv|txt|tsv)$/i.test(file.name) || file.type.startsWith('text/');
  const wb = isText
    ? XLSX.read(await readText(file), { type: 'string', cellDates: true, dateNF: 'dd/mm/yyyy' })
    : XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true, dateNF: 'dd/mm/yyyy' });
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws) throw new Error('This file has no sheets.');
  const headerRow = (XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, blankrows: false })[0] || []) as unknown[];
  const headers = headerRow.map((h) => String(h ?? '').trim()).filter(Boolean);
  if (!headers.length) throw new Error('The first row should have the column names, like "Mobile number" and "Shop name".');
  const json = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: '', raw: false, dateNF: 'dd/mm/yyyy' });
  // __rowNum__ is the 0-based sheet row, so the numbers match what the user sees in Excel.
  const rows = json.map((raw, i) => ({ row: ((raw as { __rowNum__?: number }).__rowNum__ ?? i + 1) + 1, raw }));
  return { fileName: file.name, headers, rows };
}

export default function ImportLeadsDialog({ open, onClose, kind, onDone }: {
  open: boolean; onClose: () => void; kind: Extract<ViewerKind, 'agent' | 'admin'>; onDone: (message: string) => void;
}) {
  const [step, setStep] = useState<Step>('pick');
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [mapping, setMapping] = useState<Partial<Record<ImportField, string>>>({});
  const [lines, setLines] = useState<Line[]>([]);
  const [progress, setProgress] = useState({ done: 0, total: 0, added: 0, startedAt: 0 });
  const [err, setErr] = useState('');
  const [show, setShow] = useState<'all' | 'skip'>('all');
  const [capNote, setCapNote] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // Website queries and app sign-ups from before the CRM (admins).
  const [sync, setSync] = useState<{ state: 'idle' | 'running' | 'error'; text?: string; counts?: Record<SyncSource, SyncCounts> }>({ state: 'idle' });
  const running = step === 'checking' || step === 'importing' || sync.state === 'running';
  const runSync = async () => {
    setSync({ state: 'running' });
    try {
      const counts = await crmApi.syncSources();
      setSync({ state: 'idle', counts });
    } catch (e) {
      setSync({ state: 'error', text: (e as Error).message });
    }
  };

  const reset = () => { setStep('pick'); setSheet(null); setMapping({}); setLines([]); setErr(''); setShow('all'); setCapNote(null); };
  const close = () => { if (running) return; reset(); onClose(); };

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setErr('');
    try {
      const s = await readSheet(file);
      if (!s.rows.length) throw new Error('This file has column names but no rows under them.');
      if (s.rows.length > MAX_IMPORT_ROWS) throw new Error(`This file has ${s.rows.length.toLocaleString('en-IN')} rows. Import at most ${MAX_IMPORT_ROWS.toLocaleString('en-IN')} at a time.`);
      setSheet(s);
      setMapping(guessMapping(s.headers));
      setStep('map');
    } catch (e) {
      setErr((e as Error).message || "Couldn't read this file. Save it as .xlsx or .csv and try again.");
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const mapErr = !mapping.phone ? 'Pick the column with the mobile numbers.'
    : !mapping.businessName && !mapping.name ? "Pick the column with the shop name or the owner's name." : '';

  // Prepare rows, catch repeats across the whole file, then check the rest on the server in chunks.
  const check = async () => {
    if (!sheet || mapErr) return;
    const seen = new Map<string, number>();
    const prepared: Line[] = [];
    for (const { row, raw } of sheet.rows) {
      const p = prepareRow(raw, mapping, row);
      if (!p) continue;
      const line: Line = { ...p, raw, status: 'ready', message: '' };
      if (p.problem) { prepared.push({ ...line, status: 'invalid', message: p.problem }); continue; }
      const keys = [normalizeIndianPhone(p.data.phone as string), p.data.gstin ? normalizeGstin(p.data.gstin as string) : null]
        .filter((k): k is string => !!k);
      const first = keys.map((k) => seen.get(k)).find((x) => x !== undefined);
      if (first !== undefined) { prepared.push({ ...line, status: 'repeated', message: `Same number or GSTIN as row ${first}.` }); continue; }
      keys.forEach((k) => seen.set(k, row));
      prepared.push(line);
    }
    if (!prepared.length) { setErr('Every row is empty in the columns you picked.'); return; }

    const toCheck = prepared.filter((l) => l.status === 'ready');
    setErr(''); setStep('checking'); setProgress({ done: 0, total: toCheck.length, added: 0, startedAt: Date.now() });
    const byRow = new Map<number, ImportRowResult>();
    let capTotal: number | null = null;
    try {
      for (let i = 0; i < toCheck.length; i += IMPORT_CHUNK.check) {
        const chunk = toCheck.slice(i, i + IMPORT_CHUNK.check);
        const res = await crmApi.importLeads(chunk.map((l) => l.data), { dryRun: true });
        res.results.forEach((r) => byRow.set(r.row, r));
        // Every chunk sees the same day count, so work out the day's room once.
        if (capTotal === null && res.capLeft !== null) capTotal = res.capLeft + res.results.filter((r) => r.status === 'ready').length;
        setProgress((p) => ({ ...p, done: Math.min(toCheck.length, i + chunk.length) }));
      }
    } catch (e) {
      setErr((e as Error).message); setStep('map'); return;
    }
    let room = capTotal ?? Infinity;
    const next = prepared.map((l) => {
      const r = byRow.get(l.row);
      if (!r || l.status !== 'ready') return l;
      if (r.status === 'ready' || r.status === 'over_cap') {
        if (room > 0) { room--; return { ...l, status: 'ready' as const, message: 'Ready to add.' }; }
        return { ...l, status: 'over_cap' as const, message: r.status === 'over_cap' ? r.message : "Over today's limit. Import this row tomorrow." };
      }
      return { ...l, status: r.status, message: r.message };
    });
    setCapNote(capTotal !== null ? `You can add ${capTotal} more ${capTotal === 1 ? 'lead' : 'leads'} today. Other partners may have some of these shops too.` : null);
    setLines(next);
    setShow('all');
    setStep('review');
  };

  const run = async () => {
    const todo = lines.filter((l) => l.status === 'ready');
    if (!todo.length) return;
    setErr(''); setStep('importing'); setProgress({ done: 0, total: todo.length, added: 0, startedAt: Date.now() });
    const byRow = new Map<number, ImportRowResult>();
    let failed = '';
    // Small batches, a few at a time: the bar moves every few seconds and the whole
    // import is quicker. Each row is still its own transaction on the server, so
    // batches running side by side can't double-add a number or pass the daily cap.
    const chunks: Line[][] = [];
    for (let i = 0; i < todo.length; i += IMPORT_CHUNK.add) chunks.push(todo.slice(i, i + IMPORT_CHUNK.add));
    let next = 0;
    const worker = async () => {
      while (!failed && next < chunks.length) {
        const chunk = chunks[next++];
        try {
          const res = await crmApi.importLeads(chunk.map((l) => l.data), { dryRun: false, fileName: sheet?.fileName });
          res.results.forEach((r) => byRow.set(r.row, r));
          const added = res.results.filter((r) => r.status === 'added').length;
          setProgress((p) => ({ ...p, done: p.done + chunk.length, added: p.added + added }));
        } catch (e) {
          failed = failed || (e as Error).message;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(IMPORT_CHUNK.parallel, chunks.length) }, worker));
    const final = lines.map((l) => {
      const r = byRow.get(l.row);
      if (r) return { ...l, status: r.status, message: r.message, leadId: r.leadId };
      if (l.status === 'ready') return { ...l, status: 'invalid' as const, message: failed ? `Not imported: ${failed}` : 'Not imported.' };
      return l;
    });
    setLines(final);
    if (failed) setErr(`Stopped early: ${failed} The rows marked "Not imported" can be tried again.`);
    const added = final.filter((l) => l.status === 'added').length;
    onDone(`${added} ${added === 1 ? 'lead' : 'leads'} imported${final.length - added ? `, ${final.length - added} skipped` : ''}.`);
    setShow(final.length - added ? 'skip' : 'all');
    setStep('done');
  };

  const counts = useMemo(() => {
    const c: Record<ImportStatus, number> = { ready: 0, added: 0, duplicate: 0, repeated: 0, invalid: 0, over_cap: 0 };
    lines.forEach((l) => { c[l.status]++; });
    return c;
  }, [lines]);
  const shownLines = show === 'all' ? lines : lines.filter((l) => l.status !== 'ready' && l.status !== 'added');
  const skipped = lines.filter((l) => l.status !== 'added' && l.status !== 'ready');

  const downloadTemplate = () => downloadCsv('sellar-leads-template.csv', TEMPLATE_HEADERS, [TEMPLATE_EXAMPLE]);
  const downloadSkipped = () => {
    const headers = sheet?.headers || [];
    downloadCsv(`skipped-${(sheet?.fileName || 'leads').replace(/\.[^.]+$/, '')}.csv`, ['Row', ...headers, 'Why skipped'],
      skipped.map((l) => [l.row, ...headers.map((h) => l.raw[h] ?? ''), l.message]));
  };

  const footer = step === 'pick' ? <Btn onClick={close}>Cancel</Btn>
    : step === 'map' ? <><Btn onClick={reset}>Choose another file</Btn><Btn kind="primary" onClick={check} disabled={!!mapErr}>Check rows</Btn></>
      : step === 'review' ? <>
        <Btn onClick={() => setStep('map')}>Back</Btn>
        <Btn kind="primary" onClick={run} disabled={!counts.ready}>
          {counts.ready ? `Import ${counts.ready} ${counts.ready === 1 ? 'lead' : 'leads'}` : 'Nothing to import'}
        </Btn>
      </>
        : step === 'done' ? <>
          {skipped.length > 0 && <Btn onClick={downloadSkipped}><Download size={15} aria-hidden />Download skipped rows</Btn>}
          <Btn kind="primary" onClick={close}>Done</Btn>
        </> : null;

  return (
    <Dialog open={open} onClose={close} title="Import leads" wide footer={footer}>
      <div className="space-y-4">
        {step === 'pick' && (
          <>
            <label htmlFor="crm-import-file"
              className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-sm border-2 border-dashed border-slate-300 bg-sunken px-6 py-10 text-center hover:border-blue-600 focus-within:border-blue-600"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); void pick(e.dataTransfer.files[0]); }}>
              <Upload size={24} className="text-blue-600" aria-hidden />
              <span className="text-sm font-medium text-slate-900">Choose an Excel or CSV file</span>
              <span className="text-xs text-slate-500">Or drop it here. First row: column names. Up to {MAX_IMPORT_ROWS.toLocaleString('en-IN')} rows.</span>
              <input ref={fileRef} id="crm-import-file" name="file" type="file" className="sr-only"
                accept=".xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv"
                onChange={(e) => void pick(e.target.files?.[0])} />
            </label>
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-600">
              <p>{kind === 'agent'
                ? 'Numbers already in your leads and shops that already use Sellar are skipped. Other partners may have the same shops. You can add 50 new leads a day.'
                : "Rows become Sellar's leads with the source Import. Numbers already in the CRM are skipped."}</p>
              <Btn size="sm" kind="ghost" onClick={downloadTemplate}><FileSpreadsheet size={14} aria-hidden />Download template</Btn>
            </div>
            {kind === 'admin' && (
              <div className="flex flex-wrap items-start gap-3 rounded-sm border border-line bg-white p-3">
                <Globe size={18} className="mt-0.5 shrink-0 text-blue-600" aria-hidden />
                <div className="min-w-0 flex-1 text-sm">
                  <p className="font-medium text-slate-900">Website queries and app sign-ups</p>
                  <p className="text-slate-600">New ones come in by themselves. Bring in the ones from before the CRM, and mark shops that already pay as Paid. Running it again adds nothing twice.</p>
                  <p className="mt-1 text-slate-700" aria-live="polite">
                    {sync.state === 'running' && 'Bringing them in. This can take a few minutes…'}
                    {sync.state === 'error' && <span className="text-red-700">{sync.text}</span>}
                    {sync.state === 'idle' && sync.counts && syncSummary(sync.counts)}
                  </p>
                </div>
                <Btn size="sm" onClick={runSync} disabled={sync.state === 'running'}>
                  {sync.state === 'running' ? 'Bringing in…' : sync.counts ? 'Run again' : 'Bring them in'}
                </Btn>
              </div>
            )}
          </>
        )}

        {step === 'map' && sheet && (
          <>
            <p className="text-sm text-slate-700">
              <span className="font-medium text-slate-900">{sheet.fileName}</span>: {sheet.rows.length.toLocaleString('en-IN')} {sheet.rows.length === 1 ? 'row' : 'rows'}.
              {' '}Check which column goes where. Columns you leave out are not imported.
            </p>
            <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
              {IMPORT_FIELDS.map((f) => (
                <div key={f.key}>
                  <label htmlFor={`imp-${f.key}`} className={labelCls}>
                    {f.label}{f.key === 'phone' && <span className="text-red-700"> *</span>}
                  </label>
                  <select id={`imp-${f.key}`} name={f.key} value={mapping[f.key] || ''}
                    onChange={(e) => setMapping((m) => ({ ...m, [f.key]: e.target.value || undefined }))}
                    className={cx('h-10 w-full rounded-sm border bg-white px-2 text-sm text-slate-900 outline-none focus-visible:border-blue-600',
                      mapping[f.key] ? 'border-slate-300' : 'border-dashed border-slate-300 text-slate-500')}>
                    <option value="">Not in this file</option>
                    {sheet.headers.map((h) => <option key={h} value={h}>{h}</option>)}
                  </select>
                </div>
              ))}
            </div>
            {mapErr && <p className="text-sm text-amber-800">{mapErr}</p>}
          </>
        )}

        {running && (
          <div className="py-8" aria-live="polite">
            <p className="mb-2 text-sm font-medium text-slate-900">
              {step === 'checking' ? 'Checking rows…' : 'Importing…'}{' '}
              <span className="tabular-nums text-slate-500">{progress.done} of {progress.total}</span>
            </p>
            <div className="h-2 overflow-hidden rounded-sm bg-sunken" role="progressbar" aria-label={step === 'checking' ? 'Checking rows' : 'Importing'}
              aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
              {/* Until the first batch is back, a pulsing sliver shows it's working. */}
              <div className={cx('h-full bg-blue-600 transition-[width] duration-500 motion-reduce:transition-none', progress.done < progress.total && 'animate-pulse motion-reduce:animate-none')}
                style={{ width: `${Math.max(progress.total ? (progress.done / progress.total) * 100 : 0, 3)}%` }} />
            </div>
            <p className="mt-2 text-xs tabular-nums text-slate-500">
              {step === 'importing' && progress.added > 0 && `${progress.added} added so far. `}
              {etaText(progress)}Keep this open until it finishes.
            </p>
          </div>
        )}

        {(step === 'review' || step === 'done') && (
          <>
            <div className="flex flex-wrap gap-2" aria-live="polite">
              {(step === 'done' ? (['added', 'duplicate', 'repeated', 'invalid', 'over_cap'] as const) : (['ready', 'duplicate', 'repeated', 'invalid', 'over_cap'] as const))
                .filter((s) => counts[s] || s === 'ready' || s === 'added')
                .map((s) => (
                  <span key={s} className={cx('inline-flex h-7 items-center gap-1.5 rounded-sm px-2 text-xs font-medium tabular-nums', STATUS[s].cls)}>
                    {STATUS[s].label} {counts[s]}
                  </span>
                ))}
            </div>
            {capNote && step === 'review' && <p className="text-sm text-slate-600">{capNote}</p>}
            <div className="flex items-center justify-between gap-2">
              <Segmented label="Show" value={show} onChange={setShow}
                options={[{ key: 'all', label: `All rows ${lines.length}` }, { key: 'skip', label: `Skipped ${lines.length - counts.ready - counts.added}` }]} />
            </div>
            <div className="max-h-[45dvh] overflow-auto rounded-sm border border-line">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-sunken text-left text-xs font-semibold text-slate-600">
                  <tr><th className="w-14 px-3 py-2">Row</th><th className="px-3 py-2">Lead</th><th className="px-3 py-2">Result</th></tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {shownLines.slice(0, 500).map((l) => (
                    <tr key={l.row}>
                      <td className="px-3 py-2 tabular-nums text-slate-500">{l.row}</td>
                      <td className="max-w-0 px-3 py-2">
                        <span className="block truncate font-medium text-slate-900">{String(l.data.businessName || l.data.name || '') || <span className="font-normal text-slate-500">No name</span>}</span>
                        <span className="block truncate text-xs tabular-nums text-slate-500">{phoneDisplay(normalizeIndianPhone(l.data.phone as string) || '') || String(l.data.phone || '') || 'No number'}</span>
                      </td>
                      <td className="px-3 py-2">
                        <span className={cx('mr-2 inline-flex h-6 items-center gap-1 rounded-sm px-1.5 text-xs font-medium', STATUS[l.status].cls)}>
                          {l.status === 'added' || l.status === 'ready' ? <CheckCircle2 size={12} aria-hidden /> : <AlertTriangle size={12} aria-hidden />}
                          {STATUS[l.status].label}
                        </span>
                        {l.status !== 'ready' && l.status !== 'added' && <span className="text-xs text-slate-600">{l.message}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {shownLines.length > 500 && <p className="border-t border-line px-3 py-2 text-xs text-slate-500">Showing the first 500 rows. Download the skipped rows to see them all.</p>}
              {!shownLines.length && <p className="px-3 py-6 text-center text-sm text-slate-500">Nothing skipped.</p>}
            </div>
            {step === 'review' && skipped.length > 0 && (
              <button type="button" onClick={downloadSkipped} className="text-sm font-medium text-blue-700 hover:underline">
                Download the {skipped.length} skipped {skipped.length === 1 ? 'row' : 'rows'} to fix them
              </button>
            )}
          </>
        )}

        {err && <p role="alert" className="text-sm text-red-700">{err}</p>}
      </div>
    </Dialog>
  );
}
