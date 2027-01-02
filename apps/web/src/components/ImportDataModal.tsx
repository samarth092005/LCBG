import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckmarkFilled,
  ChevronDown,
  ChevronUp,
  Close,
  Document,
  Renew,
  Upload,
  WarningAlt,
} from '@carbon/icons-react';
import { apiFetch, apiUpload } from '../api/client';
import { formatDate } from '../utils/format';

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // 20 MB

const SAP_FILE_PREFIXES = [
  'deals_',
  'flows_',
  'postings_',
  'partners_',
  'po_',
  'so_',
  'fx_',
];

const DOC_TYPES: Array<{ value: string; label: string }> = [
  { value: 'CANCELLATION_ADVICE', label: 'Cancellation Advice' },
  { value: 'RELEASE_LETTER', label: 'Release Letter' },
  { value: 'ORIGINAL_RETURNED', label: 'Original Returned' },
  { value: 'BANK_VERIFICATION', label: 'Bank Verification' },
  { value: 'BG_SCAN', label: 'BG Scan' },
  { value: 'ISSUE_ADVICE', label: 'Issue Advice' },
  { value: 'DOC_ARRIVAL_ADVICE', label: 'Doc Arrival Advice' },
  { value: 'ACCEPTANCE_ADVICE', label: 'Acceptance Advice' },
  { value: 'BILL_OF_ENTRY', label: 'Bill of Entry' },
];

const ACCEPT_MAP: Record<'sap' | 'statement' | 'document', string[]> = {
  sap: ['.xlsx', '.xlsm', '.csv'],
  statement: ['.xlsx', '.xlsm', '.csv'],
  document: ['.pdf', '.png', '.jpg', '.jpeg', '.xlsx', '.csv'],
};

interface InstrumentOption {
  id: number | string;
  deal_no?: string;
  bank_ref_no?: string;
  bank_short?: string;
  counterparty_name?: string;
  kind?: string;
}

