import React, { useEffect, useState } from 'react';
import { Add, ListChecked } from '@carbon/icons-react';
import { apiFetch } from '../api/client';
import { SessionUser } from '../components/AuthView';
import { WorkbenchPage } from './WorkbenchPage';

export const AlertsPage: React.FC<{ user: SessionUser; onToast: (msg: string) => void }> = ({ user, onToast }) => {
  const [tab, setTab] = useState<'alerts' | 'timers' | 'tasks' | 'request'>('alerts');
  const [rows, setRows] = useState<any[]>([]);
  const [timers, setTimers] = useState<any[]>([]);
  const [sev, setSev] = useState('ALL');
  const [scope, setScope] = useState<'ALL' | 'INSTRUMENT' | 'BANK'>('ALL');
  const [selected, setSelected] = useState<any>(null);
  const [decision, setDecision] = useState('RELEASE');
  const [note, setNote] = useState('');

  const load = () => {
    apiFetch('/alerts', user.email).then((d) => setRows(d.rows || [])).catch(() => {});
    apiFetch('/timers', user.email).then((d) => setTimers(d.rows || [])).catch(() => {});
  };
  useEffect(() => { load(); }, [user.email]);

  const [group, setGroup] = useState<'all' | 'overdue' | 'week' | 'decisions' | 'data'>('all');
  const bySev = sev === 'ALL' ? rows : rows.filter((a) => a.severity === sev);
  const isBankAlert = (a: any) => !a.deal_no || ['A10', 'A23', 'A24'].includes(a.rule_id);
  const byScope = scope === 'ALL' ? bySev : scope === 'BANK' ? bySev.filter(isBankAlert) : bySev.filter((a) => !isBankAlert(a));
  const shown = byScope.filter((a) => {
    if (group === 'all') return true;
    const t = `${a.title || ''} ${a.rule_id || ''}`.toLowerCase();
    if (group === 'overdue') return t.includes('overdue') || a.rule_id === 'A5' || a.rule_id === 'A18' || a.rule_id === 'A19' || a.rule_id === 'A20';
    if (group === 'week') return t.includes('expir') || a.rule_id === 'A2' || a.rule_id === 'A3' || a.rule_id === 'A9' || a.rule_id === 'A13' || a.rule_id === 'A15';
    if (group === 'decisions') return a.severity === 'CRITICAL' || a.rule_id === 'A7' || a.rule_id === 'A10' || a.rule_id === 'A22';
    if (group === 'data') return t.includes('data') || t.includes('verify') || a.rule_id === 'A11' || a.rule_id === 'A12';
    return true;
  });
  const bankCount = rows.filter(isBankAlert).length;

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-h1">Action Queue</h1>
          <p className="page-sub">
            {rows.filter((a) => a.status === 'OPEN').length} open items · grouped by urgency · {timers.length} tracked deadlines
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={() => setTab('tasks')}>
            <ListChecked size={15} /> Tasks &amp; Blockers
          </button>
          <button type="button" className="m-btn m-btn-primary m-btn-sm" onClick={() => setTab('request')}>
            <Add size={15} /> Request LC / BG
          </button>
        </div>
      </div>

      <div className="subtabs">
        <button type="button" className={`subtab ${group === 'all' && tab === 'alerts' ? 'active' : ''}`} onClick={() => { setTab('alerts'); setGroup('all'); }}>All ({rows.length})</button>
        <button type="button" className={`subtab ${group === 'overdue' && tab === 'alerts' ? 'active' : ''}`} onClick={() => { setTab('alerts'); setGroup('overdue'); }}>Overdue</button>
        <button type="button" className={`subtab ${group === 'week' && tab === 'alerts' ? 'active' : ''}`} onClick={() => { setTab('alerts'); setGroup('week'); }}>Due this week</button>
        <button type="button" className={`subtab ${group === 'decisions' && tab === 'alerts' ? 'active' : ''}`} onClick={() => { setTab('alerts'); setGroup('decisions'); }}>Decisions for CFO</button>
        <button type="button" className={`subtab ${group === 'data' && tab === 'alerts' ? 'active' : ''}`} onClick={() => { setTab('alerts'); setGroup('data'); }}>Data issues</button>
        <button type="button" className={`subtab ${tab === 'timers' ? 'active' : ''}`} onClick={() => setTab('timers')}>Deadlines ({timers.length})</button>
        <button type="button" className={`subtab ${tab === 'tasks' ? 'active' : ''}`} onClick={() => setTab('tasks')}>Tasks &amp; Blockers</button>
        <button type="button" className={`subtab ${tab === 'request' ? 'active' : ''}`} onClick={() => setTab('request')}>Request LC / BG</button>
      </div>

      {(tab === 'tasks' || tab === 'request') && (
        <WorkbenchPage user={user} onToast={onToast} initialTab={tab} embedded />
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

      {tab === 'alerts' && (<>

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
      </>)}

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
