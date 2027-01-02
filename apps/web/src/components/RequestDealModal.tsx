import React, { useEffect, useState } from 'react';
import { apiFetch } from '../api/client';
import { formatInrShort } from '../utils/format';

export const RequestDealModal: React.FC<{
  open: boolean;
  userEmail: string;
  onClose: () => void;
  onSaved?: (msg: string) => void;
}> = ({ open, userEmail, onClose, onSaved }) => {
  const [reqKind, setReqKind] = useState<'IMPORT_LC' | 'ISSUED_BG' | 'RECEIVED_BG'>('ISSUED_BG');
  const [reqBank, setReqBank] = useState('HDFC');
  const [reqParty, setReqParty] = useState('');
  const [reqAmt, setReqAmt] = useState('');
  const [reqEnd, setReqEnd] = useState('');
  const [reqClaim, setReqClaim] = useState('');
  const [reqPo, setReqPo] = useState('');
  // E4: Import LC MT700 fields
  const [lcShipment, setLcShipment] = useState('');
  const [lcPresDays, setLcPresDays] = useState('21');
  const [lcGoods, setLcGoods] = useState('');
  const [lcIncoterms, setLcIncoterms] = useState('CIF');
  const [lcPortLoad, setLcPortLoad] = useState('');
  const [lcPortDisch, setLcPortDisch] = useState('');
  const [lcPartial, setLcPartial] = useState('ALLOWED');
  const [lcTranship, setLcTranship] = useState('NOT_ALLOWED');
  const [lcTolerance, setLcTolerance] = useState('5');
  const [lc46a, setLc46a] = useState('');
  const [lc47a, setLc47a] = useState('');
  const [precheckResult, setPrecheckResult] = useState<any>(null);
  const [poSource, setPoSource] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const runPrecheck = async () => {
    const amt = Number(reqAmt || 0);
    if (!Number.isFinite(amt) || amt <= 0) {
      setErr('Enter a positive amount (greater than ₹0) before running the pre-check.');
      return;
    }
    setBusy(true);
    setErr(null);
    setPrecheckResult(null);
    try {
      const res = await apiFetch('/requests/precheck', userEmail, {
        method: 'POST',
        body: JSON.stringify({
          kind: reqKind === 'RECEIVED_BG' ? 'ISSUED_BG' : reqKind,
          bank: reqBank,
          counterparty: reqParty,
          amount_inr: Number(reqAmt || 0),
          end_date: reqEnd || undefined,
          claim_expiry_date: reqClaim || undefined,
          latest_shipment_date: reqKind === 'IMPORT_LC' ? (lcShipment || undefined) : undefined,
          presentation_days: reqKind === 'IMPORT_LC' ? Number(lcPresDays || 21) : undefined,
        }),
      });
      setPrecheckResult(res);
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Pre-check failed');
    } finally {
      setBusy(false);
    }
  };

  const saveDraftRequest = async () => {
    setBusy(true);
    setErr(null);
    try {
      const res = await apiFetch('/requests/draft', userEmail, {
        method: 'POST',
        body: JSON.stringify({
          kind: reqKind,
          bank: reqBank,
          counterparty: reqParty,
          amount_inr: Number(reqAmt || 0),
          end_date: reqEnd || undefined,
          claim_expiry_date: reqClaim || undefined,
          po_ref: reqPo || undefined,
          mt700: reqKind === 'IMPORT_LC' ? {
            latest_shipment_date: lcShipment || undefined,
            presentation_days: Number(lcPresDays || 21),
            goods_description: lcGoods || undefined,
            incoterms: lcIncoterms,
            port_of_loading: lcPortLoad || undefined,
            port_of_discharge: lcPortDisch || undefined,
            partial_shipment: lcPartial,
            transhipment: lcTranship,
            tolerance_pct: Number(lcTolerance || 0),
            documents_46a: lc46a || undefined,
            conditions_47a: lc47a || undefined,
          } : undefined,
        }),
      });
      const dealRef = res.deal?.deal_no || res.deal_no || 'Draft';
      setReqParty('');
      setReqAmt('');
      setReqEnd('');
      setReqClaim('');
      setReqPo('');
      setPrecheckResult(null);
      if (onSaved) onSaved(`Draft saved: ${dealRef}`);
      onClose();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Could not save draft');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-center" onClick={onClose}>
      <div
        className="modal-box"
        style={{ maxWidth: 820, width: '94vw', maxHeight: '90vh', overflowY: 'auto' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.75rem' }}>
          <div>
            <h3 style={{ margin: '0 0 0.25rem 0' }}>New LC / BG Request</h3>
            <p className="card-sub" style={{ margin: 0 }}>
              Runs pre-checks (limits, dates, legal name) and saves a draft application. Zero write-back to SAP.
            </p>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              className="m-input mono"
              style={{ width: 135, height: 30, fontSize: 12 }}
              placeholder="PO no (e.g. 4500012340)"
              value={reqPo}
              onChange={(e) => setReqPo(e.target.value)}
            />
            <button
              type="button"
              className="m-btn m-btn-soft m-btn-sm"
              disabled={busy}
              onClick={async () => {
                const lookupPo = (reqPo || '').trim() || '4500012340';
                setBusy(true);
                setErr(null);
                setPoSource(null);
                try {
                  const po = await apiFetch(`/s21/po/${encodeURIComponent(lookupPo)}`, userEmail);
                  setReqPo(po.po_no || lookupPo);
                  setReqKind(po.kind === 'ISSUED_BG' ? 'ISSUED_BG' : 'IMPORT_LC');
                  setReqBank(po.bank || 'HDFC');
                  setReqParty(po.party || '');
                  setReqAmt(String(po.amount_inr || ''));
                  setReqEnd(po.end_date || '');
                  setLcShipment(po.latest_shipment_date || '');
                  setLcIncoterms(po.incoterms || 'CIF');
                  setLcPresDays(String(po.presentation_days || 21));
                  setLcGoods(po.goods || '');
                  setLcPortLoad(po.port_load || '');
                  setLcPortDisch(po.port_disch || '');
                  setPoSource(po.source || 'S21 (MOCK)');
                  // Immediately run import pre-checks on the filled fields
                  const chk = await apiFetch('/requests/precheck', userEmail, {
                    method: 'POST',
                    body: JSON.stringify({
                      kind: po.kind === 'ISSUED_BG' ? 'ISSUED_BG' : 'IMPORT_LC',
                      bank: po.bank || 'HDFC',
                      counterparty: po.party || '',
                      amount_inr: Number(po.amount_inr || 0),
                      end_date: po.end_date || undefined,
                      latest_shipment_date: po.latest_shipment_date || undefined,
                      presentation_days: Number(po.presentation_days || 21),
                    }),
                  });
                  setPrecheckResult(chk);
                } catch (e: unknown) {
                  setErr(e instanceof Error ? e.message : `PO ${lookupPo} not found`);
                } finally {
                  setBusy(false);
                }
              }}
            >
              Fill from S21 PO
            </button>
            {poSource && <span className="m-chip m-chip-neutral" style={{ fontSize: 11 }}>Source: {poSource}</span>}
            <button type="button" className="m-btn m-btn-ghost m-btn-sm" onClick={onClose}>Close</button>
          </div>
        </div>

        {err && <div className="m-error" style={{ marginBottom: '0.75rem' }}>{err}</div>}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '1rem' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.7rem' }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
              <div>
                <label className="m-label">Type</label>
                <select className="m-select" value={reqKind} onChange={(e) => setReqKind(e.target.value as any)}>
                  <option value="ISSUED_BG">Issued BG</option>
                  <option value="IMPORT_LC">Import LC</option>
                  <option value="RECEIVED_BG">Received BG (manual)</option>
                </select>
              </div>
              <div>
                <label className="m-label">Bank</label>
                <select className="m-select" value={reqBank} onChange={(e) => setReqBank(e.target.value)}>
                  {['HDFC', 'SBI', 'ICICI', 'AXIS', 'KOTAK'].map((b) => <option key={b}>{b}</option>)}
                </select>
              </div>
            </div>
            <div>
              <label className="m-label">Exact Legal Counterparty Name</label>
              <input
                className="m-input"
                placeholder="e.g. Public Works Department, Division 4"
                value={reqParty}
                onChange={(e) => setReqParty(e.target.value)}
              />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
              <div>
                <label className="m-label">Amount (INR)</label>
                <input
                  className="m-input mono"
                  type="number"
                  placeholder="e.g. 5000000"
                  value={reqAmt}
                  onChange={(e) => setReqAmt(e.target.value)}
                />
              </div>
              <div>
                <label className="m-label">PO / Contract Ref (optional)</label>
                <input
                  className="m-input mono"
                  placeholder="e.g. PO-45000123"
                  value={reqPo}
                  onChange={(e) => setReqPo(e.target.value)}
                />
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
              <div>
                <label className="m-label">Validity / Expiry Date</label>
                <input className="m-input mono" type="date" value={reqEnd} onChange={(e) => setReqEnd(e.target.value)} />
              </div>
              {reqKind !== 'IMPORT_LC' && (
                <div>
                  <label className="m-label">Claim Expiry Date</label>
                  <input className="m-input mono" type="date" value={reqClaim} onChange={(e) => setReqClaim(e.target.value)} />
                </div>
              )}
              {reqKind === 'IMPORT_LC' && (
                <div>
                  <label className="m-label">Latest Shipment Date</label>
                  <input className="m-input mono" type="date" value={lcShipment} onChange={(e) => setLcShipment(e.target.value)} />
                </div>
              )}
            </div>
            {reqKind === 'IMPORT_LC' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem', borderTop: '1px solid var(--m-border)', paddingTop: '0.6rem' }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--m-muted)' }}>MT700 LC Terms (E4)</div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0.5rem' }}>
                  <div>
                    <label className="m-label">Incoterms</label>
                    <select className="m-select" value={lcIncoterms} onChange={(e) => setLcIncoterms(e.target.value)}>
                      {['CIF', 'CFR', 'FOB', 'EXW', 'DDP'].map((t) => <option key={t}>{t}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="m-label">Presentation (days)</label>
                    <input className="m-input mono" type="number" value={lcPresDays} onChange={(e) => setLcPresDays(e.target.value)} />
                  </div>
                  <div>
                    <label className="m-label">Tolerance (%)</label>
                    <input className="m-input mono" type="number" value={lcTolerance} onChange={(e) => setLcTolerance(e.target.value)} />
                  </div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
                  <div>
                    <label className="m-label">Port of Loading</label>
                    <input className="m-input" placeholder="e.g. Shanghai" value={lcPortLoad} onChange={(e) => setLcPortLoad(e.target.value)} />
                  </div>
                  <div>
                    <label className="m-label">Port of Discharge</label>
                    <input className="m-input" placeholder="e.g. Nhava Sheva" value={lcPortDisch} onChange={(e) => setLcPortDisch(e.target.value)} />
                  </div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
                  <div>
                    <label className="m-label">Partial Shipment</label>
                    <select className="m-select" value={lcPartial} onChange={(e) => setLcPartial(e.target.value)}>
                      <option value="ALLOWED">Allowed</option>
                      <option value="NOT_ALLOWED">Not allowed</option>
                    </select>
                  </div>
                  <div>
                    <label className="m-label">Transhipment</label>
                    <select className="m-select" value={lcTranship} onChange={(e) => setLcTranship(e.target.value)}>
                      <option value="NOT_ALLOWED">Not allowed</option>
                      <option value="ALLOWED">Allowed</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="m-label">45A Goods Description</label>
                  <input className="m-input" placeholder="e.g. Industrial valves, HS 8481…" value={lcGoods} onChange={(e) => setLcGoods(e.target.value)} />
                </div>
                <div>
                  <label className="m-label">46A Documents Required</label>
                  <input className="m-input" placeholder="e.g. Invoice, BL, Packing List, COO…" value={lc46a} onChange={(e) => setLc46a(e.target.value)} />
                </div>
                <div>
                  <label className="m-label">47A Additional Conditions</label>
                  <input className="m-input" placeholder="e.g. Third party docs not acceptable" value={lc47a} onChange={(e) => setLc47a(e.target.value)} />
                </div>
              </div>
            )}
            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.35rem', flexWrap: 'wrap' }}>
              <button type="button" className="m-btn m-btn-soft" disabled={busy} onClick={runPrecheck}>
                Run Pre-Check
              </button>
              <button
                type="button"
                className="m-btn m-btn-primary"
                disabled={busy || !reqParty.trim() || !reqAmt}
                onClick={saveDraftRequest}
              >
                Save Draft Application
              </button>
            </div>
          </div>

          <div style={{ background: 'var(--m-surface-muted)', borderRadius: 10, padding: '0.9rem 1rem' }}>
            <h4 style={{ margin: '0 0 0.5rem 0', fontSize: 13.5 }}>Pre-Check Result &amp; SAP Steps</h4>
            {!precheckResult ? (
              <p className="card-sub" style={{ margin: 0 }}>
                Fill in the form and click <strong>Run Pre-Check</strong> to validate before saving a draft.
              </p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.7rem' }}>
                <span
                  className="pill"
                  style={{
                    alignSelf: 'flex-start',
                    background: precheckResult.ok ? 'var(--m-emerald-soft)' : 'var(--m-rose-soft)',
                    color: precheckResult.ok ? '#047857' : 'var(--m-rose)',
                  }}
                >
                  {precheckResult.ok ? 'READY TO SUBMIT' : `${precheckResult.issues?.length || 0} ISSUE(S) FOUND`}
                </span>
                {reqAmt && (
                  <div className="card-sub" style={{ margin: 0 }}>
                    Requested value: <strong>{formatInrShort(Number(reqAmt))}</strong>
                  </div>
                )}
                {(precheckResult.issues || []).length > 0 && (
                  <ul style={{ margin: 0, paddingLeft: '1.15rem', color: 'var(--m-rose)', fontSize: 13 }}>
                    {Array.from(new Set(precheckResult.issues as string[])).map((iss, i) => (
                      <li key={i}>{String(iss).replace(/\s*\((?:R\d+|DB-\d+|E\d+)\)/g, '').trim()}</li>
                    ))}
                  </ul>
                )}
                {(precheckResult.sap_instructions || []).length > 0 && (
                  <div style={{ background: 'var(--m-surface)', borderRadius: 8, padding: '0.65rem 0.8rem', fontSize: 12.5 }}>
                    <div style={{ fontWeight: 600, marginBottom: 4 }}>SAP Entry Steps (manual in S21)</div>
                    {precheckResult.sap_instructions.map((st: string, i: number) => (
                      <div key={i} style={{ marginTop: 3, color: 'var(--m-muted)' }}>{st}</div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
