import React, { useState } from 'react';
import { ArrowRight, Locked } from '@carbon/icons-react';

export interface SessionUser {
  email: string;
  name: string;
  role: string;
  companyCode?: string;
}

export const DEMO_USERS: SessionUser[] = [
  { email: 'cfo@demo.local', name: 'Rajesh Mehta', role: 'CFO', companyCode: '1000' },
  { email: 'treasury.head@demo.local', name: 'Priya Nair', role: 'TREASURY_HEAD', companyCode: '1000' },
  { email: 'treasury1@demo.local', name: 'Amit Kulkarni', role: 'TREASURY', companyCode: '1000' },
  { email: 'finance@demo.local', name: 'Vikram Rao', role: 'FINANCE', companyCode: '1000' },
  { email: 'projects@demo.local', name: 'Sunil Patil', role: 'BUSINESS', companyCode: '1000' },
  { email: 'viewer@demo.local', name: 'Kavita Shah', role: 'VIEWER', companyCode: '1000' },
  { email: 'admin@demo.local', name: 'Admin', role: 'ADMIN', companyCode: '1000' },
];

export const AuthView: React.FC<{ onAuth: (u: SessionUser, isNew?: boolean) => void }> = ({ onAuth }) => {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [companyCode, setCompanyCode] = useState('1000');
  const [role, setRole] = useState('CFO');
  const [password, setPassword] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [error, setError] = useState('');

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
    if (mode === 'signup') {
      if (!name.trim()) {
        setError('Enter your full name.');
        return;
      }
      if (password !== confirmPw) {
        setError('Passwords do not match.');
        return;
      }
      const user: SessionUser = { email: email.trim(), name: name.trim(), role, companyCode: companyCode.trim() || '1000' };
      try { localStorage.setItem('lcbg_session', JSON.stringify(user)); } catch {}
      onAuth(user, true);
      return;
    }

    const demoMatch = DEMO_USERS.find((u) => u.email.toLowerCase() === email.trim().toLowerCase());
    const user: SessionUser = demoMatch || { email: email.trim(), name: email.split('@')[0], role: 'CFO', companyCode: '1000' };
    try { localStorage.setItem('lcbg_session', JSON.stringify(user)); } catch {}
    onAuth(user, false);
  };

  const quickLogin = (u: SessionUser) => {
    try { localStorage.setItem('lcbg_session', JSON.stringify(u)); } catch {}
    onAuth(u, false);
  };

  return (
    <div className="auth-shell">
      <section className="auth-left">
        <div className="auth-brand">
          <span className="auth-brand-dot">L</span>
          <span>LC &amp; BG Control Tower</span>
        </div>

        <div className="auth-hero">
          <div className="auth-eyebrow">SAP TRM · Trade Finance</div>
          <h1 className="auth-title">Find the money stuck in forgotten LCs &amp; BGs.</h1>
          <p className="auth-desc">
            A calm private-bank workspace that reconciles SAP deals, FI postings, and bank statements
            — tracking every milestone from request to bank cancellation.
          </p>

          {/* Exactly 4 crisp portfolio highlight cards */}
          <div className="auth-stats">
            <div className="auth-stat">
              <div className="auth-stat-lbl">Open exposure</div>
              <div className="auth-stat-val">Rs 650+ cr</div>
              <div className="auth-stat-sub">194 active instruments</div>
            </div>
            <div className="auth-stat">
              <div className="auth-stat-lbl">Overdue / stuck</div>
              <div className="auth-stat-val">Rs 31 cr</div>
              <div className="auth-stat-sub">Commission leaking daily</div>
            </div>
            <div className="auth-stat">
              <div className="auth-stat-lbl">Top bank limit</div>
              <div className="auth-stat-val">92.5%</div>
              <div className="auth-stat-sub">ICICI BG sub-limit</div>
            </div>
            <div className="auth-stat">
              <div className="auth-stat-lbl">Recon coverage</div>
              <div className="auth-stat-val">R1–R6</div>
              <div className="auth-stat-sub">TRM · FI · Bank matched</div>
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
          <div className="seg-toggle">
            <button type="button" className={`seg-btn ${mode === 'signin' ? 'active' : ''}`} onClick={() => { setMode('signin'); setError(''); }}>Sign In</button>
            <button type="button" className={`seg-btn ${mode === 'signup' ? 'active' : ''}`} onClick={() => { setMode('signup'); setError(''); }}>Sign Up</button>
          </div>

          <h2 style={{ fontSize: '1.35rem', fontWeight: 500, margin: '0 0 0.25rem 0', letterSpacing: '-0.02em' }}>
            {mode === 'signin' ? 'Welcome back' : 'Create your workspace account'}
          </h2>
          <p style={{ fontSize: 13, color: '#6b7280', margin: '0 0 1.35rem 0' }}>
            {mode === 'signin' ? 'Sign in to access your role-scoped Control Tower.' : 'Set up your profile with company code and role permissions.'}
          </p>

          {error && <div className="m-error">{error}</div>}

          <form onSubmit={handleSubmit}>
            {mode === 'signup' && (
              <div className="m-field">
                <label className="m-label">Full name</label>
                <input className="m-input auth-input" placeholder="e.g. Ananya Sharma" value={name} onChange={(e) => setName(e.target.value)} />
              </div>
            )}

            <div className="m-field">
              <label className="m-label">Work email</label>
              <input className="m-input auth-input" type="email" placeholder="name@company.com" value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>

            {mode === 'signup' && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.4fr', gap: '0.75rem' }}>
                <div className="m-field">
                  <label className="m-label">Company code</label>
                  <input className="m-input auth-input mono" value={companyCode} onChange={(e) => setCompanyCode(e.target.value)} />
                </div>
                <div className="m-field">
                  <label className="m-label">Role</label>
                  <select className="m-select auth-input" value={role} onChange={(e) => setRole(e.target.value)}>
                    <option value="CFO">CFO</option>
                    <option value="TREASURY_HEAD">Treasury Head</option>
                    <option value="TREASURY">Treasury Ops</option>
                    <option value="FINANCE">Finance Controller</option>
                    <option value="BUSINESS">Business User</option>
                    <option value="VIEWER">Viewer</option>
                  </select>
                </div>
              </div>
            )}

            <div className="m-field">
              <label className="m-label">Password</label>
              <input className="m-input auth-input" type="password" placeholder="••••••••" value={password} onChange={(e) => setPassword(e.target.value)} />
            </div>

            {mode === 'signup' && (
              <div className="m-field">
                <label className="m-label">Confirm password</label>
                <input className="m-input auth-input" type="password" placeholder="••••••••" value={confirmPw} onChange={(e) => setConfirmPw(e.target.value)} />
              </div>
            )}

            <button type="submit" className="m-btn m-btn-primary m-btn-lg" style={{ marginTop: '0.35rem' }}>
              {mode === 'signin' ? 'Sign in to Control Tower' : 'Create account & enter'}
              <ArrowRight size={15} />
            </button>
          </form>

          <div className="quick-roles">
            <div className="quick-roles-title">Quick demo access</div>
            <div className="role-pills">
              {DEMO_USERS.map((u) => (
                <button key={u.email} type="button" className="role-pill" onClick={() => quickLogin(u)}>
                  {u.role.replace('_', ' ')}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
