"""WF-5: Deterministic Daily Exceptions rule set (EX-01..EX-15).

Pure read-only evaluation over deal dictionaries (and optional bank limit rows)
with Brief Section 8 enriched fields: rule_id (R01..R15), counterparty, bank,
amount_inr, days_to_deadline, owner, suggested_next_action, and lifecycle_bucket.
"""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal
from typing import Any, Dict, List, Optional, Set

from lcbg_engine.agents.guardrails import load_thresholds
from lcbg_engine.rule_helpers import banking_days_between


def _parse_date(val: Any) -> Optional[date]:
    if isinstance(val, date):
        return val
    if isinstance(val, str) and len(val) >= 10:
        try:
            return date.fromisoformat(val[:10])
        except ValueError:
            return None
    return None


def evaluate_daily_exceptions(
    deals: List[Dict[str, Any]],
    as_of: date,
    *,
    limits: Optional[List[Dict[str, Any]]] = None,
    holidays: Optional[Set[date]] = None,
    thresholds: Optional[Dict[str, Any]] = None,
) -> List[Dict[str, Any]]:
    """Return enriched daily exceptions across EX-01..EX-15."""
    cfg = thresholds or load_thresholds()
    limit_warn_pct = Decimal(str(cfg.get("limit_warning_pct", 90)))
    bg_verify_sla_bd = int(cfg.get("bg_verify_sla_working_days", 5))
    pres_default = int(cfg.get("lc_presentation_days_default", 21))
    exam_sla_bd = int(cfg.get("bank_exam_normal_days", 5))

    out: List[Dict[str, Any]] = []

    def add(
        code: str,
        severity: str,
        deal: Dict[str, Any],
        message: str,
        *,
        rule_id: str,
        owner: str = "TREASURY",
        suggested_next_action: str = "Review and take action",
        days_to_deadline: Optional[int] = None,
        lifecycle_bucket: Optional[str] = None,
    ) -> None:
        amount = Decimal(str(deal.get("amount_inr") or deal.get("amount") or 0))
        entry: Dict[str, Any] = {
            "exception_id": code,
            "rule_id": rule_id,
            "severity": severity,
            "deal_no": deal.get("deal_no"),
            "bank_ref_no": deal.get("bank_ref_no"),
            "bank": deal.get("bank") or deal.get("bank_id") or deal.get("bank_short"),
            "counterparty": deal.get("counterparty") or deal.get("beneficiary") or deal.get("applicant"),
            "amount_inr": str(amount),
            "days_to_deadline": days_to_deadline,
            "owner": owner,
            "suggested_next_action": suggested_next_action,
            "message": message,
        }
        if lifecycle_bucket:
            entry["lifecycle_bucket"] = lifecycle_bucket
        out.append(entry)

    for d in deals:
        status = str(d.get("status") or "").upper()
        if status == "CLOSED":
            continue
        kind = str(d.get("kind") or "").upper()
        end_date = _parse_date(d.get("end_date"))
        claim_date = _parse_date(d.get("claim_expiry_date"))
        shipment_date = _parse_date(d.get("latest_shipment_date"))
        receipt_date = _parse_date(d.get("receipt_date"))
        settlement_date = _parse_date(d.get("settlement_date"))
        disc_date = _parse_date(d.get("discrepancy_received_date"))
        docs = {str(x).upper() for x in (d.get("docs") or [])}
        amount = Decimal(str(d.get("amount_inr") or d.get("amount") or 0))

        # EX-01: Deal deleted / missing in SAP
        if d.get("source_missing") or status == "MISSING_IN_SAP":
            add(
                "EX-01",
                "CRITICAL",
                d,
                "Deal missing from latest full SAP extract.",
                rule_id="R15",
                owner="TREASURY",
                suggested_next_action="Verify deal status in SAP S21 before marking closed",
            )

        # EX-02: Overdue BG/LC past expiry — split IN_CLAIM_PERIOD vs DEAD_PAST_CLAIM (I-02)
        if end_date and end_date < as_of and status != "READY_TO_CLOSE":
            if "BG" in kind and claim_date is not None:
                if claim_date >= as_of:
                    days_left = (claim_date - as_of).days
                    add(
                        "EX-02",
                        "HIGH",
                        d,
                        f"Past validity ({end_date.isoformat()}) but still inside claim period until {claim_date.isoformat()}; commission still active.",
                        rule_id="R04",
                        owner="CONTRACT_OWNER",
                        days_to_deadline=days_left,
                        lifecycle_bucket="IN_CLAIM_PERIOD",
                        suggested_next_action="Confirm obligation completion and obtain release letter before claim expiry",
                    )
                else:
                    overdue_days = (as_of - claim_date).days
                    add(
                        "EX-02",
                        "HIGH",
                        d,
                        f"Dead BG: past claim expiry ({claim_date.isoformat()}) by {overdue_days}d and still open; NFB limit & margin blocked.",
                        rule_id="R11",
                        owner="TREASURY",
                        days_to_deadline=-overdue_days,
                        lifecycle_bucket="DEAD_PAST_CLAIM",
                        suggested_next_action="Request bank cancellation advice and close BG to release NFB limit & margin FD",
                    )
            else:
                overdue_days = (as_of - end_date).days
                add(
                    "EX-02",
                    "HIGH",
                    d,
                    f"Past expiry date ({end_date.isoformat()}) and still open.",
                    rule_id="R03" if "LC" in kind else "R04",
                    owner="TREASURY",
                    days_to_deadline=-overdue_days,
                    lifecycle_bucket="EXPIRED_NO_CLAIM_DATE",
                    suggested_next_action="Verify unutilised balance/claim status and initiate closure",
                )

        # EX-03: BG missing claim expiry date
        if "BG" in kind and claim_date is None:
            add(
                "EX-03",
                "HIGH",
                d,
                "BG is missing claim expiry date.",
                rule_id="R04",
                owner="TREASURY",
                suggested_next_action="Extract claim expiry date from BG copy or bank confirmation",
            )

        # EX-04: BG claim expiry earlier than validity end date
        if "BG" in kind and end_date and claim_date and claim_date < end_date:
            add(
                "EX-04",
                "CRITICAL",
                d,
                "BG claim expiry date precedes validity end date.",
                rule_id="R04",
                owner="LEGAL",
                suggested_next_action="Correct date or request bank amendment immediately",
            )

        # EX-05: BG expiring within 30 / 15 / 7 days (tiered severity per Brief §8)
        if "BG" in kind and end_date and 0 <= (end_date - as_of).days <= 30:
            days_left = (end_date - as_of).days
            sev = "CRITICAL" if days_left <= 7 else ("HIGH" if days_left <= 15 else "MEDIUM")
            add(
                "EX-05",
                sev,
                d,
                f"BG expires in {days_left} day(s); extend or close decision due.",
                rule_id="R09",
                owner="CONTRACT_OWNER",
                days_to_deadline=days_left,
                suggested_next_action="Escalate extend-or-pay decision to Contract Owner & CFO (APPROVER)",
            )

        # EX-06: Received BG not verified with issuing bank (UC3)
        if kind == "RECEIVED_BG" and not d.get("bank_verified"):
            add(
                "EX-06",
                "HIGH",
                d,
                "Received BG awaiting bank verification (UC3 gate).",
                rule_id="R10",
                owner="PURCHASE",
                suggested_next_action="Verify BG via SFMS/branch confirmation before releasing PO advance",
            )
            # EX-15: Working-day SLA breach (> bg_verify_sla_working_days)
            if receipt_date:
                bd_waiting = banking_days_between(receipt_date, as_of, holidays)
                if bd_waiting > bg_verify_sla_bd:
                    add(
                        "EX-15",
                        "CRITICAL",
                        d,
                        f"Received BG unverified for {bd_waiting} banking day(s) (SLA: {bg_verify_sla_bd}).",
                        rule_id="R10",
                        owner="PURCHASE",
                        days_to_deadline=bg_verify_sla_bd - bd_waiting,
                        suggested_next_action="Escalate bank verification immediately; keep PO advance blocked",
                    )

        # EX-07: Received BG advance released before bank verification
        if kind == "RECEIVED_BG" and d.get("advance_released") and not d.get("bank_verified"):
            add(
                "EX-07",
                "CRITICAL",
                d,
                "Advance released before Received BG bank verification.",
                rule_id="R10",
                owner="CFO",
                suggested_next_action="Freeze further releases and obtain urgent issuing-bank confirmation",
            )

        # EX-08: LC expiry before latest shipment + presentation window
        if "LC" in kind and end_date and shipment_date:
            pres_days = int(d.get("presentation_days") or pres_default)
            if (end_date - shipment_date).days < pres_days:
                add(
                    "EX-08",
                    "HIGH",
                    d,
                    f"LC expiry does not cover shipment + {pres_days}d presentation window.",
                    rule_id="R03",
                    owner="TREASURY",
                    days_to_deadline=(end_date - as_of).days,
                    suggested_next_action="Amend LC expiry date or pull latest shipment date forward",
                )

        # EX-09: Import LC missing Bill of Entry (BOE) after settlement/drawing
        if kind == "IMPORT_LC" and d.get("settled") and "BILL_OF_ENTRY" not in docs:
            add(
                "EX-09",
                "MEDIUM",
                d,
                "Settled import LC missing Bill of Entry (BOE) document.",
                rule_id="R12",
                owner="IMPORTS",
                suggested_next_action="Upload Bill of Entry and submit to AD bank for IDPMS reconciliation",
            )
            # EX-13: FEMA 2026 IDPMS — contract payment date based; ≤₹10L eligible for importer declaration closure
            amt_inr = Decimal(str(d.get("amount_inr") or 0))
            contract_due = _parse_date(d.get("contract_payment_due_date") or d.get("ad_extended_due_date"))
            if contract_due:
                days_left = (contract_due - as_of).days
                if days_left <= 30:
                    note = " (≤₹10 L: eligible for importer declaration closure)" if Decimal("0") < amt_inr <= Decimal("1000000") else ""
                    add(
                        "EX-13",
                        "CRITICAL" if days_left < 0 else "HIGH",
                        d,
                        f"IDPMS contract payment due {contract_due.isoformat()} ({days_left}d left) with no BOE{note}.",
                        rule_id="R12",
                        owner="IMPORTS",
                        days_to_deadline=days_left,
                        suggested_next_action="Submit BOE / AD bank extension or importer declaration (≤₹10 L) under FEMA 2026",
                    )
            elif settlement_date:
                age_days = (as_of - settlement_date).days
                if age_days >= 150:
                    note = " (≤₹10 L: eligible for importer declaration closure)" if Decimal("0") < amt_inr <= Decimal("1000000") else ""
                    add(
                        "EX-13",
                        "CRITICAL" if age_days >= 180 else "HIGH",
                        d,
                        f"IDPMS follow-up: settled {age_days}d ago with no BOE (FEMA 2026: contract-based term{note}).",
                        rule_id="R12",
                        owner="IMPORTS",
                        days_to_deadline=180 - age_days,
                        suggested_next_action="Confirm contract payment date; submit BOE or declaration (≤₹10 L) to AD bank",
                    )

        # EX-14: Export LC EDPMS 15-month (450d) realisation window (warn at 420d)
        if kind == "EXPORT_LC" and shipment_date and not d.get("realisation_closed"):
            age_days = (as_of - shipment_date).days
            if age_days >= 420:
                add(
                    "EX-14",
                    "CRITICAL" if age_days >= 450 else "HIGH",
                    d,
                    f"EDPMS risk: export LC shipped {age_days}d ago without realisation (15-month / 450d window).",
                    rule_id="R12",
                    owner="EXPORT_DESK",
                    days_to_deadline=450 - age_days,
                    suggested_next_action="Follow up with negotiating bank for realisation advice / EDPMS closure",
                )

        # EX-10: Overdue closure missing cancellation advice
        if status == "OVERDUE_FOR_CLOSURE" and "BG" in kind and "CANCELLATION_ADVICE" not in docs:
            add(
                "EX-10",
                "HIGH",
                d,
                "Overdue BG missing verified cancellation advice.",
                rule_id="R11",
                owner="TREASURY",
                suggested_next_action="Send cancellation chase letter to beneficiary and issuing bank",
            )

        # EX-11: Zero or negative instrument amount
        if amount <= 0:
            add(
                "EX-11",
                "CRITICAL",
                d,
                f"Invalid non-positive instrument amount ({amount}).",
                rule_id="R06",
                owner="DATA",
                suggested_next_action="Correct nominal amount in source extract / SAP master",
            )

        # Discrepancy notice SLA (2 banking days)
        if disc_date and not d.get("discrepancy_decision"):
            bd_wait = banking_days_between(disc_date, as_of, holidays)
            if bd_wait > 2:
                add(
                    "EX-16",
                    "CRITICAL",
                    d,
                    f"LC discrepancy notice pending {bd_wait} banking day(s) without waive/reject decision (SLA: 2; exam norm: {exam_sla_bd}bd).",
                    rule_id="R07",
                    owner="APPROVER",
                    days_to_deadline=2 - bd_wait,
                    suggested_next_action="Record CFO (APPROVER) waive or reject decision immediately",
                )

        # BG-04: Claim period < 12 months legal review warning (Indian Contract Act s.28 Exc. 3)
        if "BG" in kind and end_date and claim_date and claim_date > end_date:
            claim_gap_days = (claim_date - end_date).days
            if claim_gap_days < 365:
                add(
                    "BG-04",
                    "INFO",
                    d,
                    f"BG claim period is {claim_gap_days}d (< 12 months) after expiry — flag for Legal review (Contract Act s.28 Exc. 3).",
                    rule_id="R04",
                    owner="LEGAL",
                    days_to_deadline=claim_gap_days,
                    suggested_next_action="Confirm enforceability of <12-month claim clause with Legal / issuing bank",
                )

    # EX-12 / LM-01: Bank NFB limit utilisation (LIMIT_BREACH > 100%, LIMIT_TIGHT >= 90%)
    for lim in (limits or []):
        util_pct = Decimal(str(lim.get("utilisation_pct") or 0))
        headroom = Decimal(str(lim.get("sanctioned_inr") or 0)) - Decimal(str(lim.get("used_inr") or 0))
        if headroom < 0 or util_pct >= limit_warn_pct:
            bank_name = lim.get("bank_short") or lim.get("bank_id") or "UNKNOWN"
            ltype = lim.get("limit_type") or "NFB"
            is_breach = headroom < 0 or util_pct > Decimal("100")
            exc_type = "LIMIT_BREACH" if is_breach else "LIMIT_TIGHT"
            out.append({
                "exception_id": "EX-12",
                "exception_type": exc_type,
                "rule_id": "R01",
                "severity": "CRITICAL" if is_breach or util_pct >= Decimal("95") else "HIGH",
                "deal_no": None,
                "bank_ref_no": f"{bank_name}-{ltype}",
                "bank": bank_name,
                "counterparty": None,
                "amount_inr": str(headroom),
                "days_to_deadline": 0,
                "owner": "TREASURY_HEAD",
                "suggested_next_action": "Review limit enhancement or route new issuance to alternate bank",
                "message": f"{exc_type}: {bank_name} {ltype} limit utilisation at {util_pct}% (threshold: {limit_warn_pct}%).",
            })

    # STA-06: Deduplicate by (deal_no, bank_ref_no, exception_id, rule_id) so counts stay stable
    seen = set()
    deduped: List[Dict[str, Any]] = []
    for item in out:
        key = (
            str(item.get("deal_no") or ""),
            str(item.get("bank_ref_no") or ""),
            str(item.get("exception_id") or ""),
            str(item.get("rule_id") or ""),
        )
        if key in seen:
            continue
        seen.add(key)
        deduped.append(item)
    return deduped


def compute_rule_due_date(expiry_date: date, lead_days: int = 30) -> date:
    """STA-08: Alert/review due date is the rule trigger date (expiry - lead_days), never raw expiry."""
    return expiry_date - timedelta(days=int(lead_days))
