import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Add, Close, Download, Search, Upload } from '@carbon/icons-react';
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

  const [q, setQ] = useState('');
  const [bank, setBank] = useState('ALL');
  const [allInsts, setAllInsts] = useState<any[]>([]);
  const [closedRows, setClosedRows] = useState<any[]>([]);
  const [dealRows, setDealRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [importOpen, setImportOpen] = useState(false);
  const [requestOpen, setRequestOpen] = useState(false);

  // Load datasets once (and on reloadKey) for instant tab counts + consistent client filtering
  useEffect(() => {
    setLoading(true);
    Promise.allSettled([
      apiFetch('/instruments', user.email).then((d) => setAllInsts(d.rows || [])),
      apiFetch('/closure?view=closed', user.email).then((d) => setClosedRows(d.rows || [])),
      apiFetch('/deals', user.email).then((d) => setDealRows(d.instruments || [])),
    ]).finally(() => setLoading(false));
  }, [user.email, reloadKey]);

  const tabCounts = useMemo(() => ({
    lcs: allInsts.filter((r) => (r.kind || '').includes('LC') && r.kind !== 'SBLC' && r.status !== 'CLOSED').length,
    bgs_issued: allInsts.filter((r) => (r.kind === 'ISSUED_BG' || r.kind === 'SBLC') && r.status !== 'CLOSED').length,
    bgs_received: allInsts.filter((r) => r.kind === 'RECEIVED_BG' && r.status !== 'CLOSED').length,
    closed: closedRows.length,
    deals: dealRows.length,
  }), [allInsts, closedRows, dealRows]);

  const baseRows = useMemo(() => {
    if (subTab === 'deals') return dealRows;
    if (subTab === 'closed') return closedRows;
    if (subTab === 'lcs') return allInsts.filter((r) => (r.kind || '').includes('LC') && r.kind !== 'SBLC' && r.status !== 'CLOSED');
    if (subTab === 'bgs_issued') return allInsts.filter((r) => (r.kind === 'ISSUED_BG' || r.kind === 'SBLC') && r.status !== 'CLOSED');
    if (subTab === 'bgs_received') return allInsts.filter((r) => r.kind === 'RECEIVED_BG' && r.status !== 'CLOSED');
    return allInsts;
  }, [subTab, allInsts, closedRows, dealRows]);

  const availableBanks = useMemo(() => {
    const codes = new Set<string>();
    for (const r of [...allInsts, ...closedRows, ...dealRows]) {
      const code = String(r.bank_short || '').toUpperCase();
      if (code) codes.add(code);
    }
    return Array.from(codes).sort();
  }, [allInsts, closedRows, dealRows]);

  const rows = useMemo(() => {
    const ql = q.trim().toLowerCase();
    return baseRows.filter((r) => {
      if (bank !== 'ALL' && String(r.bank_short || '').toUpperCase() !== bank) return false;
      if (statusParam && subTab !== 'closed' && String(r.status || '').toUpperCase() !== statusParam.toUpperCase()) return false;
      if (ql) {
        const hay = `${r.bank_ref_no || ''} ${r.deal_no || ''} ${r.counterparty_name || ''} ${r.bank_short || ''} ${r.bg_type || ''} ${r.business || ''}`.toLowerCase();
        if (!hay.includes(ql)) return false;
      }
      return true;
    });
  }, [baseRows, bank, statusParam, subTab, q]);

  const hasFilters = Boolean(q.trim() || bank !== 'ALL' || (statusParam && subTab !== 'closed'));

  const clearAllFilters = () => {
    setQ('');
    setBank('ALL');
    setSp({ tab: subTab });
  };

  const switchTab = (next: string) => {
    setQ('');
    setBank('ALL');
    setSp({ tab: next });
  };

  const plainNextStep = (r: any): string => {
    if (r.status === 'CLOSED') return 'Closed';
    if (r.status === 'RELEASED') return 'Released';
    const flag = String(r.attention_flag || r.milestone || '').toLowerCase();
    if (r.kind === 'RECEIVED_BG') {
      if (flag.includes('verified')) return 'Active — monitor PO validity';
      return 'Verify BG with issuing bank';
    }
    if (flag.includes('edpms')) return flag.includes('overdue') ? 'Escalate / upload e-BRC' : 'Track export realisation';
    if (flag.includes('boe') || flag.includes('bill of entry')) return 'Upload Bill of Entry';
    if (flag.includes('discrep') || flag.includes('tolerance')) return 'Waive or reject';
    if (flag.includes('usance') || flag.includes('no funding')) return 'Arrange payment funds';
    if (flag.includes('missing 46a')) return 'Upload missing 46A doc';
    if (flag.includes('shipment date passed') || flag.includes('late shipment')) return 'Chase supplier / extend';
    if (flag.includes('latest shipment')) return 'Confirm shipment';
    if (flag.includes('name mismatch')) return 'Fix legal name';
    if (flag.includes('duplicate')) return 'Review duplicate';
    if (flag.includes('without approval')) return 'Confirm / regularise';
    if (flag.includes('without fi')) return 'Check FI posting';
    if (flag.includes('limit short')) return 'Check bank limit';
    if (flag.includes('mt700 differs')) return 'Check MT700 vs TRM';
    if (flag.includes('awaiting bank cancellation')) return 'Await cancellation advice';
    if (flag.includes('awaiting beneficiary')) return 'Await acceptance';
    if (flag.includes('expir')) return 'Decide extend or release';
    if (flag.includes('silent') || flag.includes('chase')) return 'Draft chase letter';
    if (r.status === 'OVERDUE_FOR_CLOSURE' || r.status === 'EXPIRED') return 'Send cancellation request';
    if (r.status === 'READY_TO_CLOSE') return 'Collect bank cancellation';
    if (r.status === 'INVOKED') return 'Legal / Treasury decision';
    if (r.status === 'PAYMENT_DUE') return 'Arrange payment funds';
    if (r.status === 'IN_CLAIM_PERIOD') return 'Get original / release back';
    if (r.status === 'EXPIRING_SOON') return 'Decide extend or release';
    if (r.status === 'REQUESTED') return 'Submit for approval';
    if (r.status === 'IN_APPROVAL') return 'Waiting for Vikram Mehta';
    if (r.status === 'APPROVED_CREATE_IN_SAP') return 'Create in SAP TRM';
    if (r.status === 'ISSUED_AWAITING_ADVICE') return 'Upload MT700 / BG advice';
    if (r.status === 'DATA_ISSUE') return 'Fix missing data';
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
        userRole={user.role}
        onClose={() => setImportOpen(false)}
        onImported={() => setReloadKey((k) => k + 1)}
      />

      {/* #4 Sub-tabs with live counts + consistent tab reset */}
      <div className="subtabs">
        {([
          ['lcs', `Letters of Credit (${tabCounts.lcs})`],
          ['bgs_issued', `BGs Issued (${tabCounts.bgs_issued})`],
          ['bgs_received', `BGs Received (${tabCounts.bgs_received})`],
          ['closed', `Closed (${tabCounts.closed})`],
          ['deals', `Linked Deals (${tabCounts.deals})`],
        ] as const).map(([k, lbl]) => (
          <button key={k} type="button" className={`subtab ${subTab === k ? 'active' : ''}`} onClick={() => switchTab(k)}>{lbl}</button>
        ))}
      </div>

      {/* #1 + #2 Unified sleek search & filter toolbar shown on ALL tabs */}
      <div
        className="card"
        style={{
          padding: '0.6rem 0.8rem',
          marginBottom: '0.9rem',
          display: 'flex',
          gap: '0.65rem',
          flexWrap: 'wrap',
          alignItems: 'center',
        }}
      >
        <div style={{ position: 'relative', flex: '1 1 260px', maxWidth: 380 }}>
          <Search
            size={15}
            style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--m-subtle)', pointerEvents: 'none' }}
          />
          <input
            className="m-input"
            style={{ width: '100%', paddingLeft: 32, paddingRight: q ? 30 : 12 }}
            placeholder="Search bank ref, deal no, counterparty…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {q && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => setQ('')}
              style={{
                position: 'absolute',
                right: 6,
                top: '50%',
                transform: 'translateY(-50%)',
                border: 'none',
                background: 'none',
                cursor: 'pointer',
                color: 'var(--m-muted)',
                padding: 2,
                display: 'flex',
              }}
            >
              <Close size={14} />
            </button>
          )}
        </div>

        <select className="m-select" style={{ width: 140 }} value={bank} onChange={(e) => setBank(e.target.value)} aria-label="Filter by bank">
          <option value="ALL">All banks</option>
          {availableBanks.map((b) => <option key={b} value={b}>{b}</option>)}
        </select>

        {subTab !== 'closed' && (
          <select
            className="m-select"
            style={{ width: 190 }}
            value={statusParam}
            onChange={(e) => setSp(e.target.value ? { tab: subTab, status: e.target.value } : { tab: subTab })}
            aria-label="Filter by status"
          >
            <option value="">All statuses</option>
            <option value="REQUESTED">Requested</option>
            <option value="IN_APPROVAL">In approval</option>
            <option value="APPROVED_CREATE_IN_SAP">Approved - create in SAP</option>
            <option value="IMPORTED_CHECKING">Imported - checking</option>
            <option value="ISSUED_AWAITING_ADVICE">Issued - awaiting advice</option>
            <option value="ACTIVE">Active</option>
            <option value="AMENDED">Amended</option>
            <option value="EXTENDED">Extended</option>
            <option value="REDUCED">Reduced</option>
            <option value="UTILISED">Utilised</option>
            <option value="INVOKED">Invoked</option>
            <option value="RELEASED">Released</option>
            <option value="EXPIRED">Expired</option>
            <option value="ON_HOLD">On hold</option>
          </select>
        )}

        {hasFilters && (
          <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={clearAllFilters}>
            <Close size={13} /> Clear
          </button>
        )}

        <span
          className="mono"
          style={{
            marginLeft: 'auto',
            fontSize: 11.5,
            color: 'var(--m-muted)',
            background: 'var(--m-surface-muted)',
            padding: '0.2rem 0.6rem',
            borderRadius: 999,
          }}
        >
          {rows.length} of {baseRows.length}
        </span>
      </div>

      <div className="card" style={{ padding: '0.5rem 0.75rem' }}>
        <div className="m-table-wrap">
          <table className="m-table">
            <thead>
              <tr>
                <th style={{ whiteSpace: 'nowrap' }}>{subTab === 'lcs' ? 'LC No.' : subTab === 'deals' || subTab === 'closed' ? 'Ref No.' : 'BG No.'}</th>
                <th>{subTab === 'lcs' || subTab === 'bgs_received' ? 'Supplier' : subTab === 'bgs_issued' ? 'Beneficiary' : 'Party'}</th>
                <th style={{ textAlign: 'right' }}>Amount</th>
                <th>{subTab === 'lcs' ? 'Expiry' : 'Valid until'}</th>
                <th>Status</th>
                <th>Next step</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                Array.from({ length: 6 }, (_, idx) => (
                  <tr key={`skel-${idx}`}>
                    <td colSpan={6} style={{ padding: '0.65rem 0.5rem' }}>
                      <div className="skel" style={{ height: 20, width: '100%' }} />
                    </td>
                  </tr>
                ))
              ) : rows.length === 0 ? (
                <tr><td colSpan={6} style={{ textAlign: 'center', padding: '2rem', color: 'var(--m-muted)' }}>No deals match the current filter.</td></tr>
              ) : rows.map((r) => (
                <tr key={r.id} className="clickable" onClick={() => onInspect(r)}>
                  <td>
                    <div className="mono" style={{ fontSize: 12.5, fontWeight: 500 }}>
                      {(() => {
                        const ref = String(r.bank_ref_no || '').trim();
                        if (ref && !ref.startsWith('SC-')) return ref;
                        const num = String(r.deal_no || r.id || '').replace(/\D/g, '').padStart(4, '0').slice(-4);
                        return `REQ-2027-${num}`;
                      })()}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--m-subtle)' }}>
                      {[r.bank_short, r.bg_type || r.business].filter(Boolean).join(' · ')}
                    </div>
                  </td>
                  <td>{r.counterparty_name}</td>
                  <td className="num" title={formatInrExact(r.amount_inr)}><strong>{formatInrShort(r.amount_inr)}</strong></td>
                  <td className="mono" style={{ fontSize: 12 }}>
                    <div>{formatDate(subTab === 'lcs' && r.maturity_date ? r.maturity_date : r.end_date)}</div>
                    {subTab !== 'lcs' && r.claim_expiry_date && (
                      <div style={{ fontSize: 10.5, color: 'var(--m-subtle)' }}>Claim: {formatDate(r.claim_expiry_date)}</div>
                    )}
                  </td>
                  <td>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <StatusPill status={r.status} />
                      {r.attention_flag && (
                        <span
                          title={`${r.attention_flag}${r.deal_no ? ` · ${r.deal_no}` : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onInspect(r);
                          }}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            width: 17,
                            height: 17,
                            borderRadius: '50%',
                            fontSize: 10.5,
                            fontWeight: 700,
                            background: 'rgba(245,158,11,0.16)',
                            color: '#92400e',
                            cursor: 'help',
                          }}
                        >
                          i
                        </span>
                      )}
                    </div>
                  </td>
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
