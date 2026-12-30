"""Milestones (two-track gated), status precedence, closure checklists & money released.

Single source of truth for the entire TradeVault system:
- Main path counts for progress %:
  - BG/SBLC: B1 -> B2 -> B3 -> (B3V for RECEIVED_BG) -> B7 -> B8
  - LC:      L1 -> L2 -> L3 -> L5 -> L6 -> L7 -> L8
- Event track (badges/timeline markers, NOT progress %):
  - B4/L4 (extensions/amendments), B5 (validity passed), B6 (invoked - red)
- Unknown fact = NOT done (C1/C2/C3).
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any, Dict, List, Optional, Set, Tuple

from lcbg_engine.derive.calc import commission_wasted, yearly_commission_avoided

BG_LIFECYCLE = {"ISSUED_BG", "RECEIVED_BG", "SBLC"}


def derive_milestones(inst: Dict[str, Any], docs: Set[str], as_of: date) -> Tuple[str, List[Dict[str, Any]]]:
    """Return (current_main_milestone_id, full_two_track_milestone_list).

    Every row includes: id, label, track (MAIN|EVENT), reached, reached_on,
    evidence_type, evidence_ref, source, out_of_order, state (done|current|error|pending).
    """
    kind = inst.get("kind", "")
    has_link = bool(inst.get("links"))
    activity_status = str(inst.get("activity_status") or "").upper()
    has_maker = bool(inst.get("created_by"))
    has_checker = bool(inst.get("checked_by"))
    has_maker_checker = (has_maker and has_checker) or activity_status in ("CONTRACT", "SETTLED")
    has_bank_ref = bool(inst.get("bank_ref_no"))
    version_no = int(inst.get("version_no") or 1)
    end_date: Optional[date] = inst.get("end_date")
    start_date: Optional[date] = inst.get("start_date")
    doc_dates: Dict[str, date] = inst.get("doc_dates") or {}
    links_list = inst.get("links") or []

    def _row(
        mid: str,
        label: str,
        track: str,
        raw_reached: bool,
        reached_on: Optional[date] = None,
        ev_type: Optional[str] = None,
        ev_ref: Optional[str] = None,
        source: str = "ENGINE",
    ) -> Dict[str, Any]:
        return {
            "id": mid,
            "label": label,
            "track": track,
            "raw_reached": bool(raw_reached),
            "reached": bool(raw_reached),
            "reached_on": reached_on,
            "evidence_type": ev_type,
            "evidence_ref": ev_ref,
            "source": source,
            "out_of_order": False,
        }

    if kind in BG_LIFECYCLE:
        b1_inferred = has_link or bool(inst.get("requested")) or activity_status in ("ORDER", "CONTRACT", "SETTLED") or has_maker_checker or has_bank_ref
        rows = [
            _row("B1", "Requested", "MAIN", b1_inferred, start_date if b1_inferred else None, "LINK" if has_link else ("ACTIVITY" if activity_status else "INFERRED"), links_list[0] if links_list else (activity_status or "SAP_DEAL")),
            _row("B2", "Deal created and checked", "MAIN", has_maker_checker, start_date if has_maker_checker else None, "SAP_USER" if has_checker else "ACTIVITY", f"{inst.get('created_by') or ''}/{inst.get('checked_by') or ''}".strip("/") or activity_status or None),
            _row("B3", "Issued and delivered", "MAIN", has_bank_ref and ("BG_SCAN" in docs or bool(inst.get("has_commission_flow"))), doc_dates.get("BG_SCAN") or (start_date if has_bank_ref else None), "DOC" if "BG_SCAN" in docs else "FLOW", inst.get("bank_ref_no")),
        ]
        if kind == "RECEIVED_BG":
            verified = "BANK_VERIFICATION" in docs or bool(inst.get("sfms_advised")) or bool(inst.get("e_bg"))
            rows.append(_row("B3V", "Verified with issuing bank", "MAIN", verified, doc_dates.get("BANK_VERIFICATION"), "DOC" if "BANK_VERIFICATION" in docs else ("SFMS" if inst.get("sfms_advised") else "EBG"), inst.get("nesl_ebg_id") or ("BANK_VERIFICATION" if "BANK_VERIFICATION" in docs else None)))
        rows.extend([
            _row("B4", "Extended / reduced", "EVENT", version_no > 1, inst.get("last_version_date"), "VERSION", f"v{version_no}" if version_no > 1 else None),
            _row("B5", "Validity passed", "EVENT", bool(end_date and as_of > end_date), end_date if (end_date and as_of > end_date) else None, "DATE", str(end_date) if end_date else None),
            _row("B6", "Invoked", "EVENT", bool(inst.get("has_invocation_flow")) or "DEMAND_LETTER" in docs, doc_dates.get("DEMAND_LETTER"), "DOC" if "DEMAND_LETTER" in docs else "FLOW", "DEMAND_LETTER" if "DEMAND_LETTER" in docs else None),
            _row("B7", "Released by beneficiary", "MAIN", "ORIGINAL_RETURNED" in docs or "RELEASE_LETTER" in docs, inst.get("release_date") or doc_dates.get("RELEASE_LETTER") or doc_dates.get("ORIGINAL_RETURNED"), "DOC", "RELEASE_LETTER" if "RELEASE_LETTER" in docs else ("ORIGINAL_RETURNED" if "ORIGINAL_RETURNED" in docs else None)),
            # M8: B8 requires cancellation advice AND complete closure checklist (or REPLACED/REVERSED_IN_SAP override)
            _row("B8", "Cancelled by bank and closed", "MAIN", bool(inst.get("b8_closed")) or ("CANCELLATION_ADVICE" in docs and bool(inst.get("closure_complete"))), inst.get("cancellation_date") or doc_dates.get("CANCELLATION_ADVICE"), "DOC" if "CANCELLATION_ADVICE" in docs else "STATUS", "CANCELLATION_ADVICE" if "CANCELLATION_ADVICE" in docs else inst.get("closed_reason")),
        ])
    else:
        l1_inferred = has_link or bool(inst.get("requested")) or activity_status in ("ORDER", "CONTRACT", "SETTLED") or has_maker_checker or has_bank_ref
        rows = [
            _row("L1", "Need raised", "MAIN", l1_inferred, start_date if l1_inferred else None, "LINK" if has_link else ("ACTIVITY" if activity_status else "INFERRED"), links_list[0] if links_list else (activity_status or "SAP_DEAL")),
            _row("L2", "Deal created and checked", "MAIN", has_maker_checker, start_date if has_maker_checker else None, "SAP_USER" if has_checker else "ACTIVITY", f"{inst.get('created_by') or ''}/{inst.get('checked_by') or ''}".strip("/") or activity_status or None),
            _row("L3", "Issued", "MAIN", has_bank_ref and ("ISSUE_ADVICE" in docs or bool(inst.get("has_commission_flow")) or bool(inst.get("has_margin_flow"))), doc_dates.get("ISSUE_ADVICE") or (start_date if has_bank_ref else None), "DOC" if "ISSUE_ADVICE" in docs else "FLOW", inst.get("bank_ref_no")),
            _row("L4", "Amended", "EVENT", version_no > 1, inst.get("last_version_date"), "VERSION", f"v{version_no}" if version_no > 1 else None),
            _row("L5", "Documents received", "MAIN", "DOC_ARRIVAL_ADVICE" in docs or bool(inst.get("has_gr_date")), doc_dates.get("DOC_ARRIVAL_ADVICE") or inst.get("first_drawing_date"), "DOC" if "DOC_ARRIVAL_ADVICE" in docs else "DRAWING", inst.get("first_bl_no") or ("DOC_ARRIVAL_ADVICE" if "DOC_ARRIVAL_ADVICE" in docs else None)),
            _row("L6", "Documents accepted / discrepancy decided", "MAIN", "ACCEPTANCE_ADVICE" in docs or bool(inst.get("discrepancy_decided")), doc_dates.get("ACCEPTANCE_ADVICE") or inst.get("discrepancy_date"), "DOC" if "ACCEPTANCE_ADVICE" in docs else "DISCREPANCY", inst.get("discrepancy_decision")),
            _row("L7", "Paid (sight) / maturity fixed (usance)", "MAIN", bool(inst.get("has_settlement_flow")) or bool(inst.get("maturity_date")), inst.get("maturity_date") or inst.get("last_paid_date"), "FLOW" if inst.get("has_settlement_flow") else "DATE", str(inst.get("maturity_date")) if inst.get("maturity_date") else None),
            # M8: L8 requires closure checklist complete (unless REPLACED/REVERSED_IN_SAP override)
            _row("L8", "Closed", "MAIN", bool(inst.get("l8_closed")) or bool(inst.get("closure_complete")), inst.get("cancellation_date"), "CLOSURE", inst.get("closed_reason") or "CHECKLIST_COMPLETE"),
        ]

    # Sequential gating on MAIN track (M4): flag out_of_order evidence if prior main step is not reached
    prev_main_ok = True
    current_main = rows[0]["id"]
    current_assigned = False
    for r in rows:
        if r["track"] == "MAIN":
            if r["raw_reached"]:
                if prev_main_ok:
                    r["reached"] = True
                    r["state"] = "done"
                    current_main = r["id"]
                else:
                    # Evidence arrived early before previous main-path step!
                    r["reached"] = False
                    r["out_of_order"] = True
                    r["state"] = "error"
                    prev_main_ok = False
            else:
                r["reached"] = False
                if not current_assigned and prev_main_ok:
                    r["state"] = "current"
                    current_assigned = True
                else:
                    r["state"] = "pending"
                prev_main_ok = False
        else:
            # EVENT track (B4, B5, B6, L4)
            if r["id"] == "B6" and r["raw_reached"]:
                r["state"] = "error"
            elif r["raw_reached"]:
                r["state"] = "done"
            else:
                r["state"] = "pending"

    out = [
        {k: v for k, v in r.items() if k != "raw_reached"}
        for r in rows
    ]
    return current_main, out


def derive_status(
    inst: Dict[str, Any],
    *,
    as_of: date,
    has_blocking_validation: bool = False,
    milestone: Optional[str] = None,
    docs: Optional[Set[str]] = None,
    expiring_soon_days: int = 30,
    payment_due_days: int = 30,
) -> str:
    """Status logic per 02_BUSINESS_RULES.md §4 & §12.2 — first matching rule wins."""
    dset = docs or set()
    kind = inst.get("kind", "")
    is_bg = kind in BG_LIFECYCLE
    end_date: Optional[date] = inst.get("end_date")
    claim_expiry: Optional[date] = inst.get("claim_expiry_date")
    maturity_date: Optional[date] = inst.get("maturity_date")
    closed_reason = inst.get("closed_reason")

    # 1. DATA_ISSUE beats everything (including possible fake BG!)
    if has_blocking_validation or inst.get("data_issue") or inst.get("verification_failed"):
        return "DATA_ISSUE"

    # 2. CLOSED (including REPLACED / REVERSED_IN_SAP override)
    if closed_reason in ("REPLACED", "REVERSED_IN_SAP"):
        return "CLOSED"
    if (is_bg and (milestone == "B8" or inst.get("b8_closed"))) or (not is_bg and (milestone == "L8" or inst.get("l8_closed"))):
        return "CLOSED"

    # 3. INVOKED (BG/SBLC)
    if is_bg and (bool(inst.get("has_invocation_flow")) or "DEMAND_LETTER" in dset):
        return "INVOKED"

    # Auto-renewal BG (S4/S5): never overdue before final_expiry_date unless non-renewal notice recorded
    if is_bg and inst.get("auto_renewal") and inst.get("final_expiry_date") and not inst.get("non_renewal_notice_sent"):
        if as_of < inst["final_expiry_date"]:
            if end_date and 0 <= (end_date - as_of).days <= expiring_soon_days:
                return "EXPIRING_SOON"
            return "ACTIVE"
        # Past final_expiry_date -> overdue!
        return "OVERDUE_FOR_CLOSURE"

    # 4. OVERDUE_FOR_CLOSURE
    if is_bg and claim_expiry and as_of > claim_expiry:
        return "OVERDUE_FOR_CLOSURE"
    if not is_bg and end_date and as_of > end_date and not inst.get("docs_pending"):
        if inst.get("fully_paid"):
            return "READY_TO_CLOSE"
        return "OVERDUE_FOR_CLOSURE"

    # 5. READY_TO_CLOSE
    if is_bg and ("ORIGINAL_RETURNED" in dset or "RELEASE_LETTER" in dset):
        return "READY_TO_CLOSE"
    if not is_bg and (inst.get("fully_utilised") or (end_date and as_of > end_date and inst.get("fully_paid"))):
        return "READY_TO_CLOSE"

    # 6. IN_CLAIM_PERIOD (BG/SBLC)
    if is_bg and end_date and claim_expiry and end_date < as_of <= claim_expiry:
        return "IN_CLAIM_PERIOD"

    # 7. PAYMENT_DUE (usance LC within 30 days or past due unpaid)
    if not is_bg and maturity_date and not inst.get("fully_paid"):
        if (maturity_date - as_of).days <= payment_due_days:
            return "PAYMENT_DUE"

    # 8. EXPIRING_SOON (S3: strictly >= 0 days so expired LCs with pending docs don't say "Expiring soon")
    if end_date and 0 <= (end_date - as_of).days <= expiring_soon_days:
        return "EXPIRING_SOON"

    # 9. ACTIVE
    if milestone in ("L3", "L4", "L5", "L6", "L7", "B3", "B3V", "B4", "B5") or inst.get("issued"):
        return "ACTIVE"

    # 10. IN_APPROVAL
    if milestone in ("L2", "B2") or (inst.get("created_by") and inst.get("checked_by")):
        return "IN_APPROVAL"

    # 11. REQUESTED
    return "REQUESTED"


def derive_closure_checklist(inst: Dict[str, Any], docs: Set[str], as_of: date) -> List[Dict[str, Any]]:
    """Generate closure checklist items per 02_BUSINESS_RULES.md §9.

    Strict rule (C1/C2/C3): UNKNOWN = NOT DONE.
    """
    kind = inst.get("kind", "")
    on_stmt = inst.get("on_latest_statement")  # True | False | None (unknown)
    not_on_stmt_proven = (on_stmt is False) and bool(inst.get("has_bank_statement"))

    if kind == "RECEIVED_BG":
        return [
            {"code": "RBG_1", "label": "Contract obligations of supplier complete", "done": bool(inst.get("obligation_done")), "auto": False},
            {"code": "RBG_2", "label": "Original BG returned to supplier (custody log)", "done": "ORIGINAL_RETURNED" in docs or bool(inst.get("original_returned")), "auto": False},
            {"code": "RBG_3", "label": "Deal closed in TRM", "done": bool(inst.get("sap_settled")), "auto": True},
            {"code": "RBG_4", "label": "Claim lodged before claim expiry if supplier defaulted", "done": bool(inst.get("has_invocation_flow")) or "DEMAND_LETTER" in docs or bool(inst.get("no_default_confirmed")), "auto": False},
        ]
    if kind in ("ISSUED_BG", "SBLC"):
        claim_expiry = inst.get("claim_expiry_date")
        cancel_date = inst.get("cancellation_date")
        return [
            {"code": "BG_1", "label": "Underlying obligation finished", "done": bool(inst.get("obligation_done") or (inst.get("contract_end_date") and as_of > inst["contract_end_date"])), "auto": False},
            {"code": "BG_2", "label": "Original returned or release letter received (B7)", "done": "ORIGINAL_RETURNED" in docs or "RELEASE_LETTER" in docs, "auto": False},
            {"code": "BG_3", "label": "Bank cancellation advice received (B8)", "done": "CANCELLATION_ADVICE" in docs, "auto": True},
            {"code": "BG_4", "label": "Claim expiry passed or bank cancelled earlier", "done": bool(cancel_date or ("CANCELLATION_ADVICE" in docs) or (claim_expiry and as_of > claim_expiry)), "auto": True},
            {"code": "BG_5", "label": "Margin FD released", "done": bool(inst.get("margin_released")), "auto": True},
            {"code": "BG_6", "label": "Commission stopped after cancellation", "done": bool(cancel_date and inst.get("charge_after_cancel") is False), "auto": True},
            {"code": "BG_7", "label": "Contingent liability removed in FI", "done": bool(inst.get("fi_cl_removed")), "auto": True},  # C1: default False!
            {"code": "BG_8", "label": "Deal settled/expired in TRM", "done": bool(inst.get("sap_settled")), "auto": True},
            {"code": "BG_9", "label": "Not on latest bank statement (R1)", "done": not_on_stmt_proven, "auto": True},  # C2: unknown = False!
        ]
    docs_pending = inst.get("docs_pending")  # True | False | None (unknown)
    remaining_bal = inst.get("remaining_balance_inr")
    bal_zero = (remaining_bal is not None and Decimal(str(remaining_bal)) <= Decimal("0"))
    return [
        {"code": "LC_1", "label": "No documents pending; expired or fully utilised", "done": (docs_pending is False), "auto": False},  # C3: unknown = False!
        {"code": "LC_2", "label": "All payments made (usance bills paid)", "done": bool(inst.get("fully_paid") or bal_zero), "auto": True},
        {"code": "LC_3", "label": "Unused balance released", "done": bool(inst.get("unused_released") or bal_zero), "auto": True},
        {"code": "LC_4", "label": "Margin released", "done": bool(inst.get("margin_released")), "auto": True},
        {"code": "LC_5", "label": "Bill of Entry (import) / realisation (export) recorded", "done": bool(inst.get("boe_or_realised")), "auto": True},
        {"code": "LC_6", "label": "Deal settled/expired in TRM", "done": bool(inst.get("sap_settled")), "auto": True},
        {"code": "LC_7", "label": "Not on latest bank statement", "done": not_on_stmt_proven, "auto": True},  # C2: unknown = False!
    ]


def compute_wasted_for_instrument(inst: Dict[str, Any], status: str, as_of: date, gst_rate: Decimal = Decimal("0.18")) -> Decimal:
    # S6: never guess commission for RECEIVED_BG / EXPORT_LC where we pay zero commission
    if inst.get("kind") in ("RECEIVED_BG", "EXPORT_LC") or inst.get("direction") != "ISSUED":
        return Decimal("0.00")
    rate_raw = inst.get("commission_rate")
    if rate_raw is None:
        return Decimal("0.00")
    amt = Decimal(str(inst.get("amount_inr") or 0))
    rate = Decimal(str(rate_raw))
    if status == "OVERDUE_FOR_CLOSURE" and inst.get("claim_expiry_date"):
        return commission_wasted(amt, rate, inst["claim_expiry_date"], as_of, gst_rate=gst_rate)
    if status == "READY_TO_CLOSE" and inst.get("release_date"):
        return commission_wasted(amt, rate, inst["release_date"], as_of, gst_rate=gst_rate)
    return Decimal("0.00")


def compute_money_released(inst: Dict[str, Any], as_of: date, gst_rate: Decimal = Decimal("0.18")) -> Optional[Dict[str, Any]]:
    """Excluded if closed_reason in ('REPLACED', 'REVERSED_IN_SAP', 'INVOKED_PAID')."""
    if inst.get("closed_reason") in ("REPLACED", "REVERSED_IN_SAP", "INVOKED_PAID"):
        return None
    amt = Decimal(str(inst.get("amount_inr") or 0))
    margin = Decimal(str(inst.get("required_margin_inr") or 0))
    rate_raw = inst.get("commission_rate")
    rate = Decimal(str(rate_raw)) if rate_raw is not None else Decimal("0")
    return {
        "closed_on": inst.get("cancellation_date") or as_of,
        "limit_freed_inr": amt,
        "margin_released_inr": margin,
        "yearly_commission_avoided_inr": yearly_commission_avoided(amt, rate, gst_rate=gst_rate),
    }
