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


def _load_playbooks() -> Dict[str, Any]:
    """Load canonical playbooks from config/playbooks.yaml (cached per process)."""
    import pathlib
    import yaml

    cache = getattr(_load_playbooks, "_cache", None)
    if cache is not None:
        return cache
    candidates = [
        pathlib.Path(__file__).resolve().parents[3] / "config" / "playbooks.yaml",
        pathlib.Path.cwd() / "config" / "playbooks.yaml",
    ]
    for p in candidates:
        if p.exists():
            data = yaml.safe_load(p.read_text(encoding="utf-8")) or {}
            pbs = data.get("playbooks") or {}
            _load_playbooks._cache = pbs  # type: ignore[attr-defined]
            return pbs
    _load_playbooks._cache = {}  # type: ignore[attr-defined]
    return {}


def situation(deal: Dict[str, Any], as_of: Optional[date] = None) -> Dict[str, Any]:
    """Deploy 1 §C: Select canonical playbook card from kind + status + attention_flag + facts.

    Returns {situation, headline, why, options, documents_for_step, next_status}.
    Falls back to NO_PLAYBOOK (never guesses BG wording on an LC or received BG).
    """
    pbs = _load_playbooks()
    kind = str(deal.get("kind") or "ISSUED_BG").upper()
    status = str(deal.get("status") or "").upper()
    flag = str(deal.get("attention_flag") or "").lower()
    open_item = str(deal.get("open_item") or "").lower()
    combined = f"{flag} {open_item}"
    is_received_bg = kind == "RECEIVED_BG"
    is_lc = "LC" in kind and kind != "SBLC"
    is_export_lc = kind == "EXPORT_LC"

    key = "NO_PLAYBOOK"
    if status == "CLOSED":
        key = "CLOSED"
    elif any(k in combined for k in ("fi noted item without trm", "trm deal without fi", "charge differs from tariff", "tariff")):
        key = "RECON_BREAK"
    elif any(k in combined for k in ("duplicate", "name mismatch", "missing date", "no approval", "data issue")):
        key = "DATA_ISSUE"
    elif is_received_bg:
        if any(k in combined for k in ("reply", "verified", "confirm")):
            key = "RBG_VERIFIED_REPLY"
        elif any(k in combined for k in ("expir", "extend")):
            key = "RBG_EXPIRING"
        elif status in ("RELEASED", "EXPIRED") or "return" in combined:
            key = "RBG_DONE"
        else:
            key = "RBG_RECEIVED"
    elif is_lc:
        if status == "REQUESTED":
            key = "LC_NEW_REQUEST"
        elif status == "APPROVED_CREATE_IN_SAP":
            key = "LC_APPROVED_NOT_IN_SAP"
        elif status in ("ISSUED_AWAITING_ADVICE", "IMPORTED_CHECKING") or "mt700 missing" in combined:
            key = "LC_ISSUED_MT700_MISSING"
        elif is_export_lc and ("edpms" in combined or "realisation" in combined):
            key = "LC_EXPORT_EDPMS_OVERDUE"
        elif any(k in combined for k in ("awaiting bank cancellation", "cancellation advice arrived", "ready to confirm close")):
            # Lapse / cancellation chosen: wait for the bank's cancellation advice, then close on proof.
            key = "LC_CANCEL_IN_PROGRESS"
        elif any(k in combined for k in ("discrepanc", "over tolerance", "waiver", "late presentation", "amendment rejected")):
            key = "LC_DISCREPANCY"
        elif any(k in combined for k in ("bill of entry", "boe", "idpms")):
            key = "LC_PAID_BOE_PENDING"
        elif any(k in combined for k in ("payment due", "accepted", "usance due", "no funding")):
            key = "LC_PAYMENT_DUE"
        elif any(k in combined for k in ("unused balance", "nothing shipped", "expir")):
            key = "LC_EXPIRING_UNUSED"
        elif "shipment" in combined:
            key = "LC_SHIPMENT_NEAR"
        elif any(k in combined for k in ("documents arrived", "46a", "low-confidence", "awaiting beneficiary")):
            key = "LC_DOCS_ARRIVED"
        elif any(k in combined for k in ("ready to close", "limit and margin still blocked")) or status in ("RELEASED", "EXPIRED"):
            key = "LC_READY_TO_CLOSE"
        else:
            key = "LC_ACTIVE_NORMAL"
    else:
        # Issued BG / SBLC
        if status == "REQUESTED":
            key = "BG_NEW_REQUEST"
        elif status == "INVOKED" or any(k in combined for k in ("demand", "invok", "extend-or-pay")):
            key = "BG_DEMAND_INVOKED"
        elif "original lost" in combined or "lost original" in combined:
            key = "BG_ORIGINAL_LOST"
        elif any(k in combined for k in ("past claim", "treat as cancelled")) or (status == "EXPIRED" and "claim" in combined):
            key = "BG_PAST_CLAIM_OPEN"
        elif any(k in combined for k in ("margin fd not refunded", "cancellation", "bank silent", "release")) or status == "RELEASED":
            key = "BG_RELEASE_IN_PROGRESS"
        elif any(k in combined for k in ("claim period", "in claim")):
            key = "BG_IN_CLAIM_PERIOD"
        elif any(k in combined for k in ("expir", "extend or release")):
            key = "BG_EXPIRING"
        else:
            key = "BG_ACTIVE_NORMAL"

    pb = pbs.get(key) or pbs.get("NO_PLAYBOOK") or {}
    amt_inr = float(deal.get("amount_inr") or deal.get("amount") or 0)
    margin_inr = float(deal.get("required_margin_inr") or 0)
    raw_rate = float(deal.get("commission_rate") or 0)
    rate_frac = raw_rate if 0 < raw_rate < 1 else raw_rate / 100.0
    extend_cost_6m = round(amt_inr * rate_frac * 0.5, 2) if rate_frac > 0 else 0

    end_str = deal.get("end_date")
    days_left = None
    if end_str and as_of:
        try:
            days_left = (date.fromisoformat(str(end_str)[:10]) - as_of).days
        except ValueError:
            days_left = None

    headline = str(pb.get("headline") or "Review case")
    if key == "BG_EXPIRING" and days_left is not None and days_left >= 0:
        headline = f"Expires in {days_left} days — decide Extend or Release"

    why = str(pb.get("why") or "")
    if key == "BG_EXPIRING" and amt_inr > 0:
        why = f"If not released before {end_str or 'expiry'}, ₹{amt_inr/1e7:.2f} cr limit and ₹{margin_inr/1e5:.2f} L margin FD remain locked."
    elif amt_inr > 0 and why:
        why = f"{why} Exposure: ₹{amt_inr/1e7:.2f} cr."

    options = []
    for opt in pb.get("options") or []:
        o = dict(opt)
        if o.get("code") in ("EXTEND_6M", "EXTEND_DEMAND") and extend_cost_6m > 0:
            o["estimated_cost_inr"] = extend_cost_6m
            o["commission_rate_pct"] = round(rate_frac * 100, 2)
        if o.get("code") == "RELEASE":
            o["frees_limit_inr"] = amt_inr
            o["frees_margin_inr"] = margin_inr
        options.append(o)

    return {
        "situation": key,
        "headline": headline,
        "why": why,
        "options": options,
        "documents_for_step": list(pb.get("documents_for_step") or []),
        "next_status": pb.get("next_status") or status,
    }
