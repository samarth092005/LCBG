"""Step 5 & 6: Derive status, milestones, party flow, limits, and validate instruments."""

from __future__ import annotations

import csv
import hashlib
import json
import smtplib
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from email.message import EmailMessage
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from lcbg_engine.alerts.engine import evaluate_alerts
from lcbg_engine.blockers import derive_blockers
from lcbg_engine.config_engine import evaluate_config_rules
from lcbg_engine.doc_checker import check_document
from lcbg_engine.simulator import write_sim_inbox
from lcbg_engine.db.models import (
    Alert,
    AppUser,
    Bank,
    BankAlias,
    BankStatement,
    BankStatementLine,
    BgReductionSchedule,
    BgShare,
    ChargeTariff,
    ClosureCheck,
    CodeMap,
    Counterparty,
    CustodyLog,
    DailyExposureSnapshot,
    Document,
    EventLog,
    FacilityLimit,
    FiPosting,
    Flow,
    FlowStep,
    FxRate,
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
    PipelineRun,
    ReconBreak,
    RequiredDocument,
    Setting,
    StampDutyRule,
    ValidationResult,
)
from lcbg_engine.db.session import get_engine, init_db, session_scope
from lcbg_engine.derive.calc import commission_for_period, inr_value, r2, required_margin
from lcbg_engine.derive.limits import compute_bank_limits
from lcbg_engine.derive.party_flow import derive_party_flow
from lcbg_engine.derive.status import (
    compute_money_released,
    compute_wasted_for_instrument,
    derive_closure_checklist,
    derive_milestones,
    derive_status,
)
from lcbg_engine.extract.excel_loader import ExcelSapLoader, load_bank_statement_file
from lcbg_engine.merge.merger import (
    merge_deals,
    merge_flows,
    merge_fx_rates,
    merge_links,
    merge_partners,
    merge_postings,
)
from lcbg_engine.normalise.normaliser import (
    DEFAULT_CODE_MAP,
    load_code_map,
    normalise_deal,
    normalise_flow,
    normalise_partner,
)
from lcbg_engine.reconcile.engine import reconcile_flows_and_postings, reconcile_statement
from lcbg_engine.stage.stager import stage_rows
from lcbg_engine.validate.rules import has_blocking_error, validate_instrument



from lcbg_engine.pipeline_steps.seed_and_helpers import _get_fx_map, _utcnow

