import React from 'react';

const PILL_CFG: Record<string, { bg: string; color: string; dot: string; label: string }> = {
  // Canonical Deploy 1 §C statuses (never fall back to Requested!)
  REQUESTED: { bg: 'rgba(148,163,184,0.16)', color: '#475569', dot: '#64748b', label: 'Requested' },
  IN_APPROVAL: { bg: 'rgba(99,102,241,0.12)', color: '#4f46e5', dot: '#6366f1', label: 'In approval' },
  APPROVED_CREATE_IN_SAP: { bg: 'rgba(99,102,241,0.14)', color: '#4338ca', dot: '#4f46e5', label: 'Approved - create in SAP' },
  IMPORTED_CHECKING: { bg: 'rgba(14,165,233,0.14)', color: '#0369a1', dot: '#0ea5e9', label: 'Imported - checking' },
  ISSUED_AWAITING_ADVICE: { bg: 'rgba(245,158,11,0.14)', color: '#b45309', dot: '#f59e0b', label: 'Issued - awaiting advice' },
  ACTIVE: { bg: 'rgba(16,185,129,0.12)', color: '#047857', dot: '#10b981', label: 'Active' },
  AMENDED: { bg: 'rgba(59,130,246,0.14)', color: '#1d4ed8', dot: '#3b82f6', label: 'Amended' },
  EXTENDED: { bg: 'rgba(59,130,246,0.14)', color: '#1d4ed8', dot: '#2563eb', label: 'Extended' },
  REDUCED: { bg: 'rgba(20,184,166,0.14)', color: '#0f766e', dot: '#14b8a6', label: 'Reduced' },
  UTILISED: { bg: 'rgba(139,92,246,0.14)', color: '#6d28d9', dot: '#8b5cf6', label: 'Utilised' },
  INVOKED: { bg: 'rgba(225,29,72,0.16)', color: '#9f1239', dot: '#e11d48', label: 'Invoked' },
  RELEASED: { bg: 'rgba(14,165,233,0.12)', color: '#0369a1', dot: '#0ea5e9', label: 'Released' },
  EXPIRED: { bg: 'rgba(245,158,11,0.16)', color: '#92400e', dot: '#d97706', label: 'Expired' },
  CLOSED: { bg: 'rgba(100,116,139,0.12)', color: '#475569', dot: '#94a3b8', label: 'Closed' },
  ON_HOLD: { bg: 'rgba(225,29,72,0.12)', color: '#be123c', dot: '#e11d48', label: 'On hold' },
  // Legacy aliases kept readable
  EXPIRING_SOON: { bg: 'rgba(245,158,11,0.14)', color: '#b45309', dot: '#f59e0b', label: 'Expiring soon' },
  IN_CLAIM_PERIOD: { bg: 'rgba(99,102,241,0.12)', color: '#4338ca', dot: '#6366f1', label: 'Claim period' },
  READY_TO_CLOSE: { bg: 'rgba(14,165,233,0.12)', color: '#0369a1', dot: '#0ea5e9', label: 'Ready to close' },
  PAYMENT_DUE: { bg: 'rgba(245,158,11,0.18)', color: '#b45309', dot: '#f59e0b', label: 'Payment due' },
  OVERDUE_FOR_CLOSURE: { bg: 'rgba(225,29,72,0.12)', color: '#be123c', dot: '#e11d48', label: 'Overdue' },
  DISCREPANCY: { bg: 'rgba(225,29,72,0.12)', color: '#be123c', dot: '#e11d48', label: 'Discrepancy' },
  DATA_ISSUE: { bg: 'rgba(225,29,72,0.12)', color: '#be123c', dot: '#e11d48', label: 'Data issue' },
};

function normKey(status: string): string {
  return String(status || '')
    .trim()
    .toUpperCase()
    .replace(/\s*-\s*/g, '_')
    .replace(/\s+/g, '_');
}

function humanLabel(status: string): string {
  const s = String(status || '').trim();
  if (!s) return 'Unknown';
  return s.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
}

export const StatusPill: React.FC<{ status: string }> = ({ status }) => {
  const key = normKey(status);
  const c = PILL_CFG[key] || {
    bg: 'rgba(148,163,184,0.14)',
    color: '#334155',
    dot: '#64748b',
    label: humanLabel(status),
  };
  return (
    <span className="pill" style={{ background: c.bg, color: c.color }}>
      <span className="pill-dot" style={{ background: c.dot }} />
      {c.label}
    </span>
  );
};
