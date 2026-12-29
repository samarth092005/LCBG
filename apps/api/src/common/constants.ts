export const APPROVER_ROLES = new Set(['APPROVER', 'TREASURY_HEAD', 'CFO', 'ADMIN']);
// SEC-04: Do not grant every MAKER automatic FI posting visibility.
export const FINANCE_ROLES = new Set(['APPROVER', 'FINANCE', 'TREASURY_HEAD', 'CFO', 'AUDITOR', 'ADMIN']);
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // 20 MB
export const STMT_ALLOWED_EXT = new Set(['.xlsx', '.xlsm', '.csv']);
export const DOC_ALLOWED_EXT = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.xlsx', '.csv']);
export const SAP_ALLOWED_EXT = new Set(['.xlsx', '.xlsm', '.csv']);
