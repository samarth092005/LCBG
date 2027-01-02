import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Close, Upload } from '@carbon/icons-react';
import { apiFetch } from '../api/client';
import { SessionUser } from '../components/AuthView';
import { ImportDataModal } from '../components/ImportDataModal';
import { formatDate, formatInrShort } from '../utils/format';

const BREAK_LABELS: Record<string, string> = {
  BANK_NOT_SAP: 'In bank, missing in SAP',
  SAP_NOT_BANK: 'In SAP, missing in bank',
  TERMS_DIFFER: 'Terms mismatch',
  AMOUNT_DIFFER: 'Amount mismatch',
  EXPIRY_DIFFER: 'Expiry date mismatch',
  COMMISSION_OVER: 'Commission overcharged',
  COMMISSION_UNDER: 'Commission undercharged',
  MARGIN_DIFF: 'Margin difference',
  DUPLICATE_DEBIT: 'Duplicate bank debit',
  UNPOSTED_FLOW: 'Unposted SAP flow',
  FLOW_NOT_POSTED: 'SAP flow not posted to FI',
  CHARGE_AFTER_CANCEL: 'Charge billed after cancellation',
  BENEFICIARY_MISMATCH: 'Beneficiary mismatch',
};

function labelBreak(type?: string): string {
  if (!type) return 'Difference';
  return BREAK_LABELS[type] || type.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export const ReconcilePage: React.FC<{ user: SessionUser; onToast: (msg: string) => void }> = ({ user, onToast }) => {
  const navigate = useNavigate();
  // One-user model: the Treasury user runs reconcile, accepts breaks (with a reason) and signs off.
  const isApprover = user.role !== 'VIEWER';
  const [sub, setSub] = useState<'tieout' | 'breaks' | 'money' | 'statements' | 'signoff'>('breaks');
  const [rows, setRows] = useState<any[]>([]);
  const [moneyBreaks, setMoneyBreaks] = useState<any[]>([]);
  const [tieouts, setTieouts] = useState<any[]>([]);
  const [signoffs, setSignoffs] = useState<any[]>([]);
  const [statements, setStatements] = useState<any[]>([]);
  const [selectedId, setSelectedId] = useState<string | number | null>(null);
  const [note, setNote] = useState('');
  const [aiDraft, setAiDraft] = useState<{ breakId: string | number; text: string; sources: string[] } | null>(null);
  const [period, setPeriod] = useState(() => new Date().toISOString().slice(0, 7));
  const [statusMsg, setStatusMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [bankFilter, setBankFilter] = useState('');
  const [stateFilter, setStateFilter] = useState('');
  const [q, setQ] = useState('');
  const [importOpen, setImportOpen] = useState(false);

  const load = () => {
    apiFetch('/recon/breaks', user.email).then((d) => { setRows(d.rows || []); if (d.asOf) setPeriod(String(d.asOf).slice(0, 7)); }).catch(() => {});
    apiFetch('/recon/money-breaks', user.email).then((d) => setMoneyBreaks(d.rows || [])).catch(() => {});
    apiFetch('/recon/tieout', user.email).then((d) => setTieouts(d.rows || [])).catch(() => {});
    apiFetch('/recon/signoffs', user.email).then((d) => setSignoffs(d.rows || [])).catch(() => {});
    apiFetch('/recon/statements', user.email).then((d) => setStatements(d.rows || [])).catch(() => {});
  };
  useEffect(() => { load(); }, [user.email]);

  const banks = useMemo(
    () => [...new Set(rows.map((r) => String(r.bank || '')).filter(Boolean))].sort(),
    [rows],
  );

  const filteredRows = useMemo(() => {
    return rows.filter((r) => {
      if (bankFilter && r.bank !== bankFilter) return false;
      if (stateFilter && r.status !== stateFilter) return false;
      if (q.trim()) {
        const ql = q.trim().toLowerCase();
        const hay = `${r.check_id || ''} ${r.break_type || ''} ${labelBreak(r.break_type)} ${r.bank || ''} ${r.deal_no || ''}`.toLowerCase();
        if (!hay.includes(ql)) return false;
      }
      return true;
    });
  }, [rows, bankFilter, stateFilter, q]);

  const selected = useMemo(
    () => rows.find((r) => r.id === selectedId) || null,
    [rows, selectedId],
  );

  const openBreakCount = rows.filter((r) => r.status === 'OPEN' || r.status === 'IN_PROGRESS').length;

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-h1">SAP vs Bank Check</h1>
          <p className="page-sub">Month-end match of SAP TRM, FI books and bank statements</p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
          <input className="m-input mono" style={{ width: 110 }} value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="Sign-off period" />
          <button
            type="button"
            className="m-btn m-btn-soft"
            disabled={!isApprover}
            title={!isApprover ? 'Vikram Mehta required to run reconciliation' : undefined}
            onClick={() => apiFetch('/recon/run', user.email, { method: 'POST', body: JSON.stringify({}) })
              .then((res) => { setStatusMsg({ kind: 'ok', text: res?.message || 'Reconciliation finished.' }); onToast('Reconciliation complete.'); load(); })
              .catch((e) => setStatusMsg({ kind: 'err', text: e.message }))}
          >
            Run reconcile
          </button>
          <button
            type="button"
            className="m-btn m-btn-ghost"
            onClick={async () => {
              try {
                const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:3000/api/v1';
                const hdrs: Record<string, string> = { 'X-Dev-User': user.email };
                const tok = localStorage.getItem('lcbg_token');
                if (tok) hdrs['Authorization'] = `Bearer ${tok}`;
                const res = await fetch(`${API_BASE}/recon/signoff-certificate?period=${encodeURIComponent(period)}`, { headers: hdrs });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const blob = await res.blob();
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `signoff-certificate-${period}.pdf`;
                a.click();
                URL.revokeObjectURL(url);
                onToast(`Certificate downloaded for ${period}.`);
              } catch (e: any) {
                setStatusMsg({ kind: 'err', text: e?.message || 'Certificate download failed' });
              }
            }}
          >
            Certificate (PDF)
          </button>
          <button
            type="button"
            className="m-btn m-btn-primary"
            disabled={!isApprover || openBreakCount > 0}
            title={
              !isApprover
                ? 'Vikram Mehta approval required to sign off a period'
                : openBreakCount > 0
                  ? `Cannot sign off while ${openBreakCount} open break(s) remain`
                  : undefined
            }
            onClick={() => apiFetch('/recon/signoffs', user.email, { method: 'POST', body: JSON.stringify({ period }) })
              .then(() => { setStatusMsg({ kind: 'ok', text: `Period ${period} signed off.` }); onToast(`Period ${period} signed off.`); load(); })
              .catch((e) => setStatusMsg({ kind: 'err', text: e.message }))}
          >
            Sign off {period}
          </button>
        </div>
      </div>

      {statusMsg && (
        <div
          className={statusMsg.kind === 'err' ? 'm-error' : undefined}
          style={statusMsg.kind === 'ok'
            ? { marginBottom: '1rem', padding: '0.65rem 0.9rem', borderRadius: 10, background: 'var(--m-emerald-soft)', color: '#047857', fontSize: 13 }
            : { marginBottom: '1rem' }}
        >
          {statusMsg.text}
        </div>
      )}

      <div className="subtabs">
        <button type="button" className={`subtab ${sub === 'breaks' ? 'active' : ''}`} onClick={() => setSub('breaks')}>Differences ({openBreakCount})</button>
        <button type="button" className={`subtab ${sub === 'tieout' ? 'active' : ''}`} onClick={() => setSub('tieout')}>By bank ({tieouts.length})</button>
        <button type="button" className={`subtab ${sub === 'statements' ? 'active' : ''}`} onClick={() => setSub('statements')}>Statements ({statements.length})</button>
        <button type="button" className={`subtab ${sub === 'signoff' ? 'active' : ''}`} onClick={() => setSub('signoff')}>Sign-off ({signoffs.length})</button>
      </div>

      {sub === 'money' && (
        <div className="card" style={{ padding: '0.5rem 0.75rem' }}>
          <div className="m-table-wrap">
            <table className="m-table">
              <thead><tr><th>Code</th><th>Severity</th><th>Deal</th><th>Issue</th><th>Owner</th><th style={{ textAlign: 'right' }}>Diff</th><th>Suggested Action</th></tr></thead>
              <tbody>
                {moneyBreaks.length === 0 ? (
                  <tr><td colSpan={7} style={{ textAlign: 'center', color: 'var(--m-subtle)', padding: '1.5rem' }}>No money-chain breaks found.</td></tr>
                ) : moneyBreaks.map((mb, idx) => (
                  <tr key={`${mb.code}-${idx}`} className={mb.deal_no ? 'clickable' : undefined} onClick={() => mb.deal_no && navigate(`/cases/${mb.deal_no}`)}>
                    <td className="mono" style={{ fontWeight: 700 }}>{mb.code}</td>
                    <td>
                      <span className="pill" style={{ background: mb.severity === 'CRITICAL' ? 'var(--m-rose-soft)' : mb.severity === 'HIGH' ? 'var(--m-amber-soft, #fef3c7)' : 'var(--m-accent-soft)', color: mb.severity === 'CRITICAL' ? 'var(--m-rose)' : mb.severity === 'HIGH' ? '#b45309' : 'var(--m-accent)' }}>
                        {mb.severity}
                      </span>
                    </td>
                    <td className="mono" style={{ fontSize: 11.5 }}>{mb.deal_no}</td>
                    <td style={{ fontWeight: 500 }}>{mb.title}<div style={{ fontSize: 11, color: 'var(--m-muted)', fontWeight: 400 }}>{mb.detail}</div></td>
                    <td style={{ fontSize: 12 }}>{mb.owner}</td>
                    <td className="num">{Math.abs(Number(mb.diff_inr || 0)) === 0 ? "—" : formatInrShort(mb.diff_inr)}</td>
                    <td style={{ fontSize: 11.5, color: 'var(--m-muted)' }}>{mb.suggested_action}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {sub === 'tieout' && (() => {
        const totInst = tieouts.reduce((s, t) => s + Number(t.instrument_count || 0), 0);
        const totTrm = tieouts.reduce((s, t) => s + Number(t.trm_total_inr || 0), 0);
        const totFi = tieouts.reduce((s, t) => s + Number(t.fi_total_inr || 0), 0);
        const totBank = tieouts.reduce((s, t) => s + Number(t.bank_total_inr || 0), 0);
        const totTrmFi = totTrm - totFi;
        const totTrmBank = totTrm - totBank;
        return (
          <div className="card" style={{ padding: '0.5rem 0.75rem' }}>
            <div className="m-table-wrap">
              <table className="m-table">
                <thead>
                  <tr>
                    <th>Bank</th>
                    <th>Instruments</th>
                    <th style={{ textAlign: 'right' }}>TRM Total</th>
                    <th style={{ textAlign: 'right' }}>FI Total</th>
                    <th style={{ textAlign: 'right' }}>Bank Total</th>
                    <th style={{ textAlign: 'right' }}>TRM−FI</th>
                    <th style={{ textAlign: 'right' }}>TRM−Bank</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {tieouts.map((t, idx) => {
                    const trmFiDiff = Number(t.trm_total_inr || 0) - Number(t.fi_total_inr || 0);
                    const trmBankDiff = Number(t.trm_total_inr || 0) - Number(t.bank_total_inr || 0);
                    return (
                      <tr
                        key={idx}
                        className="clickable"
                        title={`View ${t.bank_short} differences`}
                        onClick={() => {
                          setBankFilter(String(t.bank_short || ''));
                          setSub('breaks');
                        }}
                      >
                        <td style={{ fontWeight: 600 }}>{t.bank_short}</td>
                        <td>
                          <button
                            type="button"
                            className="m-btn m-btn-ghost m-btn-sm mono"
                            style={{ padding: '1px 6px', fontSize: 12 }}
                            title={`Open ${t.bank_short} deals in LC & BG Register`}
                            onClick={(e) => {
                              e.stopPropagation();
                              navigate(`/register?bank=${t.bank_short}`);
                            }}
                          >
                            {t.instrument_count}
                          </button>
                        </td>
                        <td className="num">{formatInrShort(t.trm_total_inr)}</td>
                        <td className="num">{formatInrShort(t.fi_total_inr)}</td>
                        <td className="num">{formatInrShort(t.bank_total_inr)}</td>
                        <td className="num" style={{ color: Math.abs(trmFiDiff) > 1 ? '#b45309' : 'var(--m-muted)' }}>
                          {Math.abs(trmFiDiff) <= 1 ? '—' : formatInrShort(trmFiDiff)}
                        </td>
                        <td className="num" style={{ color: Math.abs(trmBankDiff) > 1 ? 'var(--m-rose)' : 'inherit' }}>
                          {Math.abs(trmBankDiff) <= 1 ? '—' : formatInrShort(trmBankDiff)}
                        </td>
                        <td><span className="pill" style={{ background: t.status === 'RECONCILED' ? 'var(--m-emerald-soft)' : 'var(--m-rose-soft)', color: t.status === 'RECONCILED' ? '#047857' : 'var(--m-rose)' }}>{t.status}</span></td>
                      </tr>
                    );
                  })}
                </tbody>
                {tieouts.length > 0 && (
                  <tfoot>
                    <tr style={{ fontWeight: 700, borderTop: '2px solid var(--m-border)', background: 'var(--m-surface-muted)' }}>
                      <td>Total</td>
                      <td className="mono">{totInst}</td>
                      <td className="num">{formatInrShort(totTrm)}</td>
                      <td className="num">{formatInrShort(totFi)}</td>
                      <td className="num">{formatInrShort(totBank)}</td>
                      <td className="num" style={{ color: Math.abs(totTrmFi) > 1 ? '#b45309' : 'inherit' }}>
                        {Math.abs(totTrmFi) <= 1 ? '—' : formatInrShort(totTrmFi)}
                      </td>
                      <td className="num" style={{ color: Math.abs(totTrmBank) > 1 ? 'var(--m-rose)' : 'inherit' }}>
                        {Math.abs(totTrmBank) <= 1 ? '—' : formatInrShort(totTrmBank)}
                      </td>
                      <td />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>
        );
      })()}

      {sub === 'breaks' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          <div className="card" style={{ padding: '0.75rem 0.9rem', display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              className="m-input"
              placeholder="Search check, deal, bank, or issue…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              style={{ flex: '1 1 220px', maxWidth: 320 }}
            />
            <select className="m-select" value={bankFilter} onChange={(e) => setBankFilter(e.target.value)} style={{ width: 'auto' }}>
              <option value="">All banks</option>
              {Array.from(new Set(['HDFC', 'SBI', 'ICICI', 'AXIS', 'KOTAK', ...banks])).map((b) => (
                <option key={b} value={b}>{b}</option>
              ))}
            </select>
            <select className="m-select" value={stateFilter} onChange={(e) => setStateFilter(e.target.value)} style={{ width: 'auto' }}>
              <option value="">All statuses</option>
              <option value="OPEN">Open</option>
              <option value="ACCEPTED">Accepted</option>
            </select>
          </div>

          <div className="grid-2-wide">
            <div className="card" style={{ padding: '0.5rem 0.75rem' }}>
              <div className="m-table-wrap">
                <table className="m-table">
                  <thead><tr><th>Issue</th><th>Bank</th><th style={{ textAlign: 'right' }}>Diff</th><th>Status</th></tr></thead>
                  <tbody>
                    {filteredRows.length === 0 ? (
                      <tr><td colSpan={4} style={{ textAlign: 'center', color: 'var(--m-subtle)', padding: '1.5rem' }}>No differences match your filters.</td></tr>
                    ) : filteredRows.map((r) => (
                      <tr
                        key={r.id}
                        className="clickable"
                        style={selectedId === r.id ? { background: 'var(--m-accent-soft)' } : undefined}
                        onClick={() => { setSelectedId(r.id); setAiDraft(null); setNote(''); }}
                      >
                        <td style={{ fontWeight: 500 }}>
                          {labelBreak(r.break_type)}
                          {r.deal_no && <div className="mono" style={{ fontSize: 11, color: 'var(--m-subtle)', fontWeight: 400 }}>{r.deal_no}</div>}
                        </td>
                        <td>{r.bank}</td>
                        <td className="num">{Math.abs(Number(r.diff_inr || 0)) === 0 ? "—" : formatInrShort(r.diff_inr)}</td>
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
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <h3 className="card-title" style={{ margin: 0 }}>{selected.check_id} · {labelBreak(selected.break_type)}</h3>
                    {(selected.deal_no || selected.instrument_id) && (
                      <button
                        type="button"
                        className="m-btn m-btn-ghost m-btn-sm"
                        onClick={() => navigate(`/cases/${selected.instrument_id || selected.deal_no}`)}
                      >
                        Open deal <ArrowRight size={13} />
                      </button>
                    )}
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem', margin: '1rem 0' }}>
                    <div style={{ padding: '0.9rem', borderRadius: 10, background: 'var(--m-surface-muted)' }}>
                      <div className="mono" style={{ fontSize: 10.5, color: 'var(--m-subtle)' }}>
                        {String(selected.break_type || '').includes('FLOW') ? 'SAP TRM VALUE' : 'SAP VALUE'}
                      </div>
                      <div className="mono" style={{ fontSize: 13, marginTop: 4 }}>
                        {selected.sap_value && /^\d+(\.\d+)?$/.test(String(selected.sap_value))
                          ? formatInrShort(Number(selected.sap_value))
                          : (selected.sap_value || 'Missing')}
                      </div>
                    </div>
                    <div style={{ padding: '0.9rem', borderRadius: 10, background: 'var(--m-surface-muted)' }}>
                      <div className="mono" style={{ fontSize: 10.5, color: 'var(--m-subtle)' }}>
                        {String(selected.break_type || '').includes('FLOW') ? 'SAP FI POSTING' : 'BANK VALUE'}
                      </div>
                      <div className="mono" style={{ fontSize: 13, marginTop: 4 }}>
                        {selected.bank_value && /^\d+(\.\d+)?$/.test(String(selected.bank_value))
                          ? formatInrShort(Number(selected.bank_value))
                          : (selected.bank_value || 'Missing')}
                      </div>
                    </div>
                  </div>
                  {selected.note && <div className="card-sub" style={{ marginBottom: '0.5rem' }}><strong>Last note:</strong> {selected.note}</div>}
                  {aiDraft && aiDraft.breakId === selected.id && (
                    <div
                      style={{
                        marginBottom: '0.85rem',
                        padding: '0.75rem 0.9rem',
                        borderRadius: 10,
                        borderLeft: '3px solid var(--m-accent)',
                        background: 'var(--m-accent-soft, rgba(37,99,235,0.06))',
                        fontSize: 12.5,
                        lineHeight: 1.55,
                        whiteSpace: 'pre-wrap',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                        <strong style={{ fontSize: 12 }}>AI Investigation (Draft only)</strong>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            type="button"
                            className="m-btn m-btn-soft m-btn-sm"
                            style={{ padding: '2px 8px', fontSize: 11 }}
                            onClick={() => {
                              const shortLine = aiDraft.text.split('\n').filter(Boolean).slice(0, 2).join(' ');
                              setNote(shortLine);
                            }}
                          >
                            Copy to note
                          </button>
                          <button
                            type="button"
                            className="m-btn m-btn-ghost m-btn-sm"
                            style={{ padding: '2px 6px', fontSize: 11 }}
                            onClick={() => setAiDraft(null)}
                            aria-label="Dismiss AI investigation"
                          >
                            <Close size={14} />
                          </button>
                        </div>
                      </div>
                      <div>{aiDraft.text}</div>
                    </div>
                  )}
                  <label className="m-label">Investigation note / acceptance reason</label>
                  <textarea
                    className="m-textarea"
                    rows={2}
                    placeholder="Short note or acceptance reason…"
                    value={note}
                    style={{ resize: 'none', overflowY: 'auto', minHeight: 56, maxHeight: 260, transition: 'height 0.12s ease' }}
                    ref={(el) => {
                      if (!el) return;
                      el.style.height = 'auto';
                      el.style.height = `${Math.min(el.scrollHeight, 260)}px`;
                    }}
                    onChange={(e) => {
                      setNote(e.target.value);
                      e.target.style.height = 'auto';
                      e.target.style.height = `${Math.min(e.target.scrollHeight, 260)}px`;
                    }}
                  />
                  <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.85rem', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="m-btn m-btn-soft m-btn-sm"
                      onClick={() => apiFetch(`/recon/breaks/${selected.id}/note`, user.email, { method: 'POST', body: JSON.stringify({ note: note || 'Investigating' }) })
                        .then(() => { setNote(''); setStatusMsg({ kind: 'ok', text: 'Note saved.' }); onToast('Note saved.'); load(); })
                        .catch((e) => setStatusMsg({ kind: 'err', text: e.message }))}
                    >
                      Save note
                    </button>
                    <button
                      type="button"
                      className="m-btn m-btn-ghost m-btn-sm"
                      onClick={() => apiFetch('/agents/recon-investigate', user.email, {
                        method: 'POST',
                        body: JSON.stringify({
                          break_id: selected.id,
                          check_id: selected.check_id,
                          break_type: selected.break_type,
                          deal_no: selected.deal_no,
                          bank: selected.bank,
                          sap_value: selected.sap_value,
                          bank_value: selected.bank_value,
                          diff_inr: selected.diff_inr,
                          diff_inr_fmt: Math.abs(Number(selected.diff_inr || 0)) === 0 ? '₹0 (terms mismatch)' : formatInrShort(selected.diff_inr),
                        }),
                      })
                        .then((r) => {
                          if (r.blockedByGuard) {
                            setStatusMsg({ kind: 'err', text: r.note || 'AI request blocked by data guard.' });
                            return;
                          }
                          setAiDraft({ breakId: selected.id, text: r.note || '', sources: r.sources || [] });
                          setStatusMsg({ kind: 'ok', text: 'AI investigation ready (draft only — click "Copy to note" if needed).' });
                        })
                        .catch((e) => setStatusMsg({ kind: 'err', text: e.message }))}
                    >
                      AI Investigate
                    </button>
                    <button
                      type="button"
                      className="m-btn m-btn-primary m-btn-sm"
                      disabled={!isApprover}
                      title={!isApprover ? 'Vikram Mehta required to accept breaks' : undefined}
                      onClick={() => apiFetch(`/recon/breaks/${selected.id}/accept`, user.email, { method: 'POST', body: JSON.stringify({ reason: note || 'Accepted by Approver' }) })
                        .then(() => { setNote(''); setStatusMsg({ kind: 'ok', text: 'Break accepted.' }); onToast('Break accepted.'); load(); })
                        .catch((e) => setStatusMsg({ kind: 'err', text: e.message }))}
                    >
                      Accept break
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {sub === 'signoff' && (
        <div className="card">
          <h3 className="card-title" style={{ marginBottom: '0.5rem' }}>Period Sign-off History</h3>
          <p className="card-sub" style={{ marginBottom: '1rem' }}>The period can be signed off only when zero open breaks exceed ₹1.00 L.</p>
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
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', gap: 8, flexWrap: 'wrap' }}>
            <h3 className="card-title" style={{ margin: 0 }}>Uploaded Bank Statements</h3>
            {user.role !== 'VIEWER' && (
              <button type="button" className="m-btn m-btn-primary m-btn-sm" onClick={() => setImportOpen(true)}>
                <Upload size={14} /> Upload Statement
              </button>
            )}
          </div>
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

      <ImportDataModal
        open={importOpen}
        userEmail={user.email}
        userRole={user.role}
        defaultMode="statement"
        onClose={() => setImportOpen(false)}
        onImported={() => {
          onToast('Bank statement uploaded and parsed.');
          load();
        }}
      />
    </div>
  );
};
