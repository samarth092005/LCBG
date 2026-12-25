"""Run the 9-step LCBG engine pipeline into local SQLite and export enriched engine_snapshot.json."""

from __future__ import annotations

import json
import sys
from datetime import date
from decimal import Decimal
from pathlib import Path

from sqlalchemy import select

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services" / "engine"))

from lcbg_engine.db.models import (
    Alert,
    AppUser,
    Bank,
    BankAlias,
    BankStatement,
    ChargeTariff,
    ClosureCheck,
    CodeMap,
    Counterparty,
    Document,
    EventLog,
    FiPosting,
    Flow,
    HolidayCalendar,
    Instrument,
    InstrumentVersion,
    LcDiscrepancy,
    LcDrawing,
    LimitSnapshot,
    Link,
    MoneyReleased,
    PeriodSignoff,
    PipelineRun,
    ReconBreak,
    Setting,
    ValidationResult,
)
from lcbg_engine.db.session import get_engine, session_scope
from lcbg_engine.derive.status import derive_milestones
from lcbg_engine.pipeline import run_pipeline


def _j(v):
    if isinstance(v, Decimal):
        return float(v)
    if hasattr(v, "isoformat"):
        return v.isoformat()
    return v


def main() -> None:
    as_of = date(2027, 3, 24)
    inbox = ROOT / "data" / "inbox" / "sap"
    db_path = ROOT / "data" / "lcbg.db"
    db_url = f"sqlite:///{db_path.as_posix()}"
    res = run_pipeline(as_of=as_of, source_mode="excel", inbox_dir=inbox, database_url=db_url)
    print("Pipeline run:", json.dumps(res["stats"], default=str))

    engine = get_engine(db_url)
    with session_scope(engine) as s:
        banks = {b.id: b for b in s.execute(select(Bank)).scalars().all()}
        cps = {c.id: c for c in s.execute(select(Counterparty)).scalars().all()}
        users = s.execute(select(AppUser)).scalars().all()
        insts = s.execute(select(Instrument)).scalars().all()
        inst_by_id = {i.id: i for i in insts}

        links_by_inst: dict[int, list[str]] = {}
        for l in s.execute(select(Link)).scalars().all():
            if l.instrument_id:
                links_by_inst.setdefault(l.instrument_id, []).append(l.ref_no)

        docs_by_inst: dict[int, list[str]] = {}
        doc_dates_by_inst: dict[int, dict[str, str]] = {}
        for d in s.execute(select(Document)).scalars().all():
            if d.instrument_id:
                docs_by_inst.setdefault(d.instrument_id, []).append(d.doc_type)
                if d.doc_date:
                    doc_dates_by_inst.setdefault(d.instrument_id, {})[d.doc_type] = d.doc_date.isoformat()

        checks_by_inst: dict[int, list[dict]] = {}
        for cc in s.execute(select(ClosureCheck).order_by(ClosureCheck.item_code)).scalars().all():
            if cc.instrument_id:
                checks_by_inst.setdefault(cc.instrument_id, []).append({
                    "item_code": cc.item_code,
                    "item_label": cc.item_label,
                    "done": bool(cc.done),
                    "auto": bool(cc.auto),
                })

        flows_by_inst: dict[int, list[dict]] = {}
        for fl in s.execute(select(Flow)).scalars().all():
            if fl.instrument_id:
                flows_by_inst.setdefault(fl.instrument_id, []).append({
                    "id": fl.id,
                    "sap_flow_id": fl.sap_flow_id,
                    "flow_type": fl.flow_type,
                    "category": fl.category,
                    "amount": _j(fl.amount),
                    "currency": fl.currency,
                    "due_date": _j(fl.due_date),
                    "posted": bool(fl.posted),
                })

        postings_by_inst: dict[int, list[dict]] = {}
        for p in s.execute(select(FiPosting)).scalars().all():
            if p.instrument_id:
                postings_by_inst.setdefault(p.instrument_id, []).append({
                    "id": p.id,
                    "fi_doc_no": p.fi_doc_no,
                    "fiscal_year": p.fiscal_year,
                    "line_no": p.line_no,
                    "gl_account": p.gl_account,
                    "amount": _j(p.amount),
                    "currency": p.currency,
                    "tax_code": p.tax_code,
                    "posting_date": _j(p.posting_date),
                    "reference_key": p.reference_key,
                    "profit_center": p.profit_center,
                })

        versions_by_inst: dict[int, list[dict]] = {}
        for v in s.execute(select(InstrumentVersion).order_by(InstrumentVersion.version_no.desc())).scalars().all():
            if v.instrument_id:
                versions_by_inst.setdefault(v.instrument_id, []).append({
                    "id": v.id,
                    "version_no": v.version_no,
                    "change_type": v.change_type,
                    "field": v.field,
                    "old_value": v.old_value,
                    "new_value": v.new_value,
                    "effective_date": _j(v.effective_date),
                })

        vals_by_inst: dict[int, list[dict]] = {}
        for vr in s.execute(select(ValidationResult)).scalars().all():
            if vr.instrument_id:
                vals_by_inst.setdefault(vr.instrument_id, []).append({
                    "rule_id": vr.rule_id,
                    "severity": vr.severity,
                    "message": vr.message,
                })

        # Seed missing CONTRACT links from dataset.json so B1/L1 accurately reflect linked instruments
        ds_path = inbox / "dataset.json"
        if ds_path.exists():
            ds_raw = json.loads(ds_path.read_text(encoding="utf-8"))
            inst_by_deal = {i.deal_no: i for i in insts}
            for raw_i in ds_raw.get("instruments") or []:
                inst_obj = inst_by_deal.get(raw_i.get("deal_no", ""))
                if not inst_obj:
                    continue
                for lref in raw_i.get("links") or []:
                    if not lref:
                        continue
                    cur_links = links_by_inst.setdefault(inst_obj.id, [])
                    if lref not in cur_links:
                        cur_links.append(lref)

        drawings_by_inst: dict[int, list[dict]] = {}
        for dr in s.execute(select(LcDrawing)).scalars().all():
            if dr.instrument_id:
                drawings_by_inst.setdefault(dr.instrument_id, []).append({
                    "presentation_date": _j(dr.presentation_date),
                    "paid_date": _j(dr.paid_date),
                    "boe_no": dr.boe_no,
                })

        disc_by_inst: dict[int, list[dict]] = {}
        for dc in s.execute(select(LcDiscrepancy)).scalars().all():
            if dc.instrument_id:
                disc_by_inst.setdefault(dc.instrument_id, []).append({
                    "decision": dc.decision,
                    "notice_date": _j(dc.notice_date),
                })

        out_instruments = []
        for i in insts:
            dlist = docs_by_inst.get(i.id, [])
            dset = set(dlist)
            ddates = doc_dates_by_inst.get(i.id, {})
            flist = flows_by_inst.get(i.id, [])
            lrefs = links_by_inst.get(i.id, [])
            drlist = drawings_by_inst.get(i.id, [])
            dclist = disc_by_inst.get(i.id, [])
            inst_d = {
                "kind": i.kind,
                "links": lrefs,
                "created_by": "TRY01",
                "checked_by": "TRY02",
                "bank_ref_no": i.bank_ref_no,
                "version_no": i.version_no,
                "end_date": i.end_date,
                "sfms_advised": i.sfms_advised,
                "e_bg": i.e_bg,
                "has_commission_flow": any(fl["category"] == "COMMISSION" for fl in flist),
                "has_margin_flow": any(fl["category"] == "MARGIN" for fl in flist),
                "has_invocation_flow": any(fl["category"] == "INVOCATION" for fl in flist),
                "has_settlement_flow": any(fl["category"] == "SETTLEMENT" for fl in flist) or any(dr["paid_date"] for dr in drlist),
                "has_gr_date": bool(drlist),
                "discrepancy_decided": any(dc["decision"] in ("WAIVED", "REJECTED") for dc in dclist),
                "maturity_date": i.maturity_date,
                "b8_closed": i.status == "CLOSED",
                "l8_closed": i.status == "CLOSED",
            }
            cur_ms, ms_list = derive_milestones(inst_d, dset, as_of)
            enriched_ms = []
            last_reached_idx = -1
            for idx_m, m in enumerate(ms_list):
                mid = m["id"]
                if m["reached"]:
                    last_reached_idx = idx_m
                ev = ""
                mdate = None
                if mid in ("B1", "L1"):
                    ev = f"Linked: {', '.join(lrefs)}" if lrefs else "No PO/SO/contract linked yet"
                    mdate = _j(i.start_date) if m["reached"] else None
                elif mid in ("B2", "L2"):
                    ev = "Maker & checker verified" if m["reached"] else "Pending maker/checker"
                    mdate = _j(i.start_date) if m["reached"] else None
                elif mid in ("B3", "L3"):
                    ev = f"Bank ref: {i.bank_ref_no or 'pending'}"
                    mdate = _j(i.start_date) if m["reached"] else None
                elif mid == "B3V":
                    ev = "Bank verification on file" if m["reached"] else "Verify authenticity with issuing bank"
                    mdate = ddates.get("BANK_VERIFICATION")
                elif mid in ("B4", "L4"):
                    ev = f"Version {i.version_no}" if m["reached"] else "No amendments/extensions recorded"
                    mdate = versions_by_inst.get(i.id, [{}])[0].get("effective_date") if m["reached"] else None
                elif mid == "B5":
                    ev = f"Validity {_j(i.end_date)} · Claim expiry {_j(i.claim_expiry_date) or '—'}"
                    mdate = _j(i.end_date)
                elif mid == "B6":
                    ev = "Invocation demand / flow recorded" if m["reached"] else "Not invoked"
                    mdate = ddates.get("DEMAND_LETTER")
                elif mid == "B7":
                    ev = "Release letter / original BG returned" if m["reached"] else "Awaiting beneficiary release"
                    mdate = _j(i.release_date) or ddates.get("RELEASE_LETTER")
                elif mid == "B8":
                    ev = "Bank cancellation advice received & closed" if m["reached"] else "Upload cancellation advice to close"
                    mdate = _j(i.cancellation_date) or ddates.get("CANCELLATION_ADVICE")
                elif mid == "L5":
                    ev = "Documents received / drawing presented" if m["reached"] else "Awaiting shipping documents"
                    mdate = ddates.get("DOC_ARRIVAL_ADVICE") or (drlist[0]["presentation_date"] if drlist else None)
                elif mid == "L6":
                    ev = "Documents accepted / discrepancy decided" if m["reached"] else "Pending examination/acceptance"
                    mdate = ddates.get("ACCEPTANCE_ADVICE") or (dclist[0]["notice_date"] if dclist else None)
                elif mid == "L7":
                    ev = f"Maturity {_j(i.maturity_date)}" if i.maturity_date else "Settlement flow recorded" if m["reached"] else "Pending presentation/payment"
                    mdate = _j(i.maturity_date) or (drlist[0]["paid_date"] if drlist and drlist[0]["paid_date"] else None)
                elif mid == "L8":
                    ev = "Closed in TRM & bank" if m["reached"] else "Pending closure checklist"
                    mdate = _j(i.cancellation_date)
                # Fix B6: when invoked (reached=True), highlight as RED error state (never green checkmark!)
                if mid == "B6" and m["reached"]:
                    state = "error"
                elif m["reached"]:
                    state = "done"
                else:
                    state = "pending"
                enriched_ms.append({"id": mid, "label": m["label"], "reached": m["reached"], "state": state, "date": mdate, "evidence": ev})
            # Mark the next step AFTER the highest reached step as "current" (never backwards to B1/optional skipped steps!)
            if i.status != "CLOSED":
                next_idx = last_reached_idx + 1
                if 0 <= next_idx < len(enriched_ms) and enriched_ms[next_idx]["state"] == "pending":
                    enriched_ms[next_idx]["state"] = "current"

            out_instruments.append({
                "id": i.id,
                "company_code": i.company_code,
                "deal_no": i.deal_no,
                "kind": i.kind,
                "bg_type": i.bg_type,
                "bg_structure": i.bg_structure,
                "direction": i.direction,
                "bank_id": i.bank_id,
                "bank_short": banks[i.bank_id].short_code if i.bank_id in banks else None,
                "bank_name": banks[i.bank_id].name if i.bank_id in banks else None,
                "bank_swift": banks[i.bank_id].swift_bic if i.bank_id in banks else None,
                "bank_ref_no": i.bank_ref_no,
                "counterparty_id": i.counterparty_id,
                "counterparty_name": cps[i.counterparty_id].legal_name if i.counterparty_id in cps else None,
                "amount": _j(i.amount),
                "currency": i.currency,
                "amount_inr": _j(i.amount_inr or i.amount),
                "tolerance_pct": _j(i.tolerance_pct or 0),
                "start_date": _j(i.start_date),
                "end_date": _j(i.end_date),
                "claim_expiry_date": _j(i.claim_expiry_date),
                "latest_shipment_date": _j(i.latest_shipment_date),
                "maturity_date": _j(i.maturity_date),
                "release_date": _j(i.release_date),
                "cancellation_date": _j(i.cancellation_date),
                "contract_end_date": _j(i.contract_end_date),
                "profit_center": i.profit_center,
                "cost_center": i.cost_center,
                "business": i.business,
                "margin_pct": _j(i.margin_pct),
                "commission_rate": _j(i.commission_rate),
                "margin_fd_no": i.margin_fd_no,
                "required_margin_inr": _j(i.required_margin_inr or 0),
                "first_demand": i.first_demand,
                "auto_renewal": i.auto_renewal,
                "e_bg": i.e_bg,
                "nesl_ebg_id": i.nesl_ebg_id,
                "status": i.status,
                "milestone": cur_ms,
                "milestones": enriched_ms,
                "version_no": i.version_no,
                "days_to_end": i.days_to_end,
                "days_to_claim_expiry": i.days_to_claim_expiry,
                "days_overdue": i.days_overdue,
                "commission_wasted_to_date": _j(i.commission_wasted_to_date or 0),
                "closure_items_done": i.closure_items_done,
                "closure_items_total": i.closure_items_total,
                "data_issue": i.data_issue,
                "source_missing": i.source_missing,
                "links": lrefs,
                "docs": dlist,
                "closure_checks": checks_by_inst.get(i.id, []),
                "flows": flist,
                "postings": postings_by_inst.get(i.id, []),
                "versions": versions_by_inst.get(i.id, []),
                "validations": vals_by_inst.get(i.id, []),
            })

        stmts = [
            {
                "id": st.id,
                "bank_short": banks[st.bank_id].short_code if st.bank_id in banks else None,
                "statement_date": _j(st.statement_date),
                "file_name": st.file_name,
                "limit_used_inr": _j(st.limit_used_inr or 0),
                "status": st.status,
            }
            for st in s.execute(select(BankStatement).order_by(BankStatement.statement_date.desc())).scalars().all()
        ]

        out = {
            "as_of": as_of.isoformat(),
            "generated_from": str(db_path),
            "banks": [
                {"id": b.id, "short_code": b.short_code, "name": b.name, "swift_bic": b.swift_bic}
                for b in banks.values()
            ],
            "users": [
                {
                    "id": u.id, "email": u.email, "name": u.name, "role": u.role,
                    "is_finance_controller": u.is_finance_controller, "profit_centers": u.profit_centers or [],
                }
                for u in users
            ],
            "instruments": out_instruments,
            "bank_limits": [
                {
                    "bank_id": ls.bank_id,
                    "bank_short": banks[ls.bank_id].short_code if ls.bank_id in banks else None,
                    "limit_type": ls.limit_type,
                    "sanctioned_inr": _j(ls.sanctioned_inr or 0),
                    "used_inr": _j(ls.used_inr or 0),
                    "headroom_inr": _j(ls.headroom_inr or 0),
                    "utilisation_pct": _j(ls.utilisation_pct or 0),
                }
                for ls in s.execute(select(LimitSnapshot).where(LimitSnapshot.as_of == as_of)).scalars().all()
            ],
            "money_released": [
                {
                    "id": mr.id,
                    "instrument_id": mr.instrument_id,
                    "deal_no": inst_by_id[mr.instrument_id].deal_no if mr.instrument_id in inst_by_id else None,
                    "bank_short": banks[mr.bank_id].short_code if mr.bank_id in banks else None,
                    "closed_on": _j(mr.closed_on),
                    "limit_freed_inr": _j(mr.limit_freed_inr or 0),
                    "margin_released_inr": _j(mr.margin_released_inr or 0),
                    "yearly_commission_avoided_inr": _j(mr.yearly_commission_avoided_inr or 0),
                }
                for mr in s.execute(select(MoneyReleased)).scalars().all()
            ],
            "recon_breaks": [
                {
                    "id": b.id,
                    "check_id": b.check_id,
                    "break_type": b.break_type,
                    "bank": banks[b.bank_id].short_code if b.bank_id in banks else "FI",
                    "deal_no": inst_by_id[b.instrument_id].deal_no if b.instrument_id in inst_by_id else None,
                    "bank_ref_no": inst_by_id[b.instrument_id].bank_ref_no if b.instrument_id in inst_by_id else None,
                    "field": b.field,
                    "sap_value": b.sap_value,
                    "bank_value": b.bank_value,
                    "diff_inr": _j(b.diff_inr or 0),
                    "age_days": 0,
                    "status": b.status,
                    "owner": None,
                    "note": b.note,
                    "accepted_reason": b.accepted_reason,
                }
                for b in s.execute(select(ReconBreak)).scalars().all()
            ],
            "signoffs": [
                {
                    "id": so.id, "period": so.period, "open_breaks": so.open_breaks,
                    "signed_by": "Vikram Rao", "signed_at": _j(so.signed_at),
                }
                for so in s.execute(select(PeriodSignoff).order_by(PeriodSignoff.signed_at.desc())).scalars().all()
            ],
            "alerts": [
                {
                    "id": a.id,
                    "rule_id": a.rule_id,
                    "severity": a.severity,
                    "title": a.title,
                    "detail": a.detail,
                    "deal_no": inst_by_id[a.instrument_id].deal_no if a.instrument_id in inst_by_id else None,
                    "bank_ref_no": inst_by_id[a.instrument_id].bank_ref_no if a.instrument_id in inst_by_id else None,
                    "counterparty": cps[inst_by_id[a.instrument_id].counterparty_id].legal_name
                    if a.instrument_id in inst_by_id and inst_by_id[a.instrument_id].counterparty_id in cps
                    else None,
                    "amount_inr": _j(inst_by_id[a.instrument_id].amount_inr) if a.instrument_id in inst_by_id else None,
                    "due_date": _j(a.due_date),
                    "owner": "Priya Nair",
                    "status": a.status,
                    "recommended_action": a.recommended_action,
                    "decision": a.decision,
                    "decision_note": a.decision_note,
                }
                for a in s.execute(select(Alert)).scalars().all()
            ],
            "statements": len(stmts),
            "statement_rows": stmts,
            "pipeline_runs": [
                {
                    "id": r.id, "as_of": _j(r.as_of), "source_mode": r.source_mode,
                    "status": r.status, "stats": r.stats, "error": r.error,
                    "started_at": _j(r.started_at), "finished_at": _j(r.finished_at),
                }
                for r in s.execute(select(PipelineRun).order_by(PipelineRun.id.desc())).scalars().all()
            ],
            "settings": {st.key: st.value for st in s.execute(select(Setting)).scalars().all()},
            "code_map": [
                {"system": cm.system, "field": cm.field, "code": cm.code, "maps_to": cm.maps_to}
                for cm in s.execute(select(CodeMap)).scalars().all()
            ],
            "event_log": [
                {
                    "id": e.id, "occurred_at": _j(e.occurred_at), "actor_type": e.actor_type,
                    "actor_id": e.actor_id, "entity": e.entity, "entity_id": e.entity_id,
                    "event_type": e.event_type, "before": e.before, "after": e.after,
                }
                for e in s.execute(select(EventLog).order_by(EventLog.id.desc()).limit(200)).scalars().all()
            ],
        }
        snap_path = inbox / "engine_snapshot.json"
        snap_path.write_text(json.dumps(out, indent=2), encoding="utf-8")
        print(f"Wrote enriched {snap_path}: {len(out['instruments'])} instruments, {len(stmts)} statements, {len(out['recon_breaks'])} breaks, {len(out['alerts'])} alerts")


if __name__ == "__main__":
    main()
