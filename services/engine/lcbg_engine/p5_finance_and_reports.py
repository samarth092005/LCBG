"""P5 (RUL-04, RUL-06, RUL-10, RUL-12, WF-08, UI-07, RPT-01..RPT-04) + INT-11 Excel BG loader.

All monetary calculations use Decimal with ROUND_HALF_UP (paise precision).
"""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP
from typing import Any, Dict, Iterable, List, Optional

_TWO = Decimal("0.01")


def _q(val: Decimal | float | int | str) -> Decimal:
    return Decimal(str(val or 0)).quantize(_TWO, rounding=ROUND_HALF_UP)


def compute_partial_drawings_balance(
    lc_amount: float | Decimal,
    tolerance_pct: float | Decimal,
    drawings: Iterable[Dict[str, Any]],
) -> Dict[str, Any]:
    """RUL-04: Running LC balance = amount * (1 + tolerance) - sum(drawings)."""
    amt = _q(lc_amount)
    tol = Decimal(str(tolerance_pct or 0))
    max_drawable = (amt * (Decimal("1") + tol / Decimal("100"))).quantize(_TWO, rounding=ROUND_HALF_UP)
    drawn = sum((_q(d.get("amount") or d.get("amount_inr") or 0) for d in (drawings or ())), Decimal("0.00"))
    balance = (max_drawable - drawn).quantize(_TWO, rounding=ROUND_HALF_UP)
    return {
        "lc_amount": float(amt),
        "tolerance_pct": float(tol),
        "max_drawable": float(max_drawable),
        "drawn_total": float(drawn),
        "remaining_balance": float(balance),
        "overdrawn": balance < 0,
        "fully_drawn": balance <= 0,
    }


def apply_amendment_r08(
    current_terms: Dict[str, Any],
    *,
    field_changed: str,
    new_value: Any,
    beneficiary_accepted: bool = False,
) -> Dict[str, Any]:
    """RUL-06 / R08: Create immutable version record; hold terms until beneficiary accepts."""
    cur_ver = int(current_terms.get("version_no") or 1)
    old_val = current_terms.get(field_changed)
    next_terms = dict(current_terms)
    status = "EFFECTIVE" if beneficiary_accepted else "HOLD_AWAITING_BENEFICIARY_ACCEPTANCE"
    if beneficiary_accepted:
        next_terms["version_no"] = cur_ver + 1
        next_terms[field_changed] = new_value
    return {
        "version_no": next_terms.get("version_no", cur_ver),
        "status": status,
        "change": {"field": field_changed, "old_value": old_val, "new_value": new_value},
        "effective_terms": next_terms,
    }


def check_idpms_edpms_ageing(
    *,
    kind: str,
    reference_date: date,
    as_of: date,
    amount_inr: float | Decimal = 0,
    contract_due_date: Optional[date] = None,
) -> Dict[str, Any]:
    """RUL-10: FEMA 2026 IDPMS/EDPMS ageing.

    - Import (IDPMS): due date follows contract payment date (or 180d policy fallback);
      Bills of Entry <= INR 10 lakh qualify for declaration closure.
    - Export (EDPMS): 15 months (450 days) realisation window from shipment date.
    """
    k = str(kind or "").upper()
    age_days = max(0, (as_of - reference_date).days)
    amt = _q(amount_inr)

    if "EXPORT" in k:
        window_days = 450  # 15 months (FEMA 2026)
        remaining = window_days - age_days
        bucket = "OVERDUE" if remaining < 0 else ("DUE_30D" if remaining <= 30 else ("DUE_90D" if remaining <= 90 else "CURRENT"))
        return {
            "regime": "EDPMS",
            "window_days": window_days,
            "age_days": age_days,
            "days_remaining": remaining,
            "bucket": bucket,
            "flagged": remaining <= 30,
        }

    # Import (IDPMS)
    due = contract_due_date or (reference_date + timedelta(days=180))
    remaining = (due - as_of).days
    small_boe = amt > 0 and amt <= Decimal("1000000.00")
    bucket = "OVERDUE" if remaining < 0 else ("DUE_30D" if remaining <= 30 else "CURRENT")
    return {
        "regime": "IDPMS",
        "due_date": due.isoformat(),
        "age_days": age_days,
        "days_remaining": remaining,
        "bucket": bucket,
        "small_boe_declaration_eligible": small_boe,
        "flagged": remaining <= 30,
    }


def compute_fx_revaluation(
    amount_fc: float | Decimal,
    currency: str,
    booking_rate: float | Decimal,
    closing_rate: float | Decimal,
) -> Dict[str, Any]:
    """RUL-12 / R14: Period-end FX revaluation of foreign-currency instruments."""
    amt = _q(amount_fc)
    b_rate = Decimal(str(booking_rate or 1))
    c_rate = Decimal(str(closing_rate or 1))
    booked_inr = (amt * b_rate).quantize(_TWO, rounding=ROUND_HALF_UP)
    reval_inr = (amt * c_rate).quantize(_TWO, rounding=ROUND_HALF_UP)
    diff = (reval_inr - booked_inr).quantize(_TWO, rounding=ROUND_HALF_UP)
    return {
        "currency": str(currency).upper(),
        "amount_fc": float(amt),
        "booked_inr": float(booked_inr),
        "revalued_inr": float(reval_inr),
        "fx_diff_inr": float(diff),
        "direction": "GAIN" if diff < 0 else ("LOSS" if diff > 0 else "FLAT"),
    }


