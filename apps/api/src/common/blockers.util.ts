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
  'LC_CLOSURE',
  'BG_CLOSURE',
  'CLOSURE_NO_ORIGINAL',
]);

export interface DoaBand {
  max_amount_inr: number | null;
  tier: string;
  approver_role: string;
  requires_escalation?: boolean;
}

// B3: Config-driven DoA bands by instrument bucket (LC / BG), keeping strictly 3 roles (MAKER, APPROVER, VIEWER).
export const DEFAULT_DOA_BANDS: Record<'LC' | 'BG', DoaBand[]> = {
  BG: [
    { max_amount_inr: 100_000_000, tier: 'APPROVER_L1', approver_role: 'APPROVER' },
    { max_amount_inr: 500_000_000, tier: 'APPROVER_L2', approver_role: 'APPROVER' },
    { max_amount_inr: null, tier: 'BOARD_ESCALATION', approver_role: 'APPROVER', requires_escalation: true },
  ],
  LC: [
    { max_amount_inr: 150_000_000, tier: 'APPROVER_L1', approver_role: 'APPROVER' },
    { max_amount_inr: 500_000_000, tier: 'APPROVER_L2', approver_role: 'APPROVER' },
    { max_amount_inr: null, tier: 'BOARD_ESCALATION', approver_role: 'APPROVER', requires_escalation: true },
  ],
};

export function getDoaLimitForRole(role: string, bucket: 'LC' | 'BG' = 'BG'): number {
  const up = (role || '').toUpperCase();
  if (up === 'APPROVER') {
    const capped = DEFAULT_DOA_BANDS[bucket].filter((b) => b.max_amount_inr != null && !b.requires_escalation);
    return capped.length ? Math.max(...capped.map((b) => b.max_amount_inr!)) : 500_000_000;
  }
  return 0;
}

export function getRequiredDoaTier(
  amountInr: number,
  bucket: 'LC' | 'BG' = 'BG',
): { tier: string; approverRole: string; requiresEscalation: boolean; maxLimitInr: number } {
  const bands = DEFAULT_DOA_BANDS[bucket] || DEFAULT_DOA_BANDS.BG;
  const maxLimitInr = getDoaLimitForRole('APPROVER', bucket);
  for (const band of bands) {
    if (band.max_amount_inr == null || amountInr <= band.max_amount_inr) {
      return {
        tier: band.tier,
        approverRole: band.approver_role,
        requiresEscalation: Boolean(band.requires_escalation),
        maxLimitInr,
      };
    }
  }
  return { tier: 'BOARD_ESCALATION', approverRole: 'APPROVER', requiresEscalation: true, maxLimitInr };
}

// E3: Basic legal counterparty name validation (flags abbreviations like "NHAI" unless full legal form / matched).
export function checkLegalCounterpartyName(name: string): { status: 'OK' | 'NEEDS_REVIEW'; detail: string } {
  const clean = (name || '').trim();
  if (!clean) return { status: 'NEEDS_REVIEW', detail: 'Counterparty legal name is required (R02).' };
  const words = clean.split(/\s+/).filter(Boolean);
  const legalSuffix = /\b(ltd|limited|pvt|private|llp|inc|corp|corporation|authority|ministry|department|board|trust|bank|gmbh|sa|bv|plc)\b/i;
  if (clean.length < 6 || (words.length === 1 && !legalSuffix.test(clean))) {
    return {
      status: 'NEEDS_REVIEW',
      detail: `R02: "${clean}" looks like a short abbreviation — enter the exact legal name matching Business Partner master.`,
    };
  }
  return { status: 'OK', detail: `Legal name looks complete: "${clean}".` };
}

function daysBetween(fromIso: string | null | undefined, toIso: string): number {
  if (!fromIso) return 0;
  const from = Date.parse(String(fromIso).slice(0, 10));
  const to = Date.parse(String(toIso).slice(0, 10));
  if (Number.isNaN(from) || Number.isNaN(to)) return 0;
  return Math.max(0, Math.floor((to - from) / 86_400_000));
}

