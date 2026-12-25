import React, { useState } from 'react';
import { Checkmark, WarningFilled } from '@carbon/icons-react';

export interface MilestoneNode {
  id: string;
  label: string;
  date?: string;
  evidence: string;
  state: 'done' | 'current' | 'error' | 'pending';
}

export const MilestoneStepper: React.FC<{
  steps: MilestoneNode[];
  onAction?: (step: MilestoneNode) => void;
  actionLabel?: string;
  compact?: boolean;
}> = ({ steps, onAction, actionLabel, compact = false }) => {
  const defaultActive = steps.find((s) => s.state === 'current' || s.state === 'error')?.id || steps[0]?.id;
  const [selectedId, setSelectedId] = useState<string>(defaultActive);
  const selected = steps.find((s) => s.id === selectedId) || steps[0];
  const doneCount = steps.filter((s) => s.state === 'done').length;
  const pct = steps.length ? Math.round((doneCount / steps.length) * 100) : 0;

  return (
    <div>
      {!compact && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
          <span style={{ fontSize: 13, fontWeight: 600 }}>Lifecycle milestones</span>
          <span className="pill" style={{ background: 'rgba(16,185,129,0.12)', color: '#047857' }}>
            {doneCount} / {steps.length} complete · {pct}%
          </span>
        </div>
      )}

      <div className="circle-stepper">
        {steps.map((s, idx) => {
          const isLast = idx === steps.length - 1;
          const nextDone = !isLast && (steps[idx + 1].state === 'done' || s.state === 'done');
          return (
            <button
              key={s.id}
              type="button"
              className={`c-step ${s.state}`}
              onClick={() => setSelectedId(s.id)}
              title={`${s.id}: ${s.label}`}
            >
              {!isLast && (
                <div className={`c-line-wrap ${nextDone && s.state === 'done' ? 'c-line-done' : 'c-line-pending'}`} />
              )}
              <div className={`c-node ${s.state}`}>
                {s.state === 'done' ? (
                  <Checkmark size={16} />
                ) : s.state === 'error' ? (
                  <WarningFilled size={15} />
                ) : (
                  s.id
                )}
              </div>
              <div className="c-step-code">{s.id}</div>
              {!compact && <div className="c-step-label">{s.label}</div>}
            </button>
          );
        })}
      </div>

      {selected && !compact && (
        <div className="c-step-detail">
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <strong style={{ fontSize: 13.5 }}>{selected.id} — {selected.label}</strong>
              <span className="mono" style={{ fontSize: 11, color: 'var(--m-subtle)' }}>
                {selected.date || 'Pending'}
              </span>
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--m-muted)', marginTop: 4 }}>{selected.evidence}</div>
          </div>
          {onAction && actionLabel && (
            <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={() => onAction(selected)}>
              {actionLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
};
