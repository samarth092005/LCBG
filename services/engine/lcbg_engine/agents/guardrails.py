"""Deterministic guardrail rules G1-G11 per 10_AGENTS.md §3.

AI reads and proposes. Fixed rules decide. Humans approve.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal
from typing import Any, Dict, List, Optional


@dataclass
class GuardrailOutcome:
    rule_id: str
    status: str  # PASS | BLOCK | WARN | HOLD
    message: str


def evaluate_guardrails(context: Dict[str, Any]) -> Dict[str, Any]:
    """Run G1-G11 deterministically against a proposal context."""
    outcomes: List[GuardrailOutcome] = []

    # G1: Requested amount + used <= bank sub-limit
    if "request_amount_inr" in context and "sublimit_headroom_inr" in context:
        req = Decimal(str(context["request_amount_inr"]))
        head = Decimal(str(context["sublimit_headroom_inr"]))
        if req > head:
            outcomes.append(GuardrailOutcome("G1", "BLOCK", f"Request {req} exceeds headroom {head}"))
        else:
            outcomes.append(GuardrailOutcome("G1", "PASS", "Within bank sub-limit"))

    # G2: Beneficiary/applicant name exact normalised match
    if "party_name_doc" in context and "party_name_contract" in context:
        a = " ".join(str(context["party_name_doc"]).lower().split())
        b = " ".join(str(context["party_name_contract"]).lower().split())
        if a != b:
            outcomes.append(GuardrailOutcome("G2", "BLOCK", f"Name mismatch: '{context['party_name_doc']}' vs '{context['party_name_contract']}'"))
        else:
            outcomes.append(GuardrailOutcome("G2", "PASS", "Party name matches contract"))

    # G3: LC expiry >= latest shipment + presentation days
    if context.get("lc_end_date") and context.get("latest_shipment_date"):
        pres = int(context.get("presentation_days", 21))
        if context["lc_end_date"] < context["latest_shipment_date"] + timedelta(days=pres):
            outcomes.append(GuardrailOutcome("G3", "BLOCK", f"LC expiry earlier than shipment + {pres}d"))
        else:
            outcomes.append(GuardrailOutcome("G3", "PASS", "LC expiry covers presentation window"))

    # G4: BG validity >= contract end + warranty; claim expiry set and >= validity
    if context.get("bg_end_date"):
        c_end: Optional[date] = context.get("contract_end_date")
        cl_exp: Optional[date] = context.get("claim_expiry_date")
        if c_end and context["bg_end_date"] < c_end:
            outcomes.append(GuardrailOutcome("G4", "BLOCK", "BG validity shorter than contract end"))
        elif not cl_exp or cl_exp < context["bg_end_date"]:
            outcomes.append(GuardrailOutcome("G4", "BLOCK", "Claim expiry missing or before validity"))
        else:
            outcomes.append(GuardrailOutcome("G4", "PASS", "BG validity and claim expiry OK"))

    # G5: Margin % and commission rate equal sanction terms
    if "margin_pct" in context and "sanction_margin_pct" in context:
        if Decimal(str(context["margin_pct"])) != Decimal(str(context["sanction_margin_pct"])):
            outcomes.append(GuardrailOutcome("G5", "WARN", "Margin % differs from sanction terms"))
        else:
            outcomes.append(GuardrailOutcome("G5", "PASS", "Margin % matches sanction"))

    # G6: Payment/claim within face * (1 + tolerance)
    if "claim_amount" in context and "face_amount" in context:
        tol = Decimal(str(context.get("tolerance_pct", 0)))
        max_amt = Decimal(str(context["face_amount"])) * (Decimal("1") + tol)
        if Decimal(str(context["claim_amount"])) > max_amt:
            outcomes.append(GuardrailOutcome("G6", "BLOCK", f"Claim {context['claim_amount']} exceeds max {max_amt}"))
        else:
            outcomes.append(GuardrailOutcome("G6", "PASS", "Claim within tolerance"))

    # G7: LC amendment effective only after beneficiary acceptance
    if context.get("proposal_type") == "LC_AMENDMENT":
        if not context.get("beneficiary_accepted"):
            outcomes.append(GuardrailOutcome("G7", "HOLD", "Amendment pending beneficiary acceptance (partial = rejection)"))
        else:
            outcomes.append(GuardrailOutcome("G7", "PASS", "Beneficiary accepted amendment"))

    # G8: Received BG verified before acceptance/PO release
    if context.get("kind") == "RECEIVED_BG" and context.get("action") == "RELEASE_ADVANCE":
        if not context.get("bank_verified"):
            outcomes.append(GuardrailOutcome("G8", "BLOCK", "Received BG not verified with issuing bank"))
        else:
            outcomes.append(GuardrailOutcome("G8", "PASS", "Received BG verified"))

    # G9: BG closure only with cancellation advice or original returned
    if context.get("action") == "CLOSE_BG":
        if not (context.get("has_cancellation_advice") or context.get("has_original_returned")):
            outcomes.append(GuardrailOutcome("G9", "BLOCK", "BG closure requires cancellation advice or original returned"))
        else:
            outcomes.append(GuardrailOutcome("G9", "PASS", "Closure evidence present"))

    # G10: Approver within DoA threshold
    if "request_amount_inr" in context and "approver_role" in context:
        amt = Decimal(str(context["request_amount_inr"]))
        rank = {
            "VIEWER": 0,
            "MAKER": 0,
            "TREASURY": 0,
            "TREASURY_HEAD": 1,
            "FINANCE_DIRECTOR": 2,
            "CFO": 3,
            "APPROVER": 3,
        }
        needed = "TREASURY_HEAD" if amt <= Decimal("10000000") else ("FINANCE_DIRECTOR" if amt <= Decimal("50000000") else "CFO")
        if rank.get(context["approver_role"], 0) < rank[needed]:
            outcomes.append(GuardrailOutcome("G10", "BLOCK", f"Requires {needed} DoA approval"))
        else:
            outcomes.append(GuardrailOutcome("G10", "PASS", "Within approver DoA"))

    # G11: No SAP change without test run returning zero errors
    if context.get("sap_write_requested"):
        if not context.get("test_run_zero_errors"):
            outcomes.append(GuardrailOutcome("G11", "BLOCK", "SAP write blocked: test run with zero errors required (read-only mode active)"))
        else:
            outcomes.append(GuardrailOutcome("G11", "PASS", "Test run passed"))

    blocked = any(o.status == "BLOCK" for o in outcomes)
    held = any(o.status == "HOLD" for o in outcomes)
    overall = "BLOCK" if blocked else ("HOLD" if held else "PASS")
    return {
        "overall": overall,
        "rules": [{"rule_id": o.rule_id, "status": o.status, "message": o.message} for o in outcomes],
    }
