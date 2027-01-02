// Labels, colours and derived values for CRM screens. Pure, unit tested.
import type { ActivityType, BoardStage, Lead, MetAt, Outcome, Plan, Source, Stage, Temperature } from './types';

export const DAY_MS = 86_400_000;

/**
 * Stage colours, used for chips, table rows, board columns and charts, so a stage looks the same everywhere.
 * `color` (dot, stripe, chart bar) is a validated set: neighbouring stages stay apart for colour-blind
 * readers too. A text label always sits beside it. `tint` fills whole table rows and cards; `strong` fills
 * the stage cell and chips.
 */
export const STAGE_META: Record<BoardStage, { label: string; color: string; tint: string; strong: string; system?: boolean }> = {
  new: { label: 'New', color: '#5a9cf0', tint: '#e6f0fd', strong: '#cfe2fb' },
  contacted: { label: 'Contacted', color: '#2346c8', tint: '#e3e9fa', strong: '#c9d4f5' },
  interested: { label: 'Interested', color: '#a855f7', tint: '#f2e8fd', strong: '#e4cffb' },
  demo: { label: 'Demo', color: '#0891b2', tint: '#ddf2f7', strong: '#bde6ef' },
  ready: { label: 'Ready to pay', color: '#f59e0b', tint: '#fdf0d5', strong: '#fbdea6' },
  signed_up: { label: 'Signed up', color: '#047857', tint: '#daf0e8', strong: '#b9e2d3', system: true },
  paid: { label: 'Paid', color: '#65a30d', tint: '#e8f3da', strong: '#d3e8b6', system: true },
  not_interested: { label: 'Not interested', color: '#94a3b8', tint: '#eef1f5', strong: '#dde3ea' },
  lost: { label: 'Lost', color: '#dc2626', tint: '#fbe4e4', strong: '#f7c9c9' },
};

/** Who owns a lead: Sellar or a partner. Same two colours in tables and charts. */
export const OWNER_COLOR = { sellar: '#155dfc', agent: '#c4009a' } as const;

export const TEMP_META: Record<Temperature, { label: string; ink: string; pill: string; color: string }> = {
  hot: { label: 'Hot', ink: 'text-red-600', pill: 'bg-red-50 text-red-700', color: '#dc2626' },
  warm: { label: 'Warm', ink: 'text-amber-700', pill: 'bg-amber-50 text-amber-800', color: '#f59e0b' },
  cold: { label: 'Cold', ink: 'text-blue-600', pill: 'bg-sky-50 text-sky-800', color: '#5a9cf0' },
};

export const PLAN_META: Record<Plan, { label: string }> = {
  pos_basic: { label: 'Calci' },
  pos_pro: { label: 'POS' },
  catalogue_pro: { label: 'Catalogue' },
  enterprise: { label: 'Enterprise' },
};
export const PLAN_PRICE: Record<Plan, number> = { pos_basic: 999, pos_pro: 2999, catalogue_pro: 3999, enterprise: 4999 };

export const MET_AT_LABEL: Record<MetAt, string> = {
  walk_in: 'Walk-in', market_visit: 'Market visit', referral: 'Referral', expo: 'Expo',
  cold_call: 'Cold call', whatsapp: 'WhatsApp', other: 'Other',
};

export const SOURCE_LABEL: Record<Source, string> = {
  agent: 'Partner', sellar_signup: 'App sign-up', sellar_website: 'Website', sellar_import: 'Import',
  sellar_calling: 'Sellar calling', whatsapp_reply: 'WhatsApp reply', handover: 'Handed over',
};

export const OUTCOME_LABEL: Record<Outcome, string> = {
  interested: 'Interested', call_back: 'Call back', no_answer: 'No answer',
  busy: 'Busy', not_interested: 'Not interested', wrong_number: 'Wrong number',
};

export const ACTIVITY_LABEL: Record<ActivityType, string> = {
  call: 'Call', whatsapp: 'WhatsApp', visit: 'Visit', note: 'Note', created: 'Added', edit: 'Edited',
  stage: 'Stage', task: 'Task', assign: 'Assigned', hold: 'Hold', owner: 'Owner', system: 'Sellar',
};

export function boardStage(l: Pick<Lead, 'stage' | 'system'>): BoardStage {
  if (l.system?.paidAt) return 'paid';
  if (l.system?.signedUpAt) return 'signed_up';
  return l.stage;
}

