const axios = require("axios");
const cors = require("cors")({ origin: true });
const functions = require("firebase-functions");
const admin = require("firebase-admin");
const crypto = require("crypto");
// @google-cloud/vision and razorpay are required lazily (getVisionClient,
// getRazorpayInstance): every function in this file — getPublicStorefront
// included — runs this top level on a cold start, and only two of them use
// either library.

const PLAN_CATALOG = require("./plans.json");
const freePlan = require("./freePlan");
// Free forever plan for shops that have never paid (see src/constants/freePlan.ts).
const LITE_PACK = "enterprise_lite";
const FREE_LIMITS = { salesPerMonth: 50, ordersPerMonth: 10, items: 100, liveItems: 25 };

const SUPER_ADMIN_UIDS = [
    "6vwZ1HRqX7VSnh5KP4JW0TKeuZm2",
    "1AKioGfop8PmHhry6uXOz8Rw6qT2"
];

if (!admin.apps.length) {
    admin.initializeApp();
}
const db = admin.firestore();
// Per-company read counts for the super-admin Usage page (see usageMeter.js).
const { meter, flushUsage } = require("./usageMeter");

// IST is UTC+5:30. Cloud Functions run in UTC, so naive `Date.setHours(23,59,59,999)`
// sets end-of-day in the *server's* local time (UTC), not the end of the IST calendar
// day a user actually sees — this silently added ~5.5 hours (rounding a partial day
// up to a whole extra day in "days remaining" displays) and expired subscriptions at
// an odd early-morning IST time instead of midnight.
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
// Returns the UTC instant corresponding to 23:59:59.999 IST, `addDays` days after
// `baseDate`'s IST calendar date.
function istEndOfDay(baseDate, addDays) {
    const baseIST = new Date(baseDate.getTime() + IST_OFFSET_MS);
    const y = baseIST.getUTCFullYear();
    const m = baseIST.getUTCMonth();
    const d = baseIST.getUTCDate();
    return new Date(Date.UTC(y, m, d + addDays, 23, 59, 59, 999) - IST_OFFSET_MS);
}

// Vision API client, created on first use and reused by the instance.
let visionClient = null;
function getVisionClient() {
    if (!visionClient) {
        const vision = require('@google-cloud/vision');
        visionClient = new vision.ImageAnnotatorClient();
    }
    return visionClient;
}

// ============================================================================
//  COORDINATE-BASED INVOICE TABLE READER
// ============================================================================

// Matched against the WHOLE text of a header cell ("Sale Price", "Bill Disc.", "GST Amt"),
// never single words. A header cell that matches nothing becomes an 'OTHER' column: it still
// gets its own band, so its numbers can't leak into a neighbouring column.
// To support a new bill format, usually all you do is add a synonym here.
const HEADER_DICTIONARY = [
    ['IMAGE', /^(IMAGE|IMG|PHOTO|PIC(TURE)?)$/],
    ['OTHER', /^(BILL\s*DISC(OUNT)?|DISC(OUNT)?\s*(AMT|AMOUNT|VALUE)|(ITEM|PRODUCT|SKU)?\s*CODE)$/],
    ['SUBTOTAL', /^(SUB\s*TOTAL|TAXABLE(\s*(VALUE|AMT|AMOUNT))?)$/],
    ['SLNO', /^(S\s*N|S\s*NO|SL\s*NO|SR\s*NO|SI\s*NO|SNO|SL|SR|NO|#)$/],
    ['DESCRIPTION', /^(DESCRIPTION(\s*OF\s*(GOODS|SERVICES))?|PARTICULARS?|ITEMS?(\s*(NAME|DESCRIPTION|DETAILS))?|NAME|PRODUCTS?(\s*NAME)?|SERVICES?|GOODS)$/],
    ['HSN', /^(HSN|SAC)(\s*\/\s*(HSN|SAC))?(\s*(NO|CODE))?$/],
    ['QTY', /^(QTY|QUANTITY|QNTY)$/],
    ['UNIT', /^(UNIT|UNITS|UOM)$/],
    ['RATE', /^(RATE|PRICE|LIST\s*PRICE|SALES?\s*(PRICE|RATE)|UNIT\s*(PRICE|RATE)|SELLING\s*PRICE|(RATE|PRICE)\s*\/\s*UNIT)$/],
    ['MRP', /^MRP$/],
    ['DISCOUNT', /^(DISC(OUNT)?|DIS)\s*%?$/],
    ['TAX', /^(TAX|GST|VAT|IGST|CGST|SGST)(\s*(%|RATE|AMT|AMOUNT))?$/],
    ['AMOUNT', /^(AMOUNT|AMT|TOTAL|NET\s*(AMT|AMOUNT)|LINE\s*TOTAL|TOTAL\s*(AMT|AMOUNT))$/],
];

const SUMMARY_ROW =
    /^(SUB\s*)?TOTAL\b|^GRAND\s*TOTAL|^TAXABLE|^(LESS\s*:?\s*)?ROUND(ED)?\s*OFF|^AMOUNT\s*(IN\s*WORDS|PAYABLE|PAID)|^BALANCE|^NET\s*(PAYABLE|AMOUNT)|^RUPEES\b/i;


const GRAND_TOTAL_ANYWHERE = /\bGRAND\s*TOTAL\b|\bTOTAL\s*QTY\b/i;
const PREAMBLE_ROW =
    /^(BILLED\s*TO|SHIPPED\s*TO|GSTIN|GST\s*NO|GST\s*TYPE|INVOICE\s*NO|PLACE\s*OF\s*SUPPLY|REVERSE\s*CHARGE|DATED?|TAX\s*INVOICE|ORIGINAL\s*COPY|TEL\b|PHONE|EMAIL|MSME)\b/i;
const UNIT_WORD = /^(PCS?|NOS?|KGS?|GMS?|GRAMS?|MTRS?|METERS?|DZ|DOZEN|BAGS?|BTLS?|BOTTLES?|EA|EACH|UNITS?|ROLLS?|TABS?|STRIPS?|BOX(ES)?|PKTS?|PACKETS?|PACK|SETS?|LTRS?|LITERS?|LITRES?|L|ML|QTL|QUINTAL|TONS?|TONNES?|CTN|CARTONS?|BUNDLES?|PAIRS?|SQFT|SQM|FT)$/i;

const round2 = (n) => Math.round(n * 100) / 100;
const normHeader = (s) => s.toUpperCase().replace(/[.:,()*₹]/g, '').replace(/\s+/g, ' ').trim();
const classifyHeader = (text) => {
    // Some bills print "Item" with a wide gap ("I tem"), which OCR reads as two words.
    const t = normHeader(text).replace(/\bI TEM/g, 'ITEM');
    const hit = HEADER_DICTIONARY.find(([, re]) => re.test(t));
    return hit ? hit[0] : null;
};
// "( No Prices )" -> "(No Prices)"
const cleanName = (s) => (s || '').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').replace(/\s+/g, ' ').trim();

// A long item name routinely overflows PAST the narrow Description column on both
// sides -- left into the Image column (which also carries real product photo /
// QR-code OCR noise like "回家 回"), and right into the HSN column (otherwise a
// pure numeric code). Keeping only tokens with an actual Latin/Devanagari letter
// drops the HSN number and image/QR garbage while keeping genuine overflowed words.
const extractNameOverflow = (text) =>
    (text || '')
        .split(/\s+/)
        .filter(tok => /[A-Za-z\u0900-\u097F]/.test(tok))
        .join(' ');

// OCR l / I / | -> 1 is fixed ONLY inside number-like tokens, so "Bottle" never becomes "Bott1e".
// Same idea for O/o -> 0 ("1O0.00", "25o"), but only when the token already has a real digit,
// so the word "No" or "OO" never turns into a number.
function parseNumberToken(tok) {
    let t = String(tok || '')
        .replace(/^(Rs|INR)\.?/i, '')
        .replace(/[₹,%]/g, '')
        .replace(/\/-$/, '')        // "120/-"
        .replace(/^[(\[]|[)\]]$/g, '');
    if (/\d/.test(t) && /^[0-9lI|Oo.]+$/.test(t)) t = t.replace(/[lI|]/g, '1').replace(/[Oo]/g, '0');
    t = t.replace(/\.$/, '');       // "120." at a cell edge
    return /^\d+(\.\d+)?$/.test(t) ? parseFloat(t) : null;
}
function firstNumber(str) {
    for (const tok of String(str || '').split(/\s+/)) {
        const n = parseNumberToken(tok);
        if (n !== null) return n;
    }
    return 0;
}

// Unit comes from the Unit column, or from the Qty cell ("1 Pcs"); default PCS.
function pickUnit(unitText, qtyText) {
    const tokens = `${unitText || ''} ${qtyText || ''}`
        .split(/\s+/).map(t => t.replace(/[^A-Za-z]/g, '')).filter(Boolean);
    const known = tokens.find(t => UNIT_WORD.test(t));
    if (known) return known.toUpperCase();
    const custom = String(unitText || '').replace(/[^A-Za-z ]/g, '').trim();
    return custom ? custom.toUpperCase() : 'PCS';
}

function resolveDiscount({ quantity, rate, amount, explicit }) {
    const valid = (d) => Number.isFinite(d) && d >= 0 && d <= 95;
    if (rate > 0 && quantity > 0 && amount > 0) {
        const effective = Math.round((1 - amount / (quantity * rate)) * 1000000) / 10000; // 4 decimals
        if (valid(effective)) return effective;
    }
    return valid(explicit) ? explicit : 0;
}

// Amount is usually Qty x Rate, less a discount, sometimes plus GST. A ratio far outside
// that range means one number was misread. A misread qty (or qty that OCR missed, defaulted
// to 1) shows up as Amount / Rate being a whole number; otherwise the rate is the bad one.
const TAX_FACTORS = [1, 1.05, 1.12, 1.18, 1.28, 1.03];
// The qty is only re-derived when OCR never read one (rescued rows default to 1): if a
// printed qty exists, a dropped digit in the rate ("10" for "100") is far more likely.
function reconcileRow({ qty, rate, amount, hasDiscount, qtyMissing }) {
    if (!(qty > 0 && rate > 0 && amount > 0)) return { qty, rate };
    const ratio = amount / (qty * rate);
    if (ratio >= 0.45 && ratio <= 1.3) return { qty, rate };

    if (qtyMissing) for (const f of TAX_FACTORS) {
        const q = amount / (rate * f);
        const whole = Math.round(q);
        if (whole >= 1 && whole !== qty && Math.abs(q - whole) <= Math.max(0.01, whole * 0.005)) {
            console.warn('QTY CORRECTED:', { from: qty, to: whole, rate, amount });
            return { qty: whole, rate };
        }
    }
    if (!hasDiscount) {
        const fixed = round2(amount / qty);
        console.warn('RATE CORRECTED:', { from: rate, to: fixed, qty, amount });
        return { qty, rate: fixed };
    }
    return { qty, rate };
}

// GST % for the row when the Tax column prints a rate (not just an amount).
// Split CGST + SGST columns ("9% 9%") add up to the full rate.
const GST_SLABS = [0, 0.25, 3, 5, 12, 18, 28, 40];
const HALF_SLABS = [1.5, 2.5, 6, 9, 14, 20];
function readTaxRate(taxText, bands) {
    if (!taxText) return 0;
    const taxBands = bands.filter(b => b.key === 'TAX');
    const headerIsPct = taxBands.some(b => b.pct || /RATE|%/i.test(b.label || ''));
    const isSplit = taxBands.some(b => /CGST|SGST|UTGST/i.test(b.label || ''));
    const toks = String(taxText).split(/\s+/);
    // "18 %" (OCR splits the % sign) and "18%" both work
    let nums = [...String(taxText).matchAll(/(\d+(?:\.\d+)?)\s*%/g)].map(m => parseFloat(m[1]));
    if (!nums.length && headerIsPct) nums = toks.map(parseNumberToken).filter(n => n !== null);
    if (!nums.length) return 0;

    const halves = nums.filter(n => HALF_SLABS.includes(n));
    if (halves.length >= 2 && halves[0] === halves[1]) return halves[0] * 2;
    if (isSplit && halves.length && !nums.some(n => GST_SLABS.includes(n) && n > halves[0])) return halves[0] * 2;
    const full = nums.find(n => GST_SLABS.includes(n) && n > 0);
    return full || 0;
}

// ---- Step 1: words with real geometry, de-skewed, watermark removed ---------
function extractWords(annotations) {
    const raw = [];
    for (const a of annotations) {
        const v = a.boundingPoly && a.boundingPoly.vertices;
        if (!v || v.length < 4) continue;
        const p = v.map(pt => ({ x: pt.x || 0, y: pt.y || 0 }));
        raw.push({ text: a.description, p, angle: Math.atan2(p[1].y - p[0].y, p[1].x - p[0].x) });
    }
    if (!raw.length) return [];

    const angles = raw.map(w => w.angle).sort((a, b) => a - b);
    const tilt = angles[Math.floor(angles.length / 2)];
    const cos = Math.cos(-tilt), sin = Math.sin(-tilt);
    const rot = (pt) => ({ x: pt.x * cos - pt.y * sin, y: pt.x * sin + pt.y * cos });
    const MAX_DEVIATION = (20 * Math.PI) / 180;

    return raw
        .filter(w => Math.abs(w.angle - tilt) < MAX_DEVIATION)
        .map(w => {
            const q = w.p.map(rot);
            const xs = q.map(pt => pt.x), ys = q.map(pt => pt.y);
            const left = Math.min(...xs), right = Math.max(...xs);
            const top = Math.min(...ys), bottom = Math.max(...ys);
            return { text: w.text, left, right, top, bottom, x: (left + right) / 2, y: (top + bottom) / 2, h: bottom - top };
        });
}

// ---- Step 2: visual lines. Sorted by Y first (order-independent), tolerance scales with text size
function clusterIntoLines(words) {
    const hs = words.map(w => w.h).sort((a, b) => a - b);
    const medH = hs[Math.floor(hs.length / 2)] || 10;
    // Tighter tolerance: a single row's own words vary in Y by only a small fraction of
    // the row height, but on compact bills (small row spacing) two full rows can sit close
    // enough that a loose tolerance merges them into one line and silently drops an item.
    const tol = medH * 0.4;
    const lines = [];
    [...words].sort((a, b) => a.y - b.y).forEach(w => {
        const last = lines[lines.length - 1];
        if (last && Math.abs(last.y - w.y) <= tol) {
            last.items.push(w);
            last.y = last.items.reduce((s, i) => s + i.y, 0) / last.items.length;
        } else {
            lines.push({ y: w.y, items: [w] });
        }
    });
    lines.forEach(l => l.items.sort((a, b) => a.x - b.x));
    return { lines, medH };
}

// ---- Step 3: header row -> columns -------------------------------------------
function readHeaderCells(words, medH) {
    const sorted = [...words].sort((a, b) => a.left - b.left);
    const groups = [];
    sorted.forEach(w => {
        const g = groups[groups.length - 1];
        if (g && w.left - g.right <= medH * 0.7) {
            g.words.push(w);
            g.right = Math.max(g.right, w.right);
        } else {
            groups.push({ words: [w], left: w.left, right: w.right });
        }
    });

    const cells = [];
    groups.forEach(g => {
        g.words.sort((a, b) => (Math.abs(a.y - b.y) > medH * 0.6 ? a.y - b.y : a.x - b.x));
        const ws = g.words;
        let i = 0;
        while (i < ws.length) {
            // Try the longest run of words starting at i that is a known header
            // ("I tem Description" -> DESCRIPTION, "Total Amt" -> AMOUNT, "S.No." -> SLNO).
            let end = -1, key = null;
            for (let j = ws.length; j > i; j--) {
                const k = classifyHeader(ws.slice(i, j).map(w => w.text).join(' '));
                if (k) { end = j; key = k; break; }
            }
            if (end < 0) { end = i + 1; key = 'OTHER'; }   // unknown word gets its own band
            const span = ws.slice(i, end);
            cells.push({
                key,
                text: span.map(w => w.text).join(' '),
                left: Math.min(...span.map(w => w.left)),
                right: Math.max(...span.map(w => w.right)),
            });
            i = end;
        }
    });
    return cells.sort((a, b) => a.left - b.left);
}

const BAND_EDGE = 1e9;

function buildBands(cells, medH) {
    const cuts = [];
    for (let i = 0; i < cells.length - 1; i++) {
        const a = cells[i], b = cells[i + 1];
        const wideCol = (k) => k === 'DESCRIPTION' || k === 'IMAGE';
        if (b.key === 'DESCRIPTION') cuts.push(a.right + medH * 0.4);   // Description ka left edge = pichle column ka right edge
        else if (a.key === 'DESCRIPTION') cuts.push(b.left - medH * 0.4);
        else if (wideCol(a.key)) cuts.push(b.left - medH * 0.4);
        else if (wideCol(b.key)) cuts.push(a.right + medH * 0.4);
        else cuts.push((a.right + b.left) / 2);
    }
    return cells.map((c, i) => ({
        key: c.key,
        label: c.text,               // NEW: fallback logic ko header text chahiye
        pct: /%/.test(c.text),
        // Finite sentinels instead of +/-Infinity: these bands are returned to the
        // client as `previousBands` for continuation pages, and onCall responses
        // can't JSON-encode Infinity.
        xStart: i === 0 ? -BAND_EDGE : cuts[i - 1],
        xEnd: i === cells.length - 1 ? BAND_EDGE : cuts[i],
    }));
}
function ensureDescriptionCell(cells) {
    if (cells.some(c => c.key === 'DESCRIPTION')) return cells;
    const i = cells.findIndex(
        c => c.key === 'OTHER' && /ITEM|DESC|PARTICULAR|PRODUCT|GOODS|NAME/i.test(c.text)
    );
    if (i >= 0) cells[i] = { ...cells[i], key: 'DESCRIPTION' };
    return cells;
}
function findHeader(lines, medH) {
    const attempt = (words) => {
        const cells = readHeaderCells(words, medH);
        const keys = new Set(cells.map(c => c.key));
        const known = [...keys].filter(k => k !== 'OTHER').length;
        return keys.has('QTY') && keys.has('AMOUNT') && known >= 4 ? cells : null;
    };
    for (let i = 0; i < lines.length; i++) {
        let cells = attempt(lines[i].items);
        let endIndex = i;
        if (!cells && lines[i + 1] && lines[i + 1].y - lines[i].y <= medH * 2.5) {
            cells = attempt([...lines[i].items, ...lines[i + 1].items]);
            endIndex = i + 1;
            if (!cells && lines[i + 2] && lines[i + 2].y - lines[i].y <= medH * 4) {
                cells = attempt([...lines[i].items, ...lines[i + 1].items, ...lines[i + 2].items]);
                endIndex = i + 2;
            }
        }
        if (cells) return { bands: buildBands(ensureDescriptionCell(cells), medH), endIndex };
    }
    return null;
}

function mapWordsToBands(words, bands) {
    const perBand = bands.map(() => []);
    words.forEach(w => {
        const i = bands.findIndex(b => w.x >= b.xStart && w.x < b.xEnd);
        if (i >= 0) perBand[i].push(w.text);
    });
    const out = {};
    bands.forEach((b, i) => {
        const text = perBand[i].join(' ').trim();
        // Skip an EMPTY band instance entirely -- otherwise a header split into
        // multiple words that each independently classify to the same key (e.g.
        // "Item" and "Description" both match DESCRIPTION, since the dictionary's
        // suffix groups are optional) lets the first, empty band lock the key in
        // `out` and permanently block the later band -- the one actually sitting
        // under the real text -- from ever being written.
        if (!text) return;
        if (b.key === 'AMOUNT') out[b.key] = text; // latest AMOUNT-like column wins (e.g. "Taxable Amt" then "Total Amt")
        else if (b.key in out) out[b.key] += ' ' + text; // concatenate genuine duplicate columns (TAX, or a split DESCRIPTION header) in left-to-right order
        else out[b.key] = text;
    });
    return out;
}
// Last safety net: SLNO/Code ke baad aur HSN/Qty se pehle jo bhi letters wala text hai, wahi naam hai.
function guessNameFromLeftBands(words, bands, allowDigits = false) {
    const DATA_KEYS = ['HSN', 'QTY', 'UNIT', 'RATE', 'MRP', 'DISCOUNT', 'TAX', 'AMOUNT'];
    const firstDataIdx = bands.findIndex(b => DATA_KEYS.includes(b.key));
    if (firstDataIdx < 0) return '';
    const parts = [];
    words.forEach(w => {
        const i = bands.findIndex(b => w.x >= b.xStart && w.x < b.xEnd);
        if (i < 0 || i >= firstDataIdx) return;
        const b = bands[i];
        if (b.key === 'SLNO' || b.key === 'IMAGE') return;
        if (b.key === 'OTHER' && /CODE|SKU/i.test(b.label || '')) return;   // Code column skip
        if (allowDigits || /[A-Za-z\u0900-\u097F]/.test(w.text)) parts.push(w.text);
    });
    return parts.join(' ');
}

function guessNameAnyBand(words, bands) {
    const DATA_KEYS = ['HSN', 'QTY', 'UNIT', 'RATE', 'MRP', 'DISCOUNT', 'TAX', 'AMOUNT'];
    const firstDataIdx = bands.findIndex(b => DATA_KEYS.includes(b.key));
    if (firstDataIdx < 0) return '';
    const sl = bands.find(b => b.key === 'SLNO');
    const xMin = sl ? sl.xEnd : -Infinity;
    const xMax = bands[firstDataIdx].xStart;
    return words
        .filter(w => w.x >= xMin && w.x < xMax)
        .map(w => w.text)
        .join(' ');
}
// Item name = words of the item's own text line. Book-cover / product-photo text sitting
// in the Image column is dropped by two rules:
//  1. Height: cover text is a different size from table text.
//  2. Image-column words count only if they straddle into the Description column
//     (a real name overflowing left). Words fully inside the image are cover art.
function cleanNameWords(rowWords, bands, primaryLine, medH) {
    const idxOf = (w) => bands.findIndex(b => w.x >= b.xStart && w.x < b.xEnd);
    const numH = primaryLine.items.filter(w => /\d/.test(w.text)).map(w => w.h).sort((a, b) => a - b);
    const textH = numH.length ? numH[Math.floor(numH.length / 2)] : medH;
    const okHeight = (w) => w.h >= textH * 0.6 && w.h <= textH * 1.5;
    const imgBand = bands.find(b => b.key === 'IMAGE');

    return rowWords.filter(w => {
        if (!okHeight(w)) return false;
        const b = bands[idxOf(w)];
        if (!b) return false;
        if (b.key === 'DESCRIPTION') return /[A-Za-z\u0900-\u097F0-9]/.test(w.text);
        if (b.key === 'IMAGE') return !!imgBand && primaryLine.items.includes(w) && w.right > imgBand.xEnd;
        if (b.key === 'HSN') return primaryLine.items.includes(w) && /[A-Za-z\u0900-\u097F]/.test(w.text);
        return false;
    }).map(w => w.text).join(' ');
}
// ---- Step 4: item rows --------------------------------------------------------
function buildItems(lines, endIndex, bands, medH) {
    const serialBand = bands.some(b => b.key === 'SLNO');
    let body = lines.slice(endIndex + 1).map(line => {
        const own = mapWordsToBands(line.items, bands);
        const text = line.items.map(w => w.text).join(' ');
        const firstToken = (line.items[0] && line.items[0].text) || '';
        const startsWithSerial = /^\d{1,3}\.?$/.test(firstToken.trim());
        const hasSerial = serialBand
            && startsWithSerial
            && firstNumber(own.SLNO) > 0
            && !/\./.test((own.SLNO || '').replace(/\.$/, ''));

        const isPreamble = PREAMBLE_ROW.test(text) || PREAMBLE_ROW.test(own.DESCRIPTION || '');

        const isGrandTotal = GRAND_TOTAL_ANYWHERE.test(text);

        const summary =
            isPreamble ||
            isGrandTotal ||
            (SUMMARY_ROW.test((own.DESCRIPTION || text).trim()) && !hasSerial);
        const qty = firstNumber(own.QTY);
        const amount = firstNumber(own.AMOUNT);
        return { line, own, qty, amount, summary, primary: !summary && qty > 0 && amount > 0 };
    });

    // Safety check: if a "line" carries more than one Amount-shaped number, two real
    // table rows got merged into one line — log it loudly instead of silently losing an item.
    body.forEach(r => {
        const amountTokens = (r.own.AMOUNT || '').split(/\s+/).filter(t => /\d/.test(t));
        if (amountTokens.length > 1) {
            console.warn('SUSPECTED MERGED ROWS (two items collapsed into one line):', r.own);
        }
    });

    const firstPrimary = body.findIndex(r => r.primary);
    if (firstPrimary < 0) return [];
    const stop = body.findIndex((r, i) => i > firstPrimary && r.summary);
    if (stop >= 0) body = body.slice(0, stop);
    const primaries = body.filter(r => r.primary);

    // Har primary row apni single-line group se shuru hoti hai
    primaries.forEach(p => { p.lines = [p.line]; });

    const rescued = [];
    const wrapped = [];

    // PASS 1: jin rows me naam + amount hai (par qty OCR ne miss ki) unhe rescue karo
    body.filter(r => !r.primary && !r.summary).forEach(orphan => {
        const rowText = orphan.line.items.map(w => w.text).join(' ').trim();
        const looksLikeSummary =
            GRAND_TOTAL_ANYWHERE.test(rowText) ||
            SUMMARY_ROW.test((orphan.own.DESCRIPTION || '').trim()) ||
            SUMMARY_ROW.test(rowText) ||
            PREAMBLE_ROW.test(rowText) ||
            PREAMBLE_ROW.test((orphan.own.DESCRIPTION || '').trim());

        // Naam IMAGE band me overflow ho gaya ho to bhi count karo
        let orphanName = cleanName(
            [extractNameOverflow(orphan.own.IMAGE), orphan.own.DESCRIPTION].filter(Boolean).join(' ')
        );
        // Naam sirf digits ka ho sakta hai (OCR ne "OOO" ko "000" padha)
        if (orphanName.length <= 1) {
            orphanName = cleanName(guessNameFromLeftBands(orphan.line.items, bands, true));
        }
        // Naam IMAGE band me gira ho to bhi milega (band key ignore)
        if (orphanName.length <= 1) {
            orphanName = cleanName(guessNameAnyBand(orphan.line.items, bands));
        }
        const hasName = !looksLikeSummary && orphanName.length > 1;
        const anyAmount =
            firstNumber(orphan.own.AMOUNT) ||
            firstNumber(orphan.own.RATE) ||
            firstNumber(orphan.own.MRP);

        if (hasName && anyAmount > 0) {
            orphan.primary = true;
            orphan.qtyMissing = !(orphan.qty > 0);
            orphan.qty = orphan.qty > 0 ? orphan.qty : 1;
            orphan.amount = orphan.amount > 0 ? orphan.amount : anyAmount;
            orphan.lines = [orphan.line];
            rescued.push(orphan);
            console.warn('RESCUED ROW (qty missing in OCR):', orphan.own);
        } else {
            wrapped.push(orphan);
        }
    });

    primaries.push(...rescued);
    primaries.sort((a, b) => a.line.y - b.line.y);

    const gaps = primaries.slice(1).map((r, i) => r.line.y - primaries[i].line.y).sort((a, b) => a - b);
    const pitch = gaps.length ? gaps[Math.floor(gaps.length / 2)] : medH * 4;
    const maxDist = pitch * 0.75;

    wrapped.forEach(orphan => {
        let best = null, bestD = Infinity;
        primaries.forEach(p => {
            const d = Math.abs(p.line.y - orphan.line.y);
            if (d < bestD) { best = p; bestD = d; }
        });
        if (best && bestD <= maxDist) best.lines.push(orphan.line);
    });

    const discBand = bands.find(b => b.key === 'DISCOUNT');
    return primaries
        .filter(p => !GRAND_TOTAL_ANYWHERE.test(p.line.items.map(w => w.text).join(' ')))
        .map(p => {
            const rowWords = p.lines.sort((a, b) => a.y - b.y).flatMap(l => l.items);
            const full = mapWordsToBands(rowWords, bands);
            const own = p.own;

            const mrp = firstNumber(own.MRP);
            let qty = p.qty;
            let rate = firstNumber(own.RATE) || mrp;
            if (!rate) rate = round2(p.amount / qty);

            const rawDisc = own.DISCOUNT || '';
            const isPct = /%/.test(rawDisc) || (discBand && discBand.pct);
            const explicit = isPct ? firstNumber(rawDisc) : NaN;
            const hasDiscount = Number.isFinite(explicit) && explicit > 0;

            // Qty x Rate should give Amount (less any discount). When it clearly doesn't,
            // one of the three was misread -- fix the one that makes the row add up.
            ({ qty, rate } = reconcileRow({ qty, rate, amount: p.amount, hasDiscount, qtyMissing: !!p.qtyMissing }));
            const taxRate = readTaxRate(own.TAX, bands);

            // If the bill prints a Subtotal and Amount = Subtotal + GST, the pre-GST value is the
            // real cost. The purchase cart adds GST itself, so passing the inclusive Amount would
            // charge GST twice. Only accepted when the numbers prove it (within 6 paise).
            let taxable = p.amount;
            const subtotal = firstNumber(own.SUBTOTAL);
            if (taxRate > 0 && subtotal > 0 && subtotal < p.amount
                && Math.abs(subtotal * (1 + taxRate / 100) - p.amount) <= 0.06) {
                taxable = subtotal;
            }

            const slNoExtra = (full.SLNO || '').split(/\s+/).slice(1).join(' ');

            const descText = full.DESCRIPTION
                || guessNameFromLeftBands(rowWords, bands)
                || guessNameFromLeftBands(rowWords, bands, true)
                || guessNameAnyBand(rowWords, bands)
                || slNoExtra;
            const nameParts = [
                extractNameOverflow(full.IMAGE),
                descText,
                extractNameOverflow(full.HSN),
            ].filter(Boolean);

            // Ek hi naam do jagah se aaye ("Kiwi" + "Kiwi") to sirf ek rakho
            const normPart = (s) => s.toLowerCase().replace(/[^a-z0-9\u0900-\u097f]/g, '');
            const uniqueParts = [];
            nameParts.forEach(part => {
                const n = normPart(part);
                if (!n) return;
                const idx = uniqueParts.findIndex(u => {
                    const un = normPart(u);
                    return un.includes(n) || n.includes(un);
                });
                if (idx >= 0) {
                    if (n.length > normPart(uniqueParts[idx]).length) uniqueParts[idx] = part;
                } else {
                    uniqueParts.push(part);
                }
            });
            // Cover text in the Image column must not become part of the name; fall back to the old way if nothing is found
const rawName = cleanNameWords(rowWords, bands, p.line, medH) || uniqueParts.join(' ');
            if (!cleanName([extractNameOverflow(full.IMAGE), descText, extractNameOverflow(full.HSN)].filter(Boolean).join(' '))) {
                console.warn('NAME EMPTY:', { full, words: rowWords.map(w => ({ t: w.text, x: Math.round(w.x) })), bands: bands.map(b => ({ k: b.key, s: Math.round(b.xStart), e: Math.round(b.xEnd) })) });
            }
            return {
                name: cleanName(rawName) || 'Unknown Item',
                quantity: qty,
                unit: pickUnit(full.UNIT, own.QTY),
                purchasePrice: rate,
                discountPercentage: resolveDiscount({ quantity: qty, rate, amount: taxable, explicit }),
                totalAmount: taxable,
                mrp: mrp > 0 ? mrp : 0,
                taxRate,
            };
        })
        .filter(it => !/^(GRAND\s*TOTAL|TOTAL)$/i.test(it.name));
}

exports.scanSmartInvoice = functions.https.onCall(async (data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'You must be logged in to scan documents.');
    }

    const { imageBase64, previousBands } = data;
    if (!imageBase64) {
        throw new functions.https.HttpsError('invalid-argument', 'No image data provided.');
    }

    try {
        const cleanBase64 = imageBase64.replace(/^data:image\/\w+;base64,/, "");

        const request = {
            image: { content: cleanBase64 },
            features: [{ type: 'DOCUMENT_TEXT_DETECTION', model: 'builtin/latest' }],
            // Indian bills mix English with Hindi item names; without hints Vision
            // sometimes reads Latin letters as look-alike Devanagari (and vice versa).
            imageContext: { languageHints: ['en', 'hi'] },
        };

        const [result] = await getVisionClient().annotateImage(request);

        // If nothing was found, return early
        if (!result.textAnnotations || result.textAnnotations.length === 0) {
            return { success: true, text: '' };
        }

        // words with geometry: de-skewed, diagonal watermark text removed
        const words = extractWords(result.textAnnotations.slice(1));
        const { lines, medH } = clusterIntoLines(words);

        const perfectlyFormattedText = lines
            .map(l => l.items.map(w => w.text).join(' '))
            .join('\n');
        console.log("GLOBAL RECONSTRUCTION:\n", perfectlyFormattedText);

        let structuredItems = [];
        let bandsUsed = null;
        let debugError = null; // no backend log access right now -- send the real error to the frontend instead

        try {
            const header = findHeader(lines, medH);
            if (header) {
                console.log("HEADER COLUMNS:", header.bands.map(b => b.key).join(' | '));
                structuredItems = buildItems(lines, header.endIndex, header.bands, medH);
                bandsUsed = header.bands;
                console.log("STRUCTURED ITEMS (coordinate-based):", structuredItems);
            } else if (Array.isArray(previousBands) && previousBands.length > 0) {
                console.log("No header row detected on this page -- reusing previous page's column layout.");
                structuredItems = buildItems(lines, -1, previousBands, medH);
                bandsUsed = previousBands;
                console.log("STRUCTURED ITEMS (via reused header):", structuredItems);
            } else {
                console.log("No header row detected: frontend fallback patterns will run on `text`.");
            }
        } catch (bandError) {
            // Don't let a bug in the coordinate-based parser crash the whole function --
            // fall back gracefully, and ship the real error+stack back to the client
            // so it's visible in the browser console without Firebase log access.
            console.error("Band-based item extraction failed:", bandError);
            structuredItems = [];
            bandsUsed = null;
            debugError = { message: bandError.message, stack: bandError.stack };
        }

        return {
            success: true,
            text: perfectlyFormattedText,
            items: structuredItems,
            bands: bandsUsed,
            debugError
        };

    } catch (error) {
        console.error("Cloud Vision API Error:", error);
        throw new functions.https.HttpsError('internal', 'Failed to process the document via Cloud Vision.', {
            message: error.message,
            stack: error.stack,
        });
    }
});
exports.fetchInvoiceData = functions.https.onCall(async (data, context) => {
    if (!context.auth) throw new functions.https.HttpsError("unauthenticated", "Must be logged in.");

    const { companyId, orderId } = data;
    if (!companyId || !orderId) throw new functions.https.HttpsError("invalid-argument", "Missing params.");

    try {
        const orderRef = db.collection("companies").doc(companyId).collection("Orders").doc(orderId);
        const orderSnap = await orderRef.get();
        if (!orderSnap.exists) throw new functions.https.HttpsError("not-found", "Order not found");
        const orderData = orderSnap.data() || {};

        const processedItems = await Promise.all((orderData.items || []).map(async (item, index) => {
            let base64Image = "";
            if (item.imageUrl) {
                try {
                    const response = await fetch(item.imageUrl);
                    const arrayBuffer = await response.arrayBuffer();
                    const mimeType = item.imageUrl.includes('.png') ? 'image/png' : 'image/jpeg';
                    base64Image = `data:${mimeType};base64,` + Buffer.from(arrayBuffer).toString('base64');
                } catch (err) {
                    console.error(`Image fetch failed for ${item.id}`);
                }
            }
            return { ...item, sno: index + 1, imageBase64: base64Image };
        }));

        return { success: true, orderData: { ...orderData, items: processedItems } };
    } catch (error) {
        console.error("Data Fetch Error:", error);
        throw new functions.https.HttpsError("internal", "Failed to fetch invoice data");
    }
});

