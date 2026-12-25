"""Alert rule evaluator A1-A24 per 08_ALERTS_AND_EMAILS.md §1 & §1.1."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal
from typing import Any, Dict, List, Optional, Set

from lcbg_engine.derive.calc import working_days_between

BG_LIFECYCLE = {"ISSUED_BG", "RECEIVED_BG", "SBLC"}


@dataclass
class AlertCandidate:
    rule_id: str
    severity: str  # LOW | MEDIUM | HIGH | CRITICAL
    title: str
    detail: str
    recommended_action: str
    instrument_id: Optional[Any] = None
    break_id: Optional[Any] = None
    bank_id: Optional[Any] = None
    due_date: Optional[date] = None
    days_to_due: Optional[int] = None


def evaluate_alerts(
    instruments: List[Dict[str, Any]],
    limit_snapshots: List[Dict[str, Any]],
    recon_breaks: List[Dict[str, Any]],
    *,
    as_of: date,
    banks_missing_statement: Optional[List[Dict[str, Any]]] = None,
    sanctions_expiring: Optional[List[Dict[str, Any]]] = None,
    settings: Optional[Dict[str, Any]] = None,
) -> List[AlertCandidate]:
    """Evaluate A1-A24 and return currently active AlertCandidate objects."""
    cfg = settings or {}
    alerts: List[AlertCandidate] = []

    limit_warn_pct = Decimal(str(cfg.get("limit_warning_pct", 90)))
    verify_sla = int(cfg.get("received_bg_verify_working_days", 5))
    rtc_days = int(cfg.get("ready_to_close_reminder_days", 15))
    break_age_days = int(cfg.get("break_age_alert_days", 10))
    boe_days = int(cfg.get("boe_pending_days", 90))

    # Map bid BGs whose tender has a performance BG
    bid_replaced_ids: Set[Any] = set()
    for inst in instruments:
        if inst.get("bid_has_perf_bg"):
            bid_replaced_ids.add(inst.get("id"))

    for inst in instruments:
        iid = inst.get("id")
        kind = inst.get("kind", "")
        status = inst.get("status", "")
        ref = inst.get("bank_ref_no") or inst.get("deal_no") or ""
        docs: Set[str] = set(inst.get("doc_types") or [])
        end_date: Optional[date] = inst.get("end_date")
        days_to_end = (end_date - as_of).days if end_date else None
        is_bg = kind in BG_LIFECYCLE
        decided = bool(inst.get("recent_decision"))

        # A22: Possible fake BG (received BG verification failed)
        if kind == "RECEIVED_BG" and inst.get("verification_failed"):
            alerts.append(AlertCandidate(
                rule_id="A22",
                severity="CRITICAL",
                title=f"Possible fake BG: {ref}",
                detail="Issuing bank denied issuing this guarantee.",
                recommended_action="Stop advance/PO release immediately; escalate to CFO and legal.",
                instrument_id=iid,
                bank_id=inst.get("bank_id"),
            ))

        if status == "CLOSED":
            continue

        # A1 / A2 / A3: BG/SBLC expiring in 30 / 15 / 7 days (escalates by replacing earlier rule)
        if is_bg and status in ("ACTIVE", "EXPIRING_SOON") and days_to_end is not None and not decided:
            rec_action = (
                "Ask supplier to extend or invoke before claim expiry"
                if kind == "RECEIVED_BG"
                else "Confirm extend or release with contract owner"
            )
            if 0 <= days_to_end <= 7:
                alerts.append(AlertCandidate("A3", "CRITICAL", f"BG expiring in {days_to_end} days: {ref}", f"Validity {end_date}", "Decide today", iid, bank_id=inst.get("bank_id"), due_date=end_date, days_to_due=days_to_end))
            elif 7 < days_to_end <= 15:
                alerts.append(AlertCandidate("A2", "HIGH", f"BG expiring in {days_to_end} days: {ref}", f"Validity {end_date}", rec_action, iid, bank_id=inst.get("bank_id"), due_date=end_date, days_to_due=days_to_end))
            elif 15 < days_to_end <= 30:
                alerts.append(AlertCandidate("A1", "MEDIUM", f"BG expiring in {days_to_end} days: {ref}", f"Validity {end_date}", rec_action, iid, bank_id=inst.get("bank_id"), due_date=end_date, days_to_due=days_to_end))

        # A4: In claim period
        if status == "IN_CLAIM_PERIOD":
            alerts.append(AlertCandidate("A4", "MEDIUM", f"In claim period: {ref}", f"Claim expiry {inst.get('claim_expiry_date')}", "Get original back / release letter before claim expiry", iid, bank_id=inst.get("bank_id"), due_date=inst.get("claim_expiry_date")))

        # A5: Overdue for closure
        if status == "OVERDUE_FOR_CLOSURE":
            alerts.append(AlertCandidate("A5", "HIGH", f"Overdue for closure: {ref}", f"Past claim expiry ({inst.get('claim_expiry_date')}); commission running", "Send cancellation request to bank (draft ready)", iid, bank_id=inst.get("bank_id"), due_date=inst.get("claim_expiry_date")))

        # A6: Ready to close > 15 days
        if status == "READY_TO_CLOSE" and inst.get("release_date"):
            waiting = (as_of - inst["release_date"]).days
            if waiting > rtc_days:
                alerts.append(AlertCandidate("A6", "MEDIUM", f"Waiting {waiting}d for bank cancellation: {ref}", f"Released {inst['release_date']}", "Chase bank for cancellation advice", iid, bank_id=inst.get("bank_id"), due_date=inst["release_date"], days_to_due=-waiting))

        # A7: Extend-or-pay or invocation
        if is_bg and ("EXTEND_OR_PAY" in docs or "DEMAND_LETTER" in docs or inst.get("has_invocation_flow")) and not decided:
            alerts.append(AlertCandidate("A7", "CRITICAL", f"Invocation / extend-or-pay demand: {ref}", "Immediate decision required — both options costed", "Decide extend vs pay", iid, bank_id=inst.get("bank_id"), due_date=as_of, days_to_due=0))

        # A8: LC expiring with unused balance <= 15 days
        if kind in ("IMPORT_LC", "INLAND_LC") and days_to_end is not None and 0 <= days_to_end <= 15:
            unused = Decimal(str(inst.get("unutilised_inr") or 0))
            if unused > 0 and "DOC_ARRIVAL_ADVICE" not in docs:
                alerts.append(AlertCandidate("A8", "MEDIUM", f"LC expiring in {days_to_end}d with unused balance: {ref}", f"Unused Rs {unused}", "Check shipment; amend or let expire and release", iid, bank_id=inst.get("bank_id"), due_date=end_date, days_to_due=days_to_end))

        # A9 / A18: Usance payment due (<= 7d) / overdue (< 0d) — issued LCs only (V5-5)
        mat: Optional[date] = inst.get("maturity_date")
        if kind in ("IMPORT_LC", "INLAND_LC") and mat and not inst.get("fully_paid"):
            mdays = (mat - as_of).days
            if mdays < 0:
                alerts.append(AlertCandidate("A18", "CRITICAL", f"Usance bill overdue ({-mdays}d): {ref}", f"Maturity {mat}", "Pay immediately; check bank debit", iid, bank_id=inst.get("bank_id"), due_date=mat, days_to_due=mdays))
            elif mdays <= 7:
                alerts.append(AlertCandidate("A9", "HIGH", f"Usance payment due in {mdays}d: {ref}", f"Maturity {mat}", "Arrange funds", iid, bank_id=inst.get("bank_id"), due_date=mat, days_to_due=mdays))

        # A11: Received BG not verified > 5 working days
        if kind == "RECEIVED_BG" and "BANK_VERIFICATION" not in docs and not inst.get("sfms_advised") and not inst.get("e_bg"):
            wdays = working_days_between(inst["start_date"], as_of) if inst.get("start_date") else 0
            if wdays > verify_sla:
                alerts.append(AlertCandidate("A11", "HIGH", f"Received BG unverified ({wdays} working days): {ref}", "B3V evidence missing", "Verify with issuing bank before PO release/advance", iid, bank_id=inst.get("bank_id")))

        # A13: Export LC shipment/presentation deadline within 7 days
        if kind == "EXPORT_LC" and inst.get("latest_shipment_date") and not inst.get("has_presentation"):
            sdays = (inst["latest_shipment_date"] - as_of).days
            if 0 <= sdays <= 7:
                alerts.append(AlertCandidate("A13", "HIGH", f"Export LC shipment deadline in {sdays}d: {ref}", f"Latest shipment {inst['latest_shipment_date']}", "Ship and present, or ask buyer to amend", iid, bank_id=inst.get("bank_id"), due_date=inst["latest_shipment_date"], days_to_due=sdays))

        # A14: Revolving LC exhausted
        if inst.get("revolving") and inst.get("revolve_count") and int(inst.get("revolutions_used") or 0) >= int(inst["revolve_count"]):
            alerts.append(AlertCandidate("A14", "MEDIUM", f"Revolving LC exhausted: {ref}", f"{inst.get('revolutions_used')}/{inst.get('revolve_count')} revolutions used", "Open a new LC or amend", iid, bank_id=inst.get("bank_id")))

        # A15: Auto-renewal decision due (non-renewal deadline within 15 days)
        if inst.get("auto_renewal") and end_date and inst.get("non_renewal_notice_days") and not inst.get("non_renewal_notice_sent"):
            notice_dl = end_date - timedelta(days=int(inst["non_renewal_notice_days"]))
            ndays = (notice_dl - as_of).days
            if 0 <= ndays <= 15:
                alerts.append(AlertCandidate("A15", "HIGH", f"Auto-renewal notice due in {ndays}d: {ref}", f"Deadline {notice_dl}", "Decide renew or send non-renewal notice", iid, bank_id=inst.get("bank_id"), due_date=notice_dl, days_to_due=ndays))

        # A16: Scheduled BG reduction not reflected
        if inst.get("has_missed_reduction"):
            alerts.append(AlertCandidate("A16", "MEDIUM", f"Scheduled BG reduction missed: {ref}", "Reduction schedule date passed, SAP amount unchanged", "Get reduction from bank; update TRM", iid, bank_id=inst.get("bank_id")))

        # A17: Import LC latest shipment passed, no documents
        if kind == "IMPORT_LC" and inst.get("latest_shipment_date") and as_of > inst["latest_shipment_date"] and not inst.get("has_presentation") and "DOC_ARRIVAL_ADVICE" not in docs:
            alerts.append(AlertCandidate("A17", "MEDIUM", f"Shipment date passed, no docs: {ref}", f"Latest shipment {inst['latest_shipment_date']}", "Check with supplier; amend or let expire", iid, bank_id=inst.get("bank_id")))

        # A19: Bill of Entry pending > 90 days after payment
        if kind == "IMPORT_LC" and inst.get("boe_pending_days", 0) > boe_days:
            alerts.append(AlertCandidate("A19", "HIGH", f"Bill of Entry pending ({inst['boe_pending_days']}d): {ref}", "Paid drawing missing BoE (IDPMS)", "Submit BoE to bank for IDPMS closure", iid, bank_id=inst.get("bank_id")))

        # A20: Export realisation overdue
        if kind == "EXPORT_LC" and inst.get("realisation_overdue"):
            alerts.append(AlertCandidate("A20", "HIGH", f"Export realisation overdue: {ref}", "Proceeds not realised by due date + 30", "Follow up buyer/bank", iid, bank_id=inst.get("bank_id")))

        # A21: Replace and release bid BG
        if iid in bid_replaced_ids:
            alerts.append(AlertCandidate("A21", "MEDIUM", f"Replace and release bid BG: {ref}", "Performance BG issued for same tender", "Request bid BG return; cancel", iid, bank_id=inst.get("bank_id")))

    # A10: Bank limit near full (>= 90%)
    for snap in limit_snapshots:
        pct = Decimal(str(snap.get("utilisation_pct") or 0))
        if pct >= limit_warn_pct:
            alerts.append(AlertCandidate(
                rule_id="A10",
                severity="HIGH",
                title=f"Limit near full: {snap.get('bank_short')} {snap.get('limit_type')} at {pct}%",
                detail=f"Used {snap.get('used_inr')} of {snap.get('sanctioned_inr')}",
                recommended_action="Close overdue instruments / move limit / use another bank",
                bank_id=snap.get("bank_id"),
            ))

    # A12: Old reconciliation break (> 10 days)
    for brk in recon_breaks:
        if brk.get("status") in ("OPEN", "IN_PROGRESS"):
            age = int(brk.get("age_days") or 0)
            if age > break_age_days:
                alerts.append(AlertCandidate(
                    rule_id="A12",
                    severity="MEDIUM",
                    title=f"Reconciliation break open {age}d: {brk.get('break_type')}",
                    detail=f"Check {brk.get('check_id')} diff {brk.get('diff_inr')}",
                    recommended_action="Resolve or accept with reason",
                    break_id=brk.get("id"),
                    bank_id=brk.get("bank_id"),
                    instrument_id=brk.get("instrument_id"),
                ))

    # A23: Sanction renewal due (<= 60 days)
    for fl in sanctions_expiring or []:
        if fl.get("valid_to"):
            sdays = (fl["valid_to"] - as_of).days
            if sdays <= 60:
                alerts.append(AlertCandidate(
                    rule_id="A23",
                    severity="HIGH",
                    title=f"Sanction renewal due: {fl.get('bank_short')} {fl.get('limit_type')}",
                    detail=f"Valid to {fl['valid_to']} ({sdays} days left)",
                    recommended_action="Start sanction renewal with bank",
                    bank_id=fl.get("bank_id"),
                    due_date=fl["valid_to"],
                    days_to_due=sdays,
                ))

    # A24: Missing bank statement for last month
    for bm in banks_missing_statement or []:
        alerts.append(AlertCandidate(
            rule_id="A24",
            severity="MEDIUM",
            title=f"Bank statement missing: {bm.get('short_code')}",
            detail=f"No statement uploaded for {bm.get('missing_month')}",
            recommended_action="Request/upload bank statement",
            bank_id=bm.get("id"),
        ))

    return alerts
