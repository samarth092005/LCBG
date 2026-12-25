import React, { useState } from 'react';
import { Checkmark, Close, WarningFilled, Time } from '@carbon/icons-react';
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

const LANE_COLORS: Record<string, { border: string; bg: string; tag: string }> = {
  blue: { border: '#2563eb', bg: 'rgba(37, 99, 235, 0.06)', tag: '#1d4ed8' },
  purple: { border: '#7c3aed', bg: 'rgba(124, 58, 237, 0.06)', tag: '#6d28d9' },
  teal: { border: '#0d9488', bg: 'rgba(13, 148, 136, 0.06)', tag: '#0f766e' },
};

const DOC_STYLE: Record<string, { label: string; bg: string; color: string; strike?: boolean }> = {
  REQUIRED: { label: 'Required', bg: 'var(--m-surface-muted)', color: 'var(--m-muted)' },
  DUE: { label: 'Missing', bg: 'var(--m-rose-soft)', color: 'var(--m-rose)' },
  RECEIVED: { label: 'Pending', bg: 'var(--m-amber-soft, #fef3c7)', color: '#b45309' },
  VERIFIED: { label: 'Verified', bg: 'var(--m-emerald-soft)', color: '#047857' },
  REJECTED: { label: 'Rejected', bg: 'var(--m-rose-soft)', color: 'var(--m-rose)', strike: true },
  WAIVED: { label: 'Waived', bg: 'var(--m-surface-muted)', color: 'var(--m-subtle)' },
};

const STEP_STYLE: Record<string, { border: string; bg: string; badge: string }> = {
  DONE: { border: '#10b981', bg: 'rgba(16, 185, 129, 0.07)', badge: '#047857' },
  EVIDENCE_PENDING: { border: '#2563eb', bg: 'rgba(37, 99, 235, 0.07)', badge: '#1d4ed8' },
  WAITING: { border: '#f59e0b', bg: 'rgba(245, 158, 11, 0.08)', badge: '#b45309' },
  BLOCKED: { border: '#ef4444', bg: 'rgba(239, 68, 68, 0.08)', badge: '#b91c1c' },
  OVERDUE: { border: '#dc2626', bg: 'rgba(220, 38, 38, 0.09)', badge: '#991b1b' },
  OUT_OF_ORDER: { border: '#f97316', bg: 'rgba(249, 115, 22, 0.09)', badge: '#c2410c' },
  SKIPPED: { border: 'var(--m-border)', bg: 'var(--m-surface-muted)', badge: 'var(--m-subtle)' },
  NOT_STARTED: { border: 'var(--m-border)', bg: 'var(--m-surface)', badge: 'var(--m-muted)' },
};