exports.deleteUserAccount = functions.https.onCall(async (data, context) => {
    if (!context.auth || !context.auth.token.companyId) {
        throw new functions.https.HttpsError('unauthenticated', 'Must be logged in.');
    }
    // companyId comes from the caller's own token, never from the client payload.
    const companyId = context.auth.token.companyId;
    const targetUid = data && data.targetUid;
    if (!targetUid || typeof targetUid !== 'string') {
        throw new functions.https.HttpsError('invalid-argument', 'Missing user.');
    }
    if (targetUid === context.auth.uid) {
        throw new functions.https.HttpsError('failed-precondition', 'You cannot delete your own account.');
    }

    try {
        const [companySnap, targetSnap] = await Promise.all([
            db.doc(`companies/${companyId}`).get(),
            db.doc(`companies/${companyId}/users/${targetUid}`).get(),
        ]);
        if (!companySnap.exists || !targetSnap.exists) {
            throw new functions.https.HttpsError('not-found', 'User not found in your company.');
        }

        const primaryOwnerUid = companySnap.data().ownerUID;
        const targetIsOwner = String(targetSnap.data().role || '').toLowerCase() === 'owner';

        if (targetUid === primaryOwnerUid) {
            throw new functions.https.HttpsError('permission-denied', 'The primary owner cannot be deleted.');
        }
        if (targetIsOwner && context.auth.uid !== primaryOwnerUid) {
            throw new functions.https.HttpsError('permission-denied', 'Only the primary owner can delete another owner.');
        }

        await admin.auth().deleteUser(targetUid);
        await targetSnap.ref.delete();
        return { success: true, message: 'User completely deleted.' };
    } catch (error) {
        if (error instanceof functions.https.HttpsError) throw error; // keep the real message
        console.error("Error deleting user:", error);
        throw new functions.https.HttpsError('internal', 'Failed to delete user.');
    }
});

exports.deleteCompanyData = functions.https.onCall(async (data, context) => {
    if (!context.auth || !SUPER_ADMIN_UIDS.includes(context.auth.uid)) {
        throw new functions.https.HttpsError('permission-denied', 'Only Super Admins can perform this action.');
    }
    const { companyId } = data;
    if (!companyId) throw new functions.https.HttpsError('invalid-argument', 'Missing companyId.');

    try {
        const usersSnapshot = await db.collection(`companies/${companyId}/users`).get();
        const deleteAuthPromises = [];

        usersSnapshot.forEach((doc) => {
            const uid = doc.id;
            const deletePromise = admin.auth().deleteUser(uid).catch((err) => {
                console.warn(`Could not delete Auth user ${uid}:`, err.message);
            });
            deleteAuthPromises.push(deletePromise);
        });

        await Promise.all(deleteAuthPromises);
        await db.recursiveDelete(db.doc(`companies/${companyId}`));

        return { success: true, message: `Company ${companyId} deleted.` };
    } catch (error) {
        console.error("Error deleting company:", error);
        throw new functions.https.HttpsError('internal', 'An error occurred while deleting the company.');
    }
});

exports.botmasterProxy = functions.https.onRequest((req, res) => {
    cors(req, res, async () => {
        try {
            const targetUrl = `https://api.botmastersender.com${req.url}`;
            const headers = { "Content-Type": "application/json" };
            if (req.headers.authorization) headers.Authorization = req.headers.authorization;
            const response = await axios({
                method: req.method,
                url: targetUrl,
                data: req.body,
                headers
            });
            res.status(response.status).send(response.data);
        } catch (error) {
            console.error("Proxy Error:", error.message);
            if (error.response) res.status(error.response.status).send(error.response.data);
            else res.status(500).send({ error: "Cloud Function Proxy failed." });
        }
    });
});

exports.snaptoProxy = functions.https.onRequest((req, res) => {
    cors(req, res, async () => {
        try {
            const targetUrl = `https://app.snapto.ai${req.url}`;
            const response = await axios({
                method: req.method,
                url: targetUrl,
                data: req.body,
                headers: {
                    "Content-Type": "application/json",
                    "x-api-key": req.headers["x-api-key"],
                }
            });
            res.status(response.status).send(response.data);
        } catch (error) {
            console.error("Snapto Proxy Error:", error.message);
            if (error.response) res.status(error.response.status).send(error.response.data);
            else res.status(500).send({ error: "Cloud Function Proxy failed." });
        }
    });
});

// ─── WhatsApp: Sellar-managed tiers (self-serve Snapto + Sellar shared number) ───
// Both tiers now send through this one function so no company ever holds a
// Snapto API key client-side. Which credential set to use is resolved here,
// server-side, from companies/{companyId}/whatsappStatus/current.activeTier.
const WHATSAPP_TEMPLATE_FIELD_BY_TYPE = {
    invoice: 'templateName',
    order: 'templateName',
    reminder: 'reminderTemplateName',
    stockAlert: 'stockAlertTemplateName',
    otp: 'otpTemplateName',
};
// Only the server sends these (sendTierOtp) — a client can't send an "OTP" with a code of its own.
const SERVER_ONLY_MESSAGE_TYPES = ['otp'];

exports.sendCompanyWhatsappMessage = functions.https.onCall(async (data, context) => {
    if (!context.auth || !context.auth.token.companyId) {
        throw new functions.https.HttpsError('unauthenticated', 'Must be logged in.');
    }
    const { to, messageType, fileUrl, templateVariables, refCollection, refId } = data;

    if (!to) throw new functions.https.HttpsError('invalid-argument', 'Missing recipient number.');
    if (!WHATSAPP_TEMPLATE_FIELD_BY_TYPE[messageType] || SERVER_ONLY_MESSAGE_TYPES.includes(messageType)) {
        throw new functions.https.HttpsError('invalid-argument', 'Invalid messageType.');
    }
    return sendCompanyTemplate(context.auth.token.companyId, context.auth.uid, {
        to, messageType, fileUrl, templateVariables, refCollection, refId,
    });
});

