import React, { useCallback, useEffect, useState } from 'react';
import { Locked, Renew, Security, UserAvatar } from '@carbon/icons-react';
import { apiFetch } from '../api/client';
import { SessionUser } from '../components/AuthView';

type SettingsTab = 'workspace' | 'sources' | 'audit';

const ROLE_SUMMARY: Record<string, string> = {
  MAKER: 'Daily operations: creates LC/BG requests, uploads bank advices & statements, drafts chase letters, confirms completion, and records cancellation events.',
  APPROVER: 'Approves all 5 gates, confirms/rejects cancellations & received BG verifications, accepts recon breaks, signs off periods, updates settings, and manages facility limits.',
  VIEWER: 'Read-only access to dashboards, register, and reports.',
};

const SETTING_META: Array<{ key: string; label: string; type: 'number' | 'boolean'; defaultValue: number | boolean }> = [
  { key: 'signoff_max_open_break_inr', label: 'Sign-off max open break (₹)', type: 'number', defaultValue: 100000 },
  { key: 'recon_tolerance_inr', label: 'Recon tolerance (₹)', type: 'number', defaultValue: 1000 },
  { key: 'dlp_days', label: 'Default DLP days', type: 'number', defaultValue: 90 },
  { key: 'default_bg_margin_pct', label: 'Default BG margin (%)', type: 'number', defaultValue: 10 },
  { key: 'alert_expiry_days', label: 'Expiry alert window (days)', type: 'number', defaultValue: 30 },
  { key: 'alert_claim_days', label: 'Claim alert window (days)', type: 'number', defaultValue: 15 },
  { key: 'agents_enabled', label: 'AI assistants enabled', type: 'boolean', defaultValue: false },
];

