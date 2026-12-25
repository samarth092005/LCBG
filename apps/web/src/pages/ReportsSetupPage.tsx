import React, { useEffect, useState } from 'react';
import { apiFetch } from '../api/client';
import { DEMO_USERS, SessionUser } from '../components/AuthView';

export const ReportsSetupPage: React.FC<{
  user: SessionUser;
  onSwitchUser: (u: SessionUser) => void;
  onToast: (msg: string) => void;
}> = ({ user, onSwitchUser, onToast }) => {
  const [sub, setSub] = useState<'reports' | 'uploads' | 'admin'>('reports');
  const [catalog, setCatalog] = useState<any[]>([]);
  const [runs, setRuns] = useState<any[]>([]);

  useEffect(() => {
    apiFetch('/reports', user.email).then((d) => setCatalog(d.catalog || [])).catch(() => {});
    apiFetch('/admin/runs', user.email).then((d) => setRuns(d.rows || [])).catch(() => {});
  }, [user.email]);

  return (
    <div>
      <div className="page-head">
        <div><h1 className="page-h1">Reports &amp; Setup</h1><p className="page-sub">Audit reports (RP-01–21), SAP intake &amp; role administration</p></div>
      </div>

      <div className="subtabs">
        <button type="button" className={`subtab ${sub === 'reports' ? 'active' : ''}`} onClick={() => setSub('reports')}>Reports Catalog (21)</button>
        <button type="button" className={`subtab ${sub === 'uploads' ? 'active' : ''}`} onClick={() => setSub('uploads')}>SAP Uploads</button>
        <button type="button" className={`subtab ${sub === 'admin' ? 'active' : ''}`} onClick={() => setSub('admin')}>Admin &amp; Pipeline</button>
      </div>

      {sub === 'reports' && (
        <div className="grid-3">
          {catalog.map((r) => (
            <div key={r.id} className="card" style={{ padding: '1.1rem 1.25rem' }}>
              <div className="mono" style={{ fontSize: 11, color: 'var(--m-accent)' }}>{r.id}</div>
              <div style={{ fontSize: 14, fontWeight: 600, margin: '0.25rem 0' }}>{r.name}</div>
              <div className="card-sub">{r.audience}</div>
            </div>
          ))}
        </div>
      )}

      {sub === 'uploads' && (
        <div className="card">
          <h3 className="card-title">Phase 1 Read-Only File Intake</h3>
          <p className="card-sub" style={{ marginTop: 6 }}>Accepts SAP S21 ALV Excel/CSV exports (deals, flows, postings, partners, PO/SO, FX) and monthly bank statements. Max 20 MB · SHA-256 verified.</p>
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
            <table className="m-table">
              <thead><tr><th>Run</th><th>As-of</th><th>Source</th><th>Loaded</th><th>Status</th></tr></thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td className="mono">#{r.id}</td>
                    <td className="mono">{r.as_of}</td>
                    <td>{r.source_mode}</td>
                    <td className="mono">{r.rows_loaded}</td>
                    <td><span className="pill" style={{ background: 'var(--m-emerald-soft)', color: '#047857' }}>{r.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
