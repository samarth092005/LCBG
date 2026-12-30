import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Close, WarningAlt } from '@carbon/icons-react';
import { apiFetch } from '../api/client';
import { SessionUser } from '../components/AuthView';
import { BankBadge } from '../components/BankBadge';
import { formatDate, formatInrShort } from '../utils/format';

const barColor = (pct: number) =>
  pct >= 90 ? 'var(--m-rose, #dc2626)' : pct >= 75 ? '#d97706' : '#059669';

const barBg = (pct: number) =>
  pct >= 90 ? 'var(--m-rose-soft, rgba(220,38,38,0.12))' : pct >= 75 ? 'rgba(217,119,6,0.12)' : 'var(--m-emerald-soft, rgba(5,150,105,0.12))';

const daysUntil = (dateStr?: string | null): number | null => {
  if (!dateStr) return null;
  const target = new Date(dateStr).getTime();
  if (Number.isNaN(target)) return null;
  return Math.ceil((target - Date.now()) / 86400000);
};

export const LimitsPage: React.FC<{ user: SessionUser; onNavigate: (p: string) => void }> = ({ user, onNavigate }) => {
  const isApprover = ['APPROVER', 'TREASURY_HEAD', 'CFO', 'ADMIN'].includes(user.role);
  const [sub, setSub] = useState<'util' | 'whatif'>('util');
  const [limits, setLimits] = useState<any[]>([]);
  const [banks, setBanks] = useState<any[]>([]);
  const [bankStats, setBankStats] = useState<Record<string, any>>({});
  const [instruments, setInstruments] = useState<any[]>([]);
  const [reqBank, setReqBank] = useState('ICICI');
  const [reqType, setReqType] = useState<'BG' | 'LC'>('BG');
  const [reqAmtCr, setReqAmtCr] = useState(6);
  const [result, setResult] = useState<any>(null);
  const [showEditor, setShowEditor] = useState(false);
  const [limBank, setLimBank] = useState('HDFC');
  const [limType, setLimType] = useState<'TOTAL' | 'BG' | 'LC'>('TOTAL');
  const [limAmtCr, setLimAmtCr] = useState('');
  const [limMarginPct, setLimMarginPct] = useState('');
  const [limCommRate, setLimCommRate] = useState('');
  const [limValidTo, setLimValidTo] = useState('');
  const [limSanctionRef, setLimSanctionRef] = useState('');
  const [limMsg, setLimMsg] = useState('');
  const [limMsgErr, setLimMsgErr] = useState(false);
  const [freeBank, setFreeBank] = useState<string | null>(null);

  const reload = () => {
    apiFetch('/limits', user.email)
      .then((d) => {
        setLimits(d.limits || []);
        setBanks(d.banks || []);
        setBankStats(d.bank_stats || {});
      })
      .catch(() => {});
    apiFetch('/instruments', user.email)
      .then((d) => setInstruments(d.rows || []))
      .catch(() => {});
  };

  useEffect(() => { reload(); }, [user.email]);

  // Pre-fill existing limit & sanction metadata when bank/bucket changes
  useEffect(() => {
    const existing = limits.find((l) => String(l.bank_short || '').toUpperCase() === limBank && l.limit_type === limType);
    if (existing?.sanctioned_inr) {
      setLimAmtCr(String(Math.round((Number(existing.sanctioned_inr) / 1e7) * 100) / 100));
    } else {
      setLimAmtCr('');
    }
    setLimMarginPct(existing?.margin_pct !== undefined && existing?.margin_pct !== null ? String(existing.margin_pct) : '');
    setLimCommRate(existing?.commission_rate !== undefined && existing?.commission_rate !== null ? String(existing.commission_rate) : '');
    setLimValidTo(existing?.valid_to ? String(existing.valid_to).slice(0, 10) : '');
    setLimSanctionRef(existing?.sanction_ref || '');
  }, [limBank, limType, limits]);

  // #1 Sanction Validation Guardrail (live checks before Save)
  const editorWarnings = useMemo(() => {
    const warnings: string[] = [];
    const proposedInr = Number(limAmtCr || 0) * 1e7;
    if (!limAmtCr || proposedInr <= 0) return warnings;

    const bankLimits = limits.filter((l) => String(l.bank_short || '').toUpperCase() === limBank);
    const cur = bankLimits.find((l) => l.limit_type === limType);
    const bg = Number(bankLimits.find((l) => l.limit_type === 'BG')?.sanctioned_inr || 0);
    const lc = Number(bankLimits.find((l) => l.limit_type === 'LC')?.sanctioned_inr || 0);
    const tot = Number(bankLimits.find((l) => l.limit_type === 'TOTAL')?.sanctioned_inr || 0);
    const used = Number(cur?.used_inr || 0);

    if (used > 0 && proposedInr < used) {
      warnings.push(`New limit (${formatInrShort(proposedInr)}) is below already used (${formatInrShort(used)}) — headroom will become negative (${formatInrShort(proposedInr - used)}).`);
    }
    if (limType === 'BG' && tot > 0 && proposedInr + lc > tot) {
      warnings.push(`BG (${formatInrShort(proposedInr)}) + LC (${formatInrShort(lc)}) = ${formatInrShort(proposedInr + lc)} exceeds TOTAL (${formatInrShort(tot)}).`);
    }
    if (limType === 'LC' && tot > 0 && bg + proposedInr > tot) {
      warnings.push(`BG (${formatInrShort(bg)}) + LC (${formatInrShort(proposedInr)}) = ${formatInrShort(bg + proposedInr)} exceeds TOTAL (${formatInrShort(tot)}).`);
    }
    if (limType === 'TOTAL' && (bg + lc) > 0 && proposedInr < bg + lc) {
      warnings.push(`TOTAL (${formatInrShort(proposedInr)}) is lower than combined BG + LC sub-limits (${formatInrShort(bg + lc)}).`);
    }
    return warnings;
  }, [limBank, limType, limAmtCr, limits]);

  const saveLimit = async () => {
    setLimMsg('');
    setLimMsgErr(false);
    const bankObj = banks.find((b) => String(b.short_code || '').toUpperCase() === limBank);
    const inr = Math.round(Number(limAmtCr || 0) * 1e7);
    if (!inr || inr <= 0) {
      setLimMsgErr(true);
      setLimMsg('Enter a valid amount in Crores (> 0).');
      return;
    }
    try {
      await apiFetch('/facility-limits', user.email, {
        method: 'POST',
        body: JSON.stringify({
          bank_id: bankObj?.id,
          bank_short: limBank,
          limit_type: limType,
          sanctioned_inr: inr,
          ...(limMarginPct !== '' ? { margin_pct: Number(limMarginPct) } : {}),
          ...(limCommRate !== '' ? { commission_rate: Number(limCommRate) } : {}),
          ...(limValidTo ? { valid_to: limValidTo } : {}),
          ...(limSanctionRef.trim() ? { sanction_ref: limSanctionRef.trim() } : {}),
        }),
      });
      setLimMsg(`Saved ${limBank} ${limType} limit: ${formatInrShort(inr)}.`);
      setShowEditor(false);
      reload();
    } catch (e: unknown) {
      setLimMsgErr(true);
      setLimMsg(e instanceof Error ? e.message : 'Failed to save limit');
    }
  };

  const summary = useMemo(() => {
    const totals = limits.filter((l) => l.limit_type === 'TOTAL');
    const sanctioned = totals.reduce((s, l) => s + Number(l.sanctioned_inr || 0), 0);
    const used = totals.reduce((s, l) => s + Number(l.used_inr || 0), 0);
    const headroom = totals.reduce((s, l) => s + Number(l.headroom_inr || 0), 0);
    const utilPct = sanctioned > 0 ? Math.round((used / sanctioned) * 1000) / 10 : 0;

    const tight = limits.filter((l) => l.limit_type !== 'TOTAL' && Number(l.utilisation_pct || 0) >= 90);

    const byBank: Record<string, any> = {};
    for (const l of limits) {
      const code = String(l.bank_short || '').toUpperCase();
      if (!byBank[code]) byBank[code] = { bank: code, BG: null, LC: null, TOTAL: null, margin: 0, comm: 0, wasted: 0, openCount: 0, overdueCount: 0 };
      byBank[code][l.limit_type] = l;
    }

    const hasStats = Object.keys(bankStats).length > 0;
    if (hasStats) {
      for (const [code, st] of Object.entries(bankStats)) {
        if (!byBank[code]) continue;
        byBank[code].openCount = Number(st.open_count || 0);
        byBank[code].overdueCount = Number(st.overdue_count || 0);
        byBank[code].margin = Number(st.margin_fd_inr || 0);
        byBank[code].comm = Number(st.charges_paid_inr || 0);
        byBank[code].wasted = Number(st.wasted_commission_inr || 0);
      }
    } else {
      const openInsts = instruments.filter((i) => i.status !== 'CLOSED' && String(i.direction || '').toUpperCase() !== 'RECEIVED');
      for (const i of openInsts) {
        const code = String(i.bank_short || '').toUpperCase();
        if (!byBank[code]) continue;
        byBank[code].margin += Number(i.required_margin_inr || 0);
        byBank[code].comm += Number(i.commission_paid_inr || i.charges_paid_inr || i.commission_to_date || 0);
        byBank[code].wasted += Number(i.commission_wasted_to_date || 0);
        byBank[code].openCount += 1;
        if (i.status === 'OVERDUE_FOR_CLOSURE' || i.status === 'READY_TO_CLOSE') byBank[code].overdueCount += 1;
      }
    }

    const bankRows = Object.values(byBank);
    const marginFd = bankRows.reduce((s, r) => s + Number(r.margin || 0), 0);
    const commPaid = bankRows.reduce((s, r) => s + Number(r.comm || 0), 0);
    const wastedComm = bankRows.reduce((s, r) => s + Number(r.wasted || 0), 0);

    return {
      sanctioned,
      used,
      headroom,
      utilPct,
      tight,
      marginFd,
      commPaid,
      wastedComm,
      bankRows,
    };
  }, [limits, bankStats, instruments]);

  // #3 One-Click "Free Headroom" Drawer rows
  const freeDrawerItems = useMemo(() => {
    if (!freeBank) return [];
    return instruments
      .filter(
        (i) =>
          String(i.bank_short || '').toUpperCase() === freeBank &&
          String(i.direction || '').toUpperCase() !== 'RECEIVED' &&
          (i.status === 'OVERDUE_FOR_CLOSURE' || i.status === 'READY_TO_CLOSE'),
      )
      .sort((a, b) => Number(b.amount_inr || 0) - Number(a.amount_inr || 0));
  }, [freeBank, instruments]);

  const freeDrawerTotals = useMemo(() => ({
    limit: freeDrawerItems.reduce((s, i) => s + Number(i.amount_inr || 0), 0),
    margin: freeDrawerItems.reduce((s, i) => s + Number(i.required_margin_inr || 0), 0),
    wasted: freeDrawerItems.reduce((s, i) => s + Number(i.commission_wasted_to_date || 0), 0),
  }), [freeDrawerItems]);

  const bankCodes = useMemo(() => {
    const fromApi = banks.map((b) => String(b.short_code || '').toUpperCase()).filter(Boolean);
    if (fromApi.length > 0) return Array.from(new Set(fromApi));
    return Array.from(new Set(limits.map((l) => String(l.bank_short || '').toUpperCase()).filter(Boolean)));
  }, [banks, limits]);

  const runCheck = () => {
    const bankObj = banks.find((b) => String(b.short_code || '').toUpperCase() === reqBank);
    if (!bankObj?.id) {
      setLimMsgErr(true);
      setLimMsg(`Bank "${reqBank}" not found in loaded bank master.`);
      return;
    }
    apiFetch('/limits/what-if', user.email, {
      method: 'POST',
      body: JSON.stringify({ bankId: bankObj.id, type: reqType, amountInr: Math.round(Number(reqAmtCr || 0) * 1e7) }),
    }).then(setResult).catch((e) => {
      setLimMsgErr(true);
      setLimMsg(e instanceof Error ? e.message : 'What-If check failed');
    });
  };

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-h1">Bank Limits &amp; Charges</h1>
          <p className="page-sub">Sanctioned NFB capacity, blocked margin FD, avoidable commission &amp; What-If simulator</p>
        </div>
      </div>

      {/* 1. Top 4 Executive KPI Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '0.85rem', marginBottom: '1.1rem' }}>
        <div className="card">
          <div style={{ fontSize: 12, color: 'var(--m-muted)' }}>Total NFB Sanctioned</div>
          <div className="mono" style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>{formatInrShort(summary.sanctioned)}</div>
          <div style={{ fontSize: 11.5, color: 'var(--m-muted)', marginTop: 2 }}>{summary.bankRows.length} banks · BG + LC sub-limits</div>
        </div>
        <div className="card">
          <div style={{ fontSize: 12, color: 'var(--m-muted)' }}>Used / Free Headroom</div>
          <div className="mono" style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>{formatInrShort(summary.headroom)} <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--m-muted)' }}>free</span></div>
          <div style={{ fontSize: 11.5, color: 'var(--m-muted)', marginTop: 2 }}>{formatInrShort(summary.used)} used ({summary.utilPct}%)</div>
        </div>
        <div className="card">
          <div style={{ fontSize: 12, color: 'var(--m-muted)' }}>Tight Buckets (≥90%)</div>
          <div className="mono" style={{ fontSize: 22, fontWeight: 700, marginTop: 4, color: summary.tight.length ? 'var(--m-rose, #dc2626)' : '#059669' }}>
            {summary.tight.length}
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--m-muted)', marginTop: 2 }}>
            {summary.tight.length ? summary.tight.map((t) => `${t.bank_short} ${t.limit_type} (${t.utilisation_pct}%)`).join(' · ') : 'All buckets healthy'}
          </div>
        </div>
        <div className="card">
          <div style={{ fontSize: 12, color: 'var(--m-muted)' }}>Margin FD Held</div>
          <div className="mono" style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>{formatInrShort(summary.marginFd)}</div>
          <div style={{ fontSize: 11.5, color: summary.wastedComm > 0 ? '#d97706' : 'var(--m-muted)', marginTop: 2 }}>
            {summary.wastedComm > 0 ? `${formatInrShort(summary.wastedComm)} avoidable comm. on overdue BGs` : `Charges paid: ${formatInrShort(summary.commPaid)}`}
          </div>
        </div>
      </div>

      {/* 2. Action Callout for Tight Buckets */}
      {summary.tight.length > 0 && (
        <div
          className="card"
          style={{
            marginBottom: '1rem',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            flexWrap: 'wrap',
            borderColor: 'var(--m-rose, #dc2626)',
            background: 'var(--m-rose-soft, rgba(220,38,38,0.06))',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13 }}>
            <WarningAlt size={18} color="#dc2626" />
            <span>
              <strong>{summary.tight.map((t) => `${t.bank_short} ${t.limit_type}`).join(', ')}</strong> {summary.tight.length === 1 ? 'is' : 'are'} above 90% utilisation. Closing overdue BGs frees limit and margin FD.
            </span>
          </div>
          <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={() => onNavigate('/register?tab=bgs_issued&status=OVERDUE_FOR_CLOSURE')}>
            Review overdue closures <ArrowRight size={14} />
          </button>
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: '0.75rem' }}>
        <div className="subtabs" style={{ marginBottom: 0 }}>
          <button type="button" className={`subtab ${sub === 'util' ? 'active' : ''}`} onClick={() => setSub('util')}>
            Banks &amp; Charges ({summary.bankRows.length})
          </button>
          <button type="button" className={`subtab ${sub === 'whatif' ? 'active' : ''}`} onClick={() => setSub('whatif')}>
            What-If Simulator
          </button>
        </div>
        {isApprover && (
          <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={() => setShowEditor((v) => !v)}>
            {showEditor ? 'Close editor' : 'Edit Limit'}
          </button>
        )}
      </div>

      {limMsg && (
        <div
          className="card"
          style={{
            marginBottom: '0.85rem',
            padding: '0.6rem 0.9rem',
            fontSize: 12.5,
            color: limMsgErr ? '#dc2626' : '#059669',
            borderColor: limMsgErr ? 'rgba(220,38,38,0.4)' : 'rgba(5,150,105,0.4)',
          }}
        >
          {limMsg}
        </div>
      )}

      {/* #1 + #2: Collapsible Facility Limit Editor with Sanction Validation + Renewal/Margin/Commission */}
      {isApprover && showEditor && (
        <div className="card" style={{ marginBottom: '1rem', padding: '0.9rem 1rem' }}>
          <div style={{ display: 'flex', gap: '0.65rem', flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div>
              <label className="m-label">Bank</label>
              <select className="m-select" style={{ width: 110 }} value={limBank} onChange={(e) => setLimBank(e.target.value)}>
                {bankCodes.map((b) => <option key={b}>{b}</option>)}
              </select>
            </div>
            <div>
              <label className="m-label">Bucket</label>
              <select className="m-select" style={{ width: 100 }} value={limType} onChange={(e) => setLimType(e.target.value as 'TOTAL' | 'BG' | 'LC')}>
                <option value="TOTAL">TOTAL</option>
                <option value="BG">BG</option>
                <option value="LC">LC</option>
              </select>
            </div>
            <div>
              <label className="m-label">Sanctioned (₹ Cr)</label>
              <input className="m-input mono" type="number" step="0.5" placeholder="e.g. 300" value={limAmtCr} onChange={(e) => setLimAmtCr(e.target.value)} style={{ width: 130 }} />
            </div>
            <div>
              <label className="m-label">Margin %</label>
              <input className="m-input mono" type="number" step="0.5" placeholder="e.g. 15" value={limMarginPct} onChange={(e) => setLimMarginPct(e.target.value)} style={{ width: 95 }} />
            </div>
            <div>
              <label className="m-label">Comm. % p.a.</label>
              <input className="m-input mono" type="number" step="0.05" placeholder="e.g. 1.2" value={limCommRate} onChange={(e) => setLimCommRate(e.target.value)} style={{ width: 105 }} />
            </div>
            <div>
              <label className="m-label">Renewal Date</label>
              <input className="m-input mono" type="date" value={limValidTo} onChange={(e) => setLimValidTo(e.target.value)} style={{ width: 150 }} />
            </div>
            <div>
              <label className="m-label">Sanction Ref</label>
              <input className="m-input" type="text" placeholder="e.g. HDFC/2026/NFB" value={limSanctionRef} onChange={(e) => setLimSanctionRef(e.target.value)} style={{ width: 150 }} />
            </div>
            <button type="button" className="m-btn m-btn-primary m-btn-sm" disabled={!limAmtCr} onClick={saveLimit}>
              Save {limAmtCr ? formatInrShort(Number(limAmtCr) * 1e7) : 'Limit'}
            </button>
          </div>
          {editorWarnings.length > 0 && (
            <div style={{ marginTop: 10, padding: '0.55rem 0.75rem', borderRadius: 8, background: 'rgba(217,119,6,0.1)', border: '1px solid rgba(217,119,6,0.4)', fontSize: 12, color: '#92400e', display: 'flex', flexDirection: 'column', gap: 3 }}>
              {editorWarnings.map((w, idx) => (
                <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <WarningAlt size={14} color="#d97706" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {sub === 'whatif' ? (
        <div className="card">
          <h3 className="card-title" style={{ marginBottom: '0.85rem' }}>Simulate a new LC or BG issuance</h3>
          <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <div>
              <label className="m-label">Bank</label>
              <select className="m-select" style={{ width: 140 }} value={reqBank} onChange={(e) => setReqBank(e.target.value)}>
                {bankCodes.map((b) => <option key={b}>{b}</option>)}
              </select>
            </div>
            <div>
              <label className="m-label">Bucket</label>
              <select className="m-select" style={{ width: 110 }} value={reqType} onChange={(e) => setReqType(e.target.value as 'BG' | 'LC')}>
                <option value="BG">BG</option>
                <option value="LC">LC</option>
              </select>
            </div>
            <div>
              <label className="m-label">Amount (₹ Crores)</label>
              <input className="m-input mono" type="number" step="0.5" value={reqAmtCr} onChange={(e) => setReqAmtCr(Number(e.target.value))} style={{ width: 140 }} />
            </div>
            <button
              type="button"
              className="m-btn m-btn-primary"
              onClick={() => {
                if (!reqAmtCr || Number(reqAmtCr) <= 0) {
                  setLimMsgErr(true);
                  setLimMsg('Enter a positive amount in ₹ Crores before running the check.');
                  return;
                }
                setLimMsg('');
                runCheck();
              }}
            >
              Run check
            </button>
          </div>
          {result && (
            <div style={{ marginTop: '1.25rem', padding: '1rem 1.2rem', borderRadius: 12, background: result.pass ? 'var(--m-emerald-soft)' : 'var(--m-rose-soft)', border: `1px solid ${result.pass ? 'var(--m-emerald)' : 'var(--m-rose)'}` }}>
              <div style={{ fontWeight: 600, fontSize: 14 }}>{result.pass ? 'Pass — sufficient headroom available' : 'Fail — exceeds sub-limit headroom'}</div>
              <div className="mono" style={{ fontSize: 12, marginTop: 4 }}>Headroom after request: {formatInrShort(result.headroomAfterSublimit)}</div>
              {result.suggestions?.length > 0 && (
                <div style={{ marginTop: '0.75rem', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {result.suggestions.map((s: any, idx: number) => (
                    <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5 }}>
                      <span>{s.kind === 'CLOSE_OVERDUE' ? `Close ${s.instruments.length} overdue/ready instruments at ${reqBank} → frees ${formatInrShort(s.freesInr)}` : `Switch to ${s.bank} (${formatInrShort(s.headroomInr)} free)`}</span>
                      {s.kind === 'CLOSE_OVERDUE' && <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => setFreeBank(reqBank)}>Open list</button>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div style={{ display: 'grid', gap: '0.85rem' }}>
          {summary.bankRows.map((row: any) => {
            const bg = row.BG || { sanctioned_inr: 0, used_inr: 0, headroom_inr: 0, utilisation_pct: 0 };
            const lc = row.LC || { sanctioned_inr: 0, used_inr: 0, headroom_inr: 0, utilisation_pct: 0 };
            const tot = row.TOTAL || { sanctioned_inr: 0, used_inr: 0, headroom_inr: 0, utilisation_pct: 0 };
            const renewDate = tot.valid_to || bg.valid_to || lc.valid_to || null;
            const renewDays = daysUntil(renewDate);
            const renewColor = renewDays !== null && renewDays <= 30 ? '#dc2626' : renewDays !== null && renewDays <= 60 ? '#d97706' : 'var(--m-muted)';
            const marginMeta = tot.margin_pct ?? bg.margin_pct ?? lc.margin_pct;
            const commMeta = tot.commission_rate ?? bg.commission_rate ?? lc.commission_rate;
            return (
              <div key={row.bank} className="card" style={{ display: 'grid', gridTemplateColumns: 'minmax(180px, 1.2fr) minmax(200px, 1.4fr) minmax(200px, 1.4fr) minmax(150px, 0.9fr)', gap: '1.1rem', alignItems: 'center' }}>
                <div>
                  <BankBadge code={row.bank} />
                  <div className="mono" style={{ fontSize: 12, marginTop: 6 }}>
                    <strong>{formatInrShort(tot.used_inr)}</strong> <span style={{ color: 'var(--m-muted)' }}>/ {formatInrShort(tot.sanctioned_inr)}</span>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--m-muted)', marginTop: 2 }}>
                    {row.openCount} open deal{row.openCount === 1 ? '' : 's'}
                    {row.overdueCount > 0 && (
                      <>
                        {' · '}
                        <button
                          type="button"
                          onClick={() => setFreeBank(row.bank)}
                          style={{
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            cursor: 'pointer',
                            color: '#dc2626',
                            fontWeight: 600,
                            fontSize: 11.5,
                            textDecoration: 'underline',
                          }}
                        >
                          {row.overdueCount} overdue/ready
                        </button>
                      </>
                    )}
                  </div>
                  {(renewDate || marginMeta !== undefined || commMeta !== undefined) && (
                    <div style={{ fontSize: 10.5, color: 'var(--m-muted)', marginTop: 4, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {renewDate && (
                        <span style={{ color: renewColor, fontWeight: renewDays !== null && renewDays <= 60 ? 600 : 400 }}>
                          Renew: {formatDate(renewDate)}{renewDays !== null ? ` (${renewDays}d)` : ''}
                        </span>
                      )}
                      {marginMeta !== undefined && marginMeta !== null && <span>Margin {marginMeta}%</span>}
                      {commMeta !== undefined && commMeta !== null && <span>Comm {commMeta}%</span>}
                    </div>
                  )}
                </div>

                {/* BG bar */}
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 4 }}>
                    <span className="mono" style={{ fontWeight: 600 }}>BG</span>
                    <span className="mono" style={{ color: barColor(bg.utilisation_pct), fontWeight: 600 }}>{bg.utilisation_pct}%</span>
                  </div>
                  <div style={{ height: 8, borderRadius: 999, background: barBg(bg.utilisation_pct), overflow: 'hidden' }}>
                    <div style={{ height: '100%', width: `${Math.min(100, bg.utilisation_pct)}%`, background: barColor(bg.utilisation_pct), borderRadius: 999 }} />
                  </div>
                  <div style={{ fontSize: 11, color: Number(bg.headroom_inr) <= 0 ? '#dc2626' : 'var(--m-muted)', marginTop: 4 }}>
                    {formatInrShort(bg.used_inr)} used · {Number(bg.headroom_inr) <= 0 ? 'Exhausted' : `${formatInrShort(bg.headroom_inr)} free`}
                  </div>
                </div>

                {/* LC bar */}
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 4 }}>
                    <span className="mono" style={{ fontWeight: 600 }}>LC</span>
                    <span className="mono" style={{ color: barColor(lc.utilisation_pct), fontWeight: 600 }}>{lc.utilisation_pct}%</span>
                  </div>
                  <div style={{ height: 8, borderRadius: 999, background: barBg(lc.utilisation_pct), overflow: 'hidden' }}>
                    <div style={{ height: '100%', width: `${Math.min(100, lc.utilisation_pct)}%`, background: barColor(lc.utilisation_pct), borderRadius: 999 }} />
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--m-muted)', marginTop: 4 }}>
                    {formatInrShort(lc.used_inr)} used · {formatInrShort(lc.headroom_inr)} free
                  </div>
                </div>

                {/* Margin & drill-down */}
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: 11, color: 'var(--m-muted)' }}>Margin FD</div>
                  <div className="mono" style={{ fontSize: 13.5, fontWeight: 600 }}>{formatInrShort(row.margin)}</div>
                  <button
                    type="button"
                    className="m-btn m-btn-ghost m-btn-sm"
                    style={{ marginTop: 6, padding: '2px 8px', fontSize: 11.5 }}
                    onClick={() => onNavigate(`/register?bank=${row.bank}`)}
                  >
                    View deals <ArrowRight size={12} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* #3 One-Click "Free Headroom" Drawer */}
      {freeBank && (
        <div
          className="modal-center"
          style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 999 }}
          onClick={() => setFreeBank(null)}
        >
          <div
            className="card"
            style={{ width: 'min(680px, 92vw)', maxHeight: '82vh', overflowY: 'auto', padding: '1.2rem 1.3rem' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 16 }}>Free Headroom — {freeBank}</h3>
                <div style={{ fontSize: 12, color: 'var(--m-muted)', marginTop: 2 }}>
                  Overdue / ready-to-close instruments you can close to release limit &amp; margin FD
                </div>
              </div>
              <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => setFreeBank(null)}>
                <Close size={16} />
              </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginBottom: 12 }}>
              <div style={{ padding: '0.6rem 0.75rem', borderRadius: 8, background: 'var(--m-emerald-soft, rgba(5,150,105,0.08))' }}>
                <div style={{ fontSize: 11, color: 'var(--m-muted)' }}>Limit Freed</div>
                <div className="mono" style={{ fontSize: 16, fontWeight: 700, color: '#059669' }}>{formatInrShort(freeDrawerTotals.limit)}</div>
              </div>
              <div style={{ padding: '0.6rem 0.75rem', borderRadius: 8, background: 'var(--m-accent-soft, rgba(37,99,235,0.08))' }}>
                <div style={{ fontSize: 11, color: 'var(--m-muted)' }}>Margin FD Freed</div>
                <div className="mono" style={{ fontSize: 16, fontWeight: 700 }}>{formatInrShort(freeDrawerTotals.margin)}</div>
              </div>
              <div style={{ padding: '0.6rem 0.75rem', borderRadius: 8, background: 'rgba(217,119,6,0.1)' }}>
                <div style={{ fontSize: 11, color: 'var(--m-muted)' }}>Avoidable Comm.</div>
                <div className="mono" style={{ fontSize: 16, fontWeight: 700, color: '#d97706' }}>{formatInrShort(freeDrawerTotals.wasted)}</div>
              </div>
            </div>

            {freeDrawerItems.length === 0 ? (
              <div style={{ fontSize: 13, color: 'var(--m-muted)', padding: '1rem 0' }}>No overdue or ready-to-close instruments found for {freeBank}.</div>
            ) : (
              <div style={{ display: 'grid', gap: 8 }}>
                {freeDrawerItems.map((inst: any) => (
                  <div
                    key={inst.id}
                    style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '0.65rem 0.8rem', borderRadius: 8, border: '1px solid var(--m-border, #e2e8f0)' }}
                  >
                    <div>
                      <div className="mono" style={{ fontSize: 13, fontWeight: 600 }}>
                        {inst.deal_no} {inst.bank_ref_no ? `· ${inst.bank_ref_no}` : ''}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--m-muted)', marginTop: 2 }}>
                        {inst.status} · Limit: <strong>{formatInrShort(inst.amount_inr)}</strong> · Margin: {formatInrShort(inst.required_margin_inr)}
                        {Number(inst.commission_wasted_to_date || 0) > 0 ? ` · Comm bleed: ${formatInrShort(inst.commission_wasted_to_date)}` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="m-btn m-btn-primary m-btn-sm"
                      onClick={() => {
                        setFreeBank(null);
                        onNavigate(`/instruments/${inst.id}`);
                      }}
                    >
                      Open case <ArrowRight size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
