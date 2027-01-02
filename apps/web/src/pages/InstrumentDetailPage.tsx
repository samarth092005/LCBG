import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, CheckmarkFilled } from '@carbon/icons-react';
import { apiFetch, apiUpload } from '../api/client';
import { SessionUser } from '../components/AuthView';
import { BankBadge } from '../components/BankBadge';
import { CaseActionsPanel } from '../components/CaseActionsPanel';
import { getCaseTemplate, isClosureDocType } from '../config/caseTemplate';
import { StatusPill } from '../components/StatusPill';
import { formatDate, formatInrExact, formatInrShort } from '../utils/format';

const KIND_WORDS: Record<string, string> = {
  ISSUED_BG: 'Bank guarantee issued',
  RECEIVED_BG: 'Bank guarantee received',
  SBLC: 'Standby letter of credit',
  IMPORT_LC: 'Import letter of credit',
  EXPORT_LC: 'Export letter of credit',
  INLAND_LC: 'Inland letter of credit',
};

const BG_TYPE_WORDS: Record<string, string> = {
  PERFORMANCE: 'Performance',
  BID: 'Bid bond',
  ADVANCE: 'Advance payment',
  RETENTION: 'Retention',
  WARRANTY: 'Warranty',
  FINANCIAL: 'Financial',
  CUSTOMS: 'Customs',
  TAX_COURT: 'Tax / court',
};

const OPERATOR_ROLES = new Set(['MAKER', 'APPROVER', 'TREASURY', 'TREASURY_HEAD', 'FINANCE', 'ADMIN']);

function daysBetween(fromIso?: string | null, toIso?: string | null): number {
  if (!fromIso || !toIso) return 0;
  return Math.round((new Date(toIso).getTime() - new Date(fromIso).getTime()) / 86400000);
}