export const isOpen = (l: Pick<Lead, 'stage' | 'system'>) =>
  !l.system?.signedUpAt && (['new', 'contacted', 'interested', 'demo', 'ready'] as Stage[]).includes(l.stage);

/** Signed up and not paid yet. There's no time limit: the shop's code keeps it with its partner for life. */
export const waitingToPay = (l: Pick<Lead, 'system'>) => !!l.system?.signedUpAt && !l.system.paidAt;

/** Days since the shop signed up, while it hasn't paid; null otherwise. */
export function daysSinceSignup(l: Pick<Lead, 'system'>, now = new Date()): number | null {
  if (!waitingToPay(l)) return null;
  return Math.max(0, Math.floor((now.getTime() - l.system!.signedUpAt!.getTime()) / DAY_MS));
}

/** "2 other partners have this lead." for a number other partners have too; '' when none. */
export const othersText = (n: number | null | undefined) =>
  !n ? '' : `${n} other ${n === 1 ? 'partner has' : 'partners have'} this lead.`;

/** Other partners with their own lead on this lead's number. */
export const othersOn = (l: Pick<Lead, 'partners'>) => Math.max(0, (l.partners || 0) - 1);

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

export type Due = 'overdue' | 'today' | 'later' | 'none';
export function dueState(l: Pick<Lead, 'followUpAt'>, now = new Date()): Due {
  if (!l.followUpAt) return 'none';
  const due = startOfDay(l.followUpAt).getTime();
  const today = startOfDay(now).getTime();
  return due < today ? 'overdue' : due === today ? 'today' : 'later';
}

export const money = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

/** ₹27,992, ₹3.9 L, ₹1.2 Cr */
export function moneyShort(n: number) {
  if (n >= 1e7) return `₹${(n / 1e7).toFixed(1)} Cr`;
  if (n >= 1e5) return `₹${(n / 1e5).toFixed(1)} L`;
  return money(n);
}

export const phoneDisplay = (p: string) => (p.length === 10 ? `${p.slice(0, 5)} ${p.slice(5)}` : p);
export const telLink = (p: string) => `tel:+91${p}`;
export const waLink = (p: string, text?: string) =>
  `https://wa.me/91${p}${text ? `?text=${encodeURIComponent(text)}` : ''}`;

const TIME = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
const DAY = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short' });
const WEEKDAY = new Intl.DateTimeFormat('en-IN', { weekday: 'short' });

export const timeOf = (d: Date) => TIME.format(d).toLowerCase();
export const dayOf = (d: Date) => DAY.format(d);

/** "Today, 4:00 pm", "Tomorrow, 11:00 am", "Wed, 11:00 am", "7 Dec" */
export function whenText(d: Date | null, now = new Date()): string {
  if (!d) return '';
  const days = Math.round((startOfDay(d).getTime() - startOfDay(now).getTime()) / DAY_MS);
  if (days === 0) return `Today, ${timeOf(d)}`;
  if (days === 1) return `Tomorrow, ${timeOf(d)}`;
  if (days === -1) return `Yesterday, ${timeOf(d)}`;
  if (days > 1 && days < 7) return `${WEEKDAY.format(d)}, ${timeOf(d)}`;
  return dayOf(d);
}

/** "just now", "12 min ago", "3 h ago", "2 days ago", "7 Dec" */
export function agoText(d: Date | null, now = new Date()): string {
  if (!d) return '';
  const m = Math.floor((now.getTime() - d.getTime()) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ago`;
  const days = Math.floor(h / 24);
  if (days < 7) return days === 1 ? 'yesterday' : `${days} days ago`;
  return dayOf(d);
}

export const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';

/** Sign-up link that carries the partner's code. */
/** The site the partner is using, so a link shared from DEV opens DEV and one from live opens live. */
const appOrigin = () => (typeof window !== 'undefined' && window.location?.origin?.startsWith('http') ? window.location.origin : 'https://app.sellar.in');
export const signupLink = (code: string) => `${appOrigin()}/signup?ref=${encodeURIComponent(code)}`;

/** Text search across the fields people type. */
export function matchesSearch(l: Lead, q: string): boolean {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  const digits = s.replace(/\D/g, '');
  if (digits.length >= 3 && l.phone10.includes(digits)) return true;
  return [l.businessName, l.name, l.city, l.gstin || '', l.owner.agentName || '', ...l.tags]
    .some((x) => x.toLowerCase().includes(s));
}
