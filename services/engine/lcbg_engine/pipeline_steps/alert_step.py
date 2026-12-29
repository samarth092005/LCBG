"""Step 8: Alert evaluation, decision suppression, escalation, and persistence."""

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



from lcbg_engine.pipeline_steps.seed_and_helpers import _utcnow

def run_alert_persistence(
    session: Session,
    as_of: date,
    settings: Dict[str, Any],
) -> Dict[str, int]:
    """Step 9: evaluate A1-A24, persist deduplicated live alerts, auto-resolve cleared ones."""
    instruments = session.execute(select(Instrument)).scalars().all()
    banks_by_id = {b.id: b for b in session.execute(select(Bank)).scalars().all()}
    docs_by_inst: Dict[int, List[str]] = {}
    for d in session.execute(select(Document)).scalars().all():
        if d.instrument_id:
            docs_by_inst.setdefault(d.instrument_id, []).append(d.doc_type)

    # Pre-compute N3 cross-table alert signals
    missed_red_ids: Set[int] = {
        r.instrument_id
        for r in session.execute(select(BgReductionSchedule)).scalars().all()
        if r.instrument_id and (r.status == "MISSED" or (r.due_date and r.due_date < as_of and r.applied_version_no is None))
    }
    bid_replaced_ids: Set[int] = {
        rel.from_instrument_id
        for rel in session.execute(select(InstrumentRelation).where(InstrumentRelation.relation == "BID_TO_PERFORMANCE")).scalars().all()
        if rel.from_instrument_id
    }
    boe_pending_by_inst: Dict[int, int] = {}
    real_overdue_ids: Set[int] = set()
    overdue_mat_by_inst: Dict[int, date] = {}
    for dr in session.execute(select(LcDrawing)).scalars().all():
        if not dr.instrument_id:
            continue
        if dr.paid_date and not dr.boe_no:
            days = (as_of - dr.paid_date).days
            boe_pending_by_inst[dr.instrument_id] = max(boe_pending_by_inst.get(dr.instrument_id, 0), days)
        if dr.maturity_date and not dr.realised_date and (as_of - dr.maturity_date).days > 30:
            real_overdue_ids.add(dr.instrument_id)
        if dr.maturity_date and not dr.paid_date and dr.maturity_date < as_of:
            overdue_mat_by_inst[dr.instrument_id] = dr.maturity_date

    # Pre-compute recent alert decisions (L1/L4: suppress re-firing decided alerts)
    decided_by_inst: Dict[int, str] = {}
    for al in session.execute(select(Alert).where(Alert.decision.is_not(None))).scalars().all():
        if al.instrument_id and al.decision:
            decided_by_inst[al.instrument_id] = al.decision

    # Pre-compute fully_paid / has_presentation from drawings
    paid_inst_ids: Set[int] = set()
    pres_inst_ids: Set[int] = set()
    for dr in session.execute(select(LcDrawing)).scalars().all():
        if dr.instrument_id:
            pres_inst_ids.add(dr.instrument_id)
            if dr.paid_date:
                paid_inst_ids.add(dr.instrument_id)

    inst_dicts = []
    for i in instruments:
        mat_date = i.maturity_date or overdue_mat_by_inst.get(i.id)
        ship_date = i.latest_shipment_date
        revolving = i.revolving
        rev_count = i.revolve_count
        rev_used = i.revolutions_used
        ver_failed = "VERIFICATION_FAILED" in set(docs_by_inst.get(i.id, []))

        inst_dicts.append({
            "id": i.id,
            "deal_no": i.deal_no,
            "bank_ref_no": i.bank_ref_no,
            "bank_id": i.bank_id,
            "kind": i.kind,
            "status": i.status,
            "doc_types": docs_by_inst.get(i.id, []),
            "start_date": i.start_date,
            "end_date": i.end_date,
            "claim_expiry_date": i.claim_expiry_date,
            "latest_shipment_date": ship_date,
            "release_date": i.release_date,
            "maturity_date": mat_date,
            "auto_renewal": i.auto_renewal,
            "non_renewal_notice_days": i.non_renewal_notice_days,
            "non_renewal_notice_sent": decided_by_inst.get(i.id) == "NON_RENEWAL",
            "recent_decision": decided_by_inst.get(i.id),
            "fully_paid": i.id in paid_inst_ids and i.id not in overdue_mat_by_inst,
            "has_presentation": i.id in pres_inst_ids,
            "revolving": revolving,
            "revolve_count": rev_count,
            "revolutions_used": rev_used,
            "e_bg": i.e_bg,
            "sfms_advised": i.sfms_advised,
            "has_missed_reduction": i.id in missed_red_ids,
            "bid_has_perf_bg": i.id in bid_replaced_ids,
            "boe_pending_days": boe_pending_by_inst.get(i.id, 0),
            "realisation_overdue": i.id in real_overdue_ids,
            "verification_failed": ver_failed,
            "unutilised_inr": max(Decimal("0"), Decimal(str(i.amount_inr or 0)) - Decimal(str(i.utilised_inr or 0))),
        })

    # A23: Sanctions expiring within 60 days
    sanctions_expiring = [
        {
            "bank_id": fl.bank_id,
            "bank_short": banks_by_id[fl.bank_id].short_code if fl.bank_id in banks_by_id else "",
            "limit_type": fl.limit_type,
            "valid_to": fl.valid_to,
        }
        for fl in session.execute(select(FacilityLimit)).scalars().all()
        if fl.valid_to and (fl.valid_to - as_of).days <= 60
    ]

    # A24: Missing bank statement for the previous completed month (computed from real DB rows!)
    last_month_end = as_of.replace(day=1) - timedelta(days=1)
    latest_stmt_date_by_bank: Dict[int, date] = {}
    for st_row in session.execute(select(BankStatement)).scalars().all():
        if st_row.bank_id and st_row.statement_date:
            prev_dt = latest_stmt_date_by_bank.get(st_row.bank_id)
            if prev_dt is None or st_row.statement_date > prev_dt:
                latest_stmt_date_by_bank[st_row.bank_id] = st_row.statement_date
    banks_with_open = {i.bank_id for i in instruments if i.bank_id and i.direction == "ISSUED" and i.status != "CLOSED"}
    banks_missing: List[Dict[str, Any]] = []
    for bid in sorted(banks_with_open):
        latest_dt = latest_stmt_date_by_bank.get(bid)
        if latest_dt is None or latest_dt < last_month_end.replace(day=1):
            b = banks_by_id.get(bid)
            if b:
                banks_missing.append({"id": b.id, "short_code": b.short_code, "missing_month": last_month_end.strftime("%Y-%m")})

    snaps = [
        {
            "bank_id": ls.bank_id,
            "bank_short": banks_by_id[ls.bank_id].short_code if ls.bank_id in banks_by_id else "",
            "limit_type": ls.limit_type,
            "sanctioned_inr": ls.sanctioned_inr,
            "used_inr": ls.used_inr,
            "utilisation_pct": ls.utilisation_pct,
        }
        for ls in session.execute(select(LimitSnapshot).where(LimitSnapshot.as_of == as_of)).scalars().all()
    ]

    now = _utcnow()
    brks = [
        {
            "id": b.id,
            "check_id": b.check_id,
            "break_type": b.break_type,
            "bank_id": b.bank_id,
            "instrument_id": b.instrument_id,
            "diff_inr": b.diff_inr,
            "status": b.status,
            "age_days": (as_of - b.opened_at.date()).days if b.opened_at else 0,
        }
        for b in session.execute(select(ReconBreak).where(ReconBreak.status.in_(["OPEN", "IN_PROGRESS"]))).scalars().all()
    ]

    candidates = evaluate_alerts(
        inst_dicts,
        snaps,
        brks,
        as_of=as_of,
        banks_missing_statement=banks_missing,
        sanctions_expiring=sanctions_expiring,
        settings=settings,
    )

    existing_live = {
        (a.rule_id, a.instrument_id or 0, a.break_id or 0, a.bank_id or 0): a
        for a in session.execute(select(Alert).where(Alert.status.in_(["OPEN", "ACKNOWLEDGED", "ACTIONED"]))).scalars().all()
    }
    seen: Set[Tuple[str, int, int, int]] = set()
    opened = 0
    for c in candidates:
        key = (c.rule_id, c.instrument_id or 0, c.break_id or 0, c.bank_id or 0)
        seen.add(key)
        ex = existing_live.get(key)
        if ex is None:
            session.add(Alert(
                rule_id=c.rule_id,
                instrument_id=c.instrument_id,
                break_id=c.break_id,
                bank_id=c.bank_id,
                severity=c.severity,
                title=c.title,
                detail=c.detail,
                recommended_action=c.recommended_action,
                due_date=c.due_date,
                days_to_due=c.days_to_due,
                status="OPEN",
            ))
            opened += 1
        else:
            ex.title = c.title
            ex.detail = c.detail
            ex.due_date = c.due_date
            ex.days_to_due = c.days_to_due
            ex.severity = c.severity

    resolved = 0
    escalated = 0
    for key, a in existing_live.items():
        if key not in seen:
            # L3: Escalate missed A3/A15 deadlines instead of silently resolving
            if a.rule_id in ("A3", "A15") and a.due_date and a.due_date < as_of and not a.decision:
                a.status = "DEADLINE_MISSED"
                a.severity = "CRITICAL"
                escalated += 1
                session.add(EventLog(
                    actor_type="ENGINE",
                    actor_id="run_alert_persistence",
                    entity="alert",
                    entity_id=str(a.id),
                    event_type="DEADLINE_MISSED",
                    after={"rule_id": a.rule_id, "due_date": a.due_date.isoformat()},
                ))
            else:
                a.status = "RESOLVED"
                a.resolved_at = now
                resolved += 1
                session.add(EventLog(
                    actor_type="ENGINE",
                    actor_id="run_alert_persistence",
                    entity="alert",
                    entity_id=str(a.id),
                    event_type="ALERT_RESOLVED",
                    after={"rule_id": a.rule_id},
                ))

    session.flush()
    return {"alerts_opened": opened, "alerts_resolved": resolved, "alerts_escalated": escalated, "alerts_active": len(candidates)}


