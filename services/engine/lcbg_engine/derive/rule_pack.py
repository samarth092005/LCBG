"""Instrument classification & strict rule-pack routing (03_FUNCTIONAL_FLOW.md §2–3).

Guarantees hard isolation:
- An LC never receives BG/RB steps, BG timers (T-09..T-13, T-16, T-17), or BG alerts.
- A BG or SBLC never receives LC steps (IL-*/EL-*), LC timers (T-01..T-08, T-14, T-15), or LC alerts.
- DRAFT deals (start & end both excluded) are excluded from R3 posting breaks.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import FrozenSet, Set


@dataclass(frozen=True)
class RulePack:
    name: str  # LC_IMPORT | LC_INLAND | LC_EXPORT | BG_ISSUED | BG_RECEIVED | DRAFT | UNKNOWN
    role: str  # APPLICANT | BENEFICIARY | NONE
    step_prefix: str
    timer_codes: FrozenSet[str]
    money_leg_codes: FrozenSet[str]
    recon_break_codes: FrozenSet[str]
    allowed_statuses: FrozenSet[str]


IMPORT_LC_PACK = RulePack(
    name="LC_IMPORT",
    role="APPLICANT",
    step_prefix="IL-",
    timer_codes=frozenset({"T-01", "T-02", "T-03", "T-04", "T-05", "T-06", "T-07", "T-08", "T-14", "T-18"}),
    money_leg_codes=frozenset({"ML-1", "ML-2", "ML-3", "ML-4", "ML-5", "ML-6", "ML-7", "ML-8"}),
    recon_break_codes=frozenset({"R-M1", "R-M2", "R-M3", "R-M4", "R-M5", "R-M6", "R-M7", "R-M8", "R-M9", "R-M10"}),
    allowed_statuses=frozenset({
        "REQUESTED", "APPROVED", "ISSUED", "ADVISED", "ACTIVE", "SHIPPED", "DOCS_PRESENTED",
        "UNDER_EXAMINATION", "DISCREPANT", "WAIVED", "REJECTED", "ACCEPTED",
        "PAYMENT_DUE", "PAID", "CLOSING", "CLOSED",
        "AMENDMENT_PENDING", "EXPIRING_SOON", "EXPIRED_UNUSED", "ON_HOLD", "DATA_ISSUE",
    }),
)

INLAND_LC_PACK = RulePack(
    name="LC_INLAND",
    role="APPLICANT",
    step_prefix="IL-",
    # Note IN-03: Inland LC has NO Bill of Entry timer (T-14)
    timer_codes=frozenset({"T-01", "T-02", "T-03", "T-04", "T-05", "T-06", "T-07", "T-08", "T-18"}),
    money_leg_codes=frozenset({"ML-1", "ML-2", "ML-3", "ML-4", "ML-5", "ML-6", "ML-7", "ML-8"}),
    recon_break_codes=frozenset({"R-M1", "R-M2", "R-M3", "R-M4", "R-M5", "R-M6", "R-M7", "R-M8", "R-M9", "R-M10"}),
    allowed_statuses=IMPORT_LC_PACK.allowed_statuses,
)

EXPORT_LC_PACK = RulePack(
    name="LC_EXPORT",
    role="BENEFICIARY",
    step_prefix="EL-",
    timer_codes=frozenset({"T-01", "T-02", "T-03", "T-04", "T-05", "T-15"}),
    money_leg_codes=frozenset({"ML-9", "ML-10", "ML-11", "ML-12"}),
    recon_break_codes=frozenset({"R-M11", "R-M12", "R-M13", "R-M14", "R-M15"}),
    allowed_statuses=frozenset({
        "ADVISED_TO_US", "DOCS_PREPARED", "DOCS_SENT", "UNDER_EXAMINATION", "DISCREPANT",
        "ACCEPTED", "PROCEEDS_RECEIVED", "REALISED", "EDPMS_CLOSED", "CLOSED",
        "AMENDMENT_PENDING", "EXPIRING_SOON", "EXPIRED_UNUSED", "DATA_ISSUE",
    }),
)

ISSUED_BG_PACK = RulePack(
    name="BG_ISSUED",
    role="APPLICANT",
    step_prefix="BG-",
    timer_codes=frozenset({"T-09", "T-10", "T-11", "T-12", "T-13", "T-18"}),
    money_leg_codes=frozenset({"ML-1", "ML-2", "ML-3", "ML-7", "ML-13", "ML-14"}),
    recon_break_codes=frozenset({"R-M16", "R-M17", "R-M18", "R-M19", "R-M20", "R-M21"}),
    allowed_statuses=frozenset({
        "REQUESTED", "APPROVED", "ISSUED", "DELIVERED", "ACTIVE", "AMENDED", "EXTENDED",
        "REDUCED", "EXPIRING_SOON", "IN_CLAIM_PERIOD", "INVOKED", "PAID_OUT",
        "RELEASE_PENDING", "CANCELLATION_PENDING", "OVERDUE_FOR_CLOSURE", "CLOSED", "DATA_ISSUE",
    }),
)

RECEIVED_BG_PACK = RulePack(
    name="BG_RECEIVED",
    role="BENEFICIARY",
    step_prefix="RB-",
    timer_codes=frozenset({"T-09", "T-10", "T-16", "T-17"}),
    money_leg_codes=frozenset({"ML-15"}),
    recon_break_codes=frozenset({"R-M22", "R-M23", "R-M24"}),
    allowed_statuses=frozenset({
        "RECEIVED", "VERIFICATION_PENDING", "VERIFIED", "FAKE_SUSPECTED", "ACTIVE",
        "EXPIRING_SOON", "CLAIM_DECISION", "RETURN_DUE", "RETURNED", "CLOSED", "DATA_ISSUE",
    }),
)

DRAFT_PACK = RulePack(
    name="DRAFT",
    role="NONE",
    step_prefix="",
    timer_codes=frozenset(),
    money_leg_codes=frozenset(),
    recon_break_codes=frozenset(),
    allowed_statuses=frozenset({"DRAFT"}),
)

UNKNOWN_PACK = RulePack(
    name="UNKNOWN",
    role="NONE",
    step_prefix="",
    timer_codes=frozenset(),
    money_leg_codes=frozenset(),
    recon_break_codes=frozenset(),
    allowed_statuses=frozenset({"DATA_ISSUE"}),
)


def route_rule_pack(kind: str, *, is_draft: bool = False) -> RulePack:
    """Return the exact isolated RulePack for an instrument kind."""
    if is_draft:
        return DRAFT_PACK
    k = (kind or "").upper()
    if k == "IMPORT_LC":
        return IMPORT_LC_PACK
    if k == "INLAND_LC":
        return INLAND_LC_PACK
    if k == "EXPORT_LC":
        return EXPORT_LC_PACK
    if k in ("ISSUED_BG", "SBLC"):
        # Spec: SBLC strictly follows BG lifecycle
        return ISSUED_BG_PACK
    if k == "RECEIVED_BG":
        return RECEIVED_BG_PACK
    return UNKNOWN_PACK


def assert_no_cross_kind_leak(kind: str, step_ids: Set[str], timer_codes: Set[str]) -> bool:
    """Guard helper used by tests & pipeline: verify zero foreign steps/timers leak in."""
    pack = route_rule_pack(kind)
    if pack.name in ("DRAFT", "UNKNOWN"):
        return not step_ids and not timer_codes
    for sid in step_ids:
        if not sid.startswith(pack.step_prefix):
            return False
    for tc in timer_codes:
        if tc not in pack.timer_codes:
            return False
    return True
