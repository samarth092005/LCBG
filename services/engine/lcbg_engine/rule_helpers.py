"""P3 — Safe date, banking-day, and party-name helper functions for config rules."""

from __future__ import annotations

from datetime import date, timedelta
from difflib import SequenceMatcher
from typing import Any, Iterable, Optional, Set


def add_days(d: date, days: int) -> date:
    return d + timedelta(days=int(days))


def add_banking_days(d: date, days: int, holidays: Optional[Set[date]] = None) -> date:
    """Advance `d` by `days` banking days (skips Sat/Sun and configured holidays)."""
    hol = holidays or set()
    cur = d
    remaining = int(days)
    while remaining > 0:
        cur += timedelta(days=1)
        if cur.weekday() < 5 and cur not in hol:
            remaining -= 1
    return cur


def banking_days_between(start: date, end: date, holidays: Optional[Set[date]] = None) -> int:
    hol = holidays or set()
    if end < start:
        return -banking_days_between(end, start, hol)
    cur = start
    count = 0
    while cur < end:
        cur += timedelta(days=1)
        if cur.weekday() < 5 and cur not in hol:
            count += 1
    return count


def similarity(a: Optional[str], b: Optional[str]) -> float:
    return round(SequenceMatcher(None, (a or "").lower().strip(), (b or "").lower().strip()).ratio(), 4)


def exact_legal_name(a: Optional[str], b: Optional[str]) -> bool:
    norm = lambda s: " ".join((s or "").upper().replace(".", "").replace(",", "").split())
    return norm(a) == norm(b) and bool(norm(a))


def coalesce(*values: Any) -> Any:
    for v in values:
        if v is not None and v != "":
            return v
    return None


def in_list(value: Any, allowed: Iterable[Any]) -> bool:
    return value in set(allowed)
