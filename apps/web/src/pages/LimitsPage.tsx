import React, { useEffect, useState } from 'react';
import { apiFetch } from '../api/client';
import { SessionUser } from '../components/AuthView';
import { BankBadge } from '../components/BankBadge';
import { formatInrShort } from '../utils/format';

export const LimitsPage: React.FC<{ user: SessionUser; onNavigate: (p: string) => void }> = ({ user, onNavigate }) => {
  const [sub, setSub] = useState<'util' | 'whatif'>('util');
  const [limits, setLimits] = useState<any[]>([]);
  const [banks, setBanks] = useState<any[]>([]);
  const [reqBank, setReqBank] = useState('ICICI');
  const [reqType, setReqType] = useState<'BG' | 'LC'>('BG');
  const [reqAmt, setReqAmt] = useState(60000000);
  const [result, setResult] = useState<any>(null);

  useEffect(() => {
    apiFetch('/limits', user.email).then((d) => { setLimits(d.limits || []); setBanks(d.banks || []); }).catch(() => {});
  }, [user.email]);

  const runCheck = () => {
    const bankId = banks.find((b) => b.short_code === reqBank)?.id || 3;
    apiFetch('/limits/what-if', user.email, { method: 'POST', body: JSON.stringify({ bankId, type: reqType, amountInr: reqAmt }) }).then(setResult);
  };

  return (
    <div>
      <div className="page-head">
        <div><h1 className="page-h1">Limits</h1><p className="page-sub">Sanctioned NFB capacity, headroom &amp; What-If simulator</p></div>
      </div>

      <div className="subtabs">
        <button type="button" className={`subtab ${sub === 'util' ? 'active' : ''}`} onClick={() => setSub('util')}>Utilization Matrix</button>
        <button type="button" className={`subtab ${sub === 'whatif' ? 'active' : ''}`} onClick={() => setSub('whatif')}>What-If Simulator</button>
      </div>

      {sub === 'whatif' && (
        <div className="card" style={{ marginBottom: '1.25rem' }}>
          <h3 className="card-title" style={{ marginBottom: '0.85rem' }}>Simulate a new LC or BG issuance</h3>
          <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <div><label className="m-label">Bank</label><select className="m-select" style={{ width: 140 }} value={reqBank} onChange={(e) => setReqBank(e.target.value)}>{['HDFC', 'SBI', 'ICICI', 'AXIS', 'KOTAK'].map((b) => <option key={b}>{b}</option>)}</select></div>
            <div><label className="m-label">Bucket</label><select className="m-select" style={{ width: 110 }} value={reqType} onChange={(e) => setReqType(e.target.value as 'BG' | 'LC')}><option value="BG">BG</option><option value="LC">LC</option></select></div>
            <div><label className="m-label">Amount (INR)</label><input className="m-input mono" type="number" value={reqAmt} onChange={(e) => setReqAmt(Number(e.target.value))} /></div>
            <button type="button" className="m-btn m-btn-primary" onClick={runCheck}>Run check</button>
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
                      {s.kind === 'CLOSE_OVERDUE' && <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => onNavigate('/portfolio?tab=closure&view=overdue')}>Open closure list</button>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="card" style={{ padding: '0.5rem 0.75rem' }}>
        <div className="m-table-wrap">
          <table className="m-table">
            <thead><tr><th>Bank</th><th>Bucket</th><th style={{ textAlign: 'right' }}>Sanctioned</th><th style={{ textAlign: 'right' }}>Used</th><th style={{ textAlign: 'right' }}>Headroom</th><th style={{ textAlign: 'right' }}>Util %</th></tr></thead>
            <tbody>
              {limits.map((l, idx) => (
                <tr key={idx}>
                  <td><BankBadge code={l.bank_short} /></td>
                  <td className="mono">{l.limit_type}</td>
                  <td className="num">{formatInrShort(l.sanctioned_inr)}</td>
                  <td className="num">{formatInrShort(l.used_inr)}</td>
                  <td className="num">{formatInrShort(l.headroom_inr)}</td>
                  <td className="num">
                    <span className="pill" style={{ background: l.utilisation_pct >= 90 ? 'var(--m-rose-soft)' : 'var(--m-emerald-soft)', color: l.utilisation_pct >= 90 ? 'var(--m-rose)' : '#047857' }}>
                      {l.utilisation_pct}%
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
