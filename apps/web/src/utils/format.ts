/**
 * Indian finance formatting conventions.
 */

export function formatInrShort(val?: number | null): string {
  const v = Number(val || 0);
  if (Math.abs(v) >= 1e7) {
    return `₹${(v / 1e7).toFixed(2)} cr`;
  }
  return `₹${(v / 1e5).toFixed(2)} L`;
}

export function formatInrExact(val?: number | null): string {
  return `₹${Number(val || 0).toLocaleString('en-IN', {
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
