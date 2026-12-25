import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, CheckmarkFilled } from '@carbon/icons-react';
import { apiFetch } from '../api/client';
import { SessionUser } from '../components/AuthView';
import { BankBadge } from '../components/BankBadge';
import { buildMilestonesForInstrument } from '../components/DetailDrawer';
import { MilestoneStepper } from '../components/MilestoneStepper';
import { StatusPill } from '../components/StatusPill';
import { formatDate, formatInrExact, formatInrShort } from '../utils/format';

export const InstrumentDetailPage: React.FC<{
  user: SessionUser;
  onToast: (msg: string) => void;
}> = ({ user, onToast }) => {
  const { id } = useParams();
  const navigate = useNavigate();
  const [inst, setInst] = useState<any>(null);
  const [tab, setTab] = useState<'overview' | 'closure' | 'postings' | 'recon' | 'history'>('overview');
  const [postings, setPostings] = useState<any[] | null>(null);
  const [postingsErr, setPostingsErr] = useState('');
  const [letter, setLetter] = useState<any>(null);
  const [claimEdit, setClaimEdit] = useState('');

  const load = () => {
    apiFetch(`/instruments/${id}`, user.email).then((d) => {
      setInst(d);
      setClaimEdit(d.claim_expiry_date || '');
    }).catch(() => {});
    apiFetch(`/instruments/${id}/postings`, user.email)
      .then((d) => { setPostings(d.postings); setPostingsErr(''); })
      .catch((e) => { setPostings(null); setPostingsErr(e.message); });
  };

  useEffect(() => { load(); }, [id, user.email]);

  const checklist = useMemo(() => {
    if (!inst) return [];
    if (inst.kind === 'RECEIVED_BG') {
      return [
        { code: 'RBG_1', label: 'Supplier contract obligations complete', auto: false },
        { code: 'RBG_2', label: 'Original BG returned to supplier (custody log)', auto: false },
        { code: 'RBG_3', label: 'Deal closed in TRM', auto: true },
      ];
    }
    return [
      { code: 'BG_1', label: 'Underlying obligation finished', auto: false },
      { code: 'BG_2', label: 'Original returned or release letter received (B7)', auto: false },
      { code: 'BG_3', label: 'Bank cancellation advice received (B8)', auto: true },
      { code: 'BG_4', label: 'Claim expiry passed or bank cancelled earlier', auto: true },
      { code: 'BG_5', label: 'Margin FD released', auto: true },
      { code: 'BG_6', label: 'Commission stopped after cancellation', auto: true },
      { code: 'BG_7', label: 'Contingent liability removed in FI', auto: true },
      { code: 'BG_8', label: 'Deal settled / expired in TRM', auto: true },
      { code: 'BG_9', label: 'Not on latest bank statement (R1)', auto: true },
    ];
  }, [inst]);

  const openLetter = (type: string) => {
    apiFetch(`/instruments/${id}/draft-letter?type=${type}`, user.email).then(setLetter).catch(() => {});
  };

  if (!inst) return <div className="skel" style={{ height: 220 }} />;

  return (
    <div>
      <button type="button" className="m-btn m-btn-ghost m-btn-sm" style={{ marginBottom: '1rem' }} onClick={() => navigate('/portfolio')}>
        <ArrowLeft size={14} /> Back to Portfolio
      </button>

      <div className="page-head">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', marginBottom: '0.35rem' }}>
            <StatusPill status={inst.status} />
            <BankBadge code={inst.bank_short} />
            <span className="mono" style={{ fontSize: 12, color: 'var(--m-subtle)' }}>{inst.deal_no} · {inst.kind}</span>
          </div>
          <h1 className="page-h1 mono">{inst.bank_ref_no || inst.deal_no}</h1>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button type="button" className="m-btn m-btn-primary m-btn-sm" onClick={() => openLetter('CANCELLATION')}>Draft cancellation</button>
          <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={() => openLetter('EXTENSION')}>Draft extension</button>
          <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => openLetter('VERIFICATION')}>Draft verification</button>
        </div>
      </div>

      {/* Circular Connected Milestone Stepper */}
      <div className="card" style={{ marginBottom: '1.25rem' }}>
        <MilestoneStepper
          steps={buildMilestonesForInstrument(inst)}
          actionLabel="Draft cancellation letter"
          onAction={() => openLetter('CANCELLATION')}
        />
      </div>

      <div className="subtabs">
        {([
          ['overview', 'Overview'],
          ['closure', `Closure (${inst.closure_items_done}/${inst.closure_items_total})`],
          ['postings', 'FI Postings'],
          ['recon', `Recon & Alerts (${(inst.breaks?.length || 0) + (inst.alerts?.length || 0)})`],
          ['history', `History (${inst.history?.length || 0})`],
        ] as const).map(([k, lbl]) => (
          <button key={k} type="button" className={`subtab ${tab === k ? 'active' : ''}`} onClick={() => setTab(k)}>{lbl}</button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="grid-2">
          <div className="card">
            <h3 className="card-title" style={{ marginBottom: '0.9rem' }}>Key terms</h3>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.9rem', fontSize: 13 }}>
              <div><div className="card-sub">Counterparty</div><div style={{ fontWeight: 500, marginTop: 2 }}>{inst.counterparty_name}</div></div>
              <div><div className="card-sub">Amount (INR)</div><div className="mono" style={{ fontWeight: 600, marginTop: 2 }}>{formatInrExact(inst.amount_inr)}</div></div>
              <div><div className="card-sub">Start date</div><div className="mono" style={{ marginTop: 2 }}>{formatDate(inst.start_date)}</div></div>
              <div><div className="card-sub">Validity / Expiry</div><div className="mono" style={{ marginTop: 2 }}>{formatDate(inst.end_date)}</div></div>
              <div><div className="card-sub">Claim expiry</div><div className="mono" style={{ marginTop: 2 }}>{formatDate(inst.claim_expiry_date)}</div></div>
              <div><div className="card-sub">Margin FD</div><div className="mono" style={{ marginTop: 2 }}>{inst.margin_fd_no || '—'} ({formatInrShort(inst.required_margin_inr)})</div></div>
              <div><div className="card-sub">Commission wasted</div><div className="mono" style={{ marginTop: 2, color: inst.commission_wasted_to_date > 0 ? 'var(--m-rose)' : 'inherit' }}>{formatInrExact(inst.commission_wasted_to_date)}</div></div>
              <div><div className="card-sub">Business / PC</div><div className="mono" style={{ marginTop: 2 }}>{inst.business} · {inst.profit_center}</div></div>
            </div>
          </div>

          <div className="card">
            <h3 className="card-title" style={{ marginBottom: '0.35rem' }}>Portal-entered fields</h3>
            <p className="card-sub" style={{ marginBottom: '1rem' }}>Editable when not stored in SAP S21. Recorded in immutable audit log.</p>
            <label className="m-label">Claim expiry date (YYYY-MM-DD)</label>
            <input className="m-input mono" value={claimEdit} onChange={(e) => setClaimEdit(e.target.value)} />
            <button
              type="button"
              className="m-btn m-btn-primary m-btn-sm"
              style={{ marginTop: '0.85rem' }}
              onClick={() => apiFetch(`/instruments/${id}/portal-fields`, user.email, { method: 'PATCH', body: JSON.stringify({ claim_expiry_date: claimEdit }) }).then(() => { onToast('Claim expiry updated & logged.'); load(); })}
            >
              Save field
            </button>
          </div>
        </div>
      )}

      {tab === 'closure' && (
        <div className="card">
          <div className="card-head">
            <h3 className="card-title">Closure checklist</h3>
            <span className="pill" style={{ background: 'var(--m-accent-soft)', color: 'var(--m-accent)' }}>
              {inst.closure_items_done} of {inst.closure_items_total} complete
            </span>
          </div>
          {checklist.map((ci) => {
            const done = Boolean(inst._checks?.[ci.code]);
            return (
              <label key={ci.code} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.75rem 0', borderBottom: '1px solid var(--m-border)', cursor: 'pointer', fontSize: 13 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                  <input
                    type="checkbox"
                    checked={done}
                    onChange={(e) => apiFetch(`/instruments/${id}/closure-checks/${ci.code}`, user.email, { method: 'POST', body: JSON.stringify({ done: e.target.checked }) }).then(() => { onToast(`${ci.code} updated.`); load(); })}
                  />
                  <span style={{ textDecoration: done ? 'line-through' : 'none', color: done ? 'var(--m-muted)' : 'var(--m-ink)' }}>{ci.label}</span>
                </span>
                <span className="pill" style={{ background: ci.auto ? 'var(--m-accent-soft)' : 'var(--m-surface-muted)', color: ci.auto ? 'var(--m-accent)' : 'var(--m-muted)' }}>
                  {ci.auto ? 'Auto' : 'Manual'}
                </span>
              </label>
            );
          })}
        </div>
      )}

      {tab === 'postings' && (
        <div className="card">
          {postingsErr ? (
            <div style={{ fontSize: 13, color: 'var(--m-muted)' }}>{postingsErr}</div>
          ) : (
            <div className="m-table-wrap">
              <table className="m-table">
                <thead><tr><th>FI Doc</th><th>GL</th><th style={{ textAlign: 'right' }}>Amount</th><th>Date</th><th>Reference key (internal)</th></tr></thead>
                <tbody>
                  {(postings || []).map((p, idx) => (
                    <tr key={idx}>
                      <td className="mono">{p.fi_doc_no}</td>
                      <td className="mono">{p.gl_account}</td>
                      <td className="num">{formatInrExact(p.amount)}</td>
                      <td className="mono">{p.posting_date}</td>
                      <td className="mono">{p.reference_key}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'recon' && (
        <div className="grid-2">
          <div className="card">
            <h3 className="card-title" style={{ marginBottom: '0.75rem' }}>Reconciliation breaks</h3>
            {(inst.breaks || []).length === 0 ? <p className="card-sub">No open breaks.</p> : inst.breaks.map((b: any) => (
              <div key={b.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '0.6rem 0', borderBottom: '1px solid var(--m-border)', fontSize: 13 }}>
                <span className="mono">{b.check_id} · {b.break_type}</span>
                <span className="pill" style={{ background: 'var(--m-rose-soft)', color: 'var(--m-rose)' }}>{b.status}</span>
              </div>
            ))}
          </div>
          <div className="card">
            <h3 className="card-title" style={{ marginBottom: '0.75rem' }}>Alerts</h3>
            {(inst.alerts || []).length === 0 ? <p className="card-sub">No open alerts.</p> : inst.alerts.map((a: any) => (
              <div key={a.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '0.6rem 0', borderBottom: '1px solid var(--m-border)', fontSize: 13 }}>
                <span>{a.title}</span>
                <span className="pill" style={{ background: 'var(--m-amber-soft)', color: '#b45309' }}>{a.severity}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'history' && (
        <div className="card">
          {(inst.history || []).length === 0 ? (
            <p className="card-sub">No portal edits recorded yet. Save a field or tick a closure item to generate an audit entry.</p>
          ) : inst.history.map((h: any) => (
            <div key={h.id} style={{ padding: '0.75rem 0', borderBottom: '1px solid var(--m-border)', fontSize: 13 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontWeight: 500 }}>
                <CheckmarkFilled size={14} color="#10b981" /> {h.event_type}
              </div>
              <div className="mono" style={{ fontSize: 11, color: 'var(--m-subtle)', marginTop: 2 }}>{h.occurred_at} · {h.actor_id} ({h.actor_role})</div>
              <div className="mono" style={{ fontSize: 11, color: 'var(--m-muted)', marginTop: 2 }}>{JSON.stringify(h.after)}</div>
            </div>
          ))}
        </div>
      )}

      {letter && (
        <div className="modal-center" onClick={() => setLetter(null)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ margin: '0 0 0.25rem 0' }}>Draft bank letter</h3>
            <p className="card-sub" style={{ marginBottom: '0.85rem' }}>For human review only — the portal never sends messages to banks.</p>
            <div style={{ fontSize: 12.5, marginBottom: '0.35rem' }}><strong>To:</strong> {letter.to}</div>
            <div style={{ fontSize: 12.5, marginBottom: '0.75rem' }}><strong>Subject:</strong> {letter.subject}</div>
            <pre className="mono" style={{ whiteSpace: 'pre-wrap', background: 'var(--m-surface-muted)', padding: '1rem', borderRadius: 10, fontSize: 11.5, border: '1px solid var(--m-border)' }}>{letter.body}</pre>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '1rem' }}>
              <button type="button" className="m-btn m-btn-ghost" onClick={() => {
                const blob = new Blob([`To: ${letter.to}\nSubject: ${letter.subject}\n\n${letter.body}`], { type: 'text/plain' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a'); a.href = url; a.download = `${inst.bank_ref_no}_draft.txt`; a.click();
                URL.revokeObjectURL(url);
                onToast('Draft downloaded as .txt');
              }}>Download .txt</button>
              <button type="button" className="m-btn m-btn-primary" onClick={() => { navigator.clipboard?.writeText(`${letter.subject}\n\n${letter.body}`); setLetter(null); onToast('Copied to clipboard.'); }}>
                Copy text
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
