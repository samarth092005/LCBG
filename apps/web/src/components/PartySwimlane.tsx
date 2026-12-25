import React, { useMemo, useState } from 'react';
import { Checkmark, ChevronDown, ChevronRight, DocumentAdd, MailAll, WarningFilled } from '@carbon/icons-react';
import { formatDate, formatInrExact, formatInrShort } from '../utils/format';

export interface FlowLane {
  id: string;
  label: string;
  color: 'blue' | 'purple' | 'teal';
}

export interface FlowStepNode {
  step_id: string;
  label: string;
  lane: string;
  track: 'MAIN' | 'EVENT';
  step_order: number;
  step_type: 'AUTO' | 'CONFIRM' | 'AUTO_DOC';
  requires_checker?: boolean;
  state: 'DONE' | 'WAITING' | 'EVIDENCE_PENDING' | 'BLOCKED' | 'OVERDUE' | 'SKIPPED' | 'NOT_STARTED' | 'OUT_OF_ORDER';
  waiting_on_party?: string | null;
  waiting_on_detail?: string | null;
  due_date?: string | null;
  reached_on?: string | null;
  checks?: Array<{ code: string; party: string; status: string; detail: string }>;
  override_by?: string | null;
  override_reason?: string | null;
}

export interface RequiredDocChip {
  doc_type: string;
  label: string;
  copies: number;
  due_date?: string | null;
  state: 'REQUIRED' | 'DUE' | 'RECEIVED' | 'VERIFIED' | 'REJECTED' | 'WAIVED';
  document_id?: number | null;
  reject_reason?: string | null;
}

export interface PartyFlowData {
  lanes: FlowLane[];
  steps: FlowStepNode[];
  required_documents: RequiredDocChip[];
  party_checks?: Array<{ step_id: string; code: string; party: string; label: string; status: string; detail: string; override_by?: string | null }>;
  next_action?: { step_id: string; label: string; waiting_on_party?: string | null; waiting_on_detail?: string | null; state: string } | null;
}

interface PhaseGroup {
  id: string;
  title: string;
  steps: FlowStepNode[];
}

function groupStepsIntoPhases(steps: FlowStepNode[]): PhaseGroup[] {
  const ordered = [...steps].filter((s) => s.track === 'MAIN' && s.state !== 'SKIPPED').sort((a, b) => a.step_order - b.step_order);
  const buckets: Record<string, FlowStepNode[]> = { p1: [], p2: [], p3: [], p4: [] };
  for (const s of ordered) {
    const id = s.step_id;
    if (['IL-01', 'IL-02', 'IL-03', 'BG-01', 'BG-02', 'BG-03', 'RB-01'].includes(id)) buckets.p1.push(s);
    else if (['IL-04', 'IL-05', 'IL-06', 'IL-07', 'BG-04', 'BG-05', 'BG-06', 'BG-07', 'RB-02', 'RB-03'].includes(id)) buckets.p2.push(s);
    else if (['IL-08', 'IL-09', 'IL-10', 'IL-12', 'IL-13', 'BG-08', 'RB-04', 'RB-05'].includes(id)) buckets.p3.push(s);
    else buckets.p4.push(s);
  }
  const defs = [
    { id: 'p1', title: 'Phase 1 · Setup & Approval' },
    { id: 'p2', title: 'Phase 2 · Issuance & Funding' },
    { id: 'p3', title: 'Phase 3 · Performance & Verification' },
    { id: 'p4', title: 'Phase 4 · Release & Closure' },
  ];
  return defs.map((d) => ({ ...d, steps: buckets[d.id] })).filter((g) => g.steps.length > 0);
}

