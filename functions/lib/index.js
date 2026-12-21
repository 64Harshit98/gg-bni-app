const vision = require('@google-cloud/vision');
const axios = require("axios");
const cors = require("cors")({ origin: true });
const functions = require("firebase-functions");
const admin = require("firebase-admin");
const crypto = require("crypto");
const Razorpay = require("razorpay");

const SUPER_ADMIN_UIDS = [
    "6vwZ1HRqX7VSnh5KP4JW0TKeuZm2",
    "1AKioGfop8PmHhry6uXOz8Rw6qT2"
];

if (!admin.apps.length) {
    admin.initializeApp();
}
const db = admin.firestore();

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

// Initialize Vision API Client
const client = new vision.ImageAnnotatorClient();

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

        const [result] = await client.annotateImage(request);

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
    const { snaptoApiKey, snaptoPhoneId, whatsappNumber, templateName, reminderTemplateName, stockAlertTemplateName, renewalTemplateName, otpTemplateName, language } = data;

    await db.doc('sellarWhatsappSharedConfig/global').set({
        snaptoApiKey: snaptoApiKey || '',
        snaptoPhoneId: String(snaptoPhoneId || '').trim(),
        whatsappNumber: whatsappNumber || '',
        templateName: templateName || '',
        reminderTemplateName: reminderTemplateName || '',
        stockAlertTemplateName: stockAlertTemplateName || '',
        renewalTemplateName: renewalTemplateName || '',
        otpTemplateName: otpTemplateName || '',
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
        sentByUid: context.auth.uid,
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
            const isRenewal = !!beforeData.lastCommissionPaidAt;

            let planPrice = 0;
            const pack = String(afterData.pack || "").toLowerCase();

            if (pack === 'enterprise') planPrice = 7999;
            else if (pack.includes('pro')) planPrice = 2999;
            else if (pack.includes('basic')) planPrice = 1199;
            else if (pack.includes('catalog')) planPrice = 4999;

            let commissionRate = 0;
            if (isRenewal) {
                const renewalRates = { bronze: 0.10, silver: 0.15, gold: 0.20, platinum: 0.25 };
                commissionRate = renewalRates[tier] || 0.10;
            } else {
                const baseRates = { bronze: 0.30, silver: 0.40, gold: 0.50, platinum: 0.60 };
                commissionRate = baseRates[tier] || 0.30;
            }

            const commissionAmount = planPrice * commissionRate;
            if (commissionAmount <= 0) return null;

            const companyRef = change.after.ref;
            const newCommissionRef = db.collection('commissions').doc();
            const batch = db.batch();

            batch.update(agentRef, {
                unpaidBalance: admin.firestore.FieldValue.increment(commissionAmount),
                totalEarned: admin.firestore.FieldValue.increment(commissionAmount)
            });

            batch.update(companyRef, {
                lastCommissionPaidAt: admin.firestore.FieldValue.serverTimestamp()
            });

            batch.set(newCommissionRef, {
                agentId: referral.referrerId,
                companyId: change.after.id,
                companyName: afterData.name || 'Referred Business',
                amount: commissionAmount,
                type: isRenewal ? 'Renewal' : 'New Sale',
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
    if (!context.auth) throw new functions.https.HttpsError("unauthenticated", "Must be logged in.");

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
            validity: "active"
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
    const result = {};
    try {
        if (email) result.emailTaken = SIGNUP_EMAIL_RE.test(email) ? await isEmailRegistered(email) : false;
        if (referralCode) result.referralValid = !!(await findReferral(referralCode));
        return result;
    } catch (error) {
        console.error("checkSignupDetails failed:", error.code, error.message);
        throw new functions.https.HttpsError("internal", "Could not check the details right now.");
    }
});

exports.registerCompanyAndUser = functions.https.onCall(async (data) => {
    const { password, name, phoneNumber, role, salesSettings, catalogueSalesSettings, referralCode } = data;
    const email = String(data.email || '').trim().toLowerCase();
    const businessData = data.businessData || {};
    if (!email || !SIGNUP_EMAIL_RE.test(email) || !password || password.length < 6 || !name || !role) {
        throw new functions.https.HttpsError("invalid-argument", "Missing required fields.");
    }

    // Validate everything before creating anything, so a rejected sign-up leaves nothing behind.
    let referralDetails = null;
    try {
        if (referralCode) {
            referralDetails = await findReferral(referralCode);
            if (!referralDetails) throw new functions.https.HttpsError("invalid-argument", "Invalid referral code.");
        }
        if (await isEmailRegistered(email)) {
            throw new functions.https.HttpsError("already-exists", "Email registered.");
        }
    } catch (error) {
        if (error instanceof functions.https.HttpsError) throw error;
        console.error("registerCompanyAndUser pre-check failed:", error.code, error.message, error);
        throw new functions.https.HttpsError("unavailable", "Registration failed.");
    }

    let createdUid = null;
    try {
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

        const trialDate = istEndOfDay(new Date(), 3);

        const batch = db.batch();
        batch.set(db.doc(`companies/${newCompanyId}`), {
            name: businessData.businessName || name, createdAt: admin.firestore.FieldValue.serverTimestamp(),
            ownerUID: userRecord.uid, ownerPhoneNumber: phoneNumber || '', pack: "enterprise",
            validity: "active", expiryDate: admin.firestore.Timestamp.fromDate(trialDate), isTrial: true, referralDetails
        });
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
        if (error.code === 'auth/email-already-exists') throw new functions.https.HttpsError("already-exists", "Email registered.");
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

        try {
            let companyId = cId ? String(cId) : null;
            if (!companyId) {
                const snap = await db.collection("companies")
                    .where("domainAliases", "array-contains", String(sub).toLowerCase())
                    .limit(1)
                    .get();
                if (snap.empty) {
                    res.status(404).json({ error: "Store not found" });
                    return;
                }
                companyId = snap.docs[0].id;
            }

            const companyRef = db.collection("companies").doc(companyId);
            const infoSnap = await companyRef.collection("business_info").doc(companyId).get();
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

            res.set(
                "Cache-Control",
                "public, max-age=60, s-maxage=3600, stale-while-revalidate=600"
            );
            res.status(200).json(preview);
        } catch (error) {
            console.error("Error fetching public preview:", error);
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
const STOREFRONT_DOMAIN_TTL_MS = 5 * 60 * 1000;
const STOREFRONT_MISS_TTL_MS = 60 * 1000;
const STOREFRONT_PAYLOAD_TTL_MS = 10 * 1000;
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

async function resolveStorefrontSub(sub) {
    const cached = ttlGet(storefrontDomainCache, sub);
    if (cached !== undefined) return cached;

    const snap = await db.collection("companies")
        .where("domainAliases", "array-contains", sub)
        .limit(1)
        .get();
    const value = snap.empty ? null : {
        companyId: snap.docs[0].id,
        subdomain: snap.docs[0].data().subdomain || null,
    };
    // Unknown subdomains are cached too (briefly) so a mistyped or dead link
    // can't hammer Firestore.
    ttlSet(storefrontDomainCache, sub, value, value ? STOREFRONT_DOMAIN_TTL_MS : STOREFRONT_MISS_TTL_MS);
    return value;
}

async function loadStorefrontPayload(companyId) {
    const cached = ttlGet(storefrontPayloadCache, companyId);
    if (cached !== undefined) return cached;

    const companyRef = db.collection("companies").doc(companyId);
    const settingsRef = companyRef.collection("settings");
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

    if (!companySnap.exists) {
        ttlSet(storefrontPayloadCache, companyId, null, STOREFRONT_MISS_TTL_MS);
        return null;
    }

    const payload = {
        companyId,
        businessInfo: infoSnap.exists ? storefrontBusinessInfo(infoSnap.data()) : null,
        catalogueSettings: salesSettingsSnap.exists ? toPlain(salesSettingsSnap.data()) : null,
        pinnedCategoryIds: (pinnedCatSnap.exists && pinnedCatSnap.data().ids) || [],
        pinnedItemIds: (pinnedItemsSnap.exists && pinnedItemsSnap.data().ids) || [],
        itemGroups: groupsSnap.docs.map(storefrontDoc),
        items: itemsSnap.docs.map(storefrontDoc),
        storePage: storePageSnap.exists ? toPlain(storePageSnap.data()) : null,
        enableAddOns: itemSettingsSnap.exists && itemSettingsSnap.data().enableAddOns === true,
        addOnTemplates: addOnTemplatesSnap.docs.map((d) => ({ ...toPlain(d.data()), id: d.id })),
    };
    ttlSet(storefrontPayloadCache, companyId, payload, STOREFRONT_PAYLOAD_TTL_MS);
    return payload;
}

exports.getPublicStorefront = functions
    .region("us-central1")
    .https.onRequest(async (req, res) => {
        const sub = typeof req.query.sub === "string" ? req.query.sub.toLowerCase() : null;
        const cId = typeof req.query.cId === "string" ? req.query.cId : null;

        const fail = (status, error) => {
            res.set("Cache-Control", "no-store");
            res.status(status).json({ error });
        };

        const validSub = !!sub && STOREFRONT_SUB_RE.test(sub);
        const validCId = !!cId && STOREFRONT_CID_RE.test(cId);
        if (!validSub && !validCId) {
            fail(400, "Missing or invalid sub / cId");
            return;
        }

        try {
            let companyId = validSub ? null : cId;

            if (validSub) {
                const resolved = await resolveStorefrontSub(sub);
                if (!resolved) {
                    fail(404, "Store not found");
                    return;
                }
                // An old alias: point the buyer at the merchant's current subdomain
                // (the client redirects, keeping the path).
                if (resolved.subdomain && resolved.subdomain !== sub) {
                    res.set("Cache-Control", STOREFRONT_CACHE_CONTROL);
                    res.status(200).json({ redirectToSubdomain: resolved.subdomain });
                    return;
                }
                companyId = resolved.companyId;
            }

            const payload = await loadStorefrontPayload(companyId);
            if (!payload) {
                fail(404, "Store not found");
                return;
            }

            res.set("Cache-Control", STOREFRONT_CACHE_CONTROL);
            res.status(200).json(payload);
        } catch (error) {
            console.error("Error fetching public storefront:", error);
            fail(500, "Internal Server Error");
        }
    });

// =========================================================
// Razorpay Subscription Payments + Coupons
// =========================================================

// 365-day validity, INR, matches the yearly prices shown on SubscriptionPage.tsx
const PLAN_PRICING = {
    pos_basic: 999,
    pos_pro: 2999,
    catalogue_pro: 4999,
    enterprise: 7999,
};
const PLAN_DAYS = 365;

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
    if (hasPlanList && !coupon.applicablePlans.includes(planId)) {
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
    const baseAmount = isWhatsapp ? (WHATSAPP_PLANS[planId] && WHATSAPP_PLANS[planId].price) : PLAN_PRICING[planId];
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
    const baseAmount = PLAN_PRICING[planId];
    if (!baseAmount) throw new functions.https.HttpsError("invalid-argument", "Unknown plan.");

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
            planDays: PLAN_DAYS,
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
    // "subscription" (default) = the yearly POS/Catalogue plans, activated by
    // extending the company's own expiryDate/pack below. "whatsapp" = a
    // Sellar WhatsApp message-quota top-up — a different product entirely,
    // never touches the company's subscription fields; see the
    // targetCollection branch below and paymentWebhook.ts's matching branch.
    const isWhatsapp = product === "whatsapp";
    const whatsappPlan = isWhatsapp ? WHATSAPP_PLANS[planId] : null;
    const baseAmount = isWhatsapp ? (whatsappPlan && whatsappPlan.price) : PLAN_PRICING[planId];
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
            : { planDays: PLAN_DAYS }),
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
                pack: freshOrder.planId,
                validity: "active",
                isTrial: false,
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

// ICICI Payment Advice + browser Payment Response handler. ICICI_RETURN_URL
// points at this function, so it must be exported from the entry point or it
// never gets deployed (ICICI then lands the customer on a Cloud Functions 404).
exports.paymentWebhook = require("./paymentWebhook").paymentWebhook;
