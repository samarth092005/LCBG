import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Download } from '@carbon/icons-react';
import { apiFetch } from '../api/client';
import { SessionUser } from '../components/AuthView';
import { BankBadge } from '../components/BankBadge';
import { StatusPill } from '../components/StatusPill';
import { formatDate, formatInrExact, formatInrShort } from '../utils/format';

export const PortfolioPage: React.FC<{
  user: SessionUser;
  onInspect: (inst: any) => void;
}> = ({ user, onInspect }) => {
  const [sp, setSp] = useSearchParams();
  const subTab = sp.get('tab') || 'register';
  const statusParam = sp.get('status') || '';
  const closureView = sp.get('view') || 'overdue';

  const [q, setQ] = useState('');
  const [bank, setBank] = useState('ALL');
  const [rows, setRows] = useState<any[]>([]);

  useEffect(() => {
    if (subTab === 'deals') {
      apiFetch('/deals', user.email).then((d) => setRows(d.instruments || [])).catch(() => {});
    } else if (subTab === 'closure') {
      apiFetch(`/closure?view=${closureView}`, user.email).then((d) => setRows(d.rows || [])).catch(() => {});
    } else {
      const p = new URLSearchParams();
      if (statusParam) p.set('status', statusParam);
      if (bank !== 'ALL') p.set('bank', bank);
      if (q) p.set('q', q);
      apiFetch(`/instruments?${p.toString()}`, user.email).then((d) => setRows(d.rows || [])).catch(() => {});
    }
  }, [user.email, subTab, statusParam, closureView, bank, q]);

  const exportCsv = () => {
    const hdr = 'DealNo,BankRef,Kind,Bank,Counterparty,AmountINR,Validity,ClaimExpiry,Status\n';
    const body = rows.map((r) => `${r.deal_no},${r.bank_ref_no},${r.kind},${r.bank_short},"${r.counterparty_name}",${r.amount_inr},${r.end_date},${r.claim_expiry_date || ''},${r.status}`).join('\n');
    const blob = new Blob([hdr + body], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = 'lcbg_portfolio.csv'; a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-h1">Portfolio</h1>
          <p className="page-sub">{rows.length} instruments · click any row for quick drawer &amp; circular milestones</p>
        </div>
        <button type="button" className="m-btn m-btn-ghost" onClick={exportCsv}><Download size={15} /> Export CSV</button>
      </div>

      <div className="subtabs">
        {[['register', 'Register'], ['deals', 'Linked Deals'], ['closure', 'Closure & Released']].map(([k, lbl]) => (
          <button key={k} type="button" className={`subtab ${subTab === k ? 'active' : ''}`} onClick={() => setSp({ tab: k })}>{lbl}</button>
        ))}
      </div>

      {subTab === 'register' && (
        <>
          <div style={{ display: 'flex', gap: '0.75rem', marginBottom: '0.9rem', flexWrap: 'wrap' }}>
            <input className="m-input" style={{ maxWidth: 320 }} placeholder="Search deal no, bank ref, counterparty…" value={q} onChange={(e) => setQ(e.target.value)} />
            <select className="m-select" style={{ width: 150 }} value={bank} onChange={(e) => setBank(e.target.value)}>
              {['ALL', 'HDFC', 'SBI', 'ICICI', 'AXIS', 'KOTAK'].map((b) => <option key={b} value={b}>{b === 'ALL' ? 'All banks' : b}</option>)}
            </select>
          </div>
          <div className="chips">
            {['', 'ACTIVE', 'EXPIRING_SOON', 'IN_CLAIM_PERIOD', 'READY_TO_CLOSE', 'OVERDUE_FOR_CLOSURE', 'PAYMENT_DUE', 'INVOKED', 'DATA_ISSUE', 'CLOSED'].map((st) => (
              <button key={st || 'ALL'} type="button" className={`chip ${statusParam === st ? 'active' : ''}`} onClick={() => setSp(st ? { tab: 'register', status: st } : { tab: 'register' })}>
                {st ? st.replace(/_/g, ' ') : 'All'}
              </button>
            ))}
          </div>
        </>
      )}

      {subTab === 'closure' && (
        <div className="chips">
          {[['overdue', 'Overdue for closure'], ['ready', 'Ready to close'], ['closed', 'Closed']].map(([k, lbl]) => (
            <button key={k} type="button" className={`chip ${closureView === k ? 'active' : ''}`} onClick={() => setSp({ tab: 'closure', view: k })}>{lbl}</button>
          ))}
        </div>
      )}

      <div className="card" style={{ padding: '0.5rem 0.75rem' }}>
        <div className="m-table-wrap">
          <table className="m-table">
            <thead>
              <tr>
                <th>Status</th>
                <th>Deal / Ref</th>
                <th>Bank</th>
                <th>Counterparty</th>
                <th style={{ textAlign: 'right' }}>Amount</th>
                <th>{subTab === 'closure' ? 'Wasted' : 'Validity'}</th>
                <th>Closure</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr><td colSpan={7} style={{ textAlign: 'center', padding: '2rem', color: 'var(--m-muted)' }}>No instruments match the current filter.</td></tr>
              ) : rows.map((r) => (
                <tr key={r.id} className="clickable" onClick={() => onInspect(r)}>
                  <td><StatusPill status={r.status} /></td>
                  <td>
                    <div className="mono" style={{ fontSize: 12.5, fontWeight: 500 }}>{r.bank_ref_no || r.deal_no}</div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--m-subtle)' }}>{r.deal_no} · {r.kind}</div>
                  </td>
                  <td><BankBadge code={r.bank_short} /></td>
                  <td>{r.counterparty_name}</td>
                  <td className="num" title={formatInrExact(r.amount_inr)}><strong>{formatInrShort(r.amount_inr)}</strong></td>
                  <td className="mono" style={{ fontSize: 12 }}>
                    {subTab === 'closure' ? formatInrExact(r.commission_wasted_to_date) : formatDate(r.end_date)}
                  </td>
                  <td className="mono" style={{ fontSize: 12 }}>{r.closure_items_done}/{r.closure_items_total}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
