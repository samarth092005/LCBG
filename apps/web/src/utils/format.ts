/**
 * Indian finance formatting conventions.
 */

export function formatInrShort(val?: number | null): string {
  const v = Number(val || 0);
  const sign = v < 0 ? '-' : '';
  const abs = Math.abs(v);
  if (abs >= 1e7) {
    return `${sign}₹${(abs / 1e7).toFixed(2)} cr`;
  }
  return `${sign}₹${(abs / 1e5).toFixed(2)} L`;
}

export function formatInrExact(val?: number | null): string {
  const v = Number(val || 0);
  const sign = v < 0 ? '-' : '';
  return `${sign}₹${Math.abs(v).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function formatRole(role?: string | null): string {
  const r = String(role || '').toUpperCase();
  if (r === 'MAKER') return 'Treasury Ops';
  if (r === 'APPROVER') return 'CFO / Approver';
  if (r === 'VIEWER') return 'Auditor';
  return role || '—';
}
