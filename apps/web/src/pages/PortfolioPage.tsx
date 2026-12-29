import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Add, Download, Upload } from '@carbon/icons-react';
import { apiFetch } from '../api/client';
import { SessionUser } from '../components/AuthView';
import { BankBadge } from '../components/BankBadge';
import { ImportDataModal } from '../components/ImportDataModal';
import { RequestDealModal } from '../components/RequestDealModal';
import { StatusPill } from '../components/StatusPill';
import { formatDate, formatInrExact, formatInrShort } from '../utils/format';

export const PortfolioPage: React.FC<{
  user: SessionUser;
  onInspect: (inst: any) => void;
  onToast?: (msg: string) => void;
}> = ({ user, onInspect, onToast }) => {
  const [sp, setSp] = useSearchParams();
  const subTab = sp.get('tab') || 'lcs';
  const statusParam = sp.get('status') || '';
  const closureView = sp.get('view') || 'overdue';

  const [q, setQ] = useState('');
  const [bank, setBank] = useState('ALL');
  const [rows, setRows] = useState<any[]>([]);
  const [reloadKey, setReloadKey] = useState(0);
  const [importOpen, setImportOpen] = useState(false);
  const [requestOpen, setRequestOpen] = useState(false);

  useEffect(() => {
    const p = new URLSearchParams();
    if (statusParam) p.set('status', statusParam);
    if (bank !== 'ALL') p.set('bank', bank);
    if (q) p.set('q', q);

    if (subTab === 'deals') {
      apiFetch('/deals', user.email).then((d) => setRows(d.instruments || [])).catch(() => {});
    } else if (subTab === 'closed') {
      apiFetch('/closure?view=closed', user.email).then((d) => setRows(d.rows || [])).catch(() => {});
    } else {
      apiFetch(`/instruments?${p.toString()}`, user.email)
        .then((d) => {
          const all: any[] = d.rows || [];
          if (subTab === 'lcs') setRows(all.filter((r) => (r.kind || '').includes('LC') && r.kind !== 'SBLC' && r.status !== 'CLOSED'));
          else if (subTab === 'bgs_issued') setRows(all.filter((r) => (r.kind === 'ISSUED_BG' || r.kind === 'SBLC') && r.status !== 'CLOSED'));
          else if (subTab === 'bgs_received') setRows(all.filter((r) => r.kind === 'RECEIVED_BG' && r.status !== 'CLOSED'));
          else setRows(all);
        })
        .catch(() => {});
    }
  }, [user.email, subTab, statusParam, closureView, bank, q, reloadKey]);

  const plainNextStep = (r: any): string => {
    if (r.status === 'CLOSED') return 'Closed';
    if (r.status === 'OVERDUE_FOR_CLOSURE') return 'Send cancellation request';
    if (r.status === 'READY_TO_CLOSE') return r.kind === 'RECEIVED_BG' ? 'Return original BG / close' : 'Collect bank cancellation';
    if (r.status === 'INVOKED') return 'Legal / CFO decision needed';
    if (r.status === 'PAYMENT_DUE') return 'Arrange payment funds';
    if (r.status === 'IN_CLAIM_PERIOD') return 'Get original / release back';
    if (r.status === 'EXPIRING_SOON') return 'Decide extend or release';
    if (r.status === 'DATA_ISSUE') return 'Fix missing date / data';
    if (r.kind === 'RECEIVED_BG' && !(r.docs || []).includes('BANK_VERIFICATION')) return 'Verify with issuing bank';
    return r.days_to_end != null && r.days_to_end > 0 ? `No action · ${r.days_to_end}d left` : 'Monitor';
  };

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
          <h1 className="page-h1">LC &amp; BG Register</h1>
          <p className="page-sub">{rows.length} {subTab === 'lcs' ? 'LCs' : subTab === 'bgs_issued' ? 'issued BGs' : subTab === 'bgs_received' ? 'received BGs' : 'cases'} · click any row for deal summary, proof status &amp; next step</p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
          <button
            type="button"
            className="m-btn m-btn-primary"
            onClick={() => setRequestOpen(true)}
          >
            <Add size={15} /> Request LC / BG
          </button>
          <button
            type="button"
            className="m-btn m-btn-soft"
            onClick={() => setImportOpen(true)}
          >
            <Upload size={15} /> Import Data
          </button>
          <button type="button" className="m-btn m-btn-ghost" onClick={exportCsv}><Download size={15} /> Export CSV</button>
        </div>
      </div>

      <RequestDealModal
        open={requestOpen}
        userEmail={user.email}
        onClose={() => setRequestOpen(false)}
        onSaved={(msg) => {
          setReloadKey((k) => k + 1);
          if (onToast) onToast(msg);
        }}
      />

      <ImportDataModal
        open={importOpen}
        userEmail={user.email}
        onClose={() => setImportOpen(false)}
        onImported={() => setReloadKey((k) => k + 1)}
      />

      <div className="subtabs">
        {([
          ['lcs', 'Letters of Credit'],
          ['bgs_issued', 'BGs Issued'],
          ['bgs_received', 'BGs Received'],
          ['closed', 'Closed'],
          ['deals', 'Linked Deals'],
        ] as const).map(([k, lbl]) => (
          <button key={k} type="button" className={`subtab ${subTab === k ? 'active' : ''}`} onClick={() => setSp({ tab: k })}>{lbl}</button>
        ))}
      </div>

      {(subTab === 'lcs' || subTab === 'bgs_issued' || subTab === 'bgs_received') && (
        <div style={{ display: 'flex', gap: '0.75rem', marginBottom: '0.9rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <input className="m-input" style={{ maxWidth: 320 }} placeholder="Search bank ref, deal no, counterparty…" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className="m-select" style={{ width: 150 }} value={bank} onChange={(e) => setBank(e.target.value)}>
            {['ALL', 'HDFC', 'SBI', 'ICICI', 'AXIS', 'KOTAK'].map((b) => <option key={b} value={b}>{b === 'ALL' ? 'All banks' : b}</option>)}
          </select>
          <select
            className="m-select"
            style={{ width: 200 }}
            value={statusParam}
            onChange={(e) => setSp(e.target.value ? { tab: subTab, status: e.target.value } : { tab: subTab })}
            aria-label="Filter by status"
          >
            <option value="">All statuses</option>
            <option value="ACTIVE">Active</option>
            <option value="REQUESTED">Requested</option>
            <option value="IN_APPROVAL">In approval</option>
            <option value="EXPIRING_SOON">Expiring soon</option>
            <option value="IN_CLAIM_PERIOD">In claim period</option>
            <option value="READY_TO_CLOSE">Ready to close</option>
            <option value="OVERDUE_FOR_CLOSURE">Overdue for closure</option>
            <option value="PAYMENT_DUE">Payment due</option>
            <option value="INVOKED">Invoked</option>
            <option value="DATA_ISSUE">Data issue</option>
          </select>
        </div>
      )}

      <div className="card" style={{ padding: '0.5rem 0.75rem' }}>
        <div className="m-table-wrap">
          <table className="m-table">
            <thead>
              <tr>
                <th>Status</th>
                <th style={{ whiteSpace: 'nowrap' }}>{subTab === 'lcs' ? 'LC Number' : subTab === 'deals' ? 'Instrument Ref' : 'BG Number'}</th>
                <th>Bank</th>
                <th>{subTab === 'lcs' ? 'Supplier / Buyer' : subTab === 'received' ? 'Supplier / Applicant' : 'Beneficiary / Supplier'}</th>
                <th style={{ textAlign: 'right' }}>Amount</th>
                <th>{subTab === 'lcs' ? 'Expiry / Due' : 'Valid until'}</th>
                {subTab !== 'lcs' && <th>Claim until</th>}
                <th>Next step</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr><td colSpan={8} style={{ textAlign: 'center', padding: '2rem', color: 'var(--m-muted)' }}>No deals match the current filter.</td></tr>
              ) : rows.map((r) => (
                <tr key={r.id} className="clickable" onClick={() => onInspect(r)}>
                  <td><StatusPill status={r.status} /></td>
                  <td>
                    <div className="mono" style={{ fontSize: 12.5, fontWeight: 500 }}>{r.bank_ref_no || r.deal_no}</div>
                    <div style={{ fontSize: 11, color: 'var(--m-subtle)' }}>{r.bg_type || r.business || ''}</div>
                  </td>
                  <td><BankBadge code={r.bank_short} /></td>
                  <td>{r.counterparty_name}</td>
                  <td className="num" title={formatInrExact(r.amount_inr)}><strong>{formatInrShort(r.amount_inr)}</strong></td>
                  <td className="mono" style={{ fontSize: 12 }}>{formatDate(subTab === 'lcs' && r.maturity_date ? r.maturity_date : r.end_date)}</td>
                  {subTab !== 'lcs' && <td className="mono" style={{ fontSize: 12 }}>{formatDate(r.claim_expiry_date)}</td>}
                  <td style={{ fontSize: 12, color: r.status === 'OVERDUE_FOR_CLOSURE' || r.status === 'INVOKED' ? 'var(--m-rose)' : 'var(--m-muted)' }}>{plainNextStep(r)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
