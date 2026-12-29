export type CaseActionMode = 'UC1_CLOSURE' | 'UC3_VERIFY' | 'LC_CHECK' | 'READ_ONLY';

export interface CaseTemplate {
  key: 'ISSUED_BG' | 'RECEIVED_BG' | 'IMPORT_LC' | 'EXPORT_LC' | 'SBLC' | 'CLOSED';
  label: string;
  actionMode: CaseActionMode;
  showActionCard: boolean;
  showCustody: boolean;
  defaultCustodyHolder: 'BENEFICIARY' | 'TREASURY_SAFE' | 'BANK' | 'COURIER';
  showClosureDocsAsRequired: boolean;
  readOnly: boolean;
  bankEvents: Array<'ISSUED' | 'AMENDED' | 'CHARGES' | 'PAYMENT' | 'CANCELLATION'>;
  bankMissingHint: string;
}

const CLOSURE_STATUSES = new Set([
  'EXPIRING_SOON',
  'IN_CLAIM_PERIOD',
  'OVERDUE_FOR_CLOSURE',
  'READY_TO_CLOSE',
  'INVOKED',
]);

export function isClosureDocType(docType: string): boolean {
  const up = String(docType || '').toUpperCase();
  return (
    up.includes('RELEASE') ||
    up.includes('CANCELLATION') ||
    up.includes('DISCHARGE') ||
    up.includes('BOE') ||
    up.includes('BILL_OF_ENTRY') ||
    up.includes('BRC')
  );
}

export function getCaseTemplate(inst: {
  kind?: string | null;
  direction?: string | null;
  status?: string | null;
  bank_short?: string | null;
}): CaseTemplate {
  const status = String(inst.status || '').toUpperCase();
  const kind = String(inst.kind || '').toUpperCase();
  const direction = String(inst.direction || '').toUpperCase();
  const bank = inst.bank_short || 'bank';

  if (status === 'CLOSED') {
    return {
      key: 'CLOSED',
      label: 'Closed Case (Read-Only)',
      actionMode: 'READ_ONLY',
      showActionCard: false,
      showCustody: false,
      defaultCustodyHolder: 'BANK',
      showClosureDocsAsRequired: true,
      readOnly: true,
      bankEvents: [],
      bankMissingHint: 'Case closed.',
    };
  }

  if (kind === 'RECEIVED_BG' || (kind.includes('BG') && direction === 'RECEIVED')) {
    return {
      key: 'RECEIVED_BG',
      label: 'Received BG',
      actionMode: 'UC3_VERIFY',
      showActionCard: true,
      showCustody: true,
      defaultCustodyHolder: 'TREASURY_SAFE',
      showClosureDocsAsRequired: CLOSURE_STATUSES.has(status),
      readOnly: false,
      bankEvents: ['ISSUED', 'AMENDED', 'CANCELLATION'],
      bankMissingHint: `Upload ${bank} confirmation in Bank Check to verify.`,
    };
  }

  if (kind === 'SBLC') {
    return {
      key: 'SBLC',
      label: 'Standby LC (SBLC)',
      actionMode: 'UC1_CLOSURE',
      showActionCard: CLOSURE_STATUSES.has(status),
      showCustody: true,
      defaultCustodyHolder: 'BENEFICIARY',
      showClosureDocsAsRequired: CLOSURE_STATUSES.has(status),
      readOnly: false,
      bankEvents: ['ISSUED', 'AMENDED', 'CHARGES', 'PAYMENT', 'CANCELLATION'],
      bankMissingHint: `Upload ${bank} statement in Bank Check to match.`,
    };
  }

  if (kind === 'IMPORT_LC' || (kind.includes('LC') && direction !== 'RECEIVED' && direction !== 'EXPORT')) {
    return {
      key: 'IMPORT_LC',
      label: 'Import Letter of Credit',
      actionMode: 'LC_CHECK',
      showActionCard: false,
      showCustody: false,
      defaultCustodyHolder: 'BANK',
      showClosureDocsAsRequired: CLOSURE_STATUSES.has(status) || status === 'PAYMENT_DUE',
      readOnly: false,
      bankEvents: ['ISSUED', 'AMENDED', 'CHARGES', 'PAYMENT', 'CANCELLATION'],
      bankMissingHint: `Upload ${bank} statement in Bank Check to match.`,
    };
  }

  if (kind === 'EXPORT_LC' || kind.includes('LC')) {
    return {
      key: 'EXPORT_LC',
      label: 'Export Letter of Credit',
      actionMode: 'LC_CHECK',
      showActionCard: false,
      showCustody: false,
      defaultCustodyHolder: 'BANK',
      showClosureDocsAsRequired: CLOSURE_STATUSES.has(status) || status === 'PAYMENT_DUE',
      readOnly: false,
      bankEvents: ['ISSUED', 'AMENDED', 'CHARGES', 'PAYMENT', 'CANCELLATION'],
      bankMissingHint: `Upload ${bank} statement in Bank Check to match.`,
    };
  }

  // Default: ISSUED_BG
  return {
    key: 'ISSUED_BG',
    label: 'Issued Bank Guarantee',
    actionMode: 'UC1_CLOSURE',
    showActionCard: CLOSURE_STATUSES.has(status),
    showCustody: true,
    defaultCustodyHolder: 'BENEFICIARY',
    showClosureDocsAsRequired: CLOSURE_STATUSES.has(status),
    readOnly: false,
    bankEvents: ['ISSUED', 'AMENDED', 'CHARGES', 'PAYMENT', 'CANCELLATION'],
    bankMissingHint: `Upload ${bank} statement in Bank Check to match.`,
  };
}