def run_derive_and_validate(
    session: Session,
    run_id: int,
    as_of: date,
    settings: Dict[str, Any],
) -> Dict[str, int]:
    """Steps 6 & 7: validate V1-V24, derive status/milestones/closure/money_released/limits."""
    fx_map = _get_fx_map(session, as_of)
    banks = session.execute(select(Bank)).scalars().all()
    instruments = session.execute(select(Instrument)).scalars().all()
    fl_rows = session.execute(select(FacilityLimit)).scalars().all()

    docs_by_inst: Dict[int, Set[str]] = {}
    doc_dates_by_inst: Dict[int, Dict[str, date]] = {}
    for d in session.execute(select(Document)).scalars().all():
        if d.instrument_id:
            docs_by_inst.setdefault(d.instrument_id, set()).add(d.doc_type)
            if d.doc_date:
                doc_dates_by_inst.setdefault(d.instrument_id, {})[d.doc_type] = d.doc_date

    links_by_inst: Dict[int, List[str]] = {}
    for l in session.execute(select(Link)).scalars().all():
        if l.instrument_id:
            links_by_inst.setdefault(l.instrument_id, []).append(l.ref_no)

    drawings_by_inst: Dict[int, List[LcDrawing]] = {}
    for dr in session.execute(select(LcDrawing)).scalars().all():
        if dr.instrument_id:
            drawings_by_inst.setdefault(dr.instrument_id, []).append(dr)

    disc_by_inst: Dict[int, List[LcDiscrepancy]] = {}
    for dc in session.execute(select(LcDiscrepancy)).scalars().all():
        if dc.instrument_id:
            disc_by_inst.setdefault(dc.instrument_id, []).append(dc)

    flows_by_inst: Dict[int, List[Flow]] = {}
    for fl in session.execute(select(Flow)).scalars().all():
        if fl.instrument_id:
            flows_by_inst.setdefault(fl.instrument_id, []).append(fl)

    postings_by_inst: Dict[int, List[FiPosting]] = {}
    for p in session.execute(select(FiPosting)).scalars().all():
        if p.instrument_id:
            postings_by_inst.setdefault(p.instrument_id, []).append(p)

    versions_by_inst: Dict[int, List[InstrumentVersion]] = {}
    for v in session.execute(select(InstrumentVersion).order_by(InstrumentVersion.version_no.desc())).scalars().all():
        if v.instrument_id:
            versions_by_inst.setdefault(v.instrument_id, []).append(v)

    # Latest bank statement per bank for C2 ("not on latest bank statement")
    latest_stmt_by_bank: Dict[int, int] = {}
    for st in session.execute(select(BankStatement).order_by(BankStatement.statement_date.desc())).scalars().all():
        if st.bank_id and st.bank_id not in latest_stmt_by_bank:
            latest_stmt_by_bank[st.bank_id] = st.id
    insts_on_latest_stmt: Set[int] = set()
    if latest_stmt_by_bank:
        latest_stmt_ids = set(latest_stmt_by_bank.values())
        for ln in session.execute(select(BankStatementLine).where(BankStatementLine.statement_id.in_(latest_stmt_ids))).scalars().all():
            if ln.matched_instrument_id and (ln.status or "OPEN").upper() == "OPEN":
                insts_on_latest_stmt.add(ln.matched_instrument_id)

    # Existing closure checks & milestones
    all_existing_cc: Dict[int, Dict[str, ClosureCheck]] = {}
    for cc in session.execute(select(ClosureCheck)).scalars().all():
        if cc.instrument_id:
            all_existing_cc.setdefault(cc.instrument_id, {})[cc.item_code] = cc

    all_existing_ms: Dict[int, Dict[str, InstrumentMilestone]] = {}
    for ms in session.execute(select(InstrumentMilestone)).scalars().all():
        all_existing_ms.setdefault(ms.instrument_id, {})[ms.milestone_id] = ms

    # Recent alert decisions (for A15 non-renewal notice etc.)
    decided_by_inst: Dict[int, str] = {}
    for al in session.execute(select(Alert).where(Alert.decision.is_not(None))).scalars().all():
        if al.instrument_id and al.decision:
            decided_by_inst[al.instrument_id] = al.decision

    # Clear previous validation results for this run_id only
    session.execute(delete(ValidationResult).where(ValidationResult.run_id == run_id))

    seen_keys: Set[Tuple[str, str]] = set()
    val_count = 0
    blocking_count = 0
    inst_dicts: List[Dict[str, Any]] = []

    gst_rate = Decimal(str(settings.get("gst_rate", 0.18)))
    exp_days = int(settings.get("expiring_soon_days", 30))
    pay_days = int(settings.get("payment_due_status_days", 30))

    for inst in instruments:
        curr = (inst.currency or "INR").upper()
        fx = Decimal("1") if curr == "INR" else fx_map.get(curr)
        has_fx = fx is not None
        if has_fx:
            inst.amount_inr = inr_value(inst.amount, fx)
            if inst.margin_pct is not None and inst.direction == "ISSUED":
                inst.required_margin_inr = required_margin(inst.amount_inr, inst.margin_pct)
        else:
            # N-01: Never silently treat missing FX rate as 1 (e.g. USD 50,000 -> INR 50,000).
            inst.amount_inr = None
            inst.required_margin_inr = None
            inst.data_issue = True

        dset = docs_by_inst.get(inst.id, set())
        ddates = doc_dates_by_inst.get(inst.id, {})
        lset = links_by_inst.get(inst.id, [])
        flist = flows_by_inst.get(inst.id, [])
        plist = postings_by_inst.get(inst.id, [])
        drlist = drawings_by_inst.get(inst.id, [])
        dclist = disc_by_inst.get(inst.id, [])
        vlist = versions_by_inst.get(inst.id, [])
        existing_cc = all_existing_cc.get(inst.id, {})
        unposted = sum(1 for fl in flist if fl.category not in ("NOMINAL", "REMAINING_CREDIT") and not fl.posted)

        # Compute real payment / drawing / closure / FI facts (S1-S6, C1-C4)
        lc_payments = [
            Decimal(str(dr.paid_amount_inr or dr.amount_inr or 0))
            for dr in drlist
            if dr.paid_date is not None
        ]
        paid_total_inr = sum(lc_payments, Decimal("0"))
        has_unpaid_drawing = any(dr.paid_date is None for dr in drlist)
        fully_paid = bool(
            (drlist and not has_unpaid_drawing)
            or (inst.amount_inr and paid_total_inr >= Decimal(str(inst.amount_inr)))
        )
        # docs_pending: None if unknown (no drawings & not closed), True if unpaid/undecided drawing or shipment not yet past, False if all decided/paid
        if any(dc.decision == "PENDING" for dc in dclist):
            docs_pending: Optional[bool] = True
        elif drlist and not has_unpaid_drawing:
            docs_pending = False
        elif inst.end_date and as_of > inst.end_date and not drlist and "DOC_ARRIVAL_ADVICE" not in dset:
            docs_pending = False
        else:
            docs_pending = None

        margin_flows = [fl for fl in flist if fl.category == "MARGIN"]
        margin_released = bool(
            margin_flows
            and sum((Decimal(str(fl.amount or 0)) for fl in margin_flows), Decimal("0")) <= 0
        ) or ("MARGIN_RELEASE" in dset)
        sap_settled = str(inst.activity_status or "").upper() == "SETTLED"
        has_bank_stmt = bool(inst.bank_id and inst.bank_id in latest_stmt_by_bank)
        on_latest_stmt: Optional[bool] = (inst.id in insts_on_latest_stmt) if has_bank_stmt else None
        charge_after_cancel: Optional[bool] = (
            any(
                fl.category == "COMMISSION" and fl.due_date and inst.cancellation_date and fl.due_date > inst.cancellation_date
                for fl in flist
            )
            if inst.cancellation_date
            else None
        )
        fi_cl_removed = any(
            p.amount is not None and Decimal(str(p.amount)) == 0
            for p in plist
        ) if inst.cancellation_date else False
        boe_or_realised = bool(drlist) and all(
            (dr.boe_no is not None) if inst.kind == "IMPORT_LC" else (dr.realised_date is not None)
            for dr in drlist
        )
        unused_released = bool(sap_settled and not has_unpaid_drawing)
        verification_failed = ("VERIFICATION_FAILED" in dset)
        non_renewal_sent = decided_by_inst.get(inst.id) == "NON_RENEWAL"
        known_kind = inst.kind in (
            "ISSUED_BG", "RECEIVED_BG", "SBLC", "IMPORT_LC", "EXPORT_LC", "INLAND_LC"
        )

        # Manual closure flags carried from existing user-checked ClosureCheck rows
        manual_done = {code: bool(cc.done) for code, cc in existing_cc.items() if not cc.auto}

        first_dr = drlist[0] if drlist else None
        last_paid_dr = next((dr for dr in drlist if dr.paid_date), None)
        decided_dc = next((dc for dc in dclist if dc.decision in ("WAIVED", "REJECTED")), None)

        inst_d: Dict[str, Any] = {
            "id": inst.id,
            "company_code": inst.company_code,
            "deal_no": inst.deal_no,
            "kind": inst.kind,
            "product_type": inst.product_type,
            "transaction_type": inst.transaction_type,
            "direction": inst.direction,
            "bank_id": inst.bank_id,
            "counterparty_id": inst.counterparty_id,
            "bank_ref_no": inst.bank_ref_no,
            "amount": inst.amount,
            "currency": curr,
            "amount_inr": inst.amount_inr,
            "tolerance_pct": inst.tolerance_pct or Decimal("0"),
            "paid_amount_inr": paid_total_inr if paid_total_inr > 0 else (inst.paid_amount_inr or Decimal("0")),
            "accepted_not_paid_inr": inst.accepted_not_paid_inr or Decimal("0"),
            "invoked_paid_inr": inst.invoked_paid_inr or Decimal("0"),
            "start_date": inst.start_date,
            "end_date": inst.end_date,
            "claim_expiry_date": inst.claim_expiry_date,
            "latest_shipment_date": inst.latest_shipment_date,
            "presentation_days": inst.presentation_days,
            "usance_days": inst.usance_days or 0,
            "maturity_date": inst.maturity_date,
            "release_date": inst.release_date,
            "cancellation_date": inst.cancellation_date,
            "contract_end_date": inst.contract_end_date,
            "profit_center": inst.profit_center,
            "commission_rate": inst.commission_rate,
            "required_margin_inr": inst.required_margin_inr or Decimal("0"),
            "auto_renewal": inst.auto_renewal,
            "final_expiry_date": inst.final_expiry_date,
            "non_renewal_notice_days": inst.non_renewal_notice_days,
            "non_renewal_notice_sent": non_renewal_sent,
            "bg_structure": inst.bg_structure,
            "e_bg": inst.e_bg,
            "nesl_ebg_id": inst.nesl_ebg_id,
            "sfms_advised": inst.sfms_advised,
            "closed_reason": inst.closed_reason,
            "activity_status": inst.activity_status,
            "created_by": inst.created_by,
            "checked_by": inst.checked_by,
            "requested": bool(lset) or str(inst.activity_status or "").upper() in ("ORDER", "CONTRACT", "SETTLED"),
            "version_no": inst.version_no,
            "last_version_date": vlist[0].effective_date if vlist else None,
            "links": lset,
            "docs": dset,
            "doc_dates": ddates,
            "doc_types": list(dset),
            "issued": bool(inst.bank_ref_no),
            "has_commission_flow": any(fl.category == "COMMISSION" for fl in flist),
            "has_margin_flow": any(fl.category == "MARGIN" for fl in flist),
            "has_invocation_flow": any(fl.category == "INVOCATION" for fl in flist),
            "has_settlement_flow": any(fl.category == "SETTLEMENT" for fl in flist) or bool(last_paid_dr),
            "has_gr_date": bool(drlist),
            "first_drawing_date": first_dr.presentation_date if first_dr else None,
            "first_bl_no": first_dr.bl_no if first_dr else None,
            "last_paid_date": last_paid_dr.paid_date if last_paid_dr else None,
            "discrepancy_decided": decided_dc is not None,
            "discrepancy_date": decided_dc.notice_date if decided_dc else None,
            "discrepancy_decision": decided_dc.decision if decided_dc else None,
            "fully_paid": fully_paid,
            "docs_pending": docs_pending,
            "margin_released": margin_released,
            "sap_settled": sap_settled,
            "has_bank_statement": has_bank_stmt,
            "on_latest_statement": on_latest_stmt,
            "charge_after_cancel": charge_after_cancel,
            "fi_cl_removed": fi_cl_removed,
            "boe_or_realised": boe_or_realised,
            "unused_released": unused_released,
            "verification_failed": verification_failed,
            "obligation_done": manual_done.get("BG_1", False) or manual_done.get("RBG_1", False),
            "original_returned": manual_done.get("RBG_2", False) or ("ORIGINAL_RETURNED" in dset),
            "no_default_confirmed": manual_done.get("RBG_4", False),
            "b8_closed": inst.closed_reason in ("NORMAL", "EXPIRED_UNUSED", "CANCELLED_UNUSED", "REPLACED", "REVERSED_IN_SAP"),
            "l8_closed": inst.closed_reason in ("NORMAL", "EXPIRED_UNUSED", "CANCELLED_UNUSED", "REPLACED", "REVERSED_IN_SAP"),
            "closure_complete": False,
        }

        # Derive closure checklist first so M8 can gate B8/L8 on checklist completion
        items = derive_closure_checklist(inst_d, dset, as_of)
        done_cnt = 0
        for item in items:
            cc = existing_cc.get(item["code"])
            if cc is None:
                cc = ClosureCheck(
                    instrument_id=inst.id,
                    item_code=item["code"],
                    item_label=item["label"],
                    done=bool(item["done"]),
                    auto=bool(item["auto"]),
                )
                session.add(cc)
                existing_cc[item["code"]] = cc
            elif item["auto"] or item["code"] in ("BG_2", "RBG_2"):
                # L-UI2: evidence-derived items refresh from live docs every run!
                cc.done = bool(item["done"])
            if cc.done:
                done_cnt += 1
        inst.closure_items_done = done_cnt
        inst.closure_items_total = len(items)
        inst_d["closure_complete"] = (len(items) > 0 and done_cnt == len(items))

        # Two-track gated milestones (M2, M4, M8)
        milestone, ms_rows = derive_milestones(inst_d, dset, as_of)
        ooo_ids = [m["id"] for m in ms_rows if m.get("out_of_order")]
        inst_d["out_of_order_milestones"] = ooo_ids

        # Persist instrument_milestone rows & emit event_log on transitions (M2, M9)
        prev_ms_map = all_existing_ms.get(inst.id, {})
        for m in ms_rows:
            prev_row = prev_ms_map.get(m["id"])
            if prev_row is None:
                session.add(InstrumentMilestone(
                    instrument_id=inst.id,
                    milestone_id=m["id"],
                    label=m["label"],
                    track=m["track"],
                    reached=bool(m["reached"]),
                    reached_on=m["reached_on"],
                    evidence_type=m["evidence_type"],
                    evidence_ref=m["evidence_ref"],
                    source=m["source"],
                    out_of_order=bool(m["out_of_order"]),
                ))
            else:
                changed = (prev_row.reached != bool(m["reached"])) or (prev_row.out_of_order != bool(m["out_of_order"]))
                prev_row.label = m["label"]
                prev_row.track = m["track"]
                prev_row.reached = bool(m["reached"])
                prev_row.reached_on = m["reached_on"]
                prev_row.evidence_type = m["evidence_type"]
                prev_row.evidence_ref = m["evidence_ref"]
                prev_row.source = m["source"]
                prev_row.out_of_order = bool(m["out_of_order"])
                if changed:
                    session.add(EventLog(
                        actor_type="ENGINE",
                        actor_id="derive_milestones",
                        entity="instrument_milestone",
                        entity_id=f"{inst.id}:{m['id']}",
                        event_type="MILESTONE_CHANGED",
                        after={"deal_no": inst.deal_no, "milestone": m["id"], "reached": m["reached"], "out_of_order": m["out_of_order"]},
                    ))

        # Validation V1-V24 (VL1-VL5)
        findings = validate_instrument(
            inst_d,
            as_of=as_of,
            seen_deal_keys=seen_keys,
            has_fx_rate=has_fx,
            known_kind=known_kind,
            lc_payments=lc_payments,
            unposted_flows=unposted,
            settings=settings,
        )
        for f in findings:
            session.add(ValidationResult(
                run_id=run_id,
                instrument_id=inst.id,
                rule_id=f.rule_id,
                severity=f.severity,
                message=f.message,
            ))
            val_count += 1

        is_blocked = has_blocking_error(findings) or verification_failed
        if is_blocked:
            blocking_count += 1
        inst.data_issue = is_blocked

        old_status = inst.status
        old_ms = inst.milestone
        if old_status == "MISSING_IN_SAP" or inst.source_missing:
            # Preserve MISSING_IN_SAP set by merge step; never re-derive deleted SAP deals back to ACTIVE.
            continue
        status = derive_status(
            inst_d,
            as_of=as_of,
            has_blocking_validation=is_blocked,
            milestone=milestone,
            docs=dset,
            expiring_soon_days=exp_days,
            payment_due_days=pay_days,
        )
        inst.milestone = milestone
        inst.status = status
        if old_status != status or old_ms != milestone:
            session.add(EventLog(
                actor_type="ENGINE",
                actor_id="derive_status",
                entity="instrument",
                entity_id=str(inst.id),
                event_type="STATUS_CHANGED",
                before={"status": old_status, "milestone": old_ms},
                after={"deal_no": inst.deal_no, "status": status, "milestone": milestone},
            ))

        inst.days_to_end = (inst.end_date - as_of).days if inst.end_date else None
        inst.days_to_claim_expiry = (inst.claim_expiry_date - as_of).days if inst.claim_expiry_date else None
        inst.days_overdue = (
            max(0, (as_of - inst.claim_expiry_date).days)
            if status == "OVERDUE_FOR_CLOSURE" and inst.claim_expiry_date
            else 0
        )
        inst.commission_wasted_to_date = compute_wasted_for_instrument(inst_d, status, as_of, gst_rate=gst_rate)
        inst.derived_at = _utcnow()

        # Money released (idempotent: once per instrument)
        if status == "CLOSED":
            mr_exists = session.execute(
                select(MoneyReleased).where(MoneyReleased.instrument_id == inst.id)
            ).scalar_one_or_none()
            if mr_exists is None:
                mr = compute_money_released(inst_d, as_of, gst_rate=gst_rate)
                if mr:
                    session.add(MoneyReleased(
                        instrument_id=inst.id,
                        bank_id=inst.bank_id,
                        closed_on=mr["closed_on"],
                        limit_freed_inr=mr["limit_freed_inr"],
                        margin_released_inr=mr["margin_released_inr"],
                        yearly_commission_avoided_inr=mr["yearly_commission_avoided_inr"],
                    ))

        inst_d["status"] = status
        inst_d["milestone"] = milestone
        inst_dicts.append(inst_d)

    # Limit snapshots (persisted for as_of)
    bank_dicts = [{"id": b.id, "short_code": b.short_code} for b in banks]
    fl_dicts = [
        {
            "bank_id": fl.bank_id,
            "limit_type": fl.limit_type,
            "sanctioned_inr": fl.sanctioned_inr,
            "interchangeable": fl.interchangeable,
            "interchange_cap_inr": fl.interchange_cap_inr,
            "sblc_bucket": fl.sblc_bucket,
        }
        for fl in fl_rows
    ]
    snaps = compute_bank_limits(
        bank_dicts,
        fl_dicts,
        inst_dicts,
        count_tolerance=bool(settings.get("limit_count_tolerance", True)),
        default_sblc_bucket=str(settings.get("sblc_limit_bucket", "BG")),
    )
    for s in snaps:
        existing_ls = session.execute(
            select(LimitSnapshot).where(
                LimitSnapshot.as_of == as_of,
                LimitSnapshot.bank_id == s["bank_id"],
                LimitSnapshot.limit_type == s["limit_type"],
            )
        ).scalar_one_or_none()
        if existing_ls is None:
            session.add(LimitSnapshot(
                as_of=as_of,
                bank_id=s["bank_id"],
                limit_type=s["limit_type"],
                sanctioned_inr=s["sanctioned_inr"],
                used_inr=s["used_inr"],
                headroom_inr=s["headroom_inr"],
                utilisation_pct=s["utilisation_pct"],
            ))
        else:
            existing_ls.sanctioned_inr = s["sanctioned_inr"]
            existing_ls.used_inr = s["used_inr"]
            existing_ls.headroom_inr = s["headroom_inr"]
            existing_ls.utilisation_pct = s["utilisation_pct"]

    # Persist party-flow swimlane steps, required documents & party checks (Spec §6)
    bank_by_id_pf = {b.id: {"swift_bic": b.swift_bic, "ifsc": b.ifsc, "short_code": b.short_code} for b in banks}
    snap_by_key = {(s["bank_id"], s["limit_type"]): s for s in snaps}
    fl_valid_by_key: Dict[Tuple[int, str], date] = {}
    for fl in fl_rows:
        if fl.bank_id and fl.valid_to:
            fl_valid_by_key[(fl.bank_id, fl.limit_type)] = fl.valid_to
    docs_raw_by_inst: Dict[int, List[Dict[str, Any]]] = {}
    for d in session.execute(select(Document)).scalars().all():
        if d.instrument_id:
            docs_raw_by_inst.setdefault(d.instrument_id, []).append({
                "id": d.id,
                "doc_type": d.doc_type,
                "doc_date": d.doc_date,
                "state": d.state or "RECEIVED",
                "reject_reason": d.reject_reason,
            })
    existing_checks_ov: Dict[Tuple[int, str], Tuple[str, str]] = {}
    for pc in session.execute(select(PartyCheck).where(PartyCheck.override_by.is_not(None))).scalars().all():
        if pc.override_by:
            existing_checks_ov[(pc.instrument_id, pc.code)] = (pc.override_by, pc.override_reason or "")
    existing_fs_map: Dict[Tuple[int, str], FlowStep] = {
        (fs.instrument_id, fs.step_id): fs for fs in session.execute(select(FlowStep)).scalars().all()
    }
    existing_rd_map: Dict[Tuple[int, str], RequiredDocument] = {
        (rd.instrument_id, rd.doc_type): rd for rd in session.execute(select(RequiredDocument)).scalars().all()
    }
    existing_pc_map: Dict[Tuple[int, str, str], PartyCheck] = {
        (pc.instrument_id, pc.step_id, pc.code): pc for pc in session.execute(select(PartyCheck)).scalars().all()
    }
    for inst_d in inst_dicts:
        iid = inst_d["id"]
        bid = inst_d.get("bank_id")
        ltype = "BG" if inst_d["kind"] in ("ISSUED_BG", "RECEIVED_BG", "SBLC") else "LC"
        snap = snap_by_key.get((bid, ltype)) if bid else None
        inst_ov = {code: val for (oi, code), val in existing_checks_ov.items() if oi == iid}
        plist_pf = postings_by_inst.get(iid, [])
        flist_pf = flows_by_inst.get(iid, [])
        inst_d["has_margin_posting"] = any(fl.category == "MARGIN" and fl.posted for fl in flist_pf) or bool(plist_pf and any(fl.category == "MARGIN" for fl in flist_pf))
        inst_d["has_commission_posting"] = any(fl.category == "COMMISSION" and fl.posted for fl in flist_pf)
        inst_d["has_margin_debit"] = bool(inst_d["has_margin_posting"] and inst_d.get("has_bank_statement"))
        inst_d["has_discrepancy"] = bool(disc_by_inst.get(iid))
        pf = derive_party_flow(
            inst_d,
            docs=docs_raw_by_inst.get(iid, []),
            as_of=as_of,
            bank_info=bank_by_id_pf.get(bid) if bid else None,
            sanction_valid_to=fl_valid_by_key.get((bid, ltype)) if bid else None,
            limit_headroom_inr=snap["headroom_inr"] if snap else None,
            limit_util_pct=snap["utilisation_pct"] if snap else None,
            overrides=inst_ov,
        )
        for rd in pf["required_documents"]:
            row = existing_rd_map.get((iid, rd["doc_type"]))
            if row is None:
                row = RequiredDocument(instrument_id=iid, doc_type=rd["doc_type"], label=rd["label"], copies=rd["copies"])
                session.add(row)
                existing_rd_map[(iid, rd["doc_type"])] = row
            row.label = rd["label"]
            row.copies = rd["copies"]
            row.due_date = rd["due_date"]
            row.state = rd["state"]
            row.document_id = rd["document_id"]
            row.reject_reason = rd["reject_reason"]
        for c in pf["party_checks"]:
            row = existing_pc_map.get((iid, c["step_id"], c["code"]))
            if row is None:
                row = PartyCheck(instrument_id=iid, step_id=c["step_id"], code=c["code"], party=c["party"], label=c["label"])
                session.add(row)
                existing_pc_map[(iid, c["step_id"], c["code"])] = row
            row.party = c["party"]
            row.label = c["label"]
            row.status = c["status"]
            row.detail = c["detail"]
            row.as_of = c["as_of"]
        for stp in pf["steps"]:
            row = existing_fs_map.get((iid, stp["step_id"]))
            if row is None:
                row = FlowStep(instrument_id=iid, step_id=stp["step_id"], label=stp["label"], lane=stp["lane"])
                session.add(row)
                existing_fs_map[(iid, stp["step_id"])] = row
            row.label = stp["label"]
            row.lane = stp["lane"]
            row.track = stp["track"]
            row.step_order = stp["step_order"]
            row.step_type = stp["step_type"]
            row.requires_checker = stp["requires_checker"]
            row.state = stp["state"]
            row.waiting_on_party = stp["waiting_on_party"]
            row.waiting_on_detail = stp["waiting_on_detail"]
            row.due_date = stp["due_date"]
            row.reached_on = stp["reached_on"]
            row.evidence_ids = stp["evidence_ids"]
            row.checks_json = stp["checks_json"]

    # Daily exposure snapshot
    exp_agg: Dict[Tuple[int, str], Tuple[Decimal, int]] = {}
    for inst in instruments:
        if inst.status in ("CLOSED", "DATA_ISSUE") or not inst.bank_id:
            continue
        k = (inst.bank_id, inst.kind)
        prev_amt, prev_cnt = exp_agg.get(k, (Decimal("0"), 0))
        exp_agg[k] = (prev_amt + Decimal(str(inst.amount_inr or 0)), prev_cnt + 1)
    for (bid, kind), (exp_inr, cnt) in exp_agg.items():
        ex = session.get(DailyExposureSnapshot, (as_of, bid, kind))
        if ex is None:
            session.add(DailyExposureSnapshot(as_of=as_of, bank_id=bid, kind=kind, exposure_inr=r2(exp_inr), count=cnt))
        else:
            ex.exposure_inr = r2(exp_inr)
            ex.count = cnt

    session.flush()
    return {"validations": val_count, "blocking": blocking_count, "limit_snapshots": len(snaps)}