// Sends one approved template from the company's WhatsApp (own Snapto account or the
// Sellar shared number) and logs it to companies/{id}/whatsappMessages. Throws HttpsError.
async function sendCompanyTemplate(companyId, uid, { to, messageType, fileUrl, templateVariables, refCollection, refId }) {
    const templateField = WHATSAPP_TEMPLATE_FIELD_BY_TYPE[messageType];

    const statusRef = db.doc(`companies/${companyId}/whatsappStatus/current`);
    const statusSnap = await statusRef.get();
    const status = statusSnap.exists ? statusSnap.data() : {};
    const activeTier = status.activeTier;

    if (activeTier !== 'snapto' && activeTier !== 'sellar') {
        throw new functions.https.HttpsError('failed-precondition', 'WhatsApp is not connected for this company.');
    }
    if (!status.active) {
        throw new functions.https.HttpsError('failed-precondition', 'WhatsApp sending is currently inactive for this company.');
    }

    let credentials;
    // Snapto companies that bought an official-number plan are metered on it;
    // ones connected before these plans existed have no officialPlan and aren't.
    const officialPlan = activeTier === 'snapto' ? status.officialPlan : null;
    if (activeTier === 'snapto') {
        if (officialPlan) {
            if (!isOfficialPlanLive(officialPlan)) {
                throw new functions.https.HttpsError('failed-precondition', 'Your official WhatsApp plan has expired. Renew it from WhatsApp settings.');
            }
            if (typeof officialPlan.quotaTotal === 'number' && (officialPlan.quotaUsed || 0) >= officialPlan.quotaTotal) {
                throw new functions.https.HttpsError('resource-exhausted', 'Your official WhatsApp message quota is used up. Buy a new plan from WhatsApp settings.');
            }
        } else {
            // Add-ons are not on the free plan. A WhatsApp plan the shop paid for keeps working;
            // the shared Sellar number below always needs one.
            const companySnap = await db.doc(`companies/${companyId}`).get();
            if ((companySnap.data() || {}).pack === LITE_PACK) {
                throw new functions.https.HttpsError('failed-precondition', 'WhatsApp messages are not on the free plan. Upgrade to send them, or share by hand.');
            }
        }
        const configSnap = await db.doc(`adminWhatsappConfig/${companyId}`).get();
        if (!configSnap.exists) {
            throw new functions.https.HttpsError('failed-precondition', 'WhatsApp is not configured for this company.');
        }
        const config = configSnap.data();
        credentials = {
            apiKey: config.snaptoApiKey,
            phoneId: config.snaptoPhoneId || '',
            language: config.language || 'en',
            templateName: config[templateField],
        };
    } else {
        // sellar — shared credential + per-company plan/quota enforcement
        const sharedSnap = await db.doc('sellarWhatsappSharedConfig/global').get();
        if (!sharedSnap.exists) {
            throw new functions.https.HttpsError('failed-precondition', 'Sellar WhatsApp is not configured yet.');
        }
        const shared = sharedSnap.data();

        const plan = status.sellarPlan;
        if (!plan || plan.status !== 'active') {
            throw new functions.https.HttpsError('failed-precondition', 'Your Sellar WhatsApp plan is not active.');
        }
        if (plan.expiresAt && plan.expiresAt.toDate && plan.expiresAt.toDate() < new Date()) {
            throw new functions.https.HttpsError('failed-precondition', 'Your Sellar WhatsApp plan has expired.');
        }
        if (plan.quotaTotal !== null && plan.quotaTotal !== undefined && (plan.quotaUsed || 0) >= plan.quotaTotal) {
            throw new functions.https.HttpsError('resource-exhausted', 'Your Sellar WhatsApp message quota is used up.');
        }

        credentials = {
            apiKey: shared.snaptoApiKey,
            phoneId: shared.snaptoPhoneId || '',
            language: shared.language || 'en',
            templateName: shared[templateField],
        };
    }

    if (!credentials.apiKey || !credentials.templateName) {
        throw new functions.https.HttpsError('failed-precondition', messageType === 'otp'
            ? 'The WhatsApp OTP template is not set up yet. Ask Sellar support to add it.'
            : 'WhatsApp template is not configured for this message type.');
    }

    const logDocRef = db.collection(`companies/${companyId}/whatsappMessages`).doc();

    let sendResult;
    try {
        const response = await axios.post(
            'https://app.snapto.ai/api/v1/whatsapp/sendMessage',
            {
                templateName: credentials.templateName,
                language: credentials.language,
                to,
                ...(fileUrl ? { fileUrl } : {}),
                templateVariables: templateVariables || [],
            },
            {
                headers: {
                    'Content-Type': 'application/json',
                    'x-api-key': credentials.apiKey,
                    // Snapto requires the sender's Phone ID when the account
                    // has more than one WhatsApp number linked.
                    ...(credentials.phoneId ? { 'x-phone-id': credentials.phoneId } : {}),
                },
            }
        );
        sendResult = { waMessageId: (response.data && response.data.waMessageId) || null };
    } catch (err) {
        const errData = err.response && err.response.data;
        const rawDetail = (errData && (errData.detail || (errData.error && errData.error.message))) || err.message || 'Unknown error';
        // Say which sender ID we passed, so a Meta "Object with ID … does not
        // exist" can be traced to our config (sent) vs Snapto's default (not sent).
        const phoneNote = credentials.phoneId
            ? `Sent with Phone ID ${credentials.phoneId} from the ${activeTier === 'sellar' ? 'Sellar shared' : 'company'} config.`
            : 'No Phone ID was sent; Snapto used its default number for this API key.';
        const errorDetail = `${rawDetail} [${phoneNote}]`;
        console.error('Snapto send failed', { companyId, activeTier, phoneIdSent: credentials.phoneId || null, status: err.response && err.response.status, errData });

        await logDocRef.set({
            to, messageType, status: 'failed', tier: activeTier,
            phoneIdSent: credentials.phoneId || null,
            waMessageId: null, errorDetail,
            refCollection: refCollection || null, refId: refId || null,
            sentByUid: uid,
            sentAt: admin.firestore.FieldValue.serverTimestamp(),
        });

        throw new functions.https.HttpsError('internal', `Failed to send WhatsApp message: ${errorDetail}`);
    }

    // Atomically log the send + (for the metered Sellar tier only) burn one
    // unit of quota, so a log entry and a quota increment can never diverge.
    await db.runTransaction(async (tx) => {
        tx.set(logDocRef, {
            to, messageType, status: 'sent', tier: activeTier,
            waMessageId: sendResult.waMessageId,
            errorDetail: null,
            refCollection: refCollection || null, refId: refId || null,
            sentByUid: uid,
            sentAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        if (activeTier === 'sellar') {
            tx.update(statusRef, {
                'sellarPlan.quotaUsed': admin.firestore.FieldValue.increment(1),
            });
        } else if (officialPlan) {
            tx.update(statusRef, {
                'officialPlan.quotaUsed': admin.firestore.FieldValue.increment(1),
            });
        }
    });

    return { success: true, waMessageId: sendResult.waMessageId };
}

// ─── Customer tier OTP (WhatsApp) ───
// With sales-settings.tierOtpRequired on, tier discounts need an OTP on the bill, so nobody can
// give a Gold customer's number to get the Gold price. The code goes to the number
// saved on the customer's pricing record (never one typed by the cashier) and only
// its salted hash is stored — in tierOtpSecrets, which has no Firestore rule, so the
// app can't read it (the companies/** catch-all would expose it there).
const TIER_OTP_TTL_MS = 5 * 60 * 1000;
const TIER_OTP_RESEND_MS = 30 * 1000;
const TIER_OTP_MAX_SENDS_PER_HOUR = 5;
const TIER_OTP_MAX_TRIES = 5;
const HOUR_MS = 60 * 60 * 1000;

const tierOtpRef = (companyId, partyId) => db.doc(`tierOtpSecrets/${companyId}__${partyId}`);
const hashTierOtp = (salt, code) => crypto.createHash('sha256').update(`${salt}:${code}`).digest('hex');

function tierOtpCaller(data, context) {
    if (!context.auth || !context.auth.token.companyId) {
        throw new functions.https.HttpsError('unauthenticated', 'Must be logged in.');
    }
    const partyId = String((data && data.partyId) || '');
    if (!partyId || partyId.length > 300 || partyId.includes('/')) {
        throw new functions.https.HttpsError('invalid-argument', 'Missing customer.');
    }
    return { companyId: context.auth.token.companyId, uid: context.auth.uid, partyId };
}

exports.sendTierOtp = functions.https.onCall(async (data, context) => {
    const { companyId, uid, partyId } = tierOtpCaller(data, context);

    const ruleSnap = await db.doc(`companies/${companyId}/customerPricing/${partyId}`).get();
    const rule = ruleSnap.exists ? ruleSnap.data() : null;
    if (!rule || !rule.isActive || !rule.tierId) {
        throw new functions.https.HttpsError('failed-precondition', 'This customer has no active tier.');
    }
    const [tierSnap, settingsSnap] = await Promise.all([
        db.doc(`companies/${companyId}/customerTiers/${rule.tierId}`).get(),
        db.doc(`companies/${companyId}/settings/sales-settings`).get(),
    ]);
    if (!tierSnap.exists) {
        throw new functions.https.HttpsError('failed-precondition', 'This customer has no active tier.');
    }
    if (!(settingsSnap.exists && settingsSnap.data().tierOtpRequired)) {
        throw new functions.https.HttpsError('failed-precondition', 'Tier OTP is turned off in Party pricing → Tiers.');
    }

    let to = String(rule.customerNumber || '').replace(/\D/g, '');
    if (to.length === 10) to = `91${to}`;
    if (to.length < 11) {
        throw new functions.https.HttpsError('failed-precondition', 'This customer has no mobile number saved.');
    }

    const ref = tierOtpRef(companyId, partyId);
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const salt = crypto.randomBytes(16).toString('hex');
    const now = Date.now();

    // Rate limits + the new code in one transaction, so two quick taps can't both send.
    await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const prev = snap.exists ? snap.data() : null;
        if (prev && prev.sentAtMs && now - prev.sentAtMs < TIER_OTP_RESEND_MS) {
            const wait = Math.ceil((TIER_OTP_RESEND_MS - (now - prev.sentAtMs)) / 1000);
            throw new functions.https.HttpsError('resource-exhausted', `Wait ${wait}s before sending a new code.`);
        }
        const inWindow = !!(prev && prev.windowStartMs && now - prev.windowStartMs < HOUR_MS);
        const sends = inWindow ? (prev.sends || 0) : 0;
        if (sends >= TIER_OTP_MAX_SENDS_PER_HOUR) {
            throw new functions.https.HttpsError('resource-exhausted', 'Too many codes sent to this customer. Try again in an hour.');
        }
        tx.set(ref, {
            companyId, partyId, tierId: rule.tierId,
            salt, hash: hashTierOtp(salt, code), tries: 0,
            expiresAtMs: now + TIER_OTP_TTL_MS, sentAtMs: now,
            windowStartMs: inWindow ? prev.windowStartMs : now, sends: sends + 1,
            sentByUid: uid,
        });
    });

    try {
        await sendCompanyTemplate(companyId, uid, {
            to, messageType: 'otp', templateVariables: [code],
            refCollection: 'customerPricing', refId: partyId,
        });
    } catch (err) {
        // Not delivered: drop the code and let the cashier try again straight away.
        await ref.update({ hash: null, sentAtMs: 0, sends: admin.firestore.FieldValue.increment(-1) }).catch(() => { });
        throw err;
    }

    return {
        sentTo: `••••••${to.slice(-4)}`,
        expiresInSec: TIER_OTP_TTL_MS / 1000,
        resendInSec: TIER_OTP_RESEND_MS / 1000,
    };
});

// { ok: true, tierId } or { ok: false, reason: 'wrong' | 'expired' | 'locked' | 'none', triesLeft? }
exports.verifyTierOtp = functions.https.onCall(async (data, context) => {
    const { companyId, uid, partyId } = tierOtpCaller(data, context);
    const code = String((data && data.code) || '').replace(/\D/g, '');
    if (code.length !== 6) throw new functions.https.HttpsError('invalid-argument', 'Enter the 6-digit code.');

    const ref = tierOtpRef(companyId, partyId);
    return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const otp = snap.exists ? snap.data() : null;
        if (!otp || !otp.hash) return { ok: false, reason: 'none' };
        if (Date.now() > otp.expiresAtMs) {
            tx.update(ref, { hash: null });
            return { ok: false, reason: 'expired' };
        }
        const tries = (otp.tries || 0) + 1;
        const given = Buffer.from(hashTierOtp(otp.salt, code), 'hex');
        const saved = Buffer.from(otp.hash, 'hex');
        if (given.length !== saved.length || !crypto.timingSafeEqual(given, saved)) {
            const locked = tries >= TIER_OTP_MAX_TRIES;
            tx.update(ref, locked ? { tries, hash: null } : { tries });
            return { ok: false, reason: locked ? 'locked' : 'wrong', triesLeft: TIER_OTP_MAX_TRIES - tries };
        }
        // One use only
        tx.update(ref, { hash: null, tries, verifiedAtMs: Date.now(), verifiedByUid: uid });
        return { ok: true, tierId: otp.tierId };
    });
});

// ─── Phone OTP for sign-up and password reset (Sellar's shared WhatsApp) ───
// The free plan makes accounts worth farming, so every sign-up proves its
// phone number. The code goes out on Sellar's shared number with the shared
// OTP template; only a salted hash is stored, in phoneOtpSecrets (no
// Firestore rule, so no client can read it). When the shared template isn't
// set up (dev, staging), sign-up skips the OTP rather than breaking.
const PHONE_OTP_TTL_MS = 10 * 60 * 1000;
const PHONE_OTP_RESEND_MS = 30 * 1000;
const PHONE_OTP_MAX_SENDS_PER_HOUR = 5;
const PHONE_OTP_MAX_TRIES = 5;
const PHONE_OTP_IP_MAX_PER_HOUR = 20;
const SIGNUP_TOKEN_TTL_MS = 60 * 60 * 1000;
const PHONE_OTP_PURPOSES = ['signup', 'reset'];
// Sign-up OTP is switched off (user's call, Dec 2026): shops register without proving
// the number. One shop per phone and per GSTIN still applies, and so does password reset
// by WhatsApp. Set to true here and in src/Pages/Auth/Signup.tsx to ask for it again.
const SIGNUP_OTP_ENABLED = false;

const phoneOtpRef = (purpose, phone) => db.doc(`phoneOtpSecrets/${purpose}__${phone}`);
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

/** 10-digit Indian mobile → "91XXXXXXXXXX"; anything else → null. */
function normalizeIndianMobile(raw) {
    let d = String(raw || '').replace(/\D/g, '');
    if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
    if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
    return /^[6-9]\d{9}$/.test(d) ? `91${d}` : null;
}

async function sharedOtpConfig() {
    const snap = await db.doc('sellarWhatsappSharedConfig/global').get();
    const shared = snap.exists ? snap.data() : {};
    return shared.snaptoApiKey && shared.otpTemplateName ? shared : null;
}

const sendSharedOtp = (shared, to, code) => sendSharedTemplate(shared, shared.otpTemplateName, to, [code]);

/** A template message from Sellar's own WhatsApp number. */
async function sendSharedTemplate(shared, templateName, to, templateVariables) {
    await axios.post(
        'https://app.snapto.ai/api/v1/whatsapp/sendMessage',
        { templateName, language: shared.language || 'en', to, templateVariables },
        {
            headers: {
                'Content-Type': 'application/json',
                'x-api-key': shared.snaptoApiKey,
                ...(shared.snaptoPhoneId ? { 'x-phone-id': shared.snaptoPhoneId } : {}),
            },
        }
    );
}

// signupIndex/{kind}:{value} → { companyId }. One shop per phone number and
// per GSTIN. Email is already unique in Firebase Auth.
const signupIndexRef = (kind, value) => db.doc(`signupIndex/${kind}:${value}`);
const normalizeGstin = (g) => String(g || '').trim().toUpperCase().replace(/[^0-9A-Z]/g, '');
const nameKey = (name, pincode) => {
    const n = String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const p = String(pincode || '').replace(/\D/g, '');
    return n && p.length === 6 ? `${n}|${p}` : null;
};

/** The company already using this phone / GSTIN, or null. */
async function findSignupDuplicate({ phone, gstin }) {
    const refs = [];
    if (phone) refs.push(['phone', signupIndexRef('phone', phone)]);
    const gst = normalizeGstin(gstin);
    if (gst.length === 15) refs.push(['gst', signupIndexRef('gst', gst)]);
    if (!refs.length) return null;
    const snaps = await db.getAll(...refs.map(([, r]) => r));
    for (let i = 0; i < snaps.length; i++) {
        if (!snaps[i].exists) continue;
        const companyId = snaps[i].data().companyId;
        const company = companyId ? await db.doc(`companies/${companyId}`).get() : null;
        return { kind: refs[i][0], companyId, hasPaid: !!(company && company.exists && company.data().hasPaid) };
    }
    return null;
}

function duplicateError(dup) {
    const what = dup.kind === 'phone' ? 'This mobile number' : 'This GSTIN';
    const next = dup.hasPaid
        ? 'Log in to it and renew from Account → Subscription.'
        : 'Log in to it instead. Forgot the password? Reset it with this number on WhatsApp.';
    return new functions.https.HttpsError('already-exists', `${what} already has a Sellar account. ${next}`, { kind: dup.kind });
}

/** Index rows for a company (used at sign-up and by the launch migration). */
function signupIndexEntries(companyId, { phone, gstin, name, pincode, deviceId }) {
    const rows = [];
    const p = normalizeIndianMobile(phone);
    if (p) rows.push(signupIndexRef('phone', p));
    const g = normalizeGstin(gstin);
    if (g.length === 15) rows.push(signupIndexRef('gst', g));
    const np = nameKey(name, pincode);
    if (np) rows.push(signupIndexRef('np', np));
    if (deviceId) rows.push(signupIndexRef('dev', deviceId));
    // phone and gst rows are unique (create fails if taken); np and dev rows only flag
    return rows.map((ref) => ({ ref, unique: !/^(np|dev):/.test(ref.id), data: { companyId, createdAt: admin.firestore.FieldValue.serverTimestamp() } }));
}

// { sentTo, expiresInSec, resendInSec } or { skipped: true } when OTP isn't set up.
exports.sendPhoneOtp = functions.https.onCall(async (data, context) => {
    const purpose = String((data && data.purpose) || 'signup');
    if (!PHONE_OTP_PURPOSES.includes(purpose)) throw new functions.https.HttpsError('invalid-argument', 'Invalid purpose.');
    const phone = normalizeIndianMobile(data && data.phone);
    if (!phone) throw new functions.https.HttpsError('invalid-argument', 'Enter a valid 10-digit mobile number.');

    if (purpose === 'signup' && !SIGNUP_OTP_ENABLED) return { skipped: true };
    const shared = await sharedOtpConfig();
    if (!shared) {
        if (purpose === 'signup') return { skipped: true };
        throw new functions.https.HttpsError('failed-precondition', 'WhatsApp reset is not available right now. Use your email instead.');
    }

    if (purpose === 'signup') {
        const dup = await findSignupDuplicate({ phone });
        if (dup) throw duplicateError(dup);
    } else if (!(await findOwnerByPhone(phone))) {
        throw new functions.https.HttpsError('not-found', 'No Sellar shop uses this number. Try your email instead.');
    }

    // Per-IP limit across numbers, so one caller can't spray codes at strangers.
    const ip = String((context.rawRequest && (context.rawRequest.headers['x-forwarded-for'] || context.rawRequest.ip)) || '').split(',')[0].trim();
    const now = Date.now();
    if (ip) {
        const ipRef = db.doc(`phoneOtpSecrets/ip__${sha256(ip).slice(0, 32)}`);
        await db.runTransaction(async (tx) => {
            const s = await tx.get(ipRef);
            const prev = s.exists ? s.data() : null;
            const inWindow = !!(prev && now - prev.windowStartMs < HOUR_MS);
            const sends = inWindow ? prev.sends || 0 : 0;
            if (sends >= PHONE_OTP_IP_MAX_PER_HOUR) throw new functions.https.HttpsError('resource-exhausted', 'Too many codes requested. Try again in an hour.');
            tx.set(ipRef, { windowStartMs: inWindow ? prev.windowStartMs : now, sends: sends + 1 });
        });
    }

    const ref = phoneOtpRef(purpose, phone);
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const salt = crypto.randomBytes(16).toString('hex');
    await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const prev = snap.exists ? snap.data() : null;
        if (prev && prev.sentAtMs && now - prev.sentAtMs < PHONE_OTP_RESEND_MS) {
            const wait = Math.ceil((PHONE_OTP_RESEND_MS - (now - prev.sentAtMs)) / 1000);
            throw new functions.https.HttpsError('resource-exhausted', `Wait ${wait}s before asking for a new code.`);
        }
        const inWindow = !!(prev && prev.windowStartMs && now - prev.windowStartMs < HOUR_MS);
        const sends = inWindow ? prev.sends || 0 : 0;
        if (sends >= PHONE_OTP_MAX_SENDS_PER_HOUR) {
            throw new functions.https.HttpsError('resource-exhausted', 'Too many codes sent to this number. Try again in an hour.');
        }
        tx.set(ref, {
            purpose, phone, salt, hash: sha256(`${salt}:${code}`), tries: 0,
            expiresAtMs: now + PHONE_OTP_TTL_MS, sentAtMs: now,
            windowStartMs: inWindow ? prev.windowStartMs : now, sends: sends + 1,
            tokenHash: null, tokenExpiresAtMs: 0,
        });
    });

    try {
        await sendSharedOtp(shared, phone, code);
    } catch (err) {
        const errData = err.response && err.response.data;
        console.error('Phone OTP send failed', { purpose, status: err.response && err.response.status, errData });
        await ref.update({ hash: null, sentAtMs: 0, sends: admin.firestore.FieldValue.increment(-1) }).catch(() => { });
        throw new functions.https.HttpsError('unavailable', "We couldn't send the code on WhatsApp. Check the number has WhatsApp and try again.");
    }
    return { sentTo: `••••••${phone.slice(-4)}`, expiresInSec: PHONE_OTP_TTL_MS / 1000, resendInSec: PHONE_OTP_RESEND_MS / 1000 };
});

/** Checks a code; on success burns it. { ok: true } or { ok: false, reason, triesLeft? } */
async function checkPhoneOtp(tx, ref, code) {
    const snap = await tx.get(ref);
    const otp = snap.exists ? snap.data() : null;
    if (!otp || !otp.hash) return { ok: false, reason: 'none' };
    if (Date.now() > otp.expiresAtMs) {
        tx.update(ref, { hash: null });
        return { ok: false, reason: 'expired' };
    }
    const tries = (otp.tries || 0) + 1;
    const given = Buffer.from(sha256(`${otp.salt}:${code}`), 'hex');
    const saved = Buffer.from(otp.hash, 'hex');
    if (given.length !== saved.length || !crypto.timingSafeEqual(given, saved)) {
        const locked = tries >= PHONE_OTP_MAX_TRIES;
        tx.update(ref, locked ? { tries, hash: null } : { tries });
        return { ok: false, reason: locked ? 'locked' : 'wrong', triesLeft: PHONE_OTP_MAX_TRIES - tries };
    }
    return { ok: true, tries };
}

