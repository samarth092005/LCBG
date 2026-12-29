import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from '@carbon/icons-react';

export interface CmdItem {
  id: string;
  label: string;
  hint: string;
  group?: string;
  keywords?: string;
  action: () => void;
}

const MAX_SHOWN = 40;

export const CommandPalette: React.FC<{
  open: boolean;
  onClose: () => void;
  items: CmdItem[];
}> = ({ open, onClose, items }) => {
  const [q, setQ] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      setQ('');
      setActiveIdx(0);
    }
  }, [open]);

  const filtered = useMemo(() => {
    const query = q.trim().toLowerCase();
    if (!query) {
      // Show navigation, banks, actions, and first 12 deals by default
      const nonDeals = items.filter((i) => i.group !== 'Deals');
      const sampleDeals = items.filter((i) => i.group === 'Deals').slice(0, 12);
      return [...nonDeals, ...sampleDeals].slice(0, MAX_SHOWN);
    }
    const tokens = query.split(/\s+/).filter(Boolean);
    return items
      .filter((i) => {
        const hay = `${i.label} ${i.hint} ${i.keywords || ''} ${i.group || ''}`.toLowerCase();
        return tokens.every((t) => hay.includes(t));
      })
      .slice(0, MAX_SHOWN);
  }, [items, q]);

  useEffect(() => {
    setActiveIdx(0);
  }, [q]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIdx((i) => (filtered.length ? (i + 1) % filtered.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIdx((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
      } else if (e.key === 'Enter' && filtered[activeIdx]) {
        e.preventDefault();
        filtered[activeIdx].action();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, filtered, activeIdx, onClose]);

  useEffect(() => {
    const el = listRef.current?.querySelector(`[data-idx="${activeIdx}"]`) as HTMLElement | null;
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeIdx]);

  if (!open) return null;

  let lastGroup = '';

  return (
    <div className="modal-center" onClick={onClose}>
      <div className="modal-box" style={{ padding: '0.75rem', maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', padding: '0.5rem 0.75rem', borderBottom: '1px solid var(--m-border)' }}>
          <Search size={16} />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search LC/BG ref, deal no, bank, party, or jump to tab…"
            style={{ border: 'none', outline: 'none', background: 'transparent', color: 'var(--m-ink)', width: '100%', fontSize: 14 }}
          />
          <span className="mono" style={{ fontSize: 10.5, color: 'var(--m-subtle)', whiteSpace: 'nowrap' }}>ESC</span>
        </div>
        <div ref={listRef} style={{ maxHeight: 360, overflowY: 'auto', paddingTop: '0.35rem' }}>
          {filtered.length === 0 ? (
            <div style={{ padding: '1rem', fontSize: 13, color: 'var(--m-muted)' }}>No matches found for &ldquo;{q}&rdquo;.</div>
          ) : (
            filtered.map((item, idx) => {
              const showHeader = item.group && item.group !== lastGroup;
              if (item.group) lastGroup = item.group;
              const isActive = idx === activeIdx;
              return (
                <React.Fragment key={item.id}>
                  {showHeader && (
                    <div
                      className="mono"
                      style={{
                        fontSize: 10,
                        fontWeight: 600,
                        letterSpacing: '0.06em',
                        textTransform: 'uppercase',
                        color: 'var(--m-subtle)',
                        padding: '0.55rem 0.85rem 0.2rem',
                      }}
                    >
                      {item.group}
                    </div>
                  )}
                  <button
                    type="button"
                    data-idx={idx}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => { item.action(); onClose(); }}
                    style={{
                      width: '100%',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                      padding: '0.58rem 0.85rem',
                      border: 'none',
                      background: isActive ? 'var(--m-accent-soft)' : 'transparent',
                      color: 'var(--m-ink)',
                      borderRadius: 8,
                      cursor: 'pointer',
                      fontSize: 13,
                      textAlign: 'left',
                    }}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.label}</span>
                    <span className="mono" style={{ fontSize: 11, color: 'var(--m-subtle)', whiteSpace: 'nowrap' }}>{item.hint}</span>
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>
        <div
          className="mono"
          style={{
            borderTop: '1px solid var(--m-border)',
            marginTop: '0.35rem',
            padding: '0.4rem 0.75rem 0.1rem',
            display: 'flex',
            justifyContent: 'space-between',
            fontSize: 10.5,
            color: 'var(--m-subtle)',
          }}
        >
          <span>↑↓ navigate · ↵ open · esc close</span>
          <span>{filtered.length}{filtered.length === MAX_SHOWN ? '+' : ''} shown</span>
        </div>
      </div>
    </div>
  );
};
