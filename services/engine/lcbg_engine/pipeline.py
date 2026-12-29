"""9-step LCBG processing pipeline: Extract -> Stage -> Normalise -> Merge -> Validate -> Derive -> Reconcile -> Alerts -> Finalize."""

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



from lcbg_engine.pipeline_steps.alert_step import run_alert_persistence
from lcbg_engine.pipeline_steps.derive_validate import run_derive_and_validate
from lcbg_engine.pipeline_steps.maintenance import (
    prepare_sim_inbox,
    prune_old_runs,
    run_v2_checks_for_deal,
    send_alerts,
)
from lcbg_engine.pipeline_steps.reconcile_step import (
    ingest_bank_statement_file,
    run_reconciliation,
)
from lcbg_engine.pipeline_steps.seed_and_helpers import (
    _get_fx_map,
    _load_settings,
    _seed_defaults_if_empty,
    _seed_reference_json,
    _sha256_file,
    _utcnow,
)

__all__ = [
    "run_pipeline",
    "run_reconcile_only",
    "derive_single_instrument",
    "run_derive_and_validate",
    "ingest_bank_statement_file",
    "run_reconciliation",
    "run_alert_persistence",
    "send_alerts",
    "prepare_sim_inbox",
    "run_v2_checks_for_deal",
    "prune_old_runs",
]

def run_pipeline(
    *,
    as_of: date,
    source_mode: str = "excel",
    inbox_dir: str | Path = "./data/inbox/sap",
    database_url: Optional[str] = None,
    statements_dir: Optional[str | Path] = None,
) -> Dict[str, Any]:
    """Execute the full 9-step LCBG pipeline and return summary stats."""
    engine = get_engine(database_url)
    try:
        init_db(engine)
        inbox = Path(inbox_dir)
        stmt_dir = Path(statements_dir) if statements_dir else (inbox / "bank_statements")

        with session_scope(engine) as session:
            _seed_defaults_if_empty(session)
            settings = _load_settings(session)
            run = PipelineRun(as_of=as_of, source_mode=source_mode, status="RUNNING")
            session.add(run)
            session.flush()

            try:
                if source_mode == "odata":
                    raise ValueError("Use `lcbg run-pipeline --source s21` (pulls S21 read-only into the inbox, then processes files).")

                loader = ExcelSapLoader(inbox)
                raw_partners = loader.load_partners()
                raw_fx = loader.load_fx_rates()
                raw_deals = loader.load_deals()
                raw_flows = loader.load_flows()
                raw_postings = loader.load_postings()
                raw_po = loader.load_po_links()
                raw_so = loader.load_so_links()

                # Step 3: Stage
                staged = 0
                staged += stage_rows(session, run.id, "partners", raw_partners)
                staged += stage_rows(session, run.id, "fx", raw_fx)
                staged += stage_rows(session, run.id, "deals", raw_deals)
                staged += stage_rows(session, run.id, "flows", raw_flows)
                staged += stage_rows(session, run.id, "postings", raw_postings)
                staged += stage_rows(session, run.id, "po", raw_po)
                staged += stage_rows(session, run.id, "so", raw_so)

                # Step 4: Normalise
                code_map = load_code_map(session)
                norm_partners = [normalise_partner(r) for r in raw_partners]
                cp_country = {p["bp_no"]: p["country"] for p in norm_partners if not p["is_bank"]}
                norm_deals = [
                    normalise_deal(
                        r,
                        code_map,
                        counterparty_country=cp_country.get(str(r.get("partner_counterparty") or ""), "IN"),
                    )
                    for r in raw_deals
                ]
                norm_flows = [normalise_flow(r, code_map) for r in raw_flows]

                # Step 5: Merge
                partner_stats = merge_partners(session, norm_partners, source=source_mode.upper())
                fx_count = merge_fx_rates(session, raw_fx, source=source_mode.upper())
                deal_stats = merge_deals(session, norm_deals, source=source_mode.upper(), as_of=as_of, full_snapshot=bool(norm_deals))
                flow_count = merge_flows(session, norm_flows, source=source_mode.upper())
                posting_count = merge_postings(session, raw_postings, source=source_mode.upper())
                po_count = merge_links(session, raw_po, "PO")
                so_count = merge_links(session, raw_so, "SO")

                # Seed optional reference files (facility_limits, users, documents_manifest)
                _seed_reference_json(session, inbox)

                # Steps 6 & 7: Validate + Derive
                derive_stats = run_derive_and_validate(session, run.id, as_of, settings)

                # Step 8: Ingest bank statements & reconcile (P3: count only newly ingested files)
                existing_stmt_shas = {
                    s.sha256 for s in session.execute(select(BankStatement)).scalars().all() if s.sha256
                }
                stmts_ingested = 0
                if stmt_dir.exists():
                    for sf in sorted(stmt_dir.iterdir()):
                        if sf.is_file() and sf.suffix.lower() in (".xlsx", ".csv") and not sf.name.startswith("~$"):
                            sha = _sha256_file(sf)
                            if sha in existing_stmt_shas:
                                continue
                            if ingest_bank_statement_file(session, sf):
                                existing_stmt_shas.add(sha)
                                stmts_ingested += 1
                recon_stats = run_reconciliation(session, run.id, as_of, settings)

                # Step 9: Alerts + EventLog + Finalize
                alert_stats = run_alert_persistence(session, as_of, settings)

                stats = {
                    "staged_rows": staged,
                    "partners": partner_stats,
                    "fx_rates": fx_count,
                    "deals": deal_stats,
                    "flows": flow_count,
                    "postings": posting_count,
                    "po_links": po_count,
                    "so_links": so_count,
                    "statements_ingested": stmts_ingested,
                    **derive_stats,
                    **recon_stats,
                    **alert_stats,
                }
                run.status = "SUCCESS"
                run.stats = stats
                run.finished_at = _utcnow()
                session.add(EventLog(
                    actor_type="PIPELINE",
                    actor_id="run-pipeline",
                    entity="pipeline_run",
                    entity_id=str(run.id),
                    event_type="PIPELINE_COMPLETED",
                    after=stats,
                ))
                session.flush()
                return {"run_id": run.id, "status": "SUCCESS", "stats": stats}
            except Exception as exc:
                run.status = "FAILED"
                run.error = str(exc)
                run.finished_at = _utcnow()
                session.flush()
                raise
    finally:
        engine.dispose()