// Sign-up: { ok: true, token } — the token goes to registerCompanyAndUser.
exports.verifySignupOtp = functions.https.onCall(async (data) => {
    const phone = normalizeIndianMobile(data && data.phone);
    const code = String((data && data.code) || '').replace(/\D/g, '');
    if (!phone || code.length !== 6) throw new functions.https.HttpsError('invalid-argument', 'Enter the 6-digit code.');
    const ref = phoneOtpRef('signup', phone);
    return db.runTransaction(async (tx) => {
        const res = await checkPhoneOtp(tx, ref, code);
        if (!res.ok) return res;
        const token = crypto.randomBytes(24).toString('hex');
        tx.update(ref, { hash: null, tries: res.tries, verifiedAtMs: Date.now(), tokenHash: sha256(token), tokenExpiresAtMs: Date.now() + SIGNUP_TOKEN_TTL_MS });
        return { ok: true, token };
    });
});

/** Owner of the shop registered with this phone: { uid, email, companyId } or null. */
async function findOwnerByPhone(phone) {
    let companyId = null;
    const idx = await signupIndexRef('phone', phone).get();
    if (idx.exists) companyId = idx.data().companyId;
    if (!companyId) {
        // Shops from before the index: match the stored owner number.
        const ten = phone.slice(2);
        const q = await db.collection('companies').where('ownerPhoneNumber', 'in', [ten, phone, `+${phone}`]).limit(1).get();
        if (!q.empty) companyId = q.docs[0].id;
    }
    if (!companyId) return null;
    const company = await db.doc(`companies/${companyId}`).get();
    const uid = company.exists ? company.data().ownerUID : null;
    if (!uid) return null;
    try {
        const user = await admin.auth().getUser(uid);
        return user.email ? { uid, email: user.email, companyId } : null;
    } catch {
        return null;
    }
}

// Forgot password by WhatsApp: { ok: true, email } (to log straight in) or { ok: false, reason, triesLeft? }.
exports.resetPasswordWithOtp = functions.https.onCall(async (data) => {
    const phone = normalizeIndianMobile(data && data.phone);
    const code = String((data && data.code) || '').replace(/\D/g, '');
    const newPassword = String((data && data.newPassword) || '');
    if (!phone || code.length !== 6) throw new functions.https.HttpsError('invalid-argument', 'Enter the 6-digit code.');
    if (newPassword.length < 6) throw new functions.https.HttpsError('invalid-argument', 'Use at least 6 characters.');

    const ref = phoneOtpRef('reset', phone);
    const res = await db.runTransaction(async (tx) => {
        const r = await checkPhoneOtp(tx, ref, code);
        if (r.ok) tx.update(ref, { hash: null, tries: r.tries, verifiedAtMs: Date.now() });
        return r;
    });
    if (!res.ok) return res;

    const owner = await findOwnerByPhone(phone);
    if (!owner) throw new functions.https.HttpsError('not-found', 'No Sellar shop uses this number.');
    await admin.auth().updateUser(owner.uid, { password: newPassword });
    await admin.auth().revokeRefreshTokens(owner.uid).catch(() => { });
    return { ok: true, email: owner.email };
});

// Super-admin write path for a single company's WhatsApp config — either
// their own Snapto credentials (tier 'snapto', admin-entered on their behalf)
// or their Sellar-shared-tier plan/quota assignment (tier 'sellar'). Writes
// the secret half (adminWhatsappConfig) and the client-readable status
// mirror (whatsappStatus/current) together so a company is never left
// half-activated.
exports.setCompanyWhatsappConfig = functions.https.onCall(async (data, context) => {
    if (!context.auth || !SUPER_ADMIN_UIDS.includes(context.auth.uid)) {
        throw new functions.https.HttpsError('permission-denied', 'Only Super Admins can perform this action.');
    }
    const {
        companyId, tier, active,
        snaptoApiKey, snaptoPhoneId, whatsappNumber, templateName, reminderTemplateName, stockAlertTemplateName, otpTemplateName, language,
        planId, quotaTotal, expiresAt,
    } = data;

    if (!companyId) throw new functions.https.HttpsError('invalid-argument', 'Missing companyId.');
    if (!['snapto', 'sellar', 'none'].includes(tier)) {
        throw new functions.https.HttpsError('invalid-argument', 'Invalid tier.');
    }

    const configRef = db.doc(`adminWhatsappConfig/${companyId}`);
    const statusRef = db.doc(`companies/${companyId}/whatsappStatus/current`);

    const configPayload = {
        tier,
        active: !!active,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedByUid: context.auth.uid,
    };
    const statusPayload = { activeTier: tier, active: !!active };

    if (tier === 'snapto') {
        Object.assign(configPayload, {
            snaptoApiKey: snaptoApiKey || '',
            snaptoPhoneId: String(snaptoPhoneId || '').trim(),
            whatsappNumber: whatsappNumber || '',
            templateName: templateName || '',
            reminderTemplateName: reminderTemplateName || '',
            stockAlertTemplateName: stockAlertTemplateName || '',
            otpTemplateName: otpTemplateName || '',
            language: language || 'en',
        });
        statusPayload.sellarPlan = null;
    } else if (tier === 'sellar') {
        const normalizedQuotaTotal = quotaTotal === null || quotaTotal === undefined ? null : Number(quotaTotal);
        const normalizedExpiresAt = expiresAt ? admin.firestore.Timestamp.fromDate(new Date(expiresAt)) : null;
        Object.assign(configPayload, { planId: planId || '', quotaTotal: normalizedQuotaTotal, expiresAt: normalizedExpiresAt });
        statusPayload.sellarPlan = {
            planId: planId || '',
            status: active ? 'active' : 'suspended',
            quotaTotal: normalizedQuotaTotal,
            expiresAt: normalizedExpiresAt,
        };
    }

    await db.runTransaction(async (tx) => {
        const [configSnap, statusSnap] = await Promise.all([tx.get(configRef), tx.get(statusRef)]);

        // Preserve existing quotaUsed across re-saves — this call edits the
        // plan/credentials, it should never silently reset usage back to 0.
        if (tier === 'sellar') {
            const existingUsed = (statusSnap.exists && statusSnap.data().sellarPlan && statusSnap.data().sellarPlan.quotaUsed) || 0;
            statusPayload.sellarPlan.quotaUsed = existingUsed;
            configPayload.quotaUsed = (configSnap.exists && configSnap.data().quotaUsed) || 0;
        }

        tx.set(configRef, configPayload, { merge: true });
        tx.set(statusRef, statusPayload, { merge: true });
        // Saving a Snapto connection settles any self-submitted Snapto
        // details (submitSnaptoSetup) so it drops off the request list.
        if (tier === 'snapto') {
            tx.set(db.doc(`whatsappActivationRequests/${companyId}`), { snaptoStatus: 'activated' }, { merge: true });
        }
    });

    return { success: true };
});

// A company submits its own Snapto (official WhatsApp Business) details from
// the in-app setup guide (WAOfficialSetup.tsx). The API key goes to
// snaptoSubmissions/{companyId}, which — like adminWhatsappConfig — has no
// Firestore rule, so only super admins and Cloud Functions can read it. A
// super admin reviews it on the WhatsApp Config page and saves to activate.
const TEMPLATE_NAME_RE = /^[a-z0-9_]{1,512}$/;
exports.submitSnaptoSetup = functions.https.onCall(async (data, context) => {
    if (!context.auth || !context.auth.token.companyId) {
        throw new functions.https.HttpsError('unauthenticated', 'Must be logged in.');
    }
    const companyId = context.auth.token.companyId;
    const clean = (v) => String(v || '').trim();

    const snaptoApiKey = clean(data.snaptoApiKey);
    const snaptoPhoneId = clean(data.snaptoPhoneId).replace(/\s+/g, '');
    const whatsappNumber = clean(data.whatsappNumber);
    const templateName = clean(data.templateName);
    const reminderTemplateName = clean(data.reminderTemplateName);
    const stockAlertTemplateName = clean(data.stockAlertTemplateName);
    const language = clean(data.language) || 'en';

    if (snaptoApiKey.length < 10 || snaptoApiKey.length > 500) {
        throw new functions.https.HttpsError('invalid-argument', 'Enter the API key from Snapto.');
    }
    if (!/^\d{10,20}$/.test(snaptoPhoneId)) {
        throw new functions.https.HttpsError('invalid-argument', 'Phone Number ID should be 10–20 digits.');
    }
    if (!templateName || !TEMPLATE_NAME_RE.test(templateName)) {
        throw new functions.https.HttpsError('invalid-argument', 'Enter the invoice template name (lowercase letters, numbers and _).');
    }
    for (const t of [reminderTemplateName, stockAlertTemplateName]) {
        if (t && !TEMPLATE_NAME_RE.test(t)) {
            throw new functions.https.HttpsError('invalid-argument', `"${t}" is not a valid template name.`);
        }
    }
    if (!/^[a-z]{2}(_[A-Z]{2})?$/.test(language)) {
        throw new functions.https.HttpsError('invalid-argument', 'Language should look like "en" or "en_US".');
    }

    // Pay first: details are only accepted once an official-number plan is
    // paid. A company already live on Snapto (incl. ones connected before
    // these plans existed) may still re-send changed details.
    const statusSnap = await db.doc(`companies/${companyId}/whatsappStatus/current`).get();
    const waStatus = statusSnap.exists ? statusSnap.data() : {};
    const alreadyOnSnapto = waStatus.activeTier === 'snapto' && !!waStatus.active;
    if (!alreadyOnSnapto && !isOfficialPlanLive(waStatus.officialPlan)) {
        throw new functions.https.HttpsError('failed-precondition', 'Buy an official WhatsApp plan before sending your details.');
    }

    const now = admin.firestore.FieldValue.serverTimestamp();
    const batch = db.batch();
    batch.set(db.doc(`snaptoSubmissions/${companyId}`), {
        snaptoApiKey, snaptoPhoneId, whatsappNumber,
        templateName, reminderTemplateName, stockAlertTemplateName, language,
        submittedByUid: context.auth.uid,
        submittedAt: now,
    });
    batch.set(db.doc(`whatsappActivationRequests/${companyId}`), {
        snaptoStatus: 'submitted',
        snaptoSubmittedAt: now,
    }, { merge: true });
    await batch.commit();

    return { success: true };
});

// Super-admin write path for the ONE shared Sellar WhatsApp credential used
// by every company on the 'sellar' tier.
exports.setSellarSharedWhatsappConfig = functions.https.onCall(async (data, context) => {
    if (!context.auth || !SUPER_ADMIN_UIDS.includes(context.auth.uid)) {
        throw new functions.https.HttpsError('permission-denied', 'Only Super Admins can perform this action.');
    }
    const { snaptoApiKey, snaptoPhoneId, whatsappNumber, templateName, reminderTemplateName, stockAlertTemplateName, renewalTemplateName, otpTemplateName, alertTemplateName, alertPhone, language } = data;

    await db.doc('sellarWhatsappSharedConfig/global').set({
        snaptoApiKey: snaptoApiKey || '',
        snaptoPhoneId: String(snaptoPhoneId || '').trim(),
        whatsappNumber: whatsappNumber || '',
        templateName: templateName || '',
        reminderTemplateName: reminderTemplateName || '',
        stockAlertTemplateName: stockAlertTemplateName || '',
        renewalTemplateName: renewalTemplateName || '',
        otpTemplateName: otpTemplateName || '',
        // Hot-lead and export alerts: {{1}} shop, {{2}} what happened, {{3}} its phone.
        // alertPhone is Sellar's team, for shops with no agent.
        alertTemplateName: alertTemplateName || '',
        alertPhone: String(alertPhone || '').trim(),
        language: language || 'en',
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedByUid: context.auth.uid,
    }, { merge: true });

    return { success: true };
});

// Super-admin renewal reminder to a company OWNER about their Sellar
// subscription. Always sent from Sellar's shared number — never through the
// company's own WhatsApp tier, which may itself be expired and would bill the
// company for our message. Recipient is resolved server-side from the
// company's owner so the client can't redirect it.
// renewal template order: {{1}}=owner name, {{2}}=plan name, {{3}}=expiry phrase
// ("expires on 26 Sep 2026" / "expired on 2 Jul 2026").
exports.sendRenewalReminder = functions.https.onCall(async (data, context) => {
    if (!context.auth || !SUPER_ADMIN_UIDS.includes(context.auth.uid)) {
        throw new functions.https.HttpsError('permission-denied', 'Only Super Admins can perform this action.');
    }
    const { companyId } = data || {};
    if (!companyId) throw new functions.https.HttpsError('invalid-argument', 'Missing companyId.');
    return sendRenewalReminderTo(companyId, context.auth.uid);
});

/** Sends the renewal message to a company's owner and logs it. `sentBy` is a super admin's uid or "schedule". */
async function sendRenewalReminderTo(companyId, sentBy) {
    const [sharedSnap, companySnap, ownerSnap] = await Promise.all([
        db.doc('sellarWhatsappSharedConfig/global').get(),
        db.doc(`companies/${companyId}`).get(),
        db.collection(`companies/${companyId}/users`).where('role', 'in', ['Owner', 'owner']).limit(1).get(),
    ]);

    const shared = sharedSnap.exists ? sharedSnap.data() : {};
    if (!shared.snaptoApiKey || !shared.renewalTemplateName) {
        throw new functions.https.HttpsError('failed-precondition', 'Renewal template is not configured in Sellar shared WhatsApp settings.');
    }
    if (!companySnap.exists) throw new functions.https.HttpsError('not-found', 'Company not found.');

    const company = companySnap.data();
    const owner = ownerSnap.empty ? {} : ownerSnap.docs[0].data();

    const rawPhone = owner.phoneNumber || company.ownerPhoneNumber || '';
    let to = String(rawPhone).replace(/\D/g, '');
    if (to.length === 10) to = `91${to}`;
    if (to.length < 11) {
        throw new functions.https.HttpsError('failed-precondition', 'Company owner has no valid phone number.');
    }

    const expiry = company.expiryDate && company.expiryDate.toDate ? company.expiryDate.toDate() : null;
    const expiryStr = expiry
        ? expiry.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })
        : null;
    const expiryPhrase = !expiryStr
        ? 'is due for renewal'
        : expiry.getTime() < Date.now() ? `expired on ${expiryStr}` : `expires on ${expiryStr}`;
    const planName = String(company.pack || 'Sellar').toUpperCase().replace(/_/g, ' ');
    const templateVariables = [owner.name || company.name || 'Customer', planName, expiryPhrase];

    const logRef = db.collection('renewalReminders').doc();
    const logBase = {
        companyId, to, templateVariables,
        sentByUid: sentBy,
        sentAt: admin.firestore.FieldValue.serverTimestamp(),
    };

    try {
        const response = await axios.post(
            'https://app.snapto.ai/api/v1/whatsapp/sendMessage',
            {
                templateName: shared.renewalTemplateName,
                language: shared.language || 'en',
                to,
                templateVariables,
            },
            {
                headers: {
                    'Content-Type': 'application/json',
                    'x-api-key': shared.snaptoApiKey,
                    ...(shared.snaptoPhoneId ? { 'x-phone-id': shared.snaptoPhoneId } : {}),
                },
            }
        );
        const waMessageId = (response.data && response.data.waMessageId) || null;
        await logRef.set({ ...logBase, status: 'sent', waMessageId, errorDetail: null });
        await db.doc(`companies/${companyId}`).set(
            { lastRenewalReminderAt: admin.firestore.FieldValue.serverTimestamp() },
            { merge: true }
        );
        return { success: true, waMessageId, to };
    } catch (err) {
        const errData = err.response && err.response.data;
        const errorDetail = (errData && (errData.detail || (errData.error && errData.error.message))) || err.message || 'Unknown error';
        await logRef.set({ ...logBase, status: 'failed', waMessageId: null, errorDetail });
        throw new functions.https.HttpsError('internal', `Failed to send reminder: ${errorDetail}`);
    }
}

// Paid shops hear about their renewal 15, 7, 3 and 1 days before the plan ends.
// Free shops have no end date. A shop already messaged today (by hand) is skipped.
exports.dailyRenewalReminders = functions.runWith({ timeoutSeconds: 540, memory: "512MB" })
    .pubsub.schedule("0 9 * * *").timeZone("Asia/Kolkata")
    .onRun(async () => {
        const shared = (await db.doc('sellarWhatsappSharedConfig/global').get()).data() || {};
        if (!shared.snaptoApiKey || !shared.renewalTemplateName) {
            console.warn("Renewal reminders skipped: the renewal template isn't set up in WhatsApp Setup.");
            return null;
        }
        const now = new Date();
        const last = new Date(now.getTime() + (Math.max(...freePlan.REMINDER_DAYS) + 1) * freePlan.DAY_MS);
        const due = await db.collection('companies')
            .where('expiryDate', '>=', admin.firestore.Timestamp.fromDate(now))
            .where('expiryDate', '<=', admin.firestore.Timestamp.fromDate(last)).get();
        const count = { sent: 0, failed: 0 };
        for (const doc of due.docs) {
            const c = doc.data();
            if (!freePlan.REMINDER_DAYS.includes(freePlan.istDaysUntil(c.expiryDate.toDate(), now))) continue;
            if (c.pack === LITE_PACK || c.isTrial === true || c.validity === 'inactive' || c.isTestAccount === true) continue;
            const lastAt = c.lastRenewalReminderAt && c.lastRenewalReminderAt.toDate ? c.lastRenewalReminderAt.toDate() : null;
            if (lastAt && freePlan.istDayKey(lastAt) === freePlan.istDayKey(now)) continue;
            try {
                await sendRenewalReminderTo(doc.id, 'schedule');
                count.sent++;
            } catch (e) {
                count.failed++;
                console.error('Renewal reminder failed:', doc.id, e.message);
            }
        }
        console.log(`Renewal reminders: ${count.sent} sent, ${count.failed} failed`);
        return null;
    });

// One-off migration: carries forward any company that had already self-
// entered a Snapto key into settings/bill (the old self-serve Bill Settings
// UI, now removed) into the new admin-managed adminWhatsappConfig +
// whatsappStatus/current shape, so nobody's working connection silently
// breaks when the Bill Settings UI disappears. Safe to call more than once —
// only touches companies that still have a legacy snaptoApiKey field.
// Super-admin triggers this manually once (Firebase console's callable-
// function tester, or a temporary button); it is NOT wired to run on its own.
exports.migrateLegacySnaptoConfig = functions.https.onCall(async (data, context) => {
    if (!context.auth || !SUPER_ADMIN_UIDS.includes(context.auth.uid)) {
        throw new functions.https.HttpsError('permission-denied', 'Only Super Admins can perform this action.');
    }

    const companiesSnap = await db.collection('companies').get();
    const migratedCompanyIds = [];

    for (const companyDoc of companiesSnap.docs) {
        const companyId = companyDoc.id;
        const billSettingsSnap = await db.doc(`companies/${companyId}/settings/bill`).get();
        if (!billSettingsSnap.exists) continue;

        const billData = billSettingsSnap.data();
        if (!billData.snaptoApiKey || !billData.snaptoTemplateName) continue;

        const configRef = db.doc(`adminWhatsappConfig/${companyId}`);
        const statusRef = db.doc(`companies/${companyId}/whatsappStatus/current`);

        await db.runTransaction(async (tx) => {
            tx.set(configRef, {
                tier: 'snapto',
                active: true,
                snaptoApiKey: billData.snaptoApiKey,
                whatsappNumber: billData.whatsappNumber || '',
                templateName: billData.snaptoTemplateName || '',
                reminderTemplateName: billData.snaptoReminderTemplateName || '',
                stockAlertTemplateName: billData.snaptoStockAlertTemplateName || '',
                language: billData.snaptoLanguage || 'en',
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                updatedByUid: context.auth.uid,
                migratedFromBillSettings: true,
            }, { merge: true });
            tx.set(statusRef, {
                activeTier: 'snapto',
                active: true,
                sellarPlan: null,
            }, { merge: true });
        });

        migratedCompanyIds.push(companyId);
    }

    return { success: true, migratedCount: migratedCompanyIds.length, companyIds: migratedCompanyIds };
});

exports.getPublicCatalogue = functions.https.onRequest(async (req, res) => {
    const host = req.hostname;
    const slug = host.split('.')[0];

    if (['app', 'www', 'api', 'admin'].includes(slug)) {
        res.status(404).send("Not a merchant subdomain");
        return;
    }

    try {
        const storeDoc = await db.collection("public_catalogues").doc(slug).get();
        if (!storeDoc.exists) {
            res.status(404).send("Store not found");
            return;
        }
        res.set('Cache-Control', 'public, max-age=0, must-revalidate');
        res.status(200).json(storeDoc.data());
    } catch (error) {
        console.error("Error fetching catalogue:", error);
        res.status(500).send("Internal Server Error");
    }
});

