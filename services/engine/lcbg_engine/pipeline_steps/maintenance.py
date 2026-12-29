"""Alert digest dispatch, simulator inbox helper, v2 checks, and run pruning."""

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

def send_alerts(
    *,
    as_of: date,
    database_url: Optional[str] = None,
    smtp_host: str = "localhost",
    smtp_port: int = 1025,
    mail_from: str = "lcbg-portal@company.local",
    dry_run: bool = False,
) -> Dict[str, Any]:
    """Send daily digest & critical alerts via SMTP (MailHog in dev). Never emails any bank."""
    engine = get_engine(database_url)
    try:
        init_db(engine)
        sent = 0
        with session_scope(engine) as session:
            open_alerts = session.execute(
                select(Alert).where(Alert.status == "OPEN").order_by(Alert.severity.asc(), Alert.opened_at.asc())
            ).scalars().all()
            if not open_alerts:
                return {"alerts": 0, "emails_sent": 0}

            recipients = [
                u.email for u in session.execute(select(AppUser)).scalars().all()
                if u.active and u.role in ("TREASURY_HEAD", "TREASURY", "CFO", "FINANCE")
            ] or ["treasury.head@demo.local"]

            body_lines = [
                f"LCBG Control Tower Daily Digest — As of {as_of.isoformat()}",
                f"Open alerts: {len(open_alerts)}",
                "",
            ]
            for a in open_alerts[:30]:
                body_lines.append(f"[{a.severity}] {a.rule_id} — {a.title} | {a.recommended_action or ''}")
            body = "\n".join(body_lines)

            if not dry_run:
                try:
                    with smtplib.SMTP(smtp_host, smtp_port, timeout=5) as smtp:
                        msg = EmailMessage()
                        msg["Subject"] = f"[LCBG] {len(open_alerts)} open alert(s) as of {as_of.isoformat()}"
                        msg["From"] = mail_from
                        msg["To"] = ", ".join(recipients)
                        msg.set_content(body)
                        smtp.send_message(msg)
                        sent = 1
                except OSError:
                    # SMTP server not running (e.g., dev without MailHog)
                    sent = 0
            now = _utcnow()
            for a in open_alerts:
                a.last_notified_at = now
            session.flush()
            return {"alerts": len(open_alerts), "emails_sent": sent, "recipients": recipients, "dry_run": dry_run}
    finally:
        engine.dispose()


def prepare_sim_inbox(out_dir: str | Path = "data/inbox/sim", as_of_day: int = 30) -> Dict[str, str]:
    """Generate deterministic S21-shaped CSV + ground-truth JSON via simulator.py."""
    return write_sim_inbox(out_dir, as_of_day=as_of_day)


def run_v2_checks_for_deal(
    deal_state: Dict[str, Any],
    *,
    doc_bytes: Optional[bytes] = None,
    doc_type: Optional[str] = None,
    seen_hashes_other_deals: Optional[Set[str]] = None,
) -> Dict[str, Any]:
    """Run declarative YAML rules, proof-only blockers, and doc hash checks for a single deal."""
    kind = str(deal_state.get("kind") or "")
    inputs = dict(deal_state.get("inputs") or {})
    rule_results = [
        {"rule_id": r.rule_id, "status": r.status, "severity": r.severity, "message": r.message}
        for r in evaluate_config_rules(kind, inputs)
    ]
    blockers = [
        {
            "id": b.id,
            "deal_no": b.deal_no,
            "step": b.step,
            "rule_id": b.rule_id,
            "why": b.why,
            "whose_move": b.whose_move,
            "reason_code": b.reason_code,
            "days_waiting": b.days_waiting,
            "normal_days": b.normal_days,
            "severity": b.severity,
            "fix_types": b.fix_types,
            "status": "CLEARED" if b.cleared else "OPEN",
        }
        for b in derive_blockers(deal_state)
    ]
    doc_result = None
    if doc_bytes is not None and doc_type:
        dr = check_document(
            kind,
            doc_type,
            doc_bytes,
            inputs,
            seen_hashes_other_deals=seen_hashes_other_deals,
        )
        doc_result = {
            "status": dr.status,
            "sha256": dr.sha256,
            "coverage_pct": dr.coverage_pct,
            "reason": dr.reason,
        }
    return {
        "deal_no": deal_state.get("deal_no"),
        "rule_results": rule_results,
        "blockers": blockers,
        "document_check": doc_result,
    }


def prune_old_runs(session: Session, *, keep_runs: int = 30) -> Dict[str, int]:
    """P1 retention: keep only the latest `keep_runs` pipeline runs in stg_row and validation_result."""
    run_ids = [
        r[0]
        for r in session.execute(
            select(PipelineRun.id).order_by(PipelineRun.id.desc())
        ).all()
    ]
    if len(run_ids) <= keep_runs:
        return {"runs_pruned": 0, "validations_deleted": 0}
    drop_ids = run_ids[keep_runs:]
    res = session.execute(
        delete(ValidationResult).where(ValidationResult.run_id.in_(drop_ids))
    )
    session.flush()
    return {"runs_pruned": len(drop_ids), "validations_deleted": int(res.rowcount or 0)}
