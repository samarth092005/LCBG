"""P3/P4 — Single canonical `deal_state` service (one truth across every screen)."""

from __future__ import annotations

from datetime import date
from decimal import Decimal, ROUND_HALF_UP
from typing import Any, Dict, List, Optional


# STA-01: Brief §10 canonical lifecycle order (status only moves forward on evidence; ON_HOLD allowed anytime)
STATUS_ORDER: Dict[str, int] = {
    "REQUESTED": 10,
    "IN_APPROVAL": 20,
    "APPROVED_CREATE_IN_SAP": 30,
    "IMPORTED_CHECKING": 35,
    "ISSUED_AWAITING_ADVICE": 40,
    "ACTIVE": 50,
    "AMENDED": 55,
    "EXTENDED": 55,
    "REDUCED": 55,
    "UTILISED": 60,
    "INVOKED": 65,
    "RELEASED": 70,
    "EXPIRED": 70,
    "READY_TO_CLOSE": 80,
    "CLOSED": 90,
}

_FAILED_DOC_STATUSES = {"MISMATCH", "FAILED", "REJECTED", "NEEDS_REVIEW"}


def is_valid_status_transition(current: str, target: str) -> bool:
    """STA-01: Enforce forward-only lifecycle transitions (ON_HOLD allowed from any non-closed state)."""
    cur = str(current or "").strip().upper()
    tgt = str(target or "").strip().upper()
    if not tgt or cur == tgt:
        return True
    if cur == "CLOSED":
        return False
    if tgt == "ON_HOLD" or cur == "ON_HOLD":
        return True
    cur_rank = STATUS_ORDER.get(cur)
    tgt_rank = STATUS_ORDER.get(tgt)
    if cur_rank is None or tgt_rank is None:
        return True
    return tgt_rank >= cur_rank


def is_evidence_verified(doc: Optional[Dict[str, Any]]) -> bool:
    """STA-07: Only MATCHED/VERIFIED or person-confirmed NEEDS_REVIEW docs may tick a journey step."""
    if not doc:
        return False
    status = str(doc.get("extraction_status") or doc.get("state") or doc.get("status") or "").strip().upper()
    if status in {"MISMATCH", "FAILED", "REJECTED"}:
        return False
    if doc.get("confirmed_by"):
        return True
    if status == "NEEDS_REVIEW":
        return False
    return status in {"MATCHED", "VERIFIED", "APPROVED"}


def _parse_iso(val: Optional[str]) -> Optional[date]:
    if not val:
        return None
    try:
        return date.fromisoformat(str(val)[:10])
    except ValueError:
        return None


def compute_extend_or_pay(amount_inr: float | Decimal, commission_rate_pct: float | Decimal, extend_months: int = 6) -> Dict[str, Any]:
    """P4 UC1: compare extend cost vs immediate invocation payout using Decimal math."""
    amt = Decimal(str(amount_inr or 0))
    rate = Decimal(str(commission_rate_pct or 0))
    extend_cost = (amt * (rate / Decimal("100")) * (Decimal(str(extend_months)) / Decimal("12"))).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    pay_amt = amt.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    return {
        "extend_months": extend_months,
        "extend_cost_inr": float(extend_cost),
        "pay_amount_inr": float(pay_amt),
        "recommendation": "EXTEND_FOR_REVIEW" if extend_cost < amt * Decimal("0.05") else "CFO_DECISION",
    }


