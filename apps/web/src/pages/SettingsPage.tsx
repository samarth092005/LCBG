import React, { useEffect, useState } from 'react';
import { Checkmark, Close, Play, Renew, Settings } from '@carbon/icons-react';
import { apiFetch } from '../api/client';
import { SessionUser } from '../components/AuthView';

export const SettingsPage: React.FC<{
  user: SessionUser;
  onToast: (msg: string) => void;
}> = ({ user, onToast }) => {
  const [aiStatus, setAiStatus] = useState<any>(null);
  const [logs, setLogs] = useState<any[]>([]);
  const [proposals, setProposals] = useState<any[]>([]);
  const [simDay, setSimDay] = useState(30);
  const [simResult, setSimResult] = useState<string>('');
  const [busy, setBusy] = useState(false);

  const loadAll = () => {
    apiFetch('/agents/status', user.email).then(setAiStatus).catch(() => {});
    apiFetch('/agents/logs', user.email).then((d) => setLogs(d.rows || [])).catch(() => {});
    apiFetch('/agents/proposals', user.email).then((d) => setProposals(d.rows || [])).catch(() => {});
  };

  useEffect(() => {
    loadAll();
  }, [user.email]);

  const runSim = async () => {
    setBusy(true);
    setSimResult('');
    try {
      const res = await apiFetch('/simulator/generate', user.email, {
        method: 'POST',
        body: JSON.stringify({ as_of_day: simDay }),
      });
      if (res.ok) {
        setSimResult(`Generated day ${res.day}: ${res.files?.csv || ''} & ground truth JSON`);
        onToast(`Simulator wrote day ${res.day} inbox files.`);
      } else {
        setSimResult(res.error || 'Simulator failed.');
      }
    } catch (e: any) {
      setSimResult(e?.message || 'Simulator request failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleProposalAction = async (id: string, action: 'approve' | 'reject') => {
    try {
      await apiFetch(`/agents/proposals/${id}/${action}`, user.email, {
        method: 'POST',
        body: JSON.stringify({ note: action === 'approve' ? 'Approved in Settings queue' : 'Rejected in Settings queue' }),
      });
      onToast(`Proposal ${action}d.`);
      loadAll();
    } catch (e: any) {
      onToast(e?.message || 'Action failed');
    }
  };

  const addSampleProposal = async () => {
    try {
      await apiFetch('/agents/proposals', user.email, {
        method: 'POST',
        body: JSON.stringify({
          agent: 'WATCHER',
          proposal_type: 'CHASE_BANK_CANCEL',
          summary: 'Draft bank cancellation reminder for expired BG past claim period (requires Treasury approval).',
          confidence: 0.91,
        }),
      });
      onToast('Created AI proposal awaiting human approval.');
      loadAll();
    } catch (e: any) {
      onToast(e?.message || 'Could not create proposal');
    }
  };

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-h1" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Settings size={22} /> Settings &amp; AI Approvals
          </h1>
          <p className="page-sub">Data sources, deterministic simulator inbox, SAP S21 read-only guardrails, and human-in-the-loop AI proposal queue.</p>
        </div>
        <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={loadAll}>
          <Renew size={15} /> Refresh
        </button>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '1rem', marginBottom: '1.25rem' }}>
        <div className="card">
          <h3 className="card-title">SAP S21 Connection (Read-Only)</h3>
          <p className="card-sub" style={{ marginBottom: 10 }}>
            Strict safety policy active: <strong>GET/HEAD only</strong>. No repository writes, locks, activations, or transports.
          </p>
          <div className="mono" style={{ fontSize: 12, display: 'grid', gap: 6 }}>
            <div>S21_ENABLED: <strong>false</strong> (disabled by default)</div>
            <div>S21_READ_ONLY_ACK: <strong>false</strong></div>
            <div>Active mode: <strong>Local / Simulator</strong></div>
          </div>
        </div>

        <div className="card">
          <h3 className="card-title">Deterministic Simulator Inbox</h3>
          <p className="card-sub" style={{ marginBottom: 10 }}>
            Writes S21-shaped CSV + ground-truth JSON into <code>data/inbox/sim/</code> for any day.
          </p>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <label className="mono" style={{ fontSize: 12 }}>
              Day:{' '}
              <input
                type="number"
                min={0}
                max={500}
                value={simDay}
                onChange={(e) => setSimDay(Number(e.target.value))}
                style={{ width: 72, padding: '4px 8px', borderRadius: 6, border: '1px solid var(--m-border)' }}
              />
            </label>
            <button type="button" className="m-btn m-btn-primary m-btn-sm" disabled={busy} onClick={runSim}>
              <Play size={14} /> {busy ? 'Generating…' : 'Generate sim inbox'}
            </button>
          </div>
          {simResult && (
            <div className="mono" style={{ fontSize: 11.5, marginTop: 10, color: 'var(--m-muted)' }}>
              {simResult}
            </div>
          )}
        </div>

        <div className="card">
          <h3 className="card-title">AI Provider Status</h3>
          <div className="mono" style={{ fontSize: 12, display: 'grid', gap: 6, marginTop: 8 }}>
            <div>Provider: <strong>{aiStatus?.provider || 'loading…'}</strong></div>
            <div>Model: <strong>{aiStatus?.model || '—'}</strong></div>
            <div>Key configured: <strong>{aiStatus?.keyConfigured ? 'Yes (header-auth)' : 'No (stub mode)'}</strong></div>
            <div>Logged calls (persisted): <strong>{aiStatus?.callsLogged ?? logs.length}</strong></div>
          </div>
        </div>
      </div>

      <div className="card" style={{ marginBottom: '1.25rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <div>
            <h3 className="card-title">AI Proposal Queue (Human Approval Required)</h3>
            <p className="card-sub">AI proposes actions; Treasury / CFO approves or rejects. AI never mutates deal status directly.</p>
          </div>
          <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={addSampleProposal}>
            + Test proposal
          </button>
        </div>

        {proposals.length === 0 ? (
          <div style={{ fontSize: 13, color: 'var(--m-muted)', padding: '0.75rem 0' }}>
            No pending AI proposals. Click &ldquo;+ Test proposal&rdquo; to exercise the approval flow.
          </div>
        ) : (
          <div className="table-wrap">
            <table className="m-table">
              <thead>
                <tr>
                  <th>Agent</th>
                  <th>Type</th>
                  <th>Summary</th>
                  <th>Conf.</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {proposals.map((p) => (
                  <tr key={p.id}>
                    <td className="mono">{p.agent}</td>
                    <td className="mono">{p.proposal_type}</td>
                    <td>{p.summary}</td>
                    <td className="mono">{Math.round((p.confidence ?? 0) * 100)}%</td>
                    <td><span className="mono" style={{ fontWeight: 600 }}>{p.status}</span></td>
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
                        <span className="mono" style={{ fontSize: 11, color: 'var(--m-muted)' }}>
                          {p.reviewed_by || 'reviewed'}
                        </span>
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
        <h3 className="card-title" style={{ marginBottom: 8 }}>Recent AI Audit Log (Persisted)</h3>
        {logs.length === 0 ? (
          <div style={{ fontSize: 13, color: 'var(--m-muted)' }}>No AI calls logged yet.</div>
        ) : (
          <div className="table-wrap">
            <table className="m-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Service</th>
                  <th>Provider</th>
                  <th>Model</th>
                  <th>Latency</th>
                  <th>Preview</th>
                </tr>
              </thead>
              <tbody>
                {logs.slice(0, 20).map((l, idx) => (
                  <tr key={`${l.id}-${idx}`}>
                    <td className="mono" style={{ fontSize: 11 }}>{String(l.occurred_at || '').slice(0, 19).replace('T', ' ')}</td>
                    <td className="mono">{l.service}</td>
                    <td className="mono">{l.provider}</td>
                    <td className="mono">{l.model}</td>
                    <td className="mono">{l.latency_ms}ms</td>
                    <td style={{ maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{l.output_preview}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
