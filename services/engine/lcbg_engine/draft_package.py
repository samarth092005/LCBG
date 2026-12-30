"""Read-Only Draft Package Generator for UC2 (BG) & UC4 (LC) — I-13.

Generates bank-ready MT700 / MT760 structured previews and a DRY-RUN SAP TRM
payload preview (TESTRUN=X) WITHOUT ever writing back to SAP S21 or sending
emails/SWIFT messages to any bank.
"""

from __future__ import annotations

from datetime import date
from typing import Any, Dict, List

from lcbg_engine.agents.guardrails import evaluate_guardrails


def _fmt_swift_date(val: Any) -> str:
    if isinstance(val, date):
        return val.strftime("%y%m%d")
    s = str(val or "").strip()
    if len(s) >= 10 and s[4] == "-" and s[7] == "-":
        return s[2:4] + s[5:7] + s[8:10]
    return s


def _build_mt700_fields(payload: Dict[str, Any]) -> Dict[str, str]:
    currency = str(payload.get("currency") or "USD").upper()
    amount = str(payload.get("amount") or payload.get("request_amount_inr") or "0")
    tol = payload.get("tolerance_pct")
    tol_str = f"{round(float(tol) * 100)}/{round(float(tol) * 100)}" if tol is not None else "00/00"
    return {
        ":31C:": _fmt_swift_date(payload.get("issue_date") or ""),
        ":31D:": f"{_fmt_swift_date(payload.get('lc_end_date') or '')} {payload.get('expiry_place') or ''}".strip(),
        ":32B:": f"{currency} {amount}",
        ":39A:": tol_str,
        ":41A:": str(payload.get("available_with") or "ANY BANK BY NEGOTIATION"),
        ":42C:": str(payload.get("drafts_at") or "SIGHT"),
        ":43P:": "ALLOWED" if payload.get("partial_shipments") else "NOT ALLOWED",
        ":43T:": "ALLOWED" if payload.get("transhipment") else "NOT ALLOWED",
        ":44C:": _fmt_swift_date(payload.get("latest_shipment_date") or ""),
        ":45A:": str(payload.get("goods_description") or ""),
        ":46A:": str(payload.get("documents_required") or "COMMERCIAL INVOICE, B/L, PACKING LIST, COO, INSURANCE"),
        ":47A:": str(payload.get("additional_conditions") or ""),
        ":48:": f"{int(payload.get('presentation_days', 21))} DAYS",
        ":49:": str(payload.get("confirmation_instructions") or "WITHOUT"),
        ":59:": str(payload.get("party_name_doc") or payload.get("beneficiary") or ""),
        ":71B:": str(payload.get("charges") or "ALL BANK CHARGES OUTSIDE APPLICANT COUNTRY ON BENEFICIARY"),
    }


def _build_mt760_fields(payload: Dict[str, Any]) -> Dict[str, str]:
    currency = str(payload.get("currency") or "INR").upper()
    amount = str(payload.get("amount") or payload.get("request_amount_inr") or "0")
    return {
        "GuaranteeType": str(payload.get("bg_type") or "PERFORMANCE"),
        "FormatReference": str(payload.get("format_reference") or "STANDARD_BANK_FORMAT"),
        "TenderOrContractRef": str(payload.get("underlying_ref") or ""),
        "Beneficiary": str(payload.get("party_name_doc") or payload.get("beneficiary") or ""),
        "Amount": f"{currency} {amount}",
        "ValidityDate": str(payload.get("bg_end_date") or ""),
        "ClaimExpiryDate": str(payload.get("claim_expiry_date") or ""),
        "UnconditionalFirstDemand": "YES" if payload.get("unconditional", True) else "NO",
        "AutoExtension": "YES" if payload.get("auto_extension") else "NO",
        "GoverningLaw": str(payload.get("governing_law") or "INDIAN LAW / URDG 758"),
    }


def build_draft_package(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Run guardrails and build a read-only MT700/MT760 + dry-run SAP TRM preview."""
    kind = str(payload.get("kind") or "ISSUED_BG").upper()
    is_lc = "LC" in kind

    guardrail_ctx = dict(payload)
    guardrail_ctx.setdefault("sap_write_requested", False)
    guardrail_result = evaluate_guardrails(guardrail_ctx)

    swift_fields = _build_mt700_fields(payload) if is_lc else _build_mt760_fields(payload)
    missing_fields: List[str] = [k for k, v in swift_fields.items() if not str(v).strip()]

    sap_preview = {
        "product_category": "850" if is_lc else "860",
        "instrument_kind": kind,
        "bapi_candidate": "BAPI_FTR_CREATE" if is_lc else "BAPI_FTR_CREATE_GUARANTEE",
        "TESTRUN": "X",
        "mode": "PREVIEW_ONLY_NOT_SENT",
        "sap_read_only": True,
        "fields": {
            "currency": str(payload.get("currency") or "INR").upper(),
            "amount": str(payload.get("amount") or payload.get("request_amount_inr") or "0"),
            "beneficiary": payload.get("party_name_doc") or payload.get("beneficiary"),
            "underlying_ref": payload.get("underlying_ref"),
            "expiry_date": str(payload.get("lc_end_date") if is_lc else payload.get("bg_end_date") or ""),
            "claim_expiry_date": str(payload.get("claim_expiry_date") or "") if not is_lc else None,
        },
    }

    return {
        "kind": kind,
        "message_type": "MT700" if is_lc else "MT760",
        "ready_for_human_review": guardrail_result["overall"] == "PASS" and not missing_fields,
        "guardrails": guardrail_result,
        "swift_or_bg_fields": swift_fields,
        "missing_fields": missing_fields,
        "sap_dry_run_preview": sap_preview,
        "disclaimer": "Draft package only. TradeVault does not write to SAP S21 or transmit messages to banks.",
    }