def evaluate_invocation_flow(
    *,
    demand_amount_inr: float | Decimal,
    bg_amount_inr: float | Decimal,
    demand_date: date,
    as_of: date,
    recovered_inr: float | Decimal = 0,
    paid: bool = False,
) -> Dict[str, Any]:
    """WF-08: BG invocation journey (validity, Gate 4, URDG 5-bd timer, recovery log)."""
    dem = _q(demand_amount_inr)
    bg_amt = _q(bg_amount_inr)
    rec = _q(recovered_inr)
    valid_amt = Decimal("0") < dem <= bg_amt
    deadline = demand_date + timedelta(days=7)  # approx 5 business days
    outstanding_recovery = (dem - rec).quantize(_TWO, rounding=ROUND_HALF_UP) if paid else Decimal("0.00")
    return {
        "valid_demand_amount": valid_amt,
        "gate_opened": "GATE_4_INVOCATION_RESPONSE",
        "exam_deadline": deadline.isoformat(),
        "days_to_deadline": max(0, (deadline - as_of).days),
        "paid": paid,
        "recovered_inr": float(rec),
        "outstanding_recovery_inr": float(max(Decimal("0.00"), outstanding_recovery)),
        "status": "RECOVERY_CLOSED" if (paid and outstanding_recovery <= 0) else ("PAID_RECOVERY_OPEN" if paid else "INVOKED"),
    }


def compute_linked_po_exposure(
    po_value_inr: float | Decimal,
    linked_instruments: Iterable[Dict[str, Any]],
) -> Dict[str, Any]:
    """UI-07: Compute total LC + BG exposure against underlying PO value."""
    po_val = _q(po_value_inr)
    lc_total = Decimal("0.00")
    bg_total = Decimal("0.00")
    for inst in linked_instruments or ():
        amt = _q(inst.get("amount_inr") or inst.get("amount") or 0)
        if "BG" in str(inst.get("kind") or "").upper():
            bg_total += amt
        else:
            lc_total += amt
    total = (lc_total + bg_total).quantize(_TWO, rounding=ROUND_HALF_UP)
    util_pct = ((total / po_val) * Decimal("100")).quantize(_TWO, rounding=ROUND_HALF_UP) if po_val > 0 else Decimal("0.00")
    return {
        "po_value_inr": float(po_val),
        "lc_exposure_inr": float(lc_total),
        "bg_exposure_inr": float(bg_total),
        "total_exposure_inr": float(total),
        "utilisation_pct": float(util_pct),
        "over_exposed": po_val > 0 and total > po_val,
    }


def format_brief_exception(exc: Dict[str, Any]) -> Dict[str, Any]:
    """RPT-01: Normalize exception row to Brief §8 format."""
    return {
        "rule_id": str(exc.get("rule_id") or "R00"),
        "exception_id": str(exc.get("exception_id") or "EX-00"),
        "severity": str(exc.get("severity") or "MEDIUM").upper(),
        "deal_no": exc.get("deal_no"),
        "bank": exc.get("bank") or exc.get("bank_short"),
        "amount_inr": float(_q(exc.get("amount_inr") or 0)),
        "days_to_deadline": exc.get("days_to_deadline"),
        "owner": str(exc.get("owner") or "TREASURY_OPS"),
        "suggested_next_action": str(exc.get("suggested_next_action") or "Review case"),
        "message": str(exc.get("message") or ""),
    }


def build_month_end_tieout_pack(
    *,
    bank_short: str,
    period: str,
    trm_total_inr: float | Decimal,
    fi_total_inr: float | Decimal,
    bank_total_inr: float | Decimal,
    breaks: Optional[List[Dict[str, Any]]] = None,
    signed_by: Optional[str] = None,
) -> Dict[str, Any]:
    """RPT-02: Deterministic UC7 month-end pack per bank with sign-off lock."""
    trm = _q(trm_total_inr)
    fi = _q(fi_total_inr)
    bnk = _q(bank_total_inr)
    diff_trm_fi = (trm - fi).quantize(_TWO, rounding=ROUND_HALF_UP)
    diff_trm_bank = (trm - bnk).quantize(_TWO, rounding=ROUND_HALF_UP)
    open_breaks = list(breaks or [])
    locked = bool(signed_by)
    return {
        "bank_short": str(bank_short).upper(),
        "period": period,
        "trm_total_inr": float(trm),
        "fi_total_inr": float(fi),
        "bank_total_inr": float(bnk),
        "diff_trm_fi_inr": float(diff_trm_fi),
        "diff_trm_bank_inr": float(diff_trm_bank),
        "reconciled": diff_trm_fi == 0 and diff_trm_bank == 0 and len(open_breaks) == 0,
        "open_breaks_count": len(open_breaks),
        "breaks": open_breaks,
        "locked": locked,
        "signed_by": signed_by,
    }


