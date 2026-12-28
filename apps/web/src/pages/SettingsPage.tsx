import React, { useEffect, useState } from 'react';
import { Checkmark, Close, Locked, Play, Renew, Security, UserAvatar } from '@carbon/icons-react';
import { apiFetch } from '../api/client';
import { DEMO_USERS, SessionUser } from '../components/AuthView';

type SettingsTab = 'workspace' | 'sources' | 'ai' | 'rules';

const ROLE_SUMMARY: Record<string, string> = {
  CFO: 'Full read access across all portfolios, reports, and executive approvals.',
  TREASURY_HEAD: 'Approves discrepancies, extensions, closures, and party-check overrides.',
  TREASURY: 'Uploads bank advices, manages deal evidence, and drafts bank letters.',
  FINANCE: 'Reconciles FI noted items, margin FDs, commission, and period tie-outs.',
  BUSINESS: 'Views linked POs / contracts and responds to project release requests.',
  VIEWER: 'Read-only access to dashboards and reports.',
  ADMIN: 'Manages users, data source configuration, and audit controls.',
};

const CONTROL_GROUPS = [
  { group: 'Limit & Approval Controls', rules: 'R01, R05, R06', desc: 'Checks NFB headroom, DoA approval tier, and PO/contract link.' },
  { group: 'Dates, Names & Terms', rules: 'R02, R03, R04, DB-01', desc: 'Validates legal names, expiry > issue date, shipment window, and BG claim date.' },
  { group: 'LC Document Checks', rules: 'DL-06, DC-01–03', desc: 'Checks presentation period, invoice tolerance, insurance %, and LC reference.' },
  { group: 'Fraud & Verification', rules: 'DB-02', desc: 'Requires issuing-bank confirmation before accepting a received supplier BG.' },
  { group: 'Charges & Renewals', rules: 'R07, R08, R09', desc: 'Monitors bank commission tariff, margin FD %, and auto-renewal notice windows.' },
  { group: 'Closure & FI Tie-Out', rules: 'R10, R11, R12, DB-03', desc: 'Requires Bill of Entry, release/original BG, valid cancel advice, and FI match.' },
];

