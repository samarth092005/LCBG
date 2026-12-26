import React, { useMemo, useState } from 'react';
import { Checkmark, DocumentAdd, Locked, MailAll, Renew, WarningFilled } from '@carbon/icons-react';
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

export interface ClosureCheckItem {
  item_code: string;
  item_label: string;
  done: boolean;
  auto: boolean;
}

interface Stage {
  id: number;
  name: string;
  steps: FlowStepNode[];
  state: 'DONE' | 'CURRENT' | 'ISSUE' | 'PENDING';
  summary: string;
}

function mapStepToStage(stepId: string): number {
  if (['IL-01', 'IL-02', 'BG-01', 'BG-02', 'RB-01'].includes(stepId)) return 1; // Ask
  if (['IL-03', 'IL-04', 'IL-05', 'IL-06', 'IL-07', 'BG-03', 'BG-04', 'BG-05', 'BG-06', 'BG-07', 'RB-02', 'RB-03'].includes(stepId)) return 2; // Open
  if (['IL-08', 'IL-09', 'BG-08', 'BG-09', 'RB-04'].includes(stepId)) return 3; // Perform
  if (['IL-10', 'IL-11', 'RB-05'].includes(stepId)) return 4; // Check
  if (['IL-12', 'IL-13', 'IL-14', 'IL-15'].includes(stepId)) return 5; // Pay / Settle
  return 6; // Close
}

