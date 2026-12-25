"""Milestones, status precedence, closure checklists & money released (02_BUSINESS_RULES.md §2, §4, §9, §12.2)."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any, Dict, List, Optional, Set, Tuple

from lcbg_engine.derive.calc import commission_wasted, yearly_commission_avoided

BG_LIFECYCLE = {"ISSUED_BG", "RECEIVED_BG", "SBLC"}


def derive_milestones(inst: Dict[str, Any], docs: Set[str], as_of: date) -> Tuple[str, List[Dict[str, Any]]]:
    """Return (current_milestone_id, full_milestone_list)."""
    kind = inst.get("kind", "")
    has_link = bool(inst.get("links"))
    has_maker_checker = bool(inst.get("created_by") and inst.get("checked_by"))
    has_bank_ref = bool(inst.get("bank_ref_no"))
    version_no = int(inst.get("version_no") or 1)
    end_date: Optional[date] = inst.get("end_date")

    if kind in BG_LIFECYCLE:
        steps = [
            ("B1", "Requested", has_link or bool(inst.get("requested"))),
            ("B2", "Deal created and checked", has_maker_checker),
            ("B3", "Issued and delivered", has_bank_ref and ("BG_SCAN" in docs or bool(inst.get("has_commission_flow")))),
        ]
        if kind == "RECEIVED_BG":
            steps.append(("B3V", "Verified with issuing bank", "BANK_VERIFICATION" in docs or bool(inst.get("sfms_advised")) or bool(inst.get("e_bg"))))
        steps.extend([
            ("B4", "Extended / reduced", version_no > 1),
            ("B5", "Validity passed", bool(end_date and as_of > end_date)),
            ("B6", "Invoked", bool(inst.get("has_invocation_flow")) or "DEMAND_LETTER" in docs),
            ("B7", "Released by beneficiary", "ORIGINAL_RETURNED" in docs or "RELEASE_LETTER" in docs),
            ("B8", "Cancelled by bank and closed", bool(inst.get("b8_closed")) or ("CANCELLATION_ADVICE" in docs and bool(inst.get("closure_complete")))),
        ])
    else:
        steps = [
            ("L1", "Need raised", has_link or bool(inst.get("requested"))),
            ("L2", "Deal created and checked", has_maker_checker),
            ("L3", "Issued", has_bank_ref and ("ISSUE_ADVICE" in docs or bool(inst.get("has_commission_flow")) or bool(inst.get("has_margin_flow")))),
            ("L4", "Amended", version_no > 1),
            ("L5", "Documents received", "DOC_ARRIVAL_ADVICE" in docs or bool(inst.get("has_gr_date"))),
            ("L6", "Documents accepted / discrepancy decided", "ACCEPTANCE_ADVICE" in docs or bool(inst.get("discrepancy_decided"))),
            ("L7", "Paid (sight) / maturity fixed (usance)", bool(inst.get("has_settlement_flow")) or bool(inst.get("maturity_date"))),
            ("L8", "Closed", bool(inst.get("l8_closed")) or bool(inst.get("closure_complete"))),
        ]

    current = steps[0][0]
    out = []
    for mid, label, reached in steps:
        if reached:
            current = mid
        out.append({"id": mid, "label": label, "reached": bool(reached)})
    return current, out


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

    # 1. DATA_ISSUE beats everything
    if has_blocking_validation or inst.get("data_issue"):
        return "DATA_ISSUE"

    # 2. CLOSED (including REPLACED / REVERSED_IN_SAP)
    if closed_reason in ("REPLACED", "REVERSED_IN_SAP"):
        return "CLOSED"
    if (is_bg and (milestone == "B8" or inst.get("b8_closed"))) or (not is_bg and (milestone == "L8" or inst.get("l8_closed"))):
        return "CLOSED"

    # 3. INVOKED (BG/SBLC)
    if is_bg and (bool(inst.get("has_invocation_flow")) or "DEMAND_LETTER" in dset):
        return "INVOKED"

    # Auto-renewal BG: never overdue before final_expiry_date unless non-renewal notice recorded
    if is_bg and inst.get("auto_renewal") and inst.get("final_expiry_date") and as_of < inst["final_expiry_date"] and not inst.get("non_renewal_notice_sent"):
        if end_date and (end_date - as_of).days <= expiring_soon_days:
            return "EXPIRING_SOON"
        return "ACTIVE"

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

    # 8. EXPIRING_SOON
    if end_date and (end_date - as_of).days <= expiring_soon_days:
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
    """Generate closure checklist items per 02_BUSINESS_RULES.md §9."""
    kind = inst.get("kind", "")
    if kind == "RECEIVED_BG":
        return [
            {"code": "RBG_1", "label": "Contract obligations of supplier complete", "done": bool(inst.get("obligation_done")), "auto": False},
            {"code": "RBG_2", "label": "Original BG returned to supplier (custody log)", "done": "ORIGINAL_RETURNED" in docs or bool(inst.get("original_returned")), "auto": False},
            {"code": "RBG_3", "label": "Deal closed in TRM", "done": bool(inst.get("sap_settled")), "auto": True},
        ]
    if kind in ("ISSUED_BG", "SBLC"):
        claim_expiry = inst.get("claim_expiry_date")
        cancel_date = inst.get("cancellation_date")
        return [
            {"code": "BG_1", "label": "Underlying obligation finished", "done": bool(inst.get("obligation_done") or (inst.get("contract_end_date") and as_of > inst["contract_end_date"])), "auto": False},
            {"code": "BG_2", "label": "Original returned or release letter received (B7)", "done": "ORIGINAL_RETURNED" in docs or "RELEASE_LETTER" in docs, "auto": False},
            {"code": "BG_3", "label": "Bank cancellation advice received (B8)", "done": "CANCELLATION_ADVICE" in docs, "auto": True},
            {"code": "BG_4", "label": "Claim expiry passed or bank cancelled earlier", "done": bool(cancel_date or (claim_expiry and as_of > claim_expiry)), "auto": True},
            {"code": "BG_5", "label": "Margin FD released", "done": bool(inst.get("margin_released")), "auto": True},
            {"code": "BG_6", "label": "Commission stopped after cancellation", "done": bool(cancel_date and not inst.get("charge_after_cancel")), "auto": True},
            {"code": "BG_7", "label": "Contingent liability removed in FI", "done": bool(inst.get("fi_cl_removed", True)), "auto": True},
            {"code": "BG_8", "label": "Deal settled/expired in TRM", "done": bool(inst.get("sap_settled")), "auto": True},
            {"code": "BG_9", "label": "Not on latest bank statement (R1)", "done": bool(not inst.get("on_latest_statement", False)), "auto": True},
        ]
    return [
        {"code": "LC_1", "label": "No documents pending; expired or fully utilised", "done": bool(not inst.get("docs_pending")), "auto": False},
        {"code": "LC_2", "label": "All payments made (usance bills paid)", "done": bool(inst.get("fully_paid")), "auto": True},
        {"code": "LC_3", "label": "Unused balance released", "done": bool(inst.get("unused_released")), "auto": True},
        {"code": "LC_4", "label": "Margin released", "done": bool(inst.get("margin_released")), "auto": True},
        {"code": "LC_5", "label": "Bill of Entry (import) / realisation (export) recorded", "done": bool(inst.get("boe_or_realised")), "auto": True},
        {"code": "LC_6", "label": "Deal settled/expired in TRM", "done": bool(inst.get("sap_settled")), "auto": True},
        {"code": "LC_7", "label": "Not on latest bank statement", "done": bool(not inst.get("on_latest_statement", False)), "auto": True},
    ]


def compute_wasted_for_instrument(inst: Dict[str, Any], status: str, as_of: date, gst_rate: Decimal = Decimal("0.18")) -> Decimal:
    amt = Decimal(str(inst.get("amount_inr") or 0))
    rate = Decimal(str(inst.get("commission_rate") or 0))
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
    rate = Decimal(str(inst.get("commission_rate") or 0))
    return {
        "closed_on": inst.get("cancellation_date") or as_of,
        "limit_freed_inr": amt,
        "margin_released_inr": margin,
        "yearly_commission_avoided_inr": yearly_commission_avoided(amt, rate, gst_rate=gst_rate),
    }
