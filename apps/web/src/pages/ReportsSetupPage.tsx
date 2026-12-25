import React, { useEffect, useState } from 'react';
import { Download } from '@carbon/icons-react';
import { apiFetch, apiUpload } from '../api/client';
import { DEMO_USERS, SessionUser } from '../components/AuthView';

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:3000/api/v1';

export const ReportsSetupPage: React.FC<{
  user: SessionUser;
  onSwitchUser: (u: SessionUser) => void;
  onToast: (msg: string) => void;
}> = ({ user, onSwitchUser, onToast }) => {
  const [sub, setSub] = useState<'reports' | 'uploads' | 'admin'>('reports');
  const [catalog, setCatalog] = useState<any[]>([]);
  const [runs, setRuns] = useState<any[]>([]);
  const [codeMap, setCodeMap] = useState<any[]>([]);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const [stmtBank, setStmtBank] = useState('HDFC');
  const [stmtDate, setStmtDate] = useState('2027-03-24');
  const [stmtFile, setStmtFile] = useState<File | null>(null);
  const [docInstId, setDocInstId] = useState('');
  const [docType, setDocType] = useState('CANCELLATION_ADVICE');
  const [docFile, setDocFile] = useState<File | null>(null);
  const [sapFile, setSapFile] = useState<File | null>(null);

  const load = () => {
    apiFetch('/reports', user.email).then((d) => setCatalog(d.catalog || [])).catch(() => {});
    apiFetch('/admin/runs', user.email).then((d) => setRuns(d.rows || [])).catch(() => {});
    apiFetch('/admin/code-map', user.email).then((d) => setCodeMap(d.rows || [])).catch(() => {});
  };

  useEffect(() => { load(); }, [user.email]);

  const downloadReport = async (reportId: string, fmt: 'csv' | 'xlsx' | 'pdf') => {
    setErr('');
    try {
      const res = await fetch(`${API_BASE}/reports/${reportId}?format=${fmt}`, { headers: { 'X-Dev-User': user.email } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${reportId.toLowerCase()}.${fmt}`;
      a.click();
      URL.revokeObjectURL(url);
      onToast(`${reportId}.${fmt} downloaded.`);
    } catch (e: any) {
      setErr(e?.message || `Failed to download ${reportId}`);
    }
  };

  const runAction = async (fn: () => Promise<any>, label: string) => {
    setBusy(true);
    setMsg('');
    setErr('');
    try {
      const res = await fn();
      setMsg(`${label} succeeded.`);
      onToast(`${label} done.`);
      load();
      return res;
    } catch (e: any) {
      setErr(e?.message || `${label} failed`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="page-head">
        <div><h1 className="page-h1">Reports &amp; Setup</h1><p className="page-sub">Audit reports (RP-01–21), SAP intake &amp; role administration</p></div>
        <button
          type="button"
          className="m-btn m-btn-primary m-btn-sm"
          disabled={busy}
          onClick={() => runAction(() => apiFetch('/pipeline/run', user.email, { method: 'POST', body: JSON.stringify({ as_of: stmtDate, source: 'excel' }) }), 'Pipeline run')}
        >
          Run pipeline now
        </button>
      </div>

      {msg && <div style={{ marginBottom: '0.85rem', padding: '0.65rem 0.9rem', borderRadius: 10, background: 'var(--m-emerald-soft)', color: '#047857', fontSize: 13 }}>{msg}</div>}
      {err && <div className="m-error" style={{ marginBottom: '0.85rem' }}>{err}</div>}

      <div className="subtabs">
        <button type="button" className={`subtab ${sub === 'reports' ? 'active' : ''}`} onClick={() => setSub('reports')}>Reports Catalog ({catalog.length || 21})</button>
        <button type="button" className={`subtab ${sub === 'uploads' ? 'active' : ''}`} onClick={() => setSub('uploads')}>SAP Uploads</button>
        <button type="button" className={`subtab ${sub === 'admin' ? 'active' : ''}`} onClick={() => setSub('admin')}>Admin &amp; Pipeline</button>
      </div>

      {sub === 'reports' && (
        <div className="grid-3">
          {catalog.map((r) => (
            <div key={r.id} className="card" style={{ padding: '1.1rem 1.25rem', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
              <div className="mono" style={{ fontSize: 11, color: 'var(--m-accent)' }}>{r.id}</div>
              <div style={{ fontSize: 14, fontWeight: 600 }}>{r.name}</div>
              <div className="card-sub" style={{ marginBottom: '0.5rem' }}>{r.audience}</div>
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
      )}

      {sub === 'uploads' && (
        <div className="grid-3">
          <div className="card">
            <h3 className="card-title" style={{ marginBottom: '0.65rem' }}>1. Bank Statement</h3>
            <label className="m-label">Bank</label>
            <select className="m-select" value={stmtBank} onChange={(e) => setStmtBank(e.target.value)} style={{ marginBottom: '0.5rem' }}>
              {['HDFC', 'SBI', 'ICICI', 'AXIS', 'KOTAK'].map((b) => <option key={b}>{b}</option>)}
            </select>
            <label className="m-label">Statement date</label>
            <input className="m-input mono" value={stmtDate} onChange={(e) => setStmtDate(e.target.value)} style={{ marginBottom: '0.65rem' }} />
            <input type="file" accept=".xlsx,.xlsm,.csv" onChange={(e) => setStmtFile(e.target.files?.[0] || null)} />
            <button
              type="button"
              className="m-btn m-btn-primary m-btn-sm"
              style={{ marginTop: '0.85rem' }}
              disabled={busy || !stmtFile}
              onClick={() => {
                if (!stmtFile) return;
                const fd = new FormData();
                fd.append('file', stmtFile);
                fd.append('bank', stmtBank);
                fd.append('statement_date', stmtDate);
                runAction(() => apiUpload('/uploads/bank-statement', user.email, fd), 'Bank statement upload');
              }}
            >
              Upload statement
            </button>
          </div>

          <div className="card">
            <h3 className="card-title" style={{ marginBottom: '0.65rem' }}>2. Evidence Document</h3>
            <label className="m-label">Instrument ID</label>
            <input className="m-input mono" placeholder="e.g. 12" value={docInstId} onChange={(e) => setDocInstId(e.target.value)} style={{ marginBottom: '0.5rem' }} />
            <label className="m-label">Document type</label>
            <select className="m-select" value={docType} onChange={(e) => setDocType(e.target.value)} style={{ marginBottom: '0.65rem' }}>
              {['CANCELLATION_ADVICE', 'RELEASE_LETTER', 'ORIGINAL_RETURNED', 'BANK_VERIFICATION', 'BG_SCAN', 'ISSUE_ADVICE', 'DOC_ARRIVAL_ADVICE', 'ACCEPTANCE_ADVICE', 'DEMAND_LETTER', 'EXTEND_OR_PAY', 'BILL_OF_ENTRY'].map((dt) => <option key={dt}>{dt}</option>)}
            </select>
            <input type="file" accept=".pdf,.png,.jpg,.jpeg,.xlsx,.csv" onChange={(e) => setDocFile(e.target.files?.[0] || null)} />
            <button
              type="button"
              className="m-btn m-btn-primary m-btn-sm"
              style={{ marginTop: '0.85rem' }}
              disabled={busy || !docFile || !docInstId}
              onClick={() => {
                if (!docFile) return;
                const fd = new FormData();
                fd.append('file', docFile);
                fd.append('instrument_id', docInstId);
                fd.append('doc_type', docType);
                runAction(() => apiUpload('/uploads/document', user.email, fd), 'Document upload');
              }}
            >
              Upload document
            </button>
          </div>

          <div className="card">
            <h3 className="card-title" style={{ marginBottom: '0.65rem' }}>3. SAP S21 ALV Export</h3>
            <p className="card-sub" style={{ marginBottom: '0.75rem' }}>Read-only intake (.xlsx / .csv, max 20 MB, SHA-256 verified). Picked up on next pipeline run.</p>
            <input type="file" accept=".xlsx,.xlsm,.csv" onChange={(e) => setSapFile(e.target.files?.[0] || null)} />
            <button
              type="button"
              className="m-btn m-btn-primary m-btn-sm"
              style={{ marginTop: '0.85rem' }}
              disabled={busy || !sapFile}
              onClick={() => {
                if (!sapFile) return;
                const fd = new FormData();
                fd.append('file', sapFile);
                runAction(() => apiUpload('/uploads/sap-export', user.email, fd), 'SAP export upload');
              }}
            >
              Upload SAP export
            </button>
          </div>
        </div>
      )}

      {sub === 'admin' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
          <div className="card">
            <h3 className="card-title" style={{ marginBottom: '0.75rem' }}>Switch active persona</h3>
            <div className="chips" style={{ marginBottom: 0 }}>
              {DEMO_USERS.map((u) => (
                <button key={u.email} type="button" className={`chip ${user.email === u.email ? 'active' : ''}`} onClick={() => { onSwitchUser(u); onToast(`Switched to ${u.name} (${u.role})`); }}>
                  {u.role} · {u.name.split(' ')[0]}
                </button>
              ))}
            </div>
          </div>

          <div className="card" style={{ padding: '0.5rem 0.75rem' }}>
            <h3 className="card-title" style={{ padding: '0.5rem 0.5rem 0' }}>Pipeline runs</h3>
            <table className="m-table">
              <thead><tr><th>Run</th><th>As-of</th><th>Source</th><th>Staged</th><th>Deals / Breaks / Alerts</th><th>Status</th></tr></thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td className="mono">#{r.id}</td>
                    <td className="mono">{r.as_of}</td>
                    <td>{r.source_mode}</td>
                    <td className="mono">{r.stats?.staged_rows ?? r.rows_loaded ?? '—'}</td>
                    <td className="mono">{r.stats ? `${r.stats.deals?.inserted ?? 0} / ${r.stats.breaks_detected ?? 0} / ${r.stats.alerts_active ?? 0}` : '—'}</td>
                    <td><span className="pill" style={{ background: r.status === 'SUCCESS' ? 'var(--m-emerald-soft)' : 'var(--m-rose-soft)', color: r.status === 'SUCCESS' ? '#047857' : 'var(--m-rose)' }}>{r.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {codeMap.length > 0 && (
            <div className="card" style={{ padding: '0.5rem 0.75rem' }}>
              <h3 className="card-title" style={{ padding: '0.5rem 0.5rem 0' }}>SAP S21 Code Map</h3>
              <table className="m-table">
                <thead><tr><th>System</th><th>Field</th><th>Code</th><th>Maps To</th></tr></thead>
                <tbody>
                  {codeMap.map((c, idx) => (
                    <tr key={idx}>
                      <td className="mono">{c.system}</td>
                      <td className="mono">{c.field}</td>
                      <td className="mono">{c.code}</td>
                      <td className="mono">{c.maps_to}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
