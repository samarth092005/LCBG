"""WF-5: Deterministic 11 Daily Exceptions rule set (EX-01..EX-11).

Pure read-only evaluation over deal dictionaries so it can be invoked from the
pipeline, HTTP engine service, or unit tests with zero database dependency.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any, Dict, List


def _parse_date(val: Any) -> date | None:
    if isinstance(val, date):
        return val
    if isinstance(val, str) and len(val) >= 10:
        try:
            return date.fromisoformat(val[:10])
        except ValueError:
            return None
    return None


def evaluate_daily_exceptions(deals: List[Dict[str, Any]], as_of: date) -> List[Dict[str, Any]]:
    """Return list of triggered daily exceptions across EX-01..EX-11."""
    out: List[Dict[str, Any]] = []

    def add(code: str, severity: str, deal: Dict[str, Any], message: str) -> None:
        out.append({
            "exception_id": code,
            "severity": severity,
            "deal_no": deal.get("deal_no"),
            "bank_ref_no": deal.get("bank_ref_no"),
            "message": message,
        })

    for d in deals:
        status = str(d.get("status") or "").upper()
        if status == "CLOSED":
            continue
        kind = str(d.get("kind") or "").upper()
        end_date = _parse_date(d.get("end_date"))
        claim_date = _parse_date(d.get("claim_expiry_date"))
        shipment_date = _parse_date(d.get("latest_shipment_date"))
        docs = {str(x).upper() for x in (d.get("docs") or [])}
        amount = Decimal(str(d.get("amount_inr") or d.get("amount") or 0))

        # EX-01: Deal deleted / missing in SAP
        if d.get("source_missing") or status == "MISSING_IN_SAP":
            add("EX-01", "CRITICAL", d, "Deal missing from latest full SAP extract.")

        # EX-02: Overdue BG/LC past expiry without closure
        if end_date and end_date < as_of and status != "READY_TO_CLOSE":
            add("EX-02", "HIGH", d, f"Past expiry date ({end_date.isoformat()}) and still open.")

        # EX-03: BG missing claim expiry date
        if "BG" in kind and claim_date is None:
            add("EX-03", "HIGH", d, "BG is missing claim expiry date.")

        # EX-04: BG claim expiry earlier than validity end date
        if "BG" in kind and end_date and claim_date and claim_date < end_date:
            add("EX-04", "CRITICAL", d, "BG claim expiry date precedes validity end date.")

        # EX-05: BG expiring within 30 days
        if "BG" in kind and end_date and 0 <= (end_date - as_of).days <= 30:
            add("EX-05", "MEDIUM", d, f"BG expires in {(end_date - as_of).days} day(s); extend or close decision due.")

        # EX-06: Received BG not verified with issuing bank (UC3)
        if kind == "RECEIVED_BG" and not d.get("bank_verified"):
            add("EX-06", "HIGH", d, "Received BG awaiting bank verification (UC3 gate).")

        # EX-07: Received BG advance released before bank verification
        if kind == "RECEIVED_BG" and d.get("advance_released") and not d.get("bank_verified"):
            add("EX-07", "CRITICAL", d, "Advance released before Received BG bank verification.")

        # EX-08: LC expiry before latest shipment + presentation window
        if "LC" in kind and end_date and shipment_date:
            pres_days = int(d.get("presentation_days") or 21)
            if (end_date - shipment_date).days < pres_days:
                add("EX-08", "HIGH", d, f"LC expiry does not cover shipment + {pres_days}d presentation window.")

        # EX-09: Import LC missing Bill of Entry (BOE) after settlement/drawing
        if kind == "IMPORT_LC" and d.get("settled") and "BILL_OF_ENTRY" not in docs:
            add("EX-09", "MEDIUM", d, "Settled import LC missing Bill of Entry (BOE) document.")

        # EX-10: Overdue closure missing cancellation advice
        if status == "OVERDUE_FOR_CLOSURE" and "BG" in kind and "CANCELLATION_ADVICE" not in docs:
            add("EX-10", "HIGH", d, "Overdue BG missing verified cancellation advice.")

        # EX-11: Zero or negative instrument amount
        if amount <= 0:
            add("EX-11", "CRITICAL", d, f"Invalid non-positive instrument amount ({amount}).")

    return out
