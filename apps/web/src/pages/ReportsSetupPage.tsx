import React, { useEffect, useState } from 'react';
import { Download } from '@carbon/icons-react';
import { apiFetch } from '../api/client';
import { SessionUser } from '../components/AuthView';

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:3000/api/v1';

interface CatalogItem {
  id: string;
  name: string;
  audience: string;
  category?: 'Core' | 'Compliance' | 'Risk & Cost' | 'Audit';
  essential?: boolean;
}

const CATEGORY_ORDER: Array<'Core' | 'Risk & Cost' | 'Compliance' | 'Audit'> = [
  'Core',
  'Risk & Cost',
  'Compliance',
  'Audit',
];

function downloadHeaders(userEmail: string): Record<string, string> {
  const hdrs: Record<string, string> = {};
  try {
    const token = localStorage.getItem('lcbg_token');
    if (token) hdrs['Authorization'] = `Bearer ${token}`;
  } catch {
    // Ignore storage access errors
  }
  if (userEmail) hdrs['X-Dev-User'] = userEmail;
  return hdrs;
}

export const ReportsSetupPage: React.FC<{
  user: SessionUser;
  onSwitchUser?: (u: SessionUser) => void;
  onToast: (msg: string) => void;
}> = ({ user, onToast }) => {
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [showOptional, setShowOptional] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    apiFetch('/reports', user.email)
      .then((d) => setCatalog(d.catalog || []))
      .catch(() => {});
  }, [user.email]);

  const downloadReport = async (reportId: string, fmt: 'csv' | 'xlsx' | 'pdf') => {
    setErr('');
    try {
      const res = await fetch(`${API_BASE}/reports/${reportId}?format=${fmt}`, {
        headers: downloadHeaders(user.email),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${reportId.toLowerCase()}.${fmt}`;
      a.click();
      URL.revokeObjectURL(url);
      onToast(`${reportId}.${fmt} downloaded.`);
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : `Failed to download ${reportId}`);
    }
  };

  const visibleCatalog = showOptional
    ? catalog
    : catalog.filter((r) => r.essential !== false);

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-h1">Reports</h1>
          <p className="page-sub">Formatted XLSX, PDF &amp; CSV exports</p>
        </div>
        <button
          type="button"
          className="m-btn m-btn-ghost m-btn-sm"
          onClick={() => setShowOptional((v) => !v)}
        >
          {showOptional ? 'Hide optional' : `Show all ${catalog.length} (including optional)`}
        </button>
      </div>

      {err && <div className="m-error" style={{ marginBottom: '0.85rem' }}>{err}</div>}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
        {CATEGORY_ORDER.map((cat) => {
          const items = visibleCatalog.filter((r) => (r.category || 'Core') === cat);
          if (items.length === 0) return null;
          return (
            <div key={cat}>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--m-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '0.6rem' }}>
                {cat} ({items.length})
              </div>
              <div className="grid-3">
                {items.map((r) => (
                  <div key={r.id} className="card" style={{ padding: '1rem 1.15rem', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--m-accent)' }}>{r.id}</div>
                    <div style={{ fontSize: 14, fontWeight: 600 }}>{r.name}</div>
                    <div className="card-sub" style={{ marginBottom: '0.45rem' }}>{r.audience}</div>
                    <div style={{ display: 'flex', gap: '0.4rem', marginTop: 'auto', flexWrap: 'wrap' }}>
                      <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={() => downloadReport(r.id, 'xlsx')}>
                        <Download size={13} /> XLSX
                      </button>
                      <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => downloadReport(r.id, 'pdf')}>
                        PDF
                      </button>
                      <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => downloadReport(r.id, 'csv')}>
                        CSV
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
