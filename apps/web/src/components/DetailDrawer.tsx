import React from 'react';
import { ArrowRight, Close } from '@carbon/icons-react';
import { BankBadge } from './BankBadge';
import { MilestoneNode, MilestoneStepper } from './MilestoneStepper';
import { StatusPill } from './StatusPill';
import { formatDate, formatInrExact, formatInrShort } from '../utils/format';

export function buildMilestonesForInstrument(inst: any): MilestoneNode[] {
  if (!inst || !Array.isArray(inst.milestones)) return [];
  // M3: Engine is the sole source of truth — zero JS fallback milestone logic.
  return inst.milestones.map((m: any) => ({
    id: m.id,
    label: m.label,
    track: m.track || 'MAIN',
    date: (m.reached_on || m.date) ? formatDate(m.reached_on || m.date) : null,
    evidence: m.evidence || [m.evidence_type, m.evidence_ref].filter(Boolean).join(' · ') || '—',
    evidenceRef: m.evidence_ref || null,
    outOfOrder: Boolean(m.out_of_order),
    state: m.state || (m.reached ? 'done' : 'pending'),
  }));
}

export const DetailDrawer: React.FC<{
  inst: any | null;
  onClose: () => void;
  onOpenFull: (id: string) => void;
}> = ({ inst, onClose, onOpenFull }) => {
  React.useEffect(() => {
    if (!inst) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inst, onClose]);
  if (!inst) return null;
  return (
    <div className="backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label={`Instrument details for ${inst.deal_no}`}>
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div>
            <div className="mono" style={{ fontSize: 11, color: 'var(--m-subtle)' }}>{inst.deal_no} · {inst.kind}</div>
            <h3 style={{ margin: '0.2rem 0 0.45rem 0', fontSize: 20, fontWeight: 500 }}>{inst.bank_ref_no || inst.deal_no}</h3>
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
              <StatusPill status={inst.status} />
              <BankBadge code={inst.bank_short} />
            </div>
          </div>
          <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={onClose}><Close size={16} /></button>
        </div>

        <div className="card" style={{ padding: '1rem 1.2rem' }}>
          <div style={{ fontSize: 12, color: 'var(--m-muted)' }}>Face value (INR)</div>
          <div style={{ fontSize: 26, fontWeight: 300, fontVariantNumeric: 'tabular-nums', margin: '0.2rem 0' }}>{formatInrShort(inst.amount_inr)}</div>
          <div className="mono" style={{ fontSize: 11, color: 'var(--m-subtle)' }}>{formatInrExact(inst.amount_inr)} ({inst.currency} {inst.amount})</div>
        </div>

        <div>
          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: '0.5rem' }}>Milestone progress</div>
          <MilestoneStepper steps={buildMilestonesForInstrument(inst)} compact />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem', fontSize: 13 }}>
          <div className="card" style={{ padding: '0.85rem 1rem' }}><div style={{ fontSize: 11, color: 'var(--m-subtle)' }}>Counterparty</div><div style={{ fontWeight: 500, marginTop: 3 }}>{inst.counterparty_name}</div></div>
          <div className="card" style={{ padding: '0.85rem 1rem' }}><div style={{ fontSize: 11, color: 'var(--m-subtle)' }}>Claim expiry</div><div className="mono" style={{ marginTop: 3 }}>{formatDate(inst.claim_expiry_date)}</div></div>
          <div className="card" style={{ padding: '0.85rem 1rem' }}><div style={{ fontSize: 11, color: 'var(--m-subtle)' }}>Margin required</div><div className="mono" style={{ marginTop: 3 }}>{formatInrShort(inst.required_margin_inr)}</div></div>
          <div className="card" style={{ padding: '0.85rem 1rem' }}><div style={{ fontSize: 11, color: 'var(--m-subtle)' }}>Closure checklist</div><div className="mono" style={{ marginTop: 3 }}>{inst.closure_items_done}/{inst.closure_items_total} done</div></div>
        </div>

        <div style={{ marginTop: 'auto', display: 'flex', gap: '0.6rem' }}>
          <button type="button" className="m-btn m-btn-primary m-btn-lg" onClick={() => { onClose(); onOpenFull(String(inst.id)); }}>
            Open full milestone &amp; action view <ArrowRight size={15} />
          </button>
        </div>
      </div>
    </div>
  );
};
