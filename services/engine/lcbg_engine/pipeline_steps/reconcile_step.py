"""Step 7: Bank statement ingestion and reconciliation."""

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



from lcbg_engine.pipeline_steps.seed_and_helpers import _sha256_file, _utcnow

def ingest_bank_statement_file(
    session: Session,
    file_path: Path,
    bank_short: Optional[str] = None,
    statement_date: Optional[date] = None,
) -> Optional[BankStatement]:
    """Parse and persist a bank statement .xlsx/.csv file into bank_statement & bank_statement_line."""
    sha = _sha256_file(file_path)
    existing = session.execute(select(BankStatement).where(BankStatement.sha256 == sha)).scalar_one_or_none()
    if existing:
        return existing

    parsed = load_bank_statement_file(file_path)
    bshort = (bank_short or parsed.get("bank_short") or "").upper()
    bank = session.execute(select(Bank).where(Bank.short_code == bshort)).scalar_one_or_none()
    if not bank:
        return None
    sdate = statement_date or parsed.get("statement_date") or date.today()
    open_sum = sum(
        (Decimal(str(ln.get("amount") or 0)) for ln in parsed["lines"] if str(ln.get("status") or "OPEN").upper() == "OPEN"),
        Decimal("0"),
    )
    stmt = BankStatement(
        bank_id=bank.id,
        statement_date=sdate,
        file_name=file_path.name,
        sha256=sha,
        limit_used_inr=r2(open_sum),
        status="PARSED",
    )
    session.add(stmt)
    session.flush()

    for ln in parsed["lines"]:
        session.add(BankStatementLine(
            statement_id=stmt.id,
            bank_ref_no=ln.get("bank_ref_no"),
            instrument_type=ln.get("instrument_type"),
            counterparty_name=ln.get("counterparty_name"),
            amount=ln.get("amount"),
            currency=ln.get("currency") or "INR",
            issue_date=ln.get("issue_date"),
            expiry_date=ln.get("expiry_date"),
            claim_expiry_date=ln.get("claim_expiry_date"),
            status=(ln.get("status") or "OPEN").upper(),
            charges_period_inr=ln.get("charges_period_inr"),
            margin_held_inr=ln.get("margin_held_inr"),
        ))
    session.flush()
    return stmt


def run_reconciliation(session: Session, run_id: int, as_of: date, settings: Dict[str, Any]) -> Dict[str, int]:
    """Step 8: run R1, R2, R4, R5, R6 on latest bank statements and R3 on TRM flows vs FI postings."""
    instruments = session.execute(select(Instrument)).scalars().all()
    cp_name = {c.id: c.legal_name for c in session.execute(select(Counterparty)).scalars().all()}
    inst_by_id = {i.id: i for i in instruments}

    sap_dicts = [
        {
            "id": i.id,
            "bank_id": i.bank_id,
            "direction": i.direction,
            "bank_ref_no": i.bank_ref_no,
            "counterparty_name": cp_name.get(i.counterparty_id or 0, ""),
            "amount": i.amount,
            "amount_inr": i.amount_inr,
            "currency": i.currency,
            "start_date": i.start_date,
            "end_date": i.end_date,
            "claim_expiry_date": i.claim_expiry_date,
            "cancellation_date": i.cancellation_date,
            "status": i.status,
            "required_margin_inr": i.required_margin_inr or Decimal("0"),
            "expected_period_commission_inr": commission_for_period(
                i.amount_inr or Decimal("0"),
                i.commission_rate or Decimal("0.012"),
                as_of - timedelta(days=90),
                as_of,
            ),
        }
        for i in instruments
    ]

    all_breaks = []
    # Latest statement per bank
    stmts = session.execute(select(BankStatement).order_by(BankStatement.statement_date.desc())).scalars().all()
    seen_banks: Set[int] = set()
    for st in stmts:
        if not st.bank_id or st.bank_id in seen_banks:
            continue
        seen_banks.add(st.bank_id)
        lines = session.execute(select(BankStatementLine).where(BankStatementLine.statement_id == st.id)).scalars().all()
        line_dicts = [
            {
                "id": ln.id,
                "bank_ref_no": ln.bank_ref_no,
                "counterparty_name": ln.counterparty_name,
                "amount": ln.amount,
                "amount_inr": ln.amount,
                "currency": ln.currency,
                "issue_date": ln.issue_date,
                "expiry_date": ln.expiry_date,
                "claim_expiry_date": ln.claim_expiry_date,
                "status": ln.status,
                "charges_period_inr": ln.charges_period_inr,
                "margin_held_inr": ln.margin_held_inr,
            }
            for ln in lines
        ]
        matches, brks = reconcile_statement(st.bank_id, sap_dicts, line_dicts)
        line_by_id = {ln.id: ln for ln in lines}
        for m in matches:
            ln = line_by_id.get(m["line_id"])
            if ln:
                ln.matched_instrument_id = m["instrument_id"]
                ln.match_method = m["method"]
        all_breaks.extend(brks)
        st.status = "RECONCILED"

    # R3: TRM flows vs FI postings
    flow_dicts = [
        {
            "id": fl.id,
            "instrument_id": fl.instrument_id,
            "bank_id": inst_by_id[fl.instrument_id].bank_id if fl.instrument_id in inst_by_id else None,
            "sap_flow_id": fl.sap_flow_id,
            "category": fl.category,
            "amount": fl.amount,
            "amount_inr": fl.amount_inr or fl.amount,
            "due_date": fl.due_date,
        }
        for fl in session.execute(select(Flow)).scalars().all()
    ]
    posting_dicts = [
        {
            "id": p.id,
            "instrument_id": p.instrument_id,
            "bank_id": inst_by_id[p.instrument_id].bank_id if p.instrument_id in inst_by_id else None,
            "flow_id": p.flow_id,
            "fi_doc_no": p.fi_doc_no,
            "amount": p.amount,
            "posting_date": p.posting_date,
        }
        for p in session.execute(select(FiPosting)).scalars().all()
    ]
    all_breaks.extend(reconcile_flows_and_postings(flow_dicts, posting_dicts))

    # Upsert recon_break & auto-resolve stale OPEN breaks
    existing_open = {
        (b.check_id, b.break_type, b.instrument_id, b.bank_id, b.field): b
        for b in session.execute(select(ReconBreak).where(ReconBreak.status.in_(["OPEN", "IN_PROGRESS"]))).scalars().all()
    }
    seen_break_keys: Set[Tuple[Any, ...]] = set()
    created = 0
    for brk in all_breaks:
        key = (brk.check_id, brk.break_type, brk.instrument_id, brk.bank_id, brk.field)
        seen_break_keys.add(key)
        ex = existing_open.get(key)
        if ex is None:
            session.add(ReconBreak(
                check_id=brk.check_id,
                break_type=brk.break_type,
                instrument_id=brk.instrument_id,
                bank_id=brk.bank_id,
                statement_line_id=brk.statement_line_id,
                field=brk.field,
                sap_value=brk.sap_value,
                bank_value=brk.bank_value,
                diff_inr=brk.diff_inr,
                status="OPEN",
                last_seen_run_id=run_id,
            ))
            created += 1
        else:
            ex.sap_value = brk.sap_value
            ex.bank_value = brk.bank_value
            ex.diff_inr = brk.diff_inr
            ex.last_seen_run_id = run_id

    resolved = 0
    now = _utcnow()
    for key, b in existing_open.items():
        if key not in seen_break_keys:
            b.status = "RESOLVED"
            b.closed_at = now
            resolved += 1

    session.flush()
    return {"breaks_detected": len(all_breaks), "breaks_created": created, "breaks_resolved": resolved}


