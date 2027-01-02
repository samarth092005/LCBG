import React, { useEffect, useState } from 'react';
import { apiFetch } from '../api/client';
import { SessionUser } from '../components/AuthView';
import { BankBadge } from '../components/BankBadge';
import { StatusPill } from '../components/StatusPill';
import { formatDate, formatInrShort } from '../utils/format';

const BLOCKED_STATUSES = new Set([
  'OVERDUE_FOR_CLOSURE',
  'EXPIRED',
  'READY_TO_CLOSE',
  'INVOKED',
  'EXPIRING_SOON',
  'IN_CLAIM_PERIOD',
  'DISCREPANCY',
  'PAYMENT_DUE',
  'UTILISED',
  'ACTIVE',
]);

export const OverviewPage: React.FC<{
  user: SessionUser;
  onNavigate: (path: string) => void;
  onToast?: (msg: string) => void;
}> = ({ user, onNavigate }) => {
  const [data, setData] = useState<any>(null);
  const [topBlocked, setTopBlocked] = useState<any[]>([]);
  const [needsYou, setNeedsYou] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    Promise.allSettled([
      apiFetch('/dashboard/summary', user.email),
      apiFetch('/instruments', user.email),
      apiFetch('/alerts', user.email),
    ]).then(([sumRes, instRes, alertRes]) => {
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

        // Deploy 3 §A.2: Needs you today leads with CASE items (S070, S062, S039, ...), opening their case
        const priorityRank = (r: any) => {
          const ref = String(r.bank_ref_no || r.deal_no || '');
          if (ref.includes('0070')) return 1;
          if (ref.includes('0062')) return 2;
          if (ref.includes('0039')) return 3;
          if (ref.includes('0016')) return 4;
          if (ref.includes('0040')) return 5;
          const st = String(r.status || '').toUpperCase();
          if (st === 'EXPIRED' || st === 'OVERDUE_FOR_CLOSURE' || st === 'INVOKED') return 10;
          if (st === 'EXPIRING_SOON' || st === 'DISCREPANCY' || st === 'PAYMENT_DUE') return 20;
          return 50;
        };
        const caseNeeds = rows
          .filter((r) => !['CLOSED', 'RELEASED'].includes(String(r.status || '').toUpperCase()))
          .filter((r) => priorityRank(r) < 50)
          .sort((a, b) => priorityRank(a) - priorityRank(b) || Number(b.amount_inr || 0) - Number(a.amount_inr || 0))
          .slice(0, 5)
          .map((r) => ({
            id: `case-${r.id}`,
            instrument_id: r.id,
            bank_ref_no: r.bank_ref_no || r.deal_no,
            message: r.next_step || r.milestone || r.status,
            amount_inr: r.amount_inr,
          }));
        setNeedsYou(caseNeeds);
      }
      if (alertRes.status === 'fulfilled') {
        setNeedsYou((prev) => {
          if (prev.length >= 5) return prev;
          const seen = new Set(prev.map((x: any) => String(x.bank_ref_no || x.deal_no || '')));
          const extra = (alertRes.value?.rows || [])
            .filter((a: any) => a.status === 'OPEN' && a.instrument_id)
            .filter((a: any) => {
              const k = String(a.bank_ref_no || a.deal_no || '');
              if (!k || seen.has(k)) return false;
              seen.add(k);
              return true;
            })
            .slice(0, 5 - prev.length)
            .map((a: any) => ({
              id: `alert-${a.id}`,
              instrument_id: a.instrument_id,
              bank_ref_no: a.bank_ref_no || a.deal_no,
              message: a.title || a.recommended_action,
            }));
          return [...prev, ...extra];
        });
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

  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-h1">{greeting}, {user.name.split(' ')[0]}</h1>
          <p className="page-sub">
            As of {formatDate(data.asOf)} · Demo date
            {user.companyCode ? ` · CO ${user.companyCode}` : ''}
          </p>
        </div>
      </div>

      {error && (
        <div className="m-error" style={{ marginBottom: '1rem' }}>
          {error}
        </div>
      )}

      {/* 4 Focused KPIs (clean, non-redundant) */}
      <div className="kpi-sub-grid" style={{ marginBottom: '1.25rem' }}>
        <div className="mini-kpi" style={{ cursor: 'pointer' }} onClick={() => onNavigate('/register')}>
          <div className="card-sub">Open Exposure</div>
          <div className="mini-kpi-val">{formatInrShort(openTotal)}</div>
          <div className="card-sub">
            {t.openExposure.bgCount} BGs · {t.openExposure.lcCount} import/inland LCs
          </div>
          {Number(t.openExposure.exportLcCount || 0) > 0 && (
            <div className="card-sub" style={{ fontSize: 10.5, marginTop: 2 }}>
              Export LCs (beneficiary): {t.openExposure.exportLcCount} · {formatInrShort(t.openExposure.exportLcValueInr || 0)}
            </div>
          )}
        </div>

        <div
          className="mini-kpi"
          style={{ cursor: 'pointer' }}
          onClick={() => onNavigate('/register?tab=bgs_issued&status=OVERDUE_FOR_CLOSURE')}
        >
          <div className="card-sub">Overdue to Close</div>
          <div className="mini-kpi-val" style={{ color: 'var(--m-rose)' }}>
            {formatInrShort(t.overdueForClosure.valueInr)}
          </div>
          <div className="card-sub">
            {t.overdueForClosure.count} dead BGs
          </div>
        </div>

        <div className="mini-kpi" style={{ cursor: 'pointer' }} onClick={() => onNavigate('/limits')}>
          <div className="card-sub">Limit Used</div>
          <div className="mini-kpi-val">{t.limitUsed.overallPct}%</div>
          <div className="card-sub">
            {t.limitUsed.topSubLimit?.bank} {t.limitUsed.topSubLimit?.type} · {t.limitUsed.topSubLimit?.pct}%
          </div>
        </div>

        <div className="mini-kpi" style={{ cursor: 'pointer' }} onClick={() => onNavigate('/reconcile')}>
          <div className="card-sub">Open Breaks</div>
          <div className="mini-kpi-val">{t.reconciliation.openBreaks} open</div>
          <div className="card-sub">
            {formatInrShort(t.reconciliation.valueInr)} · oldest {t.reconciliation.oldestDays}d
          </div>
        </div>
      </div>

      {/* Compact KPI Row — Deploy 3: removed contradictory ₹0 roiSummary strip */}

      {/* Deploy 2 §G: 4 Money Numbers + Needs You Today (top 5) */}
      {data.cfoSummary && (
        <div className="card" style={{ marginBottom: '1.25rem', padding: '0.95rem 1.15rem' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', marginBottom: '0.75rem' }}>
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 600 }}>Money Summary &amp; Needs You Today</div>
              <div className="card-sub">
                {data.cfoSummary.pendingDecisions} pending decision{data.cfoSummary.pendingDecisions === 1 ? '' : 's'} waiting on Vikram Mehta
              </div>
            </div>
            <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => onNavigate('/alerts')}>
              Open Action Queue →
            </button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '0.85rem', fontSize: 12.5, paddingBottom: '0.8rem', borderBottom: '1px solid var(--m-border)' }}>
            <div>
              <div className="card-sub">Limit used</div>
              <strong className="mono" style={{ fontSize: 16 }}>{formatInrShort(data.cfoSummary.limitUsedInr || openTotal)}</strong>
            </div>
            <div>
              <div className="card-sub">Margin blocked</div>
              <strong className="mono" style={{ fontSize: 16 }}>{formatInrShort(data.cfoSummary.marginBlockedInr)}</strong>
            </div>
            <div>
              <div className="card-sub">Commission on dead BGs</div>
              <strong className="mono" style={{ fontSize: 16, color: 'var(--m-rose)' }}>{formatInrShort(data.cfoSummary.deadBgCommissionInr)}</strong>
            </div>
            <div>
              <div className="card-sub">Freed this month</div>
              <strong className="mono" style={{ fontSize: 16, color: 'var(--m-ok)' }}>{formatInrShort(data.cfoSummary.freedThisMonthInr)}</strong>
            </div>
          </div>
          <div style={{ marginTop: '0.75rem' }}>
            <div className="card-sub" style={{ fontWeight: 600, marginBottom: '0.4rem' }}>Needs you today (top 5)</div>
            {needsYou.length === 0 ? (
              <div className="card-sub">No open items requiring action today.</div>
            ) : (
              <div style={{ display: 'grid', gap: '0.35rem' }}>
                {needsYou.map((it: any) => (
                  <button
                    key={`${it.id}-${it.deal_no || ''}`}
                    type="button"
                    className="m-btn m-btn-ghost m-btn-sm"
                    style={{ justifyContent: 'space-between', width: '100%', padding: '0.4rem 0.6rem', border: '1px solid var(--m-border)', borderRadius: 6 }}
                    onClick={() => onNavigate(it.instrument_id ? `/instruments/${it.instrument_id}` : '/alerts')}
                  >
                    <span style={{ textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      <strong>{it.bank_ref_no || it.deal_no || 'Case'}</strong> — {it.message || it.title || it.rule_id}
                    </span>
                    <span style={{ fontSize: 11.5, color: 'var(--m-accent)', flexShrink: 0, marginLeft: 8 }}>Open →</span>
                  </button>
                ))}
              </div>
            )}
          </div>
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
            const bgRawPct = b.bgLimitInr ? (b.bgUsedInr / b.bgLimitInr) * 100 : 0;
            const lcRawPct = b.lcLimitInr ? (b.lcUsedInr / b.lcLimitInr) * 100 : 0;
            const bgPct = Math.min(100, bgRawPct);
            const lcPct = Math.min(100, lcRawPct);
            return (
              <div
                key={b.bank}
                style={{ padding: '0.6rem 0', borderBottom: '1px solid var(--m-border)', cursor: 'pointer' }}
                onClick={() => onNavigate('/limits')}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <BankBadge code={b.bank} />
                  <span className="mono" style={{ fontSize: 11.5, color: bgRawPct >= 90 ? 'var(--m-rose)' : 'var(--m-muted)' }}>
                    BG {bgRawPct.toFixed(1)}% · LC {lcRawPct.toFixed(1)}%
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
          <div className="expiry-chart" style={{ display: 'flex', alignItems: 'flex-end', gap: 10, height: 150, paddingTop: 12 }}>
            {weeks.map((wk) => {
              const tot = wk.bg + wk.lc;
              const barPx = tot > 0 ? Math.max(10, Math.round((tot / maxWeek) * 115)) : 0;
              const bgPx = tot > 0 ? Math.round((wk.bg / tot) * barPx) : 0;
              const lcPx = tot > 0 ? Math.max(0, barPx - bgPx) : 0;
              return (
                <div
                  key={wk.w}
                  className="expiry-col"
                  style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', height: '100%', cursor: 'pointer' }}
                  onClick={() => onNavigate('/register')}
                  title={`${wk.w}: BG ₹${wk.bg} cr · LC ₹${wk.lc} cr`}
                >
                  {tot > 0 && (
                    <div style={{ fontSize: 9.5, color: 'var(--m-muted)', marginBottom: 2 }}>
                      {tot.toFixed(1)}
                    </div>
                  )}
                  <div className="expiry-stack" style={{ width: '100%', maxWidth: 28, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', borderRadius: 4, overflow: 'hidden', background: tot === 0 ? 'var(--m-surface-muted)' : undefined, height: tot === 0 ? 3 : barPx }}>
                    {bgPx > 0 && <div style={{ height: bgPx, background: 'var(--m-bg)' }} />}
                    {lcPx > 0 && <div style={{ height: lcPx, background: 'var(--m-lc)' }} />}
                  </div>
                  <div className="expiry-lbl" style={{ fontSize: 10.5, marginTop: 6, color: 'var(--m-muted)' }}>{wk.w}</div>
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
