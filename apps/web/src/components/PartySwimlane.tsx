import React, { useMemo, useState } from 'react';
import { ArrowRight, Checkmark, Close, DocumentAdd, MailAll, Time, WarningFilled } from '@carbon/icons-react';
import { formatDate } from '../utils/format';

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

const LANE_META: Record<string, { border: string; tint: string; text: string; dot: string }> = {
  blue: { border: '#2563eb', tint: 'rgba(37, 99, 235, 0.045)', text: '#1d4ed8', dot: '#2563eb' },
  purple: { border: '#7c3aed', tint: 'rgba(124, 58, 237, 0.045)', text: '#6d28d9', dot: '#7c3aed' },
  teal: { border: '#0d9488', tint: 'rgba(13, 148, 136, 0.045)', text: '#0f766e', dot: '#0d9488' },
};

const DOC_STYLE: Record<string, { label: string; bg: string; color: string; strike?: boolean }> = {
  REQUIRED: { label: 'Required', bg: 'var(--m-surface-muted)', color: 'var(--m-muted)' },
  DUE: { label: 'Missing', bg: 'rgba(239, 68, 68, 0.12)', color: '#dc2626' },
  RECEIVED: { label: 'Pending verify', bg: 'rgba(245, 158, 11, 0.14)', color: '#b45309' },
  VERIFIED: { label: 'Verified', bg: 'rgba(16, 185, 129, 0.13)', color: '#047857' },
  REJECTED: { label: 'Rejected', bg: 'rgba(239, 68, 68, 0.14)', color: '#b91c1c', strike: true },
  WAIVED: { label: 'Waived', bg: 'var(--m-surface-muted)', color: 'var(--m-subtle)' },
};

const NODE_STYLE: Record<string, { border: string; bg: string; text: string; fill: string }> = {
  DONE: { border: '#10b981', bg: '#ffffff', text: '#047857', fill: '#10b981' },
  EVIDENCE_PENDING: { border: '#2563eb', bg: '#eff6ff', text: '#1d4ed8', fill: '#2563eb' },
  WAITING: { border: '#f59e0b', bg: '#fffbeb', text: '#b45309', fill: '#f59e0b' },
  BLOCKED: { border: '#ef4444', bg: '#fef2f2', text: '#b91c1c', fill: '#ef4444' },
  OVERDUE: { border: '#dc2626', bg: '#fef2f2', text: '#991b1b', fill: '#dc2626' },
  OUT_OF_ORDER: { border: '#f97316', bg: '#fff7ed', text: '#c2410c', fill: '#f97316' },
  SKIPPED: { border: '#cbd5e1', bg: '#f8fafc', text: '#64748b', fill: '#94a3b8' },
  NOT_STARTED: { border: '#cbd5e1', bg: '#ffffff', text: '#64748b', fill: '#94a3b8' },
};

// Geometry constants for true chronological SVG swimlane
const COL_W = 148;
const ROW_H = 104;
const CARD_W = 128;
const CARD_H = 74;
const LABEL_W = 158;
const TOP_PAD = 34;

