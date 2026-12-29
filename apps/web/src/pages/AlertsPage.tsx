import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight } from '@carbon/icons-react';
import { apiFetch } from '../api/client';
import { SessionUser } from '../components/AuthView';

export const AlertsPage: React.FC<{ user: SessionUser; onToast: (msg: string) => void }> = ({ user, onToast }) => {
  const navigate = useNavigate();
  const [tab, setTab] = useState<'alerts' | 'blockers' | 'timers'>('alerts');
  const [rows, setRows] = useState<any[]>([]);
  const [blockers, setBlockers] = useState<any[]>([]);
  const [timers, setTimers] = useState<any[]>([]);
  const [group, setGroup] = useState<'all' | 'overdue' | 'week' | 'decisions' | 'data'>('all');
  const [sev, setSev] = useState('ALL');
  const [scope, setScope] = useState<'ALL' | 'INSTRUMENT' | 'BANK'>('ALL');
  const [statusFilter, setStatusFilter] = useState<'OPEN' | 'ALL'>('OPEN');
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<any>(null);
  const [decision, setDecision] = useState('RELEASE');
  const [note, setNote] = useState('');

  const load = () => {
    apiFetch('/alerts', user.email).then((d) => setRows(d.rows || [])).catch(() => {});
    apiFetch('/blockers', user.email).then((d) => setBlockers(d.rows || [])).catch(() => {});
    apiFetch('/timers', user.email).then((d) => setTimers(d.rows || [])).catch(() => {});
  };
  useEffect(() => { load(); }, [user.email]);

  const byStatus = statusFilter === 'ALL' ? rows : rows.filter((a) => a.status === 'OPEN');
  const bySev = sev === 'ALL' ? byStatus : byStatus.filter((a) => a.severity === sev);
  const isBankAlert = (a: any) => !a.deal_no || ['A10', 'A23', 'A24'].includes(a.rule_id);
  const byScope = scope === 'ALL' ? bySev : scope === 'BANK' ? bySev.filter(isBankAlert) : bySev.filter((a) => !isBankAlert(a));
  const shown = byScope.filter((a) => {
    if (q.trim()) {
      const ql = q.trim().toLowerCase();
      if (!`${a.title || ''} ${a.rule_id || ''} ${a.deal_no || ''} ${a.recommended_action || ''}`.toLowerCase().includes(ql)) return false;
    }
    if (group === 'all') return true;
    const t = `${a.title || ''} ${a.rule_id || ''}`.toLowerCase();
    if (group === 'overdue') return t.includes('overdue') || ['A5', 'A18', 'A19', 'A20'].includes(a.rule_id);
    if (group === 'week') return t.includes('expir') || ['A2', 'A3', 'A9', 'A13', 'A15'].includes(a.rule_id);
    if (group === 'decisions') return a.severity === 'CRITICAL' || ['A7', 'A10', 'A22'].includes(a.rule_id);
    if (group === 'data') return t.includes('data') || t.includes('verify') || ['A11', 'A12'].includes(a.rule_id);
    return true;
  });

  const openBlockers = blockers.filter((b) => b.status !== 'RESOLVED');

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-h1">Action Queue</h1>
          <p className="page-sub">
            {rows.filter((a) => a.status === 'OPEN').length} open alerts · {openBlockers.length} blockers · {timers.length} tracked deadlines
          </p>
        </div>
      </div>

      {/* Single clean tab row (zero nested tabs) */}
      <div className="subtabs">
        <button type="button" className={`subtab ${tab === 'alerts' ? 'active' : ''}`} onClick={() => setTab('alerts')}>
          Alerts ({rows.filter((a) => a.status === 'OPEN').length})
        </button>
        <button type="button" className={`subtab ${tab === 'blockers' ? 'active' : ''}`} onClick={() => setTab('blockers')}>
          Blockers ({openBlockers.length})
        </button>
        {timers.length > 0 && (
          <button type="button" className={`subtab ${tab === 'timers' ? 'active' : ''}`} onClick={() => setTab('timers')}>
            Deadlines ({timers.length})
          </button>
        )}
      </div>

      {tab === 'alerts' && (
        <>
          <div className="card" style={{ padding: '0.7rem 0.9rem', marginBottom: '0.75rem', display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              className="m-input"
              placeholder="Search deal, rule, or alert…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              style={{ flex: 1, minWidth: 180 }}
            />
            <select className="m-select" value={group} onChange={(e) => setGroup(e.target.value as any)} style={{ width: 'auto' }}>
              <option value="all">All groups</option>
              <option value="overdue">Overdue</option>
              <option value="week">Due soon</option>
              <option value="decisions">Approver Decisions</option>
              <option value="data">Data issues</option>
            </select>
            <select className="m-select" value={sev} onChange={(e) => setSev(e.target.value)} style={{ width: 'auto' }}>
              <option value="ALL">All severities</option>
              <option value="CRITICAL">Critical</option>
              <option value="HIGH">High</option>
              <option value="MEDIUM">Medium</option>
            </select>
            <select className="m-select" value={scope} onChange={(e) => setScope(e.target.value as any)} style={{ width: 'auto' }}>
              <option value="ALL">All scopes</option>
              <option value="INSTRUMENT">Deals</option>
              <option value="BANK">Banks</option>
            </select>
            <select className="m-select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as any)} style={{ width: 'auto' }}>
              <option value="OPEN">Open only</option>
              <option value="ALL">Include closed</option>
            </select>
          </div>

          <div className="card" style={{ padding: '0.5rem 0.75rem' }}>
            <div className="m-table-wrap">
              <table className="m-table">
                <thead><tr><th>Rule</th><th>Severity</th><th>Title</th><th>Recommended action</th><th>Status</th><th /></tr></thead>
                <tbody>
                  {shown.length === 0 ? (
                    <tr><td colSpan={6} style={{ textAlign: 'center', padding: '1.5rem', color: 'var(--m-muted)' }}>No alerts match this filter.</td></tr>
                  ) : shown.map((a) => (
                    <tr key={a.id}>
                      <td className="mono">{a.rule_id}</td>
                      <td>
                        <span className="pill" style={{ background: a.severity === 'CRITICAL' ? 'var(--m-rose-soft)' : a.severity === 'HIGH' ? 'var(--m-amber-soft)' : 'var(--m-accent-soft)', color: a.severity === 'CRITICAL' ? 'var(--m-rose)' : a.severity === 'HIGH' ? '#b45309' : 'var(--m-accent)' }}>
                          {a.severity}
                        </span>
                      </td>
                      <td style={{ fontWeight: 500 }}>
                        {a.deal_no ? (
                          <button
                            type="button"
                            onClick={() => navigate(`/cases/${a.deal_no}`)}
                            style={{ background: 'none', border: 'none', padding: 0, color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer', textDecoration: 'underline', textDecorationColor: 'var(--m-border)' }}
                          >
                            {a.title}
                          </button>
                        ) : a.title}
                      </td>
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
        </>
      )}

      {tab === 'blockers' && (
        <div className="card" style={{ padding: '0.5rem 0.75rem' }}>
          <div className="m-table-wrap">
            <table className="m-table">
              <thead><tr><th>Deal</th><th>Rule</th><th>Why blocked</th><th>Owner</th><th>Severity</th><th /></tr></thead>
              <tbody>
                {openBlockers.length === 0 ? (
                  <tr><td colSpan={6} style={{ textAlign: 'center', padding: '1.5rem', color: 'var(--m-muted)' }}>No open blockers right now.</td></tr>
                ) : openBlockers.map((b) => (
                  <tr key={b.id}>
                    <td className="mono" style={{ fontWeight: 600 }}>{b.deal_no}</td>
                    <td className="mono">{b.rule_id}</td>
                    <td>{b.why}</td>
                    <td className="mono" style={{ fontSize: 11.5 }}>{b.whose_move}</td>
                    <td><span className="pill" style={{ background: b.severity === 'CRITICAL' ? 'var(--m-rose-soft)' : 'var(--m-amber-soft, #fef3c7)', color: b.severity === 'CRITICAL' ? 'var(--m-rose)' : '#b45309' }}>{b.severity}</span></td>
                    <td style={{ textAlign: 'right', display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                      <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => navigate(`/cases/${b.deal_no}`)}>
                        Open <ArrowRight size={12} />
                      </button>
                      <button
                        type="button"
                        className="m-btn m-btn-soft m-btn-sm"
                        onClick={() => apiFetch(`/blockers/${b.id}/resolve`, user.email, { method: 'POST', body: JSON.stringify({ note: 'Resolved from Action Queue' }) }).then(() => { onToast('Blocker resolved.'); load(); }).catch((e) => onToast(e.message))}
                      >
                        Resolve
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'timers' && (
        <div className="card" style={{ padding: '0.5rem 0.75rem' }}>
          <div className="m-table-wrap">
            <table className="m-table">
              <thead><tr><th>Timer</th><th>Deal</th><th>Bank</th><th>Rule Pack</th><th>Due Date</th><th>Basis</th><th>State</th></tr></thead>
              <tbody>
                {timers.slice(0, 120).map((t, idx) => (
                  <tr key={`${t.instrument_id}-${t.code}-${idx}`}>
                    <td className="mono" style={{ fontWeight: 700 }}>{t.code}</td>
                    <td className="mono">{t.deal_no}</td>
                    <td>{t.bank_short}</td>
                    <td className="mono" style={{ fontSize: 11 }}>{t.rule_pack}</td>
                    <td className="mono">{t.due_date || '—'}</td>
                    <td style={{ fontSize: 12, color: 'var(--m-muted)' }}>{t.basis_text}</td>
                    <td><span className="pill" style={{ background: t.state === 'OVERDUE' ? 'var(--m-rose-soft)' : t.state === 'DUE_SOON' ? 'var(--m-amber-soft, #fef3c7)' : t.state === 'MET' ? 'var(--m-emerald-soft)' : 'var(--m-surface-muted)', color: t.state === 'OVERDUE' ? 'var(--m-rose)' : t.state === 'DUE_SOON' ? '#b45309' : t.state === 'MET' ? '#047857' : 'var(--m-muted)' }}>{t.state}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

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
