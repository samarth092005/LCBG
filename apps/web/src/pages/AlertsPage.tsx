import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, Checkmark, Copy, Email, Warning } from '@carbon/icons-react';
import { apiFetch } from '../api/client';
import { SessionUser } from '../components/AuthView';

type QueueTab = 'alerts' | 'blockers' | 'approvals' | 'exceptions';

const VALID_TABS: QueueTab[] = ['alerts', 'blockers', 'approvals', 'exceptions'];

const DECISION_LABELS: Record<string, string> = {
  RELEASE: 'Release / Cancel',
  EXTEND: 'Extend validity',
  NON_RENEWAL: 'Send non-renewal notice',
  PAY: 'Pay / Settle',
  HOLD: 'Hold / Escalate',
};

function decisionOptionsForRule(ruleId?: string): { value: string; label: string }[] {
  if (ruleId === 'A15') {
    return [
      { value: 'NON_RENEWAL', label: DECISION_LABELS.NON_RENEWAL },
      { value: 'EXTEND', label: 'Allow auto-renewal' },
      { value: 'HOLD', label: DECISION_LABELS.HOLD },
    ];
  }
  if (ruleId === 'A7') {
    return [
      { value: 'EXTEND', label: DECISION_LABELS.EXTEND },
      { value: 'PAY', label: DECISION_LABELS.PAY },
      { value: 'HOLD', label: DECISION_LABELS.HOLD },
    ];
  }
  if (['A1', 'A2', 'A3', 'A4', 'A5', 'A6'].includes(ruleId || '')) {
    return [
      { value: 'RELEASE', label: DECISION_LABELS.RELEASE },
      { value: 'EXTEND', label: DECISION_LABELS.EXTEND },
      { value: 'HOLD', label: DECISION_LABELS.HOLD },
    ];
  }
  return [
    { value: 'RELEASE', label: DECISION_LABELS.RELEASE },
    { value: 'EXTEND', label: DECISION_LABELS.EXTEND },
    { value: 'NON_RENEWAL', label: DECISION_LABELS.NON_RENEWAL },
    { value: 'PAY', label: DECISION_LABELS.PAY },
    { value: 'HOLD', label: DECISION_LABELS.HOLD },
  ];
}

