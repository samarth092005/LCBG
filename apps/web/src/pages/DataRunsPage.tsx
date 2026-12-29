import React, { useEffect, useState } from 'react';
import { Renew } from '@carbon/icons-react';
import { apiFetch } from '../api/client';
import { SessionUser } from '../components/AuthView';

interface PipelineRunRow {
  id: number | string;
  as_of: string;
  source_mode: string;
  status: string;
  stats?: {
    inserted?: number;
    updated?: number;
    duplicates_quarantined?: number;
    source_missing?: number;
  };
  error?: string | null;
  started_at: string;
  finished_at?: string | null;
}

export const DataRunsPage: React.FC<{ user: SessionUser }> = ({ user }) => {
  const [runs, setRuns] = useState<PipelineRunRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadRuns = async () => {
    setLoading(true);
    setError(null);
    try {
      const res: { rows?: PipelineRunRow[] } = await apiFetch('/admin/runs', user.email);
      setRuns(Array.isArray(res.rows) ? res.rows.slice(0, 20) : []);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to load pipeline runs.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadRuns();
  }, [user.email]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 20, fontWeight: 600 }}>Data Runs</h2>
          <p className="card-sub" style={{ margin: '0.25rem 0 0' }}>
            Pipeline run history, quarantined duplicates, and missing-in-SAP counts (last 20 runs).
          </p>
        </div>
        <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={loadRuns} disabled={loading}>
          <Renew size={14} /> Refresh
        </button>
      </div>

      {error && (
        <div className="card" style={{ borderColor: 'rgba(239,68,68,0.35)', background: 'var(--m-rose-soft)', color: 'var(--m-rose)' }}>
          {error}
        </div>
      )}

      <div className="card" style={{ overflowX: 'auto' }}>
        {loading ? (
          <p className="card-sub" style={{ margin: 0 }}>Loading pipeline runs…</p>
        ) : runs.length === 0 ? (
          <p className="card-sub" style={{ margin: 0 }}>No pipeline runs recorded yet.</p>
        ) : (
          <table className="m-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr>
                <th style={{ textAlign: 'left', padding: '0.5rem' }}>Run ID</th>
                <th style={{ textAlign: 'left', padding: '0.5rem' }}>As-Of Date</th>
                <th style={{ textAlign: 'left', padding: '0.5rem' }}>Source</th>
                <th style={{ textAlign: 'left', padding: '0.5rem' }}>Status</th>
                <th style={{ textAlign: 'right', padding: '0.5rem' }}>Inserted</th>
                <th style={{ textAlign: 'right', padding: '0.5rem' }}>Updated</th>
                <th style={{ textAlign: 'right', padding: '0.5rem' }}>Quarantined</th>
                <th style={{ textAlign: 'right', padding: '0.5rem' }}>Missing in SAP</th>
                <th style={{ textAlign: 'left', padding: '0.5rem' }}>Started</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={String(r.id)} style={{ borderTop: '1px solid var(--m-border)' }}>
                  <td className="mono" style={{ padding: '0.5rem' }}>{String(r.id)}</td>
                  <td className="mono" style={{ padding: '0.5rem' }}>{r.as_of}</td>
                  <td style={{ padding: '0.5rem' }}>{r.source_mode}</td>
                  <td style={{ padding: '0.5rem' }}>
                    <span
                      className="pill"
                      style={{
                        background: r.status === 'SUCCESS' ? 'var(--m-emerald-soft)' : 'var(--m-rose-soft)',
                        color: r.status === 'SUCCESS' ? '#047857' : 'var(--m-rose)',
                        fontSize: 11,
                      }}
                    >
                      {r.status}
                    </span>
                  </td>
                  <td className="mono" style={{ textAlign: 'right', padding: '0.5rem' }}>{r.stats?.inserted ?? '-'}</td>
                  <td className="mono" style={{ textAlign: 'right', padding: '0.5rem' }}>{r.stats?.updated ?? '-'}</td>
                  <td className="mono" style={{ textAlign: 'right', padding: '0.5rem', color: (r.stats?.duplicates_quarantined || 0) > 0 ? 'var(--m-rose)' : undefined }}>
                    {r.stats?.duplicates_quarantined ?? 0}
                  </td>
                  <td className="mono" style={{ textAlign: 'right', padding: '0.5rem', color: (r.stats?.source_missing || 0) > 0 ? '#b45309' : undefined }}>
                    {r.stats?.source_missing ?? 0}
                  </td>
                  <td className="mono" style={{ padding: '0.5rem', fontSize: 11.5, color: 'var(--m-subtle)' }}>
                    {r.started_at ? r.started_at.slice(0, 19).replace('T', ' ') : '-'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};
