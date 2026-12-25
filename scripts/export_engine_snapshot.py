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
    BgReductionSchedule,
    BgShare,
    ChargeTariff,
    ClosureCheck,
    CodeMap,
    Counterparty,
    CustodyLog,
    Document,
    EventLog,
    FiPosting,
    Flow,
    FlowStep,
    HolidayCalendar,
    Instrument,
    InstrumentMilestone,
    InstrumentRelation,
    InstrumentVersion,
    LcDiscrepancy,
    LcDrawing,
    LcTransfer,
    LimitSnapshot,
    Link,
    MoneyReleased,
    PartyCheck,
    PeriodSignoff,
    PipelineRun,
    ReconBreak,
    RequiredDocument,
    Setting,
    ValidationResult,
)
from lcbg_engine.db.session import get_engine, session_scope
from lcbg_engine.derive.party_flow import get_lanes_for_kind
from lcbg_engine.derive.status import derive_milestones
from lcbg_engine.derive.v2_wire import build_v2_enrichment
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
                    "presentation_no": dr.presentation_no,
                    "presentation_date": _j(dr.presentation_date),
                    "shipment_date": _j(dr.shipment_date),
                    "bl_no": dr.bl_no,
                    "amount": _j(dr.amount),
                    "currency": dr.currency,
                    "paid_date": _j(dr.paid_date),
                    "boe_no": dr.boe_no,
                    "realised_date": _j(dr.realised_date),
                })

        disc_by_inst: dict[int, list[dict]] = {}
        for dc in s.execute(select(LcDiscrepancy)).scalars().all():
            if dc.instrument_id:
                disc_by_inst.setdefault(dc.instrument_id, []).append({
                    "presentation_no": dc.presentation_no,
                    "decision": dc.decision,
                    "notice_date": _j(dc.notice_date),
                    "discrepancies": dc.discrepancies,
                    "reason": dc.reason,
                })

        transfers_by_inst: dict[int, list[dict]] = {}
        for tf in s.execute(select(LcTransfer)).scalars().all():
            if tf.instrument_id:
                transfers_by_inst.setdefault(tf.instrument_id, []).append({
                    "second_beneficiary": tf.second_beneficiary,
                    "amount": _j(tf.amount),
                    "transfer_date": _j(tf.transfer_date),
                    "note": tf.note,
                })

        reductions_by_inst: dict[int, list[dict]] = {}
        for rd in s.execute(select(BgReductionSchedule)).scalars().all():
            if rd.instrument_id:
                reductions_by_inst.setdefault(rd.instrument_id, []).append({
                    "due_date": _j(rd.due_date),
                    "milestone": rd.milestone,
                    "new_amount": _j(rd.new_amount),
                    "status": rd.status,
                })

        relations_by_inst: dict[int, list[dict]] = {}
        for rel in s.execute(select(InstrumentRelation)).scalars().all():
            if rel.from_instrument_id:
                relations_by_inst.setdefault(rel.from_instrument_id, []).append({
                    "direction": "OUT",
                    "related_deal_no": inst_by_id[rel.to_instrument_id].deal_no if rel.to_instrument_id in inst_by_id else None,
                    "relation": rel.relation,
                })
            if rel.to_instrument_id:
                relations_by_inst.setdefault(rel.to_instrument_id, []).append({
                    "direction": "IN",
                    "related_deal_no": inst_by_id[rel.from_instrument_id].deal_no if rel.from_instrument_id in inst_by_id else None,
                    "relation": rel.relation,
                })

        shares_by_inst: dict[int, list[dict]] = {}
        for sh in s.execute(select(BgShare)).scalars().all():
            if sh.instrument_id:
                shares_by_inst.setdefault(sh.instrument_id, []).append({
                    "bank_short": banks[sh.bank_id].short_code if sh.bank_id in banks else None,
                    "share_pct": _j(sh.share_pct),
                    "share_amount": _j(sh.share_amount),
                    "bank_ref_no": sh.bank_ref_no,
                })

        custody_by_inst: dict[int, list[dict]] = {}
        for cl in s.execute(select(CustodyLog)).scalars().all():
            if cl.instrument_id:
                custody_by_inst.setdefault(cl.instrument_id, []).append({
                    "holder": cl.holder,
                    "since": _j(cl.since),
                    "note": cl.note,
                })

        ms_by_inst: dict[int, list[dict]] = {}
        for ms in s.execute(select(InstrumentMilestone).order_by(InstrumentMilestone.id.asc())).scalars().all():
            ms_by_inst.setdefault(ms.instrument_id, []).append({
                "id": ms.milestone_id,
                "label": ms.label,
                "track": ms.track,
                "reached": bool(ms.reached),
                "reached_on": _j(ms.reached_on),
                "evidence_type": ms.evidence_type,
                "evidence_ref": ms.evidence_ref,
                "source": ms.source,
                "out_of_order": bool(ms.out_of_order),
            })

        fs_by_inst: dict[int, list[dict]] = {}
        for fs in s.execute(select(FlowStep).order_by(FlowStep.step_order.asc())).scalars().all():
            fs_by_inst.setdefault(fs.instrument_id, []).append({
                "step_id": fs.step_id,
                "label": fs.label,
                "lane": fs.lane,
                "track": fs.track,
                "step_order": fs.step_order,
                "step_type": fs.step_type,
                "requires_checker": bool(fs.requires_checker),
                "state": fs.state,
                "waiting_on_party": fs.waiting_on_party,
                "waiting_on_detail": fs.waiting_on_detail,
                "due_date": _j(fs.due_date),
                "reached_on": _j(fs.reached_on),
                "evidence_ids": fs.evidence_ids or [],
                "checks": fs.checks_json or [],
                "override_by": fs.override_by,
                "override_reason": fs.override_reason,
            })

        rd_by_inst: dict[int, list[dict]] = {}
        for rd in s.execute(select(RequiredDocument).order_by(RequiredDocument.id.asc())).scalars().all():
            rd_by_inst.setdefault(rd.instrument_id, []).append({
                "doc_type": rd.doc_type,
                "label": rd.label,
                "copies": rd.copies,
                "due_date": _j(rd.due_date),
                "state": rd.state,
                "document_id": rd.document_id,
                "reject_reason": rd.reject_reason,
            })

        pc_by_inst: dict[int, list[dict]] = {}
        for pc in s.execute(select(PartyCheck).order_by(PartyCheck.id.asc())).scalars().all():
            pc_by_inst.setdefault(pc.instrument_id, []).append({
                "step_id": pc.step_id,
                "code": pc.code,
                "party": pc.party,
                "label": pc.label,
                "status": pc.status,
                "detail": pc.detail,
                "override_by": pc.override_by,
                "override_reason": pc.override_reason,
            })

        out_instruments = []
        for i in insts:
            dlist = docs_by_inst.get(i.id, [])
            flist = flows_by_inst.get(i.id, [])
            lrefs = links_by_inst.get(i.id, [])
            raw_ms = ms_by_inst.get(i.id, [])
            # Compute display state from persisted DB milestones (no re-derivation in snapshot exporter!)
            enriched_ms = []
            current_assigned = False
            for m in raw_ms:
                is_main = m["track"] == "MAIN"
                if m["out_of_order"] or (m["id"] == "B6" and m["reached"]):
                    state = "error"
                elif m["reached"]:
                    state = "done"
                elif is_main and not current_assigned and i.status != "CLOSED":
                    state = "current"
                    current_assigned = True
                else:
                    state = "pending"
                ev_parts = [p for p in [m["evidence_type"], m["evidence_ref"]] if p]
                ev_str = " · ".join(ev_parts) if ev_parts else ("Out of order evidence" if m["out_of_order"] else "Pending")
                enriched_ms.append({
                    **m,
                    "state": state,
                    "date": m["reached_on"],
                    "evidence": ev_str,
                })
            cur_ms = i.milestone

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
                "drawings": drawings_by_inst.get(i.id, []),
                "discrepancies": disc_by_inst.get(i.id, []),
                "transfers": transfers_by_inst.get(i.id, []),
                "reductions": reductions_by_inst.get(i.id, []),
                "relations": relations_by_inst.get(i.id, []),
                "shares": shares_by_inst.get(i.id, []),
                "custody": custody_by_inst.get(i.id, []),
                "flow": {
                    "lanes": get_lanes_for_kind(i.kind),
                    "steps": fs_by_inst.get(i.id, []),
                    "required_documents": rd_by_inst.get(i.id, []),
                    "party_checks": pc_by_inst.get(i.id, []),
                    "next_action": next(
                        (
                            {
                                "step_id": stp["step_id"],
                                "label": stp["label"],
                                "waiting_on_party": stp["waiting_on_party"],
                                "waiting_on_detail": stp["waiting_on_detail"],
                                "state": stp["state"],
                            }
                            for stp in fs_by_inst.get(i.id, [])
                            if stp["track"] == "MAIN" and stp["state"] not in ("DONE", "SKIPPED")
                        ),
                        None,
                    ),
                },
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

        # CFO stuck-money summary (Spec §8.2)
        waiting_groups = {"bank": {"count": 0, "amount_inr": 0.0, "margin_inr": 0.0}, "us": {"count": 0, "amount_inr": 0.0, "margin_inr": 0.0}, "counterparty": {"count": 0, "amount_inr": 0.0, "margin_inr": 0.0}}
        by_step: dict[str, dict] = {}
        stuck_items: list[dict] = []
        for oi in out_instruments:
            if oi["status"] == "CLOSED":
                continue
            na = (oi.get("flow") or {}).get("next_action")
            if not na:
                continue
            wp = str(na.get("waiting_on_party") or "").lower()
            bucket = "bank" if "bank" in wp else ("us" if any(k in wp for k in ("buyer", "applicant", "our company")) and oi["direction"] == "ISSUED" else "counterparty")
            if oi["kind"] == "RECEIVED_BG" and "our company" in wp:
                bucket = "us"
            amt = float(oi.get("amount_inr") or 0)
            mgn = float(oi.get("required_margin_inr") or 0)
            waiting_groups[bucket]["count"] += 1
            waiting_groups[bucket]["amount_inr"] += amt
            waiting_groups[bucket]["margin_inr"] += mgn
            sk = f"{na['step_id']} {na['label']}"
            entry = by_step.setdefault(sk, {"step_id": na["step_id"], "label": na["label"], "count": 0, "amount_inr": 0.0})
            entry["count"] += 1
            entry["amount_inr"] += amt
            stuck_items.append({
                "id": oi["id"],
                "deal_no": oi["deal_no"],
                "bank_short": oi["bank_short"],
                "kind": oi["kind"],
                "step_id": na["step_id"],
                "step_label": na["label"],
                "waiting_on": na["waiting_on_party"],
                "detail": na["waiting_on_detail"],
                "state": na["state"],
                "amount_inr": amt,
                "margin_inr": mgn,
            })
        stuck_items.sort(key=lambda x: x["amount_inr"], reverse=True)

        bank_list = [
            {"id": b.id, "short_code": b.short_code, "name": b.name, "swift_bic": b.swift_bic}
            for b in banks.values()
        ]
        real_breaks_list = [
            {
                "id": b.id,
                "check_id": b.check_id,
                "break_type": b.break_type,
                "bank": banks[b.bank_id].short_code if b.bank_id in banks else "FI",
                "deal_no": inst_by_id[b.instrument_id].deal_no if b.instrument_id in inst_by_id else None,
                "sap_value": b.sap_value,
                "bank_value": b.bank_value,
                "diff_inr": _j(b.diff_inr or 0),
                "status": b.status,
            }
            for b in s.execute(select(ReconBreak)).scalars().all()
        ]
        v2_data = build_v2_enrichment(
            out_instruments,
            bank_list,
            as_of=as_of,
            statement_rows=stmts,
            recon_breaks=real_breaks_list,
        )

        out = {
            "as_of": as_of.isoformat(),
            "generated_from": str(db_path),
            "tasks": v2_data["tasks"],
            "money_breaks": v2_data["money_breaks"],
            "period_tieouts": v2_data["period_tieouts"],
            "cfo_flow_summary": {
                "waiting": waiting_groups,
                "by_step": sorted(by_step.values(), key=lambda x: x["amount_inr"], reverse=True),
                "top_stuck": stuck_items[:10],
            },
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