// Server-side, CDN-cacheable equivalent of getItemGroupsByCompany() +
// getItemsByCompany() (src/lib/ItemsFirebase.ts) for the public storefront
// pages (SharedCatalouge.tsx, SharedProduct.tsx). Those pages previously hit
// the Firestore client SDK directly on every anonymous page load with no
// caching at all; this puts the same reads behind Firebase Hosting's CDN so
// concurrent visitors within the cache window share one Firestore read
// instead of one each. Returns full item/group docs (not a stripped preview
// shape like getPublicItem) since the storefront needs full fields for
// cart/detail rendering.
exports.getPublicCatalogueItems = functions.https.onRequest(async (req, res) => {
    const { cId } = req.query;

    if (!cId) {
        res.status(400).json({ error: "Missing cId" });
        return;
    }

    try {
        const companyRef = db.collection("companies").doc(String(cId));

        const [itemsSnap, groupsSnap] = await Promise.all([
            companyRef.collection("items").where("isListed", "==", true).get(),
            companyRef.collection("itemGroups").get(),
        ]);
        const m = meter("getPublicCatalogueItems");
        m.read(String(cId), "items", itemsSnap);
        m.read(String(cId), "itemGroups", groupsSnap);
        await flushUsage();

        const items = itemsSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
        const itemGroups = groupsSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));

        // Shorter CDN window than getPublicItem's (1hr) since a full catalogue
        // listing's stock/listed-status changes more often than one item's
        // preview card.
        res.set(
            "Cache-Control",
            "public, max-age=30, s-maxage=300, stale-while-revalidate=600"
        );
        res.status(200).json({ items, itemGroups });
    } catch (error) {
        console.error("Error fetching public catalogue items:", error);
        res.status(500).json({ error: "Internal Server Error" });
    }
});

// Orders are hard-deleted (admin delete, and the storefront removing its
// upcoming_ draft at checkout). The web app keeps a local copy of Orders kept
// fresh by an `updatedAt` delta listener, which never sees a delete — this
// tombstone is how deletes reach it (src/Catalogue/Orders/ordersSync.ts).
// orderUpdatedAt is the deleted version's updatedAt, so a re-created
// upcoming_ draft with the same id isn't removed by an older tombstone.
// Set a Firestore TTL policy on deletedOrders.deletedAt (~120 days).
exports.onOrderDeleted = functions.firestore
    .document('companies/{companyId}/Orders/{orderId}')
    .onDelete(async (snap, context) => {
        const { companyId, orderId } = context.params;
        const data = snap.data() || {};
        try {
            await db.collection('companies').doc(companyId)
                .collection('deletedOrders').doc(orderId)
                .set({
                    deletedAt: admin.firestore.FieldValue.serverTimestamp(),
                    orderUpdatedAt: data.updatedAt || data.createdAt || null,
                });
        } catch (error) {
            console.error('Failed to write order tombstone:', companyId, orderId, error);
        }
        return null;
    });

exports.autoAwardUserReferralCredit = functions.firestore
    .document('companies/{newCompanyId}')
    .onCreate(async (snap) => {
        const newCompanyData = snap.data();
        const referral = newCompanyData.referralDetails;

        if (!referral || !referral.referrerId) return null;

        try {
            const referrerRef = db.collection('companies').doc(referral.referrerId);
            const referrerSnap = await referrerRef.get();

            if (!referrerSnap.exists) return null;

            await referrerRef.update({
                referralCredits: admin.firestore.FieldValue.increment(1)
            });

            await db.collection('creditLedger').add({
                referrerId: referral.referrerId,
                referrerName: referrerSnap.data()?.name || 'Unknown User',
                referredCompanyId: snap.id,
                referredCompanyName: newCompanyData.name || 'New Business',
                type: 'Earned',
                date: admin.firestore.FieldValue.serverTimestamp()
            });

            return true;
        } catch (error) {
            console.error("Error awarding user credit:", error);
            return null;
        }
    });

exports.autoCalculateCommissionOnExtension = functions.firestore
    .document('companies/{companyId}')
    .onUpdate(async (change) => {
        const beforeData = change.before.data();
        const afterData = change.after.data();

        const oldExpiry = beforeData.expiryDate?.toDate() || new Date(0);
        const newExpiry = afterData.expiryDate?.toDate() || new Date(0);
        if (newExpiry <= oldExpiry) return null;

        const createdAt = afterData.createdAt?.toDate();
        if (!createdAt) return null;

        const oneYearFromCreation = new Date(createdAt);
        oneYearFromCreation.setDate(oneYearFromCreation.getDate() + 365);
        if (newExpiry < oneYearFromCreation) return null;

        // The Sellar Saathi engine pays partners on shops it has given an `owner`.
        // This trigger must never pay for the same sale.
        if (afterData.owner) return null;

        const referral = afterData.referralDetails;
        if (!referral || !referral.referrerId) return null;

        const lastPaid = afterData.lastCommissionPaidAt?.toDate() || new Date(0);
        const timeSinceLastPay = new Date().getTime() - lastPaid.getTime();
        if (timeSinceLastPay < 24 * 60 * 60 * 1000) return null;

        try {
            const agentRef = db.doc(`agents/${referral.referrerId}`);
            const agentSnap = await agentRef.get();
            if (!agentSnap.exists) return null;

            const agentData = agentSnap.data() || {};
            const tier = String(agentData.tier || 'bronze').toLowerCase();
            const pack = String(afterData.pack || "").toLowerCase();
            const paidPlan = resolvePlanId(`${pack}:${afterData.planTerm || "1y"}`);
            // Within 30 days of sign-up: full commission. Later, or on a referral
            // partner's code: a one-time fee, and the shop is Sellar's from then on.
            const payout = freePlan.partnerPayout({
                pack, tier,
                planPrice: paidPlan ? paidPlan.price : 0,
                signedUpAt: createdAt,
                paidAt: afterData.paidAt?.toDate?.() || new Date(),
                isRenewal: !!beforeData.lastCommissionPaidAt || beforeData.hasPaid === true,
                isReferralPartner: agentData.kind === 'referral',
                accountOwner: afterData.accountOwner,
            });
            if (!payout) return null;

            const companyRef = change.after.ref;
            const newCommissionRef = db.collection('commissions').doc();
            const batch = db.batch();

            batch.update(agentRef, {
                unpaidBalance: admin.firestore.FieldValue.increment(payout.amount),
                totalEarned: admin.firestore.FieldValue.increment(payout.amount)
            });

            batch.update(companyRef, {
                lastCommissionPaidAt: admin.firestore.FieldValue.serverTimestamp(),
                accountOwner: payout.accountOwner
            });

            batch.set(newCommissionRef, {
                agentId: referral.referrerId,
                companyId: change.after.id,
                companyName: afterData.name || 'Referred Business',
                amount: payout.amount,
                type: payout.type,
                // false for the one-time fee: it counts toward no meter, tier or race.
                countsToward: payout.countsToward,
                tierApplied: tier,
                date: admin.firestore.FieldValue.serverTimestamp(),
                status: 'pending'
            });

            await batch.commit();
            return true;
        } catch (error) {
            console.error("Error auto-calculating commission:", error);
            return null;
        }
    });

exports.approveManualPayment = functions.https.onCall(async (data, context) => {
    // Extends any company's plan, so super admins only.
    if (!context.auth || !SUPER_ADMIN_UIDS.includes(context.auth.uid)) {
        throw new functions.https.HttpsError("permission-denied", "Super admin only.");
    }

    const { companyId, amountPaid, planDays } = data;
    if (!companyId || amountPaid === undefined || !planDays) {
        throw new functions.https.HttpsError("invalid-argument", "Missing payment details.");
    }

    try {
        const companyRef = db.doc(`companies/${companyId}`);
        const companySnap = await companyRef.get();
        if (!companySnap.exists) throw new functions.https.HttpsError("not-found", "Company not found.");

        const companyData = companySnap.data() || {};
        const batch = db.batch();

        const currentExpiry = companyData.expiryDate?.toDate() || new Date();
        const baseDate = currentExpiry > new Date() ? currentExpiry : new Date();
        const newExpiryDate = istEndOfDay(baseDate, planDays);

        batch.update(companyRef, {
            expiryDate: admin.firestore.Timestamp.fromDate(newExpiryDate),
            isTrial: false,
            validity: "active",
            ...(amountPaid > 0 ? { hasPaid: true, paidAt: admin.firestore.FieldValue.serverTimestamp() } : {}),
        });

        const referral = companyData.referralDetails;
        if (referral && referral.referrerId && amountPaid > 0) {
            if (referral.referrerType === 'agent' || referral.referrerType === 'agency') {
                const commissionAmount = amountPaid * 0.10;
                const agentRef = db.doc(`agents/${referral.referrerId}`);
                batch.update(agentRef, {
                    unpaidBalance: admin.firestore.FieldValue.increment(commissionAmount),
                    totalEarned: admin.firestore.FieldValue.increment(commissionAmount)
                });
            } else if (referral.referrerType === 'company') {
                const referrerCompanyRef = db.doc(`companies/${referral.referrerId}`);
                const referrerSnap = await referrerCompanyRef.get();
                if (referrerSnap.exists) {
                    const refData = referrerSnap.data() || {};
                    const refCurrentExpiry = refData.expiryDate?.toDate() || new Date();
                    const refBaseDate = refCurrentExpiry > new Date() ? refCurrentExpiry : new Date();
                    const refNewExpiry = istEndOfDay(refBaseDate, 30);

                    batch.update(referrerCompanyRef, {
                        expiryDate: admin.firestore.Timestamp.fromDate(refNewExpiry)
                    });
                }
            }
        }

        await batch.commit();
        return { status: "success", message: "Payment approved." };
    } catch (error) {
        console.error("Error approving payment:", error);
        throw new functions.https.HttpsError("internal", "Failed to process payment.");
    }
});

// Helper Function
async function generateUniqueReferralCode(name, phoneNumber) {
    const cleanName = (name || "USER").replace(/[^a-zA-Z]/g, '').toUpperCase();
    const cleanPhone = (phoneNumber || "0000").replace(/\D/g, '');

    const prefix = cleanName.padEnd(4, 'X').substring(0, 4);
    const suffixPrimary = cleanPhone.slice(-4).padStart(4, '0');

    let code = `${prefix}${suffixPrimary}`;
    let docRef = db.doc(`referrals/${code}`);
    let docSnap = await docRef.get();

    if (!docSnap.exists) return code;

    const suffixSecondary = cleanPhone.substring(0, 4).padEnd(4, '0');
    code = `${prefix}${suffixSecondary}`;
    docRef = db.doc(`referrals/${code}`);
    docSnap = await docRef.get();

    if (!docSnap.exists) return code;
    return `${prefix}${Math.floor(1000 + Math.random() * 9000)}`;
}

exports.registerAgentProfile = functions.https.onCall(async (data) => {
    const { email, password, name, phoneNumber, isAgency } = data;
    if (!email || !password || !name) throw new functions.https.HttpsError("invalid-argument", "Missing required fields.");

    try {
        const role = isAgency ? "agency" : "agent";
        const ownReferralCode = await generateUniqueReferralCode(name, phoneNumber);

        const userRecord = await admin.auth().createUser({ email, password, displayName: name });
        await admin.auth().setCustomUserClaims(userRecord.uid, { role });

        const batch = db.batch();
        batch.set(db.doc(`agents/${userRecord.uid}`), {
            name, email, phoneNumber: phoneNumber || '', role, isAgency,
            ownReferralCode, unpaidBalance: 0, totalEarned: 0, minPayoutLimit: 500, upiId: "",
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        batch.set(db.doc(`referrals/${ownReferralCode}`), {
            ownerId: userRecord.uid, type: role, usageCount: 0,
            createdAt: admin.firestore.FieldValue.serverTimestamp()
        });

        await batch.commit();
        return { status: "success", uid: userRecord.uid, role };
    } catch (error) {
        if (error.code === 'auth/email-already-exists') throw new functions.https.HttpsError("already-exists", "Email already in use.");
        throw new functions.https.HttpsError("internal", "Registration failed.");
    }
});

exports.generateMyReferralCode = functions.https.onCall(async (data, context) => {
    if (!context.auth) throw new functions.https.HttpsError("unauthenticated", "Must be logged in.");
    const { companyId } = data;
    if (!companyId) throw new functions.https.HttpsError("invalid-argument", "Company ID is required.");

    try {
        const companyRef = db.doc(`companies/${companyId}`);
        const companySnap = await companyRef.get();
        if (!companySnap.exists) throw new functions.https.HttpsError("not-found", "Company not found.");

        const companyData = companySnap.data() || {};
        if (companyData.ownReferralCode) return { status: "exists", referralCode: companyData.ownReferralCode };
        if (companyData.ownerUID !== context.auth.uid) throw new functions.https.HttpsError("permission-denied", "Only owner can generate code.");

        const userSnap = await db.doc(`companies/${companyId}/users/${companyData.ownerUID}`).get();
        const ownerName = userSnap.exists ? userSnap.data()?.name : "USER";

        const ownReferralCode = await generateUniqueReferralCode(ownerName, companyData.ownerPhoneNumber);

        const batch = db.batch();
        batch.update(companyRef, { ownReferralCode });
        batch.set(db.doc(`referrals/${ownReferralCode}`), {
            ownerId: companyId, type: "company", usageCount: 0,
            createdAt: admin.firestore.FieldValue.serverTimestamp()
        });
        await batch.commit();

        return { status: "success", referralCode: ownReferralCode };
    } catch (error) {
        throw new functions.https.HttpsError("internal", "Could not generate code.");
    }
});

// --- Sign-up helpers: shared by the live form check and the registration itself,
// so anything the form says is fine is exactly what registration accepts. ---
const SIGNUP_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function findReferral(code) {
    const cleanCode = String(code || '').trim().toUpperCase();
    if (!cleanCode) return null;
    const agentQuery = await db.collection('agents').where('ownReferralCode', '==', cleanCode).limit(1).get();
    if (!agentQuery.empty) return { referrerId: agentQuery.docs[0].id, code: cleanCode, type: 'agent' };
    const compQuery = await db.collection('companies').where('ownReferralCode', '==', cleanCode).limit(1).get();
    if (!compQuery.empty) return { referrerId: compQuery.docs[0].id, code: cleanCode, type: 'company' };
    return null;
}

async function isEmailRegistered(email) {
    try {
        await admin.auth().getUserByEmail(email);
        return true;
    } catch (error) {
        if (error.code === 'auth/user-not-found') return false;
        throw error;
    }
}

// Live checks for the sign-up form. Each field is optional; only what's sent is checked.
exports.checkSignupDetails = functions.https.onCall(async (data) => {
    const email = String(data?.email || '').trim().toLowerCase();
    const referralCode = String(data?.referralCode || '').trim();
    const phone = data?.phone ? normalizeIndianMobile(data.phone) : null;
    const gstin = data?.gstin ? normalizeGstin(data.gstin) : '';
    const result = {};
    try {
        if (email) result.emailTaken = SIGNUP_EMAIL_RE.test(email) ? await isEmailRegistered(email) : false;
        if (referralCode) result.referralValid = !!(await findReferral(referralCode));
        if (phone) result.phoneTaken = !!(await findSignupDuplicate({ phone }));
        if (gstin.length === 15) result.gstinTaken = !!(await findSignupDuplicate({ gstin }));
        return result;
    } catch (error) {
        console.error("checkSignupDetails failed:", error.code, error.message);
        throw new functions.https.HttpsError("internal", "Could not check the details right now.");
    }
});

/** A row for Super admin → Alerts & flags. Flags are for a look; they never block. */
function flagRow({ type, companyId, companyName, ownerPhone, matchedCompanyId, agentId, reason }) {
    return {
        type, companyId, companyName: companyName || '', ownerPhone: ownerPhone || '',
        matchedCompanyId: matchedCompanyId || null, agentId: agentId || null, reason,
        status: 'open', createdAt: admin.firestore.FieldValue.serverTimestamp(),
    };
}

/** Reasons to look at a new shop: it repeats another shop, or is linked to its own agent. */
async function signupFlags({ phone, name, pincode, deviceId, agentId }) {
    const np = nameKey(name, pincode);
    const [npSnap, devSnap, agentSnap, agentDevices] = await Promise.all([
        np ? signupIndexRef('np', np).get() : null,
        deviceId ? signupIndexRef('dev', deviceId).get() : null,
        agentId ? db.doc(`agents/${agentId}`).get() : null,
        agentId && deviceId ? db.doc(`partnerDevices/${agentId}`).get() : null,
    ]);
    const flags = [];
    if (npSnap && npSnap.exists) {
        flags.push({ type: 'possible_duplicate', matchedCompanyId: npSnap.data().companyId, reason: 'Same shop name and pincode' });
    }
    if (devSnap && devSnap.exists) {
        flags.push({ type: 'same_device', matchedCompanyId: devSnap.data().companyId, reason: 'Signed up on the same phone or browser as another shop' });
    }
    if (agentSnap && agentSnap.exists && normalizeIndianMobile(agentSnap.data().phoneNumber) === phone) {
        flags.push({ type: 'agent_phone', reason: "Uses its agent's own phone number" });
    }
    if (agentDevices && agentDevices.exists && (agentDevices.data().deviceIds || []).includes(deviceId)) {
        flags.push({ type: 'agent_device', reason: "Signed up on its agent's phone or browser" });
    }
    return flags;
}

// Sign-ups with an agent's code count inside their 50 new leads a day. Same counter
// as leads they add in the Sellar Saathi CRM.
const agentDayRef = (agentId) => db.doc(`agents/${agentId}/crmDays/${freePlan.istDayKey(new Date())}`);
async function takeAgentSignupSlot(agentId) {
    const ref = agentDayRef(agentId);
    await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const added = (snap.exists && Number(snap.data().added)) || 0;
        if (added >= freePlan.AGENT_SIGNUPS_PER_DAY) {
            throw new functions.https.HttpsError('failed-precondition', 'AGENT_DAILY_LIMIT');
        }
        tx.set(ref, { added: added + 1, day: ref.id }, { merge: true });
    });
    return ref;
}