export const SettingsPage: React.FC<{
  user: SessionUser;
  onToast: (msg: string) => void;
}> = ({ user, onToast }) => {
  const [tab, setTab] = useState<SettingsTab>('workspace');
  const [aiStatus, setAiStatus] = useState<any>(null);
  const [logs, setLogs] = useState<any[]>([]);
  const [showLogs, setShowLogs] = useState(false);
  const [proposals, setProposals] = useState<any[]>([]);
  const [simDay, setSimDay] = useState(30);
  const [simMsg, setSimMsg] = useState('');
  const [simErr, setSimErr] = useState('');
  const [busy, setBusy] = useState(false);

  const loadAi = () => {
    apiFetch('/agents/status', user.email).then(setAiStatus).catch(() => {});
    apiFetch('/agents/logs', user.email).then((d) => setLogs(d.rows || [])).catch(() => {});
    apiFetch('/agents/proposals', user.email).then((d) => setProposals(d.rows || [])).catch(() => {});
  };

  useEffect(() => {
    loadAi();
  }, [user.email]);

  const pendingProposals = proposals.filter((p) => p.status === 'PENDING');

  const runSim = async () => {
    setBusy(true);
    setSimMsg('');
    setSimErr('');
    try {
      const res = await apiFetch('/simulator/generate', user.email, {
        method: 'POST',
        body: JSON.stringify({ as_of_day: simDay }),
      });
      if (res.ok) {
        setSimMsg(`Demo dataset generated for Day ${res.day} and saved to the local simulator inbox.`);
        onToast(`Demo dataset ready (Day ${res.day}).`);
      } else {
        setSimErr(res.error || 'Could not generate demo dataset.');
      }
    } catch (e: any) {
      setSimErr(e?.message || 'Could not generate demo dataset.');
    } finally {
      setBusy(false);
    }
  };

  const handleProposalAction = async (id: string, action: 'approve' | 'reject') => {
    try {
      await apiFetch(`/agents/proposals/${id}/${action}`, user.email, {
        method: 'POST',
        body: JSON.stringify({ note: action === 'approve' ? 'Approved by Treasury' : 'Rejected by reviewer' }),
      });
      onToast(action === 'approve' ? 'Proposal approved.' : 'Proposal rejected.');
      loadAi();
    } catch (e: any) {
      onToast(e?.message || 'Action failed');
    }
  };

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-h1">Settings</h1>
          <p className="page-sub">Workspace preferences, SAP connection status, AI approvals, and active trade-finance rules</p>
        </div>
        <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => { loadAi(); onToast('Settings refreshed.'); }}>
          <Renew size={15} /> Refresh
        </button>
      </div>

      <div className="subtabs">
        <button type="button" className={`subtab ${tab === 'workspace' ? 'active' : ''}`} onClick={() => setTab('workspace')}>
          Workspace
        </button>
        <button type="button" className={`subtab ${tab === 'sources' ? 'active' : ''}`} onClick={() => setTab('sources')}>
          Data Sources
        </button>
        <button type="button" className={`subtab ${tab === 'ai' ? 'active' : ''}`} onClick={() => setTab('ai')}>
          AI &amp; Approvals {pendingProposals.length > 0 ? `(${pendingProposals.length})` : ''}
        </button>
        <button type="button" className={`subtab ${tab === 'rules' ? 'active' : ''}`} onClick={() => setTab('rules')}>
          Rules &amp; Alerts
        </button>
      </div>

      {tab === 'workspace' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '1rem' }}>
          <div className="card">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
              <UserAvatar size={22} />
              <div>
                <h3 className="card-title" style={{ margin: 0 }}>{user.name}</h3>
                <div style={{ fontSize: 12.5, color: 'var(--m-muted)' }}>{user.email}</div>
              </div>
            </div>
            <div style={{ display: 'grid', gap: 8, fontSize: 13 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', paddingBottom: 6, borderBottom: '1px solid var(--m-border)' }}>
                <span style={{ color: 'var(--m-muted)' }}>Role</span>
                <strong>{user.role.replace('_', ' ')}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', paddingBottom: 6, borderBottom: '1px solid var(--m-border)' }}>
                <span style={{ color: 'var(--m-muted)' }}>Company Code</span>
                <strong className="mono">{user.companyCode || '1000'}</strong>
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--m-muted)', paddingTop: 4 }}>
                {ROLE_SUMMARY[user.role] || 'Standard workspace access.'}
              </div>
            </div>
          </div>

          <div className="card">
            <h3 className="card-title">Team Roles</h3>
            <p className="card-sub" style={{ marginBottom: 12 }}>Configured workspace accounts for approval segregation.</p>
            <div style={{ display: 'grid', gap: 8 }}>
              {DEMO_USERS.slice(0, 5).map((u) => (
                <div key={u.email} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13, paddingBottom: 6, borderBottom: '1px solid var(--m-border)' }}>
                  <div>
                    <div style={{ fontWeight: 500 }}>{u.name}</div>
                    <div style={{ fontSize: 11.5, color: 'var(--m-muted)' }}>{u.email}</div>
                  </div>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--m-muted)' }}>{u.role}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === 'sources' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '1rem' }}>
          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <h3 className="card-title" style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
                <Security size={16} /> SAP S/4HANA (S21)
              </h3>
              <span className="pill" style={{ background: 'var(--m-bg-subtle, rgba(100,116,139,0.12))', color: 'var(--m-muted)', fontSize: 11.5, padding: '2px 10px', borderRadius: 999 }}>
                Disconnected
              </span>
            </div>
            <p className="card-sub" style={{ marginBottom: 12 }}>
              Live SAP connection is intentionally off until Basis enables Trade Finance read endpoints.
            </p>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--m-muted)' }}>
              <Locked size={14} /> Strictly read-only (GET only). TradeVault never writes to SAP or sends bank messages.
            </div>
          </div>

          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <h3 className="card-title" style={{ margin: 0 }}>Demo Data Simulator</h3>
              <span className="pill" style={{ background: 'var(--m-emerald-soft)', color: '#047857', fontSize: 11.5, padding: '2px 10px', borderRadius: 999 }}>
                Active
              </span>
            </div>
            <p className="card-sub" style={{ marginBottom: 12 }}>
              Advance the simulated LC/BG timeline to test expiry alerts, discrepancy waivers, and closure flows.
            </p>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <label style={{ fontSize: 12.5, color: 'var(--m-muted)' }}>
                Timeline day{' '}
                <input
                  type="number"
                  min={0}
                  max={500}
                  value={simDay}
                  onChange={(e) => setSimDay(Number(e.target.value))}
                  style={{ width: 68, marginLeft: 4, padding: '4px 8px', borderRadius: 6, border: '1px solid var(--m-border)', background: 'transparent', color: 'inherit' }}
                />
              </label>
              <button type="button" className="m-btn m-btn-primary m-btn-sm" disabled={busy} onClick={runSim}>
                <Play size={14} /> {busy ? 'Updating…' : 'Generate data'}
              </button>
            </div>
            {simMsg && <div style={{ marginTop: 10, fontSize: 12.5, color: '#047857' }}>{simMsg}</div>}
            {simErr && <div style={{ marginTop: 10, fontSize: 12.5, color: '#dc2626' }}>{simErr}</div>}
          </div>
        </div>
      )}

      {tab === 'ai' && (
        <div style={{ display: 'grid', gap: '1rem' }}>
          <div className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
            <div>
              <h3 className="card-title" style={{ margin: 0 }}>AI Assistant</h3>
              <p className="card-sub" style={{ marginTop: 2 }}>
                Reads documents and drafts explanations. Fixed rules validate every check; humans approve every action.
              </p>
            </div>
            <div style={{ display: 'flex', gap: 16, fontSize: 13, alignItems: 'center' }}>
              <div>
                <span style={{ color: 'var(--m-muted)' }}>Status: </span>
                <strong>{aiStatus?.keyConfigured ? 'Connected' : 'Offline mode'}</strong>
              </div>
              <div>
                <span style={{ color: 'var(--m-muted)' }}>Model: </span>
                <strong className="mono">{aiStatus?.model || '—'}</strong>
              </div>
              <div>
                <span style={{ color: 'var(--m-muted)' }}>Logged calls: </span>
                <strong>{aiStatus?.callsLogged ?? logs.length}</strong>
              </div>
            </div>
          </div>

          <div className="card">
            <h3 className="card-title" style={{ marginBottom: 4 }}>Pending Approvals</h3>
            <p className="card-sub" style={{ marginBottom: 12 }}>
              Suggested actions raised by AI stay paused here until Treasury or CFO approves them.
            </p>
            {proposals.length === 0 ? (
              <div style={{ fontSize: 13, color: 'var(--m-muted)', padding: '0.5rem 0' }}>
                No pending approvals right now. You&rsquo;re all caught up.
              </div>
            ) : (
              <div className="table-wrap">
                <table className="m-table">
                  <thead>
                    <tr>
                      <th>Source</th>
                      <th>Proposed Action</th>
                      <th>Confidence</th>
                      <th>Status</th>
                      <th>Decision</th>
                    </tr>
                  </thead>
                  <tbody>
                    {proposals.map((p) => (
                      <tr key={p.id}>
                        <td className="mono">{p.agent}</td>
                        <td>{p.summary}</td>
                        <td className="mono">{Math.round((p.confidence ?? 0) * 100)}%</td>
                        <td className="mono">{p.status}</td>
                        <td>
                          {p.status === 'PENDING' ? (
                            <div style={{ display: 'flex', gap: 6 }}>
                              <button type="button" className="m-btn m-btn-primary m-btn-sm" onClick={() => handleProposalAction(p.id, 'approve')}>
                                <Checkmark size={14} /> Approve
                              </button>
                              <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => handleProposalAction(p.id, 'reject')}>
                                <Close size={14} /> Reject
                              </button>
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
            )}
          </div>

          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 className="card-title" style={{ margin: 0 }}>AI Activity Log</h3>
                <p className="card-sub" style={{ marginTop: 2 }}>Persisted record of recent questions, explanations, and drafts ({logs.length}).</p>
              </div>
              <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => setShowLogs((v) => !v)}>
                {showLogs ? 'Hide log' : 'View log'}
              </button>
            </div>
            {showLogs && (
              logs.length === 0 ? (
                <div style={{ fontSize: 13, color: 'var(--m-muted)', marginTop: 12 }}>No AI activity recorded yet.</div>
              ) : (
                <div className="table-wrap" style={{ marginTop: 12 }}>
                  <table className="m-table">
                    <thead>
                      <tr>
                        <th>Time</th>
                        <th>Action</th>
                        <th>Model</th>
                        <th>Latency</th>
                        <th>Preview</th>
                      </tr>
                    </thead>
                    <tbody>
                      {logs.slice(0, 20).map((l, idx) => (
                        <tr key={`${l.id}-${idx}`}>
                          <td className="mono" style={{ fontSize: 11.5 }}>{String(l.occurred_at || '').slice(0, 19).replace('T', ' ')}</td>
                          <td className="mono">{l.service}</td>
                          <td className="mono">{l.model}</td>
                          <td className="mono">{l.latency_ms}ms</td>
                          <td style={{ maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{l.output_preview}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            )}
          </div>
        </div>
      )}

      {tab === 'rules' && (
        <div style={{ display: 'grid', gap: '1rem' }}>
          <div className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
            <div>
              <h3 className="card-title" style={{ margin: 0 }}>Expiry Reminder Schedule</h3>
              <p className="card-sub" style={{ marginTop: 2 }}>Automatic alerts fire before validity and claim expiry dates.</p>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              {['30 days before', '15 days before', '7 days before'].map((label) => (
                <span key={label} className="mono" style={{ fontSize: 12, padding: '4px 10px', borderRadius: 999, border: '1px solid var(--m-border)' }}>
                  {label}
                </span>
              ))}
            </div>
          </div>

          <div className="card">
            <h3 className="card-title" style={{ marginBottom: 4 }}>Active Control Rules (19)</h3>
            <p className="card-sub" style={{ marginBottom: 12 }}>Fixed rules decide pass/fail — AI never overrides these checks.</p>
            <div className="table-wrap">
              <table className="m-table">
                <thead>
                  <tr>
                    <th>Control Group</th>
                    <th>Rule IDs</th>
                    <th>What It Checks</th>
                  </tr>
                </thead>
                <tbody>
                  {CONTROL_GROUPS.map((c) => (
                    <tr key={c.group}>
                      <td style={{ fontWeight: 500 }}>{c.group}</td>
                      <td className="mono" style={{ fontSize: 12 }}>{c.rules}</td>
                      <td style={{ color: 'var(--m-muted)' }}>{c.desc}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
