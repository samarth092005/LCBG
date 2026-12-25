"""Validation rules V1-V23 per 02_BUSINESS_RULES.md §7 & §12.3."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal
from typing import Any, Dict, List, Optional, Set

try:
    from rapidfuzz import fuzz

    def _name_sim(a: str, b: str) -> float:
        return fuzz.token_sort_ratio(a.lower().strip(), b.lower().strip()) / 100.0
except ImportError:
    from difflib import SequenceMatcher

    def _name_sim(a: str, b: str) -> float:
        return SequenceMatcher(None, a.lower().strip(), b.lower().strip()).ratio()


ISO_4217_CURRENCIES: Set[str] = {"INR", "USD", "EUR", "GBP", "JPY", "AED", "SAR", "SGD", "CHF", "CNY"}

BG_LIFECYCLE_KINDS = {"ISSUED_BG", "RECEIVED_BG", "SBLC"}
LC_KINDS = {"IMPORT_LC", "EXPORT_LC", "INLAND_LC"}


@dataclass
class ValidationFinding:
    rule_id: str
    severity: str  # BLOCKING | WARNING
    message: str


def validate_instrument(
    inst: Dict[str, Any],
    *,
    as_of: date,
    seen_deal_keys: Optional[Set[tuple[str, str]]] = None,
    has_fx_rate: bool = True,
    known_kind: bool = True,
    lc_payments: Optional[List[Decimal]] = None,
    has_b3v: bool = False,
    receipt_working_days: int = 0,
    unposted_flows: int = 0,
    commission_break: bool = False,
    margin_break: bool = False,
    linked_party_name: Optional[str] = None,
    back_to_back_export: Optional[Dict[str, Any]] = None,
    required_bg_amount: Optional[Decimal] = None,
    settings: Optional[Dict[str, Any]] = None,
) -> List[ValidationFinding]:
    """Evaluate all applicable rules V1-V23 for a single instrument dict."""
    cfg = settings or {}
    findings: List[ValidationFinding] = []
    kind = inst.get("kind") or ""
    company_code = inst.get("company_code") or ""
    deal_no = inst.get("deal_no") or ""
    amount = Decimal(str(inst.get("amount") or 0))
    currency = (inst.get("currency") or "").upper()
    start_date: Optional[date] = inst.get("start_date")
    end_date: Optional[date] = inst.get("end_date")
    claim_expiry_date: Optional[date] = inst.get("claim_expiry_date")

    # V1: deal_no present, unique per company_code (BLOCKING)
    if not deal_no:
        findings.append(ValidationFinding("V1", "BLOCKING", "deal_no is missing"))
    elif seen_deal_keys is not None:
        key = (company_code, deal_no)
        if key in seen_deal_keys:
            findings.append(ValidationFinding("V1", "BLOCKING", f"Duplicate deal_no {deal_no} for company {company_code}"))
        else:
            seen_deal_keys.add(key)

    # V2: product_type + transaction_type map to known kind (BLOCKING)
    if not known_kind or kind not in (BG_LIFECYCLE_KINDS | LC_KINDS):
        findings.append(ValidationFinding("V2", "BLOCKING", f"Unknown product/transaction mapping for {inst.get('product_type')}/{inst.get('transaction_type')}"))

    # V3: amount > 0; valid ISO 4217 currency (BLOCKING)
    if amount <= 0:
        findings.append(ValidationFinding("V3", "BLOCKING", "amount must be > 0"))
    if currency not in ISO_4217_CURRENCIES:
        findings.append(ValidationFinding("V3", "BLOCKING", f"Invalid ISO 4217 currency: {currency}"))

    # V4: end_date > start_date (BLOCKING)
    if not start_date or not end_date or end_date <= start_date:
        findings.append(ValidationFinding("V4", "BLOCKING", "end_date must be after start_date"))

    # V5: BG/SBLC claim_expiry_date present and >= end_date (BLOCKING)
    if kind in BG_LIFECYCLE_KINDS:
        if claim_expiry_date is None:
            findings.append(ValidationFinding("V5", "BLOCKING", "BG/SBLC missing claim_expiry_date"))
        elif end_date and claim_expiry_date < end_date:
            findings.append(ValidationFinding("V5", "BLOCKING", "claim_expiry_date must be >= end_date"))

    # V6: bank and counterparty exist (BLOCKING)
    if not inst.get("bank_id") or not inst.get("counterparty_id"):
        findings.append(ValidationFinding("V6", "BLOCKING", "Missing bank or counterparty reference"))

    # V7: bank_ref_no present once issued (WARNING)
    if inst.get("issued") and not inst.get("bank_ref_no"):
        findings.append(ValidationFinding("V7", "WARNING", "bank_ref_no missing for issued instrument"))

    # V8: profit_center present (WARNING)
    if not inst.get("profit_center"):
        findings.append(ValidationFinding("V8", "WARNING", "profit_center is missing"))

    # V9: at least one link (WARNING)
    if not inst.get("links"):
        findings.append(ValidationFinding("V9", "WARNING", "No linked PO, SO, contract, tender or WBS"))

    # V10: fx rate available for non-INR (WARNING)
    if currency != "INR" and not has_fx_rate:
        findings.append(ValidationFinding("V10", "WARNING", f"FX rate unavailable for {currency} on {as_of}"))

    # V11: every TRM flow has an FI posting (WARNING)
    if unposted_flows > 0:
        findings.append(ValidationFinding("V11", "WARNING", f"{unposted_flows} TRM flow(s) without FI posting"))

    # V12: charged commission within tolerance of expected (WARNING)
    if commission_break:
        findings.append(ValidationFinding("V12", "WARNING", "Commission charged outside tolerance of expected (R4)"))

    # V13: margin FD equals required margin (WARNING)
    if margin_break:
        findings.append(ValidationFinding("V13", "WARNING", "Margin FD differs from required margin (R5)"))

    # V14: LC payments <= amount * (1 + tolerance) individually and cumulatively (BLOCKING)
    if kind in LC_KINDS and lc_payments is not None:
        tol = Decimal(str(inst.get("tolerance_pct") or 0))
        max_allowed = amount * (Decimal("1") + tol)
        cumulative = Decimal("0")
        for idx, p in enumerate(lc_payments, start=1):
            pv = Decimal(str(p))
            cumulative += pv
            if pv > max_allowed:
                findings.append(ValidationFinding("V14", "BLOCKING", f"LC payment #{idx} ({pv}) exceeds max allowed ({max_allowed})"))
        if cumulative > max_allowed:
            findings.append(ValidationFinding("V14", "BLOCKING", f"Cumulative LC payments ({cumulative}) exceed max allowed ({max_allowed})"))

    # V15: LC end_date >= latest_shipment_date + presentation_days (WARNING)
    latest_ship: Optional[date] = inst.get("latest_shipment_date")
    if kind in LC_KINDS and latest_ship and end_date:
        pres_days = int(inst.get("presentation_days") or cfg.get("lc_presentation_days_default", 21))
        if end_date < latest_ship + timedelta(days=pres_days):
            findings.append(ValidationFinding("V15", "WARNING", f"LC end_date earlier than latest_shipment + {pres_days} presentation days"))

    # V16: BG end_date vs contract_end_date + claim period (WARNING)
    contract_end: Optional[date] = inst.get("contract_end_date")
    if kind in BG_LIFECYCLE_KINDS and contract_end and end_date:
        if end_date < contract_end:
            findings.append(ValidationFinding("V16", "WARNING", "BG validity ends before underlying contract end date"))

    # V17: RECEIVED_BG verified within SLA working days (WARNING)
    if kind == "RECEIVED_BG" and not has_b3v:
        sla = int(cfg.get("received_bg_verify_working_days", 5))
        if receipt_working_days > sla:
            findings.append(ValidationFinding("V17", "WARNING", f"Received BG unverified for {receipt_working_days} working days (SLA {sla})"))

    # V18: amount within approver DoA limit (WARNING)
    amount_inr = Decimal(str(inst.get("amount_inr") or amount))
    doa_role = inst.get("approver_role")
    if doa_role:
        thresholds = cfg.get("doa_thresholds") or [
            {"max_inr": 10_000_000, "role": "TREASURY_HEAD"},
            {"max_inr": 50_000_000, "role": "FINANCE_DIRECTOR"},
            {"max_inr": None, "role": "CFO"},
        ]
        role_rank = {"TREASURY": 0, "TREASURY_HEAD": 1, "FINANCE_DIRECTOR": 2, "CFO": 3}
        needed_role = "CFO"
        for t in thresholds:
            if t["max_inr"] is None or amount_inr <= Decimal(str(t["max_inr"])):
                needed_role = t["role"]
                break
        if role_rank.get(doa_role, 0) < role_rank.get(needed_role, 3):
            findings.append(ValidationFinding("V18", "WARNING", f"Amount requires {needed_role} DoA approval (got {doa_role})"))

    # V19: Back-to-back LC expiry & amount check (WARNING)
    if inst.get("back_to_back") and back_to_back_export:
        exp_end = back_to_back_export.get("end_date")
        exp_amt = Decimal(str(back_to_back_export.get("amount") or 0))
        if end_date and exp_end and end_date >= exp_end:
            findings.append(ValidationFinding("V19", "WARNING", "Back-to-back import LC expiry must be before export LC expiry"))
        if amount > exp_amt:
            findings.append(ValidationFinding("V19", "WARNING", "Back-to-back import LC amount exceeds export LC amount"))

    # V20: Counterparty name matches linked PO/contract party (similarity >= 0.95) (WARNING)
    party_name = inst.get("counterparty_name")
    if party_name and linked_party_name:
        sim = _name_sim(party_name, linked_party_name)
        if sim < 0.95:
            findings.append(ValidationFinding("V20", "WARNING", f"Party name mismatch (similarity {sim:.2f}): '{party_name}' vs '{linked_party_name}'"))

    # V21: BG validity span > 10 years (WARNING)
    if kind in BG_LIFECYCLE_KINDS and start_date and end_date and (end_date - start_date).days > 3652:
        findings.append(ValidationFinding("V21", "WARNING", "BG validity span exceeds 10 years (RBI guidance warning)"))

    # V22: Received BG amount below contract's required % (WARNING)
    if kind == "RECEIVED_BG" and required_bg_amount is not None and amount < Decimal(str(required_bg_amount)):
        findings.append(ValidationFinding("V22", "WARNING", f"Received BG amount ({amount}) below required ({required_bg_amount})"))

    # V23: Usance/deferred period above RBI trade-credit ceiling (WARNING)
    usance_days = int(inst.get("usance_days") or 0)
    if kind in LC_KINDS and usance_days > 0:
        max_days = (cfg.get("trade_credit_max_days") or {}).get(
            "capital" if inst.get("is_capital_goods") else "non_capital", 365
        )
        if usance_days > int(max_days):
            findings.append(ValidationFinding("V23", "WARNING", f"Usance {usance_days}d exceeds RBI trade-credit ceiling ({max_days}d)"))

    # V24: Milestone evidence arrived out of order (WARNING)
    ooo = inst.get("out_of_order_milestones") or []
    if ooo:
        findings.append(ValidationFinding("V24", "WARNING", f"Milestone evidence out of order for: {', '.join(ooo)}"))

    return findings


def has_blocking_error(findings: List[ValidationFinding]) -> bool:
    return any(f.severity == "BLOCKING" for f in findings)
