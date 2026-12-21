"use strict";
/**
 * ICICI Bank Payment Gateway — Payment Advice webhook.
 *
 * ICICI's PG pushes a server-to-server "Payment Advice" POST whenever a
 * transaction's status changes (see "Chapter 8: Payment Advice" in ICICI's
 * Gateway Interface Specification). This is the async webhook: distinct from
 * the browser-redirect "Payment Response" (Chapter 7) that ICICI posts back
 * to `returnURL` when the customer's browser returns from checkout. Both use
 * the same parameter shape and the same secureHash scheme, so this handler
 * covers either if you point the relevant URL at it — but Payment Advice is
 * the one ICICI actually retries on non-200, which is what makes it a real
 * webhook rather than a one-shot redirect callback.
 *
 * IMPORTANT — read before deploying:
 * ICICI's secureHash is NOT a raw-body HMAC. Per "Hash Calculation" in their
 * spec: sort the response's field names alphabetically, concatenate the
 * corresponding values (skipping null/empty ones and secureHash itself) with
 * no separator, then HMAC-SHA256 that string with the merchant's shared key
 * and hex-encode it. This only holds for the default
 * application/x-www-form-urlencoded delivery (Hash Calc V1). If this
 * merchant account was onboarded for JSON-format advices instead, ICICI
 * sends Content-Type: application/json and the hash in a `securehash`
 * request header, computed differently (Hash Calc V2: HMAC over the raw
 * JSON body bytes) — that path is handled separately below. Confirm with
 * ICICI/your onboarding docs which format this merchant is configured for.
 *
 * This function assumes a `paymentOrders/{merchantTxnNo}` document already
 * exists, written when the sale was initiated (the initiateSale API call —
 * not implemented here). Because ICICI's merchantTxnNo can't hold a Firestore
 * path (alphanumeric only, 20 chars max), that lookup document is what maps
 * the transaction back to the tenant/invoice it belongs to — the same
 * pattern this codebase already uses for Razorpay orders
 * (`paymentOrders/{razorpayOrderId}` in functions/lib/index.js). Expected
 * shape:
 *   {
 *     targetCollection: string,  // top-level collection, allowlisted below
 *     targetDocId: string,       // doc within that collection to update
 *   }
 */
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || function (mod) {
    if (mod && mod.__esModule) return mod;
    var result = {};
    if (mod != null) for (var k in mod) if (k !== "default" && Object.prototype.hasOwnProperty.call(mod, k)) __createBinding(result, mod, k);
    __setModuleDefault(result, mod);
    return result;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.paymentWebhook = void 0;
const https_1 = require("firebase-functions/v2/https");
const params_1 = require("firebase-functions/params");
const logger = __importStar(require("firebase-functions/logger"));
const admin = __importStar(require("firebase-admin"));
const crypto = __importStar(require("crypto"));
if (!admin.apps.length) {
    admin.initializeApp();
}
const db = admin.firestore();
// The shared key ICICI issues per merchant (same key used to sign
// initiateSale requests) — set with:
//   firebase functions:secrets:set ICICI_PG_SECRET_KEY
const ICICI_SECRET_KEY = (0, params_1.defineSecret)("ICICI_PG_SECRET_KEY");
// Not secret — ICICI echoes this back in every response; used as a sanity
// check that the advice actually belongs to this merchant account.
const ICICI_MERCHANT_ID = (0, params_1.defineString)("ICICI_MERCHANT_ID");
// The customer-facing app domain, used only to redirect the *browser* back
// into the app after a Payment Response — never used for the webhook's own
// identity (that's the whitelisted returnURL itself).
const APP_BASE_URL = (0, params_1.defineString)("APP_BASE_URL");
// Top-level collections a paymentOrders lookup is allowed to point at.
// Defense in depth: the paymentOrders doc is written by our own code, but
// this still stops a corrupted/malicious paymentOrders record from steering
// a write at an arbitrary collection.
const ALLOWED_COLLECTIONS = new Set(["companies", "Invoices", "whatsappActivationRequests"]);
// IST is UTC+5:30. Must stay in sync with istEndOfDay in functions/lib/index.js.
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
function istEndOfDay(baseDate, addDays) {
    const baseIST = new Date(baseDate.getTime() + IST_OFFSET_MS);
    const y = baseIST.getUTCFullYear();
    const m = baseIST.getUTCMonth();
    const d = baseIST.getUTCDate();
    return new Date(Date.UTC(y, m, d + addDays, 23, 59, 59, 999) - IST_OFFSET_MS);
}
/** Hash Calc V1: sort field names, concatenate values, HMAC-SHA256, hex, lowercase. */
function computeSecureHashV1(fields, secretKey) {
    const concatenated = Object.keys(fields)
        .filter((key) => key !== "secureHash")
        .filter((key) => fields[key] !== null && fields[key] !== undefined && String(fields[key]) !== "")
        .sort()
        .map((key) => String(fields[key]))
        .join("");
    return crypto.createHmac("sha256", secretKey).update(concatenated, "ascii").digest("hex").toLowerCase();
}
function timingSafeEqualHex(a, b) {
    const bufA = Buffer.from(a, "hex");
    const bufB = Buffer.from(b, "hex");
    if (bufA.length === 0 || bufA.length !== bufB.length)
        return false;
    return crypto.timingSafeEqual(bufA, bufB);
}
function verifySignature(req, secretKey) {
    var _a;
    const contentType = req.headers["content-type"] || "";
    if (contentType.includes("application/json")) {
        // Hash Calc V2: HMAC over the exact raw JSON bytes ICICI sent, hash
        // arrives in the `securehash` header (case-insensitive per spec).
        const headerHash = req.headers["securehash"];
        if (!headerHash || Array.isArray(headerHash))
            return false;
        const expected = crypto.createHmac("sha256", secretKey).update(req.rawBody).digest("hex").toLowerCase();
        return timingSafeEqualHex(expected, headerHash.toLowerCase());
    }
    // Hash Calc V1 (default): form-urlencoded body, secureHash is itself one
    // of the posted fields.
    const providedHash = (_a = req.body) === null || _a === void 0 ? void 0 : _a.secureHash;
    if (!providedHash || typeof providedHash !== "string")
        return false;
    const expected = computeSecureHashV1(req.body, secretKey);
    return timingSafeEqualHex(expected, providedHash.toLowerCase());
}
function parseAdvice(body) {
    var _a;
    const merchantTxnNo = body.merchantTxnNo;
    const txnID = body.txnID;
    if (!merchantTxnNo || !txnID)
        return null;
    const responseCode = String((_a = body.responseCode) !== null && _a !== void 0 ? _a : "");
    // "000" / "0000" = success. "R1000" = request initiated, not final
    // (mostly out-of-band UPI) — not actionable here, caller should no-op.
    // Anything else = failure.
    if (responseCode === "R1000")
        return null;
    const status = responseCode === "000" || responseCode === "0000" ? "success" : "failure";
    return {
        merchantTxnNo: String(merchantTxnNo),
        txnID: String(txnID),
        paymentID: body.paymentID != null ? String(body.paymentID) : null,
        status,
        amount: body.amount != null ? String(body.amount) : null,
    };
}
/** The payer's UPI ID and name, if ICICI sent them (field names vary by payment mode). */
function payerFrom(body) {
    const pick = (...keys) => {
        for (const k of keys) {
            const v = body[k];
            if (typeof v === "string" && v.trim())
                return v.trim().slice(0, 120);
        }
        return null;
    };
    return {
        upiId: pick("payerVPA", "payerVpa", "vpa", "customerVPA", "upiId"),
        name: pick("payerName", "customerName", "accountHolderName", "nameOnCard"),
    };
}
function withoutHash(body) {
    const out = {};
    for (const [k, v] of Object.entries(body)) {
        if (k.toLowerCase() === "securehash")
            continue;
        if (v === undefined || typeof v === "function")
            continue;
        out[k] = typeof v === "string" ? v.slice(0, 500) : v;
    }
    return out;
}
// Fallback quotas for WhatsApp orders created before createIciciOrder began
// stamping planQuota on the order. Must match WHATSAPP_PLANS in lib/index.js.
const WHATSAPP_PLAN_QUOTA = {
    sellar_10k: 10000,
    sellar_25k: 25000,
    sellar_50k: 50000,
    official_10k: 10000,
    official_25k: 25000,
    official_50k: 50000,
};
const whatsappKind = (order) => order.waKind || (order.planId && order.planId.startsWith("official_") ? "official" : "sellar");
// Unused messages from a still-valid plan carry over into a new one.
function carriedOverQuota(prevPlan, now) {
    if (!prevPlan || prevPlan.status !== "active" || typeof prevPlan.quotaTotal !== "number")
        return 0;
    const prevExpiry = prevPlan.expiresAt && prevPlan.expiresAt.toDate ? prevPlan.expiresAt.toDate() : null;
    if (prevExpiry && prevExpiry <= now)
        return 0;
    return Math.max(0, prevPlan.quotaTotal - (prevPlan.quotaUsed || 0));
}
// Marks the order's coupon as used by this company (one use per company,
// enforced by resolveCoupon in lib/index.js) and bumps its usage count.
function recordCouponRedemption(tx, order, orderId) {
    if (!order.couponCode || !order.targetDocId)
        return;
    tx.set(db.doc(`couponRedemptions/${order.couponCode}_${order.targetDocId}`), {
        code: order.couponCode,
        companyId: order.targetDocId,
        orderId,
        redeemedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    tx.set(db.doc(`coupons/${order.couponCode}`), { redemptionCount: admin.firestore.FieldValue.increment(1) }, { merge: true });
}
async function resolveOrder(merchantTxnNo) {
    const orderRef = db.collection("paymentOrders").doc(merchantTxnNo);
    const orderSnap = await orderRef.get();
    if (!orderSnap.exists)
        return null;
    const order = orderSnap.data();
    if (!order.targetCollection || !order.targetDocId)
        return null;
    if (!ALLOWED_COLLECTIONS.has(order.targetCollection))
        return null;
    return { orderRef, order, targetRef: db.doc(`${order.targetCollection}/${order.targetDocId}`) };
}
exports.paymentWebhook = (0, https_1.onRequest)({ secrets: [ICICI_SECRET_KEY], region: "us-central1" }, async (req, res) => {
    var _a;
    // ICICI's whitelisted returnURL is this same webhook for both the
    // server-to-server Payment Advice (Chapter 8, which expects a plain
    // 200/500 status — never redirect this one, since a redirect isn't a
    // successful-delivery status and would make ICICI retry forever) and
    // the browser-redirect Payment Response (Chapter 7, which should land
    // the customer somewhere friendly). This also covers the customer
    // hitting "back" on ICICI's hosted page, which re-navigates the
    // browser to this same URL, sometimes with a stale/invalid signature.
    // Heuristic: a browser navigation sends an HTML-accepting Accept
    // header; a server-to-server call doesn't.
    const acceptsHtml = String(req.headers["accept"] || "").includes("text/html");
    const configuredBaseUrl = APP_BASE_URL.value();
    const withScheme = configuredBaseUrl && !/^https?:\/\//i.test(configuredBaseUrl) ?
        `https://${configuredBaseUrl}` :
        configuredBaseUrl;
    const appBaseUrl = withScheme ? withScheme.replace(/\/$/, "") : null;
    // Every exit point goes through here: server-to-server calls get the
    // plain status/text ICICI's spec expects, browser navigations get
    // redirected to a friendly status page instead of raw text.
    // Set once the order is known, so the return page can send a WhatsApp
    // buyer back to WhatsApp instead of the subscription page.
    let returnProduct = "";
    const finish = (httpStatus, text, redirectStatusParam) => {
        if (acceptsHtml && appBaseUrl) {
            const productParam = returnProduct ? `&product=${returnProduct}` : "";
            const returnUrl = `${appBaseUrl}/subscription/payment-return`;
            res.redirect(302, `${returnUrl}?status=${redirectStatusParam}${productParam}`);
            return;
        }
        res.status(httpStatus).send(text);
    };
    if (req.method !== "POST") {
        finish(405, "Method Not Allowed", "failure");
        return;
    }
    if (!verifySignature(req, ICICI_SECRET_KEY.value())) {
        logger.warn("paymentWebhook: secureHash verification failed");
        finish(400, "Invalid signature", "failure");
        return;
    }
    const body = req.body;
    if (ICICI_MERCHANT_ID.value() && String((_a = body.merchantId) !== null && _a !== void 0 ? _a : "") !== ICICI_MERCHANT_ID.value()) {
        logger.warn("paymentWebhook: merchantId mismatch", { received: body.merchantId });
        finish(400, "Unknown merchant", "failure");
        return;
    }
    const advice = parseAdvice(body);
    if (!advice) {
        // Either malformed, or responseCode was R1000 (pending, not
        // actionable) — ack so ICICI doesn't retry a payload we don't
        // need to act on.
        logger.info("paymentWebhook: nothing to process", { body });
        finish(200, "OK", "pending");
        return;
    }
    const resolved = await resolveOrder(advice.merchantTxnNo);
    if (!resolved) {
        logger.error("paymentWebhook: no paymentOrders record for merchantTxnNo", {
            merchantTxnNo: advice.merchantTxnNo,
        });
        finish(400, "Unknown reference", "failure");
        return;
    }
    const { orderRef, order, targetRef } = resolved;
    if (order.targetCollection === "whatsappActivationRequests") {
        returnProduct = whatsappKind(order) === "official" ? "whatsapp_official" : "whatsapp";
    }
    // Idempotency: one doc per ICICI txnID, created in the same
    // transaction as the target update. A redelivered advice for a
    // txnID we've already processed is a no-op — still ack with 200.
    const idempotencyRef = db.collection("processedWebhookEvents").doc(advice.txnID);
    try {
        await db.runTransaction(async (tx) => {
            const idempotencySnap = await tx.get(idempotencyRef);
            if (idempotencySnap.exists) {
                logger.info("paymentWebhook: duplicate txnID, skipping", { txnID: advice.txnID });
                return;
            }
            // Activation (mirrors verifyRazorpayPayment's transaction in
            // functions/lib/index.js) needs the company's current expiry
            // before we can extend it — read before any writes.
            const shouldActivate = advice.status === "success" && order.targetCollection === "companies";
            const targetSnap = shouldActivate ? await tx.get(targetRef) : null;
            // Sellar WhatsApp plan: read the company's current WhatsApp
            // status now (reads must precede writes) so unused messages
            // from a still-valid plan carry over into the new one.
            const waQuota = order.planQuota || (order.planId ? WHATSAPP_PLAN_QUOTA[order.planId] : undefined);
            const shouldActivateWhatsapp = advice.status === "success" &&
                order.targetCollection === "whatsappActivationRequests" &&
                !!order.planId && !!order.targetDocId && !!waQuota;
            const waStatusRef = shouldActivateWhatsapp ?
                db.doc(`companies/${order.targetDocId}/whatsappStatus/current`) :
                null;
            const waStatusSnap = waStatusRef ? await tx.get(waStatusRef) : null;
            tx.set(idempotencyRef, {
                merchantTxnNo: advice.merchantTxnNo,
                paymentID: advice.paymentID,
                status: advice.status,
                processedAt: admin.firestore.FieldValue.serverTimestamp(),
            });
            tx.set(targetRef, {
                paymentStatus: advice.status,
                paymentId: advice.paymentID,
                icicTxnId: advice.txnID,
                ...(advice.amount !== null ? { paymentAmount: advice.amount } : {}),
                paymentUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
            }, { merge: true });
            tx.set(orderRef, {
                status: advice.status === "success" ? "paid" : "failed",
                ...(advice.status === "success" ? { paidAt: admin.firestore.FieldValue.serverTimestamp() } : {}),
                // Kept for partner fraud checks (payer UPI ID / name), without the hash.
                payer: payerFrom(body),
                rawAdvice: withoutHash(body),
            }, { merge: true });
            if (shouldActivate && targetSnap && order.planId) {
                const companyData = targetSnap.data() || {};
                const currentExpiry = companyData.expiryDate && companyData.expiryDate.toDate ?
                    companyData.expiryDate.toDate() :
                    new Date();
                // A renewal adds to what's left; an upgrade starts the new plan today.
                const baseDate = order.kind !== "upgrade" &&
                    currentExpiry > new Date() ? currentExpiry : new Date();
                const newExpiryDate = istEndOfDay(baseDate, order.planDays || 365);
                tx.set(targetRef, {
                    expiryDate: admin.firestore.Timestamp.fromDate(newExpiryDate),
                    // Orders made before 1y/3y plans carry a bare pack in planId.
                    pack: order.pack || order.planId.split(":")[0],
                    planTerm: order.planTerm || "1y",
                    validity: "active",
                    isTrial: false,
                    // Paid once: when this plan ends the shop is locked, not moved to the free plan.
                    hasPaid: true,
                    paidAt: admin.firestore.FieldValue.serverTimestamp(),
                }, { merge: true });
                recordCouponRedemption(tx, order, orderRef.id);
            }
            // Sellar WhatsApp plan — separate product from the
            // subscription above, never touches expiryDate/pack. Activates
            // the company on the shared Sellar number directly, writing the
            // same two docs setCompanyWhatsappConfig (lib/index.js) writes
            // for a super-admin activation, so no manual step is needed.
            // Official-number plan: the company sends from its own Snapto
            // account, which a super admin still has to connect — so only
            // record the paid plan; never switch activeTier here.
            // sendCompanyTemplate meters Snapto sends against it, and
            // submitSnaptoSetup only accepts details once it exists.
            if (shouldActivateWhatsapp && waStatusRef && waQuota && whatsappKind(order) === "official") {
                const now = new Date();
                const prev = (waStatusSnap && waStatusSnap.exists ? waStatusSnap.data() : {}) || {};
                const carriedOver = carriedOverQuota(prev.officialPlan, now);
                const quotaTotal = waQuota + carriedOver;
                const expiresAt = admin.firestore.Timestamp.fromDate(istEndOfDay(now, order.planDays || 365));
                tx.set(waStatusRef, {
                    officialPlan: {
                        planId: order.planId,
                        status: "active",
                        quotaTotal,
                        quotaUsed: 0,
                        expiresAt,
                    },
                }, { merge: true });
                tx.set(targetRef, {
                    officialPlanId: order.planId,
                    officialCarriedOverMessages: carriedOver,
                    officialPaidAt: admin.firestore.FieldValue.serverTimestamp(),
                }, { merge: true });
                recordCouponRedemption(tx, order, orderRef.id);
            }
            else if (shouldActivateWhatsapp && waStatusRef && waQuota) {
                const now = new Date();
                const prev = (waStatusSnap && waStatusSnap.exists ? waStatusSnap.data() : {}) || {};
                const carriedOver = prev.activeTier === "sellar" ? carriedOverQuota(prev.sellarPlan, now) : 0;
                const quotaTotal = waQuota + carriedOver;
                const expiresAt = admin.firestore.Timestamp.fromDate(istEndOfDay(now, order.planDays || 365));
                tx.set(waStatusRef, {
                    activeTier: "sellar",
                    active: true,
                    sellarPlan: {
                        planId: order.planId,
                        status: "active",
                        quotaTotal,
                        quotaUsed: 0,
                        expiresAt,
                    },
                }, { merge: true });
                tx.set(db.doc(`adminWhatsappConfig/${order.targetDocId}`), {
                    tier: "sellar",
                    active: true,
                    planId: order.planId,
                    quotaTotal,
                    quotaUsed: 0,
                    expiresAt,
                    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                    updatedByUid: "payment",
                }, { merge: true });
                tx.set(targetRef, {
                    status: "activated",
                    requestedPlanId: order.planId,
                    carriedOverMessages: carriedOver,
                    paidAt: admin.firestore.FieldValue.serverTimestamp(),
                    activatedAt: admin.firestore.FieldValue.serverTimestamp(),
                }, { merge: true });
                recordCouponRedemption(tx, order, orderRef.id);
            }
        });
        finish(200, "OK", advice.status);
    }
    catch (error) {
        logger.error("paymentWebhook: failed to process advice", { error, txnID: advice.txnID });
        // 500 so ICICI's advice retry mechanism gets a chance to redeliver
        // (only matters for the server-to-server path — finish() never
        // redirects a real advice call to a 200-only browser page).
        finish(500, "Internal Error", "failure");
    }
});
//# sourceMappingURL=paymentWebhook.js.map