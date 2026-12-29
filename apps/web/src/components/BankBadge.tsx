import React from 'react';

const BANK_STYLE: Record<string, { bg: string; label: string }> = {
  HDFC: { bg: '#004C8F', label: 'HD' },
  SBI: { bg: '#1D4ED8', label: 'SB' },
  ICICI: { bg: '#D97706', label: 'IC' },
  AXIS: { bg: '#9F1239', label: 'AX' },
  KOTAK: { bg: '#DC2626', label: 'KM' },
};

export const BankBadge: React.FC<{ code?: string }> = ({ code = '—' }) => {
  const cfg = BANK_STYLE[code] || { bg: '#475569', label: code.slice(0, 2).toUpperCase() };
  return (
    <span className="bank-badge">
      <span className="bank-mono" aria-hidden="true" style={{ background: cfg.bg }}>{cfg.label}</span>
      <span>{code}</span>
    </span>
  );
};
