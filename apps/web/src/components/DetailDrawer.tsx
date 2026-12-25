import React from 'react';
import { ArrowRight, Close } from '@carbon/icons-react';
import { BankBadge } from './BankBadge';
import { MilestoneNode, MilestoneStepper } from './MilestoneStepper';
import { StatusPill } from './StatusPill';
import { formatDate, formatInrExact, formatInrShort } from '../utils/format';

export function buildMilestonesForInstrument(inst: any): MilestoneNode[] {
  if (!inst) return [];
  const isBg = inst.kind === 'ISSUED_BG' || inst.kind === 'RECEIVED_BG' || inst.kind === 'SBLC';
  if (isBg) {
    const issued = Boolean(inst.bank_ref_no);
    const released = inst.status === 'READY_TO_CLOSE' || inst.status === 'CLOSED';
    const closed = inst.status === 'CLOSED';
    const invoked = inst.status === 'INVOKED';
    const steps: MilestoneNode[] = [
      { id: 'B1', label: 'Requested', date: formatDate(inst.start_date), evidence: `Linked ${inst.links?.join(', ') || 'tender / contract'}`, state: 'done' },
      { id: 'B2', label: 'Checked', date: formatDate(inst.start_date), evidence: `Maker ${inst.created_by || 'TRY01'} · Checker ${inst.checked_by || 'TRY02'}`, state: 'done' },
      { id: 'B3', label: 'Issued', date: formatDate(inst.start_date), evidence: `Bank ref ${inst.bank_ref_no || 'pending'}`, state: issued ? 'done' : 'current' },
    ];
    if (inst.kind === 'RECEIVED_BG') {
      const ver = (inst.docs || []).includes('BANK_VERIFICATION');
      steps.push({ id: 'B3V', label: 'Verified', date: ver ? formatDate(inst.start_date) : undefined, evidence: ver ? 'Bank verification on file' : 'Verify with issuing bank', state: ver ? 'done' : inst.verification_failed ? 'error' : 'current' });
    }
    steps.push(
      { id: 'B5', label: 'Validity', date: formatDate(inst.end_date), evidence: `Validity ${formatDate(inst.end_date)} · Claim ${formatDate(inst.claim_expiry_date)}`, state: (inst.days_to_end ?? 1) < 0 ? 'done' : released || closed ? 'done' : 'current' },
      { id: 'B7', label: 'Released', date: formatDate(inst.release_date), evidence: released ? 'Release letter / original returned' : 'Awaiting beneficiary release letter', state: invoked ? 'error' : released ? 'done' : (inst.days_to_end ?? 1) < 0 ? 'current' : 'pending' },
      { id: 'B8', label: 'Cancelled', date: formatDate(inst.cancellation_date), evidence: closed ? 'Bank cancellation advice received' : 'Upload cancellation advice to close', state: closed ? 'done' : released ? 'current' : 'pending' },
    );
    return steps;
  }
  const closed = inst.status === 'CLOSED';
  const mat = Boolean(inst.maturity_date);
  return [
    { id: 'L1', label: 'PO Raised', date: formatDate(inst.start_date), evidence: `Linked ${inst.links?.join(', ') || 'PO'}`, state: 'done' },
    { id: 'L2', label: 'Checked', date: formatDate(inst.start_date), evidence: `Maker ${inst.created_by || 'TRY01'} · Checker ${inst.checked_by || 'TRY02'}`, state: 'done' },
    { id: 'L3', label: 'Issued', date: formatDate(inst.start_date), evidence: `Bank ref ${inst.bank_ref_no}`, state: 'done' },
    { id: 'L5', label: 'Docs', evidence: 'DOC_ARRIVAL_ADVICE or GR date', state: mat || closed ? 'done' : 'current' },
    { id: 'L7', label: 'Maturity', date: formatDate(inst.maturity_date), evidence: mat ? `Due ${formatDate(inst.maturity_date)}` : 'Payment upon compliant presentation', state: closed ? 'done' : mat ? 'current' : 'pending' },
    { id: 'L8', label: 'Closed', evidence: 'All payments & BoE recorded', state: closed ? 'done' : 'pending' },
  ];
}

export const DetailDrawer: React.FC<{
  inst: any | null;
  onClose: () => void;
  onOpenFull: (id: string) => void;
}> = ({ inst, onClose, onOpenFull }) => {
  if (!inst) return null;
  return (
    <div className="backdrop" onClick={onClose}>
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
