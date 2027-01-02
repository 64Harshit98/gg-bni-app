import React, { useState } from 'react';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { app } from '../../lib/Firebase';
import { Alert, Btn, Card, CardTitle, PageHeader, PageShell, StatCard } from './superAdmin/ui';
import { invalidateAdminCache } from './superAdmin/data';

interface PageReport {
  scanned: number;
  toLite: number;
  markedPaid: number;
  alreadyDone: number;
  indexRows: number;
  toLiteSample: string[];
  /** Trial flag on, but treated as paid: a super admin extended the end date past a month (or dates are missing). */
  extendedTrials: number;
  extendedSample: string[];
  errors: string[];
  nextCursor: string | null;
}

type Totals = Omit<PageReport, 'nextCursor'>;
type Run = { kind: 'check' | 'move'; state: 'running' | 'done' | 'stopped'; totals: Totals; error?: string };

const EMPTY: Totals = { scanned: 0, toLite: 0, markedPaid: 0, alreadyDone: 0, indexRows: 0, toLiteSample: [], extendedTrials: 0, extendedSample: [], errors: [] };

const add = (t: Totals, p: PageReport): Totals => ({
  scanned: t.scanned + p.scanned,
  toLite: t.toLite + p.toLite,
  markedPaid: t.markedPaid + p.markedPaid,
  alreadyDone: t.alreadyDone + p.alreadyDone,
  indexRows: t.indexRows + p.indexRows,
  toLiteSample: [...t.toLiteSample, ...p.toLiteSample].slice(0, 50),
  extendedTrials: t.extendedTrials + (p.extendedTrials ?? 0),
  extendedSample: [...t.extendedSample, ...(p.extendedSample ?? [])].slice(0, 50),
  errors: [...t.errors, ...p.errors],
});

const num = (n: number) => n.toLocaleString('en-IN');