const DOC_STYLE: Record<string, { label: string; color: string; bg: string }> = {
  REQUIRED: { label: 'Required', color: 'var(--m-muted)', bg: 'var(--m-surface-muted)' },
  DUE: { label: 'Missing', color: '#dc2626', bg: 'rgba(239,68,68,0.1)' },
  RECEIVED: { label: 'Pending', color: '#b45309', bg: 'rgba(245,158,11,0.12)' },
  VERIFIED: { label: 'Verified', color: '#047857', bg: 'rgba(16,185,129,0.12)' },
  REJECTED: { label: 'Rejected', color: '#b91c1c', bg: 'rgba(239,68,68,0.12)' },
  WAIVED: { label: 'Waived', color: 'var(--m-subtle)', bg: 'var(--m-surface-muted)' },
};

const getStepUploadDoc = (sid: string): string | null => {
  if (sid === 'RB-03') return 'BANK_VERIFICATION';
  if (sid === 'BG-06' || sid === 'RB-02') return 'BG_SCAN';
  if (sid === 'BG-10') return 'RELEASE_LETTER';
  if (sid === 'BG-11') return 'CANCELLATION_ADVICE';
  if (sid === 'IL-06') return 'ISSUE_ADVICE';
  if (sid === 'IL-08') return 'BILL_OF_LADING';
  if (sid === 'IL-09') return 'DOC_ARRIVAL_ADVICE';
  if (sid === 'IL-10') return 'ACCEPTANCE_ADVICE';
  if (sid === 'IL-14') return 'BILL_OF_ENTRY';
  return null;
};

