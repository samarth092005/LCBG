import React, { useEffect, useState } from 'react';
import { Search } from '@carbon/icons-react';

interface CmdItem {
  id: string;
  label: string;
  hint: string;
  action: () => void;
}

export const CommandPalette: React.FC<{
  open: boolean;
  onClose: () => void;
  items: CmdItem[];
}> = ({ open, onClose, items }) => {
  const [q, setQ] = useState('');
  useEffect(() => { if (!open) setQ(''); }, [open]);

  if (!open) return null;
  const filtered = items.filter((i) => i.label.toLowerCase().includes(q.toLowerCase()) || i.hint.toLowerCase().includes(q.toLowerCase()));

  return (
    <div className="modal-center" onClick={onClose}>
      <div className="modal-box" style={{ padding: '0.75rem', maxWidth: 520 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', padding: '0.5rem 0.75rem', borderBottom: '1px solid var(--m-border)' }}>
          <Search size={16} />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Jump to a tab, bank, or action…"
            style={{ border: 'none', outline: 'none', background: 'transparent', color: 'var(--m-ink)', width: '100%', fontSize: 14 }}
          />
        </div>
        <div style={{ maxHeight: 300, overflowY: 'auto', paddingTop: '0.4rem' }}>
          {filtered.length === 0 ? (
            <div style={{ padding: '1rem', fontSize: 13, color: 'var(--m-muted)' }}>No matches found.</div>
          ) : filtered.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => { item.action(); onClose(); }}
              style={{ width: '100%', display: 'flex', justifyContent: 'space-between', padding: '0.65rem 0.85rem', border: 'none', background: 'transparent', color: 'var(--m-ink)', borderRadius: 8, cursor: 'pointer', fontSize: 13, textAlign: 'left' }}
            >
              <span>{item.label}</span>
              <span className="mono" style={{ fontSize: 11, color: 'var(--m-subtle)' }}>{item.hint}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
