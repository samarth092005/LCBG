export interface DerivedBlocker {
  id: string;
  deal_no: string;
  step: string;
  rule_id: string;
  label: string;
  why: string;
  who_fixes: string;
  whose_move: string;
  reason_code: string;
  days_waiting: number;
  normal_days: number;
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  fix_type: 'UPLOAD' | 'CHASE' | 'CONFIRM' | 'DECIDE' | 'FLAG_SAP';
  fix_types: string[];
  required_doc_type?: string;
  status: string;
}

export const APPROVAL_GATES = new Set([
  'CREATION',
  'AMENDMENT',
  'WAIVER',
  'INVOCATION',
  'CLOSURE_NO_ORIGINAL',
]);

export function getDoaLimitForRole(role: string): number {
  switch ((role || '').toUpperCase()) {
    case 'CFO':
    case 'ADMIN':
      return 500_000_000;
    case 'TREASURY_HEAD':
      return 50_000_000;
    case 'TREASURY':
      return 10_000_000;
    default:
      return 0;
  }
}

export function getRequiredDoaTier(amountInr: number): { tier: string; approverRole: string } {
  if (amountInr > 500_000_000) return { tier: 'BOARD', approverRole: 'BOARD' };
  if (amountInr > 50_000_000) return { tier: 'CFO', approverRole: 'CFO' };
  if (amountInr > 10_000_000) return { tier: 'TREASURY_HEAD', approverRole: 'TREASURY_HEAD' };
  return { tier: 'TREASURY', approverRole: 'TREASURY' };
}

function daysBetween(fromIso: string | null | undefined, toIso: string): number {
  if (!fromIso) return 0;
  const from = Date.parse(String(fromIso).slice(0, 10));
  const to = Date.parse(String(toIso).slice(0, 10));
  if (Number.isNaN(from) || Number.isNaN(to)) return 0;
  return Math.max(0, Math.floor((to - from) / 86_400_000));
}

export function deriveBlockersForInstrument(
  inst: {
    deal_no?: string | null;
    kind?: string | null;
    status?: string | null;
    docs?: string[] | null;
    data_issue?: boolean | null;
    end_date?: string | null;
    claim_expiry_date?: string | null;
    maturity_date?: string | null;
  },
  asOf: string,
): DerivedBlocker[] {
  const dealNo = String(inst.deal_no || '').trim();
  if (!dealNo || inst.status === 'CLOSED') return [];
  const docs = Array.isArray(inst.docs) ? inst.docs.map((d) => String(d).toUpperCase()) : [];
  const out: DerivedBlocker[] = [];

  if (inst.kind === 'RECEIVED_BG' && !docs.includes('BANK_VERIFICATION') && !docs.includes('BANK_CONFIRMATION')) {
    out.push({
      id: `${dealNo}:DB-02`,
      deal_no: dealNo,
      step: 'S3',
      rule_id: 'DB-02',
      label: 'Verify received BG with issuing bank',
      why: 'Received BG has not been verified with the issuing bank.',
      who_fixes: 'TREASURY',
      whose_move: 'BANK',
      reason_code: 'VERIFY_PENDING',
      days_waiting: daysBetween(inst.end_date, asOf),
      normal_days: 5,
      severity: 'CRITICAL',
      fix_type: 'UPLOAD',
      fix_types: ['UPLOAD', 'CHASE'],
      required_doc_type: 'BANK_CONFIRMATION',
      status: 'OPEN',
    });
  }

  if (inst.status === 'PAYMENT_DUE' && !docs.includes('ACCEPTANCE_ADVICE') && !docs.includes('PAYMENT_ADVICE')) {
    out.push({
      id: `${dealNo}:DOC-ACCEPT`,
      deal_no: dealNo,
      step: 'S4',
      rule_id: 'DOC-CHECK',
      label: 'Upload acceptance advice',
      why: 'Payment due in SAP, but bank acceptance advice proof is not uploaded.',
      who_fixes: 'TREASURY',
      whose_move: 'BANK',
      reason_code: 'MISSING_PROOF',
      days_waiting: daysBetween(inst.maturity_date || inst.end_date, asOf),
      normal_days: 3,
      severity: 'HIGH',
      fix_type: 'UPLOAD',
      fix_types: ['UPLOAD', 'CHASE'],
      required_doc_type: 'ACCEPTANCE_ADVICE',
      status: 'OPEN',
    });
  }

  if (inst.status === 'OVERDUE_FOR_CLOSURE' && !docs.includes('CANCELLATION_ADVICE')) {
    out.push({
      id: `${dealNo}:CLOSE-BG`,
      deal_no: dealNo,
      step: 'S6',
      rule_id: 'R11',
      label: 'Upload cancellation advice',
      why: 'Claim period passed, but bank cancellation advice is missing.',
      who_fixes: 'TREASURY',
      whose_move: 'BANK',
      reason_code: 'CANCEL_ADVICE_PENDING',
      days_waiting: daysBetween(inst.claim_expiry_date || inst.end_date, asOf),
      normal_days: 7,
      severity: 'HIGH',
      fix_type: 'UPLOAD',
      fix_types: ['UPLOAD', 'CHASE'],
      required_doc_type: 'CANCELLATION_ADVICE',
      status: 'OPEN',
    });
  }

  if (inst.status === 'EXPIRING_SOON') {
    out.push({
      id: `${dealNo}:EXP-DECIDE`,
      deal_no: dealNo,
      step: 'S5',
      rule_id: 'R04',
      label: 'Decide extend or release',
      why: 'Instrument is expiring soon — confirm whether to extend or release.',
      who_fixes: 'BUSINESS',
      whose_move: 'US',
      reason_code: 'EXPIRY_DECISION_PENDING',
      days_waiting: 0,
      normal_days: 15,
      severity: 'MEDIUM',
      fix_type: 'DECIDE',
      fix_types: ['DECIDE', 'CHASE'],
      status: 'OPEN',
    });
  }

  if (inst.data_issue) {
    out.push({
      id: `${dealNo}:DATA-FIX`,
      deal_no: dealNo,
      step: 'S1',
      rule_id: 'DB-01',
      label: 'Flag SAP data issue',
      why: 'SAP master data is incomplete or invalid (missing claim date or bank ref).',
      who_fixes: 'TREASURY',
      whose_move: 'SAP',
      reason_code: 'DATA_ISSUE',
      days_waiting: 0,
      normal_days: 2,
      severity: 'HIGH',
      fix_type: 'FLAG_SAP',
      fix_types: ['FLAG_SAP', 'CONFIRM'],
      status: 'OPEN',
    });
  }

  return out;
}

export function normalizeGateName(raw: string | undefined): string {
  const up = String(raw || 'CREATION').trim().toUpperCase();
  if (APPROVAL_GATES.has(up)) return up;
  if (up.includes('AMEND') || up.includes('EXTEN') || up.includes('INCREAS')) return 'AMENDMENT';
  if (up.includes('WAIV') || up.includes('DISCREP')) return 'WAIVER';
  if (up.includes('INVOC')) return 'INVOCATION';
  if (up.includes('CLOSURE') || up.includes('INDEMN') || up.includes('NO_ORIGINAL')) return 'CLOSURE_NO_ORIGINAL';
  return 'CREATION';
}