export const SettingsPage: React.FC<{
  user: SessionUser;
  onToast?: (msg: string) => void;
}> = ({ user, onToast }) => {
  const [tab, setTab] = useState<SettingsTab>('workspace');
  const [users, setUsers] = useState<any[]>([]);
  const [settings, setSettings] = useState<Record<string, any>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [s21, setS21] = useState<any>(null);
  const [ready, setReady] = useState<any>(null);
  const [auditRows, setAuditRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isApprover = user.role === 'APPROVER';

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    const errors: string[] = [];

    const [usersRes, settingsRes, s21Res, readyRes, auditRes] = await Promise.allSettled([
      apiFetch('/admin/users', user.email),
      apiFetch('/admin/settings', user.email),
      apiFetch('/admin/s21-status', user.email),
      apiFetch('/ready', user.email),
      apiFetch('/admin/audit-log?limit=50', user.email),
    ]);

    if (usersRes.status === 'fulfilled') setUsers(usersRes.value.rows || []);
    else errors.push(`Users: ${usersRes.reason?.message || 'failed'}`);

    if (settingsRes.status === 'fulfilled') {
      const map = settingsRes.value && typeof settingsRes.value === 'object' ? settingsRes.value : {};
      setSettings(map);
      const nextDrafts: Record<string, string> = {};
      for (const m of SETTING_META) {
        const val = map[m.key] !== undefined ? map[m.key] : m.defaultValue;
        nextDrafts[m.key] = String(val);
      }
      setDrafts(nextDrafts);
    } else {
      errors.push(`Settings: ${settingsRes.reason?.message || 'failed'}`);
    }

    if (s21Res.status === 'fulfilled') setS21(s21Res.value);
    else {
      setS21({ _error: s21Res.reason?.message || 'unreachable' });
      errors.push(`S21 status: ${s21Res.reason?.message || 'failed'}`);
    }

    if (readyRes.status === 'fulfilled') setReady(readyRes.value);
    else setReady({ status: 'unreachable' });

    if (auditRes.status === 'fulfilled') setAuditRows(auditRes.value.rows || []);
    else errors.push(`Audit log: ${auditRes.reason?.message || 'failed'}`);

    if (errors.length > 0) setError(errors.join(' · '));
    setLoading(false);
  }, [user.email]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveSetting = async (key: string, type: 'number' | 'boolean') => {
    setSavingKey(key);
    try {
      const raw = drafts[key];
      const value = type === 'boolean' ? raw === 'true' : Number(raw);
      if (type === 'number' && !Number.isFinite(value)) {
        throw new Error('Please enter a valid number.');
      }
      await apiFetch(`/admin/settings/${key}`, user.email, {
        method: 'PUT',
        body: JSON.stringify({ value }),
      });
      setSettings((prev) => ({ ...prev, [key]: value }));
      onToast?.(`Saved ${key} = ${String(value)}`);
    } catch (e: any) {
      onToast?.(e?.message || `Failed to save ${key}`);
    } finally {
      setSavingKey(null);
    }
  };

  const s21BadgeText = !s21
    ? 'Checking…'
    : s21._error
      ? 'Status unavailable'
      : s21.s21_enabled
        ? 'Read-only · Enabled'
        : 'Read-only · Off';

  const s21BadgeBg = s21?._error
    ? 'var(--m-rose-soft)'
    : s21?.s21_enabled
      ? 'var(--m-emerald-soft, rgba(5,150,105,0.12))'
      : 'var(--m-surface-muted)';
  const s21BadgeColor = s21?._error
    ? 'var(--m-rose)'
    : s21?.s21_enabled
      ? '#059669'
      : 'var(--m-muted)';

  return (
    <div>
      <div className="page-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
        <div>
          <h1 className="page-h1">Settings</h1>
          <p className="page-sub">Workspace roles, system rules, SAP S21 read-only status &amp; audit trail</p>
        </div>
        <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={() => void loadAll()} disabled={loading}>
          <Renew size={14} /> {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {error && (
        <div
          className="card"
          style={{
            marginBottom: '1rem',
            padding: '0.65rem 0.9rem',
            background: 'var(--m-rose-soft)',
            color: 'var(--m-rose)',
            fontSize: 12.5,
          }}
        >
          Could not load some settings data: {error}
        </div>
      )}

      <div className="subtabs">
        <button type="button" className={`subtab ${tab === 'workspace' ? 'active' : ''}`} onClick={() => setTab('workspace')}>
          Workspace
        </button>
        <button type="button" className={`subtab ${tab === 'sources' ? 'active' : ''}`} onClick={() => setTab('sources')}>
          Data Sources
        </button>
        <button type="button" className={`subtab ${tab === 'audit' ? 'active' : ''}`} onClick={() => setTab('audit')}>
          Audit Log ({auditRows.length})
        </button>
      </div>

      {tab === 'workspace' && (
        <div style={{ display: 'grid', gap: '1rem' }}>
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
                {user.companyCode && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', paddingBottom: 6, borderBottom: '1px solid var(--m-border)' }}>
                    <span style={{ color: 'var(--m-muted)' }}>Company Code</span>
                    <strong className="mono">{user.companyCode}</strong>
                  </div>
                )}
                <div style={{ fontSize: 12.5, color: 'var(--m-muted)', paddingTop: 4 }}>
                  {ROLE_SUMMARY[user.role] || 'Standard workspace access.'}
                </div>
              </div>
            </div>

            <div className="card">
              <h3 className="card-title">Team Roles ({users.length})</h3>
              <p className="card-sub" style={{ marginBottom: 12 }}>3-role model: Maker, Approver, Viewer (maker ≠ checker).</p>
              <div style={{ display: 'grid', gap: 8 }}>
                {users.length === 0 ? (
                  <div style={{ fontSize: 12.5, color: 'var(--m-muted)' }}>No users returned from API.</div>
                ) : users.map((u) => (
                  <div key={u.email || u.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13, paddingBottom: 6, borderBottom: '1px solid var(--m-border)' }}>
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

          <div className="card">
            <h3 className="card-title">System Settings</h3>
            <p className="card-sub" style={{ marginBottom: 12 }}>
              {isApprover
                ? 'Approver can update allow-listed thresholds. Every change is logged to the audit trail.'
                : 'Read-only view. Only APPROVER can change system settings.'}
            </p>
            <div style={{ display: 'grid', gap: 8 }}>
              {SETTING_META.map((m) => {
                const currentVal = settings[m.key] !== undefined ? settings[m.key] : m.defaultValue;
                return (
                  <div
                    key={m.key}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 12,
                      fontSize: 13,
                      paddingBottom: 8,
                      borderBottom: '1px solid var(--m-border)',
                      flexWrap: 'wrap',
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 500 }}>{m.label}</div>
                      <div className="mono" style={{ fontSize: 11, color: 'var(--m-muted)' }}>{m.key}</div>
                    </div>
                    {isApprover ? (
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        {m.type === 'boolean' ? (
                          <select
                            className="m-input"
                            style={{ width: 110 }}
                            value={drafts[m.key] ?? String(currentVal)}
                            onChange={(e) => setDrafts((prev) => ({ ...prev, [m.key]: e.target.value }))}
                          >
                            <option value="true">true</option>
                            <option value="false">false</option>
                          </select>
                        ) : (
                          <input
                            type="number"
                            className="m-input mono"
                            style={{ width: 130 }}
                            value={drafts[m.key] ?? String(currentVal)}
                            onChange={(e) => setDrafts((prev) => ({ ...prev, [m.key]: e.target.value }))}
                          />
                        )}
                        <button
                          type="button"
                          className="m-btn m-btn-soft m-btn-sm"
                          disabled={savingKey === m.key}
                          onClick={() => void handleSaveSetting(m.key, m.type)}
                        >
                          {savingKey === m.key ? 'Saving…' : 'Save'}
                        </button>
                      </div>
                    ) : (
                      <strong className="mono">{String(currentVal)}</strong>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {tab === 'sources' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '1rem' }}>
          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <h3 className="card-title" style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
                <Security size={16} /> SAP S/4HANA (S21)
              </h3>
              <span
                className="pill"
                style={{
                  background: s21BadgeBg,
                  color: s21BadgeColor,
                  fontSize: 11.5,
                  padding: '2px 10px',
                  borderRadius: 999,
                }}
              >
                {s21BadgeText}
              </span>
            </div>
            {s21 && !s21._error && (
              <div style={{ display: 'grid', gap: 6, fontSize: 12.5, marginBottom: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', paddingBottom: 5, borderBottom: '1px solid var(--m-border)' }}>
                  <span style={{ color: 'var(--m-muted)' }}>Source Mode</span>
                  <strong className="mono">{s21.source_mode}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', paddingBottom: 5, borderBottom: '1px solid var(--m-border)' }}>
                  <span style={{ color: 'var(--m-muted)' }}>Database</span>
                  <strong className="mono">{s21.db_connected ? 'PostgreSQL (live)' : 'Snapshot mode'}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', paddingBottom: 5, borderBottom: '1px solid var(--m-border)' }}>
                  <span style={{ color: 'var(--m-muted)' }}>SAP Client</span>
                  <strong className="mono">{s21.s21_client}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', paddingBottom: 5, borderBottom: '1px solid var(--m-border)' }}>
                  <span style={{ color: 'var(--m-muted)' }}>As-of Date</span>
                  <strong className="mono">{s21.as_of || '—'}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', paddingBottom: 5, borderBottom: '1px solid var(--m-border)' }}>
                  <span style={{ color: 'var(--m-muted)' }}>Last Successful Sync</span>
                  <strong className="mono">{s21.last_sync_at ? String(s21.last_sync_at).slice(0, 19).replace('T', ' ') : 'Never'}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', paddingBottom: 5, borderBottom: '1px solid var(--m-border)' }}>
                  <span style={{ color: 'var(--m-muted)' }}>Read-only Ack</span>
                  <strong className="mono">{s21.s21_read_only_ack ? 'true' : 'false'}</strong>
                </div>
              </div>
            )}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--m-muted)' }}>
              <Locked size={14} /> Strictly read-only (HTTP GET only). TradeVault never writes to SAP S21 or sends bank messages.
            </div>
          </div>

          <div className="card">
            <h3 className="card-title" style={{ marginBottom: 10 }}>Rule Engine &amp; Runtime</h3>
            <div style={{ display: 'grid', gap: 6, fontSize: 12.5 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', paddingBottom: 5, borderBottom: '1px solid var(--m-border)' }}>
                <span style={{ color: 'var(--m-muted)' }}>API Status</span>
                <strong className="mono">{ready?.status || 'Checking…'}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', paddingBottom: 5, borderBottom: '1px solid var(--m-border)' }}>
                <span style={{ color: 'var(--m-muted)' }}>Engine Mode</span>
                <strong className="mono">{ready?.engine?.mode || '—'}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', paddingBottom: 5, borderBottom: '1px solid var(--m-border)' }}>
                <span style={{ color: 'var(--m-muted)' }}>Engine Health</span>
                <strong className="mono">{ready?.engine ? (ready.engine.ok ? 'OK' : 'DOWN') : '—'}</strong>
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'audit' && (
        <div className="card">
          <h3 className="card-title">Recent Audit Log</h3>
          <p className="card-sub" style={{ marginBottom: 12 }}>Last {auditRows.length} workspace events (latest first).</p>
          {auditRows.length === 0 ? (
            <div style={{ fontSize: 12.5, color: 'var(--m-muted)' }}>No audit events recorded yet.</div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table className="m-table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Event</th>
                    <th>Entity</th>
                    <th>Actor</th>
                  </tr>
                </thead>
                <tbody>
                  {auditRows.map((row, idx) => (
                    <tr key={row.id || idx}>
                      <td className="mono" style={{ fontSize: 11.5, whiteSpace: 'nowrap' }}>
                        {String(row.occurred_at || '').slice(0, 19).replace('T', ' ') || '—'}
                      </td>
                      <td className="mono" style={{ fontSize: 11.5 }}>{row.event_type || '—'}</td>
                      <td className="mono" style={{ fontSize: 11.5 }}>
                        {row.entity_type || ''}{row.entity_id ? `:${row.entity_id}` : ''}
                      </td>
                      <td style={{ fontSize: 12 }}>{row.actor_email || row.actor_id || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
