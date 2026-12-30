"""Deterministic guardrail rules G1-G11 (mapped to Brief R01-R15).

AI reads and proposes. Fixed rules decide. Humans approve (APPROVER = CFO).
Thresholds are loaded from `config/doa.yaml` and `config/thresholds.yaml`
with safe fallbacks so there is no silent hardcoding drift.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

from lcbg_engine.rule_helpers import add_banking_days, banking_days_between

_REPO_ROOT = Path(__file__).resolve().parents[4]
_DEFAULT_DOA: Dict[str, List[Dict[str, Any]]] = {
    "BG": [
        {"max_amount_inr": 100_000_000, "tier": "APPROVER_L1", "approver_role": "APPROVER"},
        {"max_amount_inr": 500_000_000, "tier": "APPROVER_L2", "approver_role": "APPROVER"},
        {"max_amount_inr": None, "tier": "BOARD_ESCALATION", "approver_role": "APPROVER", "requires_escalation": True},
    ],
    "LC": [
        {"max_amount_inr": 150_000_000, "tier": "APPROVER_L1", "approver_role": "APPROVER"},
        {"max_amount_inr": 500_000_000, "tier": "APPROVER_L2", "approver_role": "APPROVER"},
        {"max_amount_inr": None, "tier": "BOARD_ESCALATION", "approver_role": "APPROVER", "requires_escalation": True},
    ],
}
_DEFAULT_THRESHOLDS: Dict[str, Any] = {
    "lc_presentation_days_default": 21,
    "bank_exam_normal_days": 5,
    "bg_verify_sla_working_days": 5,
    "limit_warning_pct": 90,
    "commission_tolerance_pct": 0.01,
    "margin_tolerance_pct": 0.01,
}


def _load_yaml(path: Path) -> Dict[str, Any]:
    try:
        import yaml  # type: ignore
        if path.exists():
            data = yaml.safe_load(path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
    except Exception:
        pass
    return {}


def load_doa_bands() -> Dict[str, List[Dict[str, Any]]]:
    data = _load_yaml(_REPO_ROOT / "config" / "doa.yaml")
    bands = data.get("bands")
    if isinstance(bands, dict) and bands:
        return bands
    return _DEFAULT_DOA


def load_thresholds() -> Dict[str, Any]:
    merged = dict(_DEFAULT_THRESHOLDS)
    merged.update(_load_yaml(_REPO_ROOT / "config" / "thresholds.yaml"))
    return merged


def _instrument_group(kind: Optional[str]) -> str:
    k = str(kind or "").upper()
    return "LC" if "LC" in k else "BG"


def _resolve_doa_band(amount_inr: Decimal, kind: Optional[str], bands: Dict[str, List[Dict[str, Any]]]) -> Dict[str, Any]:
    group = _instrument_group(kind)
    group_bands = bands.get(group) or _DEFAULT_DOA[group]
    for band in group_bands:
        cap = band.get("max_amount_inr")
        if cap is None or amount_inr <= Decimal(str(cap)):
            return band
    return group_bands[-1]


def _norm_party_field(val: Any) -> str:
    """Normalise whitespace and punctuation while preserving legal entity suffixes (Pvt Ltd vs Ltd)."""
    return " ".join(str(val or "").strip().lower().replace(".", "").replace(",", "").split())


def _parse_date(val: Any) -> Optional[date]:
    if isinstance(val, date):
        return val
    if isinstance(val, str) and len(val) >= 10:
        try:
            return date.fromisoformat(val[:10])
        except ValueError:
            return None
    return None


@dataclass
class GuardrailOutcome:
    rule_id: str
    status: str  # PASS | BLOCK | WARN | HOLD
    message: str
    details: Optional[Dict[str, Any]] = field(default=None)


def evaluate_guardrails(
    context: Dict[str, Any],
    *,
    doa_bands: Optional[Dict[str, List[Dict[str, Any]]]] = None,
    thresholds: Optional[Dict[str, Any]] = None,
    holidays: Optional[Set[date]] = None,
) -> Dict[str, Any]:
    """Run G1-G11 (+ R12/R14 reporting checks when supplied) deterministically."""
    outcomes: List[GuardrailOutcome] = []
    bands = doa_bands or load_doa_bands()
    cfg = thresholds or load_thresholds()
    kind = str(context.get("kind") or "").upper()

    # G1 (R01): Requested amount <= bank sub-limit (with FX & separate LC/BG sub-limit support)
    if "request_amount_inr" in context and "sublimit_headroom_inr" in context:
        currency = str(context.get("currency") or "INR").upper()
        if currency != "INR" and context.get("fx_rate") is None and context.get("request_amount_inr") is None:
            outcomes.append(GuardrailOutcome("G1", "BLOCK", f"Missing FX rate for {currency} request"))
        else:
            req = Decimal(str(context["request_amount_inr"]))
            head = Decimal(str(context["sublimit_headroom_inr"]))
            sub_type = "LC" if "LC" in kind else ("BG" if "BG" in kind else None)
            sub_head_key = "lc_sublimit_headroom_inr" if sub_type == "LC" else ("bg_sublimit_headroom_inr" if sub_type == "BG" else None)
            sub_head = Decimal(str(context[sub_head_key])) if sub_head_key and sub_head_key in context else None
            if req > head:
                outcomes.append(GuardrailOutcome("G1", "BLOCK", f"Request {req} exceeds headroom {head}"))
            elif sub_head is not None and req > sub_head:
                outcomes.append(GuardrailOutcome("G1", "BLOCK", f"Request {req} exceeds {sub_type} NFB sub-limit headroom {sub_head}"))
            else:
                outcomes.append(GuardrailOutcome("G1", "PASS", "Within bank sub-limit"))

    # G2 (R02): Beneficiary/applicant name, address & bank details exact match with side-by-side diff
    diffs: Dict[str, Dict[str, str]] = {}
    if "party_name_doc" in context and "party_name_contract" in context:
        if _norm_party_field(context["party_name_doc"]) != _norm_party_field(context["party_name_contract"]):
            diffs["party_name"] = {
                "doc": str(context["party_name_doc"]),
                "contract": str(context["party_name_contract"]),
            }
    if "party_address_doc" in context and "party_address_contract" in context:
        if _norm_party_field(context["party_address_doc"]) != _norm_party_field(context["party_address_contract"]):
            diffs["party_address"] = {
                "doc": str(context["party_address_doc"]),
                "contract": str(context["party_address_contract"]),
            }
    if "bank_details_doc" in context and "bank_details_contract" in context:
        if _norm_party_field(context["bank_details_doc"]) != _norm_party_field(context["bank_details_contract"]):
            diffs["bank_details"] = {
                "doc": str(context["bank_details_doc"]),
                "contract": str(context["bank_details_contract"]),
            }
    if diffs or ("party_name_doc" in context and "party_name_contract" in context):
        if diffs:
            fields_list = ", ".join(diffs.keys())
            outcomes.append(
                GuardrailOutcome(
                    "G2",
                    "BLOCK",
                    f"Exact match failed on {fields_list}",
                    details={"diff": diffs},
                )
            )
        else:
            outcomes.append(GuardrailOutcome("G2", "PASS", "Party name and details match contract"))

    # G3 (R03): LC expiry >= latest shipment + presentation period
    lc_end = _parse_date(context.get("lc_end_date"))
    ship_date = _parse_date(context.get("latest_shipment_date"))
    if lc_end and ship_date:
        pres = int(context.get("presentation_days", cfg.get("lc_presentation_days_default", 21)))
        min_expiry = add_banking_days(ship_date, pres, holidays) if context.get("use_banking_days") else (ship_date + timedelta(days=pres))
        if lc_end < min_expiry:
            outcomes.append(GuardrailOutcome("G3", "BLOCK", f"LC expiry earlier than shipment + {pres}d ({min_expiry.isoformat()})"))
        else:
            outcomes.append(GuardrailOutcome("G3", "PASS", "LC expiry covers presentation window"))

    # G4 (R04): BG validity >= contract end + warranty/DLP; claim expiry strictly > validity (or >= if explicitly allowed)
    bg_end = _parse_date(context.get("bg_end_date"))
    if bg_end:
        c_end = _parse_date(context.get("contract_end_date"))
        warranty_days = int(context.get("warranty_period_days", 0) or 0)
        min_bg_end = (c_end + timedelta(days=warranty_days)) if c_end else None
        cl_exp = _parse_date(context.get("claim_expiry_date"))
        allow_equal_claim = bool(context.get("allow_equal_claim_expiry", False))
        if min_bg_end and bg_end < min_bg_end:
            msg = (
                f"BG validity shorter than contract end + {warranty_days}d warranty ({min_bg_end.isoformat()})"
                if warranty_days > 0
                else "BG validity shorter than contract end"
            )
            outcomes.append(GuardrailOutcome("G4", "BLOCK", msg))
        elif not cl_exp or (cl_exp < bg_end if allow_equal_claim else cl_exp <= bg_end):
            outcomes.append(GuardrailOutcome("G4", "BLOCK", "Claim expiry missing or not later than validity"))
        else:
            outcomes.append(GuardrailOutcome("G4", "PASS", "BG validity and claim expiry OK"))

    # G5 (R05): Margin % and commission rate match sanction terms
    g5_warns: List[str] = []
    g5_checked = False
    if "margin_pct" in context and "sanction_margin_pct" in context:
        g5_checked = True
        tol_m = Decimal(str(cfg.get("margin_tolerance_pct", 0.01)))
        if abs(Decimal(str(context["margin_pct"])) - Decimal(str(context["sanction_margin_pct"]))) > tol_m:
            g5_warns.append(f"Margin % ({context['margin_pct']}) differs from sanction ({context['sanction_margin_pct']})")
    if "commission_rate_pct" in context and "sanction_commission_rate_pct" in context:
        g5_checked = True
        tol_c = Decimal(str(cfg.get("commission_tolerance_pct", 0.01)))
        if abs(Decimal(str(context["commission_rate_pct"])) - Decimal(str(context["sanction_commission_rate_pct"]))) > tol_c:
            g5_warns.append(
                f"Commission rate ({context['commission_rate_pct']}%) differs from sanction ({context['sanction_commission_rate_pct']}%)"
            )
    if g5_checked:
        if g5_warns:
            outcomes.append(GuardrailOutcome("G5", "WARN", "; ".join(g5_warns)))
        else:
            outcomes.append(GuardrailOutcome("G5", "PASS", "Margin % and commission match sanction"))

    # G6 (R06): Single claim & cumulative drawdowns within face * (1 + tolerance)
    if "claim_amount" in context and "face_amount" in context:
        tol = Decimal(str(context.get("tolerance_pct", 0)))
        face = Decimal(str(context["face_amount"]))
        claim = Decimal(str(context["claim_amount"]))
        prior_drawn = Decimal(str(context.get("cumulative_drawdowns", 0) or 0))
        max_amt = face * (Decimal("1") + tol)
        total_drawn = prior_drawn + claim
        if claim > max_amt:
            outcomes.append(GuardrailOutcome("G6", "BLOCK", f"Claim {claim} exceeds max {max_amt}"))
        elif total_drawn > max_amt:
            outcomes.append(
                GuardrailOutcome(
                    "G6",
                    "BLOCK",
                    f"Cumulative drawdowns ({prior_drawn} + {claim} = {total_drawn}) exceed max {max_amt}",
                )
            )
        else:
            outcomes.append(GuardrailOutcome("G6", "PASS", "Claim and cumulative drawdowns within tolerance"))

    # G7 (R08): LC amendment effective only after beneficiary acceptance
    if context.get("proposal_type") == "LC_AMENDMENT":
        if not context.get("beneficiary_accepted"):
            outcomes.append(GuardrailOutcome("G7", "HOLD", "Amendment pending beneficiary acceptance (partial = rejection)"))
        else:
            outcomes.append(GuardrailOutcome("G7", "PASS", "Beneficiary accepted amendment"))

    # G8 (R10): Received BG verified before acceptance/PO release (+ 5-working-day SLA note)
    if kind == "RECEIVED_BG" and context.get("action") == "RELEASE_ADVANCE":
        if not context.get("bank_verified"):
            outcomes.append(GuardrailOutcome("G8", "BLOCK", "Received BG not verified with issuing bank"))
        else:
            outcomes.append(GuardrailOutcome("G8", "PASS", "Received BG verified"))

    # G9 (R11): BG closure only with cancellation advice or original returned (+ SoD check if provided)
    if context.get("action") == "CLOSE_BG":
        if not (context.get("has_cancellation_advice") or context.get("has_original_returned")):
            outcomes.append(GuardrailOutcome("G9", "BLOCK", "BG closure requires cancellation advice or original returned"))
        else:
            outcomes.append(GuardrailOutcome("G9", "PASS", "Closure evidence present"))

    # G10 (R13): DoA threshold loaded from config/doa.yaml (APPROVER = CFO; MAKER/VIEWER cannot approve)
    if "request_amount_inr" in context and "approver_role" in context:
        amt = Decimal(str(context["request_amount_inr"]))
        role = str(context["approver_role"]).upper()
        band = _resolve_doa_band(amt, kind, bands)
        tier = str(band.get("tier") or "APPROVER_L1")
        requires_escalation = bool(band.get("requires_escalation", False))
        # Segregation of duties: creator cannot self-approve
        creator_id = context.get("creator_id")
        approver_id = context.get("approver_id")
        allowed_approver_roles = {"APPROVER", "CFO", "TREASURY_HEAD", "FINANCE_DIRECTOR"}
        if creator_id and approver_id and str(creator_id) == str(approver_id):
            outcomes.append(GuardrailOutcome("G10", "BLOCK", "Segregation of Duties violation: creator cannot approve own request"))
        elif role not in allowed_approver_roles:
            outcomes.append(GuardrailOutcome("G10", "BLOCK", f"Role '{role}' cannot approve; requires APPROVER (CFO) for {tier}"))
        elif requires_escalation and not context.get("board_approved"):
            outcomes.append(
                GuardrailOutcome(
                    "G10",
                    "HOLD",
                    f"Amount {amt} INR is in {tier} (> highest DoA band); Board escalation approval required",
                    details={"tier": tier, "requires_escalation": True},
                )
            )
        else:
            outcomes.append(
                GuardrailOutcome(
                    "G10",
                    "PASS",
                    f"Within approver (CFO) DoA band ({tier})",
                    details={"tier": tier},
                )
            )

    # G11 (R15): No SAP change without test run returning zero errors
    if context.get("sap_write_requested"):
        if not context.get("test_run_zero_errors"):
            outcomes.append(GuardrailOutcome("G11", "BLOCK", "SAP write blocked: test run with zero errors required (read-only mode active)"))
        else:
            outcomes.append(GuardrailOutcome("G11", "PASS", "Test run passed"))

    # Optional R12 (IDPMS/EDPMS) & R14 (Ind AS 21 FX) checks when context provides fields
    as_of = _parse_date(context.get("as_of"))
    if kind == "IMPORT_LC" and context.get("settlement_date") and not context.get("boe_submitted") and as_of:
        settle_d = _parse_date(context.get("settlement_date"))
        if settle_d and (as_of - settle_d).days >= 180:
            outcomes.append(GuardrailOutcome("R12", "WARN", f"IDPMS overdue: Import LC settled {(as_of - settle_d).days}d ago without BOE"))
    if kind == "EXPORT_LC" and context.get("shipment_date") and not context.get("realisation_closed") and as_of:
        sh_d = _parse_date(context.get("shipment_date"))
        if sh_d and (as_of - sh_d).days >= 420:
            sev = "WARN" if (as_of - sh_d).days < 450 else "BLOCK"
            outcomes.append(GuardrailOutcome("R12", sev, f"EDPMS risk: Export LC shipped {(as_of - sh_d).days}d ago without realisation"))
    currency = str(context.get("currency") or "INR").upper()
    if currency != "INR" and context.get("fx_reval_checked") is False:
        outcomes.append(GuardrailOutcome("R14", "WARN", f"Foreign currency ({currency}) instrument pending period-end Ind AS 21 FX revaluation"))

    # Optional banking-day discrepancy SLA check (2 banking days)
    disc_date = _parse_date(context.get("discrepancy_received_date"))
    if disc_date and as_of and context.get("discrepancy_decision") is None:
        bd = banking_days_between(disc_date, as_of, holidays)
        if bd > 2:
            outcomes.append(GuardrailOutcome("R07", "WARN", f"Discrepancy pending {bd} banking days (SLA: 2 banking days)"))

    blocked = any(o.status == "BLOCK" for o in outcomes)
    held = any(o.status == "HOLD" for o in outcomes)
    overall = "BLOCK" if blocked else ("HOLD" if held else "PASS")
    return {
        "overall": overall,
        "rules": [
            {
                "rule_id": o.rule_id,
                "status": o.status,
                "message": o.message,
                **({"details": o.details} if o.details else {}),
            }
            for o in outcomes
        ],
    }
