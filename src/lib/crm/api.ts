// Calls to the crm* Cloud Functions. Every write to leads goes through here.
import { getFunctions, httpsCallable } from 'firebase/functions';
import { app } from '../Firebase';
import type { CheckResult, Outcome, ReleasedLead, Stage, ViewerKind } from './types';

const fns = () => getFunctions(app);

export class CrmCallError extends Error {
  constructor(public code: string, message: string, public field?: string, public check?: CheckResult) {
    super(message);
  }
}

async function call<T>(name: string, data: object = {}, timeout = 30_000): Promise<T> {
  try {
    const res = await httpsCallable(fns(), name, { timeout })(data);
    return res.data as T;
  } catch (e: unknown) {
    const err = e as { code?: string; message?: string; details?: { field?: string; check?: CheckResult } };
    const code = (err.code || 'internal').replace(/^functions\//, '');
    const msg = code === 'unavailable' || code === 'deadline-exceeded'
      ? "Couldn't reach Sellar. Check your internet and try again."
      : err.message || 'Something went wrong. Try again.';
    throw new CrmCallError(code, msg, err.details?.field, err.details?.check);
  }
}

export interface NewLeadInput {
  phone: string; gstin?: string; name?: string; businessName: string; email?: string;
  city?: string; pincode?: string; metAt?: string | null; temperature?: string;
  interestPlan?: string | null; expectedValue?: number | null; tags?: string[];
  note?: string; followUpAt?: string | null; nextStep?: string;
}

export type ImportStatus = 'ready' | 'added' | 'duplicate' | 'invalid' | 'repeated' | 'over_cap';
export interface ImportRowResult { row: number; status: ImportStatus; message: string; field?: string; leadId?: string }
export interface ImportResponse { results: ImportRowResult[]; dailyCap: number; capLeft: number | null }
/** Rows per call; must not exceed IMPORT_MAX_ROWS in functions/src/crm/service.ts. */
export const IMPORT_CHUNK = { check: 100, add: 10, parallel: 3 };

export interface SyncCounts { added: number; updated: number; skipped: number }
export type SyncSource = 'website' | 'signup' | 'paid';

export const crmApi = {
  whoAmI: () => call<{ uid: string; name: string; kind: ViewerKind }>('crmWhoAmI'),
  checkNumber: (input: { phone?: string; gstin?: string }) => call<CheckResult>('crmCheckNumber', input),
  /** dryRun checks rows without adding them (the preview). */
  importLeads: (rows: Record<string, unknown>[], opts: { dryRun: boolean; fileName?: string }) =>
    call<ImportResponse>('crmImportLeads', { rows, ...opts }, 300_000),
  /** Brings in website enquiries and app sign-ups from before the CRM (admins; safe to repeat). */
  syncSources: () => call<Record<SyncSource, SyncCounts>>('crmSyncSources', {}, 540_000),
  createLead: (input: NewLeadInput) =>
    call<{ leadId: string; holdUntil: string | null; addedToday: number | null; dailyCap: number }>('crmCreateLead', input),
  updateLead: (leadId: string, patch: Record<string, unknown>) => call<{ changed: boolean }>('crmUpdateLead', { leadId, ...patch }),
  setStage: (leadId: string, stage: Stage, lostReason?: string) =>
    call<{ changed: boolean }>('crmUpdateLead', { leadId, stage, ...(lostReason ? { lostReason } : {}) }),
  logActivity: (input: {
    leadId: string; type: 'call' | 'whatsapp' | 'visit' | 'note'; outcome?: Outcome | null; text?: string;
    stage?: Stage; next?: { title: string; dueAt: string } | null;
  }) => call<{ ok: true }>('crmLogActivity', input),
  saveTask: (input: { leadId: string; taskId?: string; title?: string; dueAt?: string; done?: boolean; remove?: boolean }) =>
    call<{ ok: true }>('crmSaveTask', input),
  releaseLead: (leadId: string, reason: string) => call<{ ok: true }>('crmReleaseLead', { leadId, reason }),
  assignLeads: (leadIds: string[], assigneeUid: string | null) =>
    call<{ updated: number; skipped: number }>('crmAssignLeads', { leadIds, assigneeUid }),
  /** Gives Sellar's open leads to a partner with a fresh hold; partners' leads and signed-up shops are skipped. */
  giveToPartner: (leadIds: string[], partnerUid: string) =>
    call<{ updated: number; skipped: number }>('crmAssignLeads', { leadIds, partnerUid }),
  changeOwner: (leadId: string, to: string, reason: string) => call<{ ok: true }>('crmChangeOwner', { leadId, to, reason }),
  myReleased: () => call<{ leads: ReleasedLead[] }>('crmMyReleased'),
  /** Adds or changes a team member; password makes a login when the email has none yet. */
  setStaff: (email: string, role: 'admin' | 'caller' | null, name?: string, password?: string) =>
    call<{ uid: string; name: string; role: string | null; active: boolean; created: boolean }>('crmSetStaff', { email, role, name, password }),
};
