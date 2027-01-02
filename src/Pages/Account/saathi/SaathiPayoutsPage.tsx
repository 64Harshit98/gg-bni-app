// Super admin: Friday payouts. Build the batch (bank CSV), then mark each payout paid
// with its UTR, send one back, or mark a paid payout's GST as not claimable.
import { useMemo, useState } from 'react';
import { Download, ExternalLink, FileSpreadsheet, Wallet } from 'lucide-react';
import { money } from '../../../lib/crm/format';
import { fileUrl, useAllPayouts } from '../../../lib/saathi/admin';
import { buildBatch, markGstNotClaimable, markPayoutPaid, rejectPayout, type BatchRow } from '../../../lib/saathi/api';
import { methodText, type PayoutRec, type PayoutStatus } from '../../../lib/saathi/money';
import { downloadCsv } from '../superAdmin/data';
import { Btn, ConfirmDialog, Dialog, EmptyState, ErrorState, Segmented, SkeletonRows, cx, inputCls, labelCls, useToast } from '../../Crm/ui';
import { PageHead, PayoutChip, SuperOnly, day, tdCls, thCls } from './parts';

type Filter = 'open' | PayoutStatus | 'all';

export default function SaathiPayoutsPage() {
  return <SuperOnly><Payouts /></SuperOnly>;
}

const batchCsv = (batchId: string, rows: BatchRow[]) => downloadCsv(
  `sellar-saathi-payouts-${batchId}.csv`,
  ['Payout ID', 'Partner', 'Account holder', 'Method', 'UPI ID', 'Account number', 'IFSC', 'Earnings', 'GST', 'TDS', 'Amount to send'],
  rows.map((r) => [r.payoutId, r.partner, r.holder, r.method.toUpperCase(), r.upiId, r.account, r.ifsc, r.gross, r.gst, r.tds, r.net]),
);