def build_statutory_notes(deals: Iterable[Dict[str, Any]], as_of: date) -> Dict[str, Any]:
    """RPT-03: Schedule III / Ind AS 37, Ind AS 109 & Ind AS 7 notes from deal state.

    Open rule (Deploy 1 review fix #3):
    - Ind AS 37 contingent guarantees = open ISSUED BGs / SBLCs only (never RECEIVED_BG).
    - LC commitments = open IMPORT_LC / INLAND_LC only (never EXPORT_LC, never unissued requests).
    - Excluded statuses: CLOSED, RELEASED, REQUESTED, IN_APPROVAL, APPROVED_CREATE_IN_SAP.
    - Same open rule applies to Ind AS 7 restricted margin FD.
    """
    excluded = {"CLOSED", "RELEASED", "REQUESTED", "IN_APPROVAL", "APPROVED_CREATE_IN_SAP"}
    ind_as_37_contingent = Decimal("0.00")
    ind_as_109_financial_bg = Decimal("0.00")
    lc_commitments = Decimal("0.00")
    restricted_margin_fd = Decimal("0.00")
    for d in deals or ():
        status = str(d.get("status") or "").upper()
        if status in excluded:
            continue
        kind = str(d.get("kind") or "").upper()
        direction = str(d.get("direction") or "").upper()
        if kind in ("RECEIVED_BG", "EXPORT_LC") or direction == "RECEIVED":
            continue
        amt = _q(d.get("amount_inr") or d.get("amount") or 0)
        margin = _q(d.get("required_margin_inr") or d.get("margin_held_inr") or 0)
        restricted_margin_fd += margin
        bg_type = str(d.get("bg_type") or "").upper()
        if kind in ("ISSUED_BG", "SBLC"):
            if bg_type == "FINANCIAL":
                ind_as_109_financial_bg += amt
            else:
                ind_as_37_contingent += amt
        elif kind in ("IMPORT_LC", "INLAND_LC"):
            lc_commitments += amt
    return {
        "as_of": as_of.isoformat(),
        "ind_as_37_contingent_guarantees_inr": float(ind_as_37_contingent),
        "ind_as_109_financial_guarantees_inr": float(ind_as_109_financial_bg),
        "lc_commitments_inr": float(lc_commitments),
        "ind_as_7_restricted_margin_fd_inr": float(restricted_margin_fd),
    }


def build_usance_maturity_ladder(
    deals: Iterable[Dict[str, Any]],
    as_of: date,
    *,
    weeks: int = 13,
) -> List[Dict[str, Any]]:
    """RPT-04: Weekly 90-day cash outflow ladder for usance LC maturities."""
    buckets: List[Dict[str, Any]] = []
    for w in range(weeks):
        start = as_of + timedelta(days=w * 7)
        end = start + timedelta(days=6)
        total = Decimal("0.00")
        count = 0
        for d in deals or ():
            raw_m = d.get("maturity_date")
            if not raw_m or str(d.get("status") or "").upper() == "CLOSED":
                continue
            md = raw_m if isinstance(raw_m, date) else date.fromisoformat(str(raw_m)[:10])
            if start <= md <= end:
                total += _q(d.get("amount_inr") or d.get("amount") or 0)
                count += 1
        buckets.append({
            "week": w + 1,
            "week_start": start.isoformat(),
            "week_end": end.isoformat(),
            "count": count,
            "outflow_inr": float(total),
        })
    return buckets


def parse_excel_bg_register_rows(rows: Iterable[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """INT-11: Fixed Excel BG register loader tagging every row with source='EXCEL'."""
    out: List[Dict[str, Any]] = []
    for idx, r in enumerate(rows or (), start=1):
        out.append({
            "deal_no": str(r.get("deal_no") or r.get("BG No") or f"EXL-BG-{idx:04d}").strip(),
            "bank_ref_no": str(r.get("bank_ref_no") or r.get("Bank Ref") or "").strip() or None,
            "bank_short": str(r.get("bank_short") or r.get("Bank") or "UNKNOWN").strip().upper(),
            "counterparty_name": str(r.get("counterparty_name") or r.get("Beneficiary") or "Unknown").strip(),
            "kind": str(r.get("kind") or "ISSUED_BG").strip().upper(),
            "bg_type": str(r.get("bg_type") or r.get("Type") or "PERFORMANCE").strip().upper(),
            "currency": str(r.get("currency") or "INR").strip().upper(),
            "amount_inr": float(_q(r.get("amount_inr") or r.get("Amount INR") or r.get("Amount") or 0)),
            "start_date": str(r.get("start_date") or r.get("Issue Date") or "").strip()[:10] or None,
            "end_date": str(r.get("end_date") or r.get("Expiry Date") or "").strip()[:10] or None,
            "claim_expiry_date": str(r.get("claim_expiry_date") or r.get("Claim Expiry") or "").strip()[:10] or None,
            "source_mode": "EXCEL",
            "source": "EXCEL_BG_REGISTER",
        })
    return out
