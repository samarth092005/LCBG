"""Code mapping and canonical normalisation using code_map table."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any, Dict, List, Optional, Tuple

from sqlalchemy import select
from sqlalchemy.orm import Session

from lcbg_engine.db.models import CodeMap
from lcbg_engine.reconcile.engine import normalise_ref

DEFAULT_CODE_MAP: List[Tuple[str, str, str, str]] = [
    ("S21", "product_type", "311", "LC"),
    ("S21", "product_type", "86A", "BG"),
    ("S21", "transaction_type", "100", "ISSUE"),
    ("S21", "transaction_type", "200", "RECEIVE"),
    ("S21", "flow_type", "1860", "REMAINING_CREDIT"),
    ("S21", "flow_type", "1100", "NOMINAL"),
    ("S21", "flow_type", "1200", "COMMISSION"),
    ("S21", "flow_type", "1210", "GST"),
    ("S21", "flow_type", "1220", "CHARGE"),
    ("S21", "flow_type", "1230", "STAMP_DUTY"),
    ("S21", "flow_type", "1300", "MARGIN"),
    ("S21", "flow_type", "1400", "DRAWDOWN"),
    ("S21", "flow_type", "1410", "SETTLEMENT"),
    ("S21", "flow_type", "1500", "INVOCATION"),
]


def load_code_map(session: Session, system: str = "S21") -> Dict[Tuple[str, str], str]:
    """Load (field, code) -> maps_to dictionary, falling back to DEFAULT_CODE_MAP."""
    mapping: Dict[Tuple[str, str], str] = {
        (field, code): maps_to
        for sys_name, field, code, maps_to in DEFAULT_CODE_MAP
        if sys_name == system
    }
    rows = session.execute(select(CodeMap).where(CodeMap.system == system)).scalars().all()
    for r in rows:
        mapping[(r.field, r.code)] = r.maps_to
    return mapping


def resolve_instrument_kind(
    product_type: Optional[str],
    transaction_type: Optional[str],
    code_map: Dict[Tuple[str, str], str],
    *,
    explicit_kind: Optional[str] = None,
    currency: str = "INR",
    counterparty_country: str = "IN",
    conditions_text: Optional[str] = None,
) -> Tuple[str, str, bool]:
    """Return (kind, direction, known_kind)."""
    if explicit_kind in ("IMPORT_LC", "EXPORT_LC", "INLAND_LC", "SBLC", "ISSUED_BG", "RECEIVED_BG"):
        direction = "RECEIVED" if explicit_kind in ("RECEIVED_BG", "EXPORT_LC") else "ISSUED"
        return explicit_kind, direction, True

    pt = code_map.get(("product_type", str(product_type or "").strip()))
    tt = code_map.get(("transaction_type", str(transaction_type or "").strip()))
    if not pt or not tt:
        return "ISSUED_BG", "ISSUED", False

    cond = (conditions_text or "").upper()
    if pt == "BG":
        if "SBLC" in cond or "STANDBY" in cond:
            return "SBLC", ("ISSUED" if tt == "ISSUE" else "RECEIVED"), True
        if tt == "RECEIVE":
            return "RECEIVED_BG", "RECEIVED", True
        return "ISSUED_BG", "ISSUED", True

    # LC
    if tt == "RECEIVE":
        return "EXPORT_LC", "RECEIVED", True
    if currency.upper() == "INR" and (counterparty_country or "IN").upper() == "IN":
        return "INLAND_LC", "ISSUED", True
    return "IMPORT_LC", "ISSUED", True


def normalise_partner(raw: Dict[str, Any]) -> Dict[str, Any]:
    role = str(raw.get("role") or "").upper()
    is_bank = "BANK" in role or bool(raw.get("swift_bic")) or bool(raw.get("ifsc"))
    return {
        "bp_no": str(raw.get("bp_no") or "").strip(),
        "name": str(raw.get("name") or raw.get("legal_name") or "").strip(),
        "role": role,
        "is_bank": is_bank,
        "short_code": (raw.get("short_code") or "").strip().upper() or None,
        "address": raw.get("address"),
        "city": raw.get("city"),
        "country": (raw.get("country") or "IN").upper(),
        "swift_bic": raw.get("swift_bic"),
        "ifsc": raw.get("ifsc"),
        "vendor_no": raw.get("vendor_no"),
        "customer_no": raw.get("customer_no"),
        "is_government": bool(str(raw.get("is_government") or "").lower() in ("true", "1", "yes", "x")),
        "source_ref": raw.get("_source_ref"),
    }


def normalise_deal(
    raw: Dict[str, Any],
    code_map: Dict[Tuple[str, str], str],
    *,
    counterparty_country: str = "IN",
    business_by_prefix: Optional[Dict[str, str]] = None,
) -> Dict[str, Any]:
    currency = (raw.get("currency") or "INR").upper()
    kind, direction, known_kind = resolve_instrument_kind(
        raw.get("product_type"),
        raw.get("transaction_type"),
        code_map,
        explicit_kind=raw.get("kind"),
        currency=currency,
        counterparty_country=counterparty_country,
        conditions_text=raw.get("conditions_text"),
    )
    pc = str(raw.get("profit_center") or "").strip() or None
    business = raw.get("business")
    if not business and pc:
        prefix_map = business_by_prefix or {"1": "Pipes", "2": "Adhesives"}
        business = prefix_map.get(pc[0], "Other")

    bank_ref = raw.get("bank_ref_no")
    return {
        "company_code": str(raw.get("company_code") or "1000").strip(),
        "deal_no": str(raw.get("deal_no") or "").strip(),
        "kind": kind,
        "known_kind": known_kind,
        "direction": direction,
        "product_type": raw.get("product_type"),
        "transaction_type": raw.get("transaction_type"),
        "bg_type": raw.get("bg_type"),
        "bg_structure": raw.get("bg_structure") or "DIRECT",
        "bank_bp_no": str(raw.get("partner_bank") or "").strip() or None,
        "counterparty_bp_no": str(raw.get("partner_counterparty") or "").strip() or None,
        "bank_ref_no": str(bank_ref).strip() if bank_ref else None,
        "bank_ref_norm": normalise_ref(bank_ref),
        "amount": raw.get("amount") if raw.get("amount") is not None else Decimal("0"),
        "currency": currency,
        "tolerance_pct": raw.get("tolerance_pct") if raw.get("tolerance_pct") is not None else Decimal("0"),
        "start_date": raw.get("start_date"),
        "end_date": raw.get("end_date"),
        "claim_expiry_date": raw.get("claim_expiry_date"),
        "latest_shipment_date": raw.get("latest_shipment_date"),
        "presentation_days": raw.get("presentation_days"),
        "usance_days": raw.get("usance_days") or 0,
        "maturity_date": raw.get("maturity_date"),
        "cancellation_date": raw.get("cancellation_date"),
        "release_date": raw.get("release_date"),
        "contract_end_date": raw.get("contract_end_date"),
        "place_of_expiry": raw.get("place_of_expiry"),
        "conditions_text": raw.get("conditions_text"),
        "profit_center": pc,
        "cost_center": raw.get("cost_center"),
        "business": business,
        "margin_pct": raw.get("margin_pct"),
        "commission_rate": raw.get("commission_rate"),
        "margin_fd_no": raw.get("margin_fd_no"),
        "lc_payment_type": raw.get("lc_payment_type"),
        "usance_base": raw.get("usance_base"),
        "confirmed": bool(raw.get("confirmed")),
        "revolving": bool(raw.get("revolving")),
        "revolve_count": int(raw["revolve_count"]) if raw.get("revolve_count") not in (None, "") else None,
        "revolutions_used": int(raw["revolutions_used"]) if raw.get("revolutions_used") not in (None, "") else 0,
        "transferable": bool(raw.get("transferable")),
        "incoterm": raw.get("incoterm"),
        "first_demand": raw.get("first_demand"),
        "auto_renewal": bool(raw.get("auto_renewal")),
        "renewal_period_months": raw.get("renewal_period_months"),
        "non_renewal_notice_days": raw.get("non_renewal_notice_days"),
        "final_expiry_date": raw.get("final_expiry_date"),
        "claim_period_months": raw.get("claim_period_months"),
        "governing_rules": raw.get("governing_rules"),
        "e_bg": bool(raw.get("e_bg")),
        "nesl_ebg_id": raw.get("nesl_ebg_id"),
        "sfms_advised": bool(raw.get("sfms_advised")),
        "closed_reason": raw.get("closed_reason"),
        "activity_status": raw.get("activity_status"),
        "created_by": raw.get("created_by"),
        "checked_by": raw.get("checked_by"),
        "source_ref": raw.get("_source_ref"),
    }


def normalise_flow(
    raw: Dict[str, Any],
    code_map: Dict[Tuple[str, str], str],
) -> Dict[str, Any]:
    ft = str(raw.get("flow_type") or "").strip()
    cat = raw.get("category") or code_map.get(("flow_type", ft), "OTHER")
    valid_cats = {
        "NOMINAL", "COMMISSION", "GST", "CHARGE", "MARGIN",
        "SETTLEMENT", "DRAWDOWN", "INVOCATION", "REMAINING_CREDIT", "STAMP_DUTY", "OTHER",
    }
    if cat not in valid_cats:
        cat = "OTHER"
    return {
        "deal_no": str(raw.get("deal_no") or "").strip(),
        "sap_flow_id": str(raw.get("sap_flow_id") or "").strip() or None,
        "flow_type": ft or cat,
        "category": cat,
        "update_type": raw.get("update_type"),
        "amount": raw.get("amount") if raw.get("amount") is not None else Decimal("0"),
        "currency": (raw.get("currency") or "INR").upper(),
        "due_date": raw.get("due_date"),
        "period_from": raw.get("period_from"),
        "period_to": raw.get("period_to"),
        "posted": bool(raw.get("posted")),
        "source_ref": raw.get("_source_ref"),
    }
