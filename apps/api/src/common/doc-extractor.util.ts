import * as zlib from 'zlib';

/**
 * C4 & D3 — Unified deterministic extractor & field-level validator for LC/BG documents.
 * Supports plain text, uncompressed PDF strings, and FlateDecode-compressed PDF streams.
 * Never fabricates values: returns UNREADABLE if binary/no text, MISMATCH on hard conflict,
 * NEEDS_REVIEW on warnings/missing fields, MATCHED on full hit.
 */

export interface ValidationCheckItem {
  field: string;
  expected: string;
  extracted: string;
  status: 'PASS' | 'FAIL' | 'WARN';
  rule: string;
  reason: string;
}

export interface DocExtractionResult {
  status: 'MATCHED' | 'NEEDS_REVIEW' | 'MISMATCH' | 'UNREADABLE';
  extracted: {
    ref_match: boolean;
    has_date: boolean;
    has_cancel_wording: boolean;
    has_amount_hint: boolean;
    matched_ref?: string | null;
    detected_dates?: string[];
  };
  issues: string[];
  validation_checks: ValidationCheckItem[];
}

function extractPrintableFromPdf(buffer: Buffer): string {
  const chunks: string[] = [];
  const latin = buffer.toString('latin1');
  chunks.push(latin.replace(/[^\x20-\x7E\r\n]/g, ' '));

  // Attempt to inflate FlateDecode PDF streams (standard compressed PDFs)
  let pos = 0;
  let inflatedCount = 0;
  while (inflatedCount < 20) {
    const streamIdx = buffer.indexOf('stream', pos);
    if (streamIdx === -1) break;
    let dataStart = streamIdx + 6;
    if (buffer[dataStart] === 0x0d && buffer[dataStart + 1] === 0x0a) dataStart += 2;
    else if (buffer[dataStart] === 0x0a || buffer[dataStart] === 0x0d) dataStart += 1;
    const endIdx = buffer.indexOf('endstream', dataStart);
    if (endIdx === -1) break;
    const rawSlice = buffer.subarray(dataStart, endIdx);
    try {
      const inflated = zlib.inflateSync(rawSlice);
      const text = inflated.toString('latin1').replace(/[^\x20-\x7E\r\n]/g, ' ');
      if (text.trim().length > 0) {
        // Pull literal strings inside PDF parentheses (...) too for clean text matching
        const parenMatches = text.match(/\(([^()\\]*(?:\\.[^()\\]*)*)\)/g);
        if (parenMatches && parenMatches.length > 0) {
          chunks.push(parenMatches.map((m) => m.slice(1, -1).replace(/\\([()\\])/g, '$1')).join(' '));
        }
        chunks.push(text);
        inflatedCount += 1;
      }
    } catch {
      // Not a zlib stream — skip safely
    }
    pos = endIdx + 9;
  }
  return chunks.join('\n');
}

