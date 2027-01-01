"""P3 (DOC-01..DOC-08): Deterministic document classification, critical fields, cross-doc checks,
MT700 46A/47A checklist parsing, content-based bank ref extraction, and review helpers.
"""

from __future__ import annotations

import hashlib
import re
from datetime import date, timedelta
from decimal import Decimal
from typing import Any, Dict, List, Optional

# DOC-02: Critical fields strictly per document type (no expiry_date on invoices!)
CRITICAL_FIELDS_BY_DOC_TYPE: Dict[str, List[str]] = {
    "COMMERCIAL_INVOICE": ["lc_number", "invoice_no", "invoice_date", "amount", "goods_description"],
    "INVOICE": ["lc_number", "invoice_no", "invoice_date", "amount", "goods_description"],
    "BILL_OF_LADING": ["lc_number", "bl_no", "on_board_date", "port_of_loading", "port_of_discharge"],
    "AIRWAY_BILL": ["lc_number", "awb_no", "flight_date"],
    "PACKING_LIST": ["lc_number", "gross_weight", "packages"],
    "CERT_OF_ORIGIN": ["lc_number", "origin_country", "issuer"],
    "CERT_ORIGIN": ["lc_number", "origin_country", "issuer"],
    "INSURANCE_CERT": ["lc_number", "insured_amount", "policy_no"],
    "MT700": ["bank_ref_no", "amount", "currency", "expiry_date", "latest_shipment_date"],
    "ISSUE_ADVICE": ["bank_ref_no", "amount", "issue_date"],
    "PAYMENT_ADVICE": ["bank_ref_no", "amount", "value_date"],
    "CANCELLATION_ADVICE": ["bank_ref_no", "cancellation_date"],
    "RELEASE_LETTER": ["bank_ref_no", "release_date"],
    "FD_RELEASE_ADVICE": ["bank_ref_no", "amount", "release_date"],
    "BANK_CONFIRMATION": ["bank_ref_no", "sfms_ref", "ifsc_code"],
    "BG_SCAN": ["bank_ref_no", "amount", "expiry_date", "claim_expiry_date"],
}

_DOC_CLASSIFY_PATTERNS: List[tuple[str, List[str]]] = [
    ("BILL_OF_LADING", ["bill of lading", "shipped on board", "on board date", "b/l no", "port of loading", "vessel"]),
    ("COMMERCIAL_INVOICE", ["commercial invoice", "invoice no", "tax invoice", "unit price", "total invoice"]),
    ("PACKING_LIST", ["packing list", "gross weight", "net weight", "no. of packages", "cartons"]),
    ("CERT_OF_ORIGIN", ["certificate of origin", "country of origin", "chamber of commerce"]),
    ("INSURANCE_CERT", ["insurance certificate", "marine insurance", "policy no", "all risks", "sum insured"]),
    ("MT700", [":20:", ":31d:", ":32b:", ":45a:", ":46a:", "mt700", "documentary credit"]),
    ("CANCELLATION_ADVICE", ["cancellation advice", "hereby cancel", "cancelled and discharged", "returned for cancellation"]),
    ("RELEASE_LETTER", ["release letter", "discharged from all liability", "no claim pending", "original bank guarantee enclosed"]),
    ("FD_RELEASE_ADVICE", ["fd release", "margin released", "fixed deposit closed", "lien removed"]),
    ("PAYMENT_ADVICE", ["payment advice", "amount debited", "swift mt202", "value date", "bill settled"]),
    ("DISCREPANCY_ADVICE", ["discrepancy notice", "discrepancies observed", "ucp 600 art 16", "documents refused"]),
    ("BG_SCAN", ["bank guarantee", "irrevocably and unconditionally", "performance guarantee", "claim period"]),
]

_CANONICAL_ALIASES = {
    "INVOICE": "COMMERCIAL_INVOICE",
    "CERT_ORIGIN": "CERT_OF_ORIGIN",
    "LC_ISSUE_ADVICE": "MT700",
    "ISSUE_ADVICE": "MT700",
}


def get_critical_fields(doc_type: str) -> List[str]:
    """DOC-02: Return critical fields for a given doc type (never requires expiry_date on invoices)."""
    key = str(doc_type or "").strip().upper()
    return list(CRITICAL_FIELDS_BY_DOC_TYPE.get(key, ["bank_ref_no", "doc_date"]))


def validate_critical_fields(doc_type: str, extracted_fields: Dict[str, Any]) -> Dict[str, Any]:
    """DOC-02: Check only the critical fields that actually apply to this doc type."""
    required = get_critical_fields(doc_type)
    missing = [f for f in required if extracted_fields.get(f) in (None, "", [])]
    return {
        "doc_type": str(doc_type or "").upper(),
        "required": required,
        "missing": missing,
        "status": "MATCHED" if not missing else "NEEDS_REVIEW",
    }


