import React, { useEffect, useState } from 'react';
import { apiFetch } from '../api/client';
import { SessionUser } from '../components/AuthView';
import { BankBadge } from '../components/BankBadge';
import { StatusPill } from '../components/StatusPill';
import { formatDate, formatInrShort } from '../utils/format';

const BLOCKED_STATUSES = new Set([
  'OVERDUE_FOR_CLOSURE',
  'READY_TO_CLOSE',
  'INVOKED',
  'EXPIRING_SOON',
  'IN_CLAIM_PERIOD',
]);

export const OverviewPage: React.FC<{
  user: SessionUser;
  onNavigate: (path: string) => void;
  onToast?: (msg: string) => void;
}> = ({ user, onNavigate }) => {
  const [data, setData] = useState<any>(null);
  const [topBlocked, setTopBlocked] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    Promise.allSettled([
      apiFetch('/dashboard/summary', user.email),
      apiFetch('/instruments', user.email),
    ]).then(([sumRes, instRes]) => {
      if (sumRes.status === 'fulfilled') {
        setData(sumRes.value);
      } else {
        setError(sumRes.reason?.message || 'Failed to load overview data.');
      }
      if (instRes.status === 'fulfilled') {
        const rows: any[] = instRes.value?.rows || [];
        const candidates = rows
          .filter((r) => BLOCKED_STATUSES.has(String(r.status || '').toUpperCase()))
          .sort((a, b) => Number(b.amount_inr || 0) - Number(a.amount_inr || 0))
          .slice(0, 5);
        setTopBlocked(candidates);
      }
    });
  }, [user.email]);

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
  const maxBlocked = Math.max(1, ...topBlocked.map((d) => Number(d.amount_inr || 0)));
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

      {/* UC1 Dead BG Savings & ROI Opportunity */}
      {data.roiSummary && (
        <div
          className="card"
          style={{
            marginBottom: '1.25rem',
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '1rem',
            borderLeft: '3px solid var(--m-bg)',
          }}
        >
          <div>
            <div className="card-title" style={{ marginBottom: 4 }}>
              UC1 Savings Opportunity ({data.roiSummary.deadBgCount} dead/overdue BGs)
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1.5rem', marginTop: 6 }}>
              <div>
                <div className="card-sub">Releasable bank limit</div>
                <div className="mono" style={{ fontSize: 15, fontWeight: 600 }}>
                  {formatInrShort(data.roiSummary.releasableLimitInr)}
                </div>
              </div>
              <div>
                <div className="card-sub">Stuck margin FD</div>
                <div className="mono" style={{ fontSize: 15, fontWeight: 600 }}>
                  {formatInrShort(data.roiSummary.releasableMarginFdInr)}
                </div>
              </div>
              <div>
                <div className="card-sub">Monthly commission bleed</div>
                <div className="mono" style={{ fontSize: 15, fontWeight: 600, color: 'var(--m-rose)' }}>
                  {formatInrShort(data.roiSummary.monthlyCommissionBleedInr)}/mo
                </div>
              </div>
              <div>
                <div className="card-sub">Est. annual commission saved</div>
                <div className="mono" style={{ fontSize: 15, fontWeight: 600 }}>
                  {formatInrShort(data.roiSummary.annualisedSavingsEstimateInr)}/yr
                </div>
              </div>
            </div>
            <div className="card-sub" style={{ marginTop: 6, fontSize: 11.5 }}>
              {data.roiSummary.disclaimer}
            </div>
          </div>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => onNavigate('/register?tab=bgs_issued&status=OVERDUE_FOR_CLOSURE')}
          >
            Review dead BGs →
          </button>
        </div>
      )}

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

      {/* Top 5 Money Blocked Deals */}
      <div className="card">
        <div className="card-head">
          <h3 className="card-title">Top 5 money blocked deals</h3>
          <span className="card-sub">Click any deal to open its case</span>
        </div>
        {topBlocked.length === 0 ? (
          <div style={{ fontSize: 13, color: 'var(--m-muted)', padding: '0.5rem 0' }}>
            No overdue, invoked, or expiring deals right now.
          </div>
        ) : (
          <div style={{ display: 'grid', gap: '0.35rem' }}>
            {topBlocked.map((d) => {
              const amt = Number(d.amount_inr || 0);
              const pct = Math.max(4, (amt / maxBlocked) * 100);
              const barColor =
                d.status === 'OVERDUE_FOR_CLOSURE' || d.status === 'INVOKED'
                  ? 'var(--m-rose)'
                  : 'var(--m-bg)';
              return (
                <div
                  key={d.id || d.deal_no}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'minmax(180px, 1.3fr) 128px 1fr 96px',
                    alignItems: 'center',
                    gap: 12,
                    padding: '0.55rem 0',
                    borderBottom: '1px solid var(--m-border)',
                    cursor: 'pointer',
                  }}
                  onClick={() => onNavigate(`/cases/${d.id}`)}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    <BankBadge code={d.bank_short || '—'} />
                    <div style={{ minWidth: 0 }}>
                      <div className="mono" style={{ fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {d.bank_ref_no || d.deal_no}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--m-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {d.counterparty_name || '—'}
                      </div>
                    </div>
                  </div>
                  <div>
                    <StatusPill status={d.status} />
                  </div>
                  <div className="bar-track" style={{ marginTop: 0 }}>
                    <div className="bar-fill" style={{ width: `${pct}%`, background: barColor }} />
                  </div>
                  <div className="mono num" style={{ fontSize: 12.5, fontWeight: 600, textAlign: 'right' }}>
                    {formatInrShort(amt)}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
