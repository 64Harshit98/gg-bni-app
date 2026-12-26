"use strict";
// Sellar Saathi CRM: shared shapes for crmLeads, leadIndex and the callables.
// The client mirror is src/lib/crm/types.ts: keep the two in step.
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_SETTINGS = exports.OUTCOMES = exports.LOGGABLE = exports.ACTIVITY_TYPES = exports.MET_AT = exports.SOURCES = exports.PLANS = exports.TEMPERATURES = exports.OPEN_STAGES = exports.STAGES = void 0;
exports.STAGES = ["new", "contacted", "interested", "demo", "ready", "not_interested", "lost"];
exports.OPEN_STAGES = ["new", "contacted", "interested", "demo", "ready"];
exports.TEMPERATURES = ["hot", "warm", "cold"];
exports.PLANS = ["pos_basic", "pos_pro", "catalogue_pro", "enterprise"];
exports.SOURCES = [
    "agent",
    "sellar_signup",
    "sellar_website",
    "sellar_import",
    "sellar_calling",
    "whatsapp_reply",
    "handover",
];
/** Where a partner met the shop. Free text is not allowed so reports stay groupable. */
exports.MET_AT = ["walk_in", "market_visit", "referral", "expo", "cold_call", "whatsapp", "other"];
exports.ACTIVITY_TYPES = [
    "call",
    "whatsapp",
    "visit",
    "note",
    "created",
    "edit",
    "stage",
    "task",
    "assign",
    "hold",
    "owner",
    "system", // written by the server
];
exports.LOGGABLE = ["call", "whatsapp", "visit", "note"];
exports.OUTCOMES = ["interested", "call_back", "no_answer", "busy", "not_interested", "wrong_number"];
exports.DEFAULT_SETTINGS = {
    holdDays: 15,
    dailyCap: 50,
    // 1-year prices from 1 Jan 2027, before GST.
    planPrices: { pos_basic: 999, pos_pro: 2999, catalogue_pro: 3999, enterprise: 4999 },
};
//# sourceMappingURL=types.js.map