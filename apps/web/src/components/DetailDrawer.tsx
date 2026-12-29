import React from 'react';
import { ArrowRight, Close } from '@carbon/icons-react';
import { BankBadge } from './BankBadge';
import { StatusPill } from './StatusPill';
import { formatDate, formatInrExact, formatInrShort } from '../utils/format';

const KIND_LABELS: Record<string, string> = {
  IMPORT_LC: 'Import letter of credit',
  EXPORT_LC: 'Export letter of credit',
  INLAND_LC: 'Inland letter of credit',
  ISSUED_BG: 'Issued bank guarantee',
  RECEIVED_BG: 'Received bank guarantee',
  SBLC: 'Standby letter of credit',
};

export function buildMilestonesForInstrument(inst: any): any[] {
  if (!inst || !Array.isArray(inst.milestones)) return [];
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

function getPlainStory(inst: any) {
  const isBg = inst.kind === 'ISSUED_BG' || inst.kind === 'RECEIVED_BG' || inst.kind === 'SBLC';
  const docs: string[] = inst.docs || [];
  const amt = formatInrShort(inst.amount_inr);
  if (inst.status === 'CLOSED') {
    return { headline: `Closed on record.`, next: 'No action needed', owner: '—', due: '—' };
  }
  if (inst.status === 'OVERDUE_FOR_CLOSURE') {
    return {
      headline: `${amt} past claim expiry — still open in SAP. Commission may be running.`,
      next: 'Collect bank cancellation advice (R11)',
      owner: 'Treasury',
      due: 'Immediate',
    };
  }
  if (inst.status === 'READY_TO_CLOSE') {
    return {
      headline: `Release proof is in; waiting for final bank cancellation.`,
      next: 'Collect bank cancellation advice',
      owner: 'Treasury',
      due: 'This week',
    };
  }
  if (inst.status === 'PAYMENT_DUE') {
    const hasAcc = docs.includes('ACCEPTANCE_ADVICE');
    return {
      headline: hasAcc
        ? `Acceptance proof on file — ${amt} payable on ${formatDate(inst.maturity_date)}.`
        : `${amt} payable on ${formatDate(inst.maturity_date)}, acceptance proof not uploaded yet.`,
      next: hasAcc ? 'Arrange payment funds' : 'Upload bank acceptance advice',
      owner: 'Treasury',
      due: formatDate(inst.maturity_date),
    };
  }
  if (inst.status === 'EXPIRING_SOON') {
    return {
      headline: `Expires on ${formatDate(inst.end_date)}. Confirm whether to extend or let it close.`,
      next: 'Decide extend or release',
      owner: 'Treasury & Owner',
      due: formatDate(inst.end_date),
    };
  }
  if (inst.status === 'IN_CLAIM_PERIOD' && isBg) {
    return {
      headline: `Validity ended; inside claim period until ${formatDate(inst.claim_expiry_date)}.`,
      next: 'Follow up for original BG / release',
      owner: 'Treasury',
      due: formatDate(inst.claim_expiry_date),
    };
  }
  if (inst.kind === 'RECEIVED_BG' && !docs.includes('BANK_VERIFICATION')) {
    return {
      headline: `Received BG not verified with issuing bank yet — keep PO advance blocked.`,
      next: 'Submit SFMS ref & bank proof (UC3)',
      owner: 'Purchase & Treasury',
      due: 'Before advance',
    };
  }
  if (inst.status === 'DATA_ISSUE') {
    return {
      headline: `Required dates or data are missing on this deal.`,
      next: 'Fix missing fields in Technical tab',
      owner: 'Treasury',
      due: 'Today',
    };
  }
  return {
    headline: `Active until ${formatDate(inst.end_date)}. Nothing overdue today.`,
    next: 'Monitor validity',
    owner: 'Treasury',
    due: formatDate(inst.end_date),
  };
}

function getSixStages(inst: any) {
  const isBg = inst.kind === 'ISSUED_BG' || inst.kind === 'RECEIVED_BG' || inst.kind === 'SBLC';
  const docs: string[] = inst.docs || [];
  const hasRef = Boolean(inst.bank_ref_no);
  const closed = inst.status === 'CLOSED';
  if (isBg) {
    const released = closed || docs.includes('RELEASE_LETTER') || docs.includes('ORIGINAL_RETURNED');
    return [
      { n: 1, label: 'Asked', done: hasRef },
      { n: 2, label: 'Issued', done: hasRef },
      { n: 3, label: 'In force', done: released || inst.status === 'IN_CLAIM_PERIOD' || inst.status === 'OVERDUE_FOR_CLOSURE' },
      { n: 4, label: 'Claim', done: closed || inst.status === 'OVERDUE_FOR_CLOSURE' },
      { n: 5, label: 'Pay out', done: false, na: inst.status !== 'INVOKED' },
      { n: 6, label: 'Close', done: closed },
    ];
  }
  return [
    { n: 1, label: 'Asked', done: hasRef },
    { n: 2, label: 'LC opened', done: hasRef },
    { n: 3, label: 'Shipped', done: docs.includes('DOC_ARRIVAL_ADVICE') },
    { n: 4, label: 'Checked', done: docs.includes('ACCEPTANCE_ADVICE') },
    { n: 5, label: 'Pay', done: closed },
    { n: 6, label: 'Close', done: closed },
  ];
}

export const DetailDrawer: React.FC<{
  inst: any | null;
  onClose: () => void;
  onOpenFull: (id: string) => void;
  onAskAi?: () => void;
}> = ({ inst, onClose, onOpenFull, onAskAi }) => {
  React.useEffect(() => {
    if (!inst) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inst, onClose]);

  if (!inst) return null;
  const isBg = inst.kind === 'ISSUED_BG' || inst.kind === 'RECEIVED_BG' || inst.kind === 'SBLC';
  const story = getPlainStory(inst);
  const stages = getSixStages(inst);

  return (
    <div className="backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label={`Instrument details for ${inst.deal_no}`}>
      <div className="drawer" onClick={(e) => e.stopPropagation()} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div>
            <div style={{ fontSize: 12, color: 'var(--m-muted)' }}>{KIND_LABELS[inst.kind] || inst.kind} · {inst.counterparty_name}</div>
            <h3 className="mono" style={{ margin: '0.2rem 0 0.45rem 0', fontSize: 19, fontWeight: 600 }}>{inst.bank_ref_no || inst.deal_no}</h3>
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
              <StatusPill status={inst.status} />
              <BankBadge code={inst.bank_short} />
              {Array.isArray(inst.alerts) && inst.alerts.length > 0 && (
                <span className="pill" style={{ background: 'var(--m-rose-soft)', color: 'var(--m-rose)', fontSize: 10.5 }}>
                  {inst.alerts.length} alert{inst.alerts.length === 1 ? '' : 's'}
                </span>
              )}
              {Array.isArray(inst.breaks) && inst.breaks.length > 0 && (
                <span className="pill" style={{ background: 'var(--m-amber-soft, #fef3c7)', color: '#b45309', fontSize: 10.5 }}>
                  {inst.breaks.length} break{inst.breaks.length === 1 ? '' : 's'}
                </span>
              )}
            </div>
          </div>
          <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={onClose} aria-label="Close"><Close size={16} /></button>
        </div>

        {/* Plain CFO summary + Next Step */}
        <div className="card" style={{ padding: '0.9rem 1.05rem' }}>
          <div style={{ fontSize: 13.5, fontWeight: 500, marginBottom: 8 }}>{story.headline}</div>
          <div style={{ fontSize: 12.5, color: 'var(--m-muted)', borderTop: '1px solid var(--m-border)', paddingTop: 8 }}>
            <strong>Next step:</strong> {story.next}
            <div style={{ marginTop: 2 }}>Owner: {story.owner} · Due: {story.due}</div>
          </div>
        </div>

        {/* Clean 6-stage journey (no cryptic L1..L8) */}
        <div className="card" style={{ padding: '0.85rem 1rem' }}>
          <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--m-muted)', marginBottom: 8 }}>Journey (proof-based)</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 6, textAlign: 'center' }}>
            {stages.map((s) => (
              <div key={s.n}>
                <div
                  style={{
                    width: 24,
                    height: 24,
                    margin: '0 auto 4px',
                    borderRadius: 999,
                    fontSize: 11,
                    fontWeight: 600,
                    display: 'grid',
                    placeItems: 'center',
                    background: s.done ? '#059669' : s.na ? 'var(--m-surface-muted)' : 'rgba(100,116,139,0.14)',
                    color: s.done ? '#fff' : 'var(--m-muted)',
                  }}
                >
                  {s.done ? '✓' : s.n}
                </div>
                <div style={{ fontSize: 10.5, color: s.done ? 'inherit' : 'var(--m-muted)' }}>{s.label}</div>
              </div>
            ))}
          </div>
        </div>

        {/* Type-specific 4 key facts (never shows Claim expiry on LCs) */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.7rem', fontSize: 13 }}>
          <div className="card" style={{ padding: '0.8rem 0.95rem' }} title={formatInrExact(inst.amount_inr)}>
            <div style={{ fontSize: 11, color: 'var(--m-subtle)' }}>Amount</div>
            <div className="mono" style={{ fontSize: 16, fontWeight: 600, marginTop: 2 }}>{formatInrShort(inst.amount_inr)}</div>
          </div>
          <div className="card" style={{ padding: '0.8rem 0.95rem' }}>
            <div style={{ fontSize: 11, color: 'var(--m-subtle)' }}>Margin held</div>
            <div className="mono" style={{ fontSize: 16, fontWeight: 600, marginTop: 2 }}>{formatInrShort(inst.required_margin_inr)}</div>
            {inst.margin_pct != null && Number(inst.required_margin_inr || 0) > 0 && (
              <div style={{ fontSize: 10.5, color: 'var(--m-subtle)' }}>
                {Number(inst.margin_pct) <= 1 ? (Number(inst.margin_pct) * 100).toFixed(0) : Number(inst.margin_pct).toFixed(0)}%
              </div>
            )}
          </div>
          <div className="card" style={{ padding: '0.8rem 0.95rem' }}>
            <div style={{ fontSize: 11, color: 'var(--m-subtle)' }}>{isBg ? 'Valid until' : 'LC expiry'}</div>
            <div className="mono" style={{ marginTop: 3 }}>{formatDate(inst.end_date)}</div>
          </div>
          <div className="card" style={{ padding: '0.8rem 0.95rem' }}>
            <div style={{ fontSize: 11, color: 'var(--m-subtle)' }}>{isBg ? 'Claim until' : 'Payment due'}</div>
            <div className="mono" style={{ marginTop: 3 }}>{formatDate(isBg ? inst.claim_expiry_date : inst.maturity_date)}</div>
          </div>
        </div>

        <div style={{ position: 'sticky', bottom: 0, marginTop: 'auto', display: 'flex', gap: '0.6rem', paddingTop: '0.75rem', background: 'var(--m-surface)' }}>
          {onAskAi && (
            <button type="button" className="m-btn m-btn-soft m-btn-lg" onClick={() => { onClose(); onAskAi(); }}>
              Ask AI
            </button>
          )}
          <button type="button" className="m-btn m-btn-primary m-btn-lg" style={{ flex: 1, justifyContent: 'center' }} onClick={() => { onClose(); onOpenFull(String(inst.id)); }}>
            Open full case &amp; actions <ArrowRight size={15} />
          </button>
        </div>
      </div>
    </div>
  );
};
