import React, { useEffect, useState } from 'react';
import { ArrowRight } from '@carbon/icons-react';
import { apiFetch } from '../api/client';
import { SessionUser } from '../components/AuthView';
import { BankBadge } from '../components/BankBadge';
import { StatusPill } from '../components/StatusPill';
import { formatDate, formatInrShort } from '../utils/format';

export const OverviewPage: React.FC<{
  user: SessionUser;
  onNavigate: (path: string) => void;
  onToast: (msg: string) => void;
}> = ({ user, onNavigate, onToast }) => {
  const [data, setData] = useState<any>(null);
  const [cfoFlow, setCfoFlow] = useState<any>(null);
  const [business, setBusiness] = useState('All');
  const [decide, setDecide] = useState<any>(null);
  const [decision, setDecision] = useState('RELEASE');
  const [note, setNote] = useState('');

  const load = () => {
    const q = business !== 'All' ? `?business=${business}` : '';
    apiFetch(`/dashboard/summary${q}`, user.email).then(setData).catch(() => {});
    apiFetch('/cfo/flow-summary', user.email).then(setCfoFlow).catch(() => {});
  };

  useEffect(() => { load(); }, [user.email, business]);

  if (!data) {
    return (
      <div>
        <div className="skel" style={{ height: 36, width: 240, marginBottom: 24 }} />
        <div className="hero-grid">
          <div className="skel" style={{ height: 150 }} />
          <div className="skel" style={{ height: 150 }} />
        </div>
      </div>
    );
  }

  const t = data.tiles;
  const openTotal = t.openExposure.bgValueInr + t.openExposure.lcValueInr;
  const maxStatus = Math.max(1, ...(data.statusMix || []).map((s: any) => s.count));
  const weeks: Array<{ w: string; bg: number; lc: number }> = data.expiryLadder || [];
  const maxWeek = Math.max(1, ...weeks.map((wk) => wk.bg + wk.lc));
  const syncLabel = data.lastSyncAt ? new Date(data.lastSyncAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : 'Not synced';

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-h1">Good afternoon, {user.name.split(' ')[0]}</h1>
          <p className="page-sub">As of {formatDate(data.asOf)} · Synced {syncLabel} · Company {user.companyCode || '1000'}</p>
        </div>
        <div className="subtabs" style={{ marginBottom: 0 }}>
          {['All', 'Pipes', 'Adhesives'].map((b) => (
            <button key={b} type="button" className={`subtab ${business === b ? 'active' : ''}`} onClick={() => setBusiness(b)}>{b}</button>
          ))}
        </div>
      </div>

      {/* 2 Hero focal cards */}
      <div className="hero-grid">
        <div className="hero-card" onClick={() => onNavigate('/portfolio')}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="card-sub">Total open exposure</span>
            <span className="pill" style={{ background: 'var(--m-accent-soft)', color: 'var(--m-accent)' }}>
              {t.openExposure.bgCount + t.openExposure.lcCount} live
            </span>
          </div>
          <div className="hero-val">{formatInrShort(openTotal)}</div>
          <div className="card-sub">
            {t.openExposure.bgCount} BGs ({formatInrShort(t.openExposure.bgValueInr)}) · {t.openExposure.lcCount} LCs ({formatInrShort(t.openExposure.lcValueInr)})
          </div>
        </div>

        <div className="hero-card alert-accent" onClick={() => onNavigate('/portfolio?tab=closure&view=overdue')}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="card-sub">Overdue / stuck money</span>
            <button type="button" className="m-btn m-btn-danger m-btn-sm" onClick={(e) => { e.stopPropagation(); onNavigate('/portfolio?tab=closure&view=overdue'); }}>
              Recover now <ArrowRight size={13} />
            </button>
          </div>
          <div className="hero-val" style={{ color: 'var(--m-rose)' }}>{formatInrShort(t.overdueForClosure.valueInr)}</div>
          <div className="card-sub">
            {t.overdueForClosure.count} overdue instruments · {formatInrShort(t.overdueForClosure.commissionWastedInr)} commission wasted
          </div>
        </div>
      </div>

      {/* CFO "Where is the money stuck" 3-party tiles (Spec §8.2) */}
      {cfoFlow?.waiting && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.85rem', marginBottom: '1.1rem' }}>
          {([
            ['bank', 'Waiting on banks', '#7c3aed'],
            ['us', 'Waiting on us (CO 1000)', '#2563eb'],
            ['counterparty', 'Waiting on counterparties', '#0d9488'],
          ] as const).map(([key, title, color]) => {
            const g = cfoFlow.waiting[key] || { count: 0, amount_inr: 0, margin_inr: 0 };
            return (
              <div key={key} className="card" style={{ padding: '0.85rem 1rem', borderLeft: `4px solid ${color}` }}>
                <div className="card-sub" style={{ fontSize: 11.5 }}>{title}</div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginTop: 4 }}>
                  <span style={{ fontSize: 20, fontWeight: 500, fontVariantNumeric: 'tabular-nums' }}>{formatInrShort(g.amount_inr)}</span>
                  <span className="pill" style={{ background: 'var(--m-surface-muted)', fontSize: 11 }}>{g.count} open</span>
                </div>
                <div className="card-sub" style={{ fontSize: 11, marginTop: 2 }}>Margin locked: {formatInrShort(g.margin_inr)}</div>
              </div>
            );
          })}
        </div>
      )}

      {/* 4 compact secondary KPIs */}
      <div className="kpi-sub-grid">
        <div className="mini-kpi" onClick={() => onNavigate('/limits')}>
          <div className="card-sub">Overall limit used</div>
          <div className="mini-kpi-val">{t.limitUsed.overallPct}%</div>
          <div className="card-sub">{t.limitUsed.topSubLimit?.bank} {t.limitUsed.topSubLimit?.type} at {t.limitUsed.topSubLimit?.pct}%</div>
        </div>
        <div className="mini-kpi" onClick={() => onNavigate('/portfolio?tab=closure&view=closed')}>
          <div className="card-sub">Money released YTD</div>
          <div className="mini-kpi-val" style={{ color: 'var(--m-emerald)' }}>{formatInrShort(t.moneyReleasedYtd.limitInr)}</div>
          <div className="card-sub">Margin {formatInrShort(t.moneyReleasedYtd.marginInr)}</div>
        </div>
        <div className="mini-kpi" onClick={() => onNavigate('/reconcile')}>
          <div className="card-sub">Recon breaks</div>
          <div className="mini-kpi-val">{t.reconciliation.openBreaks} open</div>
          <div className="card-sub">{formatInrShort(t.reconciliation.valueInr)} · oldest {t.reconciliation.oldestDays}d</div>
        </div>
        <div className="mini-kpi" onClick={() => onNavigate('/portfolio?status=PAYMENT_DUE')}>
          <div className="card-sub">Payments due (30d)</div>
          <div className="mini-kpi-val">{formatInrShort(t.paymentsDue30d.valueInr)}</div>
          <div className="card-sub">{t.paymentsDue30d.count} usance LCs</div>
        </div>
      </div>

      <div className="grid-2" style={{ marginBottom: '1.25rem' }}>
        <div className="card">
          <div className="card-head">
            <h3 className="card-title">Exposure vs limit by bank</h3>
            <span className="card-sub">Click bank → Limits</span>
          </div>
          {data.exposureByBank.map((b: any) => {
            const bgPct = b.bgLimitInr ? Math.min(100, (b.bgUsedInr / b.bgLimitInr) * 100) : 0;
            const lcPct = b.lcLimitInr ? Math.min(100, (b.lcUsedInr / b.lcLimitInr) * 100) : 0;
            return (
              <div key={b.bank} style={{ padding: '0.6rem 0', borderBottom: '1px solid var(--m-border)', cursor: 'pointer' }} onClick={() => onNavigate('/limits')}>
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
                <div key={wk.w} className="expiry-col" onClick={() => onNavigate('/portfolio')} title={`${wk.w}: BG Rs ${wk.bg} cr · LC Rs ${wk.lc} cr`}>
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

      <div className="grid-2-wide">
        <div className="card">
          <div className="card-head"><h3 className="card-title">Status mix</h3><span className="card-sub">Click to filter</span></div>
          {(data.statusMix || []).map((s: any) => (
            <div key={s.status} style={{ display: 'grid', gridTemplateColumns: '132px 1fr 34px', alignItems: 'center', gap: 10, padding: '0.42rem 0', cursor: 'pointer' }} onClick={() => onNavigate(`/portfolio?status=${s.status}`)}>
              <StatusPill status={s.status} />
              <div className="bar-track" style={{ marginTop: 0 }}>
                <div className="bar-fill" style={{ width: `${(s.count / maxStatus) * 100}%`, background: s.status === 'OVERDUE_FOR_CLOSURE' ? 'var(--m-rose)' : 'var(--m-accent)' }} />
              </div>
              <span className="mono num" style={{ fontSize: 12 }}>{s.count}</span>
            </div>
          ))}
        </div>

        <div className="card">
          <div className="card-head">
            <h3 className="card-title">Priority actions</h3>
            <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={() => onNavigate('/alerts')}>View all</button>
          </div>
          <div className="m-table-wrap">
            <table className="m-table">
              <thead><tr><th>Alert</th><th>Due</th><th /></tr></thead>
              <tbody>
                {data.todaysActions.slice(0, 6).map((a: any) => (
                  <tr key={a.id}>
                    <td>
                      <div style={{ fontWeight: 500, fontSize: 12.5 }}>{a.title}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--m-muted)' }}>{a.recommended_action}</div>
                    </td>
                    <td className="mono" style={{ fontSize: 11.5, whiteSpace: 'nowrap' }}>{formatDate(a.due_date)}</td>
                    <td style={{ textAlign: 'right' }}>
                      <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => setDecide(a)}>Decide</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {decide && (
        <div className="modal-center" onClick={() => setDecide(null)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ margin: '0 0 0.35rem 0' }}>{decide.title}</h3>
            <p style={{ fontSize: 13, color: 'var(--m-muted)', marginBottom: '1rem' }}>{decide.recommended_action}</p>
            <label className="m-label">Decision</label>
            <select className="m-select" style={{ marginBottom: '0.75rem' }} value={decision} onChange={(e) => setDecision(e.target.value)}>
              <option value="RELEASE">Release / Cancel</option>
              <option value="EXTEND">Extend validity</option>
              <option value="PAY">Pay / Settle</option>
              <option value="HOLD">Hold / Escalate</option>
            </select>
            <label className="m-label">Decision note</label>
            <textarea className="m-textarea" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Record decision rationale…" />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '1rem' }}>
              <button type="button" className="m-btn m-btn-ghost" onClick={() => setDecide(null)}>Cancel</button>
              <button
                type="button"
                className="m-btn m-btn-primary"
                onClick={() => {
                  apiFetch(`/alerts/${decide.id}/decision`, user.email, { method: 'POST', body: JSON.stringify({ decision, note: note || `Decision: ${decision}` }) })
                    .then(() => { setDecide(null); setNote(''); onToast(`Decision (${decision}) recorded & logged.`); load(); })
                    .catch((e) => onToast(`Failed: ${e.message}`));
                }}
              >
                Save decision
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
