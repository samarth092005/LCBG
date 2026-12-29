import React, { useEffect, useRef, useState } from 'react';
import { Close, Send, TrashCan } from '@carbon/icons-react';
import { apiFetch } from '../api/client';
import { SessionUser } from './AuthView';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  isError?: boolean;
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

export const AskDrawer: React.FC<{
  open: boolean;
  onClose: () => void;
  user: SessionUser;
}> = ({ open, onClose, user }) => {
  const [status, setStatus] = useState<{ keyConfigured?: boolean } | null>(null);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    apiFetch('/agents/status', user.email).then(setStatus).catch(() => {});
  }, [open, user.email]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, busy]);

  if (!open) return null;

  const ask = async (text: string) => {
    const q = text.trim();
    if (!q || busy) return;
    setBusy(true);
    setQuestion('');
    const history = messages.slice(-6).map((m) => ({ role: m.role, text: m.text }));
    const userMsg: ChatMessage = { id: `u-${Date.now()}`, role: 'user', text: q };
    setMessages((m) => [...m, userMsg]);
    try {
      const isNarr = q.toLowerCase().includes('narrative');
      const res: { narrative?: string; answer?: string } = isNarr
        ? await apiFetch('/agents/narrative', user.email, { method: 'POST', body: JSON.stringify({}) })
        : await apiFetch('/agents/ask', user.email, { method: 'POST', body: JSON.stringify({ question: q, history }) });
      const answer = (isNarr ? res.narrative : res.answer) || 'Not in data.';
      setMessages((m) => [...m, { id: `a-${Date.now()}`, role: 'assistant', text: answer }]);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Something went wrong.';
      setMessages((m) => [...m, { id: `e-${Date.now()}`, role: 'assistant', text: msg, isError: true }]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="backdrop" onClick={onClose}>
      <div
        className="drawer"
        onClick={(e) => e.stopPropagation()}
        style={{ display: 'flex', flexDirection: 'column', height: '100%', gap: '0.75rem' }}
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
              <span style={{ fontSize: 11, color: 'var(--m-subtle)' }}>Read-only portfolio assistant</span>
            </div>
          </div>
          <div style={{ display: 'flex', gap: '0.25rem' }}>
            {messages.length > 0 && (
              <button
                type="button"
                className="m-btn m-btn-ghost m-btn-sm"
                title="Clear chat"
                onClick={() => setMessages([])}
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
                {SUGGESTIONS.map((s) => (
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
                      maxWidth: '92%',
                      background: m.isError ? 'var(--m-rose-soft)' : 'var(--m-surface)',
                      color: m.isError ? 'var(--m-rose)' : 'var(--m-ink)',
                      border: `1px solid ${m.isError ? 'rgba(239,68,68,0.25)' : 'var(--m-border)'}`,
                      padding: '0.7rem 0.9rem',
                      borderRadius: '14px 14px 14px 4px',
                    }}
                  >
                    <FormattedAnswer text={m.text} />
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