interface PipelineRunSummary {
  id: number;
  as_of: string;
  source_mode: string;
  status: string;
  stats?: Record<string, any> | null;
  started_at?: string;
  finished_at?: string | null;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function summarizePipelineStats(res: any): string {
  if (!res || typeof res !== 'object') return '';
  const src = res.stats || res.summary || res;
  const parts: string[] = [];
  if (typeof src.instruments === 'number') parts.push(`${src.instruments} instruments`);
  else if (typeof src.total_instruments === 'number') parts.push(`${src.total_instruments} instruments`);
  if (typeof src.deals === 'number') parts.push(`${src.deals} deals`);
  if (typeof src.created === 'number') parts.push(`${src.created} new`);
  if (typeof src.updated === 'number') parts.push(`${src.updated} updated`);
  if (typeof src.data_issues === 'number' && src.data_issues > 0) parts.push(`${src.data_issues} data issues`);
  if (typeof src.alerts === 'number' && src.alerts > 0) parts.push(`${src.alerts} alerts`);
  return parts.join(' · ');
}

export const ImportDataModal: React.FC<{
  open: boolean;
  userEmail: string;
  userRole?: string;
  defaultMode?: 'sap' | 'statement' | 'document';
  onClose: () => void;
  onImported: () => void;
}> = ({ open, userEmail, userRole, defaultMode, onClose, onImported }) => {
  const todayIso = useMemo(() => new Date().toISOString().slice(0, 10), []);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // SAP S21 sync state
  const [s21Date, setS21Date] = useState(todayIso);
  const [s21Source, setS21Source] = useState<'excel' | 'odata'>('excel');
  const [s21Enabled, setS21Enabled] = useState<boolean | null>(null);
  const [banks, setBanks] = useState<string[]>(['HDFC', 'SBI', 'ICICI', 'AXIS', 'KOTAK']);
  const [showPrefixes, setShowPrefixes] = useState(false);
  const [lastRun, setLastRun] = useState<PipelineRunSummary | null>(null);

  // Manual upload state
  const [uploadKind, setUploadKind] = useState<'sap' | 'statement' | 'document'>(defaultMode || 'sap');
  React.useEffect(() => {
    if (open && defaultMode) {
      setUploadKind(defaultMode);
    }
  }, [open, defaultMode]);
  const [stmtBank, setStmtBank] = useState('HDFC');
  const [stmtDate, setStmtDate] = useState(todayIso);
  const [docInstId, setDocInstId] = useState('');
  const [docInstQuery, setDocInstQuery] = useState('');
  const [docInstOpen, setDocInstOpen] = useState(false);
  const [docType, setDocType] = useState('CANCELLATION_ADVICE');
  const [instruments, setInstruments] = useState<InstrumentOption[]>([]);
  const [manualFile, setManualFile] = useState<File | null>(null);
  const [dragActive, setDragActive] = useState(false);

  // Status feedback
  const [busyAction, setBusyAction] = useState<'sync' | 'upload' | null>(null);
  const [feedback, setFeedback] = useState<{
    title: string;
    detail?: string;
    sha256?: string;
    offerSync?: boolean;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState('');

  const isBusy = busyAction !== null;
  const canSync = userRole !== 'VIEWER'; // one-user model: Treasury runs the S21 sync

  // Reset alerts & load latest sync run, S21 status, banks + instrument options when opening
  useEffect(() => {
    if (!open) return;
    setFeedback(null);
    setErrorMsg('');

    Promise.allSettled([
      apiFetch<{ rows?: PipelineRunSummary[] }>('/admin/runs', userEmail),
      apiFetch<{ rows?: InstrumentOption[] }>('/instruments', userEmail),
      apiFetch<{ as_of?: string; s21_enabled?: boolean }>('/admin/s21-status', userEmail),
      apiFetch<{ banks?: Array<{ short_code?: string }> }>('/limits', userEmail),
    ]).then(([runsRes, instRes, s21Res, limRes]) => {
      const errs: string[] = [];
      if (runsRes.status === 'fulfilled') {
        const rows = runsRes.value.rows || [];
        if (rows.length > 0) setLastRun(rows[0]);
      } else {
        errs.push(`Sync history: ${runsRes.reason?.message || 'failed'}`);
      }
      if (instRes.status === 'fulfilled') {
        setInstruments(instRes.value.rows || []);
      } else {
        errs.push(`Instruments: ${instRes.reason?.message || 'failed'}`);
      }
      if (s21Res.status === 'fulfilled') {
        if (s21Res.value?.as_of) {
          setS21Date(s21Res.value.as_of);
          setStmtDate(s21Res.value.as_of);
        }
        setS21Enabled(Boolean(s21Res.value?.s21_enabled));
        if (!s21Res.value?.s21_enabled) {
          setS21Source('excel');
        }
      }
      if (limRes.status === 'fulfilled') {
        const codes = (limRes.value.banks || [])
          .map((b) => String(b.short_code || '').toUpperCase())
          .filter(Boolean);
        if (codes.length > 0) {
          setBanks(codes);
          if (!codes.includes(stmtBank)) setStmtBank(codes[0]);
        }
      }
      if (errs.length > 0) setErrorMsg(errs.join(' · '));
    });
  }, [open, userEmail]);

  // Escape key closes modal when not busy
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isBusy) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, isBusy, onClose]);

  const filteredInstruments = useMemo(() => {
    const term = docInstQuery.trim().toLowerCase();
    const list = instruments.filter((inst) => {
      if (!term) return true;
      return (
        (inst.bank_ref_no || '').toLowerCase().includes(term) ||
        (inst.deal_no || '').toLowerCase().includes(term) ||
        (inst.counterparty_name || '').toLowerCase().includes(term) ||
        (inst.bank_short || '').toLowerCase().includes(term) ||
        String(inst.id).includes(term)
      );
    });
    return list.slice(0, 30);
  }, [instruments, docInstQuery]);

  const selectedInstrument = useMemo(
    () => instruments.find((i) => String(i.id) === docInstId) || null,
    [instruments, docInstId],
  );

  if (!open) return null;

  const allowedExts = ACCEPT_MAP[uploadKind];

  const validateAndSelectFile = (file: File | null) => {
    setErrorMsg('');
    if (!file) {
      setManualFile(null);
      return;
    }
    const lowerName = file.name.toLowerCase();
    const hasValidExt = allowedExts.some((ext) => lowerName.endsWith(ext));
    if (!hasValidExt) {
      setManualFile(null);
      setErrorMsg(`Unsupported file format. Please select ${allowedExts.join(', ')}.`);
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setManualFile(null);
      setErrorMsg(`File is ${formatFileSize(file.size)} — maximum allowed size is 20 MB.`);
      return;
    }
    if (uploadKind === 'sap' && !SAP_FILE_PREFIXES.some((p) => lowerName.startsWith(p))) {
      setErrorMsg(
        `Filename "${file.name}" does not start with an expected SAP prefix (${SAP_FILE_PREFIXES.join(', ')}). Pipeline sync may ignore it.`,
      );
    }
    setManualFile(file);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (isBusy) return;
    const file = e.dataTransfer.files?.[0] || null;
    validateAndSelectFile(file);
  };

  const handleS21Sync = async () => {
    if (!s21Date) {
      setErrorMsg('Please select an as-of date.');
      return;
    }
    setBusyAction('sync');
    setFeedback(null);
    setErrorMsg('');
    try {
      const res = await apiFetch<any>('/pipeline/run', userEmail, {
        method: 'POST',
        body: JSON.stringify({ as_of: s21Date, source: s21Source }),
      });
      const detail = summarizePipelineStats(res);
      setFeedback({
        title: `SAP S21 sync complete (as of ${formatDate(s21Date)}).`,
        detail:
          detail ||
          (s21Source === 'odata'
            ? 'Portfolio register refreshed via read-only SAP S21 OData GET.'
            : 'Portfolio register has been refreshed from the read-only S21 export folder.'),
      });
      setLastRun({
        id: Date.now(),
        as_of: s21Date,
        source_mode: s21Source,
        status: 'COMPLETED',
        finished_at: new Date().toISOString(),
      });
      onImported();
    } catch (e: any) {
      setErrorMsg(
        e?.message ||
          (s21Source === 'odata'
            ? 'OData Live sync failed or is unreachable. You can switch to ALV Export Folder instead.'
            : 'SAP S21 sync failed. Please verify the export folder and try again.'),
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleManualUpload = async () => {
    if (!manualFile) return;
    if (uploadKind === 'document' && !docInstId) {
      setErrorMsg('Please select an LC / BG instrument before uploading.');
      return;
    }
    setBusyAction('upload');
    setFeedback(null);
    setErrorMsg('');
    try {
      const fd = new FormData();
      fd.append('file', manualFile);
      let endpoint = '/uploads/sap-export';
      if (uploadKind === 'statement') {
        endpoint = '/uploads/bank-statement';
        fd.append('bank', stmtBank);
        fd.append('statement_date', stmtDate);
      } else if (uploadKind === 'document') {
        endpoint = '/uploads/document';
        fd.append('instrument_id', docInstId);
        fd.append('doc_type', docType);
      }
      const res = await apiUpload<any>(endpoint, userEmail, fd);
      const uploadedName = manualFile.name;
      setManualFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';

      if (uploadKind === 'sap') {
        setFeedback({
          title: `"${uploadedName}" saved to SAP inbox.`,
          detail: 'Run Sync from SAP S21 to update the portfolio register with this file.',
          sha256: res?.sha256,
          offerSync: true,
        });
      } else if (uploadKind === 'statement') {
        const queued = res?.reconcile?.status === 'QUEUED_FOR_NEXT_RUN';
        setFeedback({
          title: `Bank statement "${uploadedName}" uploaded.`,
          detail: queued
            ? 'Queued for reconciliation in the next run.'
            : 'Automatic reconciliation completed.',
          sha256: res?.sha256,
        });
      } else {
        const label = selectedInstrument
          ? selectedInstrument.bank_ref_no || selectedInstrument.deal_no || `#${docInstId}`
          : `#${docInstId}`;
        setFeedback({
          title: `Evidence attached to ${label}.`,
          detail: `Document "${uploadedName}" saved as ${docType.replace(/_/g, ' ').toLowerCase()}.`,
          sha256: res?.sha256,
        });
      }
      onImported();
    } catch (e: any) {
      setErrorMsg(e?.message || 'Upload failed. Please try again.');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div
      className="modal-center"
      onClick={() => {
        if (!isBusy) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-modal-title"
    >
      <div
        className="modal-box"
        style={{ maxWidth: 860, width: '94vw' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="import-modal-head">
          <div>
            <h3 id="import-modal-title" className="import-modal-title">
              Import Portfolio Data
            </h3>
            <p className="card-sub" style={{ marginTop: 4 }}>
              Sync read-only data from SAP S21 or upload files manually (max 20 MB per file).
            </p>
          </div>
          <button
            type="button"
            className="m-btn m-btn-ghost m-btn-sm"
            onClick={onClose}
            disabled={isBusy}
            aria-label="Close import modal"
          >
            <Close size={16} />
          </button>
        </div>

        {/* Feedback / Error banners */}
        {feedback && (
          <div className="import-banner import-banner-ok" role="status">
            <CheckmarkFilled size={18} style={{ flexShrink: 0, marginTop: 1 }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 600 }}>{feedback.title}</div>
              {feedback.detail && <div className="import-banner-sub">{feedback.detail}</div>}
              {feedback.sha256 && (
                <div className="mono import-banner-hash">
                  SHA-256: {feedback.sha256.slice(0, 12)}…
                </div>
              )}
            </div>
            {feedback.offerSync && (
              <button
                type="button"
                className="m-btn m-btn-primary m-btn-sm"
                disabled={isBusy}
                onClick={handleS21Sync}
              >
                <Renew size={14} /> {busyAction === 'sync' ? 'Syncing…' : 'Sync now'}
              </button>
            )}
          </div>
        )}

        {errorMsg && (
          <div className="import-banner import-banner-err" role="alert">
            <WarningAlt size={18} style={{ flexShrink: 0, marginTop: 1 }} />
            <div style={{ flex: 1 }}>{errorMsg}</div>
          </div>
        )}

        {/* Two-column body */}
        <div className="import-grid">
          {/* Card 1: SAP S21 Read-Only Intake */}
          <section className="import-card">
            <div className="import-card-head">
              <div>
                <h4 className="import-card-title">From SAP S21</h4>
                <div className="import-card-meta">
                  {lastRun
                    ? `Last sync: ${formatDateTime(lastRun.finished_at || lastRun.started_at) || formatDate(lastRun.as_of)}`
                    : 'Zero write-back to SAP'}
                </div>
              </div>
              <span className="pill import-pill-readonly">READ-ONLY</span>
            </div>

            <p className="card-sub" style={{ margin: 0, lineHeight: 1.5 }}>
              Refreshes LCs, BGs, flows, postings, and FX rates from your S21 exports without
              modifying anything in SAP.
            </p>

            {/* Source mode cards */}
            <div>
              <span className="m-label">Source mode</span>
              <div className="import-mode-list">
                <button
                  type="button"
                  className={`import-mode-card ${s21Source === 'excel' ? 'active' : ''}`}
                  onClick={() => setS21Source('excel')}
                  disabled={isBusy}
                >
                  <div className="import-mode-title">ALV Export Folder</div>
                  <div className="import-mode-sub">.xlsx / .csv snapshot</div>
                </button>
                <button
                  type="button"
                  className={`import-mode-card ${s21Source === 'odata' ? 'active' : ''}`}
                  onClick={() => setS21Source('odata')}
                  disabled={isBusy || s21Enabled === false}
                  title={s21Enabled === false ? 'OData Live is disabled in server configuration (S21_ENABLED=false).' : undefined}
                >
                  <div className="import-mode-title">OData Live</div>
                  <div className="import-mode-sub">{s21Enabled === false ? 'Disabled (off)' : 'Read-only GET'}</div>
                </button>
              </div>
            </div>

            {/* As-of date picker */}
            <div>
              <label className="m-label" htmlFor="s21-as-of-date">
                As-of date
              </label>
              <input
                id="s21-as-of-date"
                type="date"
                className="m-input mono"
                value={s21Date}
                disabled={isBusy}
                onChange={(e) => setS21Date(e.target.value)}
              />
            </div>

            {/* Collapsible expected prefixes (ALV export folder only) */}
            {s21Source === 'excel' ? (
              <div>
                <button
                  type="button"
                  className="import-collapse-btn"
                  onClick={() => setShowPrefixes((v) => !v)}
                  aria-expanded={showPrefixes}
                >
                  <span>Expected export file prefixes</span>
                  {showPrefixes ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                </button>
                {showPrefixes && (
                  <div className="import-prefix-wrap">
                    {SAP_FILE_PREFIXES.map((p) => (
                      <code key={p} className="import-prefix-chip mono">
                        {p}
                      </code>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="import-field-hint" style={{ marginTop: 0 }}>
                Connects via read-only OData GET only (zero write-back). If S21 is offline, use ALV Export Folder.
              </div>
            )}

            {!canSync && (
              <div className="import-field-hint" style={{ marginTop: 0, color: 'var(--m-muted)' }}>
                SAP S21 sync runs when live S21 mode is enabled.
              </div>
            )}

            <button
              type="button"
              className="m-btn m-btn-primary"
              style={{ marginTop: 'auto', width: '100%' }}
              disabled={isBusy || !s21Date || !canSync}
              onClick={handleS21Sync}
            >
              <Renew size={15} className={busyAction === 'sync' ? 'import-spin' : ''} />
              {busyAction === 'sync' ? 'Syncing from SAP S21…' : 'Sync from SAP S21'}
            </button>
            <div style={{ marginTop: '0.55rem', display: 'grid', gap: '0.35rem', fontSize: 11.5 }}>
              <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                <span className="m-chip m-chip-ok">New: {instruments.filter((i: any) => String(i.status || '').toUpperCase() === 'REQUESTED').length}</span>
                <span className="m-chip m-chip-neutral">Changed: {instruments.filter((i: any) => String(i.status || '').toUpperCase() === 'AMENDED').length}</span>
                <span className="m-chip" style={{ background: errorMsg ? 'var(--m-rose-soft)' : 'var(--m-surface-muted)', color: errorMsg ? 'var(--m-rose)' : 'var(--m-muted)' }}>
                  Failed: {errorMsg ? '1' : String(instruments.filter((i: any) => String(i.status || '').toUpperCase() === 'DATA_ISSUE').length)}
                </span>
              </div>
              {errorMsg && (
                <div style={{ padding: '0.35rem 0.5rem', borderRadius: 4, background: 'var(--m-rose-soft)', color: 'var(--m-rose)' }}>
                  Failed row: {errorMsg}
                </div>
              )}
              {instruments.slice(0, 3).map((it: any) => (
                <a
                  key={it.id}
                  href={`/instruments/${it.id}`}
                  style={{ display: 'flex', justifyContent: 'space-between', padding: '0.25rem 0.4rem', borderRadius: 4, background: 'var(--m-surface-muted)', color: 'inherit', textDecoration: 'none' }}
                >
                  <span className="mono">{it.bank_ref_no || it.deal_no}</span>
                  <span>{String(it.status || '').toUpperCase() === 'DATA_ISSUE' ? 'Failed — fix this' : String(it.status || '').toUpperCase() === 'AMENDED' ? 'Changed' : 'New / Loaded'}</span>
                </a>
              ))}
            </div>
          </section>

          {/* Card 2: Manual Upload */}
          <section className="import-card">
            <div className="import-card-head">
              <div>
                <h4 className="import-card-title">Manual Upload</h4>
                <div className="import-card-meta">SHA-256 verified on upload</div>
              </div>
              <span className="pill import-pill-limit">MAX 20 MB</span>
            </div>

            <div>
              <label className="m-label" htmlFor="manual-upload-kind">
                File category
              </label>
              <select
                id="manual-upload-kind"
                className="m-select"
                value={uploadKind}
                disabled={isBusy}
                onChange={(e) => {
                  const next = e.target.value as 'sap' | 'statement' | 'document';
                  setUploadKind(next);
                  setManualFile(null);
                  setErrorMsg('');
                  if (fileInputRef.current) fileInputRef.current.value = '';
                }}
              >
                <option value="sap">SAP S21 Export (.xlsx / .csv)</option>
                <option value="statement">Bank Statement (.xlsx / .csv)</option>
                <option value="document">Evidence Document (.pdf / .png / .jpg / .xlsx / .csv)</option>
              </select>
              <div className="import-field-hint">
                {uploadKind === 'sap' && 'Saved to the S21 inbox — run Sync after uploading to refresh deals.'}
                {uploadKind === 'statement' && 'Reconciliation runs automatically right after upload.'}
                {uploadKind === 'document' && 'Attached directly to the selected LC / BG record.'}
              </div>
            </div>

            {uploadKind === 'statement' && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
                <div>
                  <label className="m-label" htmlFor="stmt-bank">
                    Bank
                  </label>
                  <select
                    id="stmt-bank"
                    className="m-select"
                    value={stmtBank}
                    disabled={isBusy}
                    onChange={(e) => setStmtBank(e.target.value)}
                  >
                    {banks.map((b) => (
                      <option key={b}>{b}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="m-label" htmlFor="stmt-date">
                    Statement date
                  </label>
                  <input
                    id="stmt-date"
                    type="date"
                    className="m-input mono"
                    value={stmtDate}
                    disabled={isBusy}
                    onChange={(e) => setStmtDate(e.target.value)}
                  />
                </div>
              </div>
            )}

            {uploadKind === 'document' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                <div style={{ position: 'relative' }}>
                  <label className="m-label" htmlFor="doc-inst-search">
                    LC / BG instrument
                  </label>
                  <input
                    id="doc-inst-search"
                    className="m-input"
                    placeholder="Search bank ref, deal no, counterparty…"
                    value={
                      docInstOpen
                        ? docInstQuery
                        : selectedInstrument
                          ? `${selectedInstrument.bank_ref_no || selectedInstrument.deal_no} · ${selectedInstrument.bank_short || ''} · ${selectedInstrument.counterparty_name || ''}`
                          : docInstQuery
                    }
                    disabled={isBusy}
                    onFocus={() => setDocInstOpen(true)}
                    onChange={(e) => {
                      setDocInstQuery(e.target.value);
                      setDocInstId('');
                      setDocInstOpen(true);
                    }}
                    onBlur={() => setTimeout(() => setDocInstOpen(false), 150)}
                  />
                  {docInstOpen && (
                    <div className="import-inst-menu">
                      {filteredInstruments.length === 0 ? (
                        <div className="import-inst-empty">No matching instruments found.</div>
                      ) : (
                        filteredInstruments.map((inst) => (
                          <button
                            key={inst.id}
                            type="button"
                            className={`import-inst-item ${String(inst.id) === docInstId ? 'active' : ''}`}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              setDocInstId(String(inst.id));
                              setDocInstQuery('');
                              setDocInstOpen(false);
                              setErrorMsg('');
                            }}
                          >
                            <span className="mono" style={{ fontWeight: 600, fontSize: 12 }}>
                              {inst.bank_ref_no || inst.deal_no}
                            </span>
                            <span style={{ fontSize: 11.5, color: 'var(--m-muted)' }}>
                              {inst.bank_short} · {inst.counterparty_name}
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>
                <div>
                  <label className="m-label" htmlFor="doc-type-select">
                    Document type
                  </label>
                  <select
                    id="doc-type-select"
                    className="m-select"
                    value={docType}
                    disabled={isBusy}
                    onChange={(e) => setDocType(e.target.value)}
                  >
                    {DOC_TYPES.map((dt) => (
                      <option key={dt.value} value={dt.value}>
                        {dt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            {/* Drag-and-drop zone */}
            <div>
              <span className="m-label">Select file</span>
              <input
                ref={fileInputRef}
                type="file"
                style={{ display: 'none' }}
                accept={allowedExts.join(',')}
                onChange={(e) => validateAndSelectFile(e.target.files?.[0] || null)}
              />

              {!manualFile ? (
                <div
                  className={`import-dropzone ${dragActive ? 'active' : ''}`}
                  role="button"
                  tabIndex={0}
                  aria-label="Drop file or click to browse"
                  onClick={() => !isBusy && fileInputRef.current?.click()}
                  onKeyDown={(e) => {
                    if ((e.key === 'Enter' || e.key === ' ') && !isBusy) {
                      e.preventDefault();
                      fileInputRef.current?.click();
                    }
                  }}
                  onDragEnter={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setDragActive(true);
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setDragActive(true);
                  }}
                  onDragLeave={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setDragActive(false);
                  }}
                  onDrop={handleDrop}
                >
                  <Upload size={20} style={{ color: 'var(--m-accent)' }} />
                  <div className="import-dropzone-title">
                    Drag &amp; drop file here, or <span>browse</span>
                  </div>
                  <div className="import-dropzone-sub">
                    Accepted: {allowedExts.join(', ')} · Max 20 MB
                  </div>
                </div>
              ) : (
                <div className="import-file-chip">
                  <Document size={18} style={{ color: 'var(--m-accent)', flexShrink: 0 }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="import-file-name">{manualFile.name}</div>
                    <div className="import-file-size">{formatFileSize(manualFile.size)}</div>
                  </div>
                  <button
                    type="button"
                    className="m-btn m-btn-ghost m-btn-sm"
                    style={{ padding: '0.25rem 0.45rem' }}
                    disabled={isBusy}
                    aria-label="Remove selected file"
                    onClick={() => {
                      setManualFile(null);
                      if (fileInputRef.current) fileInputRef.current.value = '';
                    }}
                  >
                    <Close size={14} />
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              className="m-btn m-btn-soft"
              style={{ marginTop: 'auto', width: '100%' }}
              disabled={isBusy || !manualFile || (uploadKind === 'document' && !docInstId)}
              onClick={handleManualUpload}
            >
              <Upload size={15} />
              {busyAction === 'upload' ? 'Uploading…' : 'Upload file'}
            </button>
          </section>
        </div>
      </div>
    </div>
  );
};
