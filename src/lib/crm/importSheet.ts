// Spreadsheet → lead rows for the CRM import. Pure, so it is tested without a browser.
// Columns are matched by header name; values are tidied here and checked again on the server.
import { MET_AT_LABEL, PLAN_META } from './format';
import { MET_AT, PLANS, type MetAt, type Plan } from './types';

export type ImportField =
  | 'phone' | 'businessName' | 'name' | 'city' | 'pincode' | 'gstin' | 'email' | 'temperature'
  | 'interestPlan' | 'expectedValue' | 'metAt' | 'tags' | 'nextStep' | 'followUpAt' | 'note';

export const IMPORT_FIELDS: { key: ImportField; label: string; aliases: string[] }[] = [
  { key: 'phone', label: 'Mobile number', aliases: ['mobile number', 'mobile', 'phone', 'phone number', 'number', 'contact', 'contact number', 'whatsapp', 'whatsapp number', 'mobile no', 'phone no'] },
  { key: 'businessName', label: 'Shop name', aliases: ['shop name', 'shop', 'business', 'business name', 'firm', 'firm name', 'company', 'store', 'store name'] },
  { key: 'name', label: "Owner's name", aliases: ["owner's name", 'owner name', 'owner', 'name', 'contact name', 'customer name', 'person'] },
  { key: 'city', label: 'City', aliases: ['city', 'town', 'district', 'location'] },
  { key: 'pincode', label: 'Pincode', aliases: ['pincode', 'pin', 'pin code', 'postal code', 'zip'] },
  { key: 'gstin', label: 'GSTIN', aliases: ['gstin', 'gst', 'gst number', 'gst no', 'gstin number'] },
  { key: 'email', label: 'Email', aliases: ['email', 'e-mail', 'mail', 'email id'] },
  { key: 'temperature', label: 'How keen', aliases: ['how keen', 'temperature', 'temp', 'keen', 'priority', 'interest level'] },
  { key: 'interestPlan', label: 'Plan', aliases: ['plan', 'plan they want', 'interested in', 'product'] },
  { key: 'expectedValue', label: 'Value', aliases: ['value', 'amount', 'deal value', 'expected value', 'value, ₹'] },
  { key: 'metAt', label: 'Where you met', aliases: ['where you met', 'met at', 'where met'] },
  { key: 'tags', label: 'Tags', aliases: ['tags', 'tag', 'labels', 'label'] },
  { key: 'nextStep', label: 'Next step', aliases: ['next step', 'next action', 'action'] },
  { key: 'followUpAt', label: 'Follow-up date', aliases: ['follow-up date', 'follow up date', 'follow up', 'follow-up', 'followup', 'due', 'due date', 'call back', 'callback'] },
  { key: 'note', label: 'Note', aliases: ['note', 'notes', 'remarks', 'remark', 'comment', 'comments'] },
];

export const MAX_IMPORT_ROWS = 2000;

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9₹']+/g, ' ').trim();

/** Best column for each field, by header name. Each column is used once. */
export function guessMapping(headers: string[]): Partial<Record<ImportField, string>> {
  const out: Partial<Record<ImportField, string>> = {};
  const used = new Set<string>();
  const norm = headers.map((h) => ({ h, n: squash(h) }));
  // Exact alias first, then "header contains alias", so "Owner name" doesn't grab "Name" from shop.
  for (const pass of ['exact', 'contains'] as const) {
    for (const f of IMPORT_FIELDS) {
      if (out[f.key]) continue;
      const hit = norm.find(({ h, n }) => !used.has(h) && f.aliases.some((a) => {
        const an = squash(a);
        return pass === 'exact' ? n === an : an.length > 3 && n.includes(an);
      }));
      if (hit) { out[f.key] = hit.h; used.add(hit.h); }
    }
  }
  return out;
}

const PLAN_WORDS: Record<string, Plan> = { calci: 'pos_basic', calculator: 'pos_basic', basic: 'pos_basic', pos: 'pos_pro', billing: 'pos_pro', catalogue: 'catalogue_pro', catalog: 'catalogue_pro', enterprise: 'enterprise' };
const asPlan = (v: string): Plan | undefined => {
  const n = squash(v);
  if (!n) return undefined;
  return (PLANS as readonly string[]).includes(v.trim()) ? (v.trim() as Plan)
    : PLANS.find((p) => squash(PLAN_META[p].label) === n) ?? PLAN_WORDS[n.split(' ')[0]];
};
const asMetAt = (v: string): MetAt | undefined => {
  const n = squash(v);
  return MET_AT.find((m) => m === v.trim() || squash(MET_AT_LABEL[m]) === n);
};

