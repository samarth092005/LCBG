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
        fx = fx_map.get(curr)
        has_fx = fx is not None
        eff_fx = fx if fx is not None else Decimal("1")
        inst.amount_inr = inr_value(inst.amount, eff_fx)
        if inst.margin_pct is not None and inst.direction == "ISSUED":
            inst.required_margin_inr = required_margin(inst.amount_inr, inst.margin_pct)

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


def run_reconcile_only(*, as_of: date, database_url: Optional[str] = None) -> Dict[str, Any]:
    engine = get_engine(database_url)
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