/**
 * @deprecated AR-2: Canonical rule & blocker evaluation lives in the Python engine
 * (`services/engine/lcbg_engine/blockers.py` & `config/rules.yaml`) and is called via
 * `EngineClientService.evaluateRules()` / `deriveBlockers()`. Keep this helper strictly
 * as an offline fallback for snapshot-mode tests when `ENGINE_URL` is unset.
 */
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
      who_fixes: 'MAKER',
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
      who_fixes: 'MAKER',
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
      who_fixes: 'MAKER',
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
      who_fixes: 'MAKER',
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
      who_fixes: 'MAKER',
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
  if (up.includes('LC_CLOS') || up.includes('LC CLOS')) return 'LC_CLOSURE';
  if (up.includes('BG_CLOS') || up.includes('BG CLOS')) return 'BG_CLOSURE';
  if (up.includes('INDEMN') || up.includes('NO_ORIGINAL') || up.includes('CLOSURE_NO_ORIGINAL')) return 'CLOSURE_NO_ORIGINAL';
  if (up.includes('CLOSURE')) return 'BG_CLOSURE';
  return 'CREATION';
}

/**
 * Portal-driven closure-check synchronization.
 * Automatically updates BG/LC closure checks from real uploaded docs,
 * UC1 workflow sign-offs, claim expiry dates, and deal status.
 * Feed-only checks (BG_5, BG_6, BG_7, BG_9) are never faked.
 */
export function syncAutoClosureChecks(
  inst: {
    status?: string | null;
    docs?: string[] | null;
    claim_expiry_date?: string | null;
    uc1_workflow?: { owner_confirmed_by?: string | null; treasury_approved_by?: string | null } | null;
    closure_checks?: Array<{ item_code: string; item_label?: string; done: boolean; auto?: boolean }> | null;
    closure_items_done?: number;
    closure_items_total?: number;
  },
  asOf: string,
): number {
  const checks = Array.isArray(inst.closure_checks) ? inst.closure_checks : [];
  if (checks.length === 0) return 0;

  const docs = new Set((inst.docs || []).map((d) => String(d).toUpperCase()));
  const status = String(inst.status || '').toUpperCase();
  const claimExpired = Boolean(inst.claim_expiry_date && String(inst.claim_expiry_date).slice(0, 10) < String(asOf).slice(0, 10));
  const ownerConfirmed = Boolean(inst.uc1_workflow?.owner_confirmed_by);

  for (const cc of checks) {
    const code = String(cc.item_code || '').toUpperCase();
    const labelUp = String(cc.item_label || '').toUpperCase();
    if (code === 'BG_1' && ownerConfirmed) cc.done = true;
    else if (code === 'BG_2' && docs.has('RELEASE_LETTER')) cc.done = true;
    else if (code === 'BG_3') cc.done = docs.has('CANCELLATION_ADVICE');
    else if (code === 'BG_4') cc.done = claimExpired || status === 'CLOSED';
    else if (code === 'BG_8') cc.done = status === 'CLOSED';
    else if (code === 'LC_1' && labelUp.includes('NO DOCUMENTS')) {
      cc.done = status === 'CLOSED' || status === 'PAID';
    } else if (code === 'LC_2' || labelUp.includes('ALL PAYMENTS MADE')) {
      cc.done = status === 'PAID' || status === 'CLOSED' || docs.has('PAYMENT_ADVICE');
    } else if (code === 'LC_3' || labelUp.includes('UNUSED BALANCE')) {
      cc.done = status === 'CLOSED' || status === 'PAID';
    } else if (code === 'LC_4' || labelUp.includes('MARGIN RELEASE')) {
      cc.done = status === 'CLOSED' || docs.has('FD_RELEASE_ADVICE');
    } else if (code === 'LC_5' || labelUp.includes('BILL OF ENTRY')) {
      cc.done = docs.has('BILL_OF_ENTRY');
    } else if (code === 'LC_6' || labelUp.includes('TRM')) {
      cc.done = status === 'CLOSED';
    }
  }

  const doneCount = checks.filter((c) => c.done).length;
  inst.closure_items_done = doneCount;
  inst.closure_items_total = checks.length;
  return doneCount;
}
