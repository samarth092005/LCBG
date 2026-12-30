"""Phase 3 — Flow & Blocker Engine (proof-only stages, blockers table & auto-clear)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, List, Optional

from lcbg_engine.config_engine import evaluate_config_rules


@dataclass
class Blocker:
    id: str
    deal_no: str
    step: str
    rule_id: str
    why: str
    whose_move: str  # SELLER | BANK | US | DATA
    reason_code: str
    days_waiting: int
    normal_days: int
    severity: str  # CRITICAL | HIGH | MEDIUM
    fix_types: List[str]
    cleared: bool = False


def derive_blockers(
    state: Dict[str, Any],
    *,
    thresholds: Optional[Dict[str, Any]] = None,
    rules: Optional[List[Dict[str, Any]]] = None,
) -> List[Blocker]:
    """Derive active blockers strictly from proof & YAML rule evaluations (never guesses)."""
    kind = state.get("kind", "")
    deal_no = state.get("deal_no", "")
    events = set(state.get("events_seen") or [])
    inputs = dict(state.get("inputs") or {})
    blockers: List[Blocker] = []

    # 1. Config rule failures
    evals = evaluate_config_rules(kind, inputs, thresholds=thresholds, rules=rules)
    for res in evals:
        if res.status == "FAIL":
            # Auto-clear if discrepancy was waived explicitly by human
            if res.rule_id == "DC-01" and "DISCREPANCY_WAIVED" in events:
                continue
            whose = "BANK" if res.rule_id in ("DB-02", "DB-03") else "SELLER"
            rc = "VERIFY_DENIED" if res.rule_id == "DB-02" else ("MISSING_REF" if res.rule_id == "DB-03" else "DISCREPANT_DOCS")
            blockers.append(Blocker(
                id=f"{deal_no}:{res.rule_id}",
                deal_no=deal_no,
                step="S5" if kind.endswith("LC") else "S6",
                rule_id=res.rule_id,
                why=res.message,
                whose_move=whose,
                reason_code=rc,
                days_waiting=0,
                normal_days=5,
                severity="CRITICAL" if res.severity in ("BLOCKING", "REJECTED") else "HIGH",
                fix_types=res.fix,
            ))

    # 2. Seller paid? Bank debited without gpi credit (Loop L-GPI)
    if "BANK_DEBITED" in events and "GPI_CREDITED" not in events:
        blockers.append(Blocker(
            id=f"{deal_no}:GPI_UNCONFIRMED",
            deal_no=deal_no,
            step="S7",
            rule_id="MONEY-GPI",
            why="Bank debited buyer account, but seller credit (gpi/MT103) is not confirmed.",
            whose_move="BANK",
            reason_code="GPI_STUCK",
            days_waiting=1,
            normal_days=1,
            severity="HIGH",
            fix_types=["CHASE", "CONFIRM"],
        ))

    # 3. BG claim period ended without bank cancellation advice
    if "CLAIM_ENDED" in events and not ("CANCEL_ADVICE_UPLOADED" in events and inputs.get("advice_ref_matches")):
        blockers.append(Blocker(
            id=f"{deal_no}:CANCEL_PENDING",
            deal_no=deal_no,
            step="S6",
            rule_id="CLOSE-BG",
            why="Claim period ended, but valid bank cancellation advice is missing.",
            whose_move="BANK",
            reason_code="CANCEL_ADVICE_PENDING",
            days_waiting=15,
            normal_days=5,
            severity="HIGH",
            fix_types=["CHASE", "UPLOAD"],
        ))

    # 4. LC-specific blockers (F2)
    if kind in ("IMPORT_LC", "INLAND_LC", "EXPORT_LC"):
        if inputs.get("expiring_with_balance"):
            blockers.append(Blocker(
                id=f"{deal_no}:LC-EXP-BAL",
                deal_no=deal_no,
                step="S5",
                rule_id="LC-01",
                why="LC is expiring soon with unutilised balance remaining.",
                whose_move="US",
                reason_code="LC_EXPIRY_BALANCE",
                days_waiting=0,
                normal_days=15,
                severity="MEDIUM",
                fix_types=["DECIDE", "CHASE"],
            ))
        if inputs.get("presentation_overdue") or inputs.get("presentation_due_soon"):
            blockers.append(Blocker(
                id=f"{deal_no}:LC-PRES",
                deal_no=deal_no,
                step="S4",
                rule_id="LC-02",
                why="Export/Import LC presentation deadline is imminent or passed.",
                whose_move="SELLER",
                reason_code="PRESENTATION_DEADLINE",
                days_waiting=int(inputs.get("presentation_days_overdue") or 0),
                normal_days=7,
                severity="CRITICAL" if inputs.get("presentation_overdue") else "HIGH",
                fix_types=["CHASE", "DECIDE"],
            ))
        if inputs.get("discrepancy_pending") and "DISCREPANCY_WAIVED" not in events:
            blockers.append(Blocker(
                id=f"{deal_no}:LC-DISC",
                deal_no=deal_no,
                step="S4",
                rule_id="LC-03",
                why="Discrepant LC documents awaiting waiver/rejection decision within 2 banking days.",
                whose_move="US",
                reason_code="DISCREPANCY_DECISION",
                days_waiting=int(inputs.get("discrepancy_days_waiting") or 0),
                normal_days=2,
                severity="CRITICAL",
                fix_types=["DECIDE", "CONFIRM"],
            ))
        if inputs.get("usance_due_unfunded"):
            blockers.append(Blocker(
                id=f"{deal_no}:LC-USANCE",
                deal_no=deal_no,
                step="S6",
                rule_id="LC-04",
                why="Usance LC payment is due/overdue without funding confirmation.",
                whose_move="US",
                reason_code="USANCE_FUNDING_PENDING",
                days_waiting=int(inputs.get("usance_days_overdue") or 0),
                normal_days=7,
                severity="CRITICAL" if inputs.get("usance_days_overdue", 0) > 0 else "HIGH",
                fix_types=["CONFIRM", "DECIDE"],
            ))
        if kind == "IMPORT_LC" and inputs.get("boe_pending_days", 0) >= 150:
            boe_days = int(inputs["boe_pending_days"])
            blockers.append(Blocker(
                id=f"{deal_no}:LC-BOE",
                deal_no=deal_no,
                step="S7",
                rule_id="LC-05",
                why=f"Bill of Entry pending for {boe_days} days (IDPMS 180-day compliance).",
                whose_move="US",
                reason_code="BOE_PENDING",
                days_waiting=boe_days,
                normal_days=180,
                severity="CRITICAL" if boe_days >= 180 else "HIGH",
                fix_types=["UPLOAD", "CHASE"],
            ))

    return blockers
