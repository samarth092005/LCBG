import React, { useEffect, useState } from 'react';
import { apiFetch } from '../api/client';
import { SessionUser } from '../components/AuthView';
import { formatDate, formatInrShort } from '../utils/format';

export const ReconcilePage: React.FC<{ user: SessionUser; onToast: (msg: string) => void }> = ({ user, onToast }) => {
  const [sub, setSub] = useState<'money' | 'breaks' | 'tieout' | 'signoff' | 'statements'>('money');
  const [rows, setRows] = useState<any[]>([]);
  const [moneyBreaks, setMoneyBreaks] = useState<any[]>([]);
  const [tieouts, setTieouts] = useState<any[]>([]);
  const [signoffs, setSignoffs] = useState<any[]>([]);
  const [statements, setStatements] = useState<any[]>([]);
  const [selected, setSelected] = useState<any>(null);
  const [note, setNote] = useState('');
  const [period, setPeriod] = useState(new Date().toISOString().slice(0, 7));
  const [signoffMsg, setSignoffMsg] = useState('');

  const load = () => {
    apiFetch('/recon/breaks', user.email).then((d) => setRows(d.rows || [])).catch(() => {});
    apiFetch('/recon/money-breaks', user.email).then((d) => setMoneyBreaks(d.rows || [])).catch(() => {});
    apiFetch('/recon/tieout', user.email).then((d) => setTieouts(d.rows || [])).catch(() => {});
    apiFetch('/recon/signoffs', user.email).then((d) => setSignoffs(d.rows || [])).catch(() => {});
    apiFetch('/recon/statements', user.email).then((d) => setStatements(d.rows || [])).catch(() => {});
  };
  useEffect(() => { load(); }, [user.email]);

  return (
    <div>
      <div className="page-head">
        <div><h1 className="page-h1">Reconcile</h1><p className="page-sub">SAP TRM vs FI postings vs Bank Statements (R1–R6)</p></div>
        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
          <input className="m-input mono" style={{ width: 110 }} value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="Sign-off period" />
          <button
            type="button"
            className="m-btn m-btn-soft"
            onClick={() => apiFetch('/recon/run', user.email, { method: 'POST', body: JSON.stringify({}) })
              .then(() => { setSignoffMsg('Reconciliation finished.'); onToast('Reconciliation re-run complete.'); load(); })
              .catch((e) => setSignoffMsg(e.message))}
          >
            Run reconcile
          </button>
          <button
            type="button"
            className="m-btn m-btn-primary"
            onClick={() => apiFetch('/recon/signoffs', user.email, { method: 'POST', body: JSON.stringify({ period }) })
              .then(() => { setSignoffMsg(`Period ${period} signed off.`); onToast(`Period ${period} signed off.`); load(); })
              .catch((e) => setSignoffMsg(e.message))}
          >
            Sign off {period}
          </button>
        </div>
      </div>

      {signoffMsg && <div className="m-error" style={{ marginBottom: '1rem' }}>{signoffMsg}</div>}

      <div className="subtabs">
        <button type="button" className={`subtab ${sub === 'money' ? 'active' : ''}`} onClick={() => setSub('money')}>Money Chain (R-M: {moneyBreaks.length})</button>
        <button type="button" className={`subtab ${sub === 'breaks' ? 'active' : ''}`} onClick={() => setSub('breaks')}>Statement Breaks ({rows.filter((r) => r.status === 'OPEN').length})</button>
        <button type="button" className={`subtab ${sub === 'tieout' ? 'active' : ''}`} onClick={() => setSub('tieout')}>Period Tie-Out ({tieouts.length})</button>
        <button type="button" className={`subtab ${sub === 'signoff' ? 'active' : ''}`} onClick={() => setSub('signoff')}>Sign-off ({signoffs.length})</button>
        <button type="button" className={`subtab ${sub === 'statements' ? 'active' : ''}`} onClick={() => setSub('statements')}>Statements ({statements.length})</button>
      </div>

      {sub === 'money' && (
        <div className="card" style={{ padding: '0.5rem 0.75rem' }}>
          <div className="m-table-wrap">
            <table className="m-table">
              <thead><tr><th>Code</th><th>Severity</th><th>Deal / Scenario</th><th>Issue</th><th>Owner</th><th style={{ textAlign: 'right' }}>Diff</th><th>Suggested Action</th></tr></thead>
              <tbody>
                {moneyBreaks.map((mb, idx) => (
                  <tr key={`${mb.code}-${idx}`}>
                    <td className="mono" style={{ fontWeight: 700 }}>{mb.code}</td>
                    <td>
                      <span className="pill" style={{ background: mb.severity === 'CRITICAL' ? 'var(--m-rose-soft)' : mb.severity === 'HIGH' ? 'var(--m-amber-soft, #fef3c7)' : 'var(--m-accent-soft)', color: mb.severity === 'CRITICAL' ? 'var(--m-rose)' : mb.severity === 'HIGH' ? '#b45309' : 'var(--m-accent)' }}>
                        {mb.severity}
                      </span>
                    </td>
                    <td className="mono" style={{ fontSize: 11.5 }}>{mb.deal_no} · {mb.scenario_id}</td>
                    <td style={{ fontWeight: 500 }}>{mb.title}<div style={{ fontSize: 11, color: 'var(--m-muted)', fontWeight: 400 }}>{mb.detail}</div></td>
                    <td style={{ fontSize: 12 }}>{mb.owner}</td>
                    <td className="num">{formatInrShort(mb.diff_inr)}</td>
                    <td style={{ fontSize: 11.5, color: 'var(--m-muted)' }}>{mb.suggested_action}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {sub === 'tieout' && (
        <div className="card" style={{ padding: '0.5rem 0.75rem' }}>
          <div className="m-table-wrap">
            <table className="m-table">
              <thead><tr><th>Period</th><th>Bank</th><th>Instruments</th><th style={{ textAlign: 'right' }}>TRM Total</th><th style={{ textAlign: 'right' }}>FI Total</th><th style={{ textAlign: 'right' }}>Bank Total</th><th style={{ textAlign: 'right' }}>Diff</th><th>Status</th></tr></thead>
              <tbody>
                {tieouts.map((t, idx) => (
                  <tr key={idx}>
                    <td className="mono">{t.period}</td>
                    <td style={{ fontWeight: 600 }}>{t.bank_short}</td>
                    <td className="mono">{t.instrument_count}</td>
                    <td className="num">{formatInrShort(t.trm_total_inr)}</td>
                    <td className="num">{formatInrShort(t.fi_total_inr)}</td>
                    <td className="num">{formatInrShort(t.bank_total_inr)}</td>
                    <td className="num" style={{ color: Math.abs(t.diff_inr) > 1 ? 'var(--m-rose)' : 'inherit' }}>{formatInrShort(t.diff_inr)}</td>
                    <td><span className="pill" style={{ background: t.status === 'RECONCILED' ? 'var(--m-emerald-soft)' : 'var(--m-rose-soft)', color: t.status === 'RECONCILED' ? '#047857' : 'var(--m-rose)' }}>{t.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {sub === 'breaks' && (
        <div className="grid-2-wide">
          <div className="card" style={{ padding: '0.5rem 0.75rem' }}>
            <div className="m-table-wrap">
              <table className="m-table">
                <thead><tr><th>Check</th><th>Type</th><th>Bank</th><th style={{ textAlign: 'right' }}>Diff</th><th>Status</th></tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className="clickable" onClick={() => setSelected(r)}>
                      <td className="mono">{r.check_id}</td>
                      <td style={{ fontWeight: 500 }}>{r.break_type}</td>
                      <td>{r.bank}</td>
                      <td className="num">{formatInrShort(r.diff_inr)}</td>
                      <td><span className="pill" style={{ background: r.status === 'OPEN' ? 'var(--m-rose-soft)' : 'var(--m-surface-muted)', color: r.status === 'OPEN' ? 'var(--m-rose)' : 'var(--m-muted)' }}>{r.status}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card">
            {!selected ? (
              <p className="card-sub">Select a break to compare SAP vs Bank side by side.</p>
            ) : (
              <div>
                <h3 className="card-title">{selected.check_id} · {selected.break_type}</h3>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem', margin: '1rem 0' }}>
                  <div style={{ padding: '0.9rem', borderRadius: 10, background: 'var(--m-surface-muted)' }}>
                    <div className="mono" style={{ fontSize: 10.5, color: 'var(--m-subtle)' }}>SAP VALUE</div>
                    <div className="mono" style={{ fontSize: 13, marginTop: 4 }}>{selected.sap_value || 'Missing'}</div>
                  </div>
                  <div style={{ padding: '0.9rem', borderRadius: 10, background: 'var(--m-surface-muted)' }}>
                    <div className="mono" style={{ fontSize: 10.5, color: 'var(--m-subtle)' }}>BANK VALUE</div>
                    <div className="mono" style={{ fontSize: 13, marginTop: 4 }}>{selected.bank_value || 'Missing'}</div>
                  </div>
                </div>
                {selected.note && <div className="card-sub" style={{ marginBottom: '0.5rem' }}><strong>Last note:</strong> {selected.note}</div>}
                <label className="m-label">Investigation note / acceptance reason</label>
                <textarea className="m-textarea" rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
                <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.85rem' }}>
                  <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={() => apiFetch(`/recon/breaks/${selected.id}/note`, user.email, { method: 'POST', body: JSON.stringify({ note: note || 'Investigating' }) }).then(() => { setNote(''); onToast('Note saved.'); load(); }).catch((e) => setSignoffMsg(e.message))}>Save note</button>
                  <button type="button" className="m-btn m-btn-primary m-btn-sm" onClick={() => apiFetch(`/recon/breaks/${selected.id}/accept`, user.email, { method: 'POST', body: JSON.stringify({ reason: note || 'Accepted by Finance' }) }).then(() => { setNote(''); onToast('Break accepted.'); load(); }).catch((e) => setSignoffMsg(e.message))}>Accept break</button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {sub === 'signoff' && (
        <div className="card">
          <h3 className="card-title" style={{ marginBottom: '0.5rem' }}>Period Sign-off History</h3>
          <p className="card-sub" style={{ marginBottom: '1rem' }}>Finance controller can sign off a period only when zero open breaks exceed Rs 1,00,000.</p>
          {signoffs.length === 0 ? (
            <p className="card-sub">No periods signed off yet.</p>
          ) : (
            <table className="m-table">
              <thead><tr><th>Period</th><th>Signed by</th><th>Open breaks</th><th>Signed at</th></tr></thead>
              <tbody>
                {signoffs.map((s) => (
                  <tr key={s.id}>
                    <td className="mono">{s.period}</td>
                    <td>{s.signed_by || '—'}</td>
                    <td className="mono">{s.open_breaks}</td>
                    <td className="mono">{formatDate(s.signed_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {sub === 'statements' && (
        <div className="card">
          <h3 className="card-title" style={{ marginBottom: '0.75rem' }}>Uploaded Bank Statements</h3>
          {statements.length === 0 ? (
            <p className="card-sub">No bank statements loaded yet.</p>
          ) : (
            <table className="m-table">
              <thead><tr><th>Bank</th><th>Statement Date</th><th>File</th><th style={{ textAlign: 'right' }}>Limit Used</th><th>Status</th></tr></thead>
              <tbody>
                {statements.map((st) => (
                  <tr key={st.id}>
                    <td className="mono">{st.bank_short}</td>
                    <td className="mono">{formatDate(st.statement_date)}</td>
                    <td className="mono" style={{ fontSize: 12 }}>{st.file_name}</td>
                    <td className="num">{formatInrShort(st.limit_used_inr)}</td>
                    <td><span className="pill" style={{ background: 'var(--m-emerald-soft)', color: '#047857' }}>{st.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
};