function Payouts() {
  const payouts = useAllPayouts();
  const [filter, setFilter] = useState<Filter>('open');
  const [busy, setBusy] = useState(false);
  const [paying, setPaying] = useState<PayoutRec | null>(null);
  const [rejecting, setRejecting] = useState<PayoutRec | null>(null);
  const [gstOff, setGstOff] = useState<PayoutRec | null>(null);
  const toast = useToast();

  const counts = useMemo(() => {
    const c: Record<string, number> = { open: 0, all: payouts.data.length };
    for (const p of payouts.data) {
      c[p.status] = (c[p.status] || 0) + 1;
      if (p.status === 'requested' || p.status === 'in_batch' || p.status === 'awaiting_invoice') c.open++;
    }
    return c;
  }, [payouts.data]);
  const list = useMemo(() => payouts.data.filter((p) => filter === 'all'
    || (filter === 'open' ? ['requested', 'in_batch', 'awaiting_invoice'].includes(p.status) : p.status === filter)), [payouts.data, filter]);
  const readyTotal = payouts.data.filter((p) => p.status === 'requested').reduce((s, p) => s + p.net, 0);
  const batches = useMemo(() => {
    const m = new Map<string, PayoutRec[]>();
    for (const p of payouts.data) if (p.batchId && p.status === 'in_batch') m.set(p.batchId, [...(m.get(p.batchId) || []), p]);
    return [...m.entries()];
  }, [payouts.data]);

  const build = async () => {
    setBusy(true);
    try {
      const r = await buildBatch();
      if (!r.batchId) toast.show('No payouts are ready. Ones waiting for a GST invoice join once it is uploaded.');
      else { batchCsv(r.batchId, r.rows); toast.show(`Batch ${r.batchId}: ${r.rows.length} payouts, ${money(r.total)}. CSV downloaded.`); }
    } catch (e) { toast.show((e as Error).message, 'err'); }
    setBusy(false);
  };
  const redownload = (batchId: string, ps: PayoutRec[]) => batchCsv(batchId, ps.map((p) => ({
    payoutId: p.id, partner: p.agentName, holder: p.method.holder, method: p.method.type, upiId: p.method.upiId || '',
    account: p.method.account || '', ifsc: p.method.ifsc || '', gross: p.gross, gst: p.gst, tds: p.tds, net: p.net,
  })));
  const openInvoice = async (path: string) => {
    try { window.open(await fileUrl(path), '_blank', 'noopener,noreferrer'); } catch (e) { toast.show("Couldn't open the invoice: " + (e as Error).message, 'err'); }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-4 p-4 md:p-8">
      <PageHead title="Saathi payouts" note="Every Friday: build the batch, pay from the bank with the CSV, then enter each UTR. Partners over ₹1 lakh are added automatically.">
        <Btn kind="primary" disabled={busy || !counts.requested} onClick={build}>
          <FileSpreadsheet size={16} aria-hidden />{busy ? 'Building…' : `Build batch${counts.requested ? ` (${counts.requested}, ${money(readyTotal)})` : ''}`}
        </Btn>
      </PageHead>

      {batches.length > 0 && (
        <section aria-label="Batches being paid" className="flex flex-wrap gap-2">
          {batches.map(([id, ps]) => (
            <div key={id} className="flex items-center gap-2 rounded-sm border border-line bg-white px-3 py-2 text-sm shadow-card">
              <span className="font-mono text-xs">{id}</span>
              <span className="text-slate-600">{ps.length} left to mark paid, {money(ps.reduce((s, p) => s + p.net, 0))}</span>
              <Btn size="sm" onClick={() => redownload(id, ps)}><Download size={13} aria-hidden />CSV</Btn>
            </div>
          ))}
        </section>
      )}

      <div className="max-w-full overflow-x-auto">
        <Segmented label="Show" value={filter} onChange={setFilter} options={[
          { key: 'open', label: `Open ${counts.open || 0}` }, { key: 'awaiting_invoice', label: `Waiting for invoice ${counts.awaiting_invoice || 0}` },
          { key: 'requested', label: `Ready ${counts.requested || 0}` }, { key: 'in_batch', label: `In a batch ${counts.in_batch || 0}` },
          { key: 'paid', label: `Paid ${counts.paid || 0}` }, { key: 'rejected', label: `Sent back ${counts.rejected || 0}` }, { key: 'all', label: 'All' },
        ]} />
      </div>

      {payouts.error ? <ErrorState text={payouts.error} /> : payouts.loading ? <SkeletonRows rows={6} /> : (
        <section aria-label="Payouts" className="overflow-hidden rounded-sm border border-line bg-white shadow-card">
          {!list.length ? <EmptyState icon={Wallet} title="Nothing here" body="Payouts show here when partners withdraw." /> : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1000px] text-sm">
                <thead className="bg-sunken">
                  <tr>
                    <th scope="col" className={thCls}>Asked on</th>
                    <th scope="col" className={thCls}>Partner</th>
                    <th scope="col" className={thCls}>Send to</th>
                    <th scope="col" className={cx(thCls, 'text-right')}>Earnings</th>
                    <th scope="col" className={cx(thCls, 'text-right')}>GST</th>
                    <th scope="col" className={cx(thCls, 'text-right')}>TDS</th>
                    <th scope="col" className={cx(thCls, 'text-right')}>Send</th>
                    <th scope="col" className={thCls}>Status</th>
                    <th scope="col" className={thCls}><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {list.map((p) => (
                    <tr key={p.id}>
                      <td className={cx(tdCls, 'whitespace-nowrap tabular-nums text-slate-600')}>{day(p.requestedAt)}{p.auto && <span className="block text-xs text-slate-500">Automatic</span>}</td>
                      <td className={cx(tdCls, 'max-w-[180px] truncate font-medium text-slate-900')}>{p.agentName}</td>
                      <td className={cx(tdCls, 'max-w-[220px]')}>
                        <span className="block truncate font-mono text-xs">{methodText(p.method)}</span>
                        <span className="block truncate text-xs text-slate-500">{p.method.holder}{p.method.ifsc ? `, ${p.method.ifsc}` : ''}</span>
                      </td>
                      <td className={cx(tdCls, 'text-right tabular-nums')}>{money(p.gross)}</td>
                      <td className={cx(tdCls, 'text-right tabular-nums text-slate-600')}>{p.gst ? money(p.gst) : ''}</td>
                      <td className={cx(tdCls, 'text-right tabular-nums text-slate-600')}>{p.tds ? money(p.tds) : ''}</td>
                      <td className={cx(tdCls, 'text-right font-semibold tabular-nums')}>{money(p.net)}</td>
                      <td className={tdCls}>
                        <PayoutChip s={p.status} />
                        {p.utr && <span className="block font-mono text-xs text-slate-500">{p.utr}</span>}
                        {!p.gstClaimable && <span className="block text-xs text-red-700">GST not claimable</span>}
                      </td>
                      <td className={cx(tdCls, 'whitespace-nowrap')}>
                        <div className="flex justify-end gap-1.5">
                          {p.invoiceFile && <Btn size="sm" onClick={() => openInvoice(p.invoiceFile!)}><ExternalLink size={13} aria-hidden />Invoice</Btn>}
                          {(p.status === 'requested' || p.status === 'in_batch') && <Btn size="sm" kind="primary" onClick={() => setPaying(p)}>Mark paid</Btn>}
                          {['requested', 'in_batch', 'awaiting_invoice'].includes(p.status) && <Btn size="sm" kind="danger" onClick={() => setRejecting(p)}>Send back</Btn>}
                          {p.status === 'paid' && p.gst > 0 && p.gstClaimable && <Btn size="sm" onClick={() => setGstOff(p)}>GST not claimable</Btn>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <UtrDialog p={paying} onClose={() => setPaying(null)} toast={toast.show} />
      <ConfirmDialog open={!!rejecting} onClose={() => setRejecting(null)} title="Send this payout back" confirmLabel="Send back"
        body={<p>The money goes back to {rejecting?.agentName}'s available balance. They see your reason and can withdraw again.</p>}
        reasonLabel="Reason" reasonPlaceholder="Account name doesn't match PAN…"
        onConfirm={async (reason) => { await rejectPayout(rejecting!.id, reason); toast.show('Payout sent back'); }} />
      <ConfirmDialog open={!!gstOff} onClose={() => setGstOff(null)} title="GST not claimable" confirmLabel="Take GST back"
        body={<p>{gstOff ? money(gstOff.gst) : ''} comes off {gstOff?.agentName}'s next payouts, because Sellar couldn't claim the GST on this one (no invoice, or not filed).</p>}
        onConfirm={async () => { await markGstNotClaimable(gstOff!.id); toast.show('GST will come off the next payout'); }} />
      {toast.node}
    </div>
  );
}

function UtrDialog({ p, onClose, toast }: { p: PayoutRec | null; onClose: () => void; toast: (t: string, tone?: 'ok' | 'err') => void }) {
  const [utr, setUtr] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const save = async () => {
    if (utr.trim().length < 6) { setErr('Enter the UTR or reference number from the bank.'); return; }
    setBusy(true); setErr('');
    try { await markPayoutPaid(p!.id, utr.trim()); toast('Marked paid'); setUtr(''); onClose(); } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  };
  return (
    <Dialog open={!!p} onClose={onClose} title="Mark payout paid" footer={<>
      <Btn onClick={onClose}>Cancel</Btn>
      <Btn kind="primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Mark paid'}</Btn>
    </>}>
      <div className="space-y-3 text-sm text-slate-700">
        <p>{p?.agentName}: <b className="tabular-nums">{p ? money(p.net) : ''}</b> to <span className="font-mono">{p ? methodText(p.method) : ''}</span>.</p>
        <div>
          <label htmlFor="utr" className={labelCls}>UTR or bank reference</label>
          <input id="utr" name="utr" autoComplete="off" spellCheck={false} autoCapitalize="characters" className={cx(inputCls, 'font-mono uppercase')}
            value={utr} onChange={(e) => setUtr(e.target.value)} placeholder="HDFCR52026121512345…" autoFocus
            onKeyDown={(e) => { if (e.key === 'Enter') void save(); }} />
        </div>
        {err && <p role="alert" className="text-sm text-red-700">{err}</p>}
      </div>
    </Dialog>
  );
}
