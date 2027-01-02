// Client view of the Sellar Saathi CRM. Mirrors functions/src/crm/types.ts,
// with Firestore Timestamps turned into Dates by toLead().

export const STAGES = ['new', 'contacted', 'interested', 'demo', 'ready', 'not_interested', 'lost'] as const;
export type Stage = (typeof STAGES)[number];
export const OPEN_STAGES: readonly Stage[] = ['new', 'contacted', 'interested', 'demo', 'ready'];
/** What the board and table show: the sales stage, or Sellar's signed up / paid. */
export type BoardStage = Stage | 'signed_up' | 'paid';
export const BOARD_STAGES: readonly BoardStage[] = ['new', 'contacted', 'interested', 'demo', 'ready', 'signed_up', 'paid'];

export const TEMPERATURES = ['hot', 'warm', 'cold'] as const;
export type Temperature = (typeof TEMPERATURES)[number];

export const PLANS = ['pos_basic', 'pos_pro', 'catalogue_pro', 'enterprise'] as const;
export type Plan = (typeof PLANS)[number];

export const MET_AT = ['walk_in', 'market_visit', 'referral', 'expo', 'cold_call', 'whatsapp', 'other'] as const;
export type MetAt = (typeof MET_AT)[number];

export const OUTCOMES = ['interested', 'call_back', 'no_answer', 'busy', 'not_interested', 'wrong_number'] as const;
export type Outcome = (typeof OUTCOMES)[number];

export type Source =
  | 'agent' | 'sellar_signup' | 'sellar_website' | 'sellar_import'
  | 'sellar_calling' | 'whatsapp_reply' | 'handover';

export type ActivityType =
  | 'call' | 'whatsapp' | 'visit' | 'note'
  | 'created' | 'edit' | 'stage' | 'task' | 'assign' | 'hold' | 'owner' | 'system';

export type ViewerKind = 'admin' | 'caller' | 'agent';
export interface Person { uid: string; name: string; role: ViewerKind }

export interface Lead {
  id: string;
  phone10: string;
  gstin: string | null;
  name: string;
  businessName: string;
  email: string | null;
  city: string;
  pincode: string | null;
  category: string | null;
  source: Source;
  sourceDetail: string | null;
  metAt: MetAt | null;
  arrivedAt: Date | null;
  owner: { type: 'agent' | 'sellar'; agentId: string | null; agentName: string | null };
  /** Legacy: leads from before Dec 2026 had a 15-day hold. New leads have none (any partner can add any number). */
  hold: {
    agentId: string; agentName: string; startedAt: Date | null; until: Date | null;
    status: 'active' | 'signed_up' | 'lapsed' | 'released';
    endedAt: Date | null; endReason: string | null;
  } | null;
  assignedTo: Person | null;
  /** Sellar gave this lead to the partner; worked turns true at their first call, message, visit or note. */
  given: { at: Date | null; byName: string; worked: boolean } | null;
  /** The partner sent this lead to Sellar ("Send to Sellar"): a reward if it pays within 12 months. */
  sentToSellar?: { agentId: string; agentName: string; at: Date | null } | null;
  /** Partners with their own lead on this number, this one included (0 or missing: just this one). */
  partners?: number;
  stage: Stage;
  temperature: Temperature;
  interestPlan: Plan | null;
  expectedValue: number;
  tags: string[];
  followUpAt: Date | null;
  nextStep: string | null;
  openTasks: number;
  lastActivityAt: Date | null;
  lastActivityType: ActivityType | null;
  firstResponseAt: Date | null;
  lostReason: string | null;
  system: {
    /** reservationUntil: legacy, always null for new sign-ups. */
    companyId: string | null; signedUpAt: Date | null; reservationUntil: Date | null;
    paidAt: Date | null; plan: string | null;
  } | null;
  createdBy: Person | null;
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface Activity {
  id: string;
  type: ActivityType;
  outcome: Outcome | null;
  text: string;
  at: Date | null;
  by: Person | null;
}

export interface Task {
  id: string;
  title: string;
  dueAt: Date | null;
  done: boolean;
  doneAt: Date | null;
}

export type CheckStatus =
  | 'free' | 'invalid' | 'yours' | 'sellar' | 'other_partner' | 'signed_up' | 'paid';

export interface CheckResult {
  status: CheckStatus;
  message: string;
  leadId?: string;
  ownerName?: string | null;
  /** How many other partners have this number as a lead. */
  others?: number;
  source?: Source;
  arrivedAt?: string | null;
}

export interface ReleasedLead {
  id: string; businessName: string; name: string; phone10: string; city: string;
  /** status "sent": the partner sent it to Sellar (shown grey); "lapsed" / "released": legacy holds. */
  endedAt: string | null; status: string; reason: string | null;
  signedUp?: boolean; paid?: boolean;
}

export interface StaffMember { uid: string; name: string; email: string; role: 'admin' | 'caller'; active: boolean }