const STAGE_NAMES = ['Ask', 'Open', 'Perform', 'Check', 'Pay / Settle', 'Close'];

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
  closureChecks?: ClosureCheckItem[];
  onToggleManualCheck?: (code: string, nextDone: boolean, note?: string) => void;
  onRecheckAuto?: () => void;
  onUploadDoc?: (docType: string) => void;
  onDraftLetter?: (type: 'CANCELLATION' | 'EXTENSION' | 'VERIFICATION') => void;
}> = ({ flow, inst, closureChecks = [], onToggleManualCheck, onRecheckAuto, onUploadDoc, onDraftLetter }) => {
  const stages: Stage[] = useMemo(() => {
    const main = [...flow.steps].filter((s) => s.track === 'MAIN' && s.state !== 'SKIPPED');
    const grouped: Record<number, FlowStepNode[]> = { 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] };
    for (const s of main) grouped[mapStepToStage(s.step_id)].push(s);

    let assignedCurrent = false;
    return [1, 2, 3, 4, 5, 6].map((num) => {
      const sts = grouped[num];
      const hasIssue = sts.some((s) => s.state === 'BLOCKED' || s.state === 'OVERDUE');
      const allDone = sts.length > 0 && sts.every((s) => s.state === 'DONE');
      const doneCnt = sts.filter((s) => s.state === 'DONE').length;

      let state: Stage['state'] = 'PENDING';
      if (hasIssue) state = 'ISSUE';
      else if (allDone) state = 'DONE';
      else if (sts.length > 0 && !assignedCurrent) {
        state = 'CURRENT';
        assignedCurrent = true;
      }

      const firstOpen = sts.find((s) => s.state !== 'DONE');
      const summary = sts.length === 0
        ? 'Not applicable'
        : allDone
          ? `${doneCnt}/${sts.length} done`
          : firstOpen?.waiting_on_party
            ? `Waiting on ${firstOpen.waiting_on_party}`
            : `${doneCnt}/${sts.length} done`;
      return { id: num, name: STAGE_NAMES[num - 1], steps: sts, state, summary };
    });
  }, [flow.steps]);

  const defaultStageId = stages.find((s) => s.state === 'ISSUE' || s.state === 'CURRENT')?.id || 1;
  const [activeStageId, setActiveStageId] = useState<number>(defaultStageId);
  const [manualNotes, setManualNotes] = useState<Record<string, string>>({});

  const activeStage = stages.find((s) => s.id === activeStageId) || stages[0];
  const autoChecks = closureChecks.filter((c) => c.auto);
  const manualChecks = closureChecks.filter((c) => !c.auto);
  const autoDone = autoChecks.filter((c) => c.done).length;
  const manualDone = manualChecks.filter((c) => c.done).length;

  const pillColors = (st: Stage['state'], isActive: boolean) => {
    if (st === 'DONE') return { border: '#10b981', bg: isActive ? 'rgba(16,185,129,0.14)' : 'rgba(16,185,129,0.06)', text: '#047857' };
    if (st === 'ISSUE') return { border: '#ef4444', bg: isActive ? 'rgba(239,68,68,0.14)' : 'rgba(239,68,68,0.06)', text: '#b91c1c' };
    if (st === 'CURRENT') return { border: '#2563eb', bg: isActive ? 'rgba(37,99,235,0.13)' : 'rgba(37,99,235,0.05)', text: '#1d4ed8' };
    return { border: 'var(--m-border)', bg: isActive ? 'var(--m-surface-muted)' : 'var(--m-surface)', text: 'var(--m-muted)' };
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      {/* 1. Compact Key Facts Strip */}
      {inst && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.65rem' }}>
          <div className="card" style={{ padding: '0.65rem 0.9rem' }}>
            <div style={{ fontSize: 11, color: 'var(--m-muted)' }}>Amount (INR)</div>
            <div className="mono" style={{ fontSize: 16, fontWeight: 600, marginTop: 2 }}>{formatInrShort(inst.amount_inr)}</div>
          </div>
          <div className="card" style={{ padding: '0.65rem 0.9rem' }}>
            <div style={{ fontSize: 11, color: 'var(--m-muted)' }}>Counterparty</div>
            <div style={{ fontSize: 13.5, fontWeight: 600, marginTop: 3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{inst.counterparty_name}</div>
          </div>
          <div className="card" style={{ padding: '0.65rem 0.9rem' }}>
            <div style={{ fontSize: 11, color: 'var(--m-muted)' }}>Validity</div>
            <div className="mono" style={{ fontSize: 13.5, fontWeight: 600, marginTop: 3 }}>{formatDate(inst.end_date)}</div>
          </div>
          <div className="card" style={{ padding: '0.65rem 0.9rem' }}>
            <div style={{ fontSize: 11, color: 'var(--m-muted)' }}>Claim Expiry</div>
            <div className="mono" style={{ fontSize: 13.5, fontWeight: 600, marginTop: 3 }}>{formatDate(inst.claim_expiry_date)}</div>
          </div>
          <div className="card" style={{ padding: '0.65rem 0.9rem' }}>
            <div style={{ fontSize: 11, color: 'var(--m-muted)' }}>Margin FD</div>
            <div className="mono" style={{ fontSize: 13.5, fontWeight: 600, marginTop: 3 }}>{formatInrShort(inst.required_margin_inr)}</div>
          </div>
        </div>
      )}

      {/* 2. Calm 6-Stage Pill Bar (Ask -> Open -> Perform -> Check -> Pay/Settle -> Close) */}
      <div className="card" style={{ padding: '0.9rem 1rem' }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, minmax(0, 1fr))', gap: '0.5rem' }}>
          {stages.map((st) => {
            const isActive = st.id === activeStageId;
            const c = pillColors(st.state, isActive);
            return (
              <button
                key={st.id}
                type="button"
                onClick={() => setActiveStageId(st.id)}
                style={{
                  textAlign: 'left',
                  padding: '0.6rem 0.7rem',
                  borderRadius: 8,
                  border: `${isActive ? 2 : 1}px solid ${c.border}`,
                  background: c.bg,
                  cursor: 'pointer',
                  minWidth: 0,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, fontWeight: 700, color: c.text }}>
                  <span>{st.id}. {st.name}</span>
                  {st.state === 'DONE' && <Checkmark size={12} />}
                  {st.state === 'ISSUE' && <WarningFilled size={12} />}
                </div>
                <div style={{ fontSize: 11, color: 'var(--m-muted)', marginTop: 3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {st.summary}
                </div>
              </button>
            );
          })}
        </div>

        {/* Focused single-stage detail drawer (no 14-row clutter!) */}
        {activeStage && activeStage.steps.length > 0 && (
          <div style={{ marginTop: '0.9rem', paddingTop: '0.8rem', borderTop: '1px solid var(--m-border)', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            {activeStage.steps.map((s) => {
              const up = getStepUploadDoc(s.step_id);
              const isDone = s.state === 'DONE';
              return (
                <div
                  key={s.step_id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.75rem',
                    padding: '0.55rem 0.7rem',
                    borderRadius: 8,
                    background: 'var(--m-surface-muted)',
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', minWidth: 220, flex: 1 }}>
                    <span
                      style={{
                        width: 18,
                        height: 18,
                        borderRadius: '50%',
                        background: isDone ? '#10b981' : (s.state === 'BLOCKED' || s.state === 'OVERDUE') ? '#ef4444' : '#f59e0b',
                        color: '#fff',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                    >
                      {isDone ? <Checkmark size={11} /> : <WarningFilled size={10} />}
                    </span>
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 600 }}>
                        {s.label} <span className="mono" style={{ fontSize: 10.5, color: 'var(--m-subtle)', fontWeight: 400 }}>({s.step_id})</span>
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--m-muted)' }}>
                        {isDone
                          ? `Verified ${s.reached_on ? formatDate(s.reached_on) : ''}`
                          : `Waiting on ${s.waiting_on_party || 'Action'} — ${s.waiting_on_detail || 'evidence required'}`}
                      </div>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center' }}>
                    {up && onUploadDoc && (
                      <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={() => onUploadDoc(up)}>
                        <DocumentAdd size={13} /> Upload
                      </button>
                    )}
                    {onDraftLetter && ['BG-10', 'BG-11', 'IL-15'].includes(s.step_id) && (
                      <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => onDraftLetter('CANCELLATION')}>
                        <MailAll size={13} /> Draft letter
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 3. Clear Split: AUTO CHECKS (SAP/Bank) vs MANUAL CHECKS (Clearable with Note) */}
      {closureChecks.length > 0 && (
        <div className="grid-2" style={{ alignItems: 'start' }}>
          {/* Auto Checks (Read-Only from Engine/SAP) */}
          <div className="card" style={{ padding: '0.95rem 1.1rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.65rem' }}>
              <div>
                <h4 style={{ margin: 0, fontSize: 13.5, fontWeight: 600 }}>Auto Checks (SAP / Bank)</h4>
                <div style={{ fontSize: 11.5, color: 'var(--m-muted)' }}>{autoDone} of {autoChecks.length} verified automatically</div>
              </div>
              {onRecheckAuto && (
                <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={onRecheckAuto} title="Re-fetch latest SAP/bank check status">
                  <Renew size={13} /> Re-check
                </button>
              )}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
              {autoChecks.map((ci) => (
                <div key={ci.item_code} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.5rem 0.65rem', borderRadius: 7, background: 'var(--m-surface-muted)', fontSize: 12.5, gap: 8 }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Locked size={12} color="var(--m-subtle)" />
                    <span style={{ color: ci.done ? 'var(--m-ink)' : 'var(--m-muted)' }}>{ci.item_label}</span>
                  </span>
                  <span className="pill" style={{ background: ci.done ? 'rgba(16,185,129,0.14)' : 'rgba(245,158,11,0.14)', color: ci.done ? '#047857' : '#b45309', fontSize: 10.5, flexShrink: 0 }}>
                    {ci.done ? 'PASS' : 'PENDING'}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Manual Checks (Explicit Clear / Undo + Optional Note) */}
          <div className="card" style={{ padding: '0.95rem 1.1rem' }}>
            <div style={{ marginBottom: '0.65rem' }}>
              <h4 style={{ margin: 0, fontSize: 13.5, fontWeight: 600 }}>Manual Checks (Your Action)</h4>
              <div style={{ fontSize: 11.5, color: 'var(--m-muted)' }}>{manualDone} of {manualChecks.length} cleared by Treasury / Ops</div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
              {manualChecks.map((ci) => (
                <div key={ci.item_code} style={{ padding: '0.55rem 0.7rem', borderRadius: 7, border: `1px solid ${ci.done ? '#10b981' : 'var(--m-border)'}`, background: ci.done ? 'rgba(16,185,129,0.05)' : 'var(--m-surface)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 12.5, fontWeight: 500 }}>{ci.item_label}</span>
                    {onToggleManualCheck && (
                      <button
                        type="button"
                        className={`m-btn m-btn-sm ${ci.done ? 'm-btn-ghost' : 'm-btn-primary'}`}
                        onClick={() => onToggleManualCheck(ci.item_code, !ci.done, manualNotes[ci.item_code])}
                      >
                        {ci.done ? 'Undo' : 'Clear Check'}
                      </button>
                    )}
                  </div>
                  {!ci.done && onToggleManualCheck && (
                    <input
                      className="m-input"
                      style={{ marginTop: 6, fontSize: 11.5, padding: '0.3rem 0.5rem' }}
                      placeholder="Optional reference / note before clearing…"
                      value={manualNotes[ci.item_code] || ''}
                      onChange={(e) => setManualNotes((prev) => ({ ...prev, [ci.item_code]: e.target.value }))}
                    />
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Subtle footer metadata for full amount */}
      {inst && (
        <div className="mono" style={{ fontSize: 11, color: 'var(--m-subtle)' }}>
          Exact value: {formatInrExact(inst.amount_inr)} ({inst.currency} {inst.amount}) · Closure: {inst.closure_items_done}/{inst.closure_items_total} complete
        </div>
      )}
    </div>
  );
};