def run_reconcile_only(*, as_of: date, database_url: Optional[str] = None) -> Dict[str, Any]:
    engine = get_engine(database_url)
    try:
        init_db(engine)
        with session_scope(engine) as session:
            settings = _load_settings(session)
            run = PipelineRun(as_of=as_of, source_mode="reconcile", status="RUNNING")
            session.add(run)
            session.flush()
            recon_stats = run_reconciliation(session, run.id, as_of, settings)
            alert_stats = run_alert_persistence(session, as_of, settings)
            stats = {**recon_stats, **alert_stats}
            run.status = "SUCCESS"
            run.stats = stats
            run.finished_at = _utcnow()
            return {"run_id": run.id, "status": "SUCCESS", "stats": stats}
    finally:
        engine.dispose()


def derive_single_instrument(*, instrument_id: int, as_of: date, database_url: Optional[str] = None) -> Dict[str, Any]:
    """L-UI1: Re-derive status, milestones, checklist & party-flow immediately after a portal action."""
    engine = get_engine(database_url)
    init_db(engine)
    try:
        with session_scope(engine) as session:
            settings = _load_settings(session)
            run = PipelineRun(as_of=as_of, source_mode="derive-single", status="RUNNING")
            session.add(run)
            session.flush()
            derive_stats = run_derive_and_validate(session, run.id, as_of, settings)
            alert_stats = run_alert_persistence(session, as_of, settings)
            inst = session.get(Instrument, instrument_id)
            run.status = "SUCCESS"
            run.stats = {"instrument_id": instrument_id, **derive_stats, **alert_stats}
            run.finished_at = _utcnow()
            if not inst:
                return {"ok": False, "error": f"Instrument {instrument_id} not found"}
            steps = session.execute(select(FlowStep).where(FlowStep.instrument_id == instrument_id).order_by(FlowStep.step_order)).scalars().all()
            return {
                "ok": True,
                "instrument_id": instrument_id,
                "status": inst.status,
                "milestone": inst.milestone,
                "steps": [
                    {"step_id": s.step_id, "label": s.label, "lane": s.lane, "state": s.state, "waiting_on_party": s.waiting_on_party, "waiting_on_detail": s.waiting_on_detail}
                    for s in steps
                ],
            }
    finally:
        engine.dispose()


