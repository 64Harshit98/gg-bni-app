"use strict";
// Sellar Saathi money model: plans, sales, ledger lines and the versioned rules.
// The engine (engine.ts) is pure and works on these types; service code reads and
// writes them in Firestore.
Object.defineProperty(exports, "__esModule", { value: true });
exports.SaathiError = exports.PLAN_NAME = exports.TERM_DAYS = exports.TERM_MONTHS = exports.PLAN_IDS = void 0;
exports.PLAN_IDS = ["pos_basic", "pos_pro", "catalogue_pro", "enterprise"];
exports.TERM_MONTHS = { "1y": 12, "3y": 36 };
exports.TERM_DAYS = { "1y": 365, "3y": 1095 };
exports.PLAN_NAME = {
    pos_basic: "Calci",
    pos_pro: "POS",
    catalogue_pro: "Catalogue",
    enterprise: "Enterprise",
};
class SaathiError extends Error {
    constructor(code, message, details) {
        super(message);
        this.code = code;
        this.details = details;
    }
}
exports.SaathiError = SaathiError;
//# sourceMappingURL=types.js.map