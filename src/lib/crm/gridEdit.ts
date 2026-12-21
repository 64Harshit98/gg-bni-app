// Editing rules for the leads grid, kept pure so they are tested without a browser:
// what each editable column sends to crmUpdateLead, how typed or pasted text is read,
// what undo has to send back, and how a pending edit shows before the server answers.
import { MET_AT_LABEL, PLAN_META, PLAN_PRICE, STAGE_META, TEMP_META } from './format';
import { MET_AT, OPEN_STAGES, PLANS, TEMPERATURES, type Lead, type Stage } from './types';

export type Patch = Record<string, unknown>;

export interface Choice { v: string; label: string; hint?: string }

export interface EditSpec {
  type: 'choice' | 'text' | 'number';
  /** The value as the editor starts with it. */
  get: (l: Lead) => string;
  /** Typed or pasted text → the patch to send, or an error to show. */
  patch: (raw: string, l: Lead) => Patch | string;
  options?: Choice[];
  /** Sent when Delete clears the cell; absent when the cell can't be empty. */
  clear?: Patch;
}

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9₹]+/g, ' ').trim();

/** "hot", "Ready", "pos ₹2,999" → the matching option value; exact label first, then prefix. */
export function pickChoice(raw: string, options: Choice[]): string | null {
  const n = squash(raw);
  if (!n) return options.some((o) => o.v === '') ? '' : null;
  const exact = options.find((o) => o.v === raw.trim() || squash(o.label) === n);
  if (exact) return exact.v;
  const prefix = options.filter((o) => o.v && squash(o.label).startsWith(n));
  if (prefix.length === 1) return prefix[0].v;
  const first = n.split(' ')[0];
  const loose = options.filter((o) => o.v && squash(o.label).split(' ')[0] === first);
  return loose.length === 1 ? loose[0].v : null;
}

const choice = (field: keyof Lead, options: Choice[], what: string, clearTo?: unknown): EditSpec => ({
  type: 'choice',
  options,
  get: (l) => String(l[field] ?? ''),
  patch: (raw) => {
    if (!raw.trim() && clearTo === undefined) return `Pick a ${what}.`;
    const v = pickChoice(raw, options);
    if (v === null) return `"${raw.trim()}" isn't a ${what}. Pick one of: ${options.filter((o) => o.v).map((o) => o.label).join(', ')}.`;
    if (v === '' && clearTo === undefined) return `Pick a ${what}.`;
    return { [field]: v === '' ? clearTo : v };
  },
  clear: clearTo === undefined ? undefined : { [field]: clearTo },
});

const text = (field: keyof Lead, opts: { required?: string; check?: (v: string) => string | null; tidy?: (v: string) => string } = {}): EditSpec => ({
  type: 'text',
  get: (l) => String(l[field] ?? ''),
  patch: (raw) => {
    const v = (opts.tidy ? opts.tidy(raw) : raw).trim().replace(/\s+/g, ' ');
    if (!v && opts.required) return opts.required;
    const bad = v && opts.check ? opts.check(v) : null;
    return bad || { [field]: v };
  },
  clear: opts.required ? undefined : { [field]: '' },
});

export const STAGE_CHOICES: Choice[] = [...OPEN_STAGES, 'not_interested' as Stage].map((s) => ({ v: s, label: STAGE_META[s].label }));

export const EDIT: Record<string, EditSpec> = {
  lead: text('businessName', { required: "Shop name can't be empty." }),
  person: text('name'),
  city: text('city'),
  pincode: text('pincode', { tidy: (v) => v.replace(/\D/g, ''), check: (v) => (/^[1-9]\d{5}$/.test(v) ? null : 'Pincode should be 6 digits.') }),
  email: text('email', { tidy: (v) => v.toLowerCase(), check: (v) => (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? null : 'Check the email address.') }),
  gstin: {
    ...text('gstin', { tidy: (v) => v.replace(/\s/g, '').toUpperCase(), check: (v) => (/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(v) ? null : 'GSTIN should look like 08ABCDE1234F1Z5.') }),
    clear: undefined,
  },
  tags: {
    type: 'text',
    get: (l) => l.tags.join(', '),
    patch: (raw) => ({ tags: raw.split(/[,;|]/).map((t) => t.trim().toLowerCase()).filter(Boolean).slice(0, 8) }),
    clear: { tags: [] },
  },
  value: {
    type: 'number',
    get: (l) => (l.expectedValue ? String(l.expectedValue) : ''),
    patch: (raw) => {
      const t = raw.replace(/[₹,\s]|rs\.?/gi, '');
      if (!t) return { expectedValue: 0 };
      const n = Number(t);
      return Number.isFinite(n) && n >= 0 && n <= 10_000_000 ? { expectedValue: Math.round(n) } : `"${raw.trim()}" isn't an amount.`;
    },
    clear: { expectedValue: 0 },
  },
  stage: choice('stage', STAGE_CHOICES, 'stage'),
  temperature: choice('temperature', TEMPERATURES.map((t) => ({ v: t, label: TEMP_META[t].label })), 'temperature'),
  plan: choice('interestPlan', [{ v: '', label: 'Not sure' }, ...PLANS.map((p) => ({ v: p, label: PLAN_META[p].label, hint: `₹${PLAN_PRICE[p].toLocaleString('en-IN')}` }))], 'plan', null),
  metAt: choice('metAt', [{ v: '', label: 'Not set' }, ...MET_AT.map((m) => ({ v: m, label: MET_AT_LABEL[m] }))], 'place', null),
};

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const norm = (k: string, v: unknown) => (v === '' && k !== 'businessName' ? null : v);

/** Drops keys that wouldn't change anything; null when nothing is left. */
export function realChanges(patch: Patch, l: Lead): Patch | null {
  const out: Patch = {};
  for (const [k, v] of Object.entries(patch)) {
    if (!same(norm(k, v), norm(k, (l as unknown as Record<string, unknown>)[k]))) out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}

/** What undo sends back. A new plan also resets the value on the server, so undo restores both. */
export function beforeOf(patch: Patch, l: Lead): Patch {
  const rec = l as unknown as Record<string, unknown>;
  const out: Patch = {};
  for (const k of Object.keys(patch)) out[k] = rec[k] ?? (k === 'tags' ? [] : k === 'expectedValue' ? 0 : null);
  if ('interestPlan' in patch && !('expectedValue' in patch)) out.expectedValue = l.expectedValue;
  return out;
}

/** The lead as it will look once the server takes the patch: what the grid shows meanwhile. */
export function applyPatch(l: Lead, patch: Patch): Lead {
  const next = { ...l, ...patch } as Lead;
  for (const k of ['name', 'city'] as const) if (k in patch && patch[k] == null) next[k] = '';
  for (const k of ['pincode', 'email', 'gstin'] as const) if (k in patch && !patch[k]) next[k] = null;
  if ('interestPlan' in patch && !('expectedValue' in patch)) next.expectedValue = patch.interestPlan ? PLAN_PRICE[patch.interestPlan as keyof typeof PLAN_PRICE] : l.expectedValue;
  return next;
}

/** Undo can't take a GSTIN back off: the server only ever adds one. */
export const undoable = (patch: Patch) => !('gstin' in patch);

/** Clipboard text → one value per row (first column of each line). */
export function pasteValues(text: string): string[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines.map((line) => line.split('\t')[0]);
}
