"""Shared helpers and reference JSON seeding for the LCBG pipeline."""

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



def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _seed_defaults_if_empty(session: Session) -> None:
    """Ensure code_map has baseline S21 mappings if table is empty."""
    existing_cm = session.execute(select(CodeMap).limit(1)).scalar_one_or_none()
    if existing_cm is None:
        for system, field, code, maps_to in DEFAULT_CODE_MAP:
            session.add(CodeMap(system=system, field=field, code=code, maps_to=maps_to))
        session.flush()


def _load_settings(session: Session) -> Dict[str, Any]:
    return {s.key: s.value for s in session.execute(select(Setting)).scalars().all()}


def _seed_reference_json(session: Session, inbox: Path) -> None:
    """Import optional facility_limits.json, users.json, documents_manifest.csv when present."""
    users_path = inbox / "users.json"
    if users_path.exists():
        users = json.loads(users_path.read_text(encoding="utf-8"))
        existing = {u.email for u in session.execute(select(AppUser)).scalars().all()}
        for u in users:
            if u["email"] not in existing:
                session.add(AppUser(
                    email=u["email"],
                    name=u["name"],
                    role=u["role"],
                    is_finance_controller=bool(u.get("is_finance_controller")),
                    profit_centers=list(u.get("profit_centers") or []),
                ))
        session.flush()

    fl_path = inbox / "facility_limits.json"
    if fl_path.exists():
        raw_fl = json.loads(fl_path.read_text(encoding="utf-8"))
        banks = session.execute(select(Bank)).scalars().all()
        bank_by_id = {b.id: b for b in banks}
        bank_by_bp = {b.bp_no: b for b in banks if b.bp_no}
        # Map dummy bank ids 1..5 to bp_no 100041..100045 when bank ids differ
        dummy_bp = {1: "100041", 2: "100042", 3: "100043", 4: "100044", 5: "100045"}
        for fl in raw_fl:
            bank = bank_by_bp.get(dummy_bp.get(fl.get("bank_id"), "")) or bank_by_id.get(fl.get("bank_id"))
            if not bank:
                continue
            vf = date.fromisoformat(fl["valid_from"]) if fl.get("valid_from") else None
            vt = date.fromisoformat(fl["valid_to"]) if fl.get("valid_to") else None
            exists = session.execute(
                select(FacilityLimit).where(
                    FacilityLimit.bank_id == bank.id,
                    FacilityLimit.limit_type == fl["limit_type"],
                    FacilityLimit.valid_from == vf,
                )
            ).scalar_one_or_none()
            if exists is None:
                session.add(FacilityLimit(
                    bank_id=bank.id,
                    limit_type=fl["limit_type"],
                    sanctioned_inr=Decimal(str(fl["sanctioned_inr"])),
                    interchangeable=bool(fl.get("interchangeable")),
                    margin_pct=Decimal(str(fl["margin_pct"])) if fl.get("margin_pct") is not None else None,
                    commission_rate=Decimal(str(fl["commission_rate"])) if fl.get("commission_rate") is not None else None,
                    sblc_bucket=fl.get("sblc_bucket"),
                    valid_from=vf,
                    valid_to=vt,
                    sanction_ref=fl.get("sanction_ref"),
                    source="SEED",
                ))
        session.flush()

    doc_csv = inbox / "documents_manifest.csv"
    if doc_csv.exists():
        inst_by_deal = {i.deal_no: i for i in session.execute(select(Instrument)).scalars().all()}
        existing_docs = {
            (d.instrument_id, d.doc_type, d.file_name)
            for d in session.execute(select(Document)).scalars().all()
        }
        with doc_csv.open("r", encoding="utf-8", newline="") as f:
            for row in csv.DictReader(f):
                inst = inst_by_deal.get(row.get("deal_no", ""))
                if not inst:
                    continue
                key = (inst.id, row["doc_type"], row.get("file"))
                if key in existing_docs:
                    continue
                dd = date.fromisoformat(row["doc_date"]) if row.get("doc_date") else None
                session.add(Document(
                    instrument_id=inst.id,
                    doc_type=row["doc_type"],
                    doc_date=dd,
                    file_name=row.get("file"),
                    file_path=str(inbox / "documents" / (row.get("file") or "")),
                    mime_type="application/pdf",
                ))
                existing_docs.add(key)
        session.flush()

    # N1: Load reference data tables (holiday_calendar, charge_tariff, stamp_duty_rule, bank_alias)
    banks = session.execute(select(Bank)).scalars().all()
    bank_by_id = {b.id: b for b in banks}
    bank_by_bp = {b.bp_no: b for b in banks if b.bp_no}
    dummy_bp = {1: "100041", 2: "100042", 3: "100043", 4: "100044", 5: "100045"}

    def _resolve_bank(dummy_id: Any) -> Optional[Bank]:
        return bank_by_bp.get(dummy_bp.get(dummy_id, "")) or bank_by_id.get(dummy_id)

    hc_path = inbox / "holiday_calendar.json"
    if hc_path.exists():
        for h in json.loads(hc_path.read_text(encoding="utf-8")):
            hd = date.fromisoformat(h["holiday_date"])
            if session.get(HolidayCalendar, (h["country"], hd)) is None:
                session.add(HolidayCalendar(
                    country=h["country"], holiday_date=hd, name=h.get("name"), bank_holiday=bool(h.get("bank_holiday", True))
                ))
        session.flush()

    ct_path = inbox / "charge_tariffs.json"
    if ct_path.exists() and session.execute(select(ChargeTariff).limit(1)).scalar_one_or_none() is None:
        for ct in json.loads(ct_path.read_text(encoding="utf-8")):
            b = _resolve_bank(ct.get("bank_id"))
            if not b:
                continue
            session.add(ChargeTariff(
                bank_id=b.id,
                instrument_kind=ct.get("instrument_kind"),
                charge_type=ct["charge_type"],
                basis=ct.get("basis"),
                rate=Decimal(str(ct["rate"])) if ct.get("rate") is not None else None,
                flat_inr=Decimal(str(ct["flat_inr"])) if ct.get("flat_inr") is not None else None,
                min_inr=Decimal(str(ct["min_inr"])) if ct.get("min_inr") is not None else None,
                valid_from=date.fromisoformat(ct["valid_from"]) if ct.get("valid_from") else None,
                valid_to=date.fromisoformat(ct["valid_to"]) if ct.get("valid_to") else None,
            ))
        session.flush()

    sd_path = inbox / "stamp_duty_rules.json"
    if sd_path.exists() and session.execute(select(StampDutyRule).limit(1)).scalar_one_or_none() is None:
        for sd in json.loads(sd_path.read_text(encoding="utf-8")):
            session.add(StampDutyRule(
                state=sd["state"],
                instrument_kind=sd.get("instrument_kind"),
                pct=Decimal(str(sd["pct"])) if sd.get("pct") is not None else None,
                min_inr=Decimal(str(sd["min_inr"])) if sd.get("min_inr") is not None else None,
                max_inr=Decimal(str(sd["max_inr"])) if sd.get("max_inr") is not None else None,
                flat_inr=Decimal(str(sd["flat_inr"])) if sd.get("flat_inr") is not None else None,
                valid_from=date.fromisoformat(sd["valid_from"]) if sd.get("valid_from") else None,
                note=sd.get("note"),
            ))
        session.flush()

    ba_path = inbox / "bank_aliases.json"
    if ba_path.exists():
        existing_aliases = {a.alias for a in session.execute(select(BankAlias)).scalars().all()}
        for ba in json.loads(ba_path.read_text(encoding="utf-8")):
            if ba["alias"] in existing_aliases:
                continue
            b = _resolve_bank(ba.get("bank_id"))
            if b:
                session.add(BankAlias(bank_id=b.id, alias=ba["alias"]))
                existing_aliases.add(ba["alias"])
        session.flush()

    # N2: Load structure tables (drawings, discrepancies, reductions, relations, shares, custody, v2 versions)
    st_path = inbox / "structures.json"
    if st_path.exists():
        st = json.loads(st_path.read_text(encoding="utf-8"))
        inst_by_deal = {i.deal_no: i for i in session.execute(select(Instrument)).scalars().all()}

        if session.execute(select(LcDrawing).limit(1)).scalar_one_or_none() is None:
            for dr in st.get("lc_drawings") or []:
                inst = inst_by_deal.get(dr.get("deal_no", ""))
                if not inst:
                    continue
                session.add(LcDrawing(
                    instrument_id=inst.id,
                    presentation_no=int(dr.get("presentation_no", 1)),
                    presentation_date=date.fromisoformat(dr["presentation_date"]) if dr.get("presentation_date") else None,
                    shipment_date=date.fromisoformat(dr["shipment_date"]) if dr.get("shipment_date") else None,
                    bl_no=dr.get("bl_no"),
                    amount=Decimal(str(dr["amount"])) if dr.get("amount") is not None else None,
                    currency=dr.get("currency"),
                    amount_inr=Decimal(str(dr["amount_inr"])) if dr.get("amount_inr") is not None else None,
                    payment_type=dr.get("payment_type"),
                    exam_deadline=date.fromisoformat(dr["exam_deadline"]) if dr.get("exam_deadline") else None,
                    compliant=dr.get("compliant"),
                    accepted_date=date.fromisoformat(dr["accepted_date"]) if dr.get("accepted_date") else None,
                    maturity_date=date.fromisoformat(dr["maturity_date"]) if dr.get("maturity_date") else None,
                    paid_date=date.fromisoformat(dr["paid_date"]) if dr.get("paid_date") else None,
                    paid_amount_inr=Decimal(str(dr["paid_amount_inr"])) if dr.get("paid_amount_inr") is not None else None,
                    boe_no=dr.get("boe_no"),
                    boe_date=date.fromisoformat(dr["boe_date"]) if dr.get("boe_date") else None,
                    realised_date=date.fromisoformat(dr["realised_date"]) if dr.get("realised_date") else None,
                    shipping_bill_no=dr.get("shipping_bill_no"),
                ))

        if session.execute(select(LcDiscrepancy).limit(1)).scalar_one_or_none() is None:
            for dc in st.get("lc_discrepancies") or []:
                inst = inst_by_deal.get(dc.get("deal_no", ""))
                if not inst:
                    continue
                session.add(LcDiscrepancy(
                    instrument_id=inst.id,
                    presentation_no=int(dc.get("presentation_no", 1)),
                    notice_date=date.fromisoformat(dc["notice_date"]) if dc.get("notice_date") else None,
                    discrepancies=dc.get("discrepancies"),
                    decision=dc.get("decision", "PENDING"),
                    reason=dc.get("reason"),
                    charges_inr=Decimal(str(dc["charges_inr"])) if dc.get("charges_inr") is not None else None,
                ))

        if session.execute(select(BgReductionSchedule).limit(1)).scalar_one_or_none() is None:
            for rd in st.get("bg_reductions") or []:
                inst = inst_by_deal.get(rd.get("deal_no", ""))
                if not inst:
                    continue
                session.add(BgReductionSchedule(
                    instrument_id=inst.id,
                    due_date=date.fromisoformat(rd["due_date"]) if rd.get("due_date") else None,
                    milestone=rd.get("milestone"),
                    new_amount=Decimal(str(rd["new_amount"])),
                    status=rd.get("status", "PLANNED"),
                ))

        if session.execute(select(InstrumentRelation).limit(1)).scalar_one_or_none() is None:
            for rel in st.get("relations") or []:
                fi = inst_by_deal.get(rel.get("from_deal_no", ""))
                ti = inst_by_deal.get(rel.get("to_deal_no", ""))
                if fi and ti:
                    session.add(InstrumentRelation(from_instrument_id=fi.id, to_instrument_id=ti.id, relation=rel["relation"]))

        if session.execute(select(BgShare).limit(1)).scalar_one_or_none() is None:
            for sh in st.get("bg_shares") or []:
                inst = inst_by_deal.get(sh.get("deal_no", ""))
                b = _resolve_bank(sh.get("bank_id"))
                if inst and b:
                    session.add(BgShare(
                        instrument_id=inst.id,
                        bank_id=b.id,
                        share_pct=Decimal(str(sh["share_pct"])) if sh.get("share_pct") is not None else None,
                        share_amount=Decimal(str(sh["share_amount"])) if sh.get("share_amount") is not None else None,
                        bank_ref_no=sh.get("bank_ref_no"),
                    ))

        if session.execute(select(CustodyLog).limit(1)).scalar_one_or_none() is None:
            for cl in st.get("custody_logs") or []:
                inst = inst_by_deal.get(cl.get("deal_no", ""))
                if inst:
                    session.add(CustodyLog(
                        instrument_id=inst.id,
                        holder=cl["holder"],
                        since=date.fromisoformat(cl["since"]),
                        note=cl.get("note"),
                    ))

        if session.execute(select(LcTransfer).limit(1)).scalar_one_or_none() is None:
            for tf in st.get("lc_transfers") or []:
                inst = inst_by_deal.get(tf.get("deal_no", ""))
                if not inst:
                    continue
                session.add(LcTransfer(
                    instrument_id=inst.id,
                    second_beneficiary=tf.get("second_beneficiary") or "Second Beneficiary",
                    amount=Decimal(str(tf["amount"])) if tf.get("amount") is not None else None,
                    transfer_date=date.fromisoformat(tf["transfer_date"]) if tf.get("transfer_date") else None,
                    note=tf.get("note"),
                ))

        existing_v2 = {
            (v.instrument_id, v.version_no)
            for v in session.execute(select(InstrumentVersion).where(InstrumentVersion.version_no >= 2)).scalars().all()
        }
        for ver in st.get("versions") or []:
            inst = inst_by_deal.get(ver.get("deal_no", ""))
            if not inst or (inst.id, int(ver["version_no"])) in existing_v2:
                continue
            session.add(InstrumentVersion(
                instrument_id=inst.id,
                version_no=int(ver["version_no"]),
                change_type=ver["change_type"],
                field=ver.get("field"),
                old_value=ver.get("old_value"),
                new_value=ver.get("new_value"),
                effective_date=date.fromisoformat(ver["effective_date"]) if ver.get("effective_date") else None,
                approval_ref=ver.get("approval_ref"),
                source="SEED",
            ))
            inst.version_no = max(int(inst.version_no or 1), int(ver["version_no"]))

        session.flush()


def _get_fx_map(session: Session, as_of: date) -> Dict[str, Decimal]:
    rows = session.execute(
        select(FxRate).where(FxRate.rate_date <= as_of).order_by(FxRate.rate_date.asc())
    ).scalars().all()
    fx: Dict[str, Decimal] = {"INR": Decimal("1")}
    for r in rows:
        fx[r.currency.upper()] = Decimal(str(r.inr_per_unit))
    return fx


