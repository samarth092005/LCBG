import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Close, Download, Upload } from '@carbon/icons-react';
import { apiFetch, apiUpload } from '../api/client';
import { SessionUser } from '../components/AuthView';
import { BankBadge } from '../components/BankBadge';
import { StatusPill } from '../components/StatusPill';
import { formatDate, formatInrExact, formatInrShort } from '../utils/format';

export const PortfolioPage: React.FC<{
  user: SessionUser;
  onInspect: (inst: any) => void;
}> = ({ user, onInspect }) => {
  const [sp, setSp] = useSearchParams();
  const subTab = sp.get('tab') || 'lcs';
  const statusParam = sp.get('status') || '';
  const closureView = sp.get('view') || 'overdue';

  const [q, setQ] = useState('');
  const [bank, setBank] = useState('ALL');
  const [rows, setRows] = useState<any[]>([]);
  const [reloadKey, setReloadKey] = useState(0);

  // Import Data 2-box modal state
  const todayIso = new Date().toISOString().slice(0, 10);
  const [importOpen, setImportOpen] = useState(false);
  const [s21Date, setS21Date] = useState(todayIso);
  const [s21Source, setS21Source] = useState<'excel' | 'odata'>('excel');
  const [uploadKind, setUploadKind] = useState<'sap' | 'statement' | 'document'>('sap');
  const [stmtBank, setStmtBank] = useState('HDFC');
  const [stmtDate, setStmtDate] = useState(todayIso);
  const [docInstId, setDocInstId] = useState('');
  const [docType, setDocType] = useState('CANCELLATION_ADVICE');
  const [manualFile, setManualFile] = useState<File | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importMsg, setImportMsg] = useState('');
  const [importErr, setImportErr] = useState('');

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
    if (r.status === 'READY_TO_CLOSE') return 'Collect bank cancellation';
    if (r.status === 'INVOKED') return 'Legal / CFO decision needed';
    if (r.status === 'PAYMENT_DUE') return 'Arrange payment funds';
    if (r.status === 'IN_CLAIM_PERIOD') return 'Get original / release back';
    if (r.status === 'EXPIRING_SOON') return 'Decide extend or release';
    if (r.status === 'DATA_ISSUE') return 'Fix missing date / data';
    if (r.kind === 'RECEIVED_BG' && !(r.docs || []).includes('BANK_VERIFICATION')) return 'Verify with issuing bank';
    return r.days_to_end != null && r.days_to_end > 0 ? `No action · ${r.days_to_end}d left` : 'Monitor';
  };

  const handleS21Sync = async () => {
    setImportBusy(true);
    setImportMsg('');
    setImportErr('');
    try {
      await apiFetch('/pipeline/run', user.email, {
        method: 'POST',
        body: JSON.stringify({ as_of: s21Date, source: s21Source }),
      });
      setImportMsg(`SAP S21 read-only sync completed (${s21Source}, as of ${s21Date}).`);
      setReloadKey((k) => k + 1);
    } catch (e: any) {
      setImportErr(e?.message || 'S21 sync failed');
    } finally {
      setImportBusy(false);
    }
  };

  const handleManualUpload = async () => {
    if (!manualFile) return;
    setImportBusy(true);
    setImportMsg('');
    setImportErr('');
    try {
      const fd = new FormData();
      fd.append('file', manualFile);
      let endpoint = '/uploads/sap-export';
      if (uploadKind === 'statement') {
        endpoint = '/uploads/bank-statement';
        fd.append('bank', stmtBank);
        fd.append('statement_date', stmtDate);
      } else if (uploadKind === 'document') {
        endpoint = '/uploads/document';
        fd.append('instrument_id', docInstId);
        fd.append('doc_type', docType);
      }
      await apiUpload(endpoint, user.email, fd);
      setImportMsg(`Uploaded "${manualFile.name}" successfully.`);
      setManualFile(null);
      setReloadKey((k) => k + 1);
    } catch (e: any) {
      setImportErr(e?.message || 'Upload failed');
    } finally {
      setImportBusy(false);
    }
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
            onClick={() => { setImportMsg(''); setImportErr(''); setImportOpen(true); }}
          >
            <Upload size={15} /> Import Data
          </button>
          <button type="button" className="m-btn m-btn-ghost" onClick={exportCsv}><Download size={15} /> Export CSV</button>
        </div>
      </div>

      {importOpen && (
        <div className="modal-center" onClick={() => setImportOpen(false)}>
          <div className="modal-box" style={{ maxWidth: 820, width: '92vw' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '1rem' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>Import Portfolio Data</h3>
                <p className="card-sub" style={{ marginTop: 4 }}>Choose read-only SAP S21 intake or manual file upload (SHA-256 verified, max 20 MB).</p>
              </div>
              <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => setImportOpen(false)} aria-label="Close"><Close size={16} /></button>
            </div>

            {importMsg && (
              <div style={{ marginBottom: '0.9rem', padding: '0.65rem 0.9rem', borderRadius: 10, background: 'var(--m-emerald-soft)', color: '#047857', fontSize: 13 }}>
                {importMsg}
              </div>
            )}
            {importErr && <div className="m-error" style={{ marginBottom: '0.9rem' }}>{importErr}</div>}

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: '1rem' }}>
              {/* Box 1: SAP S21 Read-Only Input */}
              <div className="card" style={{ border: '1px solid var(--m-border)', display: 'flex', flexDirection: 'column', gap: '0.7rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <h4 style={{ margin: 0, fontSize: 14.5, fontWeight: 600 }}>From SAP S21</h4>
                  <span className="pill" style={{ background: 'var(--m-accent-soft)', color: 'var(--m-accent)', fontSize: 10.5 }}>READ-ONLY</span>
                </div>
                <p className="card-sub" style={{ margin: 0 }}>
                  Runs the 9-step engine pipeline on S21 exports (`deals_`, `flows_`, `postings_`, `partners_`, `po_`, `so_`, `fx_`) or read-only OData `GET`. Zero write-back to SAP.
                </p>
                <div>
                  <label className="m-label">Source mode</label>
                  <select className="m-select" value={s21Source} onChange={(e) => setS21Source(e.target.value as 'excel' | 'odata')}>
                    <option value="excel">S21 ALV export folder (.xlsx / .csv)</option>
                    <option value="odata" disabled>S21 OData service (Phase 2 — read-only GET)</option>
                  </select>
                </div>
                <div>
                  <label className="m-label">As-of date</label>
                  <input className="m-input mono" value={s21Date} onChange={(e) => setS21Date(e.target.value)} placeholder="YYYY-MM-DD" />
                </div>
                <button
                  type="button"
                  className="m-btn m-btn-primary"
                  style={{ marginTop: 'auto' }}
                  disabled={importBusy}
                  onClick={handleS21Sync}
                >
                  {importBusy ? 'Running…' : 'Sync from SAP S21'}
                </button>
              </div>

              {/* Box 2: Manual Upload */}
              <div className="card" style={{ border: '1px solid var(--m-border)', display: 'flex', flexDirection: 'column', gap: '0.7rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <h4 style={{ margin: 0, fontSize: 14.5, fontWeight: 600 }}>Manual Upload</h4>
                  <span className="pill" style={{ background: 'var(--m-surface-muted)', color: 'var(--m-muted)', fontSize: 10.5 }}>MAX 20 MB</span>
                </div>
                <div>
                  <label className="m-label">File category</label>
                  <select className="m-select" value={uploadKind} onChange={(e) => { setUploadKind(e.target.value as 'sap' | 'statement' | 'document'); setManualFile(null); }}>
                    <option value="sap">SAP S21 Export (.xlsx / .csv)</option>
                    <option value="statement">Bank Statement (.xlsx / .csv)</option>
                    <option value="document">Evidence Document (.pdf / .png / .xlsx)</option>
                  </select>
                </div>

                {uploadKind === 'statement' && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
                    <div>
                      <label className="m-label">Bank</label>
                      <select className="m-select" value={stmtBank} onChange={(e) => setStmtBank(e.target.value)}>
                        {['HDFC', 'SBI', 'ICICI', 'AXIS', 'KOTAK'].map((b) => <option key={b}>{b}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="m-label">Date</label>
                      <input className="m-input mono" value={stmtDate} onChange={(e) => setStmtDate(e.target.value)} />
                    </div>
                  </div>
                )}

                {uploadKind === 'document' && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.5fr', gap: '0.5rem' }}>
                    <div>
                      <label className="m-label">Instrument ID</label>
                      <input className="m-input mono" placeholder="e.g. 12" value={docInstId} onChange={(e) => setDocInstId(e.target.value)} />
                    </div>
                    <div>
                      <label className="m-label">Doc type</label>
                      <select className="m-select" value={docType} onChange={(e) => setDocType(e.target.value)}>
                        {['CANCELLATION_ADVICE', 'RELEASE_LETTER', 'ORIGINAL_RETURNED', 'BANK_VERIFICATION', 'BG_SCAN', 'ISSUE_ADVICE', 'DOC_ARRIVAL_ADVICE', 'ACCEPTANCE_ADVICE', 'BILL_OF_ENTRY'].map((dt) => <option key={dt}>{dt}</option>)}
                      </select>
                    </div>
                  </div>
                )}

                <div>
                  <label className="m-label">Select file</label>
                  <input
                    type="file"
                    accept={uploadKind === 'document' ? '.pdf,.png,.jpg,.jpeg,.xlsx,.csv' : '.xlsx,.xlsm,.csv'}
                    onChange={(e) => setManualFile(e.target.files?.[0] || null)}
                  />
                </div>

                <button
                  type="button"
                  className="m-btn m-btn-soft"
                  style={{ marginTop: 'auto' }}
                  disabled={importBusy || !manualFile || (uploadKind === 'document' && !docInstId)}
                  onClick={handleManualUpload}
                >
                  {importBusy ? 'Uploading…' : 'Upload file'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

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
                <th>{subTab === 'lcs' ? 'LC Number' : 'BG Number'}</th>
                <th>Bank</th>
                <th>{subTab === 'lcs' ? 'Supplier / Buyer' : 'Beneficiary / Supplier'}</th>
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