export const PartySwimlane: React.FC<{
  flow: PartyFlowData;
  inst?: any;
  onUploadDoc?: (docType: string) => void;
  onDraftLetter?: (type: 'CANCELLATION' | 'EXTENSION' | 'VERIFICATION') => void;
}> = ({ flow, inst, onUploadDoc, onDraftLetter }) => {
  const phases = useMemo(() => groupStepsIntoPhases(flow.steps), [flow.steps]);
  const mainSteps = useMemo(() => phases.flatMap((p) => p.steps), [phases]);
  const activeEvents = useMemo(() => flow.steps.filter((s) => s.track === 'EVENT' && s.state !== 'SKIPPED'), [flow.steps]);
  const [expandedId, setExpandedId] = useState<string>(flow.next_action?.step_id || '');

  const doneCount = mainSteps.filter((s) => s.state === 'DONE').length;
  const pct = mainSteps.length ? Math.round((doneCount / mainSteps.length) * 100) : 0;

  const laneLabel = (laneId: string) => {
    const found = flow.lanes.find((l) => l.id === laneId);
    if (!found) return laneId;
    if (found.color === 'blue') return 'Us';
    if (found.color === 'purple') return 'Bank';
    return found.label.split(' ')[0];
  };

  const partyTagStyle = (laneId: string) => {
    const found = flow.lanes.find((l) => l.id === laneId);
    if (found?.color === 'blue') return { bg: 'rgba(37,99,235,0.1)', color: '#1d4ed8' };
    if (found?.color === 'purple') return { bg: 'rgba(124,58,237,0.1)', color: '#6d28d9' };
    return { bg: 'rgba(13,148,136,0.1)', color: '#0f766e' };
  };

  const allChecks = flow.party_checks || [];
  const rollUp = (match: (p: string) => boolean) => {
    const sub = allChecks.filter((c) => match((c.party || '').toUpperCase()));
    return {
      total: sub.length,
      pass: sub.filter((c) => c.status === 'PASS').length,
      fail: sub.filter((c) => c.status === 'FAIL').length,
    };
  };
  const ourC = rollUp((p) => p.includes('BUYER') || p.includes('APPLICANT'));
  const bankC = rollUp((p) => p.includes('BANK'));
  const cpC = rollUp((p) => p.includes('SELLER') || p.includes('BENEFICIARY'));

  const renderDot = (state: FlowStepNode['state'], isCurrent: boolean) => {
    if (state === 'DONE') {
      return (
        <span style={{ width: 20, height: 20, borderRadius: '50%', background: '#10b981', color: '#fff', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
          <Checkmark size={12} />
        </span>
      );
    }
    if (state === 'BLOCKED' || state === 'OVERDUE') {
      return (
        <span style={{ width: 20, height: 20, borderRadius: '50%', background: '#ef4444', color: '#fff', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
          <WarningFilled size={11} />
        </span>
      );
    }
    if (isCurrent || state === 'EVIDENCE_PENDING') {
      return (
        <span style={{ width: 20, height: 20, borderRadius: '50%', border: '2px solid #2563eb', background: 'rgba(37,99,235,0.12)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
          <span style={{ width: 7, height: 7, borderRadius: '50%', background: '#2563eb' }} />
        </span>
      );
    }
    return (
      <span style={{ width: 20, height: 20, borderRadius: '50%', border: '1.5px solid #cbd5e1', background: 'var(--m-surface)', flexShrink: 0 }} />
    );
  };

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.85fr) minmax(280px, 1fr)', gap: '1.25rem', alignItems: 'start' }}>
      {/* LEFT COLUMN — Standard 4-Phase Vertical Lifecycle Timeline */}
      <div className="card" style={{ padding: '1.1rem 1.25rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem', gap: '0.75rem', flexWrap: 'wrap' }}>
          <div>
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>Lifecycle Progress</h3>
            <div style={{ fontSize: 12, color: 'var(--m-muted)', marginTop: 2 }}>
              {flow.next_action
                ? <>Current step: <strong style={{ color: 'var(--m-ink)' }}>{flow.next_action.step_id} {flow.next_action.label}</strong> · Waiting on <strong>{flow.next_action.waiting_on_party || '—'}</strong></>
                : <span style={{ color: '#047857', fontWeight: 500 }}>All lifecycle steps completed.</span>}
            </div>
          </div>
          <span className="mono" style={{ fontSize: 12.5, fontWeight: 600, color: pct === 100 ? '#047857' : 'var(--m-accent)' }}>
            {doneCount} / {mainSteps.length} · {pct}%
          </span>
        </div>

        {/* Clean thin progress bar */}
        <div style={{ height: 6, borderRadius: 999, background: 'var(--m-surface-muted)', overflow: 'hidden', marginBottom: '1.15rem' }}>
          <div style={{ height: '100%', width: `${pct}%`, background: pct === 100 ? '#10b981' : '#2563eb', borderRadius: 999, transition: 'width 200ms ease' }} />
        </div>

        {/* Phases */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.1rem' }}>
          {phases.map((phase) => {
            const pDone = phase.steps.filter((s) => s.state === 'DONE').length;
            return (
              <div key={phase.id}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.45rem', paddingBottom: '0.3rem', borderBottom: '1px solid var(--m-border)' }}>
                  <span style={{ fontSize: 11.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--m-muted)' }}>
                    {phase.title}
                  </span>
                  <span className="mono" style={{ fontSize: 11, color: pDone === phase.steps.length ? '#047857' : 'var(--m-subtle)' }}>
                    {pDone}/{phase.steps.length}
                  </span>
                </div>

                <div>
                  {phase.steps.map((s, idx) => {
                    const isExpanded = expandedId === s.step_id;
                    const isCurrent = flow.next_action?.step_id === s.step_id;
                    const isLast = idx === phase.steps.length - 1;
                    const pt = partyTagStyle(s.lane);
                    const uploadDoc = getStepUploadDoc(s.step_id);
                    const chks = s.checks || [];
                    const failCnt = chks.filter((c) => c.status === 'FAIL').length;

                    return (
                      <div key={s.step_id} style={{ position: 'relative' }}>
                        {!isLast && (
                          <div style={{ position: 'absolute', left: 9.5, top: 28, bottom: -6, width: 1.5, background: s.state === 'DONE' ? '#10b981' : 'var(--m-border)' }} />
                        )}
                        <button
                          type="button"
                          onClick={() => setExpandedId(isExpanded ? '' : s.step_id)}
                          style={{
                            width: '100%',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '0.7rem',
                            padding: '0.5rem 0.45rem',
                            border: 'none',
                            borderRadius: 8,
                            background: isExpanded ? 'var(--m-surface-muted)' : 'transparent',
                            cursor: 'pointer',
                            textAlign: 'left',
                          }}
                        >
                          {renderDot(s.state, isCurrent)}
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                              <span style={{ fontSize: 13, fontWeight: isCurrent || isExpanded ? 600 : 500, color: 'var(--m-ink)' }}>{s.label}</span>
                              <span style={{ fontSize: 10, fontWeight: 600, padding: '1px 6px', borderRadius: 4, background: pt.bg, color: pt.color }}>
                                {laneLabel(s.lane)}
                              </span>
                              <span className="mono" style={{ fontSize: 10, color: 'var(--m-subtle)' }}>{s.step_id}</span>
                            </div>
                            <div style={{ fontSize: 11.5, color: failCnt > 0 ? '#b91c1c' : 'var(--m-muted)', marginTop: 1 }}>
                              {s.state === 'DONE'
                                ? (s.reached_on ? `Completed ${formatDate(s.reached_on)}` : 'Completed')
                                : (s.waiting_on_detail || (s.step_type === 'AUTO' ? 'Awaiting SAP / bank update' : 'Action required'))}
                            </div>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexShrink: 0 }}>
                            {chks.length > 0 && (
                              <span className="mono" style={{ fontSize: 10.5, color: failCnt > 0 ? '#b91c1c' : 'var(--m-subtle)' }}>
                                {chks.filter((c) => c.status === 'PASS').length}/{chks.length} ✓
                              </span>
                            )}
                            <span className="mono" style={{ fontSize: 11, color: 'var(--m-subtle)', minWidth: 54, textAlign: 'right' }}>
                              {s.reached_on ? formatDate(s.reached_on).slice(0, 6) : s.due_date ? formatDate(s.due_date).slice(0, 6) : '—'}
                            </span>
                            {isExpanded ? <ChevronDown size={14} color="var(--m-muted)" /> : <ChevronRight size={14} color="var(--m-subtle)" />}
                          </div>
                        </button>

                        {isExpanded && (
                          <div style={{ margin: '0.25rem 0 0.65rem 2.05rem', padding: '0.75rem 0.9rem', borderRadius: 8, border: '1px solid var(--m-border)', background: 'var(--m-surface)', fontSize: 12.5 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginBottom: chks.length > 0 ? '0.55rem' : 0 }}>
                              <span style={{ color: 'var(--m-muted)' }}>
                                Source: <strong style={{ color: 'var(--m-ink)' }}>{s.step_type === 'AUTO' ? 'Automatic (SAP / Bank)' : s.requires_checker ? 'Evidence + Maker-Checker (✓✓)' : 'Portal confirmation / document'}</strong>
                              </span>
                              <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                                {uploadDoc && onUploadDoc && (
                                  <button type="button" className="m-btn m-btn-primary m-btn-sm" onClick={() => onUploadDoc(uploadDoc)}>
                                    <DocumentAdd size={13} /> Upload {uploadDoc.replace(/_/g, ' ').toLowerCase()}
                                  </button>
                                )}
                                {onDraftLetter && ['BG-10', 'BG-11', 'IL-15'].includes(s.step_id) && (
                                  <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={() => onDraftLetter('CANCELLATION')}>
                                    <MailAll size={13} /> Draft letter
                                  </button>
                                )}
                              </div>
                            </div>
                            {chks.length > 0 && (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                {chks.map((c) => (
                                  <div key={c.code} style={{ display: 'flex', gap: 8, alignItems: 'baseline', fontSize: 12, color: c.status === 'FAIL' ? '#b91c1c' : c.status === 'PASS' ? '#047857' : 'var(--m-muted)' }}>
                                    <span className="mono" style={{ fontWeight: 700, minWidth: 38 }}>{c.code}</span>
                                    <span style={{ fontWeight: 600, minWidth: 58 }}>{c.status}</span>
                                    <span style={{ color: 'var(--m-ink)' }}>{c.detail}</span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>

        {activeEvents.length > 0 && (
          <div style={{ marginTop: '1rem', paddingTop: '0.75rem', borderTop: '1px solid var(--m-border)', display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <span style={{ fontSize: 11.5, fontWeight: 600, color: '#b91c1c' }}>Active exceptions:</span>
            {activeEvents.map((ev) => (
              <span key={ev.step_id} className="pill" style={{ background: 'rgba(239,68,68,0.1)', color: '#b91c1c', fontSize: 11 }}>
                {ev.step_id} · {ev.label} ({ev.state})
              </span>
            ))}
          </div>
        )}
      </div>

      {/* RIGHT COLUMN — Sticky Summary Sidebar */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', position: 'sticky', top: '1rem' }}>
        {/* Party Readiness */}
        <div className="card" style={{ padding: '1rem 1.1rem' }}>
          <h4 style={{ margin: '0 0 0.65rem 0', fontSize: 12.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--m-muted)' }}>
            Party Checks
          </h4>
          {([
            ['Our Company', ourC, '#2563eb'],
            ['Bank', bankC, '#7c3aed'],
            ['Counterparty', cpC, '#0d9488'],
          ] as const).map(([lbl, st, col]) => (
            <div key={lbl} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.42rem 0', borderBottom: '1px solid var(--m-border)', fontSize: 13 }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: st.fail > 0 ? '#ef4444' : col }} />
                {lbl}
              </span>
              <span className="mono" style={{ fontSize: 12, fontWeight: 600, color: st.fail > 0 ? '#b91c1c' : st.total > 0 && st.pass === st.total ? '#047857' : 'var(--m-muted)' }}>
                {st.total > 0 ? `${st.pass}/${st.total} clear` : '—'}
              </span>
            </div>
          ))}
        </div>

        {/* Required Documents */}
        <div className="card" style={{ padding: '1rem 1.1rem' }}>
          <h4 style={{ margin: '0 0 0.65rem 0', fontSize: 12.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--m-muted)' }}>
            Documents
          </h4>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
            {(flow.required_documents || []).map((doc) => {
              const ds = DOC_STYLE[doc.state] || DOC_STYLE.REQUIRED;
              return (
                <div key={doc.doc_type} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
                  <span style={{ color: 'var(--m-ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={doc.label}>
                    {doc.label}
                  </span>
                  <button
                    type="button"
                    className="pill"
                    onClick={() => onUploadDoc && onUploadDoc(doc.doc_type)}
                    style={{ background: ds.bg, color: ds.color, border: 'none', cursor: onUploadDoc ? 'pointer' : 'default', fontSize: 10.5, flexShrink: 0 }}
                    title={doc.reject_reason || 'Click to upload'}
                  >
                    {ds.label}
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        {/* Key Terms Summary */}
        {inst && (
          <div className="card" style={{ padding: '1rem 1.1rem' }}>
            <h4 style={{ margin: '0 0 0.65rem 0', fontSize: 12.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--m-muted)' }}>
              Key Terms
            </h4>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', fontSize: 12.5 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><span style={{ color: 'var(--m-muted)' }}>Counterparty</span><strong style={{ textAlign: 'right' }}>{inst.counterparty_name}</strong></div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ color: 'var(--m-muted)' }}>Amount (INR)</span><span className="mono">{formatInrExact(inst.amount_inr)}</span></div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ color: 'var(--m-muted)' }}>Validity</span><span className="mono">{formatDate(inst.end_date)}</span></div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ color: 'var(--m-muted)' }}>Claim expiry</span><span className="mono">{formatDate(inst.claim_expiry_date)}</span></div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ color: 'var(--m-muted)' }}>Margin FD</span><span className="mono">{formatInrShort(inst.required_margin_inr)}</span></div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
