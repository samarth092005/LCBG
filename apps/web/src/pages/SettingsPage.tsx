import React, { useCallback, useEffect, useState } from 'react';
import { Locked, Renew, Security, UserAvatar } from '@carbon/icons-react';
import { apiFetch } from '../api/client';
import { SessionUser } from '../components/AuthView';
import { formatRole } from '../utils/format';

type SettingsTab = 'workspace' | 'sources';

const ROLE_SUMMARY: Record<string, string> = {
  TREASURY: 'Handles requests, uploads, bank events, checks, reconciliation, and closures within DoA band.',
  MAKER: 'Handles requests, uploads, bank events, checks, reconciliation, and closures within DoA band.',
  APPROVER: 'Vikram Mehta — approves requests above the DoA band via approval link or side panel.',
};

const SETTING_META: Array<{ key: string; label: string; type: 'number' | 'boolean'; defaultValue: number | boolean }> = [
  { key: 'signoff_max_open_break_inr', label: 'Sign-off max open break (₹)', type: 'number', defaultValue: 100000 },
  { key: 'recon_tolerance_inr', label: 'Recon tolerance (₹)', type: 'number', defaultValue: 1000 },
  { key: 'dlp_days', label: 'Default DLP days', type: 'number', defaultValue: 90 },
  { key: 'default_bg_margin_pct', label: 'Default BG margin (%)', type: 'number', defaultValue: 10 },
  { key: 'default_lc_margin_pct', label: 'Default LC margin (%)', type: 'number', defaultValue: 15 },
  { key: 'alert_expiry_days', label: 'Expiry alert window (days)', type: 'number', defaultValue: 30 },
  { key: 'alert_claim_days', label: 'Claim alert window (days)', type: 'number', defaultValue: 15 },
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
  const [s21Samples, setS21Samples] = useState<{ selected: string; cols: string[]; summary: Array<{ key: string; label: string; count: number }>; rows: Record<string, any>[] } | null>(null);
  const [s21Dataset, setS21Dataset] = useState<string>('house_banks');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isApprover = true; // Deploy 2 §B: single Treasury user manages workspace & approval policy

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    const errors: string[] = [];

    const [usersRes, settingsRes, s21Res, samplesRes] = await Promise.allSettled([
      apiFetch('/admin/users', user.email),
      apiFetch('/admin/settings', user.email),
      apiFetch('/admin/s21-status', user.email),
      apiFetch(`/admin/s21-samples?dataset=${encodeURIComponent(s21Dataset)}`, user.email),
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

    if (samplesRes.status === 'fulfilled') setS21Samples(samplesRes.value);

    if (errors.length > 0) setError(errors.join(' · '));
    setLoading(false);
  }, [user.email, s21Dataset]);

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
          <p className="page-sub">Workspace roles, system rules &amp; SAP S21 read-only status</p>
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
                  <strong>{formatRole(user.role)}</strong>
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
              <h3 className="card-title">Users</h3>
              <p className="card-sub" style={{ marginBottom: 12 }}>One working login (Treasury) + approval by link (no login).</p>
              <div style={{ display: 'grid', gap: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13, paddingBottom: 6, borderBottom: '1px solid var(--m-border)' }}>
                  <div>
                    <div style={{ fontWeight: 500 }}>Amit Kulkarni</div>
                    <div style={{ fontSize: 11.5, color: 'var(--m-muted)' }}>maker@demo.local</div>
                  </div>
                  <span className="m-chip m-chip-ok">Treasury</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13, paddingBottom: 6 }}>
                  <div>
                    <div style={{ fontWeight: 500 }}>{settings.approver_name || 'Vikram Mehta'}</div>
                    <div style={{ fontSize: 11.5, color: 'var(--m-muted)' }}>Approval link / side panel · no login</div>
                  </div>
                  <span className="m-chip m-chip-neutral">Reviewer (link)</span>
                </div>
              </div>
            </div>
          </div>

          {/* Deploy 2 §C: Approval Policy Card */}
          <div className="card">
            <h3 className="card-title">Approvals</h3>
            <p className="card-sub" style={{ marginBottom: 12 }}>
              Controls when decisions (including R11 cancellation check) self-confirm vs route to {settings.approver_name || 'Vikram Mehta'}.
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.75rem', alignItems: 'end' }}>
              <div>
                <div className="card-sub" style={{ marginBottom: 4 }}>Approval policy</div>
                <select
                  className="m-select"
                  value={String(settings.approval_policy || 'ABOVE_AMOUNT')}
                  onChange={async (e) => {
                    const val = e.target.value;
                    await apiFetch('/admin/settings/approval_policy', user.email, { method: 'PUT', body: JSON.stringify({ value: val }) });
                    setSettings((s) => ({ ...s, approval_policy: val }));
                    onToast?.(`Approval policy set to ${val}`);
                  }}
                >
                  <option value="OFF">Off (self-confirm all)</option>
                  <option value="ABOVE_AMOUNT">Above amount (default)</option>
                  <option value="ALWAYS">Always (route all to Vikram Mehta)</option>
                </select>
              </div>
              <div>
                <div className="card-sub" style={{ marginBottom: 4 }}>DoA band threshold (₹)</div>
                <input
                  className="m-input mono"
                  type="number"
                  defaultValue={Number(settings.approval_doa_inr ?? 25000000)}
                  onBlur={async (e) => {
                    const num = Number(e.target.value || 25000000);
                    await apiFetch('/admin/settings/approval_doa_inr', user.email, { method: 'PUT', body: JSON.stringify({ value: num }) });
                    setSettings((s) => ({ ...s, approval_doa_inr: num }));
                    onToast?.(`DoA band updated to ₹${num.toLocaleString('en-IN')}`);
                  }}
                />
              </div>
              <div>
                <div className="card-sub" style={{ marginBottom: 4 }}>Designated reviewer</div>
                <input
                  className="m-input"
                  type="text"
                  defaultValue={String(settings.approver_name || 'Vikram Mehta')}
                  onBlur={async (e) => {
                    const nm = e.target.value.trim() || 'Vikram Mehta';
                    await apiFetch('/admin/settings/approver_name', user.email, { method: 'PUT', body: JSON.stringify({ value: nm }) });
                    setSettings((s) => ({ ...s, approver_name: nm }));
                    onToast?.(`Approver set to ${nm}`);
                  }}
                />
              </div>
            </div>
          </div>

          <details className="card">
            <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 13.5 }}>Advanced (Thresholds &amp; Rules)</summary>
            <div style={{ display: 'grid', gap: 8, marginTop: 12 }}>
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
          </details>

          <details className="card">
            <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 13.5 }}>Demo Tools</summary>
            <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', marginTop: 12 }}>
              <button
                type="button"
                className="m-btn m-btn-soft m-btn-sm"
                onClick={async () => {
                  try {
                    const r = await apiFetch('/admin/demo/advance-clock', user.email, {
                      method: 'POST',
                      body: JSON.stringify({ days: 7 }),
                    });
                    onToast?.(`Clock moved to ${r.as_of} (${r.moved_count} case(s) triggered).`);
                  } catch (e: unknown) {
                    onToast?.(e instanceof Error ? e.message : 'Clock advance failed');
                  }
                }}
              >
                Advance clock +7d
              </button>
              <button
                type="button"
                className="m-btn m-btn-ghost m-btn-sm"
                onClick={async () => {
                  try {
                    await apiFetch('/admin/demo/reset', user.email, { method: 'POST' });
                    onToast?.('Demo data reset to 100 scenarios.');
                    window.location.reload();
                  } catch (e: unknown) {
                    onToast?.(e instanceof Error ? e.message : 'Reset failed');
                  }
                }}
              >
                Reset demo (100 scenarios)
              </button>
            </div>
          </details>
        </div>
      )}

      {tab === 'sources' && (
        <div style={{ display: 'grid', gap: '1rem' }}>
          <div className="card" style={{ maxWidth: 620 }}>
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
              <Locked size={14} /> Strictly read-only (HTTP GET only). TradeDesk never writes to SAP S21 or sends bank messages.
            </div>
          </div>

          <div className="card" style={{ maxWidth: 620 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <h3 className="card-title" style={{ margin: 0 }}>Per-Dataset Source Mode</h3>
              <span style={{ fontSize: 11.5, color: 'var(--m-muted)' }}>MOCK · EXCEL · S21</span>
            </div>
            <div style={{ display: 'grid', gap: 8 }}>
              {[
                { key: 'lc_deals', label: 'LC Deals' },
                { key: 'bg_deals', label: 'BG Deals' },
                { key: 'po', label: 'Purchase Orders (PO)' },
                { key: 'so', label: 'Sales Orders (SO)' },
                { key: 'bp', label: 'Business Partners (BP)' },
                { key: 'statements', label: 'Bank Statements' },
              ].map((ds) => {
                const modesObj = (settings.dataset_modes && typeof settings.dataset_modes === 'object') ? settings.dataset_modes : {};
                const current = String(modesObj[ds.key] || 'MOCK');
                return (
                  <div key={ds.key} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingBottom: 6, borderBottom: '1px solid var(--m-border)' }}>
                    <span style={{ fontSize: 12.5 }}>{ds.label}</span>
                    {isApprover ? (
                      <select
                        className="m-input mono"
                        style={{ width: 120 }}
                        value={current}
                        disabled={savingKey === 'dataset_modes'}
                        onChange={async (e) => {
                          const nextVal = { ...modesObj, [ds.key]: e.target.value };
                          setSavingKey('dataset_modes');
                          try {
                            await apiFetch('/admin/settings/dataset_modes', user.email, {
                              method: 'PUT',
                              body: JSON.stringify({ value: nextVal }),
                            });
                            setSettings((prev) => ({ ...prev, dataset_modes: nextVal }));
                            onToast?.(`${ds.label} mode set to ${e.target.value}`);
                          } catch (err: any) {
                            onToast?.(err?.message || 'Failed to update dataset mode');
                          } finally {
                            setSavingKey(null);
                          }
                        }}
                      >
                        <option value="MOCK">MOCK</option>
                        <option value="EXCEL">EXCEL</option>
                        <option value="S21">S21</option>
                      </select>
                    ) : (
                      <strong className="mono" style={{ fontSize: 12 }}>{current}</strong>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {s21Samples && s21Samples.summary.some((item) => item.count > 0) && (
            <div className="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 8, flexWrap: 'wrap', gap: 8 }}>
                <h3 className="card-title" style={{ margin: 0 }}>S21 Pulled Snapshot</h3>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
                {s21Samples.summary.filter((i) => i.count > 0).map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className={`m-btn m-btn-sm ${s21Dataset === item.key ? 'm-btn-primary' : 'm-btn-soft'}`}
                    onClick={() => setS21Dataset(item.key)}
                  >
                    {item.label} <span className="mono" style={{ opacity: 0.85 }}>({item.count})</span>
                  </button>
                ))}
              </div>
              <div style={{ overflowX: 'auto', maxHeight: 340, overflowY: 'auto' }}>
                <table className="m-table">
                  <thead><tr>{s21Samples.cols.map((c) => <th key={c}>{c}</th>)}</tr></thead>
                  <tbody>
                    {s21Samples.rows.map((r, i) => (
                      <tr key={i}>{s21Samples.cols.map((c) => <td key={c} className="mono" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{r[c] !== null && r[c] !== undefined && String(r[c]) !== '' ? String(r[c]) : '—'}</td>)}</tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