def build_deal_state(
    inst: Dict[str, Any],
    *,
    as_of: Optional[date] = None,
    blockers: Optional[List[Dict[str, Any]]] = None,
    default_source: str = "SIMULATED",
) -> Dict[str, Any]:
    """Build the single canonical deal_state used by Overview, Register, Drawer, Deal Page & Action Queue."""
    today = as_of or date.today()
    kind = str(inst.get("kind") or "")
    is_bg = kind in ("ISSUED_BG", "RECEIVED_BG", "SBLC")
    is_received_bg = kind == "RECEIVED_BG"
    docs = set(inst.get("docs") or [])
    active_blockers = list(blockers or [])

    start_d = _parse_iso(inst.get("start_date"))
    end_d = _parse_iso(inst.get("end_date"))
    claim_d = _parse_iso(inst.get("claim_expiry_date"))
    mat_d = _parse_iso(inst.get("maturity_date"))
    has_ref = bool(inst.get("bank_ref_no"))
    status = str(inst.get("status") or "ACTIVE")
    closed = status == "CLOSED"

    days_to_end = (end_d - today).days if end_d else None
    days_to_claim = (claim_d - today).days if claim_d else None
    days_to_mat = (mat_d - today).days if mat_d else None

    whats_missing: List[str] = []
    if is_bg and not is_received_bg and not claim_d and not closed:
        whats_missing.append("BG claim expiry date missing (DATA blocker)")
    if is_received_bg and "BANK_VERIFICATION" not in docs:
        whats_missing.append("Issuing bank verification letter/advice (DB-02)")
    if not is_bg and status == "PAYMENT_DUE" and "ACCEPTANCE_ADVICE" not in docs:
        whats_missing.append("Bank acceptance advice proof before payment")
    if is_bg and status in ("OVERDUE_FOR_CLOSURE", "READY_TO_CLOSE") and "CANCELLATION_ADVICE" not in docs:
        whats_missing.append("Bank cancellation advice required to close (R11)")
    if inst.get("lost_original"):
        whats_missing.append("Indemnity bond + maker-checker CFO approval for lost original BG")

    # Proof-only summary (never contradicts stages)
    if active_blockers:
        top = active_blockers[0]
        summary = f"Blocked: {top.get('why') or top.get('rule_id')}. Next owner: {top.get('whose_move') or 'TREASURY'}."
    elif is_received_bg and "BANK_VERIFICATION" not in docs:
        summary = "Received BG is not verified with the issuing bank yet — block PO advance until confirmed."
    elif not is_bg and status == "PAYMENT_DUE":
        if "ACCEPTANCE_ADVICE" in docs:
            summary = f"Acceptance proof is on file; payment is due on {inst.get('maturity_date')}."
        else:
            summary = f"SAP shows payment due on {inst.get('maturity_date')}, but bank acceptance proof is not uploaded yet."
    elif is_bg and status == "OVERDUE_FOR_CLOSURE":
        summary = "Claim period has passed, but bank cancellation advice is missing (R11) — commission may continue."
    elif closed:
        summary = "Closed with proof on file."
    else:
        summary = f"Active deal with {len(whats_missing)} missing item(s)." if whats_missing else "Active and within validity."

    provenance = {
        "deal_no": inst.get("source_deal_no") or ("SAP" if has_ref else default_source),
        "bank_ref_no": inst.get("source_bank_ref") or ("BANK" if has_ref else "MISSING"),
        "amount_inr": inst.get("source_amount") or default_source,
        "end_date": inst.get("source_end_date") or default_source,
        "claim_expiry_date": inst.get("source_claim_date") or ("MISSING" if (is_bg and not claim_d) else default_source),
        "docs": "DOCUMENT" if docs else "MISSING",
    }

    advance_blocked = bool(is_received_bg and "BANK_VERIFICATION" not in docs)
    closure_allowed = bool(
        not is_bg
        or "CANCELLATION_ADVICE" in docs
        or (inst.get("lost_original") and inst.get("indemnity_approved"))
    )

    return {
        "deal_no": inst.get("deal_no"),
        "kind": kind,
        "status": status,
        "as_of": today.isoformat(),
        "summary": summary,
        "whats_missing": whats_missing,
        "blockers": active_blockers,
        "provenance": provenance,
        "dates": {
            "start_date": start_d.isoformat() if start_d else None,
            "end_date": end_d.isoformat() if end_d else None,
            "claim_expiry_date": claim_d.isoformat() if claim_d else None,
            "maturity_date": mat_d.isoformat() if mat_d else None,
            "days_to_end": days_to_end,
            "days_to_claim": days_to_claim,
            "days_to_maturity": days_to_mat,
        },
        "gates": {
            "advance_blocked": advance_blocked,
            "closure_allowed": closure_allowed,
            "extend_or_pay": (
                compute_extend_or_pay(
                    Decimal(str(inst.get("amount_inr") or 0)),
                    Decimal(str(inst["commission_rate_pct"])),
                )
                if inst.get("commission_rate_pct") is not None
                else {"status": "NEEDS_REVIEW", "reason": "Commission rate missing from sanction/SAP data (no 1.2% default assumed)."}
            )
            if status == "INVOKED"
            else None,
        },
    }
