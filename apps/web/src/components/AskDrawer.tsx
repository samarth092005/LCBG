import React, { useEffect, useRef, useState } from 'react';
import { Close, Send, TrashCan } from '@carbon/icons-react';
import { apiFetch } from '../api/client';
import { SessionUser } from './AuthView';

interface OrchestratorStep {
  step: number;
  kind: 'ROUTE' | 'TOOL' | 'RAG' | 'LLM' | 'GUARD';
  label: string;
  tool?: string;
  durationMs: number;
  ok: boolean;
  summary: string;
}

interface RagSource {
  source: string;
  docType?: string;
  dealNo?: string;
  score?: number;
}

interface CitationsVerified {
  cited: string[];
  unverified: string[];
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  isError?: boolean;
  agent?: string;
  routeReason?: string;
  steps?: OrchestratorStep[];
  records?: Array<Record<string, unknown>>;
  sources?: RagSource[];
  citationsVerified?: CitationsVerified;
  provider?: string;
  model?: string;
  latencyMs?: number;
  blockedByGuard?: boolean;
}

const SUGGESTIONS = [
  'Which BGs are overdue and how much margin can we free?',
  'Where is our bank limit utilisation tightest right now?',
  'Summarise our open reconciliation breaks.',
  'Generate a short CFO narrative for month-end.',
];

