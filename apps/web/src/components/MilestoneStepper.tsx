import React, { useEffect, useState } from 'react';
import { Checkmark, WarningFilled } from '@carbon/icons-react';

export interface MilestoneNode {
  id: string;
  label: string;
  date?: string | null;
  evidence: string;
  state: 'done' | 'current' | 'error' | 'pending';
}

export const MilestoneStepper: React.FC<{
  steps: MilestoneNode[];
  onAction?: (step: MilestoneNode) => void;
  actionLabel?: string;
  getActionLabel?: (step: MilestoneNode) => string | null;
  compact?: boolean;
}> = ({ steps, onAction, actionLabel, getActionLabel, compact = false }) => {
  const defaultActive = steps.find((s) => s.state === 'error' || s.state === 'current')?.id || steps[0]?.id || '';
  const [selectedId, setSelectedId] = useState<string>(defaultActive);

  const stepSig = steps.map((s) => s.id).join(',');
  // Reset selected step only when switching to a different instrument/lifecycle (preserves manual step selection on refresh)
  useEffect(() => {
    setSelectedId(defaultActive);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stepSig]);

  const selected = steps.find((s) => s.id === selectedId) || steps[0];
  const doneCount = steps.filter((s) => s.state === 'done').length;
  const hasError = steps.some((s) => s.state === 'error');
  const pct = steps.length ? Math.round((doneCount / steps.length) * 100) : 0;
  const pillStyle = hasError
    ? { background: 'var(--m-rose-soft)', color: 'var(--m-rose)' }
    : pct === 100
      ? { background: 'var(--m-emerald-soft)', color: '#047857' }
      : { background: 'var(--m-accent-soft)', color: 'var(--m-accent)' };

  const stepBtnLabel = selected ? (getActionLabel ? getActionLabel(selected) : actionLabel || null) : null;

  return (
    <div>
      {!compact && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
          <span style={{ fontSize: 13, fontWeight: 600 }}>Lifecycle milestones</span>
          <span className="pill" style={pillStyle}>
            {doneCount} / {steps.length} complete · {pct}%
          </span>
        </div>
      )}

      <div className="circle-stepper">
        {steps.map((s, idx) => {
          const isLast = idx === steps.length - 1;
          const nextState = !isLast ? steps[idx + 1].state : 'pending';
          const lineDone = !isLast && s.state === 'done' && (nextState === 'done' || nextState === 'current');
          return (
            <button
              key={s.id}
              type="button"
              className={`c-step ${s.state}`}
              onClick={() => setSelectedId(s.id)}
              title={`${s.id}: ${s.label}`}
            >
              {!isLast && (
                <div className={`c-line-wrap ${lineDone ? 'c-line-done' : 'c-line-pending'}`} />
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
                {selected.date || '—'}
              </span>
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--m-muted)', marginTop: 4 }}>{selected.evidence}</div>
          </div>
          {onAction && stepBtnLabel && (
            <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={() => onAction(selected)}>
              {stepBtnLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
};