/**
 * "15/12/2026", "15-12-2026 4:30 pm", "2026-12-15" or an Excel date number → ISO.
 * Days come first, as written in India. No time means 11 am.
 */
export function parseFollowUp(raw: string): string | null | 'bad' {
  const v = raw.trim();
  if (!v) return null;
  let y: number, mo: number, d: number;
  let m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](.*))?$/);
  let rest: string | undefined;
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; rest = m[4]; }
  else if ((m = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})(?:\s+(.*))?$/))) {
    d = +m[1]; mo = +m[2]; y = +m[3] < 100 ? 2000 + +m[3] : +m[3]; rest = m[4];
  } else if (/^\d{5}(\.\d+)?$/.test(v)) {
    // Excel serial date (days since 1899-12-30).
    const ms = Math.round((Number(v) - 25569) * 86400_000);
    const dt = new Date(ms);
    y = dt.getUTCFullYear(); mo = dt.getUTCMonth() + 1; d = dt.getUTCDate();
  } else return 'bad';
  let h = 11, min = 0;
  if (rest) {
    const t = rest.trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i);
    if (!t) return 'bad';
    h = +t[1]; min = t[2] ? +t[2] : 0;
    const ap = t[3]?.toLowerCase();
    if (ap === 'pm' && h < 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
    if (h > 23 || min > 59) return 'bad';
  }
  const dt = new Date(y, mo - 1, d, h, min);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return 'bad';
  return dt.toISOString();
}

export interface PreparedRow {
  /** Row number as the user sees it in the sheet (header is row 1). */
  row: number;
  data: Record<string, unknown>;
  /** Found before sending, e.g. an unreadable date. */
  problem?: string;
}

/** One sheet row → the fields crmImportLeads takes. Blank rows give null. */
export function prepareRow(raw: Record<string, unknown>, mapping: Partial<Record<ImportField, string>>, row: number): PreparedRow | null {
  const get = (f: ImportField) => {
    const col = mapping[f];
    return col ? String(raw[col] ?? '').trim() : '';
  };
  if (IMPORT_FIELDS.every((f) => !get(f.key))) return null;
  const data: Record<string, unknown> = { row, phone: get('phone') };
  const text: ImportField[] = ['businessName', 'name', 'city', 'email', 'nextStep', 'note'];
  for (const f of text) { const v = get(f); if (v) data[f] = v; }
  const pin = get('pincode').replace(/\D/g, '');
  if (pin) data.pincode = pin;
  const gst = get('gstin').replace(/\s/g, '').toUpperCase();
  if (gst) data.gstin = gst;
  const temp = squash(get('temperature'));
  if (temp.startsWith('hot') || temp === 'high') data.temperature = 'hot';
  else if (temp.startsWith('warm') || temp === 'medium') data.temperature = 'warm';
  else if (temp.startsWith('cold') || temp === 'low') data.temperature = 'cold';
  const plan = asPlan(get('interestPlan'));
  if (plan) data.interestPlan = plan;
  const met = asMetAt(get('metAt'));
  if (met) data.metAt = met;
  const value = get('expectedValue').replace(/[₹,\s]|rs\.?/gi, '');
  if (value) data.expectedValue = Number(value);
  const tags = get('tags').split(/[,;|]/).map((t) => t.trim()).filter(Boolean);
  if (tags.length) data.tags = tags;
  const due = parseFollowUp(get('followUpAt'));
  if (due === 'bad') return { row, data, problem: `Can't read the follow-up date "${get('followUpAt')}". Write it like 15/12/2026.` };
  if (due) { data.followUpAt = due; if (!data.nextStep) data.nextStep = 'Call back'; }
  if (value && !Number.isFinite(data.expectedValue as number)) return { row, data, problem: `Value "${get('expectedValue')}" isn't a number.` };
  return { row, data };
}

export const TEMPLATE_HEADERS = ['Mobile number', 'Shop name', "Owner's name", 'City', 'Pincode', 'GSTIN', 'Email', 'How keen', 'Plan', 'Value', 'Tags', 'Next step', 'Follow-up date', 'Note'];
export const TEMPLATE_EXAMPLE = ['98290 41235', 'Gupta Mobile Point', 'Mahesh Gupta', 'Jaipur', '302001', '', '', 'Hot', 'POS', '2999', 'expo, wholesale', 'Show the demo', '15/12/2026 4:30 pm', 'Met at the trade fair'];
