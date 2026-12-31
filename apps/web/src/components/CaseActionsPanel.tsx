import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Checkmark, Copy, Document, Renew } from '@carbon/icons-react';
import { apiFetch, apiUpload } from '../api/client';
import { getCaseTemplate } from '../config/caseTemplate';
import { SessionUser } from './AuthView';

const EVENT_LABELS: Record<string, string> = {
  ISSUED: 'Issued',
  AMENDED: 'Amended',
  CHARGES: 'Charges Debit',
  PAYMENT: 'Payment',
  CANCELLATION: 'Cancellation',
  MARGIN_RELEASE: 'Margin FD Release',
};

export const CaseActionsPanel: React.FC<{
  inst: any;
  user: SessionUser;
  asOf?: string;
  onGoDocs?: () => void;
  onReload: () => void;
  onToast: (msg: string) => void;
  minimal?: boolean;
}> = ({ inst, user, asOf, onGoDocs, onReload, onToast, minimal }) => {
  const navigate = useNavigate();
  const tpl = getCaseTemplate(inst);
  const isViewer = user.role === 'VIEWER' || tpl.readOnly;
  const uploadedDocs: any[] = Array.isArray(inst.uploaded_documents) ? inst.uploaded_documents : [];
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  // Smart default event type based on case status
  const defaultEventType: string =
    inst.status === 'OVERDUE_FOR_CLOSURE' || inst.status === 'IN_CLAIM_PERIOD' || inst.status === 'READY_TO_CLOSE'
      ? 'CANCELLATION'
      : inst.status === 'PAYMENT_DUE'
        ? 'PAYMENT'
        : tpl.bankEvents[0] || 'ISSUED';

  // Record Bank Event — defaults to app's as_of date and selects real uploaded document ID
  const [evType, setEvType] = useState<string>(defaultEventType);
  const [evDocId, setEvDocId] = useState('');
  const [evDate, setEvDate] = useState(asOf || new Date().toISOString().slice(0, 10));
  const [evNote, setEvNote] = useState('');

  // Custody (BG only, default from template)
  const [holder, setHolder] = useState<string>(tpl.defaultCustodyHolder);
  const [custNote, setCustNote] = useState('');

  // OCR Auto-Read
  const [ocrFile, setOcrFile] = useState<File | null>(null);
  const [ocrResult, setOcrResult] = useState<any>(null);

  // AI Explain / Draft
  const [aiOut, setAiOut] = useState<{ title: string; text: string } | null>(null);

  const runBankEvent = async () => {
    if (!evDocId.trim()) return setMsg('Select an uploaded document first (free text is rejected by backend).');
    setBusy(true);
    setMsg('');
    try {
      await apiFetch(`/instruments/${inst.id}/bank-event`, user.email, {
        method: 'POST',
        body: JSON.stringify({
          event_type: evType,
          document_id: evDocId.trim(),
          doc_ref: evDocId.trim(),
          event_date: evDate || undefined,
          note: evNote,
        }),
      });
      setEvDocId('');
      setEvNote('');
      onToast(`Bank event (${evType}) recorded & logged.`);
      onReload();
    } catch (e: unknown) {
      const errText = e instanceof Error ? e.message : 'Failed to record bank event';
      setMsg(errText);
      onToast(errText);
    } finally {
      setBusy(false);
    }
  };

  const runCustody = async () => {
    setBusy(true);
    setMsg('');
    try {
      await apiFetch(`/instruments/${inst.id}/custody`, user.email, {
        method: 'POST',
        body: JSON.stringify({ holder, note: custNote || `Custody recorded by ${user.email}` }),
      });
      setCustNote('');
      onToast(`BG custody updated: ${holder}`);
      onReload();
    } catch (e: unknown) {
      setMsg(e instanceof Error ? e.message : 'Failed to save custody');
    } finally {
      setBusy(false);
    }
  };

  const runOcr = async () => {
    if (!ocrFile) return;
    setBusy(true);
    setMsg('');
    setOcrResult(null);
    try {
      const fd = new FormData();
      fd.append('file', ocrFile);
      fd.append('deal_no', inst.bank_ref_no || inst.deal_no);
      const res = await apiUpload('/documents/ocr-extract', user.email, fd);
      setOcrResult(res);
      onToast('Document scanned & indexed into RAG.');
      onReload();
    } catch (e: unknown) {
      setMsg(e instanceof Error ? e.message : 'OCR extraction failed');
    } finally {
      setBusy(false);
    }
  };

  const runRederive = async () => {
    setBusy(true);
    try {
      await apiFetch(`/instruments/${inst.id}/rederive`, user.email, { method: 'POST', body: JSON.stringify({}) });
      onToast('Case status & blockers re-derived.');
      onReload();
    } catch (e: unknown) {
      setMsg(e instanceof Error ? e.message : 'Re-derive failed');
    } finally {
      setBusy(false);
    }
  };

  const runExplain = async () => {
    setBusy(true);
    try {
      const res = await apiFetch('/agents/explain', user.email, {
        method: 'POST',
        body: JSON.stringify({ instrumentId: String(inst.id), deal_no: inst.deal_no, blocker: inst.status }),
      });
      setAiOut({ title: 'AI Case Explanation', text: res.explanation || res.text || 'No explanation returned.' });
    } catch (e: unknown) {
      setMsg(e instanceof Error ? e.message : 'AI explain failed');
    } finally {
      setBusy(false);
    }
  };

  const runDraft = async () => {
    setBusy(true);
    try {
      const res = await apiFetch('/agents/draft', user.email, {
        method: 'POST',
        body: JSON.stringify({
          instrumentId: String(inst.id),
          deal_no: inst.deal_no,
          letterType: inst.status === 'OVERDUE_FOR_CLOSURE' || inst.status === 'IN_CLAIM_PERIOD' ? 'CANCELLATION' : inst.kind === 'RECEIVED_BG' ? 'VERIFICATION' : 'EXTENSION',
        }),
      });
      setAiOut({ title: 'Draft Bank Letter (never auto-sent)', text: res.draft || res.text || 'Draft generated.' });
    } catch (e: unknown) {
      setMsg(e instanceof Error ? e.message : 'Draft generation failed');
    } finally {
      setBusy(false);
    }
  };

  const verifyDoc = async (docId: string, action: 'verify' | 'reject') => {
    setBusy(true);
    try {
      await apiFetch(`/documents/${encodeURIComponent(docId)}/${action}`, user.email, {
        method: 'POST',
        body: JSON.stringify(action === 'reject' ? { reason: 'Mismatch / unreadable scan' } : { note: 'Verified' }),
      });
      onToast(action === 'verify' ? 'Document verified.' : 'Document rejected.');
      onReload();
    } catch (e: unknown) {
      setMsg(e instanceof Error ? e.message : `Document ${action} failed`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'grid', gap: '1rem', marginTop: minimal ? 0 : '1rem' }}>
      {/* Quick Action Toolbar (hidden when embedded in minimal mode) */}
      {!minimal && (
        <div className="card" style={{ padding: '0.75rem 1rem', display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="button" className="m-btn m-btn-soft m-btn-sm" disabled={busy} onClick={runExplain}>
            AI Explain
          </button>
          <button type="button" className="m-btn m-btn-soft m-btn-sm" disabled={busy} onClick={runDraft}>
            Draft Bank Letter
          </button>
          <button type="button" className="m-btn m-btn-ghost m-btn-sm" disabled={busy} onClick={runRederive}>
            <Renew size={13} /> Re-derive Status
          </button>
          <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => navigate('/reconcile')}>
            Open SAP vs Bank Check →
          </button>
          {msg && <span style={{ fontSize: 12, color: 'var(--m-rose)', marginLeft: 'auto' }}>{msg}</span>}
        </div>
      )}

      {aiOut && (
        <div className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <h4 className="card-title" style={{ margin: 0 }}>{aiOut.title}</h4>
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => { navigator.clipboard?.writeText(aiOut.text); onToast('Copied.'); }}>
                <Copy size={13} /> Copy
              </button>
              <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => setAiOut(null)}>Close</button>
            </div>
          </div>
          <div style={{ fontSize: 13, whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>{aiOut.text}</div>
        </div>
      )}

      {/* 2-col: Record Bank Event + OCR Upload (hidden in READ_ONLY / VIEWER mode) */}
      {!isViewer && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '1rem' }}>
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
            <h4 className="card-title" style={{ margin: 0 }}>Record Bank Event</h4>
            <p className="card-sub" style={{ margin: 0 }}>Links a real uploaded proof document and appends to history.</p>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <select className="m-select" value={evType} onChange={(e) => setEvType(e.target.value)}>
                {Array.from(new Set([...tpl.bankEvents, 'MARGIN_RELEASE'])).map((ev) => (
                  <option key={ev} value={ev}>{EVENT_LABELS[ev] || ev}</option>
                ))}
              </select>
              <input className="m-input mono" type="date" value={evDate} onChange={(e) => setEvDate(e.target.value)} />
            </div>
            {uploadedDocs.length > 0 ? (
              <select className="m-select mono" value={evDocId} onChange={(e) => setEvDocId(e.target.value)}>
                <option value="">Select uploaded document…</option>
                {uploadedDocs
                  .filter((d: any) => String(d.extraction_status || '').toUpperCase() !== 'REJECTED')
                  .filter((d: any) => evType !== 'CANCELLATION' || !/\.(csv|xlsx?|txt)$/i.test(String(d.file_name || '')))
                  .map((d: any) => (
                  <option key={d.id} value={d.id}>
                    {d.doc_type} · {d.file_name || d.id}
                  </option>
                ))}
              </select>
            ) : (
              <div style={{ fontSize: 12, color: 'var(--m-muted)', background: 'var(--m-surface-muted)', padding: '0.6rem 0.75rem', borderRadius: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span>No uploaded proof documents yet. Upload the matching advice first.</span>
                {onGoDocs && (
                  <button type="button" className="m-btn m-btn-soft m-btn-sm" onClick={onGoDocs}>
                    Upload Document →
                  </button>
                )}
              </div>
            )}
            <input className="m-input" placeholder="Short note (optional)" value={evNote} onChange={(e) => setEvNote(e.target.value)} />
            <button type="button" className="m-btn m-btn-primary m-btn-sm" style={{ alignSelf: 'flex-start' }} disabled={busy || !evDocId.trim()} onClick={runBankEvent}>
              <Checkmark size={13} /> Save Bank Event
            </button>
            {msg && (
              <div style={{ fontSize: 12, padding: '0.45rem 0.65rem', borderRadius: 8, background: 'var(--m-rose-soft)', color: 'var(--m-rose)' }}>
                {msg}
              </div>
            )}
          </div>

          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
            <h4 className="card-title" style={{ margin: 0 }}>Auto-Read Document (OCR)</h4>
            <p className="card-sub" style={{ margin: 0 }}>Upload PDF / PNG / JPG — extracts fields with confidence scores &amp; indexes for Ask AI.</p>
            <label
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const dropped = e.dataTransfer.files?.[0];
                if (dropped) setOcrFile(dropped);
              }}
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 4,
                padding: '1.1rem 0.9rem',
                borderRadius: 10,
                border: `1.5px dashed ${ocrFile ? 'var(--m-emerald, #059669)' : 'var(--m-border)'}`,
                background: ocrFile ? 'var(--m-emerald-soft, rgba(5,150,105,0.06))' : 'var(--m-surface-muted)',
                cursor: 'pointer',
                textAlign: 'center',
                fontSize: 12.5,
              }}
            >
              <input type="file" accept=".pdf,.png,.jpg,.jpeg" style={{ display: 'none' }} onChange={(e) => setOcrFile(e.target.files?.[0] || null)} />
              {ocrFile ? (
                <>
                  <strong style={{ wordBreak: 'break-all' }}>{ocrFile.name}</strong>
                  <span style={{ fontSize: 11, color: 'var(--m-muted)' }}>{Math.max(1, Math.round(ocrFile.size / 1024))} KB · Click to replace</span>
                </>
              ) : (
                <>
                  <strong>Click or drop PDF / PNG / JPG</strong>
                  <span style={{ fontSize: 11, color: 'var(--m-muted)' }}>Auto-reads fields &amp; indexes for Ask AI</span>
                </>
              )}
            </label>
            <button type="button" className="m-btn m-btn-soft m-btn-sm" style={{ alignSelf: 'flex-start' }} disabled={busy || !ocrFile} onClick={runOcr}>
              <Document size={13} /> {busy ? 'Reading…' : 'Scan & Extract'}
            </button>
            {ocrResult && (
              <div style={{ background: 'var(--m-surface-muted)', borderRadius: 8, padding: '0.6rem 0.75rem', fontSize: 12 }}>
                <div><strong>Type:</strong> {ocrResult.doc_type} · <strong>Review:</strong> {ocrResult.review_status}</div>
                {ocrResult.low_confidence_fields?.length > 0 && (
                  <div style={{ color: 'var(--m-rose)', marginTop: 2 }}>Low confidence: {ocrResult.low_confidence_fields.join(', ')}</div>
                )}
                {ocrResult.extracted_text_preview && (
                  <div style={{ color: 'var(--m-muted)', marginTop: 4 }}>{ocrResult.extracted_text_preview}</div>
                )}
                <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                  <button type="button" className="m-btn m-btn-primary m-btn-sm" onClick={() => verifyDoc(ocrResult.sha256?.slice(0, 12) || String(inst.id), 'verify')}>Verify</button>
                  <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={() => verifyDoc(ocrResult.sha256?.slice(0, 12) || String(inst.id), 'reject')}>Reject</button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Original BG Custody (template-controlled: hidden for LCs and Closed cases) */}
      {tpl.showCustody && !isViewer && (
        <div className="card" style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <strong style={{ fontSize: 13 }}>Original BG Custody:</strong>
          <select className="m-select" style={{ width: 170 }} value={holder} onChange={(e) => setHolder(e.target.value)}>
            <option value="TREASURY_SAFE">Treasury Safe</option>
            <option value="BENEFICIARY">With Beneficiary</option>
            <option value="BANK">Returned to Bank</option>
            <option value="COURIER">In Transit / Courier</option>
          </select>
          <input className="m-input" style={{ flex: 1, minWidth: 160 }} placeholder="Custody note / courier ref" value={custNote} onChange={(e) => setCustNote(e.target.value)} />
          <button type="button" className="m-btn m-btn-soft m-btn-sm" disabled={busy} onClick={runCustody}>
            Save Custody
          </button>
        </div>
      )}
    </div>
  );
};
