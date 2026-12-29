/**
 * Draft bank letter templates (NEVER sent automatically by the portal).
 * Matches 08_ALERTS_AND_EMAILS.md §4.
 */

export function renderDraftLetter(type: string, inst: any, bank: any): { subject: string; to: string; body: string } {
  const amtCr = (Number(inst.amount_inr || 0) / 1e7).toFixed(2);
  const to = `${bank?.rm_name || '[RM Name]'}, ${bank?.name || inst.bank_short}, ${bank?.branch || '[Branch]'}`;

  if (type === 'EXTENSION') {
    const label = String(inst.kind || '').includes('LC') ? 'Letter of Credit' : 'Bank Guarantee';
    return {
      to,
      subject: `Request for extension – ${label} ${inst.bank_ref_no}`,
      body: `Dear Sir/Madam,\n\nWe request extension of ${label} No. ${inst.bank_ref_no} for ₹${amtCr} cr in favour of ${inst.counterparty_name}.\nCurrent validity: ${inst.end_date}. Requested new validity: [to be filled].\n\nPlease debit charges to our account [to be filled].\n\nFor ${process.env.COMPANY_NAME || 'TradeVault'} (Company Code ${inst.company_code || '1000'})\nAuthorised signatory`,
    };
  }
  if (type === 'VERIFICATION') {
    return {
      to,
      subject: `Confirmation of Bank Guarantee No. ${inst.bank_ref_no}`,
      body: `Dear Sir/Madam,\n\nWe have received Bank Guarantee No. ${inst.bank_ref_no} for ₹${amtCr} cr issued by your branch on behalf of ${inst.counterparty_name} in our favour (validity ${inst.end_date}, claim expiry ${inst.claim_expiry_date || '[to be filled]'}).\nKindly confirm its genuineness and terms.\n\nFor ${process.env.COMPANY_NAME || 'TradeVault'} (Company Code ${inst.company_code || '1000'})\nAuthorised signatory`,
    };
  }
  return {
    to,
    subject: `Request for cancellation – Bank Guarantee ${inst.bank_ref_no}`,
    body: `Dear Sir/Madam,\n\nWe request cancellation of Bank Guarantee No. ${inst.bank_ref_no} dated ${inst.start_date} for ₹${amtCr} cr issued on our behalf in favour of ${inst.counterparty_name}.\n\nThe beneficiary's release letter / original guarantee is enclosed.\nKindly release the margin held under FD No. ${inst.margin_fd_no || '[to be filled]'}, stop commission with effect from cancellation, and send us your cancellation advice.\n\nFor ${process.env.COMPANY_NAME || 'TradeVault'} (Company Code ${inst.company_code || '1000'})\nAuthorised signatory`,
  };
}