export const PartySwimlane: React.FC<{
  flow: PartyFlowData;
  onUploadDoc?: (docType: string) => void;
  onDraftLetter?: (type: 'CANCELLATION' | 'EXTENSION' | 'VERIFICATION') => void;
}> = ({ flow, onUploadDoc, onDraftLetter }) => {
  const [selectedId, setSelectedId] = useState<string | null>(
    flow.next_action?.step_id || flow.steps[0]?.step_id || null,
  );
  const selected = flow.steps.find((s) => s.step_id === selectedId) || null;
  const mainSteps = flow.steps.filter((s) => s.track === 'MAIN' && s.state !== 'SKIPPED');
  const doneCount = mainSteps.filter((s) => s.state === 'DONE').length;
  const pct = mainSteps.length ? Math.round((doneCount / mainSteps.length) * 100) : 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      {/* Header summary */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
        <div>
          <span style={{ fontSize: 14, fontWeight: 600 }}>Party-Flow Swimlane</span>
          {flow.next_action && (
            <span style={{ marginLeft: 10, fontSize: 12.5, color: 'var(--m-muted)' }}>
              Waiting on: <strong style={{ color: 'var(--m-ink)' }}>{flow.next_action.waiting_on_party || '—'}</strong> — {flow.next_action.waiting_on_detail}
            </span>
          )}
        </div>
        <span className="pill" style={{ background: pct === 100 ? 'var(--m-emerald-soft)' : 'var(--m-accent-soft)', color: pct === 100 ? '#047857' : 'var(--m-accent)' }}>
          {doneCount} / {mainSteps.length} main steps · {pct}%
        </span>
      </div>

      {/* Spec §8.1: Required Documents Strip */}
      {flow.required_documents?.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', alignItems: 'center', padding: '0.6rem 0.75rem', borderRadius: 10, background: 'var(--m-surface-muted)' }}>
          <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--m-muted)', marginRight: 4 }}>Documents:</span>
          {flow.required_documents.map((doc) => {
            const ds = DOC_STYLE[doc.state] || DOC_STYLE.REQUIRED;
            return (
              <button
                key={doc.doc_type}
                type="button"
                className="pill"
                title={doc.reject_reason || `${doc.label} — ${ds.label}${doc.due_date ? ` (due ${formatDate(doc.due_date)})` : ''}`}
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
                {doc.label}: <strong>{ds.label}</strong>
              </button>
            );
          })}
        </div>
      )}

      {/* Swimlane Rows */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
        {flow.lanes.map((lane) => {
          const lc = LANE_COLORS[lane.color] || LANE_COLORS.blue;
          const laneSteps = flow.steps.filter((s) => s.lane === lane.id);
          if (laneSteps.length === 0) return null;
          return (
            <div
              key={lane.id}
              style={{
                display: 'grid',
                gridTemplateColumns: '170px 1fr',
                gap: '0.75rem',
                padding: '0.65rem 0.75rem',
                borderRadius: 10,
                borderLeft: `4px solid ${lc.border}`,
                background: lc.bg,
                alignItems: 'center',
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 600, color: lc.tag }}>{lane.label}</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                {laneSteps.map((s) => {
                  const st = STEP_STYLE[s.state] || STEP_STYLE.NOT_STARTED;
                  const isSel = s.step_id === selectedId;
                  return (
                    <button
                      key={s.step_id}
                      type="button"
                      onClick={() => setSelectedId(s.step_id)}
                      style={{
                        textAlign: 'left',
                        minWidth: 165,
                        maxWidth: 215,
                        padding: '0.5rem 0.65rem',
                        borderRadius: 8,
                        border: `1.5px solid ${isSel ? 'var(--m-ink)' : st.border}`,
                        background: st.bg,
                        cursor: 'pointer',
                        opacity: s.state === 'SKIPPED' ? 0.55 : 1,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                        <span className="mono" style={{ fontSize: 10.5, fontWeight: 700, color: st.badge }}>{s.step_id}</span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 10, color: st.badge }}>
                          {s.state === 'DONE' && <Checkmark size={12} />}
                          {(s.state === 'BLOCKED' || s.state === 'OVERDUE') && <WarningFilled size={12} />}
                          {s.state === 'WAITING' && <Time size={11} />}
                          {s.state}
                        </span>
                      </div>
                      <div style={{ fontSize: 12, fontWeight: 500, marginTop: 2, color: 'var(--m-ink)' }}>{s.label}</div>
                      <div style={{ fontSize: 10.5, color: 'var(--m-muted)', marginTop: 2 }}>
                        {s.reached_on
                          ? `Reached ${formatDate(s.reached_on)}`
                          : s.due_date
                            ? `Due ${formatDate(s.due_date)}`
                            : s.step_type === 'AUTO' ? 'Auto (SAP)' : s.requires_checker ? 'Confirm ✓✓' : 'Confirm'}
                      </div>
                      {(s.checks || []).length > 0 && (
                        <div style={{ display: 'flex', gap: 4, marginTop: 4, flexWrap: 'wrap' }}>
                          {(s.checks || []).map((c) => (
                            <span
                              key={c.code}
                              title={`${c.code}: ${c.detail}`}
                              className="mono"
                              style={{
                                fontSize: 9.5,
                                padding: '1px 4px',
                                borderRadius: 4,
                                background: c.status === 'PASS' ? 'var(--m-emerald-soft)' : c.status === 'FAIL' ? 'var(--m-rose-soft)' : 'var(--m-surface-muted)',
                                color: c.status === 'PASS' ? '#047857' : c.status === 'FAIL' ? 'var(--m-rose)' : 'var(--m-muted)',
                              }}
                            >
                              {c.code}:{c.status === 'PASS' ? '✓' : c.status === 'FAIL' ? '✗' : '?'}
                            </span>
                          ))}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {/* Selected Step Detail Bar */}
      {selected && (
        <div className="c-step-detail" style={{ alignItems: 'flex-start', flexWrap: 'wrap', gap: '0.75rem' }}>
          <div style={{ flex: 1, minWidth: 240 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 13.5 }}>{selected.step_id} — {selected.label}</strong>
              <span className="pill" style={{ fontSize: 10, background: 'var(--m-surface-muted)' }}>{selected.state}</span>
              <span className="pill" style={{ fontSize: 10, background: 'var(--m-accent-soft)', color: 'var(--m-accent)' }}>
                {selected.step_type === 'AUTO' ? 'Read-only SAP' : selected.requires_checker ? 'Maker-Checker ✓✓' : 'Portal Evidence'}
              </span>
              {selected.override_by && (
                <span className="pill" style={{ fontSize: 10, background: '#fef3c7', color: '#92400e' }}>
                  Overridden by {selected.override_by}
                </span>
              )}
            </div>
            {selected.waiting_on_party && (
              <div style={{ fontSize: 12.5, color: 'var(--m-muted)', marginTop: 4 }}>
                Waiting on <strong>{selected.waiting_on_party}</strong> — {selected.waiting_on_detail}
              </div>
            )}
            {(selected.checks || []).length > 0 && (
              <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 2 }}>
                {(selected.checks || []).map((c) => (
                  <div key={c.code} style={{ fontSize: 11.5, color: c.status === 'FAIL' ? 'var(--m-rose)' : 'var(--m-muted)' }}>
                    <span className="mono">{c.code}</span> ({c.party}): <strong>{c.status}</strong> — {c.detail}
                  </div>
                ))}
              </div>
            )}
          </div>
          <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
            {selected.step_id === 'RB-03' && onUploadDoc && (
              <button type="button" className="m-btn m-btn-primary m-btn-sm" onClick={() => onUploadDoc('BANK_VERIFICATION')}>Upload verification</button>
            )}
            {selected.step_id === 'BG-10' && onUploadDoc && (
              <button type="button" className="m-btn m-btn-primary m-btn-sm" onClick={() => onUploadDoc('RELEASE_LETTER')}>Upload release letter</button>
            )}
            {selected.step_id === 'BG-11' && onUploadDoc && (
              <button type="button" className="m-btn m-btn-primary m-btn-sm" onClick={() => onUploadDoc('CANCELLATION_ADVICE')}>Upload cancellation</button>
            )}
            {selected.step_id === 'IL-08' && onUploadDoc && (
              <button type="button" className="m-btn m-btn-primary m-btn-sm" onClick={() => onUploadDoc('BILL_OF_LADING')}>Upload B/L</button>
            )}
            {selected.step_id === 'IL-14' && onUploadDoc && (
              <button type="button" className="m-btn m-btn-primary m-btn-sm" onClick={() => onUploadDoc('BILL_OF_ENTRY')}>Upload BoE</button>
            )}
            {onDraftLetter && (selected.step_id === 'BG-11' || selected.step_id === 'IL-15') && (
              <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={() => onDraftLetter('CANCELLATION')}>Draft letter</button>
            )}
            <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => setSelectedId(null)} aria-label="Close detail"><Close size={14} /></button>
          </div>
        </div>
      )}
    </div>
  );
};
