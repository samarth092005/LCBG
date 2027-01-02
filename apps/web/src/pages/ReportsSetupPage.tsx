import React, { useEffect, useState } from 'react';
import { Close, Download, View } from '@carbon/icons-react';
import { apiFetch } from '../api/client';
import { SessionUser } from '../components/AuthView';

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:3000/api/v1';

interface CatalogItem {
  id: string;
  name: string;
  audience: string;
  category?: 'Core' | 'Compliance' | 'Risk & Cost' | 'Audit';
  essential?: boolean;
}

const REPORT_GROUPS: Array<{ title: string; subtitle: string; ids: string[] }> = [
  {
    title: 'Registers',
    subtitle: 'Full LC & BG portfolio lists',
    ids: ['RP-01', 'RP-02', 'RP-03', 'RP-04'],
  },
  {
    title: 'Exposure, Limits & Risk',
    subtitle: 'Bank limits, liability, cost & expiry view',
    ids: ['RP-05', 'RP-06', 'RP-07', 'RP-09', 'RP-17'],
  },
  {
    title: 'Closure & Reconciliation',
    subtitle: 'Overdue releases, money freed & month-end check',
    ids: ['RP-10', 'RP-11', 'RP-13', 'RP-14'],
  },
];

const KEPT_REPORT_IDS = new Set(REPORT_GROUPS.flatMap((g) => g.ids));

const HEADER_LABELS: Record<string, string> = {
  deal_no: 'Deal No',
  bank_ref_no: 'Bank Ref No',
  bank_short: 'Bank',
  counterparty_name: 'Counterparty',
  bg_type: 'BG Type',
  kind: 'Type',
  currency: 'Currency',
  amount: 'Amount',
  amount_inr: 'Amount (INR)',
  required_margin_inr: 'Margin (INR)',
  commission_rate: 'Comm. (%)',
  commission_wasted_to_date: 'Wasted Comm. (INR)',
  end_date: 'Expiry Date',
  claim_expiry_date: 'Claim Expiry',
  maturity_date: 'Maturity Date',
  days_to_end: 'Days Left',
  days_overdue: 'Days Overdue',
  status: 'Status',
  limit_type: 'Bucket',
  sanctioned_inr: 'Sanctioned (INR)',
  used_inr: 'Used (INR)',
  headroom_inr: 'Headroom (INR)',
  utilisation_pct: 'Utilisation (%)',
  closed_on: 'Closed On',
  limit_freed_inr: 'Limit Freed (INR)',
  margin_released_inr: 'Margin Released (INR)',
  yearly_commission_avoided_inr: 'Annual Saved (INR)',
  check_id: 'Check',
  break_type: 'Break Type',
  sap_value: 'SAP Value',
  bank_value: 'Bank Value',
  diff_inr: 'Diff (INR)',
  period: 'Period',
  open_breaks: 'Open Breaks',
  tm_total_inr: 'TRM Total (INR)',
  fi_total_inr: 'FI Total (INR)',
  bank_total_inr: 'Bank Total (INR)',
  signed_at: 'Signed At',
  sap_flow_id: 'Flow ID',
  category: 'Category',
  due_date: 'Due Date',
  posted: 'Posted',
  count: 'Count',
  exposure_inr: 'Exposure (INR)',
  rule_id: 'Rule',
  severity: 'Severity',
  message: 'Message',
  presentation_no: 'Presentation #',
  paid_date: 'Paid Date',
  boe_no: 'BOE No',
  boe_date: 'BOE Date',
  realised_date: 'Realised Date',
  occurred_at: 'Timestamp',
  actor_type: 'Actor Type',
  actor_id: 'User / Actor',
  entity: 'Entity',
  entity_id: 'Entity ID',
  event_type: 'Event',
};

