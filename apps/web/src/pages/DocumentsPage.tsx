import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiFetch } from '../api/client';
import { SessionUser } from '../components/AuthView';
import { BankBadge } from '../components/BankBadge';
import { formatDate } from '../utils/format';

export const DocumentsPage: React.FC<{ user: SessionUser }> = ({ user }) => {
  const navigate = useNavigate();
  const [rows, setRows] = useState<any[]>([]);
  const [stateFilter, setStateFilter] = useState<string>('ALL');

  useEffect(() => {
    apiFetch('/instruments', user.email)
      .then((d) => {
        const list: any[] = [];
        for (const inst of d.rows || []) {
          for (const doc of (inst.flow && inst.flow.required_documents) || []) {
            list.push({
              ...doc,
              instrument_id: inst.id,
              deal_no: inst.deal_no,
              bank_short: inst.bank_short,
              kind: inst.kind,
            });
          }
        }
        setRows(list);
      })
      .catch(() => {});
  }, [user.email]);

  const counts = rows.reduce((acc: Record<string, number>, r) => {
    acc[r.state] = (acc[r.state] || 0) + 1;
    return acc;
  }, {});
  const shown = stateFilter === 'ALL' ? rows : rows.filter((r) => r.state === stateFilter);

  const badgeStyle = (st: string) => {
    if (st === 'VERIFIED') return { background: 'var(--m-emerald-soft)', color: '#047857' };
    if (st === 'DUE' || st === 'REJECTED') return { background: 'var(--m-rose-soft)', color: 'var(--m-rose)' };
    if (st === 'RECEIVED') return { background: 'var(--m-amber-soft, #fef3c7)', color: '#b45309' };
    return { background: 'var(--m-surface-muted)', color: 'var(--m-muted)' };
  };

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-h1">Documents Desk</h1>
          <p className="page-sub">{rows.length} required documents tracked across all instruments (DC / DL / DB rule checks)</p>
        </div>
      </div>

      <div className="chips">
        {['ALL', 'DUE', 'RECEIVED', 'VERIFIED', 'REJECTED', 'REQUIRED'].map((s) => (
          <button key={s} type="button" className={`chip ${stateFilter === s ? 'active' : ''}`} onClick={() => setStateFilter(s)}>
            {s === 'DUE' ? 'MISSING' : s} ({s === 'ALL' ? rows.length : counts[s] || 0})
          </button>
        ))}
      </div>

      <div className="card" style={{ padding: '0.5rem 0.75rem' }}>
        <div className="m-table-wrap">
          <table className="m-table">
            <thead>
              <tr><th>Deal</th><th>Bank</th><th>Kind</th><th>Document</th><th>Copies</th><th>Due Date</th><th>Status</th></tr>
            </thead>
            <tbody>
              {shown.slice(0, 120).map((r, i) => (
                <tr key={`${r.instrument_id}-${r.doc_type}-${i}`} style={{ cursor: 'pointer' }} onClick={() => navigate(`/instruments/${r.instrument_id}`)}>
                  <td className="mono">{r.deal_no}</td>
                  <td><BankBadge code={r.bank_short} /></td>
                  <td className="mono" style={{ fontSize: 11 }}>{r.kind}</td>
                  <td style={{ fontWeight: 500 }}>{r.label}</td>
                  <td className="mono">{r.copies}</td>
                  <td className="mono">{r.due_date ? formatDate(r.due_date) : '—'}</td>
                  <td><span className="pill" style={badgeStyle(r.state)}>{r.state === 'DUE' ? 'MISSING' : r.state}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