export const PartySwimlane: React.FC<{
  flow: PartyFlowData;
  onUploadDoc?: (docType: string) => void;
  onDraftLetter?: (type: 'CANCELLATION' | 'EXTENSION' | 'VERIFICATION') => void;
}> = ({ flow, onUploadDoc, onDraftLetter }) => {
  const mainSteps = useMemo(
    () => [...flow.steps].filter((s) => s.track === 'MAIN' && s.state !== 'SKIPPED').sort((a, b) => a.step_order - b.step_order),
    [flow.steps],
  );
  const activeEvents = useMemo(
    () => flow.steps.filter((s) => s.track === 'EVENT' && s.state !== 'SKIPPED'),
    [flow.steps],
  );
  const skippedEvents = useMemo(
    () => flow.steps.filter((s) => s.track === 'EVENT' && s.state === 'SKIPPED'),
    [flow.steps],
  );

  const [selectedId, setSelectedId] = useState<string>(
    flow.next_action?.step_id || mainSteps[0]?.step_id || '',
  );
  const selected = flow.steps.find((s) => s.step_id === selectedId) || null;
  const doneCount = mainSteps.filter((s) => s.state === 'DONE').length;
  const pct = mainSteps.length ? Math.round((doneCount / mainSteps.length) * 100) : 0;

  // Party check roll-up (CFO at-a-glance)
  const allChecks = flow.party_checks || [];
  const checkStats = (partyMatch: (p: string) => boolean) => {
    const sub = allChecks.filter((c) => partyMatch((c.party || '').toUpperCase()));
    const pass = sub.filter((c) => c.status === 'PASS').length;
    const fail = sub.filter((c) => c.status === 'FAIL').length;
    return { total: sub.length, pass, fail };
  };
  const bankC = checkStats((p) => p.includes('BANK'));
  const ourC = checkStats((p) => p.includes('BUYER') || p.includes('APPLICANT'));
  const cpC = checkStats((p) => p.includes('SELLER') || p.includes('BENEFICIARY'));

  // Position every step on the chronological matrix
  const laneIdx = new Map(flow.lanes.map((l, i) => [l.id, i]));
  const positioned = mainSteps.map((s, col) => {
    const row = laneIdx.get(s.lane) ?? 0;
    const cx = LABEL_W + col * COL_W + COL_W / 2;
    const cy = TOP_PAD + row * ROW_H + ROW_H / 2;
    return { step: s, col, row, cx, cy, x: cx - CARD_W / 2, y: cy - CARD_H / 2 };
  });
  const totalW = LABEL_W + Math.max(mainSteps.length, 4) * COL_W + 16;
  const totalH = TOP_PAD + flow.lanes.length * ROW_H + 14;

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

  const selectedUpload = selected ? getStepUploadDoc(selected.step_id) : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      {/* CFO Story Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', paddingBottom: '0.75rem', borderBottom: '1px solid var(--m-border)' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <span style={{ fontSize: 15, fontWeight: 600 }}>End-to-End Party Flow</span>
            <span className="pill" style={{ background: pct === 100 ? 'rgba(16,185,129,0.14)' : 'var(--m-accent-soft)', color: pct === 100 ? '#047857' : 'var(--m-accent)', fontWeight: 600 }}>
              {doneCount} / {mainSteps.length} complete ({pct}%)
            </span>
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--m-muted)' }}>
            {flow.next_action ? (
              <>
                Next handover: <strong style={{ color: 'var(--m-ink)' }}>{flow.next_action.step_id} {flow.next_action.label}</strong>
                <ArrowRight size={12} style={{ margin: '0 6px', verticalAlign: '-2px' }} />
                Waiting on <strong style={{ color: '#b45309' }}>{flow.next_action.waiting_on_party || '—'}</strong> ({flow.next_action.waiting_on_detail})
              </>
            ) : (
              <span style={{ color: '#047857', fontWeight: 500 }}>All main-path steps completed across all parties.</span>
            )}
          </div>
        </div>

        {/* 3 Party Check Roll-up Pills */}
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          {([
            ['Our checks', ourC, '#2563eb'],
            ['Bank checks', bankC, '#7c3aed'],
            ['Counterparty', cpC, '#0d9488'],
          ] as const).map(([lbl, st, color]) => (
            <div key={lbl} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0.3rem 0.65rem', borderRadius: 999, border: '1px solid var(--m-border)', fontSize: 11.5 }}>
              <span style={{ width: 8, height: 8, borderRadius: '50%', background: st.fail > 0 ? '#ef4444' : color }} />
              <span style={{ color: 'var(--m-muted)' }}>{lbl}</span>
              <strong className="mono" style={{ color: st.fail > 0 ? '#b91c1c' : 'var(--m-ink)' }}>
                {st.total > 0 ? `${st.pass}/${st.total}` : '—'}
              </strong>
            </div>
          ))}
        </div>
      </div>

      {/* Required Documents Strip */}
      {flow.required_documents?.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', alignItems: 'center' }}>
          <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--m-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginRight: 4 }}>Docs</span>
          {flow.required_documents.map((doc) => {
            const ds = DOC_STYLE[doc.state] || DOC_STYLE.REQUIRED;
            return (
              <button
                key={doc.doc_type}
                type="button"
                className="pill"
                title={doc.reject_reason || `${doc.label} — ${ds.label} (click to upload)`}
                style={{
                  background: ds.bg,
                  color: ds.color,
                  cursor: onUploadDoc ? 'pointer' : 'default',
                  border: '1px solid transparent',
                  textDecoration: ds.strike ? 'line-through' : 'none',
                  fontSize: 11,
                }}
                onClick={() => onUploadDoc && onUploadDoc(doc.doc_type)}
              >
                {doc.label} · <strong>{ds.label}</strong>
              </button>
            );
          })}
        </div>
      )}

      {/* True Time-Ordered Connected Swimlane Diagram (SVG + HTML overlay) */}
      <div style={{ overflowX: 'auto', border: '1px solid var(--m-border)', borderRadius: 12, background: 'var(--m-surface)' }}>
        <div style={{ position: 'relative', width: totalW, height: totalH }}>
          {/* Lane background bands & left labels */}
          {flow.lanes.map((lane, rIdx) => {
            const lm = LANE_META[lane.color] || LANE_META.blue;
            return (
              <div
                key={lane.id}
                style={{
                  position: 'absolute',
                  left: 0,
                  top: TOP_PAD + rIdx * ROW_H,
                  width: totalW,
                  height: ROW_H,
                  background: lm.tint,
                  borderTop: rIdx === 0 ? '1px solid var(--m-border)' : '1px dashed var(--m-border)',
                  borderLeft: `4px solid ${lm.border}`,
                  display: 'flex',
                  alignItems: 'center',
                  paddingLeft: 12,
                  boxSizing: 'border-box',
                }}
              >
                <div style={{ width: LABEL_W - 22, paddingRight: 8 }}>
                  <div style={{ fontSize: 12, fontWeight: 600, color: lm.text, lineHeight: 1.25 }}>{lane.label}</div>
                </div>
              </div>
            );
          })}

          {/* Step sequence numbers along top time axis */}
          {positioned.map((p) => (
            <div
              key={`col-${p.step.step_id}`}
              className="mono"
              style={{
                position: 'absolute',
                left: p.x,
                top: 8,
                width: CARD_W,
                textAlign: 'center',
                fontSize: 10.5,
                fontWeight: 600,
                color: p.step.step_id === selectedId ? 'var(--m-ink)' : 'var(--m-subtle)',
              }}
            >
              Step {p.col + 1}
            </div>
          ))}

          {/* SVG Handover Connectors connecting chronological steps across party lanes */}
          <svg
            width={totalW}
            height={totalH}
            style={{ position: 'absolute', left: 0, top: 0, pointerEvents: 'none' }}
          >
            <defs>
              <marker id="tv-arrow-done" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#10b981" />
              </marker>
              <marker id="tv-arrow-wait" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#94a3b8" />
              </marker>
              <marker id="tv-arrow-active" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#2563eb" />
              </marker>
            </defs>
            {positioned.slice(0, -1).map((from, i) => {
              const to = positioned[i + 1];
              const isFocus = from.step.step_id === selectedId || to.step.step_id === selectedId;
              const isDoneEdge = from.step.state === 'DONE' && to.step.state === 'DONE';
              const x1 = from.x + CARD_W;
              const y1 = from.cy;
              const x2 = to.x - 2;
              const y2 = to.cy;
              const midX = (x1 + x2) / 2;
              const d = from.row === to.row
                ? `M ${x1} ${y1} L ${x2} ${y2}`
                : `M ${x1} ${y1} C ${midX + 10} ${y1}, ${midX - 10} ${y2}, ${x2} ${y2}`;
              const stroke = isFocus ? '#2563eb' : isDoneEdge ? '#10b981' : '#94a3b8';
              const marker = isFocus ? 'url(#tv-arrow-active)' : isDoneEdge ? 'url(#tv-arrow-done)' : 'url(#tv-arrow-wait)';
              return (
                <path
                  key={`${from.step.step_id}->${to.step.step_id}`}
                  d={d}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={isFocus ? 2.5 : 1.75}
                  strokeDasharray={isDoneEdge || isFocus ? undefined : '4 3'}
                  markerEnd={marker}
                />
              );
            })}
          </svg>

          {/* Interactive Step Cards positioned strictly by time column & party row */}
          {positioned.map((p) => {
            const s = p.step;
            const ns = NODE_STYLE[s.state] || NODE_STYLE.NOT_STARTED;
            const isSel = s.step_id === selectedId;
            return (
              <button
                key={s.step_id}
                type="button"
                onClick={() => setSelectedId(s.step_id)}
                style={{
                  position: 'absolute',
                  left: p.x,
                  top: p.y,
                  width: CARD_W,
                  height: CARD_H,
                  padding: '0.45rem 0.55rem',
                  borderRadius: 9,
                  border: `${isSel ? 2.5 : 1.5}px solid ${isSel ? '#2563eb' : ns.border}`,
                  background: ns.bg,
                  boxShadow: isSel ? '0 6px 18px rgba(37,99,235,0.18)' : '0 1px 2px rgba(15,23,42,0.05)',
                  cursor: 'pointer',
                  textAlign: 'left',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  transition: 'transform 120ms ease, box-shadow 120ms ease',
                  boxSizing: 'border-box',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span className="mono" style={{ fontSize: 10, fontWeight: 700, color: ns.text }}>{s.step_id}</span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', color: ns.text }}>
                    {s.state === 'DONE' ? <Checkmark size={13} /> : (s.state === 'BLOCKED' || s.state === 'OVERDUE') ? <WarningFilled size={12} /> : <Time size={12} />}
                  </span>
                </div>
                <div style={{ fontSize: 11.2, fontWeight: 600, color: '#0f172a', lineHeight: 1.2, overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>
                  {s.label}
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 9.8, color: '#64748b' }}>
                  <span>{s.reached_on ? formatDate(s.reached_on).slice(0, 6) : s.due_date ? `Due ${formatDate(s.due_date).slice(0, 6)}` : s.state === 'DONE' ? 'Done' : s.state === 'WAITING' ? 'Waiting' : s.state}</span>
                  {(s.checks || []).length > 0 && (
                    <span style={{ display: 'inline-flex', gap: 2 }}>
                      {(s.checks || []).map((c) => (
                        <span
                          key={c.code}
                          title={`${c.code}: ${c.detail}`}
                          style={{ width: 6, height: 6, borderRadius: '50%', background: c.status === 'PASS' ? '#10b981' : c.status === 'FAIL' ? '#ef4444' : '#f59e0b' }}
                        />
                      ))}
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Events bar (only active events shown loudly; skipped collapsed) */}
      {(activeEvents.length > 0 || skippedEvents.length > 0) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', fontSize: 11.5 }}>
          <span style={{ color: 'var(--m-muted)', fontWeight: 600 }}>Exception Events:</span>
          {activeEvents.map((ev) => (
            <button key={ev.step_id} type="button" className="pill" onClick={() => setSelectedId(ev.step_id)} style={{ background: 'rgba(239,68,68,0.12)', color: '#b91c1c', cursor: 'pointer', border: '1px solid #ef4444' }}>
              {ev.step_id}: {ev.label} ({ev.state})
            </button>
          ))}
          {activeEvents.length === 0 && (
            <span style={{ color: 'var(--m-subtle)' }}>None triggered ({skippedEvents.map((e) => e.step_id).join(', ')} clear)</span>
          )}
        </div>
      )}

      {/* Selected Step Interactive Inspector */}
      {selected && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '1rem', padding: '0.9rem 1.05rem', borderRadius: 10, border: '1px solid var(--m-border)', background: 'var(--m-surface-muted)' }}>
          <div style={{ flex: 1, minWidth: 260 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 14 }}>{selected.step_id} — {selected.label}</strong>
              <span className="pill" style={{ fontSize: 10.5, background: '#fff', border: '1px solid var(--m-border)' }}>{selected.state}</span>
              <span className="pill" style={{ fontSize: 10.5, background: 'var(--m-accent-soft)', color: 'var(--m-accent)' }}>
                {selected.step_type === 'AUTO' ? 'Auto from SAP' : selected.requires_checker ? 'Maker-Checker ✓✓' : 'Portal Evidence'}
              </span>
              {selected.override_by && (
                <span className="pill" style={{ fontSize: 10.5, background: '#fef3c7', color: '#92400e' }}>Overridden by {selected.override_by}</span>
              )}
            </div>
            {selected.waiting_on_party ? (
              <div style={{ fontSize: 12.5, color: 'var(--m-muted)', marginTop: 4 }}>
                Waiting on <strong style={{ color: 'var(--m-ink)' }}>{selected.waiting_on_party}</strong> — {selected.waiting_on_detail}
              </div>
            ) : (
              <div style={{ fontSize: 12.5, color: '#047857', marginTop: 4 }}>
                {selected.reached_on ? `Completed on ${formatDate(selected.reached_on)}` : 'Step cleared.'}
              </div>
            )}
            {(selected.checks || []).length > 0 && (
              <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
                {(selected.checks || []).map((c) => (
                  <div
                    key={c.code}
                    style={{
                      fontSize: 11.5,
                      padding: '0.28rem 0.6rem',
                      borderRadius: 6,
                      background: '#fff',
                      border: `1px solid ${c.status === 'PASS' ? '#10b981' : c.status === 'FAIL' ? '#ef4444' : '#f59e0b'}`,
                      color: c.status === 'PASS' ? '#047857' : c.status === 'FAIL' ? '#b91c1c' : '#92400e',
                    }}
                  >
                    <strong className="mono">{c.code}</strong> ({c.party}): {c.status} — {c.detail}
                  </div>
                ))}
              </div>
            )}
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
            {selectedUpload && onUploadDoc && (
              <button type="button" className="m-btn m-btn-primary m-btn-sm" onClick={() => onUploadDoc(selectedUpload)}>
                <DocumentAdd size={14} /> Upload {selectedUpload.replace(/_/g, ' ').toLowerCase()}
              </button>
            )}
            {onDraftLetter && (selected.step_id === 'BG-11' || selected.step_id === 'IL-15' || selected.step_id === 'BG-10') && (
              <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={() => onDraftLetter('CANCELLATION')}>
                <MailAll size={14} /> Draft bank letter
              </button>
            )}
            <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => setSelectedId('')} aria-label="Close inspector"><Close size={14} /></button>
          </div>
        </div>
      )}
    </div>
  );
};
