import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiFetch } from '../api/client';
import { SessionUser } from '../components/AuthView';
import { BankBadge } from '../components/BankBadge';
import { StatusPill } from '../components/StatusPill';
import { formatDate, formatInrShort } from '../utils/format';

export const DealsPage: React.FC<{ user: SessionUser }> = ({ user }) => {
  const navigate = useNavigate();
  const [refFilter, setRefFilter] = useState('');
  const [instruments, setInstruments] = useState<any[]>([]);

  useEffect(() => {
    const q = refFilter.trim() ? `?ref=${encodeURIComponent(refFilter.trim())}` : '';
    apiFetch(`/deals${q}`, user.email)
      .then((d) => setInstruments(d.instruments || []))
      .catch(() => setInstruments([]));
  }, [user.email, refFilter]);

  const grouped = useMemo(() => {
    const map = new Map<string, any[]>();
    for (const inst of instruments) {
      const links: string[] = inst.links || [];
      const key = links.find((l) => l.startsWith('45000') || l.startsWith('10020')) || links[0] || 'UNLINKED';
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(inst);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [instruments]);

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-h1">Deals</h1>
          <p className="page-sub">Linked PO / SO references grouping LCs and BGs together</p>
        </div>
        <input
          className="m-input mono"
          style={{ width: 260 }}
          placeholder="Filter by PO / SO ref (e.g. 45000)…"
          value={refFilter}
          onChange={(e) => setRefFilter(e.target.value)}
        />
      </div>

      {grouped.length === 0 ? (
        <div className="card">
          <p className="card-sub">No linked deals match the current filter.</p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          {grouped.map(([refNo, list]) => {
            const totalInr = list.reduce((sum, i) => sum + Number(i.amount_inr || 0), 0);
            return (
              <div key={refNo} className="card" style={{ padding: '0.9rem 1.15rem' }}>
                <div className="card-head" style={{ marginBottom: '0.5rem' }}>
                  <div>
                    <div className="mono" style={{ fontSize: 13.5, fontWeight: 600 }}>{refNo}</div>
                    <div className="card-sub">{list.length} linked instrument(s) · Total {formatInrShort(totalInr)}</div>
                  </div>
                </div>
                <table className="m-table">
                  <thead>
                    <tr>
                      <th>Status</th>
                      <th>Deal / Bank Ref</th>
                      <th>Kind</th>
                      <th>Bank</th>
                      <th>Counterparty</th>
                      <th style={{ textAlign: 'right' }}>Amount</th>
                      <th>Validity</th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((i) => (
                      <tr key={i.id} className="clickable" onClick={() => navigate(`/instruments/${i.id}`)}>
                        <td><StatusPill status={i.status} /></td>
                        <td className="mono">{i.bank_ref_no || i.deal_no}</td>
                        <td className="mono" style={{ fontSize: 11.5 }}>{i.kind}</td>
                        <td><BankBadge code={i.bank_short} /></td>
                        <td>{i.counterparty_name}</td>
                        <td className="num"><strong>{formatInrShort(i.amount_inr)}</strong></td>
                        <td className="mono" style={{ fontSize: 12 }}>{formatDate(i.end_date)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
