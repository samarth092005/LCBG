import React, { useEffect, useState } from 'react';
import { apiFetch } from '../api/client';
import { SessionUser } from '../components/AuthView';
import { BankBadge } from '../components/BankBadge';
import { StatusPill } from '../components/StatusPill';
import { formatDate, formatInrShort } from '../utils/format';

export const OverviewPage: React.FC<{
  user: SessionUser;
  onNavigate: (path: string) => void;
  onToast?: (msg: string) => void;
}> = ({ user, onNavigate }) => {
  const [data, setData] = useState<any>(null);
  const [business, setBusiness] = useState('All');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    const q = business !== 'All' ? `?business=${encodeURIComponent(business)}` : '';
    apiFetch(`/dashboard/summary${q}`, user.email)
      .then(setData)
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : 'Failed to load overview data.');
      });
  }, [user.email, business]);

  if (error && !data) {
    return (
      <div className="card" style={{ padding: '1.25rem', color: 'var(--m-rose)', background: 'var(--m-rose-soft)' }}>
        Could not load overview: {error}
      </div>
    );
  }

  if (!data) {
    return (
      <div>
        <div className="skel" style={{ height: 36, width: 240, marginBottom: 24 }} />
        <div className="kpi-sub-grid">
          <div className="skel" style={{ height: 110 }} />
          <div className="skel" style={{ height: 110 }} />
          <div className="skel" style={{ height: 110 }} />
          <div className="skel" style={{ height: 110 }} />
        </div>
      </div>
    );
  }

  const t = data.tiles;
  const openTotal = t.openExposure.bgValueInr + t.openExposure.lcValueInr;
  const maxStatus = Math.max(1, ...(data.statusMix || []).map((s: any) => s.count));
  const weeks: Array<{ w: string; bg: number; lc: number }> = data.expiryLadder || [];
  const maxWeek = Math.max(1, ...weeks.map((wk) => wk.bg + wk.lc));
  const syncLabel = data.lastSyncAt
    ? new Date(data.lastSyncAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
    : 'Not synced';

  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-h1">{greeting}, {user.name.split(' ')[0]}</h1>
          <p className="page-sub">
            As of {formatDate(data.asOf)} · Synced {syncLabel}
            {user.companyCode ? ` · Company ${user.companyCode}` : ''}
          </p>
        </div>
        {(data.businesses || []).length > 0 && (
          <div className="subtabs" style={{ marginBottom: 0 }}>
            {['All', ...(data.businesses || [])].map((b: string) => (
              <button
                key={b}
                type="button"
                className={`subtab ${business === b ? 'active' : ''}`}
                onClick={() => setBusiness(b)}
              >
                {b}
              </button>
            ))}
          </div>
        )}
      </div>

      {error && (
        <div className="m-error" style={{ marginBottom: '1rem' }}>
          {error}
        </div>
      )}

      {/* 4 Focused KPIs */}
      <div className="kpi-sub-grid" style={{ marginBottom: '1.25rem' }}>
        <div className="mini-kpi" style={{ cursor: 'pointer' }} onClick={() => onNavigate('/register')}>
          <div className="card-sub">Open exposure</div>
          <div className="mini-kpi-val">{formatInrShort(openTotal)}</div>
          <div className="card-sub">
            {t.openExposure.bgCount} BGs · {t.openExposure.lcCount} LCs
          </div>
        </div>

        <div
          className="mini-kpi"
          style={{ cursor: 'pointer' }}
          onClick={() => onNavigate('/register?tab=bgs_issued&status=OVERDUE_FOR_CLOSURE')}
        >
          <div className="card-sub">Overdue to free</div>
          <div className="mini-kpi-val" style={{ color: 'var(--m-rose)' }}>
            {formatInrShort(t.overdueForClosure.valueInr)}
          </div>
          <div className="card-sub">
            {t.overdueForClosure.count} overdue · {formatInrShort(t.overdueForClosure.commissionWastedInr)} wasted
          </div>
        </div>

        <div className="mini-kpi" style={{ cursor: 'pointer' }} onClick={() => onNavigate('/limits')}>
          <div className="card-sub">Overall limit used</div>
          <div className="mini-kpi-val">{t.limitUsed.overallPct}%</div>
          <div className="card-sub">
            {t.limitUsed.topSubLimit?.bank} {t.limitUsed.topSubLimit?.type} at {t.limitUsed.topSubLimit?.pct}%
          </div>
        </div>

        <div className="mini-kpi" style={{ cursor: 'pointer' }} onClick={() => onNavigate('/reconcile')}>
          <div className="card-sub">Open recon breaks</div>
          <div className="mini-kpi-val">{t.reconciliation.openBreaks} open</div>
          <div className="card-sub">
            {formatInrShort(t.reconciliation.valueInr)} · oldest {t.reconciliation.oldestDays}d
          </div>
        </div>
      </div>

      {/* 2 Side-by-Side Charts */}
      <div className="grid-2" style={{ marginBottom: '1.25rem' }}>
        <div className="card">
          <div className="card-head">
            <h3 className="card-title">Exposure vs limit by bank</h3>
            <span className="card-sub">Click bank → Limits</span>
          </div>
          {(data.exposureByBank || []).map((b: any) => {
            const bgPct = b.bgLimitInr ? Math.min(100, (b.bgUsedInr / b.bgLimitInr) * 100) : 0;
            const lcPct = b.lcLimitInr ? Math.min(100, (b.lcUsedInr / b.lcLimitInr) * 100) : 0;
            return (
              <div
                key={b.bank}
                style={{ padding: '0.6rem 0', borderBottom: '1px solid var(--m-border)', cursor: 'pointer' }}
                onClick={() => onNavigate('/limits')}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <BankBadge code={b.bank} />
                  <span className="mono" style={{ fontSize: 11.5, color: bgPct >= 90 ? 'var(--m-rose)' : 'var(--m-muted)' }}>
                    BG {bgPct.toFixed(1)}% · LC {lcPct.toFixed(1)}%
                  </span>
                </div>
                <div className="bar-track">
                  <div className="bar-fill" style={{ width: `${bgPct}%`, background: bgPct >= 90 ? 'var(--m-rose)' : 'var(--m-bg)' }} />
                  <div className="bar-mark" style={{ left: '90%' }} />
                </div>
                <div className="bar-track">
                  <div className="bar-fill" style={{ width: `${lcPct}%`, background: 'var(--m-lc)' }} />
                  <div className="bar-mark" style={{ left: '90%' }} />
                </div>
              </div>
            );
          })}
        </div>

        <div className="card">
          <div className="card-head">
            <h3 className="card-title">Expiry ladder (next 10 weeks)</h3>
            <span className="card-sub">BG indigo · LC sky</span>
          </div>
          <div className="expiry-chart">
            {weeks.map((wk) => {
              const tot = wk.bg + wk.lc;
              return (
                <div
                  key={wk.w}
                  className="expiry-col"
                  onClick={() => onNavigate('/register')}
                  title={`${wk.w}: BG ₹${wk.bg} cr · LC ₹${wk.lc} cr`}
                >
                  <div className="expiry-stack" style={{ height: `${tot > 0 ? Math.max(6, (tot / maxWeek) * 100) : 0}%` }}>
                    <div style={{ height: `${tot > 0 ? (wk.bg / tot) * 100 : 0}%`, background: 'var(--m-bg)' }} />
                    <div style={{ height: `${tot > 0 ? (wk.lc / tot) * 100 : 0}%`, background: 'var(--m-lc)' }} />
                  </div>
                  <div className="expiry-lbl">{wk.w}</div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Full-Width Status Mix Chart */}
      <div className="card">
        <div className="card-head">
          <h3 className="card-title">Status mix</h3>
          <span className="card-sub">Click a status to filter the register</span>
        </div>
        <div style={{ display: 'grid', gap: '0.15rem' }}>
          {(data.statusMix || []).map((s: any) => (
            <div
              key={s.status}
              style={{
                display: 'grid',
                gridTemplateColumns: '148px 1fr 42px',
                alignItems: 'center',
                gap: 12,
                padding: '0.42rem 0',
                cursor: 'pointer',
              }}
              onClick={() => onNavigate(`/register?status=${s.status}`)}
            >
              <StatusPill status={s.status} />
              <div className="bar-track" style={{ marginTop: 0 }}>
                <div
                  className="bar-fill"
                  style={{
                    width: `${(s.count / maxStatus) * 100}%`,
                    background: s.status === 'OVERDUE_FOR_CLOSURE' ? 'var(--m-rose)' : 'var(--m-accent)',
                  }}
                />
              </div>
              <span className="mono num" style={{ fontSize: 12, textAlign: 'right' }}>{s.count}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
