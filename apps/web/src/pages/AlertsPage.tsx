import React, { useEffect, useState } from 'react';
import { apiFetch } from '../api/client';
import { SessionUser } from '../components/AuthView';

export const AlertsPage: React.FC<{ user: SessionUser; onToast: (msg: string) => void }> = ({ user, onToast }) => {
  const [rows, setRows] = useState<any[]>([]);
  const [sev, setSev] = useState('ALL');
  const [scope, setScope] = useState<'ALL' | 'INSTRUMENT' | 'BANK'>('ALL');
  const [selected, setSelected] = useState<any>(null);
  const [decision, setDecision] = useState('RELEASE');
  const [note, setNote] = useState('');

  const load = () => apiFetch('/alerts', user.email).then((d) => setRows(d.rows || [])).catch(() => {});
  useEffect(() => { load(); }, [user.email]);

  const bySev = sev === 'ALL' ? rows : rows.filter((a) => a.severity === sev);
  const isBankAlert = (a: any) => !a.deal_no || ['A10', 'A23', 'A24'].includes(a.rule_id);
  const shown = scope === 'ALL' ? bySev : scope === 'BANK' ? bySev.filter(isBankAlert) : bySev.filter((a) => !isBankAlert(a));
  const bankCount = rows.filter(isBankAlert).length;

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-h1">Alerts</h1>
          <p className="page-sub">
            {rows.filter((a) => a.status === 'OPEN').length} open alerts across rules A1–A24 · {bankCount} bank-level
          </p>
        </div>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.75rem' }}>
        <div className="chips" style={{ marginBottom: 0 }}>
          {['ALL', 'CRITICAL', 'HIGH', 'MEDIUM'].map((s) => (
            <button key={s} type="button" className={`chip ${sev === s ? 'active' : ''}`} onClick={() => setSev(s)}>{s}</button>
          ))}
        </div>
        <div className="chips" style={{ marginBottom: 0 }}>
          {([['ALL', 'All scopes'], ['INSTRUMENT', 'Instrument'], ['BANK', 'Bank-level']] as const).map(([k, lbl]) => (
            <button key={k} type="button" className={`chip ${scope === k ? 'active' : ''}`} onClick={() => setScope(k)}>{lbl}</button>
          ))}
        </div>
      </div>

      <div className="card" style={{ padding: '0.5rem 0.75rem' }}>
        <div className="m-table-wrap">
          <table className="m-table">
            <thead><tr><th>Rule</th><th>Severity</th><th>Title</th><th>Recommended action</th><th>Status</th><th /></tr></thead>
            <tbody>
              {shown.map((a) => (
                <tr key={a.id}>
                  <td className="mono">{a.rule_id}</td>
                  <td>
                    <span className="pill" style={{ background: a.severity === 'CRITICAL' ? 'var(--m-rose-soft)' : a.severity === 'HIGH' ? 'var(--m-amber-soft)' : 'var(--m-accent-soft)', color: a.severity === 'CRITICAL' ? 'var(--m-rose)' : a.severity === 'HIGH' ? '#b45309' : 'var(--m-accent)' }}>
                      {a.severity}
                    </span>
                  </td>
                  <td style={{ fontWeight: 500 }}>{a.title}</td>
                  <td style={{ fontSize: 12, color: 'var(--m-muted)' }}>{a.recommended_action}</td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{a.status}</td>
                  <td style={{ textAlign: 'right' }}>
                    <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={() => setSelected(a)}>Decide</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {selected && (
        <div className="modal-center" onClick={() => setSelected(null)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ margin: '0 0 0.35rem 0' }}>{selected.title}</h3>
            <p className="card-sub" style={{ marginBottom: '1rem' }}>{selected.recommended_action}</p>
            <label className="m-label">Decision</label>
            <select className="m-select" style={{ marginBottom: '0.75rem' }} value={decision} onChange={(e) => setDecision(e.target.value)}>
              <option value="RELEASE">Release / Cancel</option>
              <option value="EXTEND">Extend validity</option>
              <option value="PAY">Pay / Settle</option>
              <option value="HOLD">Hold / Escalate</option>
            </select>
            <label className="m-label">Decision note</label>
            <textarea className="m-textarea" rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '1rem' }}>
              <button type="button" className="m-btn m-btn-ghost" onClick={() => setSelected(null)}>Cancel</button>
              <button
                type="button"
                className="m-btn m-btn-primary"
                onClick={() => apiFetch(`/alerts/${selected.id}/decision`, user.email, { method: 'POST', body: JSON.stringify({ decision, note: note || `Decision: ${decision}` }) }).then(() => { setSelected(null); setNote(''); onToast(`Decision (${decision}) saved.`); load(); }).catch((e) => onToast(`Failed: ${e.message}`))}
              >
                Save decision
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
