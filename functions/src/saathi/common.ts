// Shared pieces for the Saathi services: dependencies, partner records and small readers.
import type {firestore} from "firebase-admin";
import {asDate, istMonth, prevMonth} from "./dates";
import {EngineOwner} from "./engine";
import {PartnerKind, PartnerStatus, PLAN_IDS, PlanId, SaathiError, Term, TierName} from "./types";

export type Db = firestore.Firestore;
export type Tx = firestore.Transaction;
export type Ref = firestore.DocumentReference;

export interface Deps {
    db: Db;
    now: () => Date;
}

/** Who is calling a Saathi function. */
export interface Caller {
    uid: string;
    name: string;
    /** Super admin, or a Sellar admin (sellarRole claim). */
    admin: boolean;
}

export const TIERS: TierName[] = ["Bronze", "Silver", "Gold", "Platinum", "Diamond"];

export function tierName(v: unknown): TierName {
    const s = String(v || "").trim().toLowerCase();
    return TIERS.find((t) => t.toLowerCase() === s) || "Bronze";
}

export const str = (
    x: unknown,
    max = 200,
) => (typeof x === "string" ? x.trim().replace(/\s+/g, " ").slice(0, max) : "");
export const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : Number(x) || 0);

export interface PartnerRec {
    id: string;
    name: string;
    city: string;
    code: string;
    kind: PartnerKind;
    status: PartnerStatus;
    tier: TierName;
    recruiterId: string | null;
    firstPaidSaleAt: Date | null;
    kycStatus: "none" | "submitted" | "verified" | "rejected";
    gstRegistered: boolean;
    gstin: string | null;
}

export function toPartner(id: string, x: Record<string, unknown>): PartnerRec {
    const addr = (x.address && typeof x.address === "object" ? x.address : {}) as Record<string, unknown>;
    const kyc = (x.kyc && typeof x.kyc === "object" ? x.kyc : {}) as Record<string, unknown>;
    const gst = (x.gst && typeof x.gst === "object" ? x.gst : {}) as Record<string, unknown>;
    const kind = x.kind === "agency" || x.kind === "referral" ? x.kind : "agent";
    const status = ["dormant", "locked", "removed"].includes(String(x.status)) ? (x.status as PartnerStatus) : "active";
    const kycStatus = ["submitted", "verified", "rejected"].includes(String(kyc.status)) ?
        (kyc.status as PartnerRec["kycStatus"]) :
        "none";
    return {
        id,
        name: str(x.name) || "Partner",
        city: str(x.city) || str(addr.city),
        code: str(x.ownReferralCode).toUpperCase(),
        kind,
        status,
        tier: tierName(x.tier),
        recruiterId: str(x.recruiterId) || null,
        firstPaidSaleAt: asDate(x.firstPaidSaleAt),
        kycStatus,
        gstRegistered: gst.registered === true,
        gstin: str(gst.gstin) || null,
    };
}

export async function readPartner(db: Db, id: string | null | undefined, tx?: Tx): Promise<PartnerRec | null> {
    if (!id) return null;
    const ref = db.doc(`agents/${id}`);
    const snap = tx ? await tx.get(ref) : await ref.get();
    return snap.exists ? toPartner(id, snap.data() as Record<string, unknown>) : null;
}

export const monthRef = (db: Db, agentId: string, month: string) => db.doc(`agents/${agentId}/months/${month}`);

export interface MonthDoc {
    lineUsed: number;
    ownPaidSales: number;
}
export const toMonth = (x: Record<string, unknown> | undefined): MonthDoc => ({
    lineUsed: num(x?.lineUsed),
    ownPaidSales: num(x?.ownPaidSales),
});

/** The engine's view of a partner: renewal money needs an own sale last calendar month. */
export function engineOwner(p: PartnerRec, lastMonth: MonthDoc): EngineOwner {
    return {
        id: p.id,
        kind: p.kind,
        tier: p.tier,
        status: p.status,
        activeForRenewals: p.status !== "locked" && p.status !== "removed" && lastMonth.ownPaidSales > 0,
    };
}

export {istMonth, prevMonth};

/** "pos_pro", "pos_pro:3y" or "pos_pro_3y" → plan and term. */
export function parsePlan(planId: unknown, planDays?: unknown): {planId: PlanId; term: Term} | null {
    const raw = String(planId || "").trim().toLowerCase();
    const [p, t] = raw.split(":");
    const plan = PLAN_IDS.find((x) => x === p) || PLAN_IDS.find((x) => raw.startsWith(x));
    if (!plan) return null;
    const term: Term = t === "3y" || raw.endsWith("_3y") || num(planDays) >= 1000 ? "3y" : "1y";
    return {planId: plan, term};
}

export function requireAdmin(c: Caller) {
    if (!c.admin) throw new SaathiError("permission-denied", "Only Sellar admins can do this.");
}

export const isSafeId = (x: unknown): x is string => typeof x === "string" && !!x && !x.includes("/") && x.length < 200;