def classify_document(text: str, declared_slot: Optional[str] = None) -> Dict[str, Any]:
    """DOC-04: Classify uploaded text and emit DOC_TYPE_MISMATCH warning when slot disagrees."""
    low = str(text or "").lower()
    best_type = "UNKNOWN"
    best_score = 0
    for dtype, keywords in _DOC_CLASSIFY_PATTERNS:
        hits = sum(1 for kw in keywords if kw in low)
        if hits > best_score:
            best_score = hits
            best_type = dtype

    confidence = round(min(0.99, 0.35 + best_score * 0.22), 2) if best_score > 0 else 0.0
    warning = None
    mismatch = False
    if declared_slot and best_type != "UNKNOWN" and best_score >= 2:
        norm_slot = _CANONICAL_ALIASES.get(declared_slot.strip().upper(), declared_slot.strip().upper())
        norm_det = _CANONICAL_ALIASES.get(best_type, best_type)
        if norm_slot != norm_det:
            mismatch = True
            warning = f"DOC_TYPE_MISMATCH: uploaded to '{declared_slot}' slot, content looks like '{best_type}'."

    return {
        "detected_type": best_type,
        "declared_slot": declared_slot,
        "confidence": confidence,
        "mismatch": mismatch,
        "warning": warning,
    }


def extract_bank_ref_from_content(text: str) -> Optional[str]:
    """DOC-07: Extract bank reference from MT700 :20: field or BG/LC header — never from filename."""
    s = str(text or "")
    # MT700 Field :20:
    m20 = re.search(r":20:\s*([A-Z0-9][A-Z0-9\-/]{4,35})", s, flags=re.IGNORECASE)
    if m20:
        return m20.group(1).strip().upper()
    # Explicit BG / LC ref labels
    mref = re.search(
        r"(?:bank\s+ref(?:erence)?|lc\s*(?:no|number)|bg\s*(?:no|number)|guarantee\s*(?:no|number))\s*[:#\-]?\s*([A-Z0-9][A-Z0-9\-/]{5,35})",
        s,
        flags=re.IGNORECASE,
    )
    if mref:
        return mref.group(1).strip().upper()
    return None


def parse_mt700_46a_47a(mt700_text: str) -> Dict[str, Any]:
    """DOC-05: Parse MT700 :46A: (Documents Required) and :47A: (Additional Conditions) into a checklist."""
    txt = str(mt700_text or "")
    m46 = re.search(r":46A:\s*(.*?)(?=:\d{2}[A-Z]?:|\Z)", txt, flags=re.IGNORECASE | re.DOTALL)
    m47 = re.search(r":47A:\s*(.*?)(?=:\d{2}[A-Z]?:|\Z)", txt, flags=re.IGNORECASE | re.DOTALL)
    raw_46 = m46.group(1).strip() if m46 else ""
    raw_47 = m47.group(1).strip() if m47 else ""

    catalog = [
        ("COMMERCIAL_INVOICE", "Commercial Invoice", ["commercial invoice", "signed invoice"]),
        ("BILL_OF_LADING", "Bill of Lading", ["bill of lading", "b/l", "ocean bill"]),
        ("PACKING_LIST", "Packing List", ["packing list"]),
        ("CERT_OF_ORIGIN", "Certificate of Origin", ["certificate of origin", "origin certificate", "coo"]),
        ("INSURANCE_CERT", "Insurance Policy / Certificate", ["insurance policy", "insurance certificate", "marine insurance"]),
        ("INSPECTION_CERT", "Inspection Certificate", ["inspection certificate", "sgs", "quality certificate"]),
    ]

    low_46 = raw_46.lower()
    checklist: List[Dict[str, Any]] = []
    for code, label, kws in catalog:
        if any(kw in low_46 for kw in kws):
            checklist.append({"doc_type": code, "label": label, "required": True, "source": ":46A:"})

    conditions = [
        ln.strip(" -+\t")
        for ln in raw_47.splitlines()
        if ln.strip(" -+\t")
    ]
    return {"checklist": checklist, "conditions": conditions, "has_46a": bool(raw_46), "has_47a": bool(raw_47)}


