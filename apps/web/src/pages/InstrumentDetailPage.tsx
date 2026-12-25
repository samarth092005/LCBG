import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, CheckmarkFilled } from '@carbon/icons-react';
import { apiFetch, apiUpload } from '../api/client';
import { SessionUser } from '../components/AuthView';
import { BankBadge } from '../components/BankBadge';
import { buildMilestonesForInstrument } from '../components/DetailDrawer';
import { MilestoneNode, MilestoneStepper } from '../components/MilestoneStepper';
import { PartySwimlane } from '../components/PartySwimlane';
import { StatusPill } from '../components/StatusPill';
import { formatDate, formatInrExact, formatInrShort } from '../utils/format';

export const InstrumentDetailPage: React.FC<{
  user: SessionUser;
  onToast: (msg: string) => void;
}> = ({ user, onToast }) => {
  const { id } = useParams();
  const navigate = useNavigate();
  const [inst, setInst] = useState<any>(null);
  const [tab, setTab] = useState<'terms' | 'closure' | 'financials' | 'audit'>('terms');
  const [postings, setPostings] = useState<any[] | null>(null);
  const [postingsErr, setPostingsErr] = useState('');
  const [letter, setLetter] = useState<any>(null);
  const [uploadDocType, setUploadDocType] = useState<string | null>(null);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [claimEdit, setClaimEdit] = useState('');
  const [bankRefEdit, setBankRefEdit] = useState('');
  const [fdEdit, setFdEdit] = useState('');

  const load = () => {
    apiFetch(`/instruments/${id}`, user.email).then((d) => {
      setInst(d);
      setClaimEdit(d.claim_expiry_date || '');
      setBankRefEdit(d.bank_ref_no || '');
      setFdEdit(d.margin_fd_no || '');
    }).catch(() => {});
    apiFetch(`/instruments/${id}/postings`, user.email)
      .then((d) => { setPostings(d.postings); setPostingsErr(''); })
      .catch((e) => { setPostings(null); setPostingsErr(e.message); });
  };

  useEffect(() => { load(); }, [id, user.email]);

  const openLetter = (type: string) => {
    apiFetch(`/instruments/${id}/draft-letter?type=${type}`, user.email)
      .then(setLetter)
      .catch((e) => onToast(`Draft letter failed: ${e.message}`));
  };

  const getMilestoneActionLabel = (step: MilestoneNode): string | null => {
    if (step.id === 'B3V') return 'Upload verification';
    if (step.id === 'B4' || step.id === 'L4') return 'Draft extension letter';
    if (step.id === 'B7') return 'Upload release letter';
    if (step.id === 'B8') return 'Upload cancellation advice';
    if (step.id === 'L5') return 'Upload doc arrival advice';
    if (step.id === 'L6') return 'Upload acceptance advice';
    if (step.id === 'L7') return 'Upload Bill of Entry';
    return null;
  };

  const handleMilestoneAction = (step: MilestoneNode) => {
    if (step.id === 'B3V') setUploadDocType('BANK_VERIFICATION');
    else if (step.id === 'B4' || step.id === 'L4') openLetter('EXTENSION');
    else if (step.id === 'B7') setUploadDocType('RELEASE_LETTER');
    else if (step.id === 'B8') setUploadDocType('CANCELLATION_ADVICE');
    else if (step.id === 'L5') setUploadDocType('DOC_ARRIVAL_ADVICE');
    else if (step.id === 'L6') setUploadDocType('ACCEPTANCE_ADVICE');
    else if (step.id === 'L7') setUploadDocType('BILL_OF_ENTRY');
  };

  if (!inst) return <div className="skel" style={{ height: 220 }} />;

  const closureChecks: Array<{ item_code: string; item_label: string; done: boolean; auto: boolean }> = inst.closure_checks || [];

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
            <span className="mono" style={{ fontSize: 12, color: 'var(--m-subtle)' }}>{inst.deal_no} · {inst.kind} · v{inst.version_no}</span>
          </div>
          <h1 className="page-h1 mono">{inst.bank_ref_no || inst.deal_no}</h1>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button type="button" className="m-btn m-btn-primary m-btn-sm" onClick={() => openLetter('CANCELLATION')}>Draft cancellation</button>
          <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={() => openLetter('EXTENSION')}>Draft extension</button>
          <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => openLetter('VERIFICATION')}>Draft verification</button>
        </div>
      </div>

      {/* 3-Party Swimlane Flow & Documents Strip (Spec §8.1) */}
      <div className="card" style={{ marginBottom: '1.25rem' }}>
        {inst.flow?.lanes?.length > 0 && inst.flow?.steps?.length > 0 ? (
          <PartySwimlane
            flow={inst.flow}
            onUploadDoc={(dt) => setUploadDocType(dt)}
            onDraftLetter={(t) => openLetter(t)}
          />
        ) : (
          <MilestoneStepper
            steps={buildMilestonesForInstrument(inst)}
            getActionLabel={getMilestoneActionLabel}
            onAction={handleMilestoneAction}
          />
        )}
      </div>

      <div className="subtabs">
        {([
          ['terms', 'Terms & Links'],
          ['closure', `Closure (${inst.closure_items_done}/${inst.closure_items_total})`],
          ['financials', `Financials & FI (${(inst.flows || []).length})`],
          ['audit', `Risk & Audit (${(inst.breaks?.length || 0) + (inst.alerts?.length || 0) + (inst.validations?.length || 0)})`],
        ] as const).map(([k, lbl]) => (
          <button key={k} type="button" className={`subtab ${tab === k ? 'active' : ''}`} onClick={() => setTab(k)}>{lbl}</button>
        ))}
      </div>

      {tab === 'terms' && (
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
            <div className="m-field">
              <label className="m-label">Claim expiry date (YYYY-MM-DD)</label>
              <input className="m-input mono" value={claimEdit} onChange={(e) => setClaimEdit(e.target.value)} />
            </div>
            <div className="m-field">
              <label className="m-label">Bank reference no</label>
              <input className="m-input mono" value={bankRefEdit} onChange={(e) => setBankRefEdit(e.target.value)} />
            </div>
            <div className="m-field">
              <label className="m-label">Margin FD no</label>
              <input className="m-input mono" value={fdEdit} onChange={(e) => setFdEdit(e.target.value)} />
            </div>
            <button
              type="button"
              className="m-btn m-btn-primary m-btn-sm"
              style={{ marginTop: '0.5rem' }}
              onClick={() => apiFetch(`/instruments/${id}/portal-fields`, user.email, { method: 'PATCH', body: JSON.stringify({ claim_expiry_date: claimEdit, bank_ref_no: bankRefEdit, margin_fd_no: fdEdit }) }).then(() => { onToast('Portal fields updated & logged.'); load(); }).catch((e) => onToast(`Save failed: ${e.message}`))}
            >
              Save fields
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
          {closureChecks.length === 0 ? (
            <p className="card-sub">No closure checklist items generated yet.</p>
          ) : closureChecks.map((ci) => (
            <label key={ci.item_code} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.75rem 0', borderBottom: '1px solid var(--m-border)', cursor: 'pointer', fontSize: 13 }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                <input
                  type="checkbox"
                  checked={ci.done}
                  disabled={ci.auto}
                  title={ci.auto ? 'Auto-derived from SAP/bank data — read-only' : 'Manual confirmation'}
                  onChange={(e) => {
                    if (ci.auto) return;
                    apiFetch(`/instruments/${id}/closure-checks/${ci.item_code}`, user.email, { method: 'POST', body: JSON.stringify({ done: e.target.checked }) }).then(() => { onToast(`${ci.item_code} updated.`); load(); }).catch((err) => onToast(`Update failed: ${err.message}`));
                  }}
                />
                <span style={{ textDecoration: ci.done ? 'line-through' : 'none', color: ci.done ? 'var(--m-muted)' : 'var(--m-ink)' }}>{ci.item_label}</span>
              </span>
              <span className="pill" style={{ background: ci.auto ? 'var(--m-accent-soft)' : 'var(--m-surface-muted)', color: ci.auto ? 'var(--m-accent)' : 'var(--m-muted)' }}>
                {ci.auto ? 'Auto' : 'Manual'}
              </span>
            </label>
          ))}
        </div>
      )}

      {tab === 'financials' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <div className="card">
          <h3 className="card-title" style={{ marginBottom: '0.75rem' }}>TRM Flows &amp; Charges</h3>
          {(inst.flows || []).length === 0 ? <p className="card-sub">No flows recorded.</p> : (
            <div className="m-table-wrap">
              <table className="m-table">
                <thead><tr><th>Flow ID</th><th>Category</th><th>Type</th><th style={{ textAlign: 'right' }}>Amount</th><th>Due Date</th><th>Posted</th></tr></thead>
                <tbody>
                  {(inst.flows || []).map((fl: any, idx: number) => (
                    <tr key={idx}>
                      <td className="mono">{fl.sap_flow_id || '—'}</td>
                      <td><span className="pill" style={{ background: 'var(--m-accent-soft)', color: 'var(--m-accent)' }}>{fl.category}</span></td>
                      <td className="mono">{fl.flow_type || '—'}</td>
                      <td className="num">{fl.currency} {formatInrExact(fl.amount)}</td>
                      <td className="mono">{fl.due_date ? formatDate(fl.due_date) : '—'}</td>
                      <td>{fl.posted ? 'Yes' : 'Pending'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div className="card">
          <h3 className="card-title" style={{ marginBottom: '0.75rem' }}>FI Postings</h3>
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
        </div>
      )}

      {tab === 'terms' && (inst.drawings?.length > 0 || inst.discrepancies?.length > 0 || inst.reductions?.length > 0 || inst.relations?.length > 0 || inst.shares?.length > 0 || inst.transfers?.length > 0 || inst.custody?.length > 0) && (
        <div className="grid-2" style={{ marginTop: '1rem' }}>
          <div className="card">
            <h3 className="card-title" style={{ marginBottom: '0.6rem' }}>Drawings &amp; Discrepancies</h3>
            {(inst.drawings || []).length === 0 ? <p className="card-sub">No LC drawings recorded.</p> : (inst.drawings || []).map((dr: any, idx: number) => (
              <div key={idx} style={{ padding: '0.5rem 0', borderBottom: '1px solid var(--m-border)', fontSize: 12.5 }}>
                <span className="mono">#{dr.presentation_no} · {dr.bl_no || '—'}</span> · {dr.currency} {dr.amount} · Paid: {dr.paid_date ? formatDate(dr.paid_date) : 'Unpaid'} · BoE: {dr.boe_no || '—'}
              </div>
            ))}
            {(inst.discrepancies || []).map((dc: any, idx: number) => (
              <div key={`d${idx}`} style={{ padding: '0.5rem 0', borderBottom: '1px solid var(--m-border)', fontSize: 12.5, color: 'var(--m-rose)' }}>
                Discrepancy #{dc.presentation_no}: {dc.discrepancies} — <strong>{dc.decision}</strong>
              </div>
            ))}
          </div>
          <div className="card">
            <h3 className="card-title" style={{ marginBottom: '0.6rem' }}>Reductions, Relations, Shares, Transfers &amp; Custody</h3>
            {(inst.reductions || []).map((r: any, idx: number) => (
              <div key={`r${idx}`} style={{ padding: '0.45rem 0', borderBottom: '1px solid var(--m-border)', fontSize: 12.5 }}>
                Reduction due {formatDate(r.due_date)}: {formatInrExact(r.new_amount)} ({r.status})
              </div>
            ))}
            {(inst.relations || []).map((rel: any, idx: number) => (
              <div key={`rl${idx}`} style={{ padding: '0.45rem 0', borderBottom: '1px solid var(--m-border)', fontSize: 12.5 }}>
                Relation ({rel.direction}): <span className="mono">{rel.relation}</span> → {rel.related_deal_no}
              </div>
            ))}
            {(inst.shares || []).map((sh: any, idx: number) => (
              <div key={`sh${idx}`} style={{ padding: '0.45rem 0', borderBottom: '1px solid var(--m-border)', fontSize: 12.5 }}>
                Consortium share: {sh.bank_short} · {sh.share_pct}% ({sh.bank_ref_no || '—'})
              </div>
            ))}
            {(inst.transfers || []).map((tf: any, idx: number) => (
              <div key={`tf${idx}`} style={{ padding: '0.45rem 0', borderBottom: '1px solid var(--m-border)', fontSize: 12.5 }}>
                LC transfer to {tf.second_beneficiary} · {tf.amount} ({tf.transfer_date ? formatDate(tf.transfer_date) : '—'})
              </div>
            ))}
            {(inst.custody || []).map((cl: any, idx: number) => (
              <div key={`cl${idx}`} style={{ padding: '0.45rem 0', borderBottom: '1px solid var(--m-border)', fontSize: 12.5 }}>
                Custody: <strong>{cl.holder}</strong> since {formatDate(cl.since)} {cl.note ? `· ${cl.note}` : ''}
              </div>
            ))}
            {![inst.reductions, inst.relations, inst.shares, inst.transfers, inst.custody].some((arr) => (arr || []).length > 0) && (
              <p className="card-sub">No additional structures or custody entries.</p>
            )}
          </div>
        </div>
      )}

      {tab === 'audit' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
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
        <div className="card">
          <h3 className="card-title" style={{ marginBottom: '0.75rem' }}>Version &amp; Amendment History</h3>
          {(inst.versions || []).length === 0 ? <p className="card-sub">No versions recorded.</p> : (
            <div className="m-table-wrap">
              <table className="m-table">
                <thead><tr><th>Version</th><th>Change</th><th>Field</th><th>Old</th><th>New</th><th>Effective</th></tr></thead>
                <tbody>
                  {(inst.versions || []).map((v: any, idx: number) => (
                    <tr key={idx}>
                      <td className="mono">v{v.version_no}</td>
                      <td>{v.change_type}</td>
                      <td className="mono">{v.field || '—'}</td>
                      <td className="mono">{v.old_value || '—'}</td>
                      <td className="mono">{v.new_value || '—'}</td>
                      <td className="mono">{v.effective_date ? formatDate(v.effective_date) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card">
          <h3 className="card-title" style={{ marginBottom: '0.75rem' }}>Validation Findings (V1–V24)</h3>
          {(inst.validations || []).length === 0 ? <p className="card-sub">No validation issues found.</p> : (
            <table className="m-table">
              <thead><tr><th>Rule</th><th>Severity</th><th>Message</th></tr></thead>
              <tbody>
                {inst.validations.map((v: any, idx: number) => (
                  <tr key={idx}>
                    <td className="mono">{v.rule_id}</td>
                    <td><span className="pill" style={{ background: v.severity === 'BLOCKING' ? 'var(--m-rose-soft)' : 'var(--m-amber-soft)', color: v.severity === 'BLOCKING' ? 'var(--m-rose)' : '#b45309' }}>{v.severity}</span></td>
                    <td>{v.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="card">
          <h3 className="card-title" style={{ marginBottom: '0.75rem' }}>Audit Trail</h3>
          {(inst.history || []).length === 0 ? (
            <p className="card-sub">No portal edits recorded yet. Save a field or tick a closure item to generate an audit entry.</p>
          ) : inst.history.map((h: any) => (
            <div key={h.id} style={{ padding: '0.75rem 0', borderBottom: '1px solid var(--m-border)', fontSize: 13 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontWeight: 500 }}>
                <CheckmarkFilled size={14} color="#10b981" /> {h.event_type}
              </div>
              <div className="mono" style={{ fontSize: 11, color: 'var(--m-subtle)', marginTop: 2 }}>{h.occurred_at} · {h.actor_id || h.actor_type}</div>
              <div className="mono" style={{ fontSize: 11, color: 'var(--m-muted)', marginTop: 2 }}>{JSON.stringify(h.after)}</div>
            </div>
          ))}
        </div>
        </div>
      )}

      {uploadDocType && (
        <div className="modal-center" onClick={() => { setUploadDocType(null); setUploadFile(null); }}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ margin: '0 0 0.25rem 0' }}>Upload {uploadDocType.replace(/_/g, ' ')}</h3>
            <p className="card-sub" style={{ marginBottom: '0.85rem' }}>
              Attached to <strong>{inst.bank_ref_no || inst.deal_no}</strong> (ID #{inst.id}) · max 20 MB · SHA-256 verified.
            </p>
            <input type="file" accept=".pdf,.png,.jpg,.jpeg,.xlsx,.csv" onChange={(e) => setUploadFile(e.target.files?.[0] || null)} />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '1.1rem' }}>
              <button type="button" className="m-btn m-btn-ghost" onClick={() => { setUploadDocType(null); setUploadFile(null); }}>Cancel</button>
              <button
                type="button"
                className="m-btn m-btn-primary"
                disabled={!uploadFile}
                onClick={() => {
                  if (!uploadFile) return;
                  const fd = new FormData();
                  fd.append('file', uploadFile);
                  fd.append('instrument_id', String(inst.id));
                  fd.append('doc_type', uploadDocType);
                  apiUpload('/uploads/document', user.email, fd)
                    .then(() => {
                      onToast(`${uploadDocType} uploaded.`);
                      setUploadDocType(null);
                      setUploadFile(null);
                      load();
                    })
                    .catch((err) => onToast(`Upload failed: ${err.message}`));
                }}
              >
                Upload
              </button>
            </div>
          </div>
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
                const a = document.createElement('a'); a.href = url; a.download = `${inst.bank_ref_no || inst.deal_no}_draft.txt`; a.click();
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