export const InstrumentDetailPage: React.FC<{
  user: SessionUser;
  onToast: (msg: string) => void;
  onCaseLoaded?: (inst: any | null) => void;
  onAskAi?: (inst: any) => void;
}> = ({ user, onToast, onCaseLoaded, onAskAi }) => {
  const { id } = useParams();
  const navigate = useNavigate();
  const [inst, setInst] = useState<any>(null);
  const [tab, setTab] = useState<'overview' | 'docs' | 'checks' | 'history'>('overview');
  const [moreOpen, setMoreOpen] = useState(false);
  const [showRecordEvent, setShowRecordEvent] = useState(false);
  const [aiExplain, setAiExplain] = useState<string | null>(null);
  const [showCloseModal, setShowCloseModal] = useState(false);
  const [closeNote, setCloseNote] = useState('');
  const [closeBusy, setCloseBusy] = useState(false);
  const [clearCheckTarget, setClearCheckTarget] = useState<{ item_code: string; item_label: string } | null>(null);
  const [clearCheckNote, setClearCheckNote] = useState('');
  const [syncBusy, setSyncBusy] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [postings, setPostings] = useState<any[] | null>(null);
  const [postingsErr, setPostingsErr] = useState('');
  const [letter, setLetter] = useState<any>(null);
  const [uploadDocType, setUploadDocType] = useState<string | null>(null);
  const [viewDoc, setViewDoc] = useState<any | null>(null);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [claimEdit, setClaimEdit] = useState('');
  const [bankRefEdit, setBankRefEdit] = useState('');
  const [fdEdit, setFdEdit] = useState('');
  const [dealState, setDealState] = useState<any>(null);
  const [sfmsRef, setSfmsRef] = useState('');
  const [ifscCode, setIfscCode] = useState('');
  const [verifyStatus, setVerifyStatus] = useState<'PENDING' | 'CONFIRMED' | 'DENIED'>('PENDING');
  const [checkFileName, setCheckFileName] = useState('');
  const [checkText, setCheckText] = useState('');
  const [docCheckRes, setDocCheckRes] = useState<any>(null);
  const [checkingDoc, setCheckingDoc] = useState(false);

  const isOperator = OPERATOR_ROLES.has(user.role);

  const load = () => {
    apiFetch(`/instruments/${id}`, user.email)
      .then((d) => {
        setInst(d);
        if (onCaseLoaded) onCaseLoaded(d);
        setClaimEdit(d.claim_expiry_date || '');
        setBankRefEdit(d.bank_ref_no || '');
        setFdEdit(d.margin_fd_no || '');
        setSfmsRef(d.bank_verification?.sfms_ref || '');
        setIfscCode(d.bank_verification?.ifsc_code || '');
        if (d.last_doc_check) setDocCheckRes(d.last_doc_check);
      })
      .catch(() => {});
    apiFetch(`/instruments/${id}/deal-state`, user.email)
      .then(setDealState)
      .catch(() => {});
    const canSeePostings = ['APPROVER', 'FINANCE', 'TREASURY_HEAD', 'CFO', 'AUDITOR', 'ADMIN'].includes(String(user.role || '').toUpperCase());
    if (canSeePostings) {
      apiFetch(`/instruments/${id}/postings`, user.email)
        .then((d) => { setPostings(d.postings); setPostingsErr(''); })
        .catch((e) => { setPostings(null); setPostingsErr(e.message); });
    } else {
      setPostings(null);
      setPostingsErr('');
    }
  };

  const [p2Checks, setP2Checks] = useState<any>(null);
  const [p5Extras, setP5Extras] = useState<any>(null);
  const [draftLetter, setDraftLetter] = useState<any>(null);
  const [approvalPanel, setApprovalPanel] = useState<any>(null);
  const [approvalNote, setApprovalNote] = useState('');

  useEffect(() => {
    load();
    apiFetch(`/instruments/${id}/p2-checks`, user.email).then(setP2Checks).catch(() => setP2Checks(null));
    apiFetch(`/instruments/${id}/p5-extras`, user.email).then(setP5Extras).catch(() => setP5Extras(null));
  }, [id, user.email]);

  const openLetter = (type: string) => {
    apiFetch(`/instruments/${id}/draft-letter?type=${type}`, user.email)
      .then(setLetter)
      .catch((e) => onToast(`Draft letter failed: ${e.message}`));
  };

  const view = useMemo(() => {
    if (!inst) return null;
    const isBg = inst.kind === 'ISSUED_BG' || inst.kind === 'RECEIVED_BG' || inst.kind === 'SBLC';
    const isReceivedBg = inst.kind === 'RECEIVED_BG';
    const asOf = inst.as_of || new Date().toISOString().slice(0, 10);
    const bankName = inst.bank_name || inst.bank_short || 'the bank';
    const amtShort = formatInrShort(inst.amount_inr);
    const marginShort = formatInrShort(inst.required_margin_inr);
    const rawWastedInr = Number(inst.commission_wasted_to_date || 0);
    const commPaid = Number(
      (inst.flows || [])
        .filter((f: any) => f.category === 'COMMISSION' || f.category === 'GST')
        .reduce((s: number, f: any) => s + Number(f.amount_inr || f.amount || 0), 0),
    );
    const wastedInr = commPaid > 0 && rawWastedInr > commPaid ? commPaid : rawWastedInr;
    const dEnd = daysBetween(asOf, inst.end_date);
    const dClaim = inst.claim_expiry_date ? daysBetween(asOf, inst.claim_expiry_date) : null;
    const dMat = inst.maturity_date ? daysBetween(asOf, inst.maturity_date) : null;

    // 2-sentence plain story + single contextual Next Step (type + stage specific)
    let tone: 'green' | 'amber' | 'red' = 'green';
    let s1 = '';
    let s2 = '';
    let nextAct = 'No action needed today';
    let nextOwner = 'Treasury';
    let nextDue = inst.end_date ? formatDate(inst.end_date) : '—';
    let cta: { label: string; onClick: () => void } | null = null;
    let waitNote = '';

    if (inst.status === 'CLOSED') {
      tone = 'green';
      s1 = `This ${isBg ? 'guarantee' : 'letter of credit'} is closed${inst.cancellation_date ? ` as of ${formatDate(inst.cancellation_date)}` : ''}.`;
      s2 = `${amtShort} limit and ${marginShort} margin are released.`;
      nextAct = 'None — deal closed';
      nextDue = 'Complete';
      waitNote = 'All closure items finished.';
    } else if (inst.status === 'OVERDUE_FOR_CLOSURE' && isBg) {
      tone = 'red';
      s1 = `This guarantee's claim period ended on ${formatDate(inst.claim_expiry_date)} (${Math.abs(dClaim || 0)} days ago), but it is still open at ${bankName}.`;
      s2 = `${amtShort} of limit and ${marginShort} margin are blocked${wastedInr > 0 ? `, and ${formatInrExact(wastedInr)} in commission (incl. GST) has been wasted since claim expiry.` : '.'}`;
      nextAct = `Send cancellation request to ${bankName}`;
      nextOwner = 'Treasury';
      nextDue = 'Today';
      cta = { label: 'Open draft letter', onClick: () => openLetter('CANCELLATION') };
      waitNote = `${bankName} — cancellation advice. Once the bank confirms, ${marginShort} margin returns and ${amtShort} limit is freed.`;
    } else if (inst.status === 'READY_TO_CLOSE') {
      tone = 'amber';
      s1 = `Release has been received, so this ${isBg ? 'guarantee' : 'LC'} is ready to close at ${bankName}.`;
      s2 = `${amtShort} limit and ${marginShort} margin stay blocked until bank cancellation arrives.`;
      nextAct = `Follow up cancellation advice from ${bankName}`;
      nextOwner = 'Treasury';
      nextDue = 'this week';
      cta = { label: 'Open draft letter', onClick: () => openLetter('CANCELLATION') };
      waitNote = `${bankName} — final cancellation advice.`;
    } else if (inst.status === 'INVOKED') {
      tone = 'red';
      s1 = `A demand or invocation has been raised on this ${amtShort} guarantee.`;
      s2 = `Immediate review is required with legal and treasury.`;
      nextAct = 'Decide extend vs pay';
      nextOwner = 'Treasury & Legal';
      nextDue = 'today';
      waitNote = 'Us — decision on the invocation demand.';
    } else if (isReceivedBg && !(inst.docs || []).includes('BANK_VERIFICATION')) {
      tone = 'amber';
      s1 = `This ${amtShort} guarantee from ${inst.counterparty_name} has not been verified with ${bankName} yet.`;
      s2 = inst.bg_type === 'ADVANCE'
        ? 'Do not release any PO advance until the issuing bank confirms it is genuine.'
        : 'Confirm authenticity with the issuing bank before accepting this guarantee as contract security.';
      nextAct = `Verify with ${bankName}`;
      nextOwner = 'Purchase & Treasury';
      nextDue = 'before advance';
      cta = { label: 'Draft verification letter', onClick: () => openLetter('VERIFICATION') };
      waitNote = `${bankName} — confirmation letter / SFMS advice.`;
    } else if (!isBg && inst.status === 'PAYMENT_DUE') {
      const hasAcceptanceProof = (inst.docs || []).includes('ACCEPTANCE_ADVICE');
      const hasArrivalProof = (inst.docs || []).includes('DOC_ARRIVAL_ADVICE');
      tone = 'amber';
      s1 = hasAcceptanceProof
        ? `${bankName} has accepted the supplier's documents (proof on file); ${amtShort} is payable on ${formatDate(inst.maturity_date)} (${dMat != null && dMat >= 0 ? `in ${dMat} days` : `${Math.abs(dMat || 0)} days overdue`}).`
        : hasArrivalProof
          ? `SAP shows ${amtShort} payable on ${formatDate(inst.maturity_date)} (${dMat != null && dMat >= 0 ? `in ${dMat} days` : `${Math.abs(dMat || 0)} days overdue`}). Document arrival is on file, but bank acceptance proof is still missing.`
          : `SAP shows ${amtShort} payable on ${formatDate(inst.maturity_date)} (${dMat != null && dMat >= 0 ? `in ${dMat} days` : `${Math.abs(dMat || 0)} days overdue`}), but document arrival / acceptance proof is not uploaded yet.`;
      s2 = hasAcceptanceProof
        ? `Funds must be in the ${bankName} account before maturity. After payment, submit the Bill of Entry to close the import entry.`
        : `Upload the bank acceptance advice before releasing funds so the payment proof matches the deal.`;
      nextAct = hasAcceptanceProof ? `Arrange funds for ${formatDate(inst.maturity_date)}` : `Upload bank acceptance proof`;
      nextOwner = 'Treasury';
      nextDue = formatDate(inst.maturity_date);
      waitNote = hasAcceptanceProof
        ? `Us — fund the ${bankName} account before maturity.`
        : `${bankName} — acceptance advice / document check proof needed.`;
    } else if (inst.status === 'IN_CLAIM_PERIOD' && isBg) {
      tone = 'amber';
      s1 = `This guarantee passed its validity date (${formatDate(inst.end_date)}) and is inside the claim period until ${formatDate(inst.claim_expiry_date)} (${dClaim} days left).`;
      s2 = `${amtShort} limit and ${marginShort} margin remain locked until the claim period ends or the original is returned.`;
      nextAct = 'Collect original or release letter';
      nextOwner = 'Treasury';
      nextDue = formatDate(inst.claim_expiry_date);
      cta = { label: 'Open draft letter', onClick: () => openLetter('CANCELLATION') };
      waitNote = `${inst.counterparty_name} — return original BG or release letter.`;
    } else if (inst.status === 'EXPIRING_SOON') {
      tone = 'amber';
      s1 = `This ${amtShort} ${isBg ? 'guarantee' : 'LC'} expires on ${formatDate(inst.end_date)} (${dEnd} days left).`;
      s2 = `Confirm with the project/purchase owner whether to extend or let it close.`;
      nextAct = 'Decide extend or release';
      nextOwner = 'Treasury & Owner';
      nextDue = formatDate(inst.end_date);
      cta = { label: 'Draft extension letter', onClick: () => openLetter('EXTENSION') };
      waitNote = 'Awaiting decision: extend validity or release before expiry.';
    } else if (inst.status === 'REQUESTED' || inst.status === 'IN_APPROVAL') {
      tone = 'amber';
      s1 = `This ${amtShort} ${isBg ? 'guarantee' : 'letter of credit'} request is awaiting Gate 1 (Creation) approval.`;
      s2 = `Once approved by Vikram Mehta, it moves to "Approved — create in SAP" and waits for the bank issue advice.`;
      nextAct = 'Await Gate 1 approval';
      nextOwner = 'Vikram Mehta';
      nextDue = 'Pending';
      waitNote = 'Action Queue — Vikram Mehta reviews and approves creation.';
    } else if (inst.status === 'APPROVED_CREATE_IN_SAP') {
      tone = 'amber';
      s1 = `This ${amtShort} ${isBg ? 'guarantee' : 'letter of credit'} request is approved and ready to create in SAP.`;
      s2 = `After ${bankName} issues it, upload the issue advice (MT700 / BG scan) and record the ISSUED event.`;
      nextAct = `Open at ${bankName} & upload issue advice`;
      nextOwner = 'Treasury';
      nextDue = 'Pending';
      waitNote = `${bankName} — issue advice / MT700 needed to activate.`;
    } else if (inst.status === 'PAID') {
      tone = 'green';
      s1 = `Payment for this ${amtShort} ${isBg ? 'guarantee' : 'LC'} has been recorded.`;
      s2 = isBg
        ? `Complete remaining closure checks and obtain bank cancellation.`
        : `Ensure Bill of Entry (IDPMS) is uploaded and margin FD release is recorded to close the LC.`;
      nextAct = isBg ? 'Complete closure checks' : 'Upload Bill of Entry & close LC';
      nextOwner = 'Treasury';
      nextDue = 'Before closure';
      waitNote = 'Payment completed — remaining compliance & margin release pending.';
    } else if (inst.status === 'DATA_ISSUE') {
      tone = 'red';
      s1 = `Key information is missing or invalid on this deal (for example, claim expiry date).`;
      s2 = `Fix the data before relying on its limit or closure status.`;
      nextAct = 'Complete missing fields';
      nextOwner = 'Treasury';
      nextDue = 'Today';
      waitNote = 'Treasury — enter missing data under Technical tab.';
    } else {
      tone = 'green';
      s1 = `This ${amtShort} ${isBg ? (BG_TYPE_WORDS[inst.bg_type] || '').toLowerCase() + ' guarantee' : 'letter of credit'} is active at ${bankName} until ${formatDate(inst.end_date)}${dEnd > 0 ? ` (${dEnd} days left)` : ''}.`;
      s2 = `${isBg ? `${marginShort} margin is held in FD${inst.claim_expiry_date ? ` and claims are allowed until ${formatDate(inst.claim_expiry_date)}` : ''}.` : ''}`;
      nextAct = inst.card?.headline || (dEnd > 30 ? 'Review 30 days before expiry' : 'Review expiry decision');
      nextOwner = 'Treasury';
      nextDue = formatDate(inst.end_date);
      cta = null;
      waitNote = inst.card?.why || '';
    }

    // 6 Plain Stages — PROOF ONLY (Phase 0: zero guessed ticks! MISMATCH/REJECTED never count as verified proof)
    const docs: string[] = inst.docs || [];
    const uploadedDocsList: any[] = Array.isArray(inst.uploaded_documents) ? inst.uploaded_documents : [];
    const hasVerifiedDoc = (type: string) => {
      const matching = uploadedDocsList.filter((u) => String(u.doc_type || '').toUpperCase() === type);
      if (matching.length > 0) {
        return matching.some((u) => !['MISMATCH', 'FAILED', 'REJECTED'].includes(String(u.extraction_status || '').toUpperCase()));
      }
      return docs.includes(type);
    };
    const hasBankRef = Boolean(inst.bank_ref_no);
    const closed = inst.status === 'CLOSED';
    const released = closed || hasVerifiedDoc('RELEASE_LETTER') || hasVerifiedDoc('ORIGINAL_RETURNED');
    const hasDocArrival = hasVerifiedDoc('DOC_ARRIVAL_ADVICE');
    const hasAcceptance = hasVerifiedDoc('ACCEPTANCE_ADVICE');
    const pastValid = dEnd < 0 || released || closed;
    const pastClaim = (dClaim !== null && dClaim < 0) || released || closed;
    const invoked = inst.status === 'INVOKED';

    let stages: Array<{ n: number; t: string; d: string; cls: string }> = [];
    if (isBg) {
      stages = [
        { n: 1, t: 'Asked', d: hasBankRef ? `Approved ${formatDate(inst.start_date)} (SAP)` : 'No proof yet', cls: hasBankRef ? 'done' : 'now amber' },
        { n: 2, t: 'Issued', d: hasBankRef ? `${formatDate(inst.start_date)} · ref on file` : 'No proof yet', cls: hasBankRef ? 'done' : 'pending' },
        { n: 3, t: 'In force', d: pastValid ? `till ${formatDate(inst.end_date)}` : hasBankRef ? `until ${formatDate(inst.end_date)}` : 'No proof yet', cls: pastValid ? 'done' : hasBankRef ? (tone === 'amber' ? 'now amber' : 'now') : 'pending' },
        { n: 4, t: 'Claim period', d: pastClaim ? 'ended' : inst.claim_expiry_date ? `until ${formatDate(inst.claim_expiry_date)}` : 'Missing claim date', cls: pastClaim ? 'done' : pastValid ? 'now amber' : 'pending' },
        { n: 5, t: invoked ? 'Claim / Pay out' : 'Decision', d: invoked ? 'claim raised' : (inst.card?.situation === 'BG_EXPIRING' ? 'extend or release' : 'in force'), cls: invoked ? 'now red' : (inst.card?.situation === 'BG_EXPIRING' ? 'now' : 'wait') },
        { n: 6, t: 'Close', d: closed ? formatDate(inst.cancellation_date) : inst.status === 'OVERDUE_FOR_CLOSURE' ? `overdue ${Math.abs(dClaim || 0)}d` : released ? 'awaiting bank' : 'after claim end', cls: closed ? 'done' : (inst.status === 'OVERDUE_FOR_CLOSURE' || released) ? (inst.status === 'OVERDUE_FOR_CLOSURE' ? 'now red' : 'now amber') : 'pending' },
      ];
    } else {
      const mat = Boolean(inst.maturity_date);
      stages = [
        { n: 1, t: 'Asked', d: hasBankRef ? `Approved ${formatDate(inst.start_date)} (SAP)` : 'No proof yet', cls: hasBankRef ? 'done' : 'now amber' },
        { n: 2, t: 'LC opened', d: hasBankRef ? formatDate(inst.start_date) : 'No proof yet', cls: hasBankRef ? 'done' : 'pending' },
        { n: 3, t: 'Shipped', d: hasDocArrival ? 'doc arrival proof' : 'No proof yet', cls: hasDocArrival ? 'done' : hasBankRef ? 'now' : 'pending' },
        { n: 4, t: 'Checked', d: hasAcceptance ? 'acceptance proof' : 'No proof yet', cls: hasAcceptance ? 'done' : hasDocArrival ? 'now amber' : 'pending' },
        { n: 5, t: 'Pay', d: closed || inst.status === 'PAID' || docs.includes('PAYMENT_ADVICE') ? 'paid' : mat ? `due ${formatDate(inst.maturity_date)}` : 'No proof yet', cls: closed || inst.status === 'PAID' || docs.includes('PAYMENT_ADVICE') ? 'done' : mat ? 'now amber' : 'pending' },
        { n: 6, t: 'Close', d: closed ? 'closed' : 'after BoE + margin', cls: closed ? 'done' : 'pending' },
      ];
    }

    // Horizontal Date Line percentages
    const sMs = new Date(inst.start_date || asOf).getTime();
    const endKey = isBg ? (inst.claim_expiry_date || inst.end_date) : (inst.end_date || inst.maturity_date);
    const eMs = Math.max(new Date(endKey || asOf).getTime(), new Date(asOf).getTime());
    const span = Math.max(86400000, eMs - sMs);
    const pct = (iso?: string | null) => {
      if (!iso) return 0;
      return Math.max(0, Math.min(100, ((new Date(iso).getTime() - sMs) / span) * 100));
    };

    return {
      isBg, isReceivedBg, tone, s1, s2, nextAct, nextOwner, nextDue, cta, waitNote,
      stages, commPaid, wastedInr, pctValid: pct(inst.end_date), pctClaim: pct(inst.claim_expiry_date || inst.end_date),
      pctToday: pct(asOf), pctMat: pct(inst.maturity_date), asOf,
      dEnd, dClaim, dMat, amtShort, marginShort,
    };
  }, [inst]);

  if (!inst || !view) return <div className="skel" style={{ height: 260 }} />;
  const tpl = getCaseTemplate(inst);

  const closureChecks: Array<{ item_code: string; item_label: string; done: boolean; auto: boolean; done_by?: string | null; done_at?: string | null; note?: string | null }> = inst.closure_checks || [];
  const autoChecks = closureChecks.filter((c) => c.auto);
  const manualChecks = closureChecks.filter((c) => !c.auto);
  const subtitle = [
    KIND_WORDS[inst.kind] || inst.kind,
    inst.bg_type ? BG_TYPE_WORDS[inst.bg_type] || inst.bg_type : null,
    inst.bank_name || inst.bank_short,
    inst.counterparty_name ? `for ${inst.counterparty_name}` : null,
    inst.business,
  ].filter(Boolean).join(' · ');

  return (
    <div>
      <button type="button" className="m-btn m-btn-ghost m-btn-sm" style={{ marginBottom: '0.85rem' }} onClick={() => navigate('/register')}>
        <ArrowLeft size={14} /> LC &amp; BG Register
      </button>

      {/* 1. Header line with right-aligned More menu */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', marginBottom: '1rem', flexWrap: 'wrap' }}>
        <div>
          <h1 className="page-h1 mono" style={{ fontSize: '1.65rem' }}>
            {(() => {
              const ref = String(inst.bank_ref_no || '').trim();
              if (ref && !ref.startsWith('SC-')) return ref;
              const num = String(inst.deal_no || inst.id || '').replace(/\D/g, '').padStart(4, '0').slice(-4);
              return `REQ-2027-${num}`;
            })()}
          </h1>
          <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', alignItems: 'center', marginTop: '0.35rem', fontSize: 13, color: 'var(--m-muted)' }}>
            <StatusPill status={inst.status} />
            <BankBadge code={inst.bank_short} />
            <span
              className="mono"
              style={{
                fontSize: 10.5,
                padding: '0.15rem 0.5rem',
                borderRadius: 999,
                fontWeight: 600,
                background: String(inst.source_mode || 'MOCK').toUpperCase() === 'S21' ? 'rgba(16,185,129,0.14)' : 'rgba(245,158,11,0.14)',
                color: String(inst.source_mode || 'MOCK').toUpperCase() === 'S21' ? '#065f46' : '#92400e',
              }}
            >
              {String(inst.source_mode || 'MOCK').toUpperCase() === 'S21' ? 'LIVE · S21' : String(inst.source_mode || 'MOCK').toUpperCase()}
            </span>
            <span>{subtitle}</span>
          </div>
          {/* Deploy 2 §D: Single clean decision card (no duplicate banner, no extend chip, no Draft chase letter) */}
          {inst.card && (
            <div
              className="card"
              style={{
                marginTop: '0.6rem',
                padding: '0.75rem 0.95rem',
                borderLeft: `3px solid ${inst.card.situation === 'CLOSED' ? 'var(--m-ok)' : 'var(--m-amber)'}`,
                maxWidth: 720,
              }}
            >
              <div style={{ fontSize: 13.5, fontWeight: 600 }}>{inst.card.headline}</div>
              <div className="card-sub" style={{ marginTop: 2 }}>{inst.card.why}</div>
              {Array.isArray(inst.card.options) && inst.card.options.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginTop: '0.6rem' }}>
                  {inst.card.options.slice(0, 3).map((opt: any) => (
                    <button
                      key={opt.code}
                      type="button"
                      className={`m-btn ${opt.code === 'RELEASE' || opt.code === 'WAIVE' ? 'm-btn-primary' : 'm-btn-ghost'} m-btn-sm`}
                      onClick={async () => {
                        try {
                          const res = await apiFetch(`/instruments/${id}/decide`, user.email, {
                            method: 'POST',
                            body: JSON.stringify({ option_code: opt.code, reason: `Chosen from case card: ${opt.label}` }),
                          });
                          if (res.mode === 'WAITING_APPROVAL') {
                            setApprovalPanel(res);
                            onToast(`Waiting for ${res.approver}`);
                          } else {
                            onToast(res.message || 'SELF_CONFIRMED');
                            load();
                          }
                        } catch (e: unknown) {
                          onToast(e instanceof Error ? e.message : 'Action failed');
                        }
                      }}
                    >
                      {opt.label}
                      {opt.code === 'RELEASE' && opt.frees_limit_inr
                        ? ` (frees ${formatInrShort(opt.frees_limit_inr)} + ${formatInrShort(opt.frees_margin_inr || 0)} FD)`
                        : opt.estimated_cost_inr
                          ? ` (${formatInrShort(opt.estimated_cost_inr)})`
                          : ''}
                    </button>
                  ))}
                </div>
              )}
              {inst.status !== 'CLOSED' && inst.status !== 'RELEASED' && (
                (String(inst.milestone || '').toLowerCase().includes('awaiting bank cancellation') ||
                 (Array.isArray(inst.uploaded_documents) &&
                  inst.uploaded_documents.some((d: any) => d.doc_type === 'RELEASE_LETTER' && ['MATCHED', 'VERIFIED'].includes(String(d.state || d.status || '').toUpperCase())) &&
                  inst.uploaded_documents.some((d: any) => d.doc_type === 'CANCELLATION_ADVICE' && ['MATCHED', 'VERIFIED'].includes(String(d.state || d.status || '').toUpperCase()))))
              ) && (
                <div style={{ marginTop: '0.6rem', display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="m-btn m-btn-primary m-btn-sm"
                    onClick={async () => {
                      try {
                        const res = await apiFetch(`/instruments/${id}/confirm-close`, user.email, {
                          method: 'POST',
                          body: JSON.stringify({ note: 'Closed from case card after proof documents matched' }),
                        });
                        onToast(res.message || 'Closed with verified proof');
                        load();
                      } catch (e: unknown) {
                        onToast(e instanceof Error ? e.message : 'Required proof documents not matched yet');
                      }
                    }}
                  >
                    Confirm &amp; Close (Proof Verified)
                  </button>
                  <span style={{ fontSize: 11.5, color: 'var(--m-muted)' }}>
                    Requires MATCHED release letter &amp; bank cancellation advice.
                  </span>
                </div>
              )}
              {inst.milestone && (
                <div className="card-sub" style={{ marginTop: 6, fontWeight: 500, color: String(inst.milestone).startsWith('Returned by') ? 'var(--m-rose)' : 'var(--m-accent)' }}>
                  Status update: {inst.milestone}
                </div>
              )}
            </div>
          )}
          {draftLetter && (
            <div className="card" style={{ marginTop: '0.5rem', padding: '0.65rem 0.85rem', fontSize: 12, maxWidth: 680 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.25rem' }}>
                <strong>{draftLetter.subject}</strong>
                <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => setDraftLetter(null)}>Close</button>
              </div>
              <pre style={{ whiteSpace: 'pre-wrap', margin: 0, fontFamily: 'inherit', color: 'var(--m-muted)' }}>{draftLetter.body}</pre>
            </div>
          )}
        </div>
        {isOperator && (
          <div style={{ position: 'relative' }}>
            <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => setMoreOpen((v) => !v)}>
              ⋯ More
            </button>
            {moreOpen && (
              <div
                className="card"
                style={{
                  position: 'absolute',
                  right: 0,
                  top: '110%',
                  zIndex: 40,
                  minWidth: 205,
                  padding: '0.35rem',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                  boxShadow: '0 8px 24px rgba(15,23,42,0.12)',
                }}
              >
                <button
                  type="button"
                  className="m-btn m-btn-ghost m-btn-sm"
                  style={{ justifyContent: 'flex-start' }}
                  onClick={() => {
                    setMoreOpen(false);
                    if (onAskAi && inst) {
                      onAskAi(inst);
                      return;
                    }
                    void apiFetch('/agents/explain', user.email, {
                      method: 'POST',
                      body: JSON.stringify({ instrumentId: String(inst.id), deal_no: inst.deal_no, blocker: inst.status }),
                    })
                      .then((res: any) => setAiExplain(res.explanation || res.text || 'No explanation returned.'))
                      .catch((e: any) => onToast(e?.message || 'AI explain failed'));
                  }}
                >
                  Ask AI about this case
                </button>
                <button
                  type="button"
                  className="m-btn m-btn-ghost m-btn-sm"
                  style={{ justifyContent: 'flex-start' }}
                  onClick={() => {
                    setMoreOpen(false);
                    navigate('/reconcile');
                  }}
                >
                  Open SAP vs Bank Check →
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Inline dismissible AI Explanation card (never vanishes like a toast) */}
      {aiExplain && (
        <div className="card" style={{ marginBottom: '0.9rem', borderLeft: '3px solid var(--m-accent)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
            <strong style={{ fontSize: 13 }}>AI Case Explanation</strong>
            <button type="button" className="m-btn m-btn-ghost m-btn-sm" style={{ padding: '2px 6px' }} onClick={() => setAiExplain(null)}>
              Dismiss
            </button>
          </div>
          <div style={{ fontSize: 13, lineHeight: 1.5, color: 'var(--m-ink)' }}>{aiExplain}</div>
        </div>
      )}

          {/* Deploy 2 §B5: Inline Vikram Mehta Approval Side Panel */}
          {approvalPanel && (
            <div
              className="card"
              style={{
                marginTop: '0.6rem',
                padding: '0.85rem 1rem',
                borderLeft: '3px solid var(--m-accent)',
                maxWidth: 720,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: 13.5 }}>Waiting for {approvalPanel.approver}</strong>
                <span className="m-chip m-chip-warn">Approval link ready</span>
              </div>
              <div className="card-sub" style={{ marginTop: 4 }}>
                Amount {formatInrShort(approvalPanel.amount_inr)} exceeds DoA band ({formatInrShort(approvalPanel.doa_band_inr)}) · policy: {approvalPanel.policy}
              </div>
              <input
                className="m-input"
                style={{ marginTop: 8, width: '100%' }}
                placeholder="Approver note (optional)"
                value={approvalNote}
                onChange={(e) => setApprovalNote(e.target.value)}
              />
              <div style={{ display: 'flex', gap: '0.5rem', marginTop: 8 }}>
                <button
                  type="button"
                  className="m-btn m-btn-primary m-btn-sm"
                  onClick={async () => {
                    await apiFetch(`/approvals/${approvalPanel.approval_token}/decide`, user.email, {
                      method: 'POST',
                      body: JSON.stringify({ decision: 'APPROVE', note: approvalNote || 'Approved via demo side panel' }),
                    });
                    onToast(`APPROVED_BY ${approvalPanel.approver}`);
                    setApprovalPanel(null);
                    setApprovalNote('');
                    load();
                  }}
                >
                  Approve ({approvalPanel.approver})
                </button>
                <button
                  type="button"
                  className="m-btn m-btn-ghost m-btn-sm"
                  onClick={async () => {
                    await apiFetch(`/approvals/${approvalPanel.approval_token}/decide`, user.email, {
                      method: 'POST',
                      body: JSON.stringify({ decision: 'RETURN', note: approvalNote || 'Returned for clarification' }),
                    });
                    onToast(`RETURNED_BY ${approvalPanel.approver}`);
                    setApprovalPanel(null);
                    setApprovalNote('');
                    load();
                  }}
                >
                  Return with note
                </button>
              </div>
            </div>
          )}
          {/* 2. Two-sentence story + Next step (no duplicate headline when card is shown) */}
      <div className={`card story-card ${view.tone}`}>
        <div className="story-text">
          <p><strong>{view.s1}</strong></p>
          <p style={{ color: 'var(--m-muted)', fontSize: 14.5 }}>{view.s2}</p>
        </div>
        <div className="story-next">
          <div className="story-next-lbl">Next step</div>
          {!inst.card && <div style={{ fontWeight: 600, fontSize: 14 }}>{view.nextAct}</div>}
          <div style={{ fontSize: 12, color: 'var(--m-muted)' }}>Owner: {['MAKER', 'CHECKER', 'TREASURY', 'OUR_TEAM'].includes(String(view.nextOwner || '').toUpperCase()) ? 'Treasury' : String(view.nextOwner || '').toUpperCase() === 'APPROVER' ? 'Vikram Mehta' : (view.nextOwner || 'Treasury')} · Due: {view.nextDue}</div>
          <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center', marginTop: '0.45rem' }}>
            {view.cta && (
              <button type="button" className="m-btn m-btn-primary m-btn-sm" onClick={view.cta.onClick}>
                {view.cta.label}
              </button>
            )}
            {['EXPIRING_SOON', 'OVERDUE_FOR_CLOSURE', 'READY_TO_CLOSE', 'IN_CLAIM_PERIOD'].includes(String(inst.status || '').toUpperCase()) && isOperator && (
              <button
                type="button"
                className="m-btn m-btn-soft m-btn-sm"
                disabled={Array.isArray(inst.pending_proposals) && inst.pending_proposals.length > 0}
                title={Array.isArray(inst.pending_proposals) && inst.pending_proposals.length > 0 ? 'An approval proposal is already pending for this case' : undefined}
                onClick={() => setShowCloseModal(true)}
              >
                {Array.isArray(inst.pending_proposals) && inst.pending_proposals.length > 0 ? 'Approval Pending' : 'Release / Close'}
              </button>
            )}
          </div>
          {Array.isArray(inst.pending_proposals) && inst.pending_proposals.length > 0 && (
            <div style={{ marginTop: 6, padding: '0.35rem 0.6rem', borderRadius: 6, background: 'var(--m-amber-soft, #fffbeb)', color: '#b45309', fontSize: 11.5 }}>
              <strong>Pending approval:</strong> {inst.pending_proposals[0].gate || 'Approval'} submitted by {inst.pending_proposals[0].created_by || 'user'}.
            </div>
          )}
        </div>
      </div>

      {/* 3. What's Missing (from canonical deal_state) + Template-driven UC1 / UC3 Action Card */}
      {dealState && (dealState.whats_missing?.length > 0 || tpl.showActionCard) && (
        <div className={tpl.showActionCard ? 'grid-2' : undefined} style={{ marginBottom: '1rem' }}>
          {dealState.whats_missing?.length > 0 && (
            <div className="card">
              <h4 className="card-title" style={{ marginBottom: '0.45rem' }}>What&rsquo;s missing</h4>
              <ul style={{ margin: 0, paddingLeft: '1.15rem', fontSize: 13, display: 'grid', gap: 4 }}>
                {dealState.whats_missing.map((m: string, idx: number) => (
                  <li key={idx}>{m}</li>
                ))}
              </ul>
            </div>
          )}

          {(tpl.showActionCard && tpl.actionMode === 'UC1_CLOSURE') || (Array.isArray(inst.bank_events) && inst.bank_events.some((e: any) => e.event_type === 'CANCELLATION' && e.confirmation_status === 'PENDING_CONFIRMATION')) ? (() => {
            const ownerBy = inst.uc1_workflow?.owner_confirmed_by || '';
            const sameUser = Boolean(ownerBy && ownerBy.toLowerCase() === user.email.toLowerCase());
            const bankEvents: any[] = Array.isArray(inst.bank_events) ? inst.bank_events : [];
            const uploadedDocs: any[] = Array.isArray(inst.uploaded_documents) ? inst.uploaded_documents : [];
            const cancelUploads = uploadedDocs.filter((u) => String(u.doc_type || '').toUpperCase() === 'CANCELLATION_ADVICE');
            const latestCancelUpload = cancelUploads.length > 0 ? cancelUploads[cancelUploads.length - 1] : null;
            const pendingCancelEvent = bankEvents.find(
              (e) => e.event_type === 'CANCELLATION' && e.confirmation_status === 'PENDING_CONFIRMATION',
            );
            const confirmedCancelEvent = bankEvents.find(
              (e) => e.event_type === 'CANCELLATION' && e.confirmation_status === 'CONFIRMED',
            );
            const hasCancelAdvice = (inst.docs || []).includes('CANCELLATION_ADVICE') || Boolean(confirmedCancelEvent) || Boolean(inst.indemnity_approved);
            const isApprover = ['APPROVER', 'TREASURY_HEAD', 'CFO', 'ADMIN'].includes(user.role);
            const sameCancelRecorder = Boolean(
              pendingCancelEvent?.recorded_by &&
              pendingCancelEvent.recorded_by.toLowerCase() === user.email.toLowerCase(),
            );
            const matchedUpload = pendingCancelEvent
              ? uploadedDocs.find(
                  (u) =>
                    String(u.id) === String(pendingCancelEvent.document_id || pendingCancelEvent.doc_ref) ||
                    String(u.file_name || '') === String(pendingCancelEvent.doc_ref || ''),
                ) || latestCancelUpload
              : latestCancelUpload;
            return (
              <div className="card">
                <h4 className="card-title" style={{ marginBottom: '0.45rem' }}>Release &amp; Closure Sign-Off</h4>
                <div style={{ fontSize: 12.5, color: 'var(--m-muted)', marginBottom: '0.6rem', lineHeight: 1.55 }}>
                  1. Proof:{' '}
                  {hasCancelAdvice
                    ? 'Cancellation advice confirmed on file ✓'
                    : pendingCancelEvent
                      ? 'Cancellation advice awaiting confirmation'
                      : latestCancelUpload
                        ? 'File uploaded — record cancellation event'
                        : 'Bank cancellation advice missing'}
                  <br />
                  2. Step 1 (Treasury): {ownerBy ? `Confirmed by ${ownerBy} ✓` : 'Pending confirmation'}
                  <br />
                  3. Step 2 (Vikram Mehta): {inst.uc1_workflow?.treasury_approved_by ? `Closed by ${inst.uc1_workflow.treasury_approved_by} ✓` : 'Pending approval (R11)'}
                </div>

                {pendingCancelEvent && (
                  <div
                    style={{
                      padding: '0.7rem 0.85rem',
                      marginBottom: '0.75rem',
                      borderRadius: 8,
                      border: '1px solid var(--m-amber, #f59e0b)',
                      background: 'var(--m-amber-soft, #fffbeb)',
                      fontSize: 12.5,
                    }}
                  >
                    <div style={{ fontWeight: 600, marginBottom: 4 }}>
                      Cancellation advice awaiting second-user confirmation
                    </div>
                    <div className="mono" style={{ fontSize: 11.5, color: 'var(--m-muted)', wordBreak: 'break-all' }}>
                      File: {matchedUpload?.file_name || pendingCancelEvent.doc_ref}
                      {pendingCancelEvent.event_date ? ` · Event date: ${pendingCancelEvent.event_date}` : ''}
                      {pendingCancelEvent.recorded_by ? ` · Recorded by: ${pendingCancelEvent.recorded_by}` : ''}
                    </div>
                    {matchedUpload?.extraction_status && (
                      <div style={{ fontSize: 11.5, marginTop: 4, color: 'var(--m-muted)' }}>
                        Check: <strong>{matchedUpload.extraction_status}</strong>
                        {matchedUpload.extracted_ref ? ` · Ref: ${matchedUpload.extracted_ref}` : ''}
                        {matchedUpload.doc_date ? ` · Date: ${matchedUpload.doc_date}` : ''}
                      </div>
                    )}
                    {isApprover && !sameCancelRecorder ? (
                      <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="m-btn m-btn-primary m-btn-sm"
                          onClick={() =>
                            apiFetch(`/instruments/${id}/bank-event`, user.email, {
                              method: 'POST',
                              body: JSON.stringify({
                                event_type: 'CANCELLATION',
                                confirm: true,
                                document_id: String(pendingCancelEvent.document_id || pendingCancelEvent.doc_ref || 'confirm'),
                              }),
                            })
                              .then(() => {
                                onToast('Cancellation advice confirmed. Case is now Ready to close.');
                                load();
                              })
                              .catch((e) => onToast(e.message))
                          }
                        >
                          Confirm Cancellation Advice
                        </button>
                        <button
                          type="button"
                          className="m-btn m-btn-soft m-btn-sm"
                          onClick={() => {
                            const reason = window.prompt('Reason for rejecting this cancellation advice:');
                            if (!reason || !reason.trim()) return;
                            apiFetch(`/instruments/${id}/bank-event`, user.email, {
                              method: 'POST',
                              body: JSON.stringify({
                                event_type: 'CANCELLATION',
                                reject: true,
                                document_id: String(pendingCancelEvent.document_id || pendingCancelEvent.doc_ref || 'reject'),
                                note: reason.trim(),
                              }),
                            })
                              .then(() => {
                                onToast('Cancellation advice rejected. Maker needs to re-upload.');
                                load();
                              })
                              .catch((e) => onToast(e.message));
                          }}
                        >
                          Reject
                        </button>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 6 }}>
                        <span style={{ fontSize: 11.5, color: 'var(--m-muted)' }}>
                          {sameCancelRecorder
                            ? 'You recorded this event — a different APPROVER must confirm or reject it.'
                            : 'Waiting for an APPROVER to confirm or reject this cancellation advice.'}
                        </span>
                        {sameCancelRecorder && (
                          <button
                            type="button"
                            className="m-btn m-btn-soft m-btn-sm"
                            onClick={() =>
                              apiFetch(`/instruments/${id}/bank-event`, user.email, {
                                method: 'POST',
                                body: JSON.stringify({
                                  event_type: 'CANCELLATION',
                                  withdraw: true,
                                  document_id: String(pendingCancelEvent.document_id || pendingCancelEvent.doc_ref || 'withdraw'),
                                }),
                              })
                                .then(() => {
                                  onToast('Pending event withdrawn. MAKER can now record it.');
                                  load();
                                })
                                .catch((e) => onToast(e.message))
                            }
                          >
                            Withdraw event
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  {!hasCancelAdvice && !latestCancelUpload && user.role === 'MAKER' && (
                    <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={() => setUploadDocType('CANCELLATION_ADVICE')}>
                      Upload Cancellation Advice
                    </button>
                  )}
                  {!hasCancelAdvice && latestCancelUpload && !pendingCancelEvent && user.role === 'MAKER' && (
                    <button
                      type="button"
                      className="m-btn m-btn-primary m-btn-sm"
                      onClick={() =>
                        apiFetch(`/instruments/${id}/bank-event`, user.email, {
                          method: 'POST',
                          body: JSON.stringify({
                            event_type: 'CANCELLATION',
                            document_id: String(latestCancelUpload.id || latestCancelUpload.file_name),
                            event_date: view.asOf || undefined,
                          }),
                        })
                          .then(() => {
                            onToast('Cancellation event recorded. Waiting for a different APPROVER to confirm.');
                            load();
                          })
                          .catch((e) => onToast(e.message))
                      }
                    >
                      Record Cancellation Event
                    </button>
                  )}
                  {!hasCancelAdvice && latestCancelUpload && !pendingCancelEvent && isApprover && (
                    <span style={{ fontSize: 11.5, color: 'var(--m-muted)' }}>
                      Waiting for Treasury to click &ldquo;Record Cancellation Event&rdquo; (so you can confirm it).
                    </span>
                  )}
                  {user.role === 'MAKER' && !ownerBy && (
                    <button
                      type="button"
                      className="m-btn m-btn-soft m-btn-sm"
                      onClick={() => apiFetch(`/instruments/${id}/uc1-signoff`, user.email, { method: 'POST', body: JSON.stringify({ step: 'OWNER_CONFIRM' }) }).then(() => { onToast('Step 1 confirmation saved. Different APPROVER required for Step 2.'); load(); }).catch((e) => onToast(e.message))}
                    >
                      Step 1: Confirm Complete (Treasury)
                    </button>
                  )}
                  {isApprover && (
                    <button
                      type="button"
                      className="m-btn m-btn-primary m-btn-sm"
                      disabled={!ownerBy || sameUser || !hasCancelAdvice}
                      title={!ownerBy ? 'Complete Step 1 first' : sameUser ? 'Different APPROVER user required (maker ≠ checker)' : !hasCancelAdvice ? 'Confirm Cancellation Advice first (R11)' : undefined}
                      onClick={() => apiFetch(`/instruments/${id}/uc1-signoff`, user.email, { method: 'POST', body: JSON.stringify({ step: 'TREASURY_CLOSE' }) }).then(() => { onToast('BG closed with Approver sign-off.'); load(); }).catch((e) => onToast(e.message))}
                    >
                      Step 2: Approve Closure (R11)
                    </button>
                  )}
                  {sameUser && (
                    <span style={{ fontSize: 11.5, color: 'var(--m-rose)' }}>
                      You completed Step 1 — Vikram Mehta must approve Step 2.
                    </span>
                  )}
                  {user.role === 'VIEWER' && (
                    <span style={{ fontSize: 12, color: 'var(--m-muted)' }}>
                      Step 1 requires Treasury; Step 2 requires Vikram Mehta.
                    </span>
                  )}
                </div>
              </div>
            );
          })() : tpl.showActionCard && tpl.actionMode === 'UC3_VERIFY' ? (
            <div className="card">
              <h4 className="card-title" style={{ marginBottom: '0.45rem' }}>UC3 Bank Verification (SFMS / IFSC)</h4>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                <input className="m-input mono" style={{ flex: 1, minWidth: 120 }} placeholder="SFMS ref" value={sfmsRef} onChange={(e) => setSfmsRef(e.target.value)} />
                <input className="m-input mono" style={{ width: 120 }} placeholder="IFSC code" value={ifscCode} onChange={(e) => setIfscCode(e.target.value)} />
                <select className="m-input" style={{ width: 125 }} value={verifyStatus} onChange={(e) => setVerifyStatus(e.target.value as any)}>
                  <option value="CONFIRMED">Confirmed</option>
                  <option value="PENDING">Pending</option>
                  <option value="DENIED">Denied (Fake)</option>
                </select>
              </div>
              <button
                type="button"
                className="m-btn m-btn-primary m-btn-sm"
                onClick={() => apiFetch(`/instruments/${id}/verify-bank`, user.email, { method: 'POST', body: JSON.stringify({ sfms_ref: sfmsRef, ifsc_code: ifscCode, confirmation_status: verifyStatus }) }).then((r) => { onToast(r.advance_blocked ? 'Saved — PO advance still blocked.' : 'Verified — bank confirmation saved.'); load(); }).catch((e) => onToast(e.message))}
              >
                Save Bank Verification
              </button>
            </div>
          ) : null}
        </div>
      )}

      {/* C6: Money Freed summary card for CLOSED deals */}
      {inst.status === 'CLOSED' && (
        <div
          className="card"
          style={{
            marginBottom: '1rem',
            background: 'var(--m-emerald-soft)',
            borderColor: 'rgba(4,120,87,0.2)',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: '0.85rem',
          }}
        >
          <div>
            <div className="fk" style={{ color: '#047857' }}>Limit Released</div>
            <div className="fv" style={{ color: '#065f46' }}>{view.amtShort}</div>
            <div className="fh" style={{ color: '#047857' }}>{formatInrExact(inst.amount_inr)}</div>
          </div>
          <div>
            <div className="fk" style={{ color: '#047857' }}>Margin FD to Break</div>
            <div className="fv" style={{ color: '#065f46' }}>{view.marginShort}</div>
            <div className="fh" style={{ color: '#047857' }}>{inst.margin_fd_no ? `FD ${inst.margin_fd_no}` : 'Check bank FD receipt'}</div>
          </div>
          <div>
            <div className="fk" style={{ color: '#047857' }}>Commission Stops From</div>
            <div className="fv" style={{ color: '#065f46' }}>{formatDate(inst.cancellation_date || inst.release_date || inst.end_date)}</div>
            <div className="fh" style={{ color: '#047857' }}>Zero ongoing fee accrual</div>
          </div>
        </div>
      )}

      {/* 3. Five type-specific key facts */}
      <div className="facts-5">
        <div className="fact-box"><div className="fk">Amount</div><div className="fv">{view.amtShort}</div><div className="fh">{inst.currency || 'INR'}</div></div>
        {view.isBg ? (
          <>
            <div className="fact-box"><div className="fk">Valid until</div><div className="fv">{formatDate(inst.end_date)}</div><div className="fh">{view.dEnd >= 0 ? `${view.dEnd} days left` : `${Math.abs(view.dEnd)} days ago`}</div></div>
            <div className={`fact-box ${view.dClaim !== null && view.dClaim < 0 ? 'bad' : ''}`}><div className="fk">Claim until</div><div className="fv">{formatDate(inst.claim_expiry_date)}</div><div className="fh">{view.dClaim === null ? 'missing' : view.dClaim >= 0 ? `${view.dClaim} days left` : `ended ${Math.abs(view.dClaim)} days ago`}</div></div>
            <div className="fact-box"><div className="fk">Margin held</div><div className="fv">{view.marginShort}</div><div className="fh">{inst.margin_fd_no ? `FD ${inst.margin_fd_no}` : 'at bank'}</div></div>
            <div className={`fact-box ${view.wastedInr > 0 ? 'bad' : ''}`}><div className="fk">{view.wastedInr > 0 ? 'Commission wasted' : 'Commission paid'}</div><div className="fv">{formatInrShort(view.wastedInr > 0 ? view.wastedInr : view.commPaid)}</div><div className="fh">{view.wastedInr > 0 ? 'since claim end, incl. GST' : 'incl. GST'}</div></div>
          </>
        ) : (
          <>
            <div className="fact-box"><div className="fk">Issued</div><div className="fv">{formatDate(inst.start_date)}</div><div className="fh">opening date</div></div>
            <div className={`fact-box ${view.dMat !== null && view.dMat <= 30 ? 'warn' : ''}`}><div className="fk">Payment due</div><div className="fv">{formatDate(inst.maturity_date)}</div><div className="fh">{view.dMat !== null ? `${view.dMat} days` : 'on sight'}</div></div>
            <div className="fact-box"><div className="fk">LC expiry</div><div className="fv">{formatDate(inst.end_date)}</div><div className="fh">{view.dEnd >= 0 ? `${view.dEnd} days left` : 'expired'}</div></div>
            <div className="fact-box"><div className="fk">Margin held</div><div className="fv">{view.marginShort}</div><div className="fh">{inst.margin_pct ? `${Math.round(inst.margin_pct * 100)}%` : '—'}</div></div>
          </>
        )}
      </div>

      {/* 4. Journey — 6 plain stages, only current open (redundant Dates bar removed) */}
      <div className="card" style={{ marginBottom: '1rem' }}>
        <h3 className="card-title" style={{ marginBottom: '0.85rem' }}>Journey</h3>
        <div className="plain-stages">
          {view.stages.map((st) => (
            <div key={st.n} className={`pstage ${st.cls}`}>
              <div className="pn">{st.n}</div>
              <div className="pt">{st.t} {st.cls === 'done' ? '✓' : ''}</div>
              <div className="pd">{st.d}</div>
            </div>
          ))}
        </div>
      </div>

      {/* 5. Clean Tabbed Case Workspace: Now · Documents · Details · History */}
      <div className="ops-divider">Case Workspace · {tpl.label}</div>
      <div className="subtabs">
        {(() => {
          return ([
            ['overview', 'Now'],
            ['docs', `Documents (${(inst.docs || []).length}/${(inst.flow?.required_documents || []).length})`],
            ['checks', `Details`],
            ['history', `History (${(inst.history || []).length})`],
          ] as const).map(([k, lbl]) => (
            <button key={k} type="button" className={`subtab ${tab === k ? 'active' : ''}`} onClick={() => setTab(k)}>{lbl}</button>
          ));
        })()}
      </div>

      {tab === 'overview' && (
        <div className="grid-2">
          <div className="card">
            <h3 className="card-title" style={{ marginBottom: '0.75rem' }}>Money &amp; Exposure</h3>
            <table className="m-table">
              <tbody>
                <tr><td>Margin held (FD)</td><td className="num mono">{formatInrExact(inst.required_margin_inr)}</td></tr>
                <tr><td>Commission + GST paid so far</td><td className="num mono">{formatInrExact(view.commPaid)}</td></tr>
                {view.isBg && <tr><td>Commission since claim ended (wasted)</td><td className="num mono" style={{ color: view.wastedInr > 0 ? 'var(--m-rose)' : 'inherit' }}>{formatInrExact(view.wastedInr)}</td></tr>}
                {!view.isBg && inst.currency && inst.currency !== 'INR' && (
                  <>
                    <tr><td>Original currency</td><td className="num mono">{inst.currency} {Number(inst.amount || 0).toLocaleString('en-IN')}</td></tr>
                    <tr><td>Charge bearer (MT700 71D)</td><td className="num mono" style={{ color: inst.charges_bearer ? 'inherit' : 'var(--m-muted)' }}>{inst.charges_bearer || 'Not captured'}</td></tr>
                    <tr><td>Payment FX rate</td><td className="num mono" style={{ color: inst.fx_rate ? 'inherit' : 'var(--m-muted)' }}>{inst.fx_rate ? `₹${inst.fx_rate} / ${inst.currency}` : 'Pending settlement'}</td></tr>
                  </>
                )}
                {!view.isReceivedBg && (
                  <tr><td><strong>Freed when closed</strong></td><td className="num" style={{ color: 'var(--m-emerald)', fontWeight: 600 }}>{view.marginShort} margin + {view.amtShort} limit</td></tr>
                )}
                {view.isReceivedBg && (
                  <tr><td><strong>Exposure note</strong></td><td className="num" style={{ color: 'var(--m-muted)' }}>Received BG — no company limit blocked</td></tr>
                )}
              </tbody>
            </table>
          </div>

          {!view.isBg && (
            <div className="card">
              <h3 className="card-title" style={{ marginBottom: '0.6rem' }}>LC Terms (MT700)</h3>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '0.65rem', fontSize: 12.5 }}>
                <div>
                  <div className="card-sub">Expiry (31D)</div>
                  <div className="mono">{formatDate(inst.end_date)}</div>
                </div>
                <div>
                  <div className="card-sub">Tolerance (39A)</div>
                  <div className="mono">{inst.tolerance_pct != null ? `±${Number(inst.tolerance_pct)}%` : '0%'}</div>
                </div>
                <div>
                  <div className="card-sub">Tenor (42C)</div>
                  <div className="mono">{inst.usance_days ? `${inst.usance_days}d Usance` : 'Sight'}</div>
                </div>
                <div>
                  <div className="card-sub">Latest Ship (44C)</div>
                  <div className="mono">{formatDate(inst.latest_shipment_date)}</div>
                </div>
                <div>
                  <div className="card-sub">Presentation (48)</div>
                  <div className="mono">{inst.presentation_days ? `${inst.presentation_days} days` : '21 days'}</div>
                </div>
                {inst.incoterm && (
                  <div>
                    <div className="card-sub">Incoterm</div>
                    <div className="mono">{inst.incoterm}</div>
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="card">
            <h3 className="card-title" style={{ marginBottom: '0.75rem' }}>SAP vs Bank</h3>
            <table className="m-table">
              <thead><tr><th /><th>SAP TRM</th><th>FI books</th><th>Bank</th></tr></thead>
              <tbody>
                <tr>
                  <td>Amount</td>
                  <td className="mono">{view.amtShort}</td>
                  <td className="mono">{view.amtShort}</td>
                  <td className="mono">
                    {(() => {
                      const tb = (inst.breaks || []).find((b: any) => b.break_type === 'TERMS_DIFFER');
                      if (!tb) return <span style={{ color: 'var(--m-subtle)' }}>No bank data</span>;
                      const detail = tb.diff_inr ? `Δ ${formatInrShort(Number(tb.diff_inr))}` : (tb.explanation || tb.source || 'Mismatch logged');
                      return (
                        <span style={{ color: 'var(--m-rose)', fontWeight: 600 }} title={String(tb.explanation || tb.source || '')}>
                          Terms differ ({detail}) ✗
                        </span>
                      );
                    })()}
                  </td>
                </tr>
                <tr>
                  <td>Status</td>
                  <td>{inst.status === 'CLOSED' ? 'Closed' : 'Open'}</td>
                  <td>{inst.status === 'CLOSED' ? 'Closed' : 'Open'}</td>
                  <td>
                    {(inst.breaks || []).some((b: any) => b.break_type === 'SAP_NOT_BANK')
                      ? <span style={{ color: 'var(--m-rose)', fontWeight: 600 }}>Cancelled ✗</span>
                      : <span style={{ color: 'var(--m-subtle)' }}>No bank data</span>}
                  </td>
                </tr>
                <tr>
                  <td>{view.isBg ? 'Claim until' : 'Expiry'}</td>
                  <td className="mono">{formatDate(view.isBg ? inst.claim_expiry_date : inst.end_date)}</td>
                  <td>—</td>
                  <td className="mono" style={{ color: 'var(--m-subtle)' }}>No bank data</td>
                </tr>
                <tr>
                  <td>Charges</td>
                  <td className="mono">{formatInrShort(view.commPaid)}</td>
                  <td className="mono">{formatInrShort(view.commPaid)}</td>
                  <td>
                    {(inst.breaks || []).some((b: any) => b.break_type === 'COMMISSION_OVER')
                      ? <span style={{ color: 'var(--m-rose)', fontWeight: 600 }}>Diff ✗</span>
                      : <span style={{ color: 'var(--m-subtle)' }}>No bank data</span>}
                  </td>
                </tr>
              </tbody>
            </table>
            <div style={{ fontSize: 11.5, color: 'var(--m-muted)', marginTop: '0.6rem' }}>
              <button
                type="button"
                className="m-btn m-btn-ghost m-btn-sm"
                style={{ padding: 0, fontSize: 11.5, color: 'var(--m-accent)' }}
                onClick={() => navigate('/reconcile')}
              >
                {tpl.bankMissingHint} →
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Secondary operational workspace tabs */}

      {true && (
        <>

          {tab === 'docs' && (
            <div style={{ display: 'grid', gap: '1rem' }}>
              <div className="card">
                {(inst.flow?.required_documents || []).length === 0 ? <p className="card-sub">No required documents listed.</p> : (inst.flow?.required_documents || []).map((doc: any) => {
                  const docsList: string[] = Array.isArray(inst.docs) ? inst.docs : [];
                  const uploadedList: any[] = Array.isArray(inst.uploaded_documents) ? inst.uploaded_documents : [];
                  const matchingUploads = uploadedList.filter((u) => String(u.doc_type || '').toUpperCase() === String(doc.doc_type || '').toUpperCase());
                  const latestUpload = matchingUploads.length > 0 ? matchingUploads[matchingUploads.length - 1] : null;
                  const isPresent = docsList.includes(doc.doc_type) || doc.state === 'RECEIVED' || doc.state === 'VERIFIED';
                  const extStatus = String(latestUpload?.extraction_status || '').toUpperCase();
                  const needsReview = !isPresent && (extStatus === 'NEEDS_REVIEW' || extStatus === 'MISMATCH' || extStatus === 'UNREADABLE');
                  const awaitingConfirm = !isPresent && !needsReview && String(doc.doc_type || '').toUpperCase() === 'CANCELLATION_ADVICE' && Boolean(latestUpload);
                  const displayState = isPresent
                    ? (doc.state === 'VERIFIED' ? 'VERIFIED' : extStatus === 'MISMATCH' ? 'MISMATCH' : extStatus === 'NEEDS_REVIEW' ? 'NEEDS REVIEW' : extStatus === 'MATCHED' ? 'MATCHED' : 'RECEIVED')
                    : needsReview
                      ? (extStatus === 'MISMATCH' ? 'MISMATCH' : extStatus === 'UNREADABLE' ? 'UNREADABLE' : 'NEEDS REVIEW')
                      : awaitingConfirm
                        ? 'AWAITING CONFIRMATION'
                        : (doc.state === 'REQUIRED' && !tpl.showClosureDocsAsRequired && isClosureDocType(doc.doc_type) ? 'AT CLOSURE' : doc.state);
                  const pillBg = displayState === 'VERIFIED' || displayState === 'RECEIVED' || displayState === 'MATCHED'
                    ? 'var(--m-emerald-soft)'
                    : displayState === 'NEEDS REVIEW' || displayState === 'MISMATCH'
                      ? 'var(--m-rose-soft)'
                      : displayState === 'AWAITING CONFIRMATION' || displayState === 'UNREADABLE'
                        ? 'var(--m-amber-soft, #fffbeb)'
                        : 'var(--m-surface-muted)';
                  const pillColor = displayState === 'VERIFIED' || displayState === 'RECEIVED' || displayState === 'MATCHED'
                    ? '#047857'
                    : displayState === 'NEEDS REVIEW' || displayState === 'MISMATCH'
                      ? 'var(--m-rose)'
                      : displayState === 'AWAITING CONFIRMATION' || displayState === 'UNREADABLE'
                        ? '#b45309'
                        : 'var(--m-muted)';
                  const issues: string[] = Array.isArray(latestUpload?.extraction_issues) ? latestUpload.extraction_issues : [];
                  const valChecks: Array<{ field: string; expected: string; extracted: string; status: string; rule: string; reason: string }> =
                    Array.isArray(latestUpload?.validation_checks) ? latestUpload.validation_checks : [];
                  return (
                    <div key={doc.doc_type} style={{ padding: '0.7rem 0', borderBottom: '1px solid var(--m-border)', fontSize: 13 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 500 }}>
                            {doc.label}
                            {latestUpload?.ocr_provider && (
                              <span className="pill" style={{ marginLeft: 6, fontSize: 9.5, background: 'var(--m-surface-muted)', color: 'var(--m-muted)' }}>
                                OCR: {latestUpload.ocr_provider}
                              </span>
                            )}
                          </div>
                          {latestUpload && (
                            <div className="mono" style={{ fontSize: 11, color: 'var(--m-muted)', marginTop: 2, wordBreak: 'break-all' }}>
                              {latestUpload.file_name} · {latestUpload.doc_date || ''}
                            </div>
                          )}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                          <span className="pill" style={{ background: pillBg, color: pillColor, fontSize: 10.5 }}>{displayState}</span>
                          {latestUpload && (
                            <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => setViewDoc({ doc, upload: latestUpload, state: displayState, checks: valChecks, issues })}>
                              View
                            </button>
                          )}
                          {!tpl.readOnly && (
                            <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={() => setUploadDocType(doc.doc_type)}>
                              {latestUpload ? 'Re-upload' : 'Upload'}
                            </button>
                          )}
                        </div>
                      </div>
                      {valChecks.length > 0 && (
                        <div style={{ marginTop: 6, overflowX: 'auto' }}>
                          <table className="m-table" style={{ fontSize: 11.5, background: 'var(--m-surface-muted)', borderRadius: 6 }}>
                            <thead>
                              <tr><th>Field</th><th>Extracted</th><th>Expected</th><th>Rule</th><th>Check</th></tr>
                            </thead>
                            <tbody>
                              {valChecks.map((vc, idx) => (
                                <tr key={idx}>
                                  <td style={{ fontWeight: 500 }}>{vc.field}</td>
                                  <td className="mono">{vc.extracted}</td>
                                  <td className="mono" style={{ color: 'var(--m-muted)' }}>{vc.expected}</td>
                                  <td style={{ color: 'var(--m-muted)' }}>{vc.rule}</td>
                                  <td>
                                    <span className="pill" style={{
                                      fontSize: 9.5,
                                      background: vc.status === 'PASS' ? 'var(--m-emerald-soft)' : vc.status === 'FAIL' ? 'var(--m-rose-soft)' : 'var(--m-amber-soft, #fffbeb)',
                                      color: vc.status === 'PASS' ? '#047857' : vc.status === 'FAIL' ? 'var(--m-rose)' : '#b45309',
                                    }}>
                                      {vc.status}
                                    </span>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                      {issues.length > 0 && (
                        <div style={{ marginTop: 6, padding: '0.45rem 0.7rem', borderRadius: 8, background: 'var(--m-rose-soft)', color: 'var(--m-rose)', fontSize: 11.5 }}>
                          <strong>{needsReview ? 'Held for review — not accepted as proof yet:' : 'Validation notes:'}</strong>
                          <ul style={{ margin: '4px 0 0 0', paddingLeft: '1.1rem' }}>
                            {issues.map((iss, idx) => <li key={idx}>{iss}</li>)}
                          </ul>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {tab === 'checks' && (() => {
            const isLocked = ['ACTIVE', 'EXPIRING_SOON', 'REQUESTED', 'IN_APPROVAL'].includes(String(inst.status || '').toUpperCase());
            const postCodes = new Set(['BG_5', 'BG_6', 'BG_7', 'BG_8', 'BG_9']);
            const allChecks = [...autoChecks, ...manualChecks];
            const preChecks = allChecks.filter((c) => !postCodes.has(String(c.item_code || '').toUpperCase()));
            const postChecks = allChecks.filter((c) => postCodes.has(String(c.item_code || '').toUpperCase()));
            const preDone = preChecks.filter((c) => c.done).length;
            return (
              <div style={{ display: 'grid', gap: '0.9rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  {isLocked ? (
                    <div className="card" style={{ flex: 1, padding: '0.65rem 0.9rem', fontSize: 12.5, color: 'var(--m-muted)', background: 'var(--m-surface-muted)' }}>
                      {view.isBg ? 'BG' : 'LC'} is still live ({formatDate(inst.end_date)}). Manual closure actions unlock once you click <strong>Release / Close</strong>.
                    </div>
                  ) : (
                    <span style={{ fontSize: 12, color: 'var(--m-subtle)' }}>
                      Pre-closure ready: <strong>{preDone}/{preChecks.length}</strong> · {lastSyncedAt ? `Last synced: ${lastSyncedAt}` : 'Click Sync checks to refresh.'}
                    </span>
                  )}
                  {isOperator && (
                    <button
                      type="button"
                      className="m-btn m-btn-soft m-btn-sm"
                      disabled={syncBusy}
                      onClick={async () => {
                        setSyncBusy(true);
                        try {
                          await apiFetch(`/instruments/${id}/rederive`, user.email, { method: 'POST', body: JSON.stringify({}) });
                          setLastSyncedAt(new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
                          onToast('Checks synced & status updated.');
                          load();
                        } catch (e: unknown) {
                          onToast(e instanceof Error ? e.message : 'Sync failed');
                        } finally {
                          setSyncBusy(false);
                        }
                      }}
                    >
                      {syncBusy ? 'Syncing…' : '↻ Sync checks'}
                    </button>
                  )}
                </div>

                <div className="grid-2">
                  {/* Pre-Closure Required Checks */}
                  <div className="card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem' }}>
                      <h4 className="card-title" style={{ margin: 0 }}>Pre-Closure Checks ({preDone}/{preChecks.length})</h4>
                      <span style={{ fontSize: 11, color: 'var(--m-muted)' }}>Required before closing</span>
                    </div>
                    {preChecks.map((c) => {
                      const code = String(c.item_code || '').toUpperCase();
                      const claimHint = code === 'BG_4' && !c.done && inst.claim_expiry_date
                        ? `Claim live until ${formatDate(inst.claim_expiry_date)}${view.dClaim !== null ? ` (${view.dClaim}d left)` : ''}`
                        : null;
                      return (
                        <div key={c.item_code} style={{ padding: '0.55rem 0', borderBottom: '1px solid var(--m-border)', fontSize: 13 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                            <span>{c.item_label}</span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                              <span className="pill" style={{ background: c.done ? 'var(--m-emerald-soft)' : 'var(--m-surface-muted)', color: c.done ? '#047857' : 'var(--m-muted)', fontSize: 10 }}>
                                {c.done ? (c.auto ? 'VERIFIED' : 'CLEARED') : 'PENDING'}
                              </span>
                              {!c.auto && isOperator && (
                                <button
                                  type="button"
                                  className={`m-btn m-btn-sm ${c.done ? 'm-btn-ghost' : 'm-btn-soft'}`}
                                  style={{ whiteSpace: 'nowrap' }}
                                  disabled={isLocked}
                                  title={isLocked ? 'Unlock by clicking Release / Close first' : undefined}
                                  onClick={async () => {
                                    if (!c.done) {
                                      setClearCheckNote('');
                                      setClearCheckTarget({ item_code: c.item_code, item_label: c.item_label });
                                      return;
                                    }
                                    try {
                                      await apiFetch(`/instruments/${id}/closure-checks/${c.item_code}`, user.email, {
                                        method: 'POST',
                                        body: JSON.stringify({ done: false, note: 'Re-opened by reviewer' }),
                                      });
                                      onToast(`${c.item_code} re-opened.`);
                                      load();
                                    } catch (e: unknown) {
                                      onToast(e instanceof Error ? e.message : `Failed to update ${c.item_code}`);
                                    }
                                  }}
                                >
                                  {c.done ? 'Re-open' : 'Clear Check'}
                                </button>
                              )}
                              {c.auto && !c.done && ['APPROVER', 'CFO', 'TREASURY_HEAD', 'ADMIN'].includes(user.role) && (
                                <button
                                  type="button"
                                  className="m-btn m-btn-sm m-btn-soft"
                                  style={{ whiteSpace: 'nowrap' }}
                                  onClick={async () => {
                                    const reason = window.prompt(`Approver Override for ${c.item_code} (${c.item_label})\nEnter mandatory reason (>= 10 characters):`);
                                    if (!reason || reason.trim().length < 10) {
                                      onToast('Override cancelled — reason must be at least 10 characters.');
                                      return;
                                    }
                                    try {
                                      const firstDoc = (inst.uploaded_documents || [])[0];
                                      await apiFetch(`/instruments/${id}/closure-checks/${c.item_code}`, user.email, {
                                        method: 'POST',
                                        body: JSON.stringify({
                                          done: true,
                                          note: reason.trim(),
                                          document_id: firstDoc?.id ? String(firstDoc.id) : undefined,
                                        }),
                                      });
                                      onToast(`${c.item_code} overridden by ${user.name}.`);
                                      load();
                                    } catch (e: unknown) {
                                      onToast(e instanceof Error ? e.message : `Override failed for ${c.item_code}`);
                                    }
                                  }}
                                >
                                  Override
                                </button>
                              )}
                            </div>
                          </div>
                          {claimHint && <div style={{ fontSize: 11, color: '#b45309', marginTop: 3 }}>{claimHint}</div>}
                          {c.done && (c.done_by || c.note) && (
                            <div style={{ fontSize: 11, color: 'var(--m-muted)', marginTop: 3 }}>
                              {c.done_by ? `By ${c.done_by}` : ''}{c.done_at ? ` · ${new Date(c.done_at).toLocaleDateString('en-IN')}` : ''}{c.note ? ` · "${c.note}"` : ''}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Post-Closure SAP / Bank Verification Checks */}
                  <div className="card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem' }}>
                      <h4 className="card-title" style={{ margin: 0 }}>Post-Closure (SAP / Bank)</h4>
                      <span style={{ fontSize: 11, color: 'var(--m-muted)' }}>Checked after closure</span>
                    </div>
                    {postChecks.length === 0 ? (
                      <div style={{ fontSize: 12.5, color: 'var(--m-muted)' }}>No post-closure items for this instrument.</div>
                    ) : postChecks.map((c) => (
                      <div key={c.item_code} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.5rem 0', borderBottom: '1px solid var(--m-border)', fontSize: 13 }}>
                        <span style={{ color: c.done ? 'inherit' : 'var(--m-muted)' }}>{c.item_label}</span>
                        <span className="pill" style={{ background: c.done ? 'var(--m-emerald-soft)' : 'var(--m-surface-muted)', color: c.done ? '#047857' : 'var(--m-muted)', fontSize: 10 }}>
                          {c.done ? 'VERIFIED' : 'POST-CLOSE'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            );
          })()}
          {tab === 'history' && (
            <div style={{ display: 'grid', gap: '1rem' }}>
              <div className="card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem', gap: 8 }}>
                  <h4 className="card-title" style={{ margin: 0 }}>Timeline</h4>
                  {isOperator && (
                    <button
                      type="button"
                      className="m-btn m-btn-ghost m-btn-sm"
                      onClick={() => setShowRecordEvent((v) => !v)}
                    >
                      {showRecordEvent ? 'Hide event form' : '+ Record bank event'}
                    </button>
                  )}
                </div>
                {isOperator && showRecordEvent && (
                  <div style={{ marginBottom: '1rem' }}>
                    <CaseActionsPanel minimal inst={inst} user={user} asOf={view.asOf} onGoDocs={() => setTab('docs')} onReload={load} onToast={onToast} />
                  </div>
                )}
                {(inst.history || []).length === 0 ? <p className="card-sub">No portal edits recorded yet.</p> : inst.history.map((h: any) => (
                  <div key={h.id} style={{ padding: '0.65rem 0', borderBottom: '1px solid var(--m-border)', fontSize: 12.5 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                      <CheckmarkFilled size={13} color="#10b981" /> {String(h.event_type || '').replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase())}
                    </div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--m-subtle)' }}>
                      {h.occurred_at ? new Date(h.occurred_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'} · {h.actor_id}
                    </div>
                  </div>
                ))}
              </div>

              {isOperator && (
                <details className="card">
                  <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 13.5, userSelect: 'none' }}>
                    SAP &amp; Technical Details
                  </summary>
                  <div className="grid-2" style={{ marginTop: '0.9rem' }}>
                    <details>
                      <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 13, marginBottom: '0.6rem', userSelect: 'none' }}>
                        Edit references (Bank ref / Margin FD)
                      </summary>
                      {view.isBg && (
                        <div className="m-field"><label className="m-label">Claim expiry date</label><input type="date" className="m-input mono" value={claimEdit} onChange={(e) => setClaimEdit(e.target.value)} /></div>
                      )}
                      <div className="m-field"><label className="m-label">Bank reference no</label><input className="m-input mono" value={bankRefEdit} onChange={(e) => setBankRefEdit(e.target.value)} /></div>
                      {!view.isReceivedBg && (
                        <div className="m-field"><label className="m-label">Margin FD no</label><input className="m-input mono" value={fdEdit} onChange={(e) => setFdEdit(e.target.value)} /></div>
                      )}
                      <button
                        type="button"
                        className="m-btn m-btn-primary m-btn-sm"
                        onClick={() => apiFetch(`/instruments/${id}/portal-fields`, user.email, { method: 'PATCH', body: JSON.stringify({ claim_expiry_date: claimEdit || null, bank_ref_no: bankRefEdit || null, margin_fd_no: fdEdit || null }) }).then(() => { onToast('Saved & logged.'); load(); })}
                      >
                        Save fields
                      </button>
                    </details>
                    <div>
                      <h4 className="card-title" style={{ marginBottom: '0.6rem' }}>SAP details &amp; FI postings</h4>
                      <div className="mono" style={{ fontSize: 12, color: 'var(--m-muted)', marginBottom: '0.75rem' }}>
                        Deal no: {inst.deal_no} · Kind: {inst.kind} · v{inst.version_no}
                      </div>
                      {postingsErr ? <p className="card-sub">{postingsErr}</p> : (postings || []).length === 0 ? (
                        <p className="card-sub">
                          {inst.kind === 'EXPORT_LC' || inst.kind === 'RECEIVED_BG'
                            ? 'No FI postings expected for this beneficiary deal.'
                            : 'No FI postings recorded for this deal.'}
                        </p>
                      ) : (
                        <table className="m-table">
                          <thead><tr><th>FI Doc</th><th>GL</th><th style={{ textAlign: 'right' }}>Amount</th></tr></thead>
                          <tbody>
                            {(postings || []).map((p, idx) => (
                              <tr key={idx}><td className="mono">{p.fi_doc_no}</td><td className="mono">{p.gl_account}</td><td className="num mono">{formatInrExact(p.amount)}</td></tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>
                  </div>
                </details>
              )}
            </div>
          )}
        </>
      )}

      {/* Inline Document Check & Details Preview Modal */}
      {viewDoc && (
        <div className="modal-center" onClick={() => setViewDoc(null)}>
          <div className="modal-box" style={{ maxWidth: 640, width: '92vw' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
              <div>
                <h3 style={{ margin: 0 }}>{viewDoc.doc?.label}</h3>
                <div className="mono" style={{ fontSize: 11.5, color: 'var(--m-muted)', marginTop: 2 }}>
                  {viewDoc.upload?.file_name} · {viewDoc.upload?.doc_date || '—'}
                </div>
              </div>
              <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => setViewDoc(null)}>Close</button>
            </div>
            <div style={{ display: 'flex', gap: 8, marginBottom: '0.75rem', alignItems: 'center' }}>
              <span className="pill" style={{ background: viewDoc.state === 'MATCHED' || viewDoc.state === 'VERIFIED' ? 'var(--m-emerald-soft)' : 'var(--m-amber-soft, #fffbeb)', color: viewDoc.state === 'MATCHED' || viewDoc.state === 'VERIFIED' ? '#047857' : '#b45309' }}>
                {viewDoc.state}
              </span>
              {viewDoc.upload?.ocr_provider && <span className="card-sub">OCR: {viewDoc.upload.ocr_provider}</span>}
            </div>
            {Array.isArray(viewDoc.checks) && viewDoc.checks.length > 0 ? (
              <table className="m-table" style={{ fontSize: 12 }}>
                <thead><tr><th>Field</th><th>Extracted</th><th>Expected</th><th>Check</th></tr></thead>
                <tbody>
                  {viewDoc.checks.map((vc: any, i: number) => (
                    <tr key={i}>
                      <td>{vc.field}</td>
                      <td className="mono">{vc.extracted}</td>
                      <td className="mono">{vc.expected}</td>
                      <td><strong>{vc.status}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="card-sub">Reference &amp; verification record stored on file.</p>
            )}
            {Array.isArray(viewDoc.issues) && viewDoc.issues.length > 0 && (
              <div style={{ marginTop: 10, padding: '0.5rem 0.7rem', borderRadius: 6, background: 'var(--m-rose-soft)', color: 'var(--m-rose)', fontSize: 12 }}>
                {viewDoc.issues.map((iss: string, idx: number) => <div key={idx}>• {iss}</div>)}
              </div>
            )}
            {!tpl.readOnly && (
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: '1rem' }}>
                <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={() => { const dt = viewDoc.doc.doc_type; setViewDoc(null); setUploadDocType(dt); }}>
                  Re-upload
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Release / Close Confirmation Modal — styled consistently with modal-center / modal-box */}
      {showCloseModal && (() => {
        const postCodesModal = new Set(['BG_5', 'BG_6', 'BG_7', 'BG_8', 'BG_9']);
        const preChecksModal = closureChecks.filter((c) => !postCodesModal.has(String(c.item_code || '').toUpperCase()));
        const checksDone = preChecksModal.filter((c) => c.done).length;
        const checksTotal = preChecksModal.length;
        return (
          <div className="modal-center" onClick={() => setShowCloseModal(false)}>
            <div className="modal-box" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.85rem' }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: 16 }}>Start Release / Closure</h3>
                  <div className="mono" style={{ fontSize: 11.5, color: 'var(--m-muted)', marginTop: 2 }}>
                    {inst.bank_ref_no || inst.deal_no} · {inst.bank_short || ''} · Gate: Closure Approval
                  </div>
                </div>
                <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => setShowCloseModal(false)}>✕</button>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(3, 1fr)',
                  gap: '0.5rem',
                  padding: '0.7rem 0.85rem',
                  borderRadius: 10,
                  background: 'var(--m-surface-muted)',
                  marginBottom: '0.9rem',
                  fontSize: 12,
                }}
              >
                <div>
                  <div style={{ fontSize: 10.5, color: 'var(--m-muted)' }}>Limit Freed</div>
                  <div className="mono" style={{ fontWeight: 600, marginTop: 2 }}>{view.amtShort}</div>
                </div>
                <div>
                  <div style={{ fontSize: 10.5, color: 'var(--m-muted)' }}>Margin FD</div>
                  <div className="mono" style={{ fontWeight: 600, marginTop: 2 }}>{view.marginShort}</div>
                </div>
                <div>
                  <div style={{ fontSize: 10.5, color: 'var(--m-muted)' }}>Checks Done</div>
                  <div className="mono" style={{ fontWeight: 600, marginTop: 2 }}>{checksDone}/{checksTotal}</div>
                </div>
              </div>

              <div className="m-field" style={{ marginBottom: '0.4rem' }}>
                <label className="m-label">Reason or note for Vikram Mehta (optional)</label>
                <textarea
                  className="m-textarea"
                  rows={3}
                  placeholder="e.g. Contract completed, release letter attached, requesting closure approval…"
                  value={closeNote}
                  onChange={(e) => setCloseNote(e.target.value)}
                />
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--m-muted)', marginBottom: '1.1rem' }}>
                Submits a proposal to the Action Queue for a different <strong>APPROVER</strong> to review (maker ≠ checker). Nothing is modified in SAP.
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
                <button type="button" className="m-btn m-btn-ghost" onClick={() => setShowCloseModal(false)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="m-btn m-btn-primary"
                  disabled={closeBusy}
                  onClick={async () => {
                    const gateName = view.isBg ? 'BG_CLOSURE' : 'LC_CLOSURE';
                    const refLabel = inst.bank_ref_no || inst.deal_no;
                    const notePart = closeNote.trim();
                    const summaryText = notePart
                      ? `${refLabel}: ${notePart}`
                      : `Request release / closure for ${refLabel} (${checksDone}/${closureChecks.length} checks done).`;
                    setCloseBusy(true);
                    try {
                      await apiFetch('/agents/proposals', user.email, {
                        method: 'POST',
                        body: JSON.stringify({
                          gate: gateName,
                          instrument_id: String(inst.id),
                          deal_no: inst.deal_no,
                          amount_inr: Number(inst.amount_inr || 0),
                          summary: summaryText,
                        }),
                      });
                      setShowCloseModal(false);
                      setCloseNote('');
                      setTab('checks');
                      onToast('Closure proposal submitted to Action Queue.');
                      load();
                    } catch (e: unknown) {
                      onToast(e instanceof Error ? e.message : 'Failed to submit closure proposal');
                    } finally {
                      setCloseBusy(false);
                    }
                  }}
                >
                  {closeBusy ? 'Submitting…' : 'Submit Closure Proposal'}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Clear Check Reason Modal (replaces native browser prompt — TD-19a) */}
      {clearCheckTarget && (
        <div className="modal-center" onClick={() => setClearCheckTarget(null)}>
          <div className="modal-box" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ margin: '0 0 0.35rem 0', fontSize: 16 }}>Clear Check</h3>
            <p className="card-sub" style={{ marginBottom: '0.8rem' }}>{clearCheckTarget.item_label}</p>
            <label className="m-label">Evidence / reason note *</label>
            <textarea
              className="m-textarea"
              rows={3}
              placeholder="Enter supporting evidence or reason for clearing this check…"
              value={clearCheckNote}
              onChange={(e) => setClearCheckNote(e.target.value)}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.9rem' }}>
              <button type="button" className="m-btn m-btn-ghost" onClick={() => setClearCheckTarget(null)}>Cancel</button>
              <button
                type="button"
                className="m-btn m-btn-primary"
                onClick={async () => {
                  try {
                    await apiFetch(`/instruments/${id}/closure-checks/${clearCheckTarget.item_code}`, user.email, {
                      method: 'POST',
                      body: JSON.stringify({ done: true, note: clearCheckNote.trim() }),
                    });
                    onToast(`${clearCheckTarget.item_code} cleared.`);
                    setClearCheckTarget(null);
                    setClearCheckNote('');
                    load();
                  } catch (e: unknown) {
                    onToast(e instanceof Error ? e.message : `Failed to clear ${clearCheckTarget.item_code}`);
                  }
                }}
              >
                Clear Check
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Upload Modal — clean drag & drop card */}
      {uploadDocType && (() => {
        const docMeta = (inst.flow?.required_documents || []).find((d: any) => d.doc_type === uploadDocType);
        const docTitle = docMeta?.label || uploadDocType.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
        const sizeLabel = uploadFile
          ? uploadFile.size >= 1024 * 1024
            ? `${(uploadFile.size / (1024 * 1024)).toFixed(2)} MB`
            : `${Math.max(1, Math.round(uploadFile.size / 1024))} KB`
          : '';
        return (
          <div className="modal-center" onClick={() => { setUploadDocType(null); setUploadFile(null); }}>
            <div className="modal-box" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.75rem' }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: 16 }}>Upload {docTitle}</h3>
                  <div className="mono" style={{ fontSize: 11.5, color: 'var(--m-muted)', marginTop: 2 }}>
                    {inst.bank_ref_no || inst.deal_no} · PDF, PNG, JPG or XLSX (max 20 MB)
                  </div>
                </div>
                <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => { setUploadDocType(null); setUploadFile(null); }}>✕</button>
              </div>

              <label
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const dropped = e.dataTransfer.files?.[0];
                  if (dropped) setUploadFile(dropped);
                }}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  padding: '1.75rem 1.25rem',
                  borderRadius: 12,
                  border: `1.5px dashed ${uploadFile ? 'var(--m-emerald, #059669)' : 'var(--m-border)'}`,
                  background: uploadFile ? 'var(--m-emerald-soft, rgba(5,150,105,0.06))' : 'var(--m-surface-muted)',
                  cursor: 'pointer',
                  textAlign: 'center',
                }}
              >
                <input
                  type="file"
                  accept=".pdf,.png,.jpg,.jpeg,.xlsx,.csv"
                  style={{ display: 'none' }}
                  onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
                />
                {uploadFile ? (
                  <>
                    <div style={{ fontWeight: 600, fontSize: 13.5, wordBreak: 'break-all' }}>{uploadFile.name}</div>
                    <div className="mono" style={{ fontSize: 11.5, color: 'var(--m-muted)' }}>{sizeLabel} · Ready to upload</div>
                    <button
                      type="button"
                      className="m-btn m-btn-ghost m-btn-sm"
                      style={{ marginTop: 4, fontSize: 11.5 }}
                      onClick={(e) => { e.preventDefault(); e.stopPropagation(); setUploadFile(null); }}
                    >
                      Choose different file
                    </button>
                  </>
                ) : (
                  <>
                    <div style={{ fontWeight: 600, fontSize: 13.5 }}>Click to choose a file or drag &amp; drop</div>
                    <div style={{ fontSize: 12, color: 'var(--m-muted)' }}>Scanned bank advice, release letter, or signed PDF</div>
                  </>
                )}
              </label>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '1.1rem' }}>
                <button type="button" className="m-btn m-btn-ghost" onClick={() => { setUploadDocType(null); setUploadFile(null); }}>Cancel</button>
                <button
                  type="button"
                  className="m-btn m-btn-primary"
                  disabled={!uploadFile}
                  onClick={() => {
                    if (!uploadFile) return;
                    const fd = new FormData();
                    fd.append('file', uploadFile);
                    fd.append('instrument_id', String(inst.id));
                    fd.append('doc_type', uploadDocType);
                    apiUpload('/uploads/document', user.email, fd)
                      .then((res: any) => {
                        setUploadDocType(null);
                        setUploadFile(null);
                        if (res?.extraction_status === 'NEEDS_REVIEW') {
                          const firstIssue = res?.extraction_issues?.[0] || 'Proof validation failed';
                          onToast(`Uploaded as NEEDS REVIEW — ${firstIssue}`);
                        } else {
                          onToast(`${docTitle} uploaded & marked RECEIVED.`);
                        }
                        load();
                      })
                      .catch((e) => onToast(`Upload failed: ${e.message}`));
                  }}
                >
                  Upload Document
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* CaseActionsPanel now lives cleanly inside the Actions & Events tab */}

      {/* Draft Letter Modal */}
      {letter && (
        <div className="modal-center" onClick={() => setLetter(null)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ margin: '0 0 0.25rem 0' }}>Draft bank letter</h3>
            <p className="card-sub" style={{ marginBottom: '0.85rem' }}>For human review only — never sent automatically to any bank.</p>
            <div style={{ fontSize: 12.5, marginBottom: '0.35rem' }}><strong>To:</strong> {letter.to}</div>
            <div style={{ fontSize: 12.5, marginBottom: '0.75rem' }}><strong>Subject:</strong> {letter.subject}</div>
            <pre className="mono" style={{ whiteSpace: 'pre-wrap', background: 'var(--m-surface-muted)', padding: '1rem', borderRadius: 10, fontSize: 11.5, border: '1px solid var(--m-border)' }}>{letter.body}</pre>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '1rem' }}>
              <button type="button" className="m-btn m-btn-ghost" onClick={() => setLetter(null)}>Close</button>
              <button type="button" className="m-btn m-btn-primary" onClick={() => { navigator.clipboard?.writeText(`${letter.subject}\n\n${letter.body}`); setLetter(null); onToast('Draft copied to clipboard.'); }}>
                Copy text
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
