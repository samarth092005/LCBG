import React from 'react';

const PILL_CFG: Record<string, { bg: string; color: string; dot: string; label: string }> = {
  ACTIVE: { bg: 'rgba(16,185,129,0.12)', color: '#047857', dot: '#10b981', label: 'Active' },
  EXPIRING_SOON: { bg: 'rgba(245,158,11,0.14)', color: '#b45309', dot: '#f59e0b', label: 'Expiring soon' },
  IN_CLAIM_PERIOD: { bg: 'rgba(99,102,241,0.12)', color: '#4338ca', dot: '#6366f1', label: 'Claim period' },
  READY_TO_CLOSE: { bg: 'rgba(14,165,233,0.12)', color: '#0369a1', dot: '#0ea5e9', label: 'Ready to close' },
  OVERDUE_FOR_CLOSURE: { bg: 'rgba(239,68,68,0.12)', color: '#b91c1c', dot: '#ef4444', label: 'Overdue' },
  INVOKED: { bg: '#111827', color: '#ffffff', dot: '#ef4444', label: 'Invoked' },
  PAYMENT_DUE: { bg: 'rgba(59,130,246,0.12)', color: '#1d4ed8', dot: '#3b82f6', label: 'Payment due' },
  CLOSED: { bg: 'rgba(100,116,139,0.12)', color: '#475569', dot: '#94a3b8', label: 'Closed' },
  DATA_ISSUE: { bg: 'rgba(239,68,68,0.1)', color: '#991b1b', dot: '#dc2626', label: 'Data issue' },
  REQUESTED: { bg: 'rgba(148,163,184,0.15)', color: '#475569', dot: '#64748b', label: 'Requested' },
  IN_APPROVAL: { bg: 'rgba(99,102,241,0.1)', color: '#4f46e5', dot: '#6366f1', label: 'In approval' },
};

export const StatusPill: React.FC<{ status: string }> = ({ status }) => {
  const c = PILL_CFG[status] || PILL_CFG.REQUESTED;
  return (
    <span className="pill" style={{ background: c.bg, color: c.color }}>
      <span className="pill-dot" style={{ background: c.dot }} />
      {c.label}
    </span>
  );
};
