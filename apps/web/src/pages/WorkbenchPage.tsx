import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight } from '@carbon/icons-react';
import { apiFetch } from '../api/client';
import { SessionUser } from '../components/AuthView';
import { BankBadge } from '../components/BankBadge';

export const WorkbenchPage: React.FC<{ user: SessionUser }> = ({ user }) => {
  const navigate = useNavigate();
  const [rows, setRows] = useState<any[]>([]);
  const [filter, setFilter] = useState<'ALL' | 'OVERDUE' | 'OPEN'>('ALL');

  useEffect(() => {
    apiFetch('/tasks', user.email).then((d) => setRows(d.rows || [])).catch(() => {});
  }, [user.email]);

  const shown = filter === 'ALL' ? rows : rows.filter((r) => r.state === filter);

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-h1">Workbench</h1>
          <p className="page-sub">{rows.length} open actions waiting on Our Company across LC &amp; BG lifecycles</p>
        </div>
      </div>

      <div className="chips">
        {(['ALL', 'OVERDUE', 'OPEN'] as const).map((k) => (
          <button key={k} type="button" className={`chip ${filter === k ? 'active' : ''}`} onClick={() => setFilter(k)}>
            {k} ({k === 'ALL' ? rows.length : rows.filter((r) => r.state === k).length})
          </button>
        ))}
      </div>

      <div className="card" style={{ padding: '0.5rem 0.75rem' }}>
        <div className="m-table-wrap">
          <table className="m-table">
            <thead>
              <tr><th>Deal</th><th>Bank</th><th>Kind</th><th>Action Needed</th><th>Waiting On</th><th>State</th><th /></tr>
            </thead>
            <tbody>
              {shown.length === 0 ? (
                <tr><td colSpan={7} style={{ textAlign: 'center', color: 'var(--m-muted)', padding: '1.5rem' }}>No tasks match the filter.</td></tr>
              ) : shown.slice(0, 100).map((t) => (
                <tr key={t.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/instruments/${t.instrument_id}`)}>
                  <td className="mono">{t.deal_no}</td>
                  <td><BankBadge code={t.bank_short} /></td>
                  <td className="mono" style={{ fontSize: 11 }}>{t.kind}</td>
                  <td style={{ fontWeight: 500 }}>
                    {t.title}
                    <div style={{ fontSize: 11.5, color: 'var(--m-muted)', fontWeight: 400 }}>{t.detail}</div>
                  </td>
                  <td style={{ fontSize: 12 }}>{t.waiting_on_party}</td>
                  <td>
                    <span className="pill" style={{ background: t.state === 'OVERDUE' ? 'var(--m-rose-soft)' : 'var(--m-accent-soft)', color: t.state === 'OVERDUE' ? 'var(--m-rose)' : 'var(--m-accent)' }}>
                      {t.state}
                    </span>
                  </td>
                  <td style={{ textAlign: 'right' }}><ArrowRight size={14} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
