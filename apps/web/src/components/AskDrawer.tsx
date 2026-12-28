import React, { useEffect, useState } from 'react';
import { Close, Send } from '@carbon/icons-react';
import { apiFetch } from '../api/client';
import { SessionUser } from './AuthView';

const SUGGESTIONS = [
  'Which BGs are overdue and how much margin can we free?',
  'Where is our bank limit utilisation tightest right now?',
  'Summarise our open reconciliation breaks.',
  'Generate a short CFO narrative for month-end.',
];

export const AskDrawer: React.FC<{
  open: boolean;
  onClose: () => void;
  user: SessionUser;
}> = ({ open, onClose, user }) => {
  const [status, setStatus] = useState<any>(null);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<Array<{ q: string; a: string; meta?: string }>>([]);

  useEffect(() => {
    if (!open) return;
    apiFetch('/agents/status', user.email).then(setStatus).catch(() => {});
  }, [open, user.email]);

  if (!open) return null;

  const ask = async (text: string) => {
    const q = text.trim();
    if (!q || busy) return;
    setBusy(true);
    setQuestion('');
    try {
      const isNarr = q.toLowerCase().includes('narrative');
      const res: any = isNarr
        ? await apiFetch('/agents/narrative', user.email, { method: 'POST', body: JSON.stringify({}) })
        : await apiFetch('/agents/ask', user.email, { method: 'POST', body: JSON.stringify({ question: q }) });
      const answer = isNarr ? res.narrative : res.answer;
      setMessages((m) => [{ q, a: answer, meta: `${res.provider} · ${res.model} · ${res.latencyMs}ms` }, ...m]);
    } catch (e: any) {
      setMessages((m) => [{ q, a: `Error: ${e.message}` }, ...m]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="backdrop" onClick={onClose}>
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div>
            <h3 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>Ask TradeVault</h3>
            <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', marginTop: 4 }}>
              <span className="pill" style={{ background: status?.keyConfigured ? 'var(--m-emerald-soft)' : 'var(--m-surface-muted)', color: status?.keyConfigured ? '#047857' : 'var(--m-muted)', fontSize: 10.5 }}>
                {status?.keyConfigured ? `Live · ${status.model}` : 'Stub mode'}
              </span>
              <span style={{ fontSize: 11, color: 'var(--m-subtle)' }}>AI reads · Rules decide · You approve</span>
            </div>
          </div>
          <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={onClose}><Close size={16} /></button>
        </div>

        <form onSubmit={(e) => { e.preventDefault(); ask(question); }} style={{ display: 'flex', gap: '0.5rem' }}>
          <input
            className="m-input"
            placeholder="Ask about overdue BGs, bank limits, recon breaks…"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            disabled={busy}
          />
          <button type="submit" className="m-btn m-btn-primary m-btn-sm" disabled={busy || !question.trim()}>
            <Send size={14} /> {busy ? '…' : 'Ask'}
          </button>
        </form>

        <div className="chips" style={{ marginBottom: 0 }}>
          {SUGGESTIONS.map((s) => (
            <button key={s} type="button" className="chip" disabled={busy} onClick={() => ask(s)}>
              {s}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', overflowY: 'auto' }}>
          {messages.length === 0 ? (
            <p className="card-sub">Answers are strictly grounded in live portfolio data (never invents figures, never modifies SAP).</p>
          ) : messages.map((m, idx) => (
            <div key={idx} className="card" style={{ padding: '0.9rem 1rem' }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--m-accent)', marginBottom: 6 }}>{m.q}</div>
              <div style={{ fontSize: 13, lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>{m.a}</div>
              {m.meta && <div className="mono" style={{ fontSize: 10.5, color: 'var(--m-subtle)', marginTop: 8 }}>{m.meta}</div>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