def run_cross_document_checks(
    lc: Dict[str, Any],
    docs: List[Dict[str, Any]],
    *,
    required_doc_types: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """DOC-03: Cross-check Invoice, B/L, Packing List, CoO & Insurance against LC terms."""
    issues: List[Dict[str, Any]] = []
    lc_ref = str(lc.get("bank_ref_no") or "").strip().upper()
    lc_amt = Decimal(str(lc.get("amount") or 0))
    tol_pct = Decimal(str(lc.get("tolerance_pct") or 0))
    max_amt = lc_amt * (Decimal("1") + tol_pct / Decimal("100"))
    lc_exp = date.fromisoformat(str(lc["end_date"])[:10]) if lc.get("end_date") else None
    latest_ship = date.fromisoformat(str(lc["latest_shipment_date"])[:10]) if lc.get("latest_shipment_date") else None
    pres_days = int(lc.get("presentation_days") or 21)
    lc_goods = str(lc.get("goods_description") or "").strip().lower()

    present_types = set()
    for d in docs or []:
        dtype = _CANONICAL_ALIASES.get(str(d.get("doc_type") or "").upper(), str(d.get("doc_type") or "").upper())
        present_types.add(dtype)
        f = d.get("fields") or {}

        # 1. LC reference check on every document
        doc_ref = str(f.get("lc_number") or f.get("bank_ref_no") or "").strip().upper()
        if lc_ref and doc_ref and doc_ref != lc_ref:
            issues.append({"rule": "UCP600-Art14", "doc_type": dtype, "severity": "FAIL", "message": f"{dtype} references '{doc_ref}', expected LC '{lc_ref}'."})

        # 2. Invoice amount vs LC * (1 + tol) & goods description vs 45A
        if dtype == "COMMERCIAL_INVOICE":
            if f.get("amount") is not None and lc_amt > 0:
                inv_amt = Decimal(str(f["amount"]))
                if inv_amt > max_amt:
                    issues.append({"rule": "UCP600-Art30", "doc_type": dtype, "severity": "FAIL", "message": f"Invoice amount {inv_amt} exceeds LC max {max_amt:.2f} (incl. {tol_pct}% tolerance)."})
            inv_goods = str(f.get("goods_description") or "").strip().lower()
            if lc_goods and inv_goods and lc_goods not in inv_goods and inv_goods not in lc_goods:
                issues.append({"rule": "UCP600-Art18c", "doc_type": dtype, "severity": "FAIL", "message": f"Goods mismatch vs 45A: invoice '{inv_goods}' vs LC '{lc_goods}'."})

        # 3. B/L on-board date vs 44C & presentation window (21d + expiry)
        if dtype == "BILL_OF_LADING" and f.get("on_board_date"):
            on_board = date.fromisoformat(str(f["on_board_date"])[:10])
            if latest_ship and on_board > latest_ship:
                issues.append({"rule": "UCP600-44C", "doc_type": dtype, "severity": "FAIL", "message": f"Late shipment: B/L on-board {on_board.isoformat()} > 44C {latest_ship.isoformat()}."})
            if f.get("presentation_date"):
                pres_d = date.fromisoformat(str(f["presentation_date"])[:10])
                if pres_d > on_board + timedelta(days=pres_days):
                    issues.append({"rule": "UCP600-Art14c", "doc_type": dtype, "severity": "FAIL", "message": f"Late presentation: {pres_d.isoformat()} exceeds {pres_days} days from B/L date."})
                if lc_exp and pres_d > lc_exp:
                    issues.append({"rule": "UCP600-Art6", "doc_type": dtype, "severity": "FAIL", "message": f"Presentation {pres_d.isoformat()} is after LC expiry {lc_exp.isoformat()}."})

    # 4. Missing required documents (from 46A checklist)
    for req in (required_doc_types or []):
        norm = _CANONICAL_ALIASES.get(str(req).upper(), str(req).upper())
        if norm not in present_types:
            issues.append({"rule": "UCP600-46A", "doc_type": norm, "severity": "FAIL", "message": f"Required document missing per 46A: {norm}."})

    return {
        "overall": "MATCHED" if not issues else "MISMATCH",
        "issues": issues,
        "checked_docs": sorted(present_types),
    }


def compute_doc_sha256(content: bytes) -> str:
    """DOC-08: Deterministic SHA-256 fingerprint for immutable event log linkage."""
    return hashlib.sha256(content).hexdigest()


def build_ocr_unavailable_notice(reason: str = "OCR provider not configured or unavailable") -> Dict[str, Any]:
    """DOC-01: Clear structured error instead of silent fake MISMATCH when OCR cannot run."""
    return {
        "status": "OCR_UNAVAILABLE",
        "ocr_provider": None,
        "message": f"{reason}. Upload a text-layer PDF or configure GEMINI_API_KEY — never fabricating fields.",
    }
