import React, { useState } from 'react';
import { ArrowRight, Locked } from '@carbon/icons-react';

export interface SessionUser {
  email: string;
  name: string;
  role: string;
  companyCode?: string;
}

export const DEMO_USERS: SessionUser[] = [
  { email: 'maker@demo.local', name: 'Amit Kulkarni', role: 'MAKER', companyCode: '1000' },
  { email: 'approver@demo.local', name: 'Vikram Mehta', role: 'APPROVER', companyCode: '1000' },
  { email: 'viewer@demo.local', name: 'Kavita Shah', role: 'VIEWER', companyCode: '1000' },
];

export const AuthView: React.FC<{ onAuth: (u: SessionUser, isNew?: boolean) => void }> = ({ onAuth }) => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busyRole, setBusyRole] = useState<string | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!email.trim() || !email.includes('@')) {
      setError('Enter a valid work email address.');
      return;
    }
    if (password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }

    try {
      const API_BASE = import.meta.env.VITE_API_URL || '/api/v1';
      fetch(`${API_BASE}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), password }),
      })
        .then(async (res) => {
          if (!res.ok) {
            const err = await res.json().catch(() => ({ message: 'Invalid email or password.' }));
            setError(err.message || 'Sign in failed.');
            return;
          }
          const data = await res.json();
          const user: SessionUser = {
            email: data.user.email,
            name: data.user.name,
            role: data.user.role,
            companyCode: data.user.companyCode || undefined,
          };
          try {
            localStorage.setItem('lcbg_token', data.token);
            localStorage.setItem('lcbg_session', JSON.stringify(user));
          } catch {}
          onAuth(user, false);
        })
        .catch(() => {
          setError('Unable to reach authentication server.');
        });
    } catch {
      setError('Authentication request failed.');
    }
  };

  const quickLogin = async (u: SessionUser) => {
    setEmail(u.email);
    setError('');
    setBusyRole(u.email);
    try {
      const API_BASE = import.meta.env.VITE_API_URL || '/api/v1';
      const res = await fetch(`${API_BASE}/auth/demo-login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: u.email }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setError(err.reason || err.message || `Demo login failed (HTTP ${res.status}). Enter password manually.`);
        return;
      }
      const data = await res.json();
      const user: SessionUser = {
        email: data.user.email,
        name: data.user.name,
        role: data.user.role,
        companyCode: data.user.companyCode || undefined,
      };
      try {
        localStorage.setItem('lcbg_token', data.token);
        localStorage.setItem('lcbg_session', JSON.stringify(user));
      } catch {}
      onAuth(user, false);
    } catch (e: unknown) {
      setError(e instanceof Error ? `Unable to reach auth server: ${e.message}` : 'Unable to reach auth server.');
    } finally {
      setBusyRole(null);
    }
  };

  return (
    <div className="auth-shell">
      <section className="auth-left">
        <div className="auth-brand">
          <span className="auth-brand-dot">TD</span>
          <span>TradeDesk</span>
        </div>

        <div className="auth-hero">
          <div className="auth-eyebrow">SAP TRM · Trade Finance</div>
          <h1 className="auth-title">Find the money stuck in forgotten LCs &amp; BGs.</h1>
          <p className="auth-desc">
            A calm private-bank workspace that reconciles SAP deals, FI postings, and bank statements
            — tracking every milestone from request to bank cancellation.
          </p>

          <div className="auth-stats">
            <div className="auth-stat">
              <div className="auth-stat-lbl">Source of record</div>
              <div className="auth-stat-val">SAP TRM</div>
              <div className="auth-stat-sub">Read-only · Zero write-back</div>
            </div>
            <div className="auth-stat">
              <div className="auth-stat-lbl">Instruments</div>
              <div className="auth-stat-val">LC &amp; BG</div>
              <div className="auth-stat-sub">Issued · Received · SBLC</div>
            </div>
            <div className="auth-stat">
              <div className="auth-stat-lbl">Reconciliation</div>
              <div className="auth-stat-val">3-Way</div>
              <div className="auth-stat-sub">TRM · FI · Bank statement</div>
            </div>
            <div className="auth-stat">
              <div className="auth-stat-lbl">Bank outreach</div>
              <div className="auth-stat-val">Drafts</div>
              <div className="auth-stat-sub">Human approval required</div>
            </div>
          </div>
        </div>

        <div className="auth-foot">
          <Locked size={13} />
          <span>Read-only SAP S21 architecture · Zero write-back · Draft bank letters only</span>
        </div>
      </section>

      <section className="auth-right">
        <div className="auth-card">
          <h2 style={{ fontSize: '1.35rem', fontWeight: 500, margin: '0 0 0.25rem 0', letterSpacing: '-0.02em' }}>
            Welcome back
          </h2>
          <p style={{ fontSize: 13, color: '#6b7280', margin: '0 0 1.35rem 0' }}>
            Sign in with your assigned account to access TradeDesk.
          </p>

          {error && <div className="m-error">{error}</div>}

          <div className="quick-roles" style={{ marginTop: 0, marginBottom: '1.15rem', paddingTop: 0, borderTop: 'none', paddingBottom: '1rem', borderBottom: '1px solid #e5e7eb' }}>
            <div className="quick-roles-title">1-click demo access (no password needed)</div>
            <div className="role-pills">
              {DEMO_USERS.map((u) => {
                const label = u.role === 'MAKER' ? 'Treasury Ops' : u.role === 'APPROVER' ? 'CFO / Approver' : u.role === 'VIEWER' ? 'Auditor' : u.role.replace('_', ' ');
                const isBusy = busyRole === u.email;
                return (
                  <button
                    key={u.email}
                    type="button"
                    className="role-pill"
                    disabled={Boolean(busyRole)}
                    onClick={() => void quickLogin(u)}
                    style={{ opacity: busyRole && !isBusy ? 0.55 : 1 }}
                  >
                    {isBusy ? 'Signing in…' : label}
                  </button>
                );
              })}
            </div>
          </div>

          <form onSubmit={handleSubmit}>
            <div className="m-field">
              <label className="m-label">Work email</label>
              <input className="m-input auth-input" type="email" placeholder="name@company.com" value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>

            <div className="m-field">
              <label className="m-label">Password</label>
              <input className="m-input auth-input" type="password" placeholder="••••••••" value={password} onChange={(e) => setPassword(e.target.value)} />
            </div>

            <button type="submit" className="m-btn m-btn-primary m-btn-lg" style={{ marginTop: '0.35rem' }}>
              Sign in to TradeDesk
              <ArrowRight size={15} />
            </button>
          </form>
        </div>
      </section>
    </div>
  );
};