export const AlertsPage: React.FC<{ user: SessionUser; onToast: (msg: string) => void }> = ({ user, onToast }) => {
  const navigate = useNavigate();
  const [sp, setSp] = useSearchParams();
  const urlTab = sp.get('tab') as QueueTab | null;
  const tab: QueueTab = urlTab && VALID_TABS.includes(urlTab) ? urlTab : 'alerts';
  const setTab = (next: QueueTab) => setSp(next === 'alerts' ? {} : { tab: next });

  // Data
  const [rows, setRows] = useState<any[]>([]);
  const [blockers, setBlockers] = useState<any[]>([]);
  const [proposals, setProposals] = useState<any[]>([]);
  const [exceptions, setExceptions] = useState<any[]>([]);
  const [bankRates, setBankRates] = useState<Record<string, number>>({});
  const [showManualForm, setShowManualForm] = useState(false);
  const [propDealNo, setPropDealNo] = useState('');
  const [approvalError, setApprovalError] = useState('');
  const [returnTarget, setReturnTarget] = useState<{ id: string; summary: string } | null>(null);
  const [returnNote, setReturnNote] = useState('');

  // Alert filters
  const [group, setGroup] = useState<'all' | 'overdue' | 'week' | 'decisions' | 'data'>('all');
  const [sev, setSev] = useState('ALL');
  const [scope, setScope] = useState<'ALL' | 'INSTRUMENT' | 'BANK'>('ALL');
  const [statusFilter, setStatusFilter] = useState<'OPEN' | 'ALL'>('OPEN');
  const [q, setQ] = useState('');

  // Approval filters
  const [approvalFilter, setApprovalFilter] = useState<'PENDING' | 'ALL'>('PENDING');

  // Decide modal
  const [selected, setSelected] = useState<any>(null);
  const [decision, setDecision] = useState('RELEASE');
  const [note, setNote] = useState('');
  const [extendMonths, setExtendMonths] = useState('6');
  const [createGate, setCreateGate] = useState(true);
  const [lastDecisionLink, setLastDecisionLink] = useState<{ dealNo: string; text: string } | null>(null);

  // Blocker actions
  const [blockerFilter, setBlockerFilter] = useState<'OPEN' | 'SAP_FLAGGED' | 'RESOLVED' | 'ALL'>('OPEN');
  const [chaseDraft, setChaseDraft] = useState<{ blockerId: string; dealNo: string; text: string } | null>(null);
  const [resolveTarget, setResolveTarget] = useState<any>(null);
  const [resolveNote, setResolveNote] = useState('');

  // Approvals form
  const [propGate, setPropGate] = useState('CREATION');
  const [propSummary, setPropSummary] = useState('');

  const [busy, setBusy] = useState(false);

  const load = () => {
    apiFetch('/alerts', user.email).then((d) => setRows(d.rows || [])).catch(() => {});
    apiFetch('/blockers', user.email).then((d) => setBlockers(d.rows || [])).catch(() => {});
    apiFetch('/agents/proposals', user.email).then((d) => setProposals(d.rows || [])).catch(() => {});
    apiFetch('/exceptions', user.email)
      .then((d) => setExceptions((d.exceptions || []).filter((ex: any) => String(ex.severity || '').toUpperCase() !== 'INFO')))
      .catch(() => {});
    apiFetch('/limits', user.email).then((d) => { const m: Record<string, number> = {}; for (const l of d.limits || []) { if (l.commission_rate && l.bank_short) m[String(l.bank_short).toUpperCase()] = Number(l.commission_rate) / 100; } setBankRates(m); }).catch(() => {});
  };
  useEffect(() => { load(); }, [user.email]);

  const openAlerts = rows.filter((a) => a.status === 'OPEN' && (!a.owner_group || a.owner_group === 'TREASURY'));
  const bankQueueAlerts = rows.filter((a) => a.status === 'OPEN' && a.owner_group === 'BANK');
  const openBlockers = blockers.filter((b) => b.status !== 'RESOLVED');
  const sapFlaggedBlockers = blockers.filter((b) => b.status === 'SAP_FLAGGED');
  const resolvedBlockers = blockers.filter((b) => b.status === 'RESOLVED');
  const shownBlockers =
    blockerFilter === 'OPEN'
      ? openBlockers
      : blockerFilter === 'SAP_FLAGGED'
        ? sapFlaggedBlockers
        : blockerFilter === 'RESOLVED'
          ? resolvedBlockers
          : blockers;
  const pendingApprovals = proposals.filter((p) => p.status === 'PENDING');
  const shownApprovals = approvalFilter === 'PENDING' ? pendingApprovals : proposals;

  const byStatus = statusFilter === 'ALL' ? rows : openAlerts;
  const bySev = sev === 'ALL' ? byStatus : byStatus.filter((a) => a.severity === sev);
  const isBankAlert = (a: any) => !a.deal_no || ['A10', 'A23', 'A24'].includes(a.rule_id);
  const byScope = scope === 'ALL' ? bySev : scope === 'BANK' ? bySev.filter(isBankAlert) : bySev.filter((a) => !isBankAlert(a));
  const shownAlerts = byScope.filter((a) => {
    if (q.trim()) {
      const ql = q.trim().toLowerCase();
      if (!`${a.title || ''} ${a.rule_id || ''} ${a.deal_no || ''} ${a.recommended_action || ''} ${a.decision || ''} ${a.decision_note || ''}`.toLowerCase().includes(ql)) return false;
    }
    if (group === 'all') return true;
    const t = `${a.title || ''} ${a.rule_id || ''}`.toLowerCase();
    if (group === 'overdue') return t.includes('overdue') || ['A5', 'A18', 'A19', 'A20'].includes(a.rule_id);
    if (group === 'week') return t.includes('expir') || ['A2', 'A3', 'A9', 'A13', 'A15'].includes(a.rule_id);
    if (group === 'decisions') return a.severity === 'CRITICAL' || ['A7', 'A10', 'A22'].includes(a.rule_id);
    if (group === 'data') return t.includes('data') || t.includes('verify') || ['A11', 'A12'].includes(a.rule_id);
    return true;
  });

  const openDecideModal = (alert: any) => {
    const opts = decisionOptionsForRule(alert.rule_id);
    setSelected(alert);
    setDecision(alert.decision || opts[0].value);
    setNote(alert.decision_note || '');
  };

  const requiresNote = decision === 'HOLD' || decision === 'NON_RENEWAL';

  const saveDecision = async () => {
    if (!selected) return;
    if (requiresNote && !note.trim()) {
      onToast('Please add a short reason note for Hold / Non-renewal.');
      return;
    }
    setBusy(true);
    try {
      await apiFetch(`/alerts/${selected.id}/decision`, user.email, {
        method: 'POST',
        body: JSON.stringify({ decision, note: note.trim() || `Decision: ${decision}` }),
      });
      const dealNo = selected.deal_no;
      const amtInr = Number(selected.amount_inr || 0);
      const extMonthsNum = Number(extendMonths || 6);
      const rate = bankRates[String(selected.bank || selected.bank_short || '').toUpperCase()] ?? 0.012;
      const estExtCost = Math.round(amtInr * rate * (extMonthsNum / 12) * 1.18);

      // E2: Auto-create Gate 2-5 approval proposals when triggered from decisions
      if (createGate && dealNo) {
        const autoGate =
          decision === 'EXTEND' && ['A1', 'A2', 'A3', 'A7', 'A15'].includes(selected.rule_id || '')
            ? 'AMENDMENT'
            : decision === 'PAY' && selected.rule_id === 'A7'
              ? 'INVOCATION'
              : null;
        if (autoGate) {
          await apiFetch('/agents/proposals', user.email, {
            method: 'POST',
            body: JSON.stringify({
              agent: autoGate,
              deal_no: dealNo,
              amount_inr: amtInr || undefined,
              summary:
                autoGate === 'AMENDMENT'
                  ? `Extend ${dealNo} by ${extMonthsNum}m (est. comm+GST Rs ${estExtCost.toLocaleString('en-IN')}). ${note.trim()}`
                  : `Invocation decision (PAY) for ${dealNo}. ${note.trim()}`,
              confidence: 1.0,
            }),
          }).catch(() => {});
        }
      }

      if (dealNo) {
        const hint =
          decision === 'RELEASE'
            ? `Saved RELEASE for ${dealNo}. Open the deal to download bank cancellation draft.`
            : decision === 'EXTEND'
              ? `Saved EXTEND for ${dealNo}${createGate ? ' and submitted AMENDMENT approval gate' : ''}.`
              : decision === 'PAY'
                ? `Saved PAY for ${dealNo}${createGate && selected.rule_id === 'A7' ? ' and submitted INVOCATION approval gate' : ''}.`
                : decision === 'NON_RENEWAL'
                  ? `Saved NON_RENEWAL for ${dealNo}. Engine will suppress auto-renewal alerts.`
                  : `Saved HOLD for ${dealNo}.`;
        setLastDecisionLink({ dealNo, text: hint });
      }
      setSelected(null);
      setNote('');
      onToast(`Decision (${decision}) saved.`);
      load();
    } catch (e: unknown) {
      onToast(`Failed: ${e instanceof Error ? e.message : 'Could not save decision'}`);
    } finally {
      setBusy(false);
    }
  };

  const resolveBlocker = async (id: string, fixType: string, customNote: string) => {
    setBusy(true);
    try {
      await apiFetch(`/blockers/${encodeURIComponent(id)}/resolve`, user.email, {
        method: 'POST',
        body: JSON.stringify({ fix_type: fixType, note: customNote }),
      });
      onToast(`Blocker updated (${fixType}).`);
      setChaseDraft(null);
      setResolveTarget(null);
      setResolveNote('');
      load();
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : 'Failed to resolve blocker');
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
      onToast(e instanceof Error ? e.message : 'Could not draft chase letter');
    } finally {
      setBusy(false);
    }
  };

  const createProposal = async () => {
    if (!propSummary.trim()) return;
    setBusy(true);
    try {
      const dealRef = propDealNo.trim() || undefined;
      await apiFetch('/agents/proposals', user.email, {
        method: 'POST',
        body: JSON.stringify({
          agent: propGate,
          gate: propGate,
          deal_no: dealRef,
          summary: dealRef && !propSummary.includes(dealRef) ? `${dealRef}: ${propSummary.trim()}` : propSummary.trim(),
          confidence: 1.0,
        }),
      });
      setPropSummary('');
      setPropDealNo('');
      onToast('Approval proposal submitted.');
      load();
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : 'Failed to create proposal');
    } finally {
      setBusy(false);
    }
  };

  const handleApproval = async (id: string, action: 'approve' | 'reject', customNote?: string) => {
    setBusy(true);
    setApprovalError('');
    try {
      await apiFetch(`/agents/proposals/${encodeURIComponent(id)}/${action}`, user.email, {
        method: 'POST',
        body: JSON.stringify({
          action: action === 'reject' ? 'RETURN' : undefined,
          note: customNote || (action === 'approve' ? 'Approved via Action Queue' : 'Returned for rework via Action Queue'),
        }),
      });
      onToast(action === 'approve' ? 'Approved.' : 'Returned for rework.');
      setReturnTarget(null);
      setReturnNote('');
      load();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Approval action failed';
      setApprovalError(msg);
      onToast(msg);
    } finally {
      setBusy(false);
    }
  };

  const ruleOptions = selected ? decisionOptionsForRule(selected.rule_id) : [];

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-h1">Action Queue</h1>
          <p className="page-sub">
            {openAlerts.length} Treasury (you) · {openBlockers.length} Bank · {pendingApprovals.length} Vikram Mehta · {exceptions.length} daily exceptions
          </p>
        </div>
      </div>

      {/* Deploy 2 §F: Grouped by owner — Treasury (you) / Bank / Vikram Mehta */}
      <div className="kpi-sub-grid" style={{ marginBottom: '1rem', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }}>
        <button
          type="button"
          className="mini-kpi"
          style={{ textAlign: 'left', cursor: 'pointer', border: tab === 'alerts' ? '1.5px solid var(--m-accent)' : undefined }}
          onClick={() => setTab('alerts')}
        >
          <div className="card-sub">Treasury (you)</div>
          <div className="mini-kpi-val" style={{ fontSize: 22 }}>{openAlerts.length}</div>
          <div className="card-sub">Open decisions &amp; checks</div>
        </button>
        <button
          type="button"
          className="mini-kpi"
          style={{ textAlign: 'left', cursor: 'pointer', border: tab === 'blockers' ? '1.5px solid var(--m-accent)' : undefined }}
          onClick={() => setTab('blockers')}
        >
          <div className="card-sub">Bank</div>
          <div className="mini-kpi-val" style={{ fontSize: 22 }}>{bankQueueAlerts.length + openBlockers.length}</div>
          <div className="card-sub">Pending bank items &amp; chases</div>
        </button>
        <button
          type="button"
          className="mini-kpi"
          style={{ textAlign: 'left', cursor: 'pointer', border: tab === 'approvals' ? '1.5px solid var(--m-accent)' : undefined }}
          onClick={() => setTab('approvals')}
        >
          <div className="card-sub">Vikram Mehta</div>
          <div className="mini-kpi-val" style={{ fontSize: 22 }}>{pendingApprovals.length}</div>
          <div className="card-sub">Waiting for approval</div>
        </button>
      </div>

      {/* Single unified tab row */}
      <div className="subtabs">
        <button type="button" className={`subtab ${tab === 'alerts' ? 'active' : ''}`} onClick={() => setTab('alerts')}>
          Treasury (you) ({openAlerts.length})
        </button>
        <button type="button" className={`subtab ${tab === 'blockers' ? 'active' : ''}`} onClick={() => setTab('blockers')}>
          Bank ({openBlockers.length})
        </button>
        <button type="button" className={`subtab ${tab === 'approvals' ? 'active' : ''}`} onClick={() => setTab('approvals')}>
          Vikram Mehta ({pendingApprovals.length})
        </button>
        <button type="button" className={`subtab ${tab === 'exceptions' ? 'active' : ''}`} onClick={() => setTab('exceptions')}>
          Exceptions ({exceptions.length})
        </button>
      </div>

      {tab === 'exceptions' && (
        <div className="card" style={{ padding: '0.5rem 0.75rem' }}>
          <div className="m-table-wrap">
            <table className="m-table">
              <thead>
                <tr>
                  <th>ID / Rule</th>
                  <th>Severity</th>
                  <th>Deal / Bank</th>
                  <th>Message</th>
                  <th>Owner</th>
                  <th>Next Action</th>
                </tr>
              </thead>
              <tbody>
                {exceptions.length === 0 ? (
                  <tr><td colSpan={6} style={{ textAlign: 'center', color: 'var(--m-subtle)', padding: '1.5rem' }}>No daily exceptions triggered.</td></tr>
                ) : exceptions.map((ex, idx) => (
                  <tr
                    key={`${ex.exception_id}-${ex.deal_no || idx}`}
                    className={ex.deal_no ? 'clickable' : undefined}
                    onClick={() => ex.deal_no && navigate(`/cases/${ex.deal_no}`)}
                  >
                    <td className="mono" style={{ fontSize: 11.5, fontWeight: 600 }}>
                      {ex.exception_id} · {ex.rule_id}
                      {ex.lifecycle_bucket ? <div style={{ fontSize: 10.5, color: 'var(--m-muted)', fontWeight: 400 }}>{ex.lifecycle_bucket}</div> : null}
                    </td>
                    <td>
                      <span className="pill" style={{ background: ex.severity === 'CRITICAL' ? 'var(--m-rose-soft)' : ex.severity === 'HIGH' ? 'var(--m-amber-soft, #fef3c7)' : 'var(--m-accent-soft)', color: ex.severity === 'CRITICAL' ? 'var(--m-rose)' : ex.severity === 'HIGH' ? '#b45309' : 'var(--m-accent)' }}>
                        {ex.severity}
                      </span>
                    </td>
                    <td className="mono" style={{ fontSize: 11.5 }}>
                      {ex.deal_no || ex.bank_ref_no || '—'}
                      {ex.bank ? <div style={{ fontSize: 10.5, color: 'var(--m-muted)' }}>{ex.bank}</div> : null}
                    </td>
                    <td style={{ fontSize: 12.5 }}>
                      {ex.message}
                      {ex.days_to_deadline !== null && ex.days_to_deadline !== undefined ? (
                        <div className="mono" style={{ fontSize: 10.5, color: ex.days_to_deadline < 0 ? '#dc2626' : 'var(--m-muted)' }}>
                          {ex.days_to_deadline < 0 ? `${Math.abs(ex.days_to_deadline)}d overdue` : `${ex.days_to_deadline}d to deadline`}
                        </div>
                      ) : null}
                    </td>
                    <td style={{ fontSize: 12 }}>{ex.owner || '—'}</td>
                    <td style={{ fontSize: 11.5, color: 'var(--m-muted)' }}>{ex.suggested_next_action || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'alerts' && (
        <>
          {lastDecisionLink && (
            <div
              className="card"
              style={{
                padding: '0.65rem 0.9rem',
                marginBottom: '0.75rem',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.75rem',
                background: 'var(--m-emerald-soft)',
                color: '#047857',
                fontSize: 13,
              }}
            >
              <span>{lastDecisionLink.text}</span>
              <div style={{ display: 'flex', gap: '0.4rem' }}>
                <button
                  type="button"
                  className="m-btn m-btn-soft m-btn-sm"
                  onClick={() => navigate(`/cases/${lastDecisionLink.dealNo}`)}
                >
                  Open deal <ArrowRight size={12} />
                </button>
                <button
                  type="button"
                  className="m-btn m-btn-ghost m-btn-sm"
                  onClick={() => setLastDecisionLink(null)}
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          <div className="card" style={{ padding: '0.7rem 0.9rem', marginBottom: '0.75rem', display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              className="m-input"
              placeholder="Search deal, rule, alert, or decision note…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              style={{ flex: 1, minWidth: 180 }}
            />
            <select className="m-select" value={group} onChange={(e) => setGroup(e.target.value as any)} style={{ width: 'auto' }}>
              <option value="all">All groups</option>
              <option value="overdue">Overdue</option>
              <option value="week">Due soon</option>
              <option value="decisions">Vikram Mehta Decisions</option>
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
              <option value="ALL">Include actioned</option>
            </select>
          </div>

          <div className="card" style={{ padding: '0.5rem 0.75rem' }}>
            <div className="m-table-wrap">
              <table className="m-table">
                <thead>
                  <tr>
                    <th>Rule</th>
                    <th>Severity</th>
                    <th>Title</th>
                    <th>Recommended action</th>
                    <th>Status</th>
                    {statusFilter === 'ALL' && <th>Decision &amp; Note</th>}
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {shownAlerts.length === 0 ? (
                    <tr><td colSpan={statusFilter === 'ALL' ? 7 : 6} style={{ textAlign: 'center', padding: '1.5rem', color: 'var(--m-muted)' }}>No alerts match this filter.</td></tr>
                  ) : shownAlerts.map((a) => (
                    <tr key={a.id}>
                      <td className="mono">{a.rule_id}</td>
                      <td>
                        <span className="pill" style={{ background: a.severity === 'CRITICAL' ? 'var(--m-rose-soft)' : a.severity === 'HIGH' ? 'var(--m-amber-soft)' : 'var(--m-accent-soft)', color: a.severity === 'CRITICAL' ? 'var(--m-rose)' : a.severity === 'HIGH' ? '#b45309' : 'var(--m-accent)' }}>
                          {a.severity}
                        </span>
                      </td>
                      <td style={{ fontWeight: 500 }}>
                        {a.instrument_id || a.deal_no ? (
                          <button
                            type="button"
                            onClick={() => navigate(a.instrument_id ? `/instruments/${a.instrument_id}` : `/cases/${a.deal_no}`)}
                            style={{ background: 'none', border: 'none', padding: 0, color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer' }}
                          >
                            {a.title}
                          </button>
                        ) : a.rule_id === 'LIMIT_NEAR_FULL' ? (
                          <button
                            type="button"
                            onClick={() => navigate('/limits')}
                            style={{ background: 'none', border: 'none', padding: 0, color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer' }}
                          >
                            {a.title}
                          </button>
                        ) : a.title}
                      </td>
                      <td style={{ fontSize: 12, color: 'var(--m-muted)' }}>{a.recommended_action}</td>
                      <td className="mono" style={{ fontSize: 11.5 }}>{a.status}</td>
                      {statusFilter === 'ALL' && (
                        <td style={{ fontSize: 12, maxWidth: 240 }}>
                          {a.decision ? (
                            <div>
                              <span className="pill" style={{ background: 'var(--m-surface-muted)', fontSize: 11, marginRight: 6 }}>{a.decision}</span>
                              {a.decision_note && <div style={{ color: 'var(--m-muted)', marginTop: 3 }}>{a.decision_note}</div>}
                            </div>
                          ) : <span style={{ color: 'var(--m-subtle)' }}>—</span>}
                        </td>
                      )}
                      <td style={{ textAlign: 'right' }}>
                        <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={() => openDecideModal(a)}>
                          {a.decision ? 'Edit' : 'Decide'}
                        </button>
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
          <div className="chips" style={{ marginBottom: 0 }}>
            <button type="button" className={`chip ${blockerFilter === 'OPEN' ? 'active' : ''}`} onClick={() => setBlockerFilter('OPEN')}>
              Open ({openBlockers.length})
            </button>
            <button type="button" className={`chip ${blockerFilter === 'SAP_FLAGGED' ? 'active' : ''}`} onClick={() => setBlockerFilter('SAP_FLAGGED')}>
              SAP Flagged ({sapFlaggedBlockers.length})
            </button>
            <button type="button" className={`chip ${blockerFilter === 'RESOLVED' ? 'active' : ''}`} onClick={() => setBlockerFilter('RESOLVED')}>
              Resolved / Done ({resolvedBlockers.length})
            </button>
            <button type="button" className={`chip ${blockerFilter === 'ALL' ? 'active' : ''}`} onClick={() => setBlockerFilter('ALL')}>
              All ({blockers.length})
            </button>
          </div>
          <div className="card" style={{ padding: '0.5rem 0.75rem' }}>
            <div className="m-table-wrap">
              <table className="m-table">
                <thead>
                  <tr>
                    <th>Deal</th>
                    <th>Rule</th>
                    <th>Severity</th>
                    <th>Why blocked</th>
                    <th>Status</th>
                    {blockerFilter !== 'OPEN' && <th>Resolution &amp; Note</th>}
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {shownBlockers.length === 0 ? (
                    <tr><td colSpan={blockerFilter !== 'OPEN' ? 7 : 6} style={{ textAlign: 'center', padding: '1.5rem', color: 'var(--m-muted)' }}>No blockers match this filter.</td></tr>
                  ) : shownBlockers.map((b) => (
                    <tr key={b.id}>
                      <td className="mono" style={{ fontWeight: 600 }}>
                        <button type="button" className="m-btn m-btn-ghost m-btn-sm" style={{ padding: 0 }} onClick={() => navigate(`/cases/${b.deal_no}`)}>
                          {b.deal_no}
                        </button>
                      </td>
                      <td className="mono">{b.rule_id || '—'}</td>
                      <td>
                        <span className="pill" style={{ background: b.severity === 'CRITICAL' ? 'var(--m-rose-soft)' : 'var(--m-amber-soft, #fef3c7)', color: b.severity === 'CRITICAL' ? 'var(--m-rose)' : '#b45309' }}>
                          {b.severity || 'HIGH'}
                        </span>
                      </td>
                      <td style={{ fontSize: 13 }}>{b.why}</td>
                      <td>
                        <span
                          className="pill"
                          style={{
                            background: b.status === 'RESOLVED' ? 'var(--m-emerald-soft)' : b.status === 'SAP_FLAGGED' ? 'var(--m-amber-soft, #fef3c7)' : 'var(--m-surface-muted)',
                            color: b.status === 'RESOLVED' ? '#047857' : b.status === 'SAP_FLAGGED' ? '#b45309' : 'var(--m-muted)',
                            fontSize: 11,
                          }}
                        >
                          {b.status || 'OPEN'}
                        </span>
                      </td>
                      {blockerFilter !== 'OPEN' && (
                        <td style={{ fontSize: 12, maxWidth: 240 }}>
                          {b.fix_type_used || b.resolved_note ? (
                            <div>
                              {b.fix_type_used && <span className="pill" style={{ background: 'var(--m-surface-muted)', fontSize: 10.5, marginRight: 6 }}>{b.fix_type_used}</span>}
                              {b.resolved_note && <div style={{ color: 'var(--m-muted)', marginTop: 3 }}>{b.resolved_note}</div>}
                              {b.resolved_by && <div style={{ color: 'var(--m-subtle)', fontSize: 11, marginTop: 2 }}>{b.resolved_by}</div>}
                            </div>
                          ) : <span style={{ color: 'var(--m-subtle)' }}>—</span>}
                        </td>
                      )}
                      <td>
                        {b.status === 'RESOLVED' ? (
                          <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => navigate(`/cases/${b.deal_no}`)}>
                            Open <ArrowRight size={12} />
                          </button>
                        ) : (
                          <div style={{ display: 'flex', gap: '0.35rem', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                            <button type="button" className="m-btn m-btn-soft m-btn-sm" disabled={busy} onClick={() => openChaseDraft(b)}>
                              <Email size={13} /> Draft chase
                            </button>
                            <button type="button" className="m-btn m-btn-ghost m-btn-sm" disabled={busy} onClick={() => { setResolveTarget(b); setResolveNote(''); }}>
                              <Checkmark size={13} /> Resolve
                            </button>
                            <button type="button" className="m-btn m-btn-ghost m-btn-sm" disabled={busy} onClick={() => resolveBlocker(b.id, 'FLAG_SAP', 'Flagged for SAP correction')}>
                              <Warning size={13} /> Flag SAP
                            </button>
                          </div>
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

      {tab === 'approvals' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem' }}>
            <div className="chips" style={{ marginBottom: 0 }}>
              <button type="button" className={`chip ${approvalFilter === 'PENDING' ? 'active' : ''}`} onClick={() => setApprovalFilter('PENDING')}>
                Pending ({pendingApprovals.length})
              </button>
              <button type="button" className={`chip ${approvalFilter === 'ALL' ? 'active' : ''}`} onClick={() => setApprovalFilter('ALL')}>
                All / History ({proposals.length})
              </button>
            </div>
            {user.role !== 'VIEWER' && (
              <button
                type="button"
                className="m-btn m-btn-ghost m-btn-sm"
                onClick={() => setShowManualForm((v) => !v)}
              >
                {showManualForm ? 'Close form' : '+ Manual request'}
              </button>
            )}
          </div>
          {approvalError && (
            <div style={{ padding: '0.6rem 0.9rem', borderRadius: 8, background: 'var(--m-rose-soft)', color: 'var(--m-rose)', fontSize: 12.5, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span><strong>Action blocked:</strong> {approvalError}</span>
              <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => setApprovalError('')}>Dismiss</button>
            </div>
          )}
          {user.role !== 'VIEWER' && showManualForm && (
            <div className="card" style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', alignItems: 'center', padding: '0.8rem 1rem' }}>
              <select className="m-select" style={{ width: 210 }} value={propGate} onChange={(e) => setPropGate(e.target.value)}>
                <option value="CREATION">Gate 1: Creation</option>
                <option value="AMENDMENT">Gate 2: Increase / Extension</option>
                <option value="WAIVER">Gate 3: Discrepancy Waiver</option>
                <option value="INVOCATION">Gate 4: Invocation</option>
                <option value="LC_CLOSURE">LC Closure</option>
                <option value="BG_CLOSURE">BG Closure</option>
                <option value="CLOSURE_NO_ORIGINAL">Closure w/o Original BG</option>
              </select>
              <input className="m-input mono" style={{ width: 175 }} placeholder="Deal / Bank Ref (optional)" value={propDealNo} onChange={(e) => setPropDealNo(e.target.value)} />
              <input className="m-input" style={{ flex: 1, minWidth: 200 }} placeholder="Proposal summary (amount, reason)…" value={propSummary} onChange={(e) => setPropSummary(e.target.value)} />
              <button type="button" className="m-btn m-btn-primary m-btn-sm" disabled={busy || !propSummary.trim()} onClick={async () => { await createProposal(); setShowManualForm(false); }}>
                Submit for Approval
              </button>
            </div>
          )}
          {returnTarget && (
            <div className="modal-center" onClick={() => setReturnTarget(null)}>
              <div className="modal-box" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
                <h3 style={{ margin: '0 0 0.35rem 0', fontSize: 16 }}>Return Proposal for Rework</h3>
                <p className="card-sub" style={{ marginBottom: '0.8rem' }}>{returnTarget.summary}</p>
                <label className="m-label">Reason for returning *</label>
                <textarea
                  className="m-textarea"
                  rows={3}
                  placeholder="Tell Treasury what needs to be fixed or uploaded…"
                  value={returnNote}
                  onChange={(e) => setReturnNote(e.target.value)}
                />
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.9rem' }}>
                  <button type="button" className="m-btn m-btn-ghost" onClick={() => setReturnTarget(null)}>Cancel</button>
                  <button
                    type="button"
                    className="m-btn m-btn-primary"
                    disabled={busy || returnNote.trim().length < 3}
                    onClick={() => handleApproval(returnTarget.id, 'reject', returnNote.trim())}
                  >
                    Return to Treasury
                  </button>
                </div>
              </div>
            </div>
          )}
          <div className="card" style={{ padding: '0.5rem 0.75rem' }}>
            <div className="m-table-wrap">
              <table className="m-table">
                <thead>
                  <tr><th>Gate / Source</th><th>Summary</th><th>Confidence</th><th>Status</th><th>Decision</th></tr>
                </thead>
                <tbody>
                  {shownApprovals.length === 0 ? (
                    <tr><td colSpan={5} style={{ textAlign: 'center', color: 'var(--m-muted)', padding: '1.5rem' }}>{approvalFilter === 'PENDING' ? 'No pending approvals right now.' : 'No approval history yet.'}</td></tr>
                  ) : shownApprovals.map((p) => (
                    <tr key={p.id}>
                      <td style={{ fontWeight: 500 }}>
                        {({ CREATION: 'Creation', AMENDMENT: 'Amendment / Extension', WAIVER: 'Discrepancy Waiver', INVOCATION: 'Invocation', LC_CLOSURE: 'LC Closure', BG_CLOSURE: 'BG Closure', CLOSURE_NO_ORIGINAL: 'Closure w/o Original BG' } as Record<string, string>)[String(p.gate || p.agent || '').toUpperCase()] || p.agent || 'Approval'}
                      </td>
                      <td>
                        {p.deal_no || p.instrument_id ? (
                          <button
                            type="button"
                            className="m-btn m-btn-ghost m-btn-sm"
                            style={{ padding: 0, textAlign: 'left', color: 'inherit', fontWeight: 400 }}
                            onClick={() => navigate(`/cases/${p.instrument_id || p.deal_no}`)}
                          >
                            {p.summary}
                          </button>
                        ) : p.summary}
                      </td>
                      <td className="mono">{p.confidence != null && p.confidence < 1 ? `${Math.round(p.confidence * 100)}%` : 'Manual'}</td>
                      <td><span className="pill" style={{ background: 'var(--m-surface-muted)' }}>{p.status}</span></td>
                      <td>
                        {p.status === 'PENDING' ? (
                          user.role === 'APPROVER' ? (
                            <div style={{ display: 'flex', gap: '0.35rem' }}>
                              <button type="button" className="m-btn m-btn-primary m-btn-sm" disabled={busy} onClick={() => handleApproval(p.id, 'approve')}>Approve</button>
                              <button type="button" className="m-btn m-btn-ghost m-btn-sm" disabled={busy} onClick={() => { setReturnNote(''); setReturnTarget({ id: p.id, summary: p.summary }); }}>Return</button>
                            </div>
                          ) : (
                            <span style={{ fontSize: 12, color: 'var(--m-muted)' }}>Waiting for Vikram Mehta</span>
                          )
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

      {selected && (
        <div className="modal-center" onClick={() => setSelected(null)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ margin: '0 0 0.35rem 0' }}>{selected.title}</h3>
            <p className="card-sub" style={{ marginBottom: '0.9rem' }}>
              <span className="mono" style={{ marginRight: 6 }}>{selected.rule_id}</span>
              {selected.recommended_action}
            </p>
            <label className="m-label">Decision</label>
            <select className="m-select" style={{ marginBottom: '0.75rem' }} value={decision} onChange={(e) => setDecision(e.target.value)}>
              {ruleOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            {/* C5: Cost comparison preview for Extend vs Release */}
            {selected.amount_inr > 0 && ['A1', 'A2', 'A3', 'A7', 'A15'].includes(selected.rule_id || '') && (
              <div style={{ background: 'var(--m-surface-muted)', borderRadius: 10, padding: '0.7rem 0.85rem', marginBottom: '0.75rem', fontSize: 12.5 }}>
                <div style={{ fontWeight: 600, marginBottom: 4 }}>Cost Comparison (est., incl. 18% GST)</div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                  <span>
                    <strong>Extend</strong> by{' '}
                    <select className="m-select" style={{ width: 'auto', padding: '0.15rem 0.35rem', fontSize: 12, display: 'inline-block' }} value={extendMonths} onChange={(e) => setExtendMonths(e.target.value)}>
                      <option value="3">3 mo</option>
                      <option value="6">6 mo</option>
                      <option value="12">12 mo</option>
                    </select>
                  </span>
                  <span className="mono" style={{ fontWeight: 600 }}>
                    ₹{Math.round(Number(selected.amount_inr) * 0.015 * (Number(extendMonths || 6) / 12) * 1.18).toLocaleString('en-IN')}
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', color: '#047857' }}>
                  <span><strong>Release / Cancel</strong> (stops commission)</span>
                  <span className="mono">₹0 extra</span>
                </div>
                {(decision === 'EXTEND' || (decision === 'PAY' && selected.rule_id === 'A7')) && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8, fontSize: 12, cursor: 'pointer' }}>
                    <input type="checkbox" checked={createGate} onChange={(e) => setCreateGate(e.target.checked)} />
                    Auto-submit {decision === 'EXTEND' ? 'Gate 2 (AMENDMENT)' : 'Gate 4 (INVOCATION)'} approval proposal
                  </label>
                )}
              </div>
            )}
            <label className="m-label">
              Decision note {requiresNote ? <span style={{ color: 'var(--m-rose)' }}>*</span> : '(optional)'}
            </label>
            <textarea
              className="m-textarea"
              rows={3}
              placeholder={
                decision === 'HOLD'
                  ? 'Why are we holding / who needs to approve?'
                  : decision === 'NON_RENEWAL'
                    ? 'Non-renewal notice reference or bank communication date…'
                    : 'Context for audit trail…'
              }
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '1rem' }}>
              <button type="button" className="m-btn m-btn-ghost" onClick={() => setSelected(null)}>Cancel</button>
              <button type="button" className="m-btn m-btn-primary" disabled={busy} onClick={saveDecision}>
                Save decision
              </button>
            </div>
          </div>
        </div>
      )}

      {chaseDraft && (
        <div className="modal-center" onClick={() => setChaseDraft(null)}>
          <div className="modal-box" style={{ maxWidth: 640, width: '94vw' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', gap: '0.5rem' }}>
              <h3 style={{ margin: 0 }}>Draft Chase Letter · {chaseDraft.dealNo}</h3>
              <span className="pill" style={{ background: 'var(--m-surface-muted)', fontSize: 11 }}>Draft only · Never auto-sent</span>
            </div>
            <textarea
              className="m-textarea"
              rows={8}
              value={chaseDraft.text}
              onChange={(e) => setChaseDraft({ ...chaseDraft, text: e.target.value })}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '1rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="m-btn m-btn-soft"
                onClick={() => { navigator.clipboard?.writeText(chaseDraft.text); onToast('Draft copied to clipboard.'); }}
              >
                <Copy size={13} /> Copy text
              </button>
              <button
                type="button"
                className="m-btn m-btn-primary"
                disabled={busy}
                onClick={() => resolveBlocker(chaseDraft.blockerId, 'CHASE', 'Chase letter drafted & marked sent by user')}
              >
                <Checkmark size={13} /> Mark sent by me
              </button>
              <button type="button" className="m-btn m-btn-ghost" onClick={() => setChaseDraft(null)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {resolveTarget && (
        <div className="modal-center" onClick={() => setResolveTarget(null)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ margin: '0 0 0.35rem 0' }}>Resolve Blocker · {resolveTarget.deal_no}</h3>
            <p className="card-sub" style={{ marginBottom: '0.9rem' }}>{resolveTarget.why}</p>
            <label className="m-label">Resolution note</label>
            <textarea
              className="m-textarea"
              rows={3}
              placeholder="What was done to clear this blocker?"
              value={resolveNote}
              onChange={(e) => setResolveNote(e.target.value)}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '1rem' }}>
              <button type="button" className="m-btn m-btn-ghost" onClick={() => setResolveTarget(null)}>Cancel</button>
              <button
                type="button"
                className="m-btn m-btn-primary"
                disabled={busy}
                onClick={() => resolveBlocker(resolveTarget.id, 'CONFIRM', resolveNote.trim() || 'Resolved via Action Queue')}
              >
                Confirm resolved
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
