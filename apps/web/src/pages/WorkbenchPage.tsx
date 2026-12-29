import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Add, ArrowRight, Checkmark, Copy, Email, Warning } from '@carbon/icons-react';
import { apiFetch } from '../api/client';
import { SessionUser } from '../components/AuthView';
import { BankBadge } from '../components/BankBadge';
import { formatInrShort } from '../utils/format';

type TabKey = 'tasks' | 'blockers' | 'request' | 'approvals';

export const WorkbenchPage: React.FC<{
  user: SessionUser;
  onToast?: (msg: string) => void;
  initialTab?: TabKey;
  embedded?: boolean;
}> = ({ user, onToast, initialTab = 'tasks', embedded = false }) => {
  const navigate = useNavigate();
  const [tab, setTab] = useState<TabKey>(initialTab);
  useEffect(() => { setTab(initialTab); }, [initialTab]);
  const [rows, setRows] = useState<any[]>([]);
  const [blockers, setBlockers] = useState<any[]>([]);
  const [proposals, setProposals] = useState<any[]>([]);
  const [filter, setFilter] = useState<'ALL' | 'OVERDUE' | 'OPEN'>('ALL');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [chaseDraft, setChaseDraft] = useState<{ blockerId: string; dealNo: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Request LC / BG form
  const [reqKind, setReqKind] = useState<'IMPORT_LC' | 'ISSUED_BG' | 'RECEIVED_BG'>('ISSUED_BG');
  const [reqBank, setReqBank] = useState('HDFC');
  const [reqParty, setReqParty] = useState('');
  const [reqAmt, setReqAmt] = useState('');
  const [reqEnd, setReqEnd] = useState('');
  const [reqClaim, setReqClaim] = useState('');
  const [reqPo, setReqPo] = useState('');
  const [precheckResult, setPrecheckResult] = useState<any>(null);
  const [propGate, setPropGate] = useState('CREATION');
  const [propSummary, setPropSummary] = useState('');

  const createProposal = async () => {
    if (!propSummary.trim()) return;
    setBusy(true);
    try {
      await apiFetch('/agents/proposals', user.email, {
        method: 'POST',
        body: JSON.stringify({ agent: propGate, summary: propSummary.trim(), confidence: 1.0 }),
      });
      setPropSummary('');
      notify('ok', 'Approval proposal submitted.');
      loadAll();
    } catch (e: unknown) {
      notify('err', e instanceof Error ? e.message : 'Failed to create proposal');
    } finally {
      setBusy(false);
    }
  };

  const notify = (kind: 'ok' | 'err', text: string) => {
    setMsg({ kind, text });
    if (onToast) onToast(text);
  };

  const loadAll = () => {
    apiFetch('/tasks', user.email).then((d) => setRows(d.rows || [])).catch(() => {});
    apiFetch('/blockers', user.email).then((d) => setBlockers(d.rows || [])).catch(() => {});
    apiFetch('/agents/proposals', user.email).then((d) => setProposals(d.rows || [])).catch(() => {});
  };

  useEffect(() => { loadAll(); }, [user.email]);

  const openBlockers = blockers.filter((b) => b.status === 'OPEN');
  const pendingApprovals = proposals.filter((p) => p.status === 'PENDING');
  const shown = filter === 'ALL' ? rows : rows.filter((r) => r.state === filter);

  const resolveBlocker = async (id: string, fixType: string, note: string) => {
    setBusy(true);
    try {
      await apiFetch(`/blockers/${encodeURIComponent(id)}/resolve`, user.email, {
        method: 'POST',
        body: JSON.stringify({ fix_type: fixType, note }),
      });
      notify('ok', `Blocker updated (${fixType}).`);
      setChaseDraft(null);
      loadAll();
    } catch (e: unknown) {
      notify('err', e instanceof Error ? e.message : 'Failed to resolve blocker');
    } finally {
      setBusy(false);
    }
  };

  const openChaseDraft = async (blocker: any) => {
    setBusy(true);
    try {
      const res = await apiFetch('/agents/closure-chase', user.email, {
        method: 'POST',
        body: JSON.stringify({ deal_no: blocker.deal_no }),
      });
      setChaseDraft({ blockerId: String(blocker.id), dealNo: blocker.deal_no, text: res.draft || 'Draft ready.' });
    } catch (e: unknown) {
      notify('err', e instanceof Error ? e.message : 'Could not draft chase letter');
    } finally {
      setBusy(false);
    }
  };

  const runPrecheck = async () => {
    setBusy(true);
    setPrecheckResult(null);
    try {
      const res = await apiFetch('/requests/precheck', user.email, {
        method: 'POST',
        body: JSON.stringify({
          kind: reqKind === 'RECEIVED_BG' ? 'ISSUED_BG' : reqKind,
          bank: reqBank,
          counterparty: reqParty,
          amount_inr: Number(reqAmt || 0),
          end_date: reqEnd || undefined,
          claim_expiry_date: reqClaim || undefined,
        }),
      });
      setPrecheckResult(res);
    } catch (e: unknown) {
      notify('err', e instanceof Error ? e.message : 'Pre-check failed');
    } finally {
      setBusy(false);
    }
  };

  const saveDraftRequest = async () => {
    setBusy(true);
    try {
      const res = await apiFetch('/requests/draft', user.email, {
        method: 'POST',
        body: JSON.stringify({
          kind: reqKind,
          bank: reqBank,
          counterparty: reqParty,
          amount_inr: Number(reqAmt || 0),
          end_date: reqEnd || undefined,
          claim_expiry_date: reqClaim || undefined,
          po_ref: reqPo || undefined,
        }),
      });
      notify('ok', `Draft saved: ${res.deal?.deal_no || res.deal_no}`);
      setReqParty('');
      setReqAmt('');
      setReqPo('');
      setPrecheckResult(null);
      loadAll();
    } catch (e: unknown) {
      notify('err', e instanceof Error ? e.message : 'Could not save draft');
    } finally {
      setBusy(false);
    }
  };

  const handleApproval = async (id: string, action: 'approve' | 'reject') => {
    setBusy(true);
    try {
      await apiFetch(`/agents/proposals/${encodeURIComponent(id)}/${action}`, user.email, {
        method: 'POST',
        body: JSON.stringify({ note: action === 'approve' ? 'Approved via Action Queue' : 'Returned via Action Queue' }),
      });
      notify('ok', action === 'approve' ? 'Approved.' : 'Returned for changes.');
      loadAll();
    } catch (e: unknown) {
      notify('err', e instanceof Error ? e.message : 'Approval action failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      {!embedded && (
        <div className="page-head">
          <div>
            <h1 className="page-h1">Action Queue</h1>
            <p className="page-sub">
              {rows.length} tasks · {openBlockers.length} open blockers · {pendingApprovals.length} pending approvals
            </p>
          </div>
          <button type="button" className="m-btn m-btn-primary m-btn-sm" onClick={() => setTab('request')}>
            <Add size={14} /> Request LC / BG
          </button>
        </div>
      )}

      {msg && (
        <div
          className={msg.kind === 'err' ? 'm-error' : undefined}
          style={msg.kind === 'ok'
            ? { marginBottom: '0.85rem', padding: '0.65rem 0.9rem', borderRadius: 10, background: 'var(--m-emerald-soft)', color: '#047857', fontSize: 13 }
            : { marginBottom: '0.85rem' }}
        >
          {msg.text}
        </div>
      )}

      <div className="subtabs">
        <button type="button" className={`subtab ${tab === 'tasks' ? 'active' : ''}`} onClick={() => setTab('tasks')}>
          My Tasks ({rows.length})
        </button>
        <button type="button" className={`subtab ${tab === 'blockers' ? 'active' : ''}`} onClick={() => setTab('blockers')}>
          Blockers ({openBlockers.length})
        </button>
        <button type="button" className={`subtab ${tab === 'approvals' ? 'active' : ''}`} onClick={() => setTab('approvals')}>
          Approvals ({pendingApprovals.length})
        </button>
        <button type="button" className={`subtab ${tab === 'request' ? 'active' : ''}`} onClick={() => setTab('request')}>
          Request LC / BG
        </button>
      </div>

      {tab === 'tasks' && (
        <>
          <div className="chips">
            {(['ALL', 'OVERDUE', 'OPEN'] as const).map((k) => (
              <button key={k} type="button" className={`chip ${filter === k ? 'active' : ''}`} onClick={() => setFilter(k)}>
                {k === 'ALL' ? 'All' : k === 'OVERDUE' ? 'Overdue' : 'Open'} ({k === 'ALL' ? rows.length : rows.filter((r) => r.state === k).length})
              </button>
            ))}
          </div>
          <div className="card" style={{ padding: '0.5rem 0.75rem' }}>
            <div className="m-table-wrap">
              <table className="m-table">
                <thead>
                  <tr><th>Deal</th><th>Bank</th><th>Type</th><th>Action Needed</th><th>Waiting On</th><th>State</th><th /></tr>
                </thead>
                <tbody>
                  {shown.length === 0 ? (
                    <tr><td colSpan={7} style={{ textAlign: 'center', color: 'var(--m-muted)', padding: '1.5rem' }}>No tasks match the filter.</td></tr>
                  ) : shown.slice(0, 100).map((t) => (
                    <tr key={t.id} className="clickable" onClick={() => navigate(`/cases/${t.instrument_id}`)}>
                      <td className="mono">{t.deal_no}</td>
                      <td><BankBadge code={t.bank_short} /></td>
                      <td style={{ fontSize: 12 }}>{String(t.kind || '').replace(/_/g, ' ')}</td>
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
        </>
      )}

      {tab === 'blockers' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
          <div className="card" style={{ padding: '0.5rem 0.75rem' }}>
            <div className="m-table-wrap">
              <table className="m-table">
                <thead>
                  <tr><th>Deal</th><th>Severity</th><th>What is blocking</th><th>Actions</th></tr>
                </thead>
                <tbody>
                  {openBlockers.length === 0 ? (
                    <tr><td colSpan={4} style={{ textAlign: 'center', color: 'var(--m-muted)', padding: '1.5rem' }}>No open blockers right now.</td></tr>
                  ) : openBlockers.map((b) => (
                    <tr key={b.id}>
                      <td className="mono">
                        <button type="button" className="m-btn m-btn-ghost m-btn-sm" style={{ padding: 0 }} onClick={() => navigate(`/cases/${b.deal_no}`)}>
                          {b.deal_no}
                        </button>
                      </td>
                      <td>
                        <span className="pill" style={{ background: b.severity === 'CRITICAL' ? 'var(--m-rose-soft)' : 'var(--m-amber-soft, #fef3c7)', color: b.severity === 'CRITICAL' ? 'var(--m-rose)' : '#b45309' }}>
                          {b.severity || 'HIGH'}
                        </span>
                      </td>
                      <td style={{ fontSize: 13 }}>{b.why}</td>
                      <td>
                        <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                          <button type="button" className="m-btn m-btn-soft m-btn-sm" disabled={busy} onClick={() => openChaseDraft(b)}>
                            <Email size={13} /> Draft chase
                          </button>
                          <button type="button" className="m-btn m-btn-ghost m-btn-sm" disabled={busy} onClick={() => resolveBlocker(b.id, 'CONFIRM', 'Confirmed by reviewer')}>
                            <Checkmark size={13} /> Confirm
                          </button>
                          <button type="button" className="m-btn m-btn-ghost m-btn-sm" disabled={busy} onClick={() => resolveBlocker(b.id, 'FLAG_SAP', 'Flagged for SAP correction')}>
                            <Warning size={13} /> Flag SAP
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {chaseDraft && (
            <div className="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <h3 className="card-title" style={{ margin: 0 }}>Draft Chase Letter · {chaseDraft.dealNo}</h3>
                <span className="pill" style={{ background: 'var(--m-surface-muted)', fontSize: 11 }}>Draft only · Never auto-sent</span>
              </div>
              <textarea
                className="m-textarea"
                rows={7}
                value={chaseDraft.text}
                onChange={(e) => setChaseDraft({ ...chaseDraft, text: e.target.value })}
              />
              <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.75rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="m-btn m-btn-soft m-btn-sm"
                  onClick={() => { navigator.clipboard?.writeText(chaseDraft.text); notify('ok', 'Draft copied to clipboard.'); }}
                >
                  <Copy size={13} /> Copy text
                </button>
                <button
                  type="button"
                  className="m-btn m-btn-primary m-btn-sm"
                  disabled={busy}
                  onClick={() => resolveBlocker(chaseDraft.blockerId, 'CHASE', 'Chase letter drafted & marked sent by user')}
                >
                  <Checkmark size={13} /> Mark sent by me
                </button>
                <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => setChaseDraft(null)}>
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'approvals' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
          <div className="card" style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', alignItems: 'center', padding: '0.8rem 1rem' }}>
            <select className="m-select" style={{ width: 200 }} value={propGate} onChange={(e) => setPropGate(e.target.value)}>
              <option value="CREATION">Gate 1: Creation</option>
              <option value="AMENDMENT">Gate 2: Increase / Extension</option>
              <option value="WAIVER">Gate 3: Discrepancy Waiver</option>
              <option value="INVOCATION">Gate 4: Invocation</option>
              <option value="CLOSURE_NO_ORIGINAL">Gate 5: Closure w/o Original</option>
            </select>
            <input className="m-input" style={{ flex: 1, minWidth: 200 }} placeholder="Proposal summary (deal ref, amount, reason)…" value={propSummary} onChange={(e) => setPropSummary(e.target.value)} />
            <button type="button" className="m-btn m-btn-primary m-btn-sm" disabled={busy || !propSummary.trim()} onClick={createProposal}>
              Submit for Approval
            </button>
          </div>
          <div className="card" style={{ padding: '0.5rem 0.75rem' }}>
          <div className="m-table-wrap">
            <table className="m-table">
              <thead>
                <tr><th>Gate / Source</th><th>Summary</th><th>Confidence</th><th>Status</th><th>Decision</th></tr>
              </thead>
              <tbody>
                {proposals.length === 0 ? (
                  <tr><td colSpan={5} style={{ textAlign: 'center', color: 'var(--m-muted)', padding: '1.5rem' }}>No pending approvals right now.</td></tr>
                ) : proposals.map((p) => (
                  <tr key={p.id}>
                    <td className="mono">{p.agent || 'APPROVAL'}</td>
                    <td>{p.summary}</td>
                    <td className="mono">{p.confidence != null ? `${Math.round(p.confidence * 100)}%` : '—'}</td>
                    <td><span className="pill" style={{ background: 'var(--m-surface-muted)' }}>{p.status}</span></td>
                    <td>
                      {p.status === 'PENDING' ? (
                        <div style={{ display: 'flex', gap: '0.35rem' }}>
                          <button type="button" className="m-btn m-btn-primary m-btn-sm" disabled={busy} onClick={() => handleApproval(p.id, 'approve')}>Approve</button>
                          <button type="button" className="m-btn m-btn-ghost m-btn-sm" disabled={busy} onClick={() => handleApproval(p.id, 'reject')}>Return</button>
                        </div>
                      ) : (
                        <span style={{ fontSize: 12, color: 'var(--m-muted)' }}>{p.reviewed_by || 'Reviewed'}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        </div>
      )}

      {tab === 'request' && (
        <div className="grid-2-wide">
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            <h3 className="card-title" style={{ margin: 0 }}>New LC / BG Request</h3>
            <p className="card-sub" style={{ margin: 0 }}>Runs pre-checks (limits, dates, legal name) and saves a draft application. Zero write-back to SAP.</p>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
              <div>
                <label className="m-label">Type</label>
                <select className="m-select" value={reqKind} onChange={(e) => setReqKind(e.target.value as any)}>
                  <option value="ISSUED_BG">Issued BG</option>
                  <option value="IMPORT_LC">Import LC</option>
                  <option value="RECEIVED_BG">Received BG (manual)</option>
                </select>
              </div>
              <div>
                <label className="m-label">Bank</label>
                <select className="m-select" value={reqBank} onChange={(e) => setReqBank(e.target.value)}>
                  {['HDFC', 'SBI', 'ICICI', 'AXIS', 'KOTAK'].map((b) => <option key={b}>{b}</option>)}
                </select>
              </div>
            </div>
            <div>
              <label className="m-label">Exact Legal Counterparty Name</label>
              <input className="m-input" placeholder="e.g. Public Works Department, Division 4" value={reqParty} onChange={(e) => setReqParty(e.target.value)} />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
              <div>
                <label className="m-label">Amount (INR)</label>
                <input className="m-input mono" type="number" placeholder="e.g. 5000000" value={reqAmt} onChange={(e) => setReqAmt(e.target.value)} />
              </div>
              <div>
                <label className="m-label">PO / Contract Ref (optional)</label>
                <input className="m-input mono" placeholder="e.g. PO-45000123" value={reqPo} onChange={(e) => setReqPo(e.target.value)} />
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
              <div>
                <label className="m-label">Validity / Expiry Date</label>
                <input className="m-input mono" type="date" value={reqEnd} onChange={(e) => setReqEnd(e.target.value)} />
              </div>
              {reqKind !== 'IMPORT_LC' && (
                <div>
                  <label className="m-label">Claim Expiry Date</label>
                  <input className="m-input mono" type="date" value={reqClaim} onChange={(e) => setReqClaim(e.target.value)} />
                </div>
              )}
            </div>
            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.35rem' }}>
              <button type="button" className="m-btn m-btn-soft" disabled={busy} onClick={runPrecheck}>
                Run Pre-Check
              </button>
              <button type="button" className="m-btn m-btn-primary" disabled={busy || !reqParty || !reqAmt} onClick={saveDraftRequest}>
                Save Draft Application
              </button>
            </div>
          </div>

          <div className="card">
            <h3 className="card-title" style={{ marginTop: 0 }}>Pre-Check Result &amp; SAP Steps</h3>
            {!precheckResult ? (
              <p className="card-sub">Fill in the form and click <strong>Run Pre-Check</strong> to validate before saving a draft.</p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                <span className="pill" style={{ alignSelf: 'flex-start', background: precheckResult.ok ? 'var(--m-emerald-soft)' : 'var(--m-rose-soft)', color: precheckResult.ok ? '#047857' : 'var(--m-rose)' }}>
                  {precheckResult.ok ? 'READY TO SUBMIT' : `${precheckResult.issues?.length || 0} ISSUE(S) FOUND`}
                </span>
                {reqAmt && <div className="card-sub" style={{ margin: 0 }}>Requested value: <strong>{formatInrShort(Number(reqAmt))}</strong></div>}
                {(precheckResult.issues || []).length > 0 && (
                  <ul style={{ margin: 0, paddingLeft: '1.15rem', color: 'var(--m-rose)', fontSize: 13 }}>
                    {precheckResult.issues.map((iss: string, i: number) => <li key={i}>{iss}</li>)}
                  </ul>
                )}
                {(precheckResult.sap_instructions || []).length > 0 && (
                  <div style={{ background: 'var(--m-surface-muted)', borderRadius: 10, padding: '0.75rem 0.9rem', fontSize: 12.5 }}>
                    <div style={{ fontWeight: 600, marginBottom: 4 }}>SAP Entry Steps (manual in S21)</div>
                    {precheckResult.sap_instructions.map((st: string, i: number) => (
                      <div key={i} style={{ marginTop: 3, color: 'var(--m-muted)' }}>{st}</div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