// Launch day: moves shops that never paid to the free plan, page by page, with
// migrateToEnterpriseLite. The check changes nothing; the move is safe to run again.
const SuperAdminFreePlan: React.FC = () => {
  const [run, setRun] = useState<Run | null>(null);
  const [checked, setChecked] = useState<Totals | null>(null);
  const [confirmText, setConfirmText] = useState('');

  const project = String(app.options.projectId || 'unknown');
  const running = run?.state === 'running';

  const start = async (kind: Run['kind']) => {
    const migrate = httpsCallable<{ dryRun: boolean; cursor?: string }, PageReport>(getFunctions(), 'migrateToEnterpriseLite', { timeout: 540_000 });
    let totals = EMPTY;
    let cursor: string | null = null;
    setRun({ kind, state: 'running', totals });
    setChecked(null); // every move needs a fresh check
    try {
      do {
        const page: PageReport = (await migrate({ dryRun: kind === 'check', ...(cursor ? { cursor } : {}) })).data;
        totals = add(totals, page);
        cursor = page.nextCursor;
        setRun({ kind, state: 'running', totals });
      } while (cursor);
      setRun({ kind, state: 'done', totals });
      if (kind === 'check') setChecked(totals);
      else setConfirmText('');
    } catch (err) {
      console.error(err);
      setRun({ kind, state: 'stopped', totals, error: (err as Error)?.message || 'Unknown error' });
    } finally {
      invalidateAdminCache();
    }
  };

  const t = run?.totals;

  return (
    <PageShell>
      <PageHeader title="Free Plan Move" subtitle="Launch day: move shops that never paid to the free plan" />

      <Card className="p-5 mb-4">
        <CardTitle title="What it does" />
        <ul className="list-disc pl-5 space-y-1 text-sm text-gray-700">
          <li><b>Trial shops that never paid</b> move to the free plan. It has no end date, and their staff logins are switched off.</li>
          <li><b>Every other shop</b> is marked as paid. When its plan ends it locks until it renews; it does not become free.</li>
          <li>A trial whose end date was extended to more than a month after sign-up counts as <b>paid</b>, because extending a plan here keeps the trial flag on.</li>
          <li>A moved shop keeps its old end date, so a wrong move can be undone.</li>
          <li>Phone numbers and GSTINs of old shops are saved, so the same shop can't sign up again for a second free account.</li>
        </ul>
        <p className="text-sm text-gray-700 mt-3">You are on the project <span className="font-mono font-semibold">{project}</span>.</p>
      </Card>

      <Card className="p-5 mb-4">
        <CardTitle title="1. Check first" sub="Counts the shops. Nothing is changed." />
        <Btn variant="primary" disabled={running} onClick={() => start('check')}>
          {running && run?.kind === 'check' ? `Checking… ${num(run.totals.scanned)} shops` : 'Check shops'}
        </Btn>
      </Card>

      <Card className="p-5 mb-4">
        <CardTitle title="2. Move the shops" sub={checked ? `${num(checked.toLite)} shops will move to the free plan.` : 'Run the check first.'} />
        <label htmlFor="move-confirm" className="block text-sm text-gray-700 mb-1">Type <b>MOVE</b> to confirm</label>
        <div className="flex flex-wrap gap-2">
          <input
            id="move-confirm"
            value={confirmText}
            onChange={e => setConfirmText(e.target.value)}
            disabled={!checked || running}
            autoComplete="off"
            className="w-40 text-sm bg-white border border-gray-300 rounded-lg px-3 py-2 outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-50"
          />
          <Btn variant="danger" disabled={!checked || running || confirmText.trim().toUpperCase() !== 'MOVE'} onClick={() => start('move')}>
            {running && run?.kind === 'move' ? `Moving… ${num(run.totals.scanned)} shops` : 'Move shops now'}
          </Btn>
        </div>
      </Card>

      {run && t && (
        <div aria-live="polite">
          {run.state === 'stopped' && (
            <Alert tone="red">
              <b>Stopped after {num(t.scanned)} shops.</b> {run.error}. {run.kind === 'move' ? 'Shops already moved are fine. Run the check again, then move the rest.' : 'Try again.'}
            </Alert>
          )}
          {t.errors.length > 0 && (
            <Alert tone="amber">
              <b>{num(t.errors.length)} shops had a problem and were skipped.</b>
              <ul className="mt-1 font-mono text-xs space-y-0.5">{t.errors.slice(0, 20).map(e => <li key={e}>{e}</li>)}</ul>
            </Alert>
          )}

          <h2 className="text-lg font-medium text-gray-900 mb-3">
            {run.kind === 'check' ? 'Check result' : 'Move result'}{run.state === 'running' ? ' (still running)' : ''}
          </h2>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
            <StatCard dot="bg-gray-500" label="Shops read" value={num(t.scanned)} />
            <StatCard dot="bg-emerald-600" label={run.kind === 'check' ? 'Will move to free' : 'Moved to free'} value={num(t.toLite)} />
            <StatCard dot="bg-blue-600" label={run.kind === 'check' ? 'Will be marked paid' : 'Marked paid'} value={num(t.markedPaid)} />
            <StatCard dot="bg-gray-400" label="Already done" value={num(t.alreadyDone)} />
          </div>

          {t.extendedSample.length > 0 && (
            <Card className="p-5 mb-4">
              <CardTitle
                title={`${num(t.extendedTrials)} trial shops counted as paid`}
                sub="Their end date was extended to more than a month after sign-up, so they stay on their plan. Change the plan of any that never paid by hand."
              />
              <ul className="text-sm text-gray-700 columns-1 sm:columns-2 gap-6">{t.extendedSample.map(s => <li key={s} className="break-words">{s}</li>)}</ul>
            </Card>
          )}

          {t.toLiteSample.length > 0 && (
            <Card className="p-5">
              <CardTitle title="Some of the shops moving to free" sub="Look for any shop here that has paid you." />
              <ul className="text-sm text-gray-700 columns-1 sm:columns-2 gap-6">{t.toLiteSample.map(s => <li key={s} className="break-words">{s}</li>)}</ul>
            </Card>
          )}
        </div>
      )}
    </PageShell>
  );
};

export default SuperAdminFreePlan;
