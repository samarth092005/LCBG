/**
 * C4 & D3 — Lightweight, deterministic text/advice extractor for uploaded LC/BG documents.
 * Never fabricates values: returns UNREADABLE if binary/no text, NEEDS_REVIEW on mismatch, MATCHED on hit.
 */

export interface DocExtractionResult {
  status: 'MATCHED' | 'NEEDS_REVIEW' | 'UNREADABLE';
  extracted: {
    ref_match: boolean;
    has_date: boolean;
    has_cancel_wording: boolean;
    has_amount_hint: boolean;
  };
  issues: string[];
}

export function extractAndVerifyAdvice(
  buffer: Buffer | undefined,
  fileName: string,
  docType: string,
  deal: { deal_no?: string | null; bank_ref_no?: string | null; amount_inr?: number | null },
): DocExtractionResult {
  const upperType = String(docType || '').toUpperCase();
  const ext = (fileName.split('.').pop() || '').toLowerCase();

  // Extract printable ASCII text for quick inspection (safe for .txt/.csv/.xml/.json and uncompressed PDF strings).
  if (!buffer || buffer.length === 0) {
    return {
      status: 'UNREADABLE',
      extracted: { ref_match: false, has_date: false, has_cancel_wording: false, has_amount_hint: false },
      issues: ['Empty file buffer — cannot verify document content.'],
    };
  }
  // Immediately flag image uploads as unreadable — binary image bytes must never be parsed as text.
  const imageExts = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'tiff', 'tif', 'heic'];
  if (imageExts.includes(ext)) {
    return {
      status: 'UNREADABLE',
      extracted: { ref_match: false, has_date: false, has_cancel_wording: false, has_amount_hint: false },
      issues: ['Image/scan unreadable — needs OCR or manual review before verification.'],
    };
  }

  const rawText = buffer.toString('latin1').replace(/[^\x20-\x7E\r\n]/g, ' ');
  const isTextLike = ['txt', 'csv', 'json', 'xml', 'eml'].includes(ext);
  if (!isTextLike && rawText.trim().length < 20) {
    return {
      status: 'UNREADABLE',
      extracted: { ref_match: false, has_date: false, has_cancel_wording: false, has_amount_hint: false },
      issues: ['Image/scan unreadable — needs OCR or manual review before verification.'],
    };
  }

  const upper = rawText.toUpperCase();
  const dealNo = String(deal.deal_no || '').trim().toUpperCase();
  const bankRef = String(deal.bank_ref_no || '').trim().toUpperCase();
  const refMatch = Boolean((dealNo && upper.includes(dealNo)) || (bankRef && upper.includes(bankRef)));
  const hasDate = /\b(\d{4}-\d{2}-\d{2}|\d{2}[\/\-]\d{2}[\/\-]\d{4})\b/.test(rawText);
  const hasCancel = /\b(CANCEL|CANCELLED|CANCELED|DISCHARGE|DISCHARGED|RELEASED|EXTINGUISH|EXTINGUISHED|CLOSED)\b/i.test(rawText);
  const amtNum = Number(deal.amount_inr || 0);
  const hasAmtHint = amtNum > 0
    ? rawText.includes(String(Math.round(amtNum))) || rawText.includes(String(Math.round(amtNum / 100000)))
    : true;

  const issues: string[] = [];
  if (!refMatch) {
    issues.push(`Document does not contain deal/bank reference (${dealNo || bankRef || 'N/A'}).`);
  }
  if (!hasDate) {
    issues.push('No readable date found in document.');
  }
  if (upperType === 'CANCELLATION_ADVICE' && !hasCancel) {
    issues.push('Cancellation advice wording ("cancelled / discharged / released") not found.');
  }
  if ((upperType === 'BANK_CONFIRMATION' || upperType === 'BANK_VERIFICATION') && !hasAmtHint) {
    issues.push('Instrument amount not detected in confirmation text.');
  }

  return {
    status: issues.length === 0 ? 'MATCHED' : 'NEEDS_REVIEW',
    extracted: { ref_match: refMatch, has_date: hasDate, has_cancel_wording: hasCancel, has_amount_hint: hasAmtHint },
    issues,
  };
}
