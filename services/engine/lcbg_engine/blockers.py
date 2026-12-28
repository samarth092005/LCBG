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

    return blockers