function normalizeRef(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

const RULE_BY_DOC_TYPE: Record<string, string> = {
  COMMERCIAL_INVOICE: 'UCP 600 Art. 18',
  INVOICE: 'UCP 600 Art. 18',
  PACKING_LIST: 'UCP 600 Art. 14',
  BILL_OF_LADING: 'UCP 600 Art. 20',
  AIRWAY_BILL: 'UCP 600 Art. 23',
  CERT_ORIGIN: 'UCP 600 Art. 14',
  CERT_OF_ORIGIN: 'UCP 600 Art. 14',
  LC_ISSUE_ADVICE: 'MT700 / UCP 600',
  MT700: 'MT700 / UCP 600',
  ISSUE_ADVICE: 'MT700 / UCP 600',
  DOC_ARRIVAL_ADVICE: 'UCP 600 Art. 16',
  ACCEPTANCE_ADVICE: 'UCP 600 Art. 16',
  PAYMENT_ADVICE: 'SAP TRM / R08',
  BILL_OF_ENTRY: 'FEMA / IDPMS',
  CANCELLATION_ADVICE: 'URDG 758 / R11',
  FD_RELEASE_ADVICE: 'SAP TRM / Margin FD',
  RELEASE_LETTER: 'URDG 758 / R09',
  BANK_CONFIRMATION: 'URDG 758 / R04',
  BANK_VERIFICATION: 'URDG 758 / R04',
  BG_SCAN: 'URDG 758',
  LC_SCAN: 'UCP 600',
};

export function extractAndVerifyAdvice(
  buffer: Buffer | undefined,
  fileName: string,
  docType: string,
  deal: {
    deal_no?: string | null;
    bank_ref_no?: string | null;
    amount_inr?: number | null;
    currency?: string | null;
    end_date?: string | null;
    counterparty?: string | null;
  },
): DocExtractionResult {
  const upperType = String(docType || '').toUpperCase();
  const rule = RULE_BY_DOC_TYPE[upperType] || 'TradeDesk Check';
  const ext = (fileName.split('.').pop() || '').toLowerCase();

  if (!buffer || buffer.length === 0) {
    return {
      status: 'UNREADABLE',
      extracted: { ref_match: false, has_date: false, has_cancel_wording: false, has_amount_hint: false, matched_ref: null, detected_dates: [] },
      issues: ['Empty file buffer — cannot verify document content.'],
      validation_checks: [
        { field: 'file_content', expected: 'Readable PDF/image/text', extracted: 'Empty', status: 'FAIL', rule, reason: 'Empty file buffer.' },
      ],
    };
  }

  const imageExts = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'tiff', 'tif', 'heic'];
  if (imageExts.includes(ext)) {
    return {
      status: 'UNREADABLE',
      extracted: { ref_match: false, has_date: false, has_cancel_wording: false, has_amount_hint: false, matched_ref: null, detected_dates: [] },
      issues: ['DOC-01: Scanned image could not be read locally — Gemini Vision OCR required (never returning fake MISMATCH).'],
      validation_checks: [
        { field: 'ocr_required', expected: 'Readable text', extracted: `Image (.${ext})`, status: 'WARN', rule, reason: 'Image/scan requires configured Vision OCR provider.' },
      ],
    };
  }

  const rawText = ext === 'pdf'
    ? extractPrintableFromPdf(buffer)
    : buffer.toString('latin1').replace(/[^\x20-\x7E\r\n]/g, ' ');
  const isTextLike = ['txt', 'csv', 'json', 'xml', 'eml'].includes(ext);
  if (!isTextLike && rawText.replace(/\s+/g, '').length < 20) {
    return {
      status: 'UNREADABLE',
      extracted: { ref_match: false, has_date: false, has_cancel_wording: false, has_amount_hint: false, matched_ref: null, detected_dates: [] },
      issues: ['Scanned/compressed PDF has no readable text — needs OCR or manual review.'],
      validation_checks: [
        { field: 'ocr_required', expected: 'Readable text', extracted: 'No text layer', status: 'WARN', rule, reason: 'PDF has no readable text layer.' },
      ],
    };
  }

  const upper = rawText.toUpperCase();
  const normText = normalizeRef(rawText);
  const dealNo = String(deal.deal_no || '').trim().toUpperCase();
  const bankRef = String(deal.bank_ref_no || '').trim().toUpperCase();
  // TD-09: Match either bank_ref_no (preferred, what real bank advices carry) OR SAP deal_no.
  const bankRefMatch = Boolean(bankRef && (upper.includes(bankRef) || normText.includes(normalizeRef(bankRef))));
  const dealNoMatch = Boolean(dealNo && (upper.includes(dealNo) || normText.includes(normalizeRef(dealNo))));
  const refMatch = bankRefMatch || dealNoMatch;
  const matchedRef = bankRefMatch ? bankRef : dealNoMatch ? dealNo : null;

  const dateMatches = rawText.match(/\b(\d{4}-\d{2}-\d{2}|\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4}|\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\s+\d{4})\b/gi) || [];
  const hasDate = dateMatches.length > 0;
  const hasCancel = /\b(CANCEL|CANCELLED|CANCELED|DISCHARGE|DISCHARGED|RELEASED|EXTINGUISH|EXTINGUISHED|CLOSED)\b/i.test(rawText);
  const hasPaymentWord = /\b(PAID|PAYMENT|SETTLED|REMITTED|DEBITED|UTR|SWIFT|MT103|VALUE\s+DATE)\b/i.test(rawText);
  const hasAcceptanceWord = /\b(ACCEPT|ACCEPTED|ACCEPTANCE|MATURITY|DUE\s+DATE|HONOUR|HONOR)\b/i.test(rawText);
  const hasFdReleaseWord = /\b(FD|FIXED\s+DEPOSIT|MARGIN|LIEN|RELEASE|RELEASED|CLOSURE|DISCHARGED)\b/i.test(rawText);

  const amtNum = Number(deal.amount_inr || 0);
  const compactDigits = rawText.replace(/[, ]/g, '');
  const hasAmtHint = amtNum > 0
    ? compactDigits.includes(String(Math.round(amtNum)))
      || compactDigits.includes(String(Math.round(amtNum / 100000)))
      || compactDigits.includes((amtNum / 1e7).toFixed(2))
    : true;

  const checks: ValidationCheckItem[] = [];
  const issues: string[] = [];

  // Reference check (bank_ref_no preferred, deal_no accepted)
  checks.push({
    field: 'reference',
    expected: bankRef && dealNo ? `${bankRef} or ${dealNo}` : bankRef || dealNo || 'N/A',
    extracted: matchedRef || 'Not found',
    status: refMatch ? 'PASS' : 'FAIL',
    rule,
    reason: refMatch
      ? `Matched ${matchedRef}.`
      : `Document does not contain bank ref (${bankRef || 'N/A'}) or deal no (${dealNo || 'N/A'}).`,
  });
  if (!refMatch) {
    issues.push(`Document does not contain bank reference (${bankRef || 'N/A'}) or deal no (${dealNo || 'N/A'}).`);
  }

  // Date check
  checks.push({
    field: 'document_date',
    expected: 'Readable date',
    extracted: dateMatches[0] || 'Not found',
    status: hasDate ? 'PASS' : 'WARN',
    rule,
    reason: hasDate ? `Found date ${dateMatches[0]}.` : 'No readable date found in document.',
  });
  if (!hasDate) {
    issues.push('No readable date found in document.');
  }

  // Doc-type specific checks
  if (upperType === 'CANCELLATION_ADVICE') {
    checks.push({
      field: 'cancellation_wording',
      expected: 'cancelled / discharged / released',
      extracted: hasCancel ? 'Found' : 'Not found',
      status: hasCancel ? 'PASS' : 'FAIL',
      rule,
      reason: hasCancel
        ? 'Cancellation / discharge wording present.'
        : 'Cancellation advice wording ("cancelled / discharged / released") not found.',
    });
    if (!hasCancel) {
      issues.push('Cancellation advice wording ("cancelled / discharged / released") not found.');
    }
  }

  if (upperType === 'PAYMENT_ADVICE') {
    checks.push({
      field: 'payment_wording',
      expected: 'paid / settled / remitted / UTR',
      extracted: hasPaymentWord ? 'Found' : 'Not found',
      status: hasPaymentWord ? 'PASS' : 'WARN',
      rule,
      reason: hasPaymentWord ? 'Payment settlement wording present.' : 'Payment wording not found in document.',
    });
    if (!hasPaymentWord) issues.push('Payment confirmation wording not found.');
  }

  if (upperType === 'FD_RELEASE_ADVICE') {
    checks.push({
      field: 'fd_release_wording',
      expected: 'FD / margin / lien / release',
      extracted: hasFdReleaseWord ? 'Found' : 'Not found',
      status: hasFdReleaseWord ? 'PASS' : 'WARN',
      rule,
      reason: hasFdReleaseWord ? 'Margin FD release wording present.' : 'Margin/FD release wording not found in document.',
    });
    if (!hasFdReleaseWord) issues.push('Margin/FD release wording not found.');
  }

  if (upperType === 'ACCEPTANCE_ADVICE') {
    checks.push({
      field: 'acceptance_wording',
      expected: 'accepted / acceptance / maturity',
      extracted: hasAcceptanceWord ? 'Found' : 'Not found',
      status: hasAcceptanceWord ? 'PASS' : 'WARN',
      rule,
      reason: hasAcceptanceWord ? 'Acceptance/maturity wording present.' : 'Acceptance wording not found in document.',
    });
    if (!hasAcceptanceWord) issues.push('Acceptance/maturity wording not found.');
  }

  const amountCheckTypes = new Set([
    'BANK_CONFIRMATION',
    'BANK_VERIFICATION',
    'COMMERCIAL_INVOICE',
    'INVOICE',
    'PAYMENT_ADVICE',
    'ACCEPTANCE_ADVICE',
  ]);
  if (amountCheckTypes.has(upperType) && amtNum > 0) {
    checks.push({
      field: 'amount',
      expected: `INR ${Math.round(amtNum).toLocaleString('en-IN')}`,
      extracted: hasAmtHint ? 'Hint matched' : 'Not detected',
      status: hasAmtHint ? 'PASS' : 'WARN',
      rule,
      reason: hasAmtHint
        ? 'Instrument amount reference found in text.'
        : 'Instrument amount not detected in document text (verify via OCR/manual check).',
    });
    if (!hasAmtHint) {
      issues.push('Instrument amount not detected in document text.');
    }
  }

  const hasHardFail = checks.some((c) => c.status === 'FAIL');
  const status: DocExtractionResult['status'] =
    issues.length === 0 ? 'MATCHED' : hasHardFail && !refMatch ? 'MISMATCH' : 'NEEDS_REVIEW';

  return {
    status,
    extracted: {
      ref_match: refMatch,
      has_date: hasDate,
      has_cancel_wording: hasCancel,
      has_amount_hint: hasAmtHint,
      matched_ref: matchedRef,
      detected_dates: dateMatches.slice(0, 5),
    },
    issues,
    validation_checks: checks,
  };
}
