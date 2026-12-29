import React, { useState } from 'react';
import { Locked, Security, UserAvatar } from '@carbon/icons-react';
import { DEMO_USERS, SessionUser } from '../components/AuthView';

type SettingsTab = 'workspace' | 'sources';

const ROLE_SUMMARY: Record<string, string> = {
  CFO: 'Full read access across all portfolios, reports, and executive approvals.',
  TREASURY_HEAD: 'Approves discrepancies, extensions, closures, and party-check overrides.',
  TREASURY: 'Uploads bank advices, manages deal evidence, and drafts bank letters.',
  FINANCE: 'Reconciles FI noted items, margin FDs, commission, and period tie-outs.',
  BUSINESS: 'Views linked POs / contracts and responds to project release requests.',
  VIEWER: 'Read-only access to dashboards and reports.',
  ADMIN: 'Manages users and data source configuration.',
};

export const SettingsPage: React.FC<{
  user: SessionUser;
  onToast?: (msg: string) => void;
}> = ({ user }) => {
  const [tab, setTab] = useState<SettingsTab>('workspace');

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-h1">Settings</h1>
          <p className="page-sub">Workspace profile and SAP S21 read-only connection</p>
        </div>
      </div>

      <div className="subtabs">
        <button type="button" className={`subtab ${tab === 'workspace' ? 'active' : ''}`} onClick={() => setTab('workspace')}>
          Workspace
        </button>
        <button type="button" className={`subtab ${tab === 'sources' ? 'active' : ''}`} onClick={() => setTab('sources')}>
          Data Sources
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
        <div className="card" style={{ maxWidth: 560 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <h3 className="card-title" style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
              <Security size={16} /> SAP S/4HANA (S21)
            </h3>
            <span
              className="pill"
              style={{
                background: 'var(--m-surface-muted)',
                color: 'var(--m-muted)',
                fontSize: 11.5,
                padding: '2px 10px',
                borderRadius: 999,
              }}
            >
              Read-only · Off
            </span>
          </div>
          <p className="card-sub" style={{ marginBottom: 12 }}>
            Live SAP S21 sync is kept off in local mode until Basis provides read-only OData credentials in the server environment (<code>config/s21_connection.yaml</code>). Use <strong>LC &amp; BG Register → Import Data</strong> for offline Excel/CSV intake.
          </p>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--m-muted)' }}>
            <Locked size={14} /> Strictly read-only (HTTP GET only). TradeVault never writes to SAP S21 or sends bank messages.
          </div>
        </div>
      )}
    </div>
  );
};
