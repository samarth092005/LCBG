import React, { useEffect, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import {
  CheckmarkOutline,
  Compare,
  Dashboard,
  ListBulleted,
  Logout,
  Meter,
  Notification,
  Report,
  Search,
  Settings,
} from '@carbon/icons-react';
import { apiFetch } from './api/client';
import { formatRole } from './utils/format';
import { AskDrawer } from './components/AskDrawer';
import { AuthView, SessionUser } from './components/AuthView';
import { CommandPalette } from './components/CommandPalette';
import { DetailDrawer } from './components/DetailDrawer';
import { AlertsPage } from './pages/AlertsPage';
import { InstrumentDetailPage } from './pages/InstrumentDetailPage';
import { LimitsPage } from './pages/LimitsPage';
import { OverviewPage } from './pages/OverviewPage';
import { PortfolioPage } from './pages/PortfolioPage';
import { ReconcilePage } from './pages/ReconcilePage';
import { ReportsSetupPage } from './pages/ReportsSetupPage';
import { SettingsPage } from './pages/SettingsPage';

export default function App() {
  const navigate = useNavigate();
  const location = useLocation();
  const [user, setUser] = useState<SessionUser | null>(() => {
    try {
      const token = localStorage.getItem('lcbg_token');
      const raw = localStorage.getItem('lcbg_session');
      if (!token || !raw) return null;
      return JSON.parse(raw) as SessionUser;
    } catch {
      return null;
    }
  });

  const handleLogout = () => {
    try {
      localStorage.removeItem('lcbg_token');
      localStorage.removeItem('lcbg_session');
    } catch {}
    setUser(null);
  };
  const [openAlerts, setOpenAlerts] = useState(0);
  const [cmdInsts, setCmdInsts] = useState<any[]>([]);
  const [inspect, setInspect] = useState<any | null>(null);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  const [askDeal, setAskDeal] = useState<any | null>(null);
  const [activeCase, setActiveCase] = useState<any | null>(null);
  const [toast, setToast] = useState('');

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', 'light');
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!user) return;
    apiFetch('/instruments', user.email)
      .then((d) => setCmdInsts(d.rows || []))
      .catch(() => {});
  }, [user]);

  useEffect(() => {
    if (!user) return;
    apiFetch('/alerts', user.email)
      .then((d) => setOpenAlerts((d.rows || []).filter((a: any) => a.status === 'OPEN').length))
      .catch(() => {});
  }, [user, location.pathname]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 2800);
  };

  if (!user) {
    const returnTo = location.pathname + location.search;
    return (
      <AuthView
        onAuth={(u, isNew) => {
          setUser(u);
          navigate(returnTo && returnTo !== '/' ? returnTo : (u.role === 'VIEWER' ? '/overview' : '/alerts'));
          showToast(isNew ? `Account created. Welcome, ${u.name}.` : `Signed in as ${u.name} (${u.role}).`);
        }}
      />
    );
  }

  const navItems = [
    { label: 'Overview', path: '/overview', Icon: Dashboard, active: location.pathname === '/' || location.pathname === '/overview' },
    { label: 'LC & BG Register', path: '/register', Icon: ListBulleted, active: location.pathname.startsWith('/register') || location.pathname.startsWith('/portfolio') || location.pathname.startsWith('/cases') || location.pathname.startsWith('/instruments') || location.pathname.startsWith('/deals') },
    { label: 'Action Queue', path: '/alerts', Icon: Notification, active: location.pathname.startsWith('/alerts') || location.pathname.startsWith('/tasks') || location.pathname.startsWith('/workbench'), badge: openAlerts },
    { label: 'Bank Check', path: '/reconcile', Icon: Compare, active: location.pathname.startsWith('/reconcile') },
    { label: 'Limits', path: '/limits', Icon: Meter, active: location.pathname.startsWith('/limits') },
    { label: 'Reports', path: '/reports', Icon: Report, active: location.pathname.startsWith('/reports') || location.pathname.startsWith('/setup') },
    { label: 'Settings', path: '/settings', Icon: Settings, active: location.pathname.startsWith('/settings') },
  ];

  const fmtStatus = (s?: string) =>
    String(s || '').replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

  const cmdItems = [
    ...navItems.map((n) => ({
      id: n.path,
      label: n.label,
      hint: 'Page',
      group: 'Navigation',
      action: () => navigate(n.path),
    })),
    ...['HDFC', 'SBI', 'ICICI', 'AXIS', 'KOTAK'].map((b) => ({
      id: `bank-${b}`,
      label: `${b} deals`,
      hint: 'Filter register',
      group: 'Banks',
      keywords: `bank ${b}`,
      action: () => navigate(`/register?bank=${b}`),
    })),
    ...cmdInsts.map((i) => ({
      id: `inst-${i.id}`,
      label: `${i.bank_ref_no || i.deal_no} · ${i.counterparty_name || ''}`,
      hint: `${i.bank_short || ''} · ${fmtStatus(i.status)}`,
      group: 'Deals',
      keywords: `${i.deal_no || ''} ${i.bank_ref_no || ''} ${i.bank_short || ''} ${i.counterparty_name || ''} ${i.kind || ''} ${i.status || ''}`,
      action: () => navigate(`/cases/${i.id}`),
    })),
    { id: 'closure', label: 'Register → Overdue Closure', hint: 'Recover stuck money', group: 'Actions', action: () => navigate('/register?status=OVERDUE_FOR_CLOSURE') },
    { id: 'logout', label: 'Sign out', hint: 'Session', group: 'Actions', action: handleLogout },
  ];

  const initials = user.name.split(' ').map((s) => s[0]).join('').slice(0, 2).toUpperCase();

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-brand" onClick={() => navigate('/')}>
          <span className="auth-brand-dot">TD</span>
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 600, letterSpacing: '-0.01em' }}>TradeDesk</div>
            <div className="mono" style={{ fontSize: 10, color: 'var(--m-subtle)' }}>SAP TRM · CO {user.companyCode || '1000'}</div>
          </div>
        </div>

        <nav className="sidebar-nav">
          {navItems.map(({ label, path, Icon, active, badge }) => (
            <button key={path} type="button" className={`nav-item ${active ? 'active' : ''}`} onClick={() => navigate(path)}>
              <Icon size={17} />
              <span>{label}</span>
              {badge ? <span className="nav-badge">{badge}</span> : null}
            </button>
          ))}
        </nav>

        <div className="sidebar-user">
          <div className="avatar">{initials}</div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 12.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{user.name}</div>
            <div className="mono" style={{ fontSize: 10, color: 'var(--m-subtle)' }}>{formatRole(user.role)}</div>
          </div>
          <button type="button" className="m-btn m-btn-ghost m-btn-sm" style={{ padding: '0.3rem' }} title="Sign out" onClick={handleLogout}>
            <Logout size={15} />
          </button>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <button type="button" className="cmd-trigger" onClick={() => setCmdOpen(true)}>
            <Search size={15} />
            <span>Search LC/BG number, bank, party…</span>
            <span className="cmd-kbd">Ctrl K</span>
          </button>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <button
              type="button"
              className="m-btn m-btn-soft m-btn-sm"
              onClick={() => {
                const onCaseRoute = location.pathname.startsWith('/cases/') || location.pathname.startsWith('/instruments/');
                setAskDeal(onCaseRoute && activeCase ? activeCase : null);
                setAskOpen(true);
              }}
            >
              Ask AI{activeCase && (location.pathname.startsWith('/cases/') || location.pathname.startsWith('/instruments/')) ? ` · ${activeCase.deal_no || activeCase.bank_ref_no || ''}` : ''}
            </button>
            <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => navigate('/alerts')}>
              <Notification size={15} /> {openAlerts} alerts
            </button>
          </div>
        </header>

        <main className="workspace">
          <Routes>
            <Route
              path="/"
              element={
                user.role === 'VIEWER'
                  ? <OverviewPage user={user} onNavigate={navigate} onToast={showToast} />
                  : <Navigate to="/alerts" replace />
              }
            />
            <Route path="/overview" element={<OverviewPage user={user} onNavigate={navigate} onToast={showToast} />} />
            <Route path="/tasks" element={<Navigate to="/alerts" replace />} />
            <Route path="/register" element={<PortfolioPage user={user} onInspect={setInspect} onToast={showToast} />} />
            <Route path="/portfolio" element={<Navigate to="/register" replace />} />
            <Route path="/deals" element={<Navigate to="/register?tab=deals" replace />} />
            <Route path="/workbench" element={<Navigate to="/alerts" replace />} />
            <Route path="/documents" element={<Navigate to="/register" replace />} />
            <Route
              path="/cases/:id"
              element={
                <InstrumentDetailPage
                  user={user}
                  onToast={showToast}
                  onCaseLoaded={setActiveCase}
                  onAskAi={(inst) => {
                    setAskDeal(inst);
                    setAskOpen(true);
                  }}
                />
              }
            />
            <Route
              path="/instruments/:id"
              element={
                <InstrumentDetailPage
                  user={user}
                  onToast={showToast}
                  onCaseLoaded={setActiveCase}
                  onAskAi={(inst) => {
                    setAskDeal(inst);
                    setAskOpen(true);
                  }}
                />
              }
            />
            <Route path="/limits" element={<LimitsPage user={user} onNavigate={navigate} />} />
            <Route path="/reconcile" element={<ReconcilePage user={user} onToast={showToast} />} />
            <Route path="/alerts" element={<AlertsPage user={user} onToast={showToast} />} />
            <Route path="/reports" element={<ReportsSetupPage user={user} onSwitchUser={setUser} onToast={showToast} />} />
            <Route path="/setup" element={<Navigate to="/reports" replace />} />
            <Route path="/settings" element={<SettingsPage user={user} onToast={showToast} />} />
            <Route path="*" element={<Navigate to={user.role === 'VIEWER' ? '/overview' : '/alerts'} replace />} />
          </Routes>
        </main>
      </div>

      <DetailDrawer
        inst={inspect}
        onClose={() => setInspect(null)}
        onOpenFull={(id) => navigate(`/cases/${id}`)}
        onAskAi={() => {
          setAskDeal(inspect);
          setAskOpen(true);
        }}
      />

      <CommandPalette open={cmdOpen} onClose={() => setCmdOpen(false)} items={cmdItems} />

      <AskDrawer
        open={askOpen}
        onClose={() => setAskOpen(false)}
        user={user}
        deal={askDeal}
        onClearDeal={() => setAskDeal(null)}
      />

      {toast && (
        <div className="toast-float">
          <CheckmarkOutline size={15} color="#10b981" />
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}