/** Pure React inline formatter: supports **bold** and `code` without dangerouslySetInnerHTML. */
function renderInline(line: string, keyPrefix: string): React.ReactNode[] {
  const tokens = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return tokens.filter(Boolean).map((tok, i) => {
    if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
      return <strong key={`${keyPrefix}-b-${i}`} style={{ fontWeight: 600 }}>{tok.slice(2, -2)}</strong>;
    }
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
      return (
        <code
          key={`${keyPrefix}-c-${i}`}
          className="mono"
          style={{
            background: 'var(--m-surface-muted)',
            border: '1px solid var(--m-border)',
            borderRadius: 5,
            padding: '1px 5px',
            fontSize: '0.88em',
          }}
        >
          {tok.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={`${keyPrefix}-t-${i}`}>{tok}</React.Fragment>;
  });
}

/** Pure React block formatter: converts bullet lists (* / -) and paragraphs cleanly. */
function FormattedAnswer({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let bullets: string[] = [];

  const flushBullets = (idx: number) => {
    if (bullets.length === 0) return;
    blocks.push(
      <ul key={`ul-${idx}`} style={{ margin: '0.35rem 0', paddingLeft: '1.15rem', display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
        {bullets.map((b, bi) => (
          <li key={`li-${idx}-${bi}`} style={{ lineHeight: 1.5 }}>
            {renderInline(b, `li-${idx}-${bi}`)}
          </li>
        ))}
      </ul>,
    );
    bullets = [];
  };

  lines.forEach((rawLine, idx) => {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushBullets(idx);
      return;
    }
    const bulletMatch = trimmed.match(/^[-*•]\s+(.*)$/);
    if (bulletMatch) {
      bullets.push(bulletMatch[1]);
      return;
    }
    flushBullets(idx);
    blocks.push(
      <p key={`p-${idx}`} style={{ margin: blocks.length > 0 ? '0.4rem 0 0' : 0, lineHeight: 1.55 }}>
        {renderInline(trimmed, `p-${idx}`)}
      </p>,
    );
  });
  flushBullets(lines.length);

  return <div style={{ fontSize: 13 }}>{blocks}</div>;
}

function AgentBadge({ agent }: { agent: string }) {
  const styles: Record<string, { bg: string; color: string; label: string }> = {
    LC_AGENT: { bg: 'rgba(59,130,246,0.12)', color: '#1d4ed8', label: 'LC Agent' },
    BG_AGENT: { bg: 'rgba(16,185,129,0.12)', color: '#047857', label: 'BG Agent' },
    RECON_AGENT: { bg: 'rgba(245,158,11,0.15)', color: '#b45309', label: 'Recon Agent' },
  };
  const s = styles[agent] || { bg: 'var(--m-surface-muted)', color: 'var(--m-muted)', label: agent };
  return (
    <span className="pill" style={{ background: s.bg, color: s.color, fontSize: 10.5, fontWeight: 600 }}>
      {s.label}
    </span>
  );
}

interface ProposalState {
  id: string;
  status: string;
  guardrailOverall?: string;
  busy?: boolean;
  error?: string;
}

function RecordCard({
  rec,
  user,
}: {
  rec: Record<string, unknown>;
  user: SessionUser;
}) {
  const [proposal, setProposal] = useState<ProposalState | null>(null);
  const ref = String(rec.bank_ref_no || rec.deal_no || rec.id || '');
  const canCreate = user.role !== 'VIEWER';
  const canApprove = user.role === 'APPROVER';

  const createDraftProposal = async () => {
    if (!canCreate || proposal?.busy) return;
    setProposal({ id: '', status: 'CREATING', busy: true });
    try {
      const gate = rec.status === 'OVERDUE_FOR_CLOSURE' || rec.status === 'READY_TO_CLOSE' ? 'CLOSURE' : 'EXTENSION';
      const res: { proposal?: { id: string; status: string; guardrail_result?: { overall?: string } } } =
        await apiFetch('/agents/proposals', user.email, {
          method: 'POST',
          body: JSON.stringify({
            gate,
            instrument_id: rec.id != null ? String(rec.id) : undefined,
            deal_no: rec.deal_no ? String(rec.deal_no) : undefined,
            amount_inr: Number(rec.amount_inr || 0),
            summary: `AI Workbench draft ${gate.toLowerCase()} proposal for ${ref}.`,
          }),
        });
      setProposal({
        id: res.proposal?.id || '',
        status: res.proposal?.status || 'PENDING',
        guardrailOverall: res.proposal?.guardrail_result?.overall,
      });
    } catch (e: unknown) {
      setProposal({ id: '', status: 'ERROR', error: e instanceof Error ? e.message : 'Failed to create proposal' });
    }
  };

  const decideProposal = async (decision: 'approve' | 'reject') => {
    if (!proposal?.id || proposal.busy) return;
    setProposal({ ...proposal, busy: true, error: undefined });
    try {
      const res: { status?: string; proposal?: { status?: string } } = await apiFetch(
        `/agents/proposals/${encodeURIComponent(proposal.id)}/${decision}`,
        user.email,
        { method: 'POST', body: JSON.stringify({ note: `${decision}d via AI Workbench` }) },
      );
      setProposal({
        ...proposal,
        status: res.status || res.proposal?.status || (decision === 'approve' ? 'APPROVED' : 'REJECTED'),
        busy: false,
      });
    } catch (e: unknown) {
      setProposal({ ...proposal, busy: false, error: e instanceof Error ? e.message : 'Decision failed' });
    }
  };
  if (rec.break_type) {
    return (
      <div
        style={{
          fontSize: 11.5,
          padding: '0.4rem 0.55rem',
          borderRadius: 8,
          background: 'var(--m-surface-muted)',
          border: '1px solid var(--m-border)',
          display: 'flex',
          justifyContent: 'space-between',
          gap: '0.5rem',
        }}
      >
        <span>
          <strong>{String(rec.bank || 'FI')}</strong> · {String(rec.break_type)}
        </span>
        <span className="mono" style={{ color: 'var(--m-rose)', whiteSpace: 'nowrap' }}>
          INR {Math.round(Math.abs(Number(rec.diff_inr || 0))).toLocaleString('en-IN')}
        </span>
      </div>
    );
  }
  if (rec.limit_type) {
    return (
      <div
        style={{
          fontSize: 11.5,
          padding: '0.4rem 0.55rem',
          borderRadius: 8,
          background: 'var(--m-surface-muted)',
          border: '1px solid var(--m-border)',
          display: 'flex',
          justifyContent: 'space-between',
          gap: '0.5rem',
        }}
      >
        <span>
          <strong>{String(rec.bank_short || '')}</strong> · {String(rec.limit_type)}
        </span>
        <span className="mono" style={{ whiteSpace: 'nowrap' }}>
          {Number(rec.utilisation_pct || 0).toFixed(1)}% used
        </span>
      </div>
    );
  }
  return (
    <div
      style={{
        fontSize: 11.5,
        padding: '0.45rem 0.55rem',
        borderRadius: 8,
        background: 'var(--m-surface-muted)',
        border: '1px solid var(--m-border)',
        display: 'flex',
        flexDirection: 'column',
        gap: '0.35rem',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
        <div style={{ minWidth: 0 }}>
          <div className="mono" style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {ref}
          </div>
          <div style={{ color: 'var(--m-subtle)', fontSize: 10.5 }}>
            {String(rec.bank || 'N/A')} · {String(rec.status || '')}
            {rec.end_date ? ` · End ${String(rec.end_date)}` : ''}
          </div>
        </div>
        {rec.amount_inr != null && (
          <span className="mono" style={{ whiteSpace: 'nowrap', fontWeight: 500 }}>
            INR {Math.round(Number(rec.amount_inr)).toLocaleString('en-IN')}
          </span>
        )}
      </div>

      {/* Inline Proposal / Approval workflow */}
      {canCreate && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', alignItems: 'center' }}>
          {!proposal && (
            <button
              type="button"
              className="m-btn m-btn-ghost m-btn-sm"
              style={{ fontSize: 10.5, padding: '2px 8px' }}
              onClick={createDraftProposal}
            >
              Create draft proposal
            </button>
          )}
          {proposal && proposal.status === 'CREATING' && (
            <span style={{ fontSize: 10.5, color: 'var(--m-subtle)' }}>Running guardrails & creating draft…</span>
          )}
          {proposal && proposal.id && (
            <>
              <span
                className="pill"
                style={{
                  fontSize: 10,
                  background:
                    proposal.status === 'APPROVED'
                      ? 'var(--m-emerald-soft)'
                      : proposal.status === 'REJECTED'
                        ? 'var(--m-rose-soft)'
                        : 'rgba(59,130,246,0.12)',
                  color:
                    proposal.status === 'APPROVED'
                      ? '#047857'
                      : proposal.status === 'REJECTED'
                        ? 'var(--m-rose)'
                        : '#1d4ed8',
                }}
              >
                {proposal.status}
              </span>
              {proposal.guardrailOverall && (
                <span
                  className="pill"
                  style={{
                    fontSize: 10,
                    background: proposal.guardrailOverall === 'BLOCK' ? 'var(--m-rose-soft)' : 'var(--m-emerald-soft)',
                    color: proposal.guardrailOverall === 'BLOCK' ? 'var(--m-rose)' : '#047857',
                  }}
                >
                  G1–G11: {proposal.guardrailOverall}
                </span>
              )}
              {proposal.status === 'PENDING' && canApprove && (
                <>
                  <button
                    type="button"
                    className="m-btn m-btn-primary m-btn-sm"
                    disabled={proposal.busy || proposal.guardrailOverall === 'BLOCK'}
                    style={{ fontSize: 10, padding: '2px 7px' }}
                    onClick={() => decideProposal('approve')}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    className="m-btn m-btn-ghost m-btn-sm"
                    disabled={proposal.busy}
                    style={{ fontSize: 10, padding: '2px 7px', color: 'var(--m-rose)' }}
                    onClick={() => decideProposal('reject')}
                  >
                    Reject
                  </button>
                </>
              )}
            </>
          )}
          {proposal?.error && (
            <span style={{ fontSize: 10, color: 'var(--m-rose)' }}>{proposal.error}</span>
          )}
        </div>
      )}
    </div>
  );
}

export interface AskDealContext {
  deal_no?: string;
  bank_ref_no?: string;
  bank_short?: string;
  status?: string;
  kind?: string;
}

export const AskDrawer: React.FC<{
  open: boolean;
  onClose: () => void;
  user: SessionUser;
  deal?: AskDealContext | null;
  onClearDeal?: () => void;
}> = ({ open, onClose, user, deal, onClearDeal }) => {
  const [status, setStatus] = useState<{ keyConfigured?: boolean } | null>(null);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [conversationId, setConversationId] = useState<string | undefined>(undefined);
  const lastAutoRef = useRef<string | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const activeRef = deal?.bank_ref_no || deal?.deal_no || '';

  useEffect(() => {
    if (!open) {
      lastAutoRef.current = null;
      return;
    }
    apiFetch('/agents/status', user.email).then(setStatus).catch(() => {});
  }, [open, user.email]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, busy]);

  // Auto-load focused case breakdown when opened directly from a case drawer
  useEffect(() => {
    if (!open || !activeRef || lastAutoRef.current === activeRef) return;
    lastAutoRef.current = activeRef;
    setMessages([]);
    setConversationId(undefined);
    void ask(`Give me a crisp status summary, any open issue or missing documents, and next action for ${activeRef}.`, activeRef);
  }, [open, activeRef]);

  if (!open) return null;

  const activeSuggestions = activeRef
    ? [
        `What is the status and issue on ${activeRef}?`,
        `What documents are missing for ${activeRef}?`,
        `What is the next step to resolve or close ${activeRef}?`,
      ]
    : SUGGESTIONS;

  async function ask(text: string, forcedRef?: string) {
    const q = text.trim();
    if (!q || busy) return;
    setBusy(true);
    setQuestion('');
    const targetRef = forcedRef ?? activeRef;
    const queryToSend = targetRef && !q.toLowerCase().includes(targetRef.toLowerCase()) ? `${targetRef}: ${q}` : q;
    const history = messages.slice(-6).map((m) => ({ role: m.role, text: m.text }));
    const userMsg: ChatMessage = { id: `u-${Date.now()}`, role: 'user', text: q };
    setMessages((m) => [...m, userMsg]);
    try {
      const isNarr = q.toLowerCase().includes('narrative');
      const res: {
        narrative?: string;
        answer?: string;
        agent?: string;
        routeReason?: string;
        steps?: OrchestratorStep[];
        records?: Array<Record<string, unknown>>;
        sources?: RagSource[];
        citationsVerified?: CitationsVerified;
        provider?: string;
        model?: string;
        latencyMs?: number;
        blockedByGuard?: boolean;
        conversationId?: string;
      } = isNarr
        ? await apiFetch('/agents/narrative', user.email, { method: 'POST', body: JSON.stringify({}) })
        : await apiFetch('/agents/ask', user.email, { method: 'POST', body: JSON.stringify({ question: queryToSend, history, conversationId }) });
      if (res.conversationId) setConversationId(res.conversationId);
      const answer = (isNarr ? res.narrative : res.answer) || 'Not in data.';
      setMessages((m) => [
        ...m,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: answer,
          agent: res.agent,
          routeReason: res.routeReason,
          steps: res.steps,
          records: res.records,
          sources: res.sources,
          citationsVerified: res.citationsVerified,
          provider: res.provider,
          model: res.model,
          latencyMs: res.latencyMs,
          blockedByGuard: res.blockedByGuard,
        },
      ]);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Something went wrong.';
      setMessages((m) => [...m, { id: `e-${Date.now()}`, role: 'assistant', text: msg, isError: true }]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Ask TradeVault assistant"
      onClick={onClose}
      style={{ position: 'fixed', inset: 0, zIndex: 90 }}
    >
      <div
        className="drawer"
        onClick={(e) => e.stopPropagation()}
        style={{ position: 'fixed', top: 0, right: 0, bottom: 0, display: 'flex', flexDirection: 'column', height: '100vh', maxWidth: 'min(480px, 100vw)', gap: '0.75rem' }}
      >
        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingBottom: '0.5rem', borderBottom: '1px solid var(--m-border)' }}>
          <div>
            <h3 style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>Ask TradeVault</h3>
            <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', marginTop: 3 }}>
              <span
                className="pill"
                style={{
                  background: status?.keyConfigured ? 'var(--m-emerald-soft)' : 'var(--m-surface-muted)',
                  color: status?.keyConfigured ? '#047857' : 'var(--m-muted)',
                  fontSize: 10.5,
                }}
              >
                {status?.keyConfigured ? 'Online' : 'Demo mode'}
              </span>
              <span style={{ fontSize: 11, color: 'var(--m-subtle)' }}>
                {activeRef ? 'Focused case assistant' : 'Read-only portfolio assistant'}
              </span>
            </div>
            {activeRef && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', marginTop: 6 }}>
                <span
                  className="pill mono"
                  style={{ fontSize: 10.5, background: 'rgba(59,130,246,0.12)', color: '#1d4ed8', fontWeight: 600 }}
                >
                  {activeRef}
                </span>
                {onClearDeal && (
                  <button
                    type="button"
                    className="m-btn m-btn-ghost m-btn-sm"
                    style={{ fontSize: 10, padding: '1px 6px' }}
                    onClick={() => {
                      lastAutoRef.current = null;
                      onClearDeal();
                    }}
                  >
                    Switch to all deals
                  </button>
                )}
              </div>
            )}
          </div>
          <div style={{ display: 'flex', gap: '0.25rem' }}>
            {messages.length > 0 && (
              <button
                type="button"
                className="m-btn m-btn-ghost m-btn-sm"
                title="Clear chat"
                onClick={() => { setMessages([]); setConversationId(undefined); }}
              >
                <TrashCan size={15} />
              </button>
            )}
            <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={onClose} aria-label="Close">
              <Close size={16} />
            </button>
          </div>
        </div>

        {/* Messages area */}
        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '0.75rem', paddingRight: 2 }}>
          {messages.length === 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', marginTop: '0.5rem' }}>
              <p className="card-sub" style={{ margin: 0 }}>
                Ask about any deal, expiring LC/BG, bank limit, or reconciliation break. Answers are grounded strictly in live portfolio data.
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                {activeSuggestions.map((s) => (
                  <button
                    key={s}
                    type="button"
                    className="chip"
                    disabled={busy}
                    onClick={() => ask(s)}
                    style={{ textAlign: 'left', borderRadius: 10, padding: '0.5rem 0.75rem' }}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((m) =>
              m.role === 'user' ? (
                <div key={m.id} style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <div
                    style={{
                      maxWidth: '82%',
                      background: 'var(--m-accent)',
                      color: '#fff',
                      padding: '0.55rem 0.85rem',
                      borderRadius: '14px 14px 4px 14px',
                      fontSize: 13,
                      lineHeight: 1.45,
                      whiteSpace: 'pre-wrap',
                    }}
                  >
                    {m.text}
                  </div>
                </div>
              ) : (
                <div key={m.id} style={{ display: 'flex', justifyContent: 'flex-start' }}>
                  <div
                    style={{
                      maxWidth: '94%',
                      background: m.isError ? 'var(--m-rose-soft)' : 'var(--m-surface)',
                      color: m.isError ? 'var(--m-rose)' : 'var(--m-ink)',
                      border: `1px solid ${m.isError ? 'rgba(239,68,68,0.25)' : 'var(--m-border)'}`,
                      padding: '0.7rem 0.9rem',
                      borderRadius: '14px 14px 14px 4px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '0.5rem',
                    }}
                  >
                    {/* Header metadata: routed specialist + citation verification + latency */}
                    {(m.agent || m.provider || m.citationsVerified) && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', alignItems: 'center' }}>
                        {m.agent && <AgentBadge agent={m.agent} />}
                        {m.citationsVerified && (m.citationsVerified.cited.length > 0 || m.citationsVerified.unverified.length > 0) && (
                          <span
                            className="pill"
                            style={{
                              fontSize: 10,
                              background: m.citationsVerified.unverified.length === 0 ? 'var(--m-emerald-soft)' : 'rgba(245,158,11,0.16)',
                              color: m.citationsVerified.unverified.length === 0 ? '#047857' : '#b45309',
                            }}
                          >
                            {m.citationsVerified.unverified.length === 0
                              ? `${m.citationsVerified.cited.length} refs verified`
                              : `${m.citationsVerified.unverified.length} unverified ref`}
                          </span>
                        )}
                        {m.blockedByGuard && (
                          <span className="pill" style={{ fontSize: 10, background: 'var(--m-rose-soft)', color: 'var(--m-rose)' }}>
                            Guard blocked
                          </span>
                        )}
                        {m.provider && (
                          <span style={{ fontSize: 10, color: 'var(--m-subtle)', marginLeft: 'auto' }}>
                            {m.provider}
                            {m.latencyMs != null ? ` · ${m.latencyMs}ms` : ''}
                          </span>
                        )}
                      </div>
                    )}

                    <FormattedAnswer text={m.text} />

                    {/* Matched LC/BG/Limit/Break records */}
                    {m.records && m.records.length > 0 && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', paddingTop: '0.25rem' }}>
                        <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--m-muted)', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                          Evidence Records ({m.records.length})
                        </div>
                        {m.records.slice(0, 5).map((rec, ri) => (
                          <RecordCard key={`${m.id}-rec-${ri}`} rec={rec} user={user} />
                        ))}
                      </div>
                    )}

                    {/* Policy / RAG Sources (deduplicated) */}
                    {m.sources && m.sources.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem', alignItems: 'center' }}>
                        <span style={{ fontSize: 10.5, color: 'var(--m-subtle)' }}>Sources:</span>
                        {Array.from(new Set(m.sources.map((s) => s.source))).map((srcName, si) => (
                          <span
                            key={`${m.id}-src-${si}`}
                            className="mono"
                            style={{
                              fontSize: 10,
                              padding: '1px 6px',
                              borderRadius: 6,
                              background: 'var(--m-surface-muted)',
                              border: '1px solid var(--m-border)',
                              color: 'var(--m-muted)',
                            }}
                          >
                            {srcName}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ),
            )
          )}

          {busy && (
            <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
              <div
                style={{
                  background: 'var(--m-surface)',
                  border: '1px solid var(--m-border)',
                  color: 'var(--m-subtle)',
                  padding: '0.55rem 0.85rem',
                  borderRadius: '14px 14px 14px 4px',
                  fontSize: 12.5,
                }}
              >
                Checking portfolio data…
              </div>
            </div>
          )}
          <div ref={scrollEndRef} />
        </div>

        {/* Bottom pinned composer */}
        <form
          onSubmit={(e) => { e.preventDefault(); ask(question); }}
          style={{ display: 'flex', gap: '0.5rem', paddingTop: '0.6rem', borderTop: '1px solid var(--m-border)' }}
        >
          <input
            className="m-input"
            placeholder="Ask about a deal, overdue BG, limit, or break…"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            disabled={busy}
            style={{ flex: 1 }}
          />
          <button type="submit" className="m-btn m-btn-primary m-btn-sm" disabled={busy || !question.trim()}>
            <Send size={14} /> {busy ? '…' : 'Send'}
          </button>
        </form>
      </div>
    </div>
  );
};
