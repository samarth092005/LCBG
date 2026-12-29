// Option A: Single clean 3-role model (MAKER / APPROVER / VIEWER)
export const APPROVER_ROLES = new Set(['APPROVER']);
export const FINANCE_ROLES = new Set(['APPROVER']);
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // 20 MB
export const STMT_ALLOWED_EXT = new Set(['.xlsx', '.xlsm', '.csv']);
export const DOC_ALLOWED_EXT = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.xlsx', '.csv']);
export const SAP_ALLOWED_EXT = new Set(['.xlsx', '.xlsm', '.csv']);