function humanHeader(col: string): string {
  return HEADER_LABELS[col] || col.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatCell(col: string, val: unknown): string {
  if (val === undefined || val === null || val === '') return '—';
  if (typeof val === 'boolean') return val ? 'Yes' : 'No';
  if (col.endsWith('_inr') || col === 'amount') {
    const n = Number(val);
    if (Number.isFinite(n)) {
      return `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
    }
  }
  if (col.endsWith('_pct') || col === 'commission_rate') {
    const n = Number(val);
    if (Number.isFinite(n)) return `${n.toFixed(2)}%`;
  }
  const s = String(val);
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return s.slice(0, 16).replace('T', ' ');
  return s;
}

function downloadHeaders(userEmail: string): Record<string, string> {
  const hdrs: Record<string, string> = {};
  try {
    const token = localStorage.getItem('lcbg_token');
    if (token) hdrs['Authorization'] = `Bearer ${token}`;
  } catch {
    // Ignore storage access errors
  }
  if (userEmail) hdrs['X-Dev-User'] = userEmail;
  return hdrs;
}

export const ReportsSetupPage: React.FC<{
  user: SessionUser;
  onSwitchUser?: (u: SessionUser) => void;
  onToast: (msg: string) => void;
}> = ({ user, onToast }) => {
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [preview, setPreview] = useState<{
    id: string;
    name: string;
    columns: string[];
    rows: any[];
    total: number;
    filterNote?: string;
  } | null>(null);
  const [downloadTarget, setDownloadTarget] = useState<CatalogItem | null>(null);
  const [liveReports, setLiveReports] = useState<{
    period?: string;
    as_of?: string;
    statutory_notes?: Record<string, unknown> | null;
    maturity_ladder?: { weeks?: Array<Record<string, unknown>> } | null;
    month_end_packs?: Array<Record<string, unknown>>;
  } | null>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    setErr('');
    apiFetch('/reports', user.email)
      .then((res) => {
        const items: CatalogItem[] = res.catalog || [];
        setCatalog(items.filter((r) => KEPT_REPORT_IDS.has(r.id)));
      })
      .catch((e: unknown) => {
        setErr(e instanceof Error ? e.message : 'Failed to load reports.');
      });
    apiFetch('/admin/reports/live', user.email)
      .then((res) => setLiveReports(res))
      .catch(() => setLiveReports(null));
  }, [user.email]);

  const buildQuery = (fmt: string) => {
    return new URLSearchParams({ format: fmt }).toString();
  };

  const downloadFile = async (urlPath: string, fileName: string) => {
    setErr('');
    try {
      const res = await fetch(`${API_BASE}${urlPath}`, { headers: downloadHeaders(user.email) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
      onToast(`${fileName} downloaded.`);
      setDownloadTarget(null);
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : `Failed to download ${fileName}`);
    }
  };

  const openPreview = async (r: CatalogItem) => {
    setErr('');
    try {
      const data = await apiFetch(`/reports/${r.id}?${buildQuery('json')}`, user.email);
      const rows = data.rows || [];
      setPreview({
        id: r.id,
        name: data.name || r.name,
        columns: data.columns || [],
        rows: rows.slice(0, 50),
        total: rows.length,
        filterNote: data.filter_note,
      });
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : `Failed to preview ${r.id}`);
    }
  };

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-h1">Reports</h1>
          <p className="page-sub">Preview &amp; export XLSX or PDF reports and Month-End Audit Pack</p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <button
            type="button"
            className="m-btn m-btn-primary m-btn-sm"
            onClick={() => downloadFile('/reports/audit-pack?format=pdf', 'month-end-audit-pack.pdf')}
          >
            <Download size={13} /> Audit Pack (PDF)
          </button>
        </div>
      </div>

      {err && <div className="m-error" style={{ marginBottom: '0.85rem' }}>{err}</div>}

      {/* PW-11: Live Engine P5 Statutory Notes & Month-end Packs */}
      {liveReports && (
        <div className="card" style={{ marginBottom: '1rem', padding: '0.9rem 1.15rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem' }}>
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 600 }}>Live Statutory Notes &amp; Month-end Pack ({liveReports.period})</div>
              <div className="card-sub">Ind AS 37 / Ind AS 109 / Ind AS 7 · computed live by Python engine as of {liveReports.as_of}</div>
            </div>
            <span className="m-chip m-chip-neutral">{(liveReports.month_end_packs || []).length} banks</span>
          </div>
          {liveReports.statutory_notes && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1.5rem', fontSize: 12.5, marginBottom: '0.5rem' }}>
              <span>Ind AS 37 Contingent: <strong className="mono">₹{Number((liveReports.statutory_notes as any).ind_as_37_contingent_inr || 0).toLocaleString('en-IN')}</strong></span>
              <span>Ind AS 109 Financial BG: <strong className="mono">₹{Number((liveReports.statutory_notes as any).ind_as_109_financial_bg_inr || 0).toLocaleString('en-IN')}</strong></span>
              <span>LC Commitments: <strong className="mono">₹{Number((liveReports.statutory_notes as any).lc_commitments_inr || 0).toLocaleString('en-IN')}</strong></span>
              <span>Restricted Margin FD: <strong className="mono">₹{Number((liveReports.statutory_notes as any).restricted_margin_fd_inr || 0).toLocaleString('en-IN')}</strong></span>
            </div>
          )}
          {Array.isArray(liveReports.month_end_packs) && liveReports.month_end_packs.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', fontSize: 11.5 }}>
              {liveReports.month_end_packs.map((p: any) => (
                <span key={p.bank_short} className="m-chip m-chip-neutral">
                  {p.bank_short}: ₹{(Number(p.trm_total_inr || 0) / 1e7).toFixed(2)} cr {p.locked ? '· Locked' : '· Open'}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
        {REPORT_GROUPS.map((group) => {
          const items = group.ids
            .map((rid) => catalog.find((r) => r.id === rid))
            .filter((x): x is CatalogItem => Boolean(x));
          if (items.length === 0) return null;
          return (
            <div key={group.title}>
              <div style={{ marginBottom: '0.65rem' }}>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--m-text, #111827)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  {group.title} ({items.length})
                </div>
                <div style={{ fontSize: 12, color: 'var(--m-muted)', marginTop: 2 }}>{group.subtitle}</div>
              </div>
              <div className="grid-3">
                {items.map((r) => (
                  <div key={r.id} className="card" style={{ padding: '1rem 1.15rem', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                    <div style={{ fontSize: 14, fontWeight: 600 }}>{r.name}</div>
                    <div className="card-sub" style={{ marginBottom: '0.5rem' }}>{r.audience}</div>
                    <div style={{ display: 'flex', gap: '0.5rem', marginTop: 'auto' }}>
                      <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={() => openPreview(r)}>
                        <View size={13} /> Preview
                      </button>
                      <button type="button" className="m-btn m-btn-primary m-btn-sm" onClick={() => setDownloadTarget(r)}>
                        <Download size={13} /> Download
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      {/* Download Format Popup */}
      {downloadTarget && (
        <div
          className="modal-center"
          style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}
          onClick={() => setDownloadTarget(null)}
        >
          <div className="modal-box" style={{ maxWidth: 420, width: '92vw' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.85rem' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 15.5 }}>Download Report</h3>
                <div style={{ fontSize: 12, color: 'var(--m-muted)', marginTop: 2 }}>
                  {downloadTarget.name}
                </div>
              </div>
              <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => setDownloadTarget(null)}>
                <Close size={16} />
              </button>
            </div>
            <div style={{ display: 'grid', gap: '0.55rem' }}>
              <button
                type="button"
                className="m-btn m-btn-primary"
                style={{ justifyContent: 'space-between' }}
                onClick={() => downloadFile(`/reports/${downloadTarget.id}?${buildQuery('xlsx')}`, `${downloadTarget.id.toLowerCase()}.xlsx`)}
              >
                <span>Excel Workbook (.xlsx)</span>
                <Download size={14} />
              </button>
              <button
                type="button"
                className="m-btn m-btn-soft"
                style={{ justifyContent: 'space-between' }}
                onClick={() => downloadFile(`/reports/${downloadTarget.id}?${buildQuery('pdf')}`, `${downloadTarget.id.toLowerCase()}.pdf`)}
              >
                <span>Formatted PDF (.pdf)</span>
                <Download size={14} />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Preview Modal */}
      {preview && (
        <div
          className="modal-center"
          style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 999 }}
          onClick={() => setPreview(null)}
        >
          <div className="card" style={{ width: 'min(1080px, 95vw)', maxHeight: '85vh', overflowY: 'auto', padding: '1.1rem 1.25rem' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 15.5 }}>{preview.name}</h3>
                <div style={{ fontSize: 12, color: 'var(--m-muted)' }}>
                  Showing {preview.rows.length} of {preview.total} rows
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <button
                  type="button"
                  className="m-btn m-btn-primary m-btn-sm"
                  onClick={() => {
                    const match = catalog.find((c) => c.id === preview.id);
                    if (match) setDownloadTarget(match);
                  }}
                >
                  <Download size={13} /> Download
                </button>
                <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => setPreview(null)}><Close size={16} /></button>
              </div>
            </div>
            {preview.filterNote && (
              <div style={{ fontSize: 12, color: '#b45309', background: 'var(--m-amber-soft, #fffbeb)', padding: '0.45rem 0.7rem', borderRadius: 6, marginBottom: 10 }}>
                {preview.filterNote}
              </div>
            )}
            <div className="m-table-wrap" style={{ overflowX: 'auto' }}>
              <table className="m-table">
                <thead>
                  <tr>{preview.columns.map((c) => <th key={c} style={{ whiteSpace: 'nowrap' }}>{humanHeader(c)}</th>)}</tr>
                </thead>
                <tbody>
                  {preview.rows.length === 0 ? (
                    <tr><td colSpan={Math.max(1, preview.columns.length)} style={{ textAlign: 'center', color: 'var(--m-subtle)', padding: '1.2rem' }}>No rows match current filter.</td></tr>
                  ) : preview.rows.map((row, idx) => (
                    <tr key={idx}>
                      {preview.columns.map((c) => (
                        <td key={c} className={c.endsWith('_inr') || c === 'amount' || c.endsWith('_pct') || c === 'commission_rate' ? 'num mono' : ''} style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
                          {formatCell(c, row[c])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
