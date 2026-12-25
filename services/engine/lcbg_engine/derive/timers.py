"""Deadlines, banking-day calendar & earlier-of timer engine (06_DEADLINES_AND_TIMERS.md)."""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any, Dict, List, Optional, Set

from lcbg_engine.derive.rule_pack import route_rule_pack


def is_banking_day(d: date, holidays: Optional[Set[date]] = None) -> bool:
    """India banking day: not Sunday, not 2nd/4th Saturday, not in holiday_calendar."""
    if d.weekday() == 6:  # Sunday
        return False
    if d.weekday() == 5:  # Saturday: check 2nd or 4th
        nth = (d.day - 1) // 7 + 1
        if nth in (2, 4):
            return False
    if holidays and d in holidays:
        return False
    return True


def add_banking_days(start: date, count: int, holidays: Optional[Set[date]] = None) -> date:
    cur = start
    added = 0
    step = 1 if count >= 0 else -1
    target = abs(count)
    while added < target:
        cur += timedelta(days=step)
        if is_banking_day(cur, holidays):
            added += 1
    return cur


def next_banking_day_ucp29(d: date, holidays: Optional[Set[date]] = None) -> date:
    """UCP 600 Art. 29: if presentation/expiry falls on non-banking day, extend to next banking day."""
    cur = d
    while not is_banking_day(cur, holidays):
        cur += timedelta(days=1)
    return cur


def compute_presentation_deadline(
    shipment_date: date,
    expiry_date: date,
    presentation_days: int = 21,
    holidays: Optional[Set[date]] = None,
) -> Dict[str, Any]:
    """T-03 earlier-of rule: min(shipment + f48 days, 31D expiry), extended per UCP Art. 29."""
    by_days = shipment_date + timedelta(days=presentation_days)
    raw = min(by_days, expiry_date)
    due = next_banking_day_ucp29(raw, holidays)
    return {
        "due_date": due,
        "by_presentation_days": by_days,
        "by_expiry": expiry_date,
        "basis_text": f"Earlier of ({by_days.isoformat()} = ship+{presentation_days}d) and ({expiry_date.isoformat()} expiry)",
    }


def compute_timers_for_instrument(
    inst: Dict[str, Any],
    *,
    as_of: date,
    holidays: Optional[Set[date]] = None,
) -> List[Dict[str, Any]]:
    """Compute timers strictly allowed for the instrument's RulePack (zero cross-kind leaks!)."""
    pack = route_rule_pack(inst.get("kind", ""), is_draft=bool(inst.get("is_draft")))
    if pack.name in ("DRAFT", "UNKNOWN"):
        return []

    timers: List[Dict[str, Any]] = []

    def _state(due: Optional[date], warn_days: int, met: bool = False) -> str:
        if met:
            return "MET"
        if due is None:
            return "NOT_APPLICABLE"
        diff = (due - as_of).days
        if diff < 0:
            return "OVERDUE"
        if diff == 0:
            return "DUE_TODAY"
        if diff <= warn_days:
            return "DUE_SOON"
        return "OK"

    if "T-01" in pack.timer_codes and inst.get("latest_shipment_date"):
        d = inst["latest_shipment_date"]
        timers.append({"code": "T-01", "due_date": d, "basis_text": "MT700 44C latest shipment", "state": _state(d, 15, bool(inst.get("shipped"))), "owner_role": "TRADE_OPS"})
    if "T-02" in pack.timer_codes and inst.get("end_date"):
        d = inst["end_date"]
        timers.append({"code": "T-02", "due_date": d, "basis_text": "MT700 31D LC expiry", "state": _state(d, 30, inst.get("status") == "CLOSED"), "owner_role": "TREASURY"})
    if "T-03" in pack.timer_codes and inst.get("shipment_date") and inst.get("end_date"):
        info = compute_presentation_deadline(inst["shipment_date"], inst["end_date"], int(inst.get("presentation_days") or 21), holidays)
        timers.append({"code": "T-03", "due_date": info["due_date"], "basis_text": info["basis_text"], "state": _state(info["due_date"], 7, bool(inst.get("presented"))), "owner_role": "TRADE_OPS"})
    if "T-04" in pack.timer_codes and inst.get("presentation_date"):
        d = add_banking_days(inst["presentation_date"], 5, holidays)
        timers.append({"code": "T-04", "due_date": d, "basis_text": "UCP 600 Art. 14(b): 5 banking days from presentation", "state": _state(d, 2, bool(inst.get("examined"))), "owner_role": "TREASURY"})
    if "T-06" in pack.timer_codes and inst.get("maturity_date"):
        d = inst["maturity_date"]
        timers.append({"code": "T-06", "due_date": d, "basis_text": "Usance maturity funding date", "state": _state(d, 7, bool(inst.get("fully_paid"))), "owner_role": "TREASURY"})
    if "T-09" in pack.timer_codes and inst.get("end_date"):
        d = inst["end_date"]
        timers.append({"code": "T-09", "due_date": d, "basis_text": "BG validity date (30/15/7d reminders)", "state": _state(d, 30, inst.get("status") == "CLOSED"), "owner_role": "TREASURY"})
    if "T-10" in pack.timer_codes and inst.get("claim_expiry_date"):
        d = inst["claim_expiry_date"]
        timers.append({"code": "T-10", "due_date": d, "basis_text": "BG last date for claim (> validity)", "state": _state(d, 15, inst.get("status") == "CLOSED"), "owner_role": "TREASURY"})
    if "T-14" in pack.timer_codes and inst.get("payment_date"):
        # RBI FEMA 2026: track IDPMS entry open after payment (configurable target, default 30d)
        target_days = int(inst.get("idpms_target_days") or 30)
        d = inst["payment_date"] + timedelta(days=target_days)
        timers.append({"code": "T-14", "due_date": d, "basis_text": f"RBI FEMA 2026: IDPMS entry open after payment (target {target_days}d)", "state": _state(d, 7, bool(inst.get("boe_recorded"))), "owner_role": "TRADE_OPS"})
    if "T-15" in pack.timer_codes and inst.get("shipment_date"):
        # RBI FEMA 2026: 9 months (270d) foreign currency, 12 months (365d) INR-invoiced exports
        days_limit = 365 if str(inst.get("currency") or "").upper() == "INR" else 270
        label_m = "12 months (INR)" if days_limit == 365 else "9 months"
        d = inst["shipment_date"] + timedelta(days=days_limit)
        timers.append({"code": "T-15", "due_date": d, "basis_text": f"RBI FEMA 2026: Export realisation within {label_m} of shipment", "state": _state(d, 30, bool(inst.get("edpms_closed"))), "owner_role": "EXPORT_DESK"})
    if "T-16" in pack.timer_codes and inst.get("start_date"):
        d = add_banking_days(inst["start_date"], 5, holidays)
        timers.append({"code": "T-16", "due_date": d, "basis_text": "Received BG verification SLA (5 working days)", "state": _state(d, 2, bool(inst.get("verified"))), "owner_role": "TREASURY"})

    return timers