exports.registerCompanyAndUser = functions.https.onCall(async (data) => {
    const { password, name, phoneNumber, role, salesSettings, catalogueSalesSettings, referralCode } = data;
    const email = String(data.email || '').trim().toLowerCase();
    const businessData = data.businessData || {};
    if (!email || !SIGNUP_EMAIL_RE.test(email) || !password || password.length < 6 || !name || !role) {
        throw new functions.https.HttpsError("invalid-argument", "Missing required fields.");
    }

    // Validate everything before creating anything, so a rejected sign-up leaves nothing behind.
    let referralDetails = null;
    const phone = normalizeIndianMobile(phoneNumber);
    const deviceId = /^[A-Za-z0-9-]{8,64}$/.test(String(data.deviceId || '')) ? String(data.deviceId) : null;
    let otpRef = null;
    let flags = [];
    let agentId = null;
    try {
        if (!phone) throw new functions.https.HttpsError("invalid-argument", "Invalid phone.");
        // The phone must be proved by WhatsApp OTP, when that is switched on and set up.
        if (SIGNUP_OTP_ENABLED && await sharedOtpConfig()) {
            otpRef = phoneOtpRef('signup', phone);
            const otpSnap = await otpRef.get();
            const otp = otpSnap.exists ? otpSnap.data() : null;
            const token = String(data.otpToken || '');
            if (!token || !otp || !otp.tokenHash || otp.tokenHash !== sha256(token) || Date.now() > otp.tokenExpiresAtMs) {
                throw new functions.https.HttpsError("failed-precondition", "PHONE_NOT_VERIFIED");
            }
        }
        if (referralCode) {
            referralDetails = await findReferral(referralCode);
            if (!referralDetails) throw new functions.https.HttpsError("invalid-argument", "Invalid referral code.");
        }
        if (await isEmailRegistered(email)) {
            throw new functions.https.HttpsError("already-exists", "Email registered.");
        }
        // One shop per phone and per GSTIN. A same-name shop at the same
        // pincode is only flagged for a look, never refused.
        const dup = await findSignupDuplicate({ phone, gstin: businessData.gstin });
        if (dup) throw duplicateError(dup);
        agentId = referralDetails && referralDetails.type === 'agent' ? referralDetails.referrerId : null;
        flags = await signupFlags({ phone, name: businessData.businessName, pincode: businessData.postalCode, deviceId, agentId });
    } catch (error) {
        if (error instanceof functions.https.HttpsError) throw error;
        console.error("registerCompanyAndUser pre-check failed:", error.code, error.message, error);
        throw new functions.https.HttpsError("unavailable", "Registration failed.");
    }

    let createdUid = null;
    let agentDay = null;
    try {
        if (agentId) agentDay = await takeAgentSignupSlot(agentId);
        const counterRef = db.doc("CompanyID/counter");
        const newNumber = await db.runTransaction(async (t) => {
            const counterDoc = await t.get(counterRef);
            const current = counterDoc.exists ? counterDoc.data()?.currentNumber : 1000;
            const nextNumber = current + 1;
            t.set(counterRef, { currentNumber: nextNumber }, { merge: true });
            return nextNumber;
        });

        const newCompanyId = `CMP-${String(newNumber).padStart(4, "0")}`;
        const userRecord = await admin.auth().createUser({ email, password, displayName: name });
        createdUid = userRecord.uid;
        await admin.auth().setCustomUserClaims(userRecord.uid, { companyId: newCompanyId, role });

        // Every new shop gets the full Enterprise plan for SIGNUP_TRIAL_DAYS, to the
        // end of that IST day, then moves to the free plan (Enterprise Lite) by
        // itself: freeAfterTrialAt marks it for moveSignupTrialToFree. A payment
        // before then keeps it on the paid plan.
        const trialEnd = admin.firestore.Timestamp.fromDate(istEndOfDay(new Date(), freePlan.SIGNUP_TRIAL_DAYS));
        const batch = db.batch();
        batch.set(db.doc(`companies/${newCompanyId}`), {
            name: businessData.businessName || name, createdAt: admin.firestore.FieldValue.serverTimestamp(),
            ownerUID: userRecord.uid, ownerPhoneNumber: phoneNumber || '', pack: "enterprise",
            validity: "active", expiryDate: trialEnd, isTrial: true, freeAfterTrialAt: trialEnd,
            hasPaid: false, referralDetails
        });
        batch.set(db.doc(`companies/${newCompanyId}/usage/totals`), { items: 0 });
        signupIndexEntries(newCompanyId, { phone, gstin: businessData.gstin, name: businessData.businessName, pincode: businessData.postalCode, deviceId })
            .forEach(({ ref, unique, data: row }) => (unique ? batch.create(ref, row) : batch.set(ref, row)));
        flags.forEach((f) => batch.set(db.collection('flags').doc(), flagRow({
            ...f, companyId: newCompanyId, companyName: businessData.businessName || name, ownerPhone: phoneNumber, agentId,
        })));
        if (otpRef) batch.update(otpRef, { tokenHash: null, usedByCompanyId: newCompanyId });
        batch.set(db.doc(`companies/${newCompanyId}/users/${userRecord.uid}`), {
            name, phoneNumber: phoneNumber || '', email, createdAt: admin.firestore.FieldValue.serverTimestamp(), role, companyId: newCompanyId
        });
        batch.set(db.doc(`companies/${newCompanyId}/business_info/${newCompanyId}`), {
            ...businessData, companyId: newCompanyId, ownerUID: userRecord.uid, phoneNumber: phoneNumber || "",
            email: email || "", createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        batch.set(db.doc(`companies/${newCompanyId}/settings/sales-settings`), {
            settingType: 'sales', companyId: newCompanyId, ...(salesSettings || {})
        });
        batch.set(db.doc(`companies/${newCompanyId}/settings/catalogue-sales-settings`), {
            settingType: 'catalogueSales', companyId: newCompanyId, ...(catalogueSalesSettings || {})
        });

        await batch.commit();
        return { status: "success", userId: userRecord.uid, companyId: newCompanyId };
    } catch (error) {
        console.error("registerCompanyAndUser failed:", error.code, error.message, error);
        // Roll back a half-made account (login created, company not written). Left in
        // place, every retry would hit "Email registered" with no company to log into.
        if (createdUid) {
            await admin.auth().deleteUser(createdUid).catch((e) =>
                console.error("registerCompanyAndUser rollback failed:", createdUid, e.message));
        }
        if (agentDay) await agentDay.update({ added: admin.firestore.FieldValue.increment(-1) }).catch(() => { });
        if (error instanceof functions.https.HttpsError) throw error;
        if (error.code === 'auth/email-already-exists') throw new functions.https.HttpsError("already-exists", "Email registered.");
        // A signupIndex row was taken by a sign-up that finished a moment earlier
        if (error.code === 6) throw new functions.https.HttpsError("already-exists", "This mobile number or GSTIN already has a Sellar account. Log in to it instead.");
        if (error.code === 'auth/invalid-email') throw new functions.https.HttpsError("invalid-argument", "Invalid email.");
        if (error.code === 'auth/invalid-password') throw new functions.https.HttpsError("invalid-argument", "Invalid password.");
        throw new functions.https.HttpsError("internal", "Registration failed.");
    }
});

exports.inviteUserToCompany = functions.https.onCall(async (data, context) => {
    if (!context.auth || !context.auth.token.companyId) throw new functions.https.HttpsError("unauthenticated", "Auth required.");
    const { email, password, fullName, phoneNumber, role } = data;
    const companyId = context.auth.token.companyId;

    if (!email || !password || !fullName || !role) throw new functions.https.HttpsError("invalid-argument", "Missing fields.");

    // The free plan is owner only: staff logins are a paid feature.
    const [companySnap, callerSnap] = await Promise.all([
        db.doc(`companies/${companyId}`).get(),
        db.doc(`companies/${companyId}/users/${context.auth.uid}`).get(),
    ]);
    const company = companySnap.data() || {};
    if (String(company.pack || '') === LITE_PACK) {
        throw new functions.https.HttpsError("failed-precondition", "FREE_PLAN_OWNER_ONLY");
    }
    // The owner adds staff, or a role given "Add users". Only an owner adds an owner.
    const callerRole = String((callerSnap.data() || {}).role || '');
    const isOwner = company.ownerUID === context.auth.uid || callerRole.toLowerCase() === 'owner';
    if (!isOwner) {
        const perms = callerRole ? ((await db.doc(`companies/${companyId}/permissions/${callerRole}`).get()).data() || {}).allowedPermissions : null;
        // Old docs hold the list as a JSON string; includes() works on both.
        if (!perms || !perms.includes('CreateUsers')) {
            throw new functions.https.HttpsError("permission-denied", "Only the owner can add users. Ask them to give your role permission.");
        }
        if (String(role).toLowerCase() === 'owner') {
            throw new functions.https.HttpsError("permission-denied", "Only an owner can add another owner.");
        }
    }

    try {
        const userRecord = await admin.auth().createUser({ email, password, displayName: fullName });
        await admin.auth().setCustomUserClaims(userRecord.uid, { companyId, role });

        await db.doc(`companies/${companyId}/users/${userRecord.uid}`).set({
            name: fullName, phoneNumber: phoneNumber || '', email, role,
            createdAt: admin.firestore.FieldValue.serverTimestamp(), companyId
        });

        return { status: "success", userId: userRecord.uid };
    } catch (error) {
        throw new functions.https.HttpsError("internal", error.message);
    }
});
exports.getPublicItem = functions
    .region("us-central1")
    .https.onRequest(async (req, res) => {
        const { cId, itemId } = req.query;

        if (!cId || !itemId) {
            res.status(400).json({ error: "Missing cId or itemId" });
            return;
        }

        try {
            const itemRef = db
                .collection("companies")
                .doc(String(cId))
                .collection("items")
                .doc(String(itemId));

            const itemSnap = await itemRef.get();
            meter("getPublicItem").read(String(cId), "items", 1);
            await flushUsage();

            if (!itemSnap.exists) {
                res.status(404).json({ error: "Item not found" });
                return;
            }

            const data = itemSnap.data();

            // Only expose what's needed for a preview card — never the full doc.
            const mrp = Number(data.mrp || 0);
            const salesPrice = Number(data.salesPrice || 0);
            const discount = Number(data.discount || 0);

            let salePrice = 0;
            if (mrp > 0 && salesPrice > 0) {
                salePrice = salesPrice;
            } else if (salesPrice > 0) {
                salePrice = salesPrice * (1 - discount / 100);
            } else if (mrp > 0) {
                salePrice = mrp * (1 - discount / 100);
            }
            salePrice = Math.round((salePrice + Number.EPSILON) * 100) / 100;

            const publicItem = {
                id: itemSnap.id,
                name: data.name || "Product",
                imageUrl: data.imageUrl || null,
                mrp,
                salePrice,
                isListed: data.isListed ?? false,
            };

            // Cache like getPublicCatalogue: short browser cache, longer CDN cache.
            res.set(
                "Cache-Control",
                "public, max-age=60, s-maxage=3600, stale-while-revalidate=600"
            );
            res.status(200).json(publicItem);
        } catch (error) {
            console.error("Error fetching public item:", error);
            res.status(500).json({ error: "Internal Server Error" });
        }
    });

// Must match generateSlug() in Shop.tsx / SharedProduct.tsx — category links
// carry the slugified group name, not the group id.
function slugify(name) {
    return String(name || "")
        .toLowerCase()
        .trim()
        .replace(/\s+/g, "-")
        .replace(/[^a-z0-9-]/g, "");
}

// Link-preview (og:*) data for whole-catalogue and single-category share
// links, consumed by the App Hosting server (index.js) when a crawler like
// WhatsApp fetches the page. Company is identified by `cId`, or by `sub`
// (merchant subdomain, resolved via domainAliases like the storefront does).
// `cat` is the category slug from the URL path; omit it for the whole store.
exports.getPublicPreview = functions
    .region("us-central1")
    .https.onRequest(async (req, res) => {
        const { cId, sub, cat } = req.query;

        if (!cId && !sub) {
            res.status(400).json({ error: "Missing cId or sub" });
            return;
        }

        const m = meter("getPublicPreview");
        try {
            let companyId = cId ? String(cId) : null;
            if (!companyId) {
                const snap = await db.collection("companies")
                    .where("domainAliases", "array-contains", String(sub).toLowerCase())
                    .limit(1)
                    .get();
                m.read(snap.empty ? null : snap.docs[0].id, "companies", snap);
                if (snap.empty) {
                    await flushUsage();
                    res.status(404).json({ error: "Store not found" });
                    return;
                }
                companyId = snap.docs[0].id;
            }

            const companyRef = db.collection("companies").doc(companyId);
            const infoSnap = await companyRef.collection("business_info").doc(companyId).get();
            m.read(companyId, "business_info", 1);
            const info = infoSnap.exists ? infoSnap.data() : {};

            const businessName = info.businessName || "Catalogue";
            const logoUrl = info.companyLogo || null;

            let preview = {
                title: businessName,
                description: info.brandingText || `Browse the full catalogue of ${businessName}`,
                imageUrl: logoUrl,
            };

            if (cat) {
                const catKey = String(cat).toLowerCase();
                const groupsSnap = await companyRef.collection("itemGroups").get();
                m.read(companyId, "itemGroups", groupsSnap);
                const group = groupsSnap.docs.find(
                    (d) => slugify(d.data().name) === catKey || d.id === String(cat)
                );

                if (group) {
                    const g = group.data();
                    let imageUrl = g.imageUrl || null;

                    // No category image set — use the first listed item in it that has one.
                    if (!imageUrl) {
                        const itemsRef = companyRef.collection("items");
                        const [byId, byIds] = await Promise.all([
                            itemsRef.where("itemGroupId", "==", group.id).limit(25).get(),
                            itemsRef.where("itemGroupIds", "array-contains", group.id).limit(25).get(),
                        ]);
                        m.read(companyId, "items", byId);
                        m.read(companyId, "items", byIds);
                        const withImage = [...byId.docs, ...byIds.docs]
                            .map((d) => d.data())
                            .find((i) => i.isListed && i.imageUrl);
                        imageUrl = withImage ? withImage.imageUrl : null;
                    }

                    preview = {
                        title: `${g.name} | ${businessName}`,
                        description: g.description || `Explore ${g.name} from ${businessName}`,
                        imageUrl: imageUrl || logoUrl,
                    };
                }
            }

            await flushUsage();
            res.set(
                "Cache-Control",
                "public, max-age=60, s-maxage=3600, stale-while-revalidate=600"
            );
            res.status(200).json(preview);
        } catch (error) {
            console.error("Error fetching public preview:", error);
            await flushUsage();
            res.status(500).json({ error: "Internal Server Error" });
        }
    });

// =========================================================
// Public storefront bundle (buyer-facing catalogue viewer)
// =========================================================

// Everything the public storefront pages (StorePage / CategoryPage /
// CheckOut) need for first paint, in ONE cacheable HTTP response — instead of
// the client SDK's serial waterfall of Firestore reads over a WebChannel
// stream (domain lookup -> items + groups -> business_info -> settings ->
// pinned), which is what stalled / white-screened on flaky mobile networks
// and in-app browsers. Buyers reach it at /api/storefront on both hosts:
//   - Firebase Hosting (app.sellar.in): firebase.json rewrite, CDN-cached
//   - App Hosting (<sub>.sellar.in): index.js proxies it, resolving the
//     tenant from the Host header, with its own in-memory cache on top
// Tenant is `sub` (merchant subdomain, resolved via domainAliases exactly like
// getPublicPreview and the storefront pages) or `cId` (company doc id, legacy
// /catalogue/<id> links). Returns docs the anonymous client SDK can already
// read under firestore.rules, minus what's in STOREFRONT_BUSINESS_FIELDS' note.
const STOREFRONT_SUB_RE = /^[a-z0-9-]{1,63}$/;
const STOREFRONT_CID_RE = /^[A-Za-z0-9_-]{1,128}$/;
// Short CDN window so a merchant's edits show up within ~10 seconds.
// No stale-while-revalidate: it made both the CDN and the browser serve the
// old copy first and only refresh in the background.
const STOREFRONT_CACHE_CONTROL = "public, max-age=0, s-maxage=10";
// Free stores can't edit a store design, so a longer CDN window costs their
// owners little and keeps each visitor from costing Firestore reads.
const STOREFRONT_LITE_CACHE_CONTROL = "public, max-age=0, s-maxage=300";

const createdAtMillis = (doc) => {
    const t = doc.get("createdAt");
    if (t && typeof t.toMillis === "function") return t.toMillis();
    const d = t ? new Date(t).getTime() : NaN;
    return Number.isNaN(d) ? Number.MAX_SAFE_INTEGER : d;
};
const STOREFRONT_DOMAIN_TTL_MS = 5 * 60 * 1000;
const STOREFRONT_MISS_TTL_MS = 60 * 1000;
// A cached payload is trusted for STOREFRONT_VERSION_CHECK_MS. After that the
// next request reads only the shop's storefront_version doc (1 read) and
// reloads the whole catalogue (~1 read per listed item) only if the version
// changed — the triggers below bump it on every storefront-relevant write.
// STOREFRONT_PAYLOAD_MAX_AGE_MS is the safety net: a bump that failed (e.g.
// contention during a bulk import) is healed by a full reload at that age.
const STOREFRONT_VERSION_CHECK_MS = 10 * 1000;
const STOREFRONT_PAYLOAD_MAX_AGE_MS = 15 * 60 * 1000;
const STOREFRONT_VERSION_DOC = "storefront_version";
const STOREFRONT_CACHE_MAX = 200;
// The business_info fields a storefront shows. That doc also holds private
// settings such as the merchant's botMasterToken, which must never go out in
// this public, CDN-cached response. Keep in step with StorefrontBusinessInfo
// in src/Catalogue/storefront/storefrontClient.ts.
const STOREFRONT_BUSINESS_FIELDS = [
    "businessName", "companyLogo", "phoneNumber", "whatsappNumber", "email",
    "streetAddress", "city", "state", "postalCode", "gstin",
    "instagram", "facebook", "twitter", "gmail",
    "brandingText", "businessCategory", "businessType",
];
// Per-instance caches (the "domain -> tenant" map): sub -> {companyId,
// subdomain} | null, and companyId -> payload | null.
const storefrontDomainCache = new Map();
const storefrontPayloadCache = new Map();

function ttlGet(cache, key) {
    const hit = cache.get(key);
    if (!hit) return undefined;
    if (hit.expires < Date.now()) {
        cache.delete(key);
        return undefined;
    }
    return hit.value;
}

function ttlSet(cache, key, value, ttlMs) {
    if (cache.size >= STOREFRONT_CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(key, { value, expires: Date.now() + ttlMs });
}

// Firestore values -> JSON-safe plain values. Timestamps, references and
// GeoPoints don't survive res.json() cleanly (a DocumentReference is circular).
function toPlain(value) {
    if (value === null || typeof value !== "object") return value;
    if (value instanceof admin.firestore.Timestamp) {
        return { seconds: value.seconds, nanoseconds: value.nanoseconds };
    }
    if (value instanceof admin.firestore.DocumentReference) return value.path;
    if (value instanceof admin.firestore.GeoPoint) {
        return { latitude: value.latitude, longitude: value.longitude };
    }
    if (Array.isArray(value)) return value.map(toPlain);
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = toPlain(v);
    return out;
}

function storefrontDoc(doc) {
    return { id: doc.id, ...toPlain(doc.data()) };
}

function storefrontBusinessInfo(data) {
    const out = {};
    for (const field of STOREFRONT_BUSINESS_FIELDS) {
        if (data[field] !== undefined) out[field] = toPlain(data[field]);
    }
    return out;
}

async function resolveStorefrontSub(sub, m) {
    const cached = ttlGet(storefrontDomainCache, sub);
    if (cached !== undefined) return cached;

    const snap = await db.collection("companies")
        .where("domainAliases", "array-contains", sub)
        .limit(1)
        .get();
    if (m) m.read(snap.empty ? null : snap.docs[0].id, "companies", snap);
    const value = snap.empty ? null : {
        companyId: snap.docs[0].id,
        subdomain: snap.docs[0].data().subdomain || null,
    };
    // Unknown subdomains are cached too (briefly) so a mistyped or dead link
    // can't hammer Firestore.
    ttlSet(storefrontDomainCache, sub, value, value ? STOREFRONT_DOMAIN_TTL_MS : STOREFRONT_MISS_TTL_MS);
    return value;
}

// The version token of a storefront_version doc: its last bump time, or ""
// for a shop that has never been bumped (no doc yet).
function storefrontVersionOf(snap) {
    const v = snap.exists ? snap.data().v : null;
    return v && typeof v.toMillis === "function" ? String(v.toMillis()) : "";
}

// companyId -> { value: payload | null, version, loadedAt, checkedAt }
async function loadStorefrontPayload(companyId, m) {
    const now = Date.now();
    const entry = storefrontPayloadCache.get(companyId);
    if (entry && now - entry.checkedAt < STOREFRONT_VERSION_CHECK_MS) return entry.value;

    const companyRef = db.collection("companies").doc(companyId);
    const settingsRef = companyRef.collection("settings");

    // Read the version BEFORE the catalogue: a write that lands during the
    // load bumps it past what we store, so the next check reloads.
    const versionSnap = await settingsRef.doc(STOREFRONT_VERSION_DOC).get();
    const version = storefrontVersionOf(versionSnap);

    // Unknown companies are only re-checked once STOREFRONT_MISS_TTL_MS is up.
    const maxAge = entry && entry.value === null ? STOREFRONT_MISS_TTL_MS : STOREFRONT_PAYLOAD_MAX_AGE_MS;
    if (entry && entry.version === version && now - entry.loadedAt < maxAge) {
        // Only bill a shop we know exists: cId is public input, and metering an
        // unknown id would create usage docs under a company that isn't there.
        if (m) m.read(entry.value ? companyId : null, "settings", 1);
        entry.checkedAt = now;
        return entry.value;
    }

    const [
        companySnap, infoSnap, salesSettingsSnap, pinnedCatSnap, pinnedItemsSnap,
        storePageSnap, itemSettingsSnap, groupsSnap, itemsSnap, addOnTemplatesSnap,
    ] = await Promise.all([
        companyRef.get(),
        companyRef.collection("business_info").doc(companyId).get(),
        settingsRef.doc("catalogue-sales-settings").get(),
        settingsRef.doc("pinned_categories").get(),
        settingsRef.doc("pinned_items").get(),
        settingsRef.doc("store_page").get(),
        settingsRef.doc("item-settings").get(),
        companyRef.collection("itemGroups").get(),
        companyRef.collection("items").where("isListed", "==", true).get(),
        companyRef.collection("addOnTemplates").get(),
    ]);

    if (m) {
        // An unknown companyId is billed too, but there's no shop to charge it to.
        const owner = companySnap.exists ? companyId : null;
        m.read(owner, "companies", 1);
        m.read(owner, "business_info", 1);
        m.read(owner, "settings", 6); // 5 storefront settings + storefront_version
        m.read(owner, "itemGroups", groupsSnap);
        m.read(owner, "items", itemsSnap);
        m.read(owner, "addOnTemplates", addOnTemplatesSnap);
    }

    if (!companySnap.exists) {
        rememberStorefrontPayload(companyId, null, version, now);
        return null;
    }

    // Free plan: default layout (no store design) and at most 25 live
    // products, the oldest listed first so the set doesn't shuffle.
    const isLite = (companySnap.data() || {}).pack === LITE_PACK;
    const liveItems = isLite
        ? itemsSnap.docs.slice()
            .sort((a, b) => createdAtMillis(a) - createdAtMillis(b) || a.id.localeCompare(b.id))
            .slice(0, FREE_LIMITS.liveItems)
        : itemsSnap.docs;

    const payload = {
        companyId,
        planTier: isLite ? "lite" : "paid",
        businessInfo: infoSnap.exists ? storefrontBusinessInfo(infoSnap.data()) : null,
        // Free store: always the Simple view (Detailed needs store page sections, a paid feature).
        // storefrontClient.ts applies the same rule, also to its direct-Firestore fallback.
        catalogueSettings: isLite
            ? { ...(salesSettingsSnap.exists ? toPlain(salesSettingsSnap.data()) : {}), catalogueLayout: "simple" }
            : (salesSettingsSnap.exists ? toPlain(salesSettingsSnap.data()) : null),
        pinnedCategoryIds: (pinnedCatSnap.exists && pinnedCatSnap.data().ids) || [],
        pinnedItemIds: (pinnedItemsSnap.exists && pinnedItemsSnap.data().ids) || [],
        itemGroups: groupsSnap.docs.map(storefrontDoc),
        items: liveItems.map(storefrontDoc),
        storePage: !isLite && storePageSnap.exists ? toPlain(storePageSnap.data()) : null,
        enableAddOns: itemSettingsSnap.exists && itemSettingsSnap.data().enableAddOns === true,
        addOnTemplates: addOnTemplatesSnap.docs.map((d) => ({ ...toPlain(d.data()), id: d.id })),
    };
    rememberStorefrontPayload(companyId, payload, version, now);
    return payload;
}

function rememberStorefrontPayload(companyId, value, version, now) {
    storefrontPayloadCache.delete(companyId);
    if (storefrontPayloadCache.size >= STOREFRONT_CACHE_MAX) {
        storefrontPayloadCache.delete(storefrontPayloadCache.keys().next().value);
    }
    storefrontPayloadCache.set(companyId, { value, version, loadedAt: now, checkedAt: now });
}

// ---- storefront_version bumps --------------------------------------------
// Everything loadStorefrontPayload reads, except the company doc itself (only
// its existence is used). Triggers catch every write path — the POS, imports,
// the admin and other functions — without touching client code.
const STOREFRONT_SETTINGS_DOCS = new Set([
    "catalogue-sales-settings", "pinned_categories", "pinned_items", "store_page", "item-settings",
]);

async function bumpStorefrontVersion(change, companyId, reason) {
    const m = meter("bumpStorefrontVersion");
    const companyRef = db.collection("companies").doc(companyId);
    try {
        // A delete may be part of deleteCompanyData wiping the whole shop:
        // don't re-create a doc (or usage docs) under a company that's gone.
        if (!change.after.exists) {
            const companySnap = await companyRef.get();
            if (!companySnap.exists) return null;
            m.read(companyId, "companies", 1);
        }
        await companyRef.collection("settings").doc(STOREFRONT_VERSION_DOC)
            .set({ v: admin.firestore.FieldValue.serverTimestamp() });
        m.write(companyId, "settings", 1);
    } catch (error) {
        // Contention during a burst (bulk import): a later bump in the burst
        // or STOREFRONT_PAYLOAD_MAX_AGE_MS makes up for it.
        console.warn("storefront_version bump failed:", companyId, reason, error.message);
    }
    await flushUsage();
    return null;
}

// Unlisted items are not in the storefront, so their writes (e.g. stock of a
// POS-only item) don't invalidate it. A listed<->unlisted flip does.
exports.storefrontVersionOnItem = functions.firestore
    .document("companies/{companyId}/items/{itemId}")
    .onWrite((change, context) => {
        const before = change.before.exists && change.before.data().isListed === true;
        const after = change.after.exists && change.after.data().isListed === true;
        if (!before && !after) return null;
        return bumpStorefrontVersion(change, context.params.companyId, "items");
    });

exports.storefrontVersionOnItemGroup = functions.firestore
    .document("companies/{companyId}/itemGroups/{groupId}")
    .onWrite((change, context) => bumpStorefrontVersion(change, context.params.companyId, "itemGroups"));

exports.storefrontVersionOnAddOnTemplate = functions.firestore
    .document("companies/{companyId}/addOnTemplates/{templateId}")
    .onWrite((change, context) => bumpStorefrontVersion(change, context.params.companyId, "addOnTemplates"));

exports.storefrontVersionOnBusinessInfo = functions.firestore
    .document("companies/{companyId}/business_info/{infoId}")
    .onWrite((change, context) => bumpStorefrontVersion(change, context.params.companyId, "business_info"));

// Filtered by doc id — never storefront_version itself, which would loop.
exports.storefrontVersionOnSettings = functions.firestore
    .document("companies/{companyId}/settings/{settingId}")
    .onWrite((change, context) => {
        if (!STOREFRONT_SETTINGS_DOCS.has(context.params.settingId)) return null;
        return bumpStorefrontVersion(change, context.params.companyId, context.params.settingId);
    });

// minInstances: 1 keeps one instance warm (~$3/month idle at 256 MB): buyers
// skip the cold start, and the domain/payload caches above survive between
// visits. Same name and region, so the URL (FUNCTIONS_BASE_URL, the
// firebase.json rewrite) is unchanged.
exports.getPublicStorefront = functions
    .region("us-central1")
    .runWith({ minInstances: 1 })
    .https.onRequest(async (req, res) => {
        const sub = typeof req.query.sub === "string" ? req.query.sub.toLowerCase() : null;
        const cId = typeof req.query.cId === "string" ? req.query.cId : null;
        const m = meter("getPublicStorefront");

        // Every exit goes through send(): the usage write must finish before the
        // response (gen1 functions get no CPU afterwards).
        const send = async (status, body, cacheControl) => {
            await flushUsage();
            res.set("Cache-Control", cacheControl);
            res.status(status).json(body);
        };
        const fail = (status, error) => send(status, { error }, "no-store");

        const validSub = !!sub && STOREFRONT_SUB_RE.test(sub);
        const validCId = !!cId && STOREFRONT_CID_RE.test(cId);
        if (!validSub && !validCId) {
            await fail(400, "Missing or invalid sub / cId");
            return;
        }

        try {
            let companyId = validSub ? null : cId;

            if (validSub) {
                const resolved = await resolveStorefrontSub(sub, m);
                if (!resolved) {
                    await fail(404, "Store not found");
                    return;
                }
                // An old alias: point the buyer at the merchant's current subdomain
                // (the client redirects, keeping the path).
                if (resolved.subdomain && resolved.subdomain !== sub) {
                    await send(200, { redirectToSubdomain: resolved.subdomain }, STOREFRONT_CACHE_CONTROL);
                    return;
                }
                companyId = resolved.companyId;
            }

            const payload = await loadStorefrontPayload(companyId, m);
            if (!payload) {
                await fail(404, "Store not found");
                return;
            }

            await send(200, payload, payload.planTier === "lite" ? STOREFRONT_LITE_CACHE_CONTROL : STOREFRONT_CACHE_CONTROL);
        } catch (error) {
            console.error("Error fetching public storefront:", error);
            await fail(500, "Internal Server Error");
        }
    });

// =========================================================
// Razorpay Subscription Payments + Coupons
// =========================================================

// Paid plans, pre-GST INR. Prices live in plans.json (same file as
// src/constants/plans.json, which the upgrade screen shows).
// A plan id is "{pack}:{term}", e.g. "pos_pro:3y". A bare pack ("pos_pro")
// from an older app version is the 1-year plan.
function resolvePlanId(planId) {
    const [pack, term = "1y"] = String(planId || "").split(":");
    const plan = PLAN_CATALOG.plans[pack];
    const price = plan && plan.prices[term];
    const days = PLAN_CATALOG.termDays[term];
    if (!price || !days) return null;
    return { pack, term, days, price, name: plan.name };
}

// WhatsApp message-quota plans — mirrors SELLAR_WHATSAPP_PLANS and
// OFFICIAL_WHATSAPP_PLANS in src/Pages/Additional/Whatsapp/SellarWhatsappPlans.ts.
// A completely separate product from the subscription plans above: never
// touches the company's expiry/pack. On a successful payment paymentWebhook.ts
// activates the plan straight onto the company's WhatsApp status.
//   kind 'sellar'   — sent from Sellar's shared number; payment switches the
//                     company onto that tier immediately.
//   kind 'official' — the company's own number via its own Snapto account;
//                     payment only records the plan (whatsappStatus.officialPlan),
//                     the company still has to finish the setup guide.
const WHATSAPP_PLANS = {
    sellar_10k: { kind: 'sellar', price: 1500, quota: 10000 },
    sellar_25k: { kind: 'sellar', price: 3500, quota: 25000 },
    sellar_50k: { kind: 'sellar', price: 6800, quota: 50000 },
    official_10k: { kind: 'official', price: 2500, quota: 10000 },
    official_25k: { kind: 'official', price: 5000, quota: 25000 },
    official_50k: { kind: 'official', price: 8500, quota: 50000 },
};

// A paid official-number plan that is still usable. Companies connected to
// Snapto before these plans existed have no officialPlan at all and are left
// alone (see sendCompanyTemplate).
function isOfficialPlanLive(plan) {
    if (!plan || plan.status !== 'active') return false;
    const exp = plan.expiresAt && plan.expiresAt.toDate ? plan.expiresAt.toDate() : null;
    return !exp || exp > new Date();
}
const WHATSAPP_PLAN_DAYS = 365;
const TAX_RATE = 0.18; // 18% GST, applied on every plan after any coupon discount

// Applies GST to the post-discount amount. Rounded to the nearest rupee.
function applyTax(taxableAmount) {
    const taxAmount = Math.round(taxableAmount * TAX_RATE);
    return { taxableAmount, taxAmount, finalAmount: taxableAmount + taxAmount };
}

function getRazorpayInstance() {
    const keyId = process.env.RAZORPAY_KEY_ID;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    if (!keyId || !keySecret) {
        throw new functions.https.HttpsError("failed-precondition", "Payment gateway is not configured.");
    }
    const Razorpay = require("razorpay");
    return new Razorpay({ key_id: keyId, key_secret: keySecret });
}

// Read-only: looks up a coupon and computes the discount for a given plan/company, without writing anything.
async function resolveCoupon(codeRaw, planId, companyId, baseAmount, isWhatsapp = false) {
    const code = String(codeRaw || "").trim().toUpperCase();
    if (!code) return { valid: false, message: "Enter a coupon code." };

    const couponRef = db.doc(`coupons/${code}`);
    const couponSnap = await couponRef.get();
    if (!couponSnap.exists) return { valid: false, message: "Invalid coupon code." };

    const coupon = couponSnap.data();
    const now = new Date();

    if (coupon.isActive === false) return { valid: false, message: "This coupon is no longer active." };

    const validFrom = coupon.validFrom && coupon.validFrom.toDate ? coupon.validFrom.toDate() : null;
    if (validFrom && now < validFrom) return { valid: false, message: "This coupon is not active yet." };

    const validTill = coupon.validTill && coupon.validTill.toDate ? coupon.validTill.toDate() : null;
    if (validTill && now > validTill) return { valid: false, message: "This coupon has expired." };

    const hasPlanList = Array.isArray(coupon.applicablePlans) && coupon.applicablePlans.length > 0;
    // WhatsApp plans are opt-in: a coupon with no plan list ("all plans")
    // covers the subscription plans only, so a general discount code can't
    // stack on the already-discounted WhatsApp prices.
    if (isWhatsapp && !(hasPlanList && coupon.applicablePlans.includes(planId))) {
        return { valid: false, message: "This coupon is not valid for WhatsApp plans." };
    }
    // A plan list may name the pack ("pos_pro", every term) or one term ("pos_pro:3y").
    const planPack = String(planId || "").split(":")[0];
    if (hasPlanList && !coupon.applicablePlans.includes(planId) && !coupon.applicablePlans.includes(planPack)) {
        return { valid: false, message: "This coupon is not valid for the selected plan." };
    }

    if (typeof coupon.maxRedemptions === "number" && (coupon.redemptionCount || 0) >= coupon.maxRedemptions) {
        return { valid: false, message: "This coupon has reached its usage limit." };
    }

    if (typeof coupon.minAmount === "number" && baseAmount < coupon.minAmount) {
        return { valid: false, message: `This coupon requires a minimum order of ₹${coupon.minAmount}.` };
    }

    const redemptionRef = db.doc(`couponRedemptions/${code}_${companyId}`);
    const redemptionSnap = await redemptionRef.get();
    if (redemptionSnap.exists) return { valid: false, message: "You have already used this coupon." };

    let discountAmount = 0;
    if (coupon.discountType === "percent") {
        discountAmount = Math.round((baseAmount * Number(coupon.discountValue || 0)) / 100);
    } else {
        discountAmount = Math.round(Number(coupon.discountValue || 0));
    }
    discountAmount = Math.max(0, Math.min(discountAmount, baseAmount - 1));
    const taxableAmount = baseAmount - discountAmount;

    return { valid: true, message: "Coupon applied.", code, discountAmount, taxableAmount, couponRef, coupon };
}

exports.validateCoupon = functions.https.onCall(async (data, context) => {
    if (!context.auth || !context.auth.token.companyId) {
        throw new functions.https.HttpsError("unauthenticated", "Must be logged in.");
    }
    const { code, planId, product } = data;
    const isWhatsapp = product === "whatsapp";
    const subPlan = isWhatsapp ? null : resolvePlanId(planId);
    const baseAmount = isWhatsapp ? (WHATSAPP_PLANS[planId] && WHATSAPP_PLANS[planId].price) : (subPlan && subPlan.price);
    if (!baseAmount) throw new functions.https.HttpsError("invalid-argument", "Unknown plan.");

    const result = await resolveCoupon(code, planId, context.auth.token.companyId, baseAmount, isWhatsapp);
    const discountAmount = result.valid ? result.discountAmount : 0;
    const tax = applyTax(result.valid ? result.taxableAmount : baseAmount);
    return {
        valid: result.valid,
        message: result.message,
        baseAmount,
        discountAmount,
        taxRate: TAX_RATE,
        taxAmount: tax.taxAmount,
        finalAmount: tax.finalAmount,
    };
});

exports.createRazorpayOrder = functions.https.onCall(async (data, context) => {
    if (!context.auth || !context.auth.token.companyId) {
        throw new functions.https.HttpsError("unauthenticated", "Must be logged in.");
    }
    const { planId, couponCode } = data;
    const subPlan = resolvePlanId(planId);
    if (!subPlan) throw new functions.https.HttpsError("invalid-argument", "Unknown plan.");
    const baseAmount = subPlan.price;

    const companyId = context.auth.token.companyId;
    let taxableAmount = baseAmount;
    let discountAmount = 0;
    let appliedCode = null;

    if (couponCode) {
        const result = await resolveCoupon(couponCode, planId, companyId, baseAmount);
        if (!result.valid) throw new functions.https.HttpsError("failed-precondition", result.message);
        taxableAmount = result.taxableAmount;
        discountAmount = result.discountAmount;
        appliedCode = result.code;
    }

    const tax = applyTax(taxableAmount);

    try {
        const razorpay = getRazorpayInstance();
        const order = await razorpay.orders.create({
            amount: tax.finalAmount * 100,
            currency: "INR",
            receipt: `sub_${companyId}_${Date.now()}`,
            notes: { companyId, planId, couponCode: appliedCode || "" },
        });

        await db.doc(`paymentOrders/${order.id}`).set({
            companyId,
            uid: context.auth.uid,
            planId,
            pack: subPlan.pack,
            planTerm: subPlan.term,
            planDays: subPlan.days,
            baseAmount,
            discountAmount,
            taxRate: TAX_RATE,
            taxAmount: tax.taxAmount,
            finalAmount: tax.finalAmount,
            couponCode: appliedCode,
            status: "created",
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });

        return {
            orderId: order.id,
            amount: tax.finalAmount,
            baseAmount,
            discountAmount,
            taxAmount: tax.taxAmount,
            currency: "INR",
            keyId: process.env.RAZORPAY_KEY_ID,
        };
    } catch (error) {
        console.error("Error creating Razorpay order:", error);
        throw new functions.https.HttpsError("internal", "Failed to create payment order.");
    }
});

// Must stay identical to computeSecureHashV1 in functions/src/paymentWebhook.ts
// (ICICI Hash Calc V1: sort field names, concat values, HMAC-SHA256, hex, lowercase).
function computeIciciSecureHashV1(fields, secretKey) {
    const concatenated = Object.keys(fields)
        .filter((k) => k !== "secureHash")
        .filter((k) => fields[k] !== null && fields[k] !== undefined && String(fields[k]) !== "")
        .sort()
        .map((k) => String(fields[k]))
        .join("");
    return crypto.createHmac("sha256", secretKey).update(concatenated, "ascii").digest("hex").toLowerCase();
}

// Per ICICI's Gateway Interface Spec (Chapter 3): txnDate is YYYYMMDDHHMISS,
// numeric only, no separators.
function formatIciciTxnDate(date) {
    const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
    const ist = new Date(date.getTime() + IST_OFFSET_MS);
    const pad = (n) => String(n).padStart(2, "0");
    return `${ist.getUTCFullYear()}${pad(ist.getUTCMonth() + 1)}${pad(ist.getUTCDate())}${pad(ist.getUTCHours())}${pad(ist.getUTCMinutes())}${pad(ist.getUTCSeconds())}`;
}

exports.createIciciOrder = functions.runWith({ secrets: ["ICICI_PG_SECRET_KEY"] }).https.onCall(async (data, context) => {
    if (!context.auth || !context.auth.token.companyId) {
        throw new functions.https.HttpsError("unauthenticated", "Must be logged in.");
    }
    const companyId = context.auth.token.companyId;

    const { planId, couponCode, product } = data;
    // "subscription" (default) = the POS/Catalogue plans (1-year or 3-year
    // term), activated by extending the company's own expiryDate/pack below.
    // "whatsapp" = a Sellar WhatsApp message-quota top-up — a different
    // product entirely, never touches the company's subscription fields; see
    // the targetCollection branch below and paymentWebhook.ts's matching branch.
    const isWhatsapp = product === "whatsapp";
    const whatsappPlan = isWhatsapp ? WHATSAPP_PLANS[planId] : null;
    const subPlan = isWhatsapp ? null : resolvePlanId(planId);
    const baseAmount = isWhatsapp ? (whatsappPlan && whatsappPlan.price) : (subPlan && subPlan.price);
    if (!baseAmount) throw new functions.https.HttpsError("invalid-argument", "Unknown plan.");

    let taxableAmount = baseAmount;
    let discountAmount = 0;
    let appliedCode = null;

    if (couponCode) {
        const result = await resolveCoupon(couponCode, planId, companyId, baseAmount, isWhatsapp);
        if (!result.valid) throw new functions.https.HttpsError("failed-precondition", result.message);
        taxableAmount = result.taxableAmount;
        discountAmount = result.discountAmount;
        appliedCode = result.code;
    }

    const tax = applyTax(taxableAmount);

    // ICICI merchantTxnNo must be alphanumeric and <=20 chars.
    const merchantTxnNo = `S${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}`.toUpperCase();

    // Firebase Auth ID tokens carry an `email` claim when the user signed up
    // with email/password (or verified email via another provider) — ICICI
    // requires customerEmailID; fall back to a placeholder like their own
    // docs do ("guest@ICICIBank.com") when it's genuinely unavailable.
    const customerEmail = context.auth.token.email || "guest@icici.com";

    // Field list/casing/txnDate format confirmed against ICICI's Gateway
    // Interface Specification (Chapter 3: Initiate Sale) and their sample
    // requests — not a guess.
    const fields = {
        merchantId: process.env.ICICI_MERCHANT_ID,
        aggregatorID: process.env.ICICI_AGGREGATOR_ID,
        merchantTxnNo,
        amount: tax.finalAmount.toFixed(2),
        currencyCode: "356",
        payType: "0",
        customerEmailID: customerEmail,
        transactionType: "SALE",
        returnURL: process.env.ICICI_RETURN_URL,
        txnDate: formatIciciTxnDate(new Date()),
    };
    fields.secureHash = computeIciciSecureHashV1(fields, process.env.ICICI_PG_SECRET_KEY);

    let iciciResponse;
    try {
        const { data: resp } = await axios.post(`${process.env.ICICI_BASE_URL}/v2/initiateSale`, fields, {
            headers: { "Content-Type": "application/json" },
        });
        iciciResponse = resp;
    } catch (error) {
        console.error("Error calling ICICI initiateSale:", (error && error.response && error.response.data) || error);
        throw new functions.https.HttpsError("internal", "Failed to start ICICI payment.");
    }
    // R1000 is ICICI's success code for initiateSale specifically (not
    // 000/0000 as elsewhere) — any other value is a failure.
    if (!iciciResponse || iciciResponse.responseCode !== "R1000" || !iciciResponse.redirectURI || !iciciResponse.tranCtx) {
        console.error("ICICI initiateSale did not succeed:", iciciResponse);
        throw new functions.https.HttpsError(
            "internal",
            (iciciResponse && iciciResponse.responseDescription) || "Payment gateway did not return a redirect URL."
        );
    }
    // Per spec: the actual payment page URL is redirectURI + "?tranCtx=" +
    // tranCtx, not redirectURI alone.
    const redirectURI = `${iciciResponse.redirectURI}?tranCtx=${encodeURIComponent(iciciResponse.tranCtx)}`;

    await db.doc(`paymentOrders/${merchantTxnNo}`).set({
        targetCollection: isWhatsapp ? "whatsappActivationRequests" : "companies",
        targetDocId: companyId,
        companyId,
        uid: context.auth.uid,
        planId,
        // WhatsApp orders carry their own quota so the webhook can activate
        // them without its own copy of the plan catalog.
        ...(isWhatsapp
            ? { product: "whatsapp", waKind: whatsappPlan.kind, planDays: WHATSAPP_PLAN_DAYS, planQuota: whatsappPlan.quota }
            : { pack: subPlan.pack, planTerm: subPlan.term, planDays: subPlan.days }),
        baseAmount,
        discountAmount,
        taxRate: TAX_RATE,
        taxAmount: tax.taxAmount,
        finalAmount: tax.finalAmount,
        couponCode: appliedCode,
        gateway: "icici",
        status: "created",
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    return { redirectURI, merchantTxnNo };
});

exports.verifyRazorpayPayment = functions.https.onCall(async (data, context) => {
    if (!context.auth || !context.auth.token.companyId) {
        throw new functions.https.HttpsError("unauthenticated", "Must be logged in.");
    }
    const { orderId, paymentId, signature } = data;
    if (!orderId || !paymentId || !signature) {
        throw new functions.https.HttpsError("invalid-argument", "Missing payment verification details.");
    }

    const companyId = context.auth.token.companyId;
    const orderRef = db.doc(`paymentOrders/${orderId}`);
    const orderSnap = await orderRef.get();
    if (!orderSnap.exists) throw new functions.https.HttpsError("not-found", "Order not found.");

    const order = orderSnap.data();
    if (order.companyId !== companyId) {
        throw new functions.https.HttpsError("permission-denied", "This order does not belong to your company.");
    }
    if (order.status === "paid") {
        return { status: "success", message: "Payment already verified." };
    }

    const expectedSignature = crypto
        .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
        .update(`${orderId}|${paymentId}`)
        .digest("hex");

    if (expectedSignature !== signature) {
        await orderRef.update({ status: "failed" });
        throw new functions.https.HttpsError("permission-denied", "Payment verification failed.");
    }

    try {
        await db.runTransaction(async (tx) => {
            const companyRef = db.doc(`companies/${companyId}`);

            // --- All reads first (Firestore transactions require every read before any write) ---
            const [companySnap, freshOrderSnap] = await Promise.all([tx.get(companyRef), tx.get(orderRef)]);
            if (!companySnap.exists) throw new functions.https.HttpsError("not-found", "Company not found.");
            const freshOrder = freshOrderSnap.data();
            if (freshOrder.status === "paid") return; // already processed by a concurrent call

            const companyData = companySnap.data() || {};
            const referral = companyData.referralDetails;

            let redemptionRef = null;
            let redemptionSnap = null;
            if (freshOrder.couponCode) {
                redemptionRef = db.doc(`couponRedemptions/${freshOrder.couponCode}_${companyId}`);
                redemptionSnap = await tx.get(redemptionRef);
            }

            let referrerCompanyRef = null;
            let referrerSnap = null;
            if (referral && referral.referrerId && freshOrder.finalAmount > 0 && referral.referrerType === "company") {
                referrerCompanyRef = db.doc(`companies/${referral.referrerId}`);
                referrerSnap = await tx.get(referrerCompanyRef);
            }

            // --- All writes after ---
            const currentExpiry = companyData.expiryDate && companyData.expiryDate.toDate ? companyData.expiryDate.toDate() : new Date();
            const baseDate = currentExpiry > new Date() ? currentExpiry : new Date();
            const newExpiryDate = istEndOfDay(baseDate, freshOrder.planDays);

            tx.update(companyRef, {
                expiryDate: admin.firestore.Timestamp.fromDate(newExpiryDate),
                pack: freshOrder.pack || String(freshOrder.planId || "").split(":")[0],
                planTerm: freshOrder.planTerm || "1y",
                validity: "active",
                isTrial: false,
                hasPaid: true,
                paidAt: admin.firestore.FieldValue.serverTimestamp(),
            });

            tx.update(orderRef, {
                status: "paid",
                razorpayPaymentId: paymentId,
                paidAt: admin.firestore.FieldValue.serverTimestamp(),
            });

            if (freshOrder.couponCode && redemptionRef && !redemptionSnap.exists) {
                const couponRef = db.doc(`coupons/${freshOrder.couponCode}`);
                tx.update(couponRef, { redemptionCount: admin.firestore.FieldValue.increment(1) });
                tx.set(redemptionRef, {
                    code: freshOrder.couponCode,
                    companyId,
                    orderId,
                    discountApplied: freshOrder.discountAmount,
                    redeemedAt: admin.firestore.FieldValue.serverTimestamp(),
                });
            }

            if (referral && referral.referrerId && freshOrder.finalAmount > 0) {
                if (referral.referrerType === "agent" || referral.referrerType === "agency") {
                    const commissionAmount = freshOrder.finalAmount * 0.10;
                    const agentRef = db.doc(`agents/${referral.referrerId}`);
                    tx.update(agentRef, {
                        unpaidBalance: admin.firestore.FieldValue.increment(commissionAmount),
                        totalEarned: admin.firestore.FieldValue.increment(commissionAmount),
                    });
                } else if (referrerCompanyRef && referrerSnap && referrerSnap.exists) {
                    const refData = referrerSnap.data() || {};
                    const refCurrentExpiry = refData.expiryDate && refData.expiryDate.toDate ? refData.expiryDate.toDate() : new Date();
                    const refBaseDate = refCurrentExpiry > new Date() ? refCurrentExpiry : new Date();
                    const refNewExpiry = istEndOfDay(refBaseDate, 30);
                    tx.update(referrerCompanyRef, {
                        expiryDate: admin.firestore.Timestamp.fromDate(refNewExpiry),
                    });
                }
            }
        });

        return { status: "success", message: "Payment verified and subscription activated." };
    } catch (error) {
        console.error("Error verifying Razorpay payment:", error);
        if (error instanceof functions.https.HttpsError) throw error;
        throw new functions.https.HttpsError("internal", "Failed to activate subscription.");
    }
});

// =========================================================
// Enterprise Lite (free plan)
// =========================================================
// Limits are enforced in firestore.rules with the usage counters below;
// these functions keep the item count, unlock things on upgrade, and run the
// launch-day move of never-paid shops onto the free plan.

// usage/totals.items: the free plan's 100-item limit reads it in firestore.rules.
// Items are hard-deleted (see deleteItem in src/lib/ItemsFirebase.ts).
exports.onItemCreated = functions.firestore
    .document("companies/{companyId}/items/{itemId}")
    .onCreate((snap, context) => db.doc(`companies/${context.params.companyId}/usage/totals`)
        .set({ items: admin.firestore.FieldValue.increment(1) }, { merge: true }));

exports.onItemDeleted = functions.firestore
    .document("companies/{companyId}/items/{itemId}")
    .onDelete((snap, context) => db.doc(`companies/${context.params.companyId}/usage/totals`)
        .set({ items: admin.firestore.FieldValue.increment(-1) }, { merge: true }));

// The free plan is owner only. Moving onto it switches staff logins off and
// marks them; an upgrade switches back on only the ones it switched off.
async function setStaffLoginsForFreePlan(companyId, ownerUID, disable) {
    const users = await db.collection(`companies/${companyId}/users`).get();
    let changed = 0;
    for (const u of users.docs) {
        const d = u.data() || {};
        const isOwner = u.id === ownerUID || String(d.role || "").toLowerCase() === "owner";
        if (isOwner) continue;
        if (!disable && d.disabledByFreePlan !== true) continue;
        try {
            await admin.auth().updateUser(u.id, { disabled: disable });
            await u.ref.set({ disabledByFreePlan: disable }, { merge: true });
            changed++;
        } catch (e) {
            if (e.code !== "auth/user-not-found") console.error("Staff login switch failed:", companyId, u.id, e.message);
        }
    }
    return changed;
}

// Orders held past the free plan's 10 a month become normal Confirmed orders:
// they get an order number, take their stock, and the customer is saved.
// Checkout deliberately did none of that, so held orders carried no details.
async function releaseHeldOrders(companyId) {
    const held = await db.collection(`companies/${companyId}/heldOrders`).orderBy("createdAt").get();
    let released = 0;
    for (const h of held.docs) {
        try {
            await db.runTransaction(async (tx) => {
                const fresh = await tx.get(h.ref);
                if (!fresh.exists) return;
                const order = fresh.data() || {};
                const settingsRef = db.doc(`companies/${companyId}/settings/catalogue-sales-settings`);
                const settingsSnap = await tx.get(settingsRef);
                const settings = settingsSnap.exists ? settingsSnap.data() : {};
                const prefix = settings.voucherPrefix || "SLS-";
                let candidate = Number(settings.currentVoucherNumber) || 1001;
                let invoice = `${prefix}${candidate}`;
                let registryRef = db.doc(`companies/${companyId}/orderInvoiceRegistry/${encodeURIComponent(invoice)}`);
                for (let i = 0; i < 500; i++) {
                    invoice = `${prefix}${candidate}`;
                    registryRef = db.doc(`companies/${companyId}/orderInvoiceRegistry/${encodeURIComponent(invoice)}`);
                    if (!(await tx.get(registryRef)).exists) break;
                    candidate++;
                }
                const deductions = order.stockDeductions || {};
                const itemSnaps = await Promise.all(Object.keys(deductions)
                    .map((id) => tx.get(db.doc(`companies/${companyId}/items/${id}`))));
                const billing = order.billingDetails || {};
                const phone = String(billing.phone || order.userLoginPhone || "").replace(/\D/g, "").slice(-10);
                const customerId = phone || String(billing.name || "").trim();
                const customerRef = customerId ? db.doc(`companies/${companyId}/customers/${customerId}`) : null;
                const customerSnap = customerRef ? await tx.get(customerRef) : null;

                const now = admin.firestore.FieldValue.serverTimestamp();
                const { stockDeductions, usageMonth, ...rest } = order;
                tx.set(db.doc(`companies/${companyId}/Orders/${h.id}`), {
                    ...rest,
                    orderId: invoice,
                    invoiceNumber: invoice,
                    status: "Confirmed",
                    isLead: false,
                    releasedFromHold: true,
                    updatedAt: now,
                });
                tx.set(registryRef, { orderDocId: h.id, createdAt: now });
                tx.set(settingsRef, { currentVoucherNumber: candidate + 1, updatedAt: now }, { merge: true });
                itemSnaps.forEach((snap) => {
                    if (snap.exists) {
                        tx.update(snap.ref, {
                            stock: admin.firestore.FieldValue.increment(-(Number(deductions[snap.id]) || 0)),
                            updatedAt: now,
                        });
                    }
                });
                if (customerRef) {
                    const customer = {
                        name: billing.name || order.userName || "",
                        number: phone,
                        companyId,
                        address: billing.address || "",
                        state: billing.state || "",
                        gstNumber: billing.gstin || "",
                        updatedAt: now,
                        lastOrderAt: now,
                    };
                    if (!customerSnap.exists) Object.assign(customer, { createdAt: now, source: "catalogue" });
                    tx.set(customerRef, customer, { merge: true });
                }
                tx.delete(h.ref);
                // No longer waiting: a shop that returns to the free plan must not see it counted
                if (/^\d{4}-\d{2}$/.test(String(usageMonth || ""))) {
                    tx.set(db.doc(`companies/${companyId}/usage/${usageMonth}`), {
                        heldOrders: admin.firestore.FieldValue.increment(-1),
                    }, { merge: true });
                }
            });
            released++;
        } catch (e) {
            console.error("Releasing held order failed:", companyId, h.id, e.message);
        }
    }
    return released;
}

exports.onCompanyPlanChanged = functions.runWith({ timeoutSeconds: 300 }).firestore
    .document("companies/{companyId}")
    .onUpdate(async (change, context) => {
        const before = change.before.data() || {};
        const after = change.after.data() || {};
        const wasLite = before.pack === LITE_PACK;
        const isLite = after.pack === LITE_PACK;
        if (wasLite === isLite) return null;
        const { companyId } = context.params;
        if (isLite) {
            const n = await setStaffLoginsForFreePlan(companyId, after.ownerUID, true);
            console.log(`Free plan: ${companyId} staff logins off: ${n}`);
            return null;
        }
        const staff = await setStaffLoginsForFreePlan(companyId, after.ownerUID, false);
        const orders = await releaseHeldOrders(companyId);
        console.log(`Upgraded from free plan: ${companyId} staff back on: ${staff}, held orders released: ${orders}`);
        return null;
    });

// A shop whose paid plan ended tapped Export on the renew screen: tell its
// agent, or Sellar's team when it has none, to call today. One alert a day.
exports.notifyExportIntent = functions.https.onCall(async (data, context) => {
    if (!context.auth || !context.auth.token.companyId) {
        throw new functions.https.HttpsError("unauthenticated", "Must be logged in.");
    }
    const companyId = context.auth.token.companyId;
    const companySnap = await db.doc(`companies/${companyId}`).get();
    const c = companySnap.data() || {};
    const agentId = freePlan.shopAgentId(c);
    await raiseAlert(`export_${companyId}_${freePlan.istDayKey(new Date())}`, {
        type: "export_intent",
        message: "This shop is downloading its data. Call today.",
        companyId, company: c, agentId,
    });
    return { status: "ok" };
});

/**
 * One alert per id: saved for the shop's agent, or for Sellar's team when it has
 * none, and sent to them on WhatsApp when the alert template is set up.
 */
async function raiseAlert(id, { type, message, companyId, company, agentId }) {
    const ref = db.doc(`alerts/${id}`);
    try {
        await ref.create({
            type, message, companyId,
            companyName: company.name || "",
            ownerPhone: company.ownerPhoneNumber || "",
            agentId: agentId || null,
            assignee: agentId ? "agent" : "sellar",
            pack: company.pack || "",
            expiryDate: company.expiryDate || null,
            status: "open",
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });
    } catch (e) {
        if (e.code === 6) return; // already raised
        throw e;
    }
    // The alert is saved; a WhatsApp problem must not lose it.
    let whatsapp = "not_set_up";
    try {
        const shared = (await db.doc("sellarWhatsappSharedConfig/global").get()).data() || {};
        const agent = agentId ? (await db.doc(`agents/${agentId}`).get()).data() || {} : null;
        const to = normalizeIndianMobile(agent ? agent.phoneNumber : shared.alertPhone);
        if (shared.snaptoApiKey && shared.alertTemplateName && to) {
            await sendSharedTemplate(shared, shared.alertTemplateName, to, [company.name || "A shop", message, company.ownerPhoneNumber || "-"]);
            whatsapp = "sent";
        }
    } catch (e) {
        whatsapp = "failed";
        console.error("Alert WhatsApp failed:", id, e.message);
    }
    await ref.update({ whatsapp });
}

// Free shops: 40 bills or 8 orders in a month makes a hot lead (the agent's for
// 30 days, then Sellar's team's). Many deleted bills are flagged for a look.
// One alert and one flag per shop per month.
exports.onUsageChanged = functions.firestore
    .document("companies/{companyId}/usage/{key}")
    .onWrite(async (change, context) => {
        const { companyId, key } = context.params;
        if (key === "totals" || !change.after.exists) return null;
        const events = freePlan.usageEvents(change.before.data(), change.after.data());
        if (!events.length) return null;
        const c = (await db.doc(`companies/${companyId}`).get()).data() || {};
        if (c.pack !== LITE_PACK) return null;
        const signedUpAt = c.createdAt && c.createdAt.toDate ? c.createdAt.toDate() : null;
        for (const { kind, what } of events) {
            if (kind === "hot") {
                await raiseAlert(`hot_${companyId}_${key}`, {
                    type: "hot_lead",
                    message: `Call now, it's about to upgrade: ${what}.`,
                    companyId, company: c,
                    agentId: freePlan.inAgentWindow(signedUpAt, new Date()) ? freePlan.shopAgentId(c) : null,
                });
            } else {
                await db.doc(`flags/deletes_${companyId}_${key}`).set(flagRow({
                    type: "many_deletes", companyId, companyName: c.name, ownerPhone: c.ownerPhoneNumber, reason: what,
                }));
            }
        }
        return null;
    });

// Launch day: never-paid shops (trial accounts with no paid payment) move to
// the free plan; every other shop is marked as having paid, so when its plan
// ends it is locked instead of falling to free. "Never paid" is
// freePlan.trialNeverPaid: a trial whose end date a super admin extended past
// a month counts as paid (extending leaves the trial flag on). A moved shop
// keeps its old end date in previousExpiryDate, so a wrong move can be undone. Idempotent and paged: call
// with { dryRun: true } first, then { dryRun: false }, following nextCursor
// until it is null. Staff logins are switched off by onCompanyPlanChanged.
// Also backfills signupIndex so old shops count in the duplicate checks.
exports.migrateToEnterpriseLite = functions.runWith({ timeoutSeconds: 540, memory: "1GB" })
    .https.onCall(async (data, context) => {
        if (!context.auth || !SUPER_ADMIN_UIDS.includes(context.auth.uid)) {
            throw new functions.https.HttpsError("permission-denied", "Super admin only.");
        }
        const dryRun = !(data && data.dryRun === false);
        const pageSize = Math.min(Number(data && data.pageSize) || 200, 400);
        let q = db.collection("companies").orderBy(admin.firestore.FieldPath.documentId()).limit(pageSize);
        if (data && data.cursor) q = q.startAfter(String(data.cursor));
        const snap = await q.get();

        const report = { dryRun, scanned: snap.size, toLite: 0, markedPaid: 0, alreadyDone: 0, indexRows: 0, toLiteSample: [], extendedTrials: 0, extendedSample: [], errors: [] };
        for (const doc of snap.docs) {
            const c = doc.data() || {};
            try {
                // signupIndex backfill (phone, GSTIN, name+pincode). Companies are
                // read oldest first, so an existing row (an older shop) is kept.
                const biz = await doc.ref.collection("business_info").doc(doc.id).get();
                const b = biz.exists ? biz.data() : {};
                const rows = signupIndexEntries(doc.id, {
                    phone: c.ownerPhoneNumber || b.phoneNumber, gstin: b.gstin,
                    name: b.businessName || c.name, pincode: b.postalCode,
                });
                if (rows.length) {
                    const existing = await db.getAll(...rows.map((r) => r.ref));
                    const missing = rows.filter((r, i) => !existing[i].exists);
                    report.indexRows += missing.length;
                    if (!dryRun && missing.length) {
                        const ib = db.batch();
                        missing.forEach((r) => ib.set(r.ref, r.data));
                        await ib.commit();
                    }
                }

                // Shops that signed up with a trial that ends on the free plan move
                // by themselves (moveSignupTrialToFree) when their trial ends.
                if (c.pack === LITE_PACK || c.hasPaid === true || c.freeAfterTrialAt) {
                    report.alreadyDone++;
                    continue;
                }
                const paidOrder = await db.collection("paymentOrders")
                    .where("companyId", "==", doc.id).where("status", "==", "paid").limit(1).get();
                const neverPaid = freePlan.trialNeverPaid(c, !paidOrder.empty);
                if (neverPaid) {
                    report.toLite++;
                    if (report.toLiteSample.length < 20) report.toLiteSample.push(`${doc.id} ${c.name || ""}`);
                    if (!dryRun) {
                        const items = await doc.ref.collection("items").count().get();
                        const batch = db.batch();
                        batch.update(doc.ref, {
                            pack: LITE_PACK,
                            expiryDate: null,
                            isTrial: false,
                            hasPaid: false,
                            movedToFreeAt: admin.firestore.FieldValue.serverTimestamp(),
                            previousPack: c.pack || null,
                            previousExpiryDate: c.expiryDate || null,
                        });
                        batch.set(doc.ref.collection("usage").doc("totals"), { items: items.data().count });
                        await batch.commit();
                    }
                } else {
                    // Trial flag on, but treated as paid (end date extended, or dates missing).
                    if (c.isTrial === true) {
                        report.extendedTrials++;
                        if (report.extendedSample.length < 20) {
                            const end = freePlan.toMillis(c.expiryDate);
                            report.extendedSample.push(`${doc.id} ${c.name || ""} · ends ${end ? new Date(end).toISOString().slice(0, 10) : "no date"}`);
                        }
                    }
                    report.markedPaid++;
                    if (!dryRun) await doc.ref.update({ hasPaid: true });
                }
            } catch (e) {
                report.errors.push(`${doc.id}: ${e.message}`);
            }
        }
        report.nextCursor = snap.size === pageSize ? snap.docs[snap.docs.length - 1].id : null;
        return report;
    });

/**
 * A sign-up trial that ran out moves to the free plan. Checked again inside a
 * transaction, so a payment that lands at the same moment always wins. Returns
 * "moved", "free" when it already is on the free plan, or the trial's status
 * when it didn't move ("wait" or "done"). A "done" shop loses its mark, so the
 * job stops reading it.
 */
async function moveSignupTrialToFree(ref) {
    const items = await ref.collection("items").count().get();
    return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const c = snap.exists ? snap.data() : {};
        if (c.pack === LITE_PACK) {
            if (c.freeAfterTrialAt) tx.update(ref, { freeAfterTrialAt: admin.firestore.FieldValue.delete() });
            return "free";
        }
        const status = freePlan.signupTrialStatus(c, new Date());
        if (status === "done" && c.freeAfterTrialAt) {
            tx.update(ref, { freeAfterTrialAt: admin.firestore.FieldValue.delete() });
        }
        if (status !== "move") return status;
        tx.update(ref, {
            pack: LITE_PACK,
            expiryDate: null,
            isTrial: false,
            hasPaid: false,
            freeAfterTrialAt: admin.firestore.FieldValue.delete(),
            trialEndedAt: admin.firestore.FieldValue.serverTimestamp(),
            movedToFreeAt: admin.firestore.FieldValue.serverTimestamp(),
            previousPack: c.pack || null,
            previousExpiryDate: c.expiryDate || null,
        });
        tx.set(ref.collection("usage").doc("totals"), { items: items.data().count }, { merge: true });
        return "moved";
    });
}

// Every 15 minutes: sign-up trials that ran out move to the free plan, whether
// or not the shop opens the app. Staff logins are switched off by
// onCompanyPlanChanged. One-field range query, so no composite index needed.
exports.endSignupTrials = functions.runWith({ timeoutSeconds: 300 })
    .pubsub.schedule("*/15 * * * *").timeZone("Asia/Kolkata")
    .onRun(async () => {
        const snap = await db.collection("companies")
            .where("freeAfterTrialAt", "<=", admin.firestore.Timestamp.now())
            .limit(400).get();
        const counts = { moved: 0, free: 0, wait: 0, done: 0, failed: 0 };
        for (const doc of snap.docs) {
            try {
                counts[await moveSignupTrialToFree(doc.ref)]++;
            } catch (e) {
                counts.failed++;
                console.error("Ending sign-up trial failed:", doc.id, e.message);
            }
        }
        if (snap.size) console.log("Sign-up trials:", JSON.stringify(counts));
        return null;
    });

// The app calls this when it finds its own sign-up trial has run out, so the
// shop lands on the free plan at once instead of waiting for endSignupTrials.
// Only ever moves the caller's own shop, and only one marked at sign-up.
exports.endMyTrial = functions.https.onCall(async (data, context) => {
    if (!context.auth || !context.auth.token.companyId) {
        throw new functions.https.HttpsError("unauthenticated", "Must be logged in.");
    }
    const companyId = context.auth.token.companyId;
    const ref = db.doc(`companies/${companyId}`);
    const member = await ref.collection("users").doc(context.auth.uid).get();
    if (!member.exists) throw new functions.https.HttpsError("permission-denied", "Not a member of this shop.");
    return { status: await moveSignupTrialToFree(ref) };
});

// ICICI Payment Advice + browser Payment Response handler. ICICI_RETURN_URL
// points at this function, so it must be exported from the entry point or it
// never gets deployed (ICICI then lands the customer on a Cloud Functions 404).
exports.paymentWebhook = require("./paymentWebhook").paymentWebhook;
