import React, { useEffect, useState } from 'react';
import { Checkmark, WarningFilled } from '@carbon/icons-react';

export interface MilestoneNode {
  id: string;
  label: string;
  track?: 'MAIN' | 'EVENT';
  date?: string | null;
  evidence: string;
  evidenceRef?: string | null;
  outOfOrder?: boolean;
  state: 'done' | 'current' | 'error' | 'pending';
}

export const MilestoneStepper: React.FC<{
  steps: MilestoneNode[];
  onAction?: (step: MilestoneNode) => void;
  actionLabel?: string;
  getActionLabel?: (step: MilestoneNode) => string | null;
  compact?: boolean;
}> = ({ steps, onAction, actionLabel, getActionLabel, compact = false }) => {
  const mainSteps = steps.filter((s) => (s.track || 'MAIN') === 'MAIN');
  const eventSteps = steps.filter((s) => s.track === 'EVENT');
  const defaultActive = steps.find((s) => s.state === 'error' || s.state === 'current')?.id || mainSteps[0]?.id || steps[0]?.id || '';
  const [selectedId, setSelectedId] = useState<string>(defaultActive);

  const stepSig = steps.map((s) => s.id).join(',');
  // Reset selected step only when switching to a different instrument/lifecycle (preserves manual step selection on refresh)
  useEffect(() => {
    setSelectedId(defaultActive);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stepSig]);

  const selected = steps.find((s) => s.id === selectedId) || mainSteps[0] || steps[0];
  // M5: Progress % is strictly computed on the MAIN track (not event badges like B4/B5/B6/L4)
  const doneCount = mainSteps.filter((s) => s.state === 'done').length;
  const hasError = steps.some((s) => s.state === 'error');
  const pct = mainSteps.length ? Math.round((doneCount / mainSteps.length) * 100) : 0;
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
            {doneCount} / {mainSteps.length} main steps · {pct}%
          </span>
        </div>
      )}

      <div className="circle-stepper">
        {mainSteps.map((s, idx) => {
          const isLast = idx === mainSteps.length - 1;
          const nextState = !isLast ? mainSteps[idx + 1].state : 'pending';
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

      {eventSteps.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', marginTop: '0.65rem', alignItems: 'center' }}>
          <span style={{ fontSize: 11, color: 'var(--m-subtle)', marginRight: 2 }}>Events:</span>
          {eventSteps.map((ev) => {
            const active = ev.state === 'done' || ev.state === 'error';
            const style = ev.state === 'error'
              ? { background: 'var(--m-rose-soft)', color: 'var(--m-rose)', borderColor: 'var(--m-rose)' }
              : active
                ? { background: 'var(--m-amber-soft, #fef3c7)', color: '#92400e', borderColor: '#f59e0b' }
                : { opacity: 0.65 };
            return (
              <button
                key={ev.id}
                type="button"
                className="pill"
                style={{ cursor: 'pointer', border: '1px solid var(--m-border)', fontSize: 11, ...style }}
                onClick={() => setSelectedId(ev.id)}
              >
                {ev.id}: {ev.label}{ev.date ? ` (${ev.date})` : ''}
              </button>
            );
          })}
        </div>
      )}

      {selected && !compact && (
        <div className="c-step-detail">
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <strong style={{ fontSize: 13.5 }}>{selected.id} — {selected.label}</strong>
              {selected.outOfOrder && (
                <span className="pill" style={{ background: 'var(--m-rose-soft)', color: 'var(--m-rose)', fontSize: 10 }}>
                  Out of order (V24)
                </span>
              )}
              <span className="mono" style={{ fontSize: 11, color: 'var(--m-subtle)' }}>
                {selected.date || '—'}
              </span>
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--m-muted)', marginTop: 4 }}>
              {selected.evidence}
              {selected.evidenceRef && !selected.evidence.includes(selected.evidenceRef) && (
                <span className="mono" style={{ marginLeft: 8, fontSize: 11 }}>[{selected.evidenceRef}]</span>
              )}
            </div>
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
