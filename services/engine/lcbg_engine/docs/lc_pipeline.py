"""P6 — LC document classification, MT700 tag extraction, 46A/47A checklists & prompt-injection guard."""

from __future__ import annotations

from datetime import date, timedelta
import re
from typing import Any, Dict, List, Optional

MT700_TAGS = [
    "20", "31C", "31D", "32B", "39A", "41A", "42C", "43P", "43T",
    "44A", "44B", "44C", "45A", "46A", "47A", "48", "49", "50", "57A", "59", "71D",
]

_INJECTION_PATTERNS = [
    re.compile(r"ignore\s+(all\s+)?(previous|prior)\s+instructions", re.I),
    re.compile(r"system\s*:\s*", re.I),
    re.compile(r"approve\s+(this|the)\s+(lc|bg|document)", re.I),
    re.compile(r"override\s+rule", re.I),
]


def sanitize_doc_text(text: str) -> Dict[str, Any]:
    """Treat document text strictly as untrusted data and flag prompt-injection attempts."""
    flags = [p.pattern for p in _INJECTION_PATTERNS if p.search(text or "")]
    return {
        "text": text or "",
        "injection_detected": bool(flags),
        "matched_patterns": flags,
    }


def _match_doc_type(blob: str) -> str:
    if ":20:" in blob or "MT700" in blob or ":46A:" in blob:
        return "MT700"
    if "RELEASE LETTER" in blob or "NOC" in blob or "NO OBJECTION" in blob:
        return "RELEASE_LETTER"
    if "CANCELLATION ADVICE" in blob or "CANCELLED" in blob or "CANCEL" in blob:
        return "CANCELLATION_ADVICE"
    if "BENEFICIARY CERTIFICATE" in blob or "BENEFICIARY CERT" in blob:
        return "BENEFICIARY_CERT"
    if "WEIGHT CERTIFICATE" in blob or "WEIGHT LIST" in blob:
        return "WEIGHT_CERT"
    if "COMMERCIAL INVOICE" in blob or "TAX INVOICE" in blob:
        return "COMMERCIAL_INVOICE"
    if "BILL OF LADING" in blob or "OCEAN B/L" in blob or "B/L" in blob:
        return "BILL_OF_LADING"
    if "AIRWAY BILL" in blob or "AWB" in blob:
        return "AIRWAY_BILL"
    if "PACKING LIST" in blob:
        return "PACKING_LIST"
    if "INSURANCE" in blob or "POLICY" in blob:
        return "INSURANCE_CERT"
    if "CERTIFICATE OF ORIGIN" in blob or "CERT OF ORIGIN" in blob or "COUNTRY OF ORIGIN" in blob:
        return "CERT_OF_ORIGIN"
    if "BILL OF ENTRY" in blob or re.search(r"\bBOE\b", blob):
        return "BILL_OF_ENTRY"
    if "ON BOARD" in blob:
        return "BILL_OF_LADING"
    if "INVOICE" in blob:
        return "COMMERCIAL_INVOICE"
    return "UNKNOWN"


def classify_document(filename: str, text: str = "") -> str:
    """Deterministic title-first classifier (filename + first 2 lines checked before body text)."""
    lines = [ln.strip() for ln in (text or "").splitlines() if ln.strip()]
    title_blob = f"{filename} {' '.join(lines[:2])}".upper().replace("_", " ").replace("-", " ")
    hit = _match_doc_type(title_blob)
    if hit != "UNKNOWN":
        return hit
    body_blob = (text[:600] or "").upper().replace("_", " ").replace("-", " ")
    return _match_doc_type(body_blob)


_MONTHS = {
    "JAN": 1, "FEB": 2, "MAR": 3, "APR": 4, "MAY": 5, "JUN": 6,
    "JUL": 7, "AUG": 8, "SEP": 9, "OCT": 10, "NOV": 11, "DEC": 12,
}


def _normalise_date_str(raw: str) -> Optional[str]:
    s = (raw or "").strip()
    if not s:
        return None
    m_iso = re.match(r"^(\d{4})-(\d{2})-(\d{2})$", s)
    if m_iso:
        return s
    m_dmy = re.match(r"^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$", s)
    if m_dmy:
        d, mo, y = int(m_dmy.group(1)), int(m_dmy.group(2)), int(m_dmy.group(3))
        try:
            return date(y, mo, d).isoformat()
        except ValueError:
            return None
    m_mon = re.match(r"^(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})$", s)
    if m_mon:
        d = int(m_mon.group(1))
        mo = _MONTHS.get(m_mon.group(2)[:3].upper())
        y = int(m_mon.group(3))
        if mo:
            try:
                return date(y, mo, d).isoformat()
            except ValueError:
                return None
    m_6 = re.match(r"^(\d{2})(\d{2})(\d{2})$", s)
    if m_6:
        d, mo, y = int(m_6.group(1)), int(m_6.group(2)), 2000 + int(m_6.group(3))
        try:
            return date(y, mo, d).isoformat()
        except ValueError:
            return None
    return None


def extract_basic_doc_fields(text: str) -> Dict[str, Any]:
    """Regex-first field extractor supporting common corporate invoice/B/L/insurance formats."""
    out: Dict[str, Any] = {}
    if not text:
        return out
    lc_m = re.search(r"(?:LC\s*(?:NO|REF|NUMBER|#)?[:.\s-]+|:20:)([A-Z0-9/\-]{6,30})", text, re.I)
    if lc_m:
        out["lc_ref_no"] = lc_m.group(1).strip()

    amt_pat = r"(?:TOTAL\s+AMOUNT|INVOICE\s+VALUE|INVOICE\s+AMOUNT|TOTAL)[:.\s]+(?:(?:USD|INR|EUR|GBP)\s*)?([\d,]+(?:\.\d{1,2})?)\s*(?:USD|INR|EUR|GBP)?"
    inv_m = re.search(amt_pat, text, re.I)
    if inv_m:
        out["invoice_amount"] = float(inv_m.group(1).replace(",", ""))

    ins_m = re.search(r"(?:INSURED\s+AMOUNT|SUM\s+INSURED)[:.\s]+(?:(?:USD|INR|EUR|GBP)\s*)?([\d,]+(?:\.\d{1,2})?)\s*(?:USD|INR|EUR|GBP)?", text, re.I)
    if ins_m:
        out["insurance_amount"] = float(ins_m.group(1).replace(",", ""))

    ins_pct_m = re.search(r"(\d{2,3})\s*%\s*(?:OF\s+(?:THE\s+)?)?(?:INVOICE\s+VALUE|CIF)", text, re.I)
    if ins_pct_m:
        out["insurance_pct"] = float(ins_pct_m.group(1))

    dt_m = re.search(
        r"(?:ON[\s-]BOARD\s+DATE|SHIPPED\s+ON\s+BOARD)[:.\s]+(\d{4}-\d{2}-\d{2}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}|\d{1,2}[/-]\d{1,2}[/-]\d{4}|\d{6})",
        text,
        re.I,
    )
    if dt_m:
        iso = _normalise_date_str(dt_m.group(1))
        if iso:
            out["bl_on_board_date"] = iso
    return out


def extract_mt700_tags(text: str) -> Dict[str, str]:
    """Regex-first extraction for standard SWIFT MT700 tags."""
    out: Dict[str, str] = {}
    if not text:
        return out
    pattern = re.compile(r":(" + "|".join(MT700_TAGS) + r"):(.*?)(?=\n:\d{2}[A-Z]?:|\Z)", re.S)
    for m in pattern.finditer(text):
        out[m.group(1)] = m.group(2).strip()
    return out


def build_46a_required_docs(tag_46a_text: str) -> List[Dict[str, str]]:
    """Convert every line in MT700 46A into a required_document row (nothing dropped)."""
    rows: List[Dict[str, str]] = []
    for idx, line in enumerate((tag_46a_text or "").splitlines(), start=1):
        clean = line.strip(" -*\t")
        if not clean:
            continue
        doc_type = classify_document("", clean)
        rows.append({
            "seq": str(idx),
            "raw_clause": clean,
            "doc_type": doc_type,
            "status": "REQUIRED" if doc_type != "UNKNOWN" else "NEEDS_REVIEW",
        })
    return rows


def build_47a_checklist(tag_47a_text: str) -> List[Dict[str, str]]:
    """Convert every line in MT700 47A into an owned manual checklist item (nothing dropped)."""
    items: List[Dict[str, str]] = []
    for idx, line in enumerate((tag_47a_text or "").splitlines(), start=1):
        clean = line.strip(" -*\t")
        if not clean:
            continue
        items.append({
            "id": f"47A-{idx}",
            "clause": clean,
            "owner": "TREASURY",
            "status": "PENDING_MANUAL_CHECK",
        })
    return items


def extract_and_check_document(
    filename: str,
    text: str,
    *,
    lc_terms: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Single deterministic entry point: sanitize -> classify -> extract fields/MT700 -> DL checks."""
    guard = sanitize_doc_text(text)
    doc_type = classify_document(filename, text)
    tags = extract_mt700_tags(text) if doc_type == "MT700" else {}
    fields = extract_basic_doc_fields(text)
    dl_checks: List[Dict[str, Any]] = []
    if lc_terms:
        dl_checks = check_lc_documents(
            lc_ref_no=str(lc_terms.get("lc_ref_no") or ""),
            lc_amount=float(lc_terms.get("lc_amount") or 0),
            tolerance_pct=float(lc_terms.get("tolerance_pct") or 0),
            invoice_amount=fields.get("invoice_amount"),
            invoice_lc_ref=fields.get("lc_ref_no"),
        )
    return {
        "filename": filename,
        "doc_type": doc_type,
        "injection_detected": guard["injection_detected"],
        "matched_patterns": guard["matched_patterns"],
        "extracted_tags": tags,
        "extracted_fields": fields,
        "dl_checks": dl_checks,
        "required_docs_46a": build_46a_required_docs(tags.get("46A", "")),
        "checklist_47a": build_47a_checklist(tags.get("47A", "")),
        "status": "NEEDS_REVIEW" if (guard["injection_detected"] or doc_type == "UNKNOWN") else "EXTRACTED",
        "human_verify_required": True,
    }


def check_lc_documents(
    *,
    lc_ref_no: str,
    lc_amount: float,
    tolerance_pct: float = 0.0,
    latest_shipment_date: Optional[date] = None,
    expiry_date: Optional[date] = None,
    presentation_days_allowed: int = 21,
    invoice_amount: Optional[float] = None,
    invoice_lc_ref: Optional[str] = None,
    bl_on_board_date: Optional[date] = None,
    presentation_date: Optional[date] = None,
    insurance_amount: Optional[float] = None,
    insurance_min_pct: float = 110.0,
) -> List[Dict[str, Any]]:
    """Deterministic UCP 600 / ISBP checks for LC document presentations (AI never decides)."""
    checks: List[Dict[str, Any]] = []
    max_drawable = lc_amount * (1.0 + tolerance_pct / 100.0)

    if invoice_amount is None:
        checks.append({"rule_id": "DC-01", "status": "NEEDS_REVIEW", "message": "Invoice amount not found."})
    else:
        ok = invoice_amount <= max_drawable + 0.01
        checks.append({
            "rule_id": "DC-01",
            "status": "PASS" if ok else "FAIL",
            "message": f"Invoice {invoice_amount:.2f} vs max drawable {max_drawable:.2f} (LC {lc_amount:.2f} +{tolerance_pct}%).",
        })
    if invoice_lc_ref is None:
        checks.append({"rule_id": "DC-03", "status": "NEEDS_REVIEW", "message": "LC reference number not found on invoice."})
    else:
        ok = invoice_lc_ref.strip().upper() == lc_ref_no.strip().upper()
        checks.append({
            "rule_id": "DC-03",
            "status": "PASS" if ok else "FAIL",
            "message": f"LC reference on invoice '{invoice_lc_ref}' vs MT700 :20: '{lc_ref_no}'.",
        })
    if bl_on_board_date is None or latest_shipment_date is None:
        checks.append({"rule_id": "DL-02", "status": "NEEDS_REVIEW", "message": "B/L on-board date or 44C latest shipment date missing."})
    else:
        ok = bl_on_board_date <= latest_shipment_date
        checks.append({
            "rule_id": "DL-02",
            "status": "PASS" if ok else "FAIL",
            "message": f"B/L on-board {bl_on_board_date} vs latest shipment (44C) {latest_shipment_date}.",
        })
    if bl_on_board_date is None or presentation_date is None:
        checks.append({"rule_id": "DL-06", "status": "NEEDS_REVIEW", "message": "B/L on-board date or presentation date missing."})
    else:
        deadline = bl_on_board_date + timedelta(days=presentation_days_allowed)
        if expiry_date is not None:
            deadline = min(deadline, expiry_date)
        ok = presentation_date <= deadline
        checks.append({
            "rule_id": "DL-06",
            "status": "PASS" if ok else "FAIL",
            "message": f"Presented {presentation_date} vs deadline {deadline} ({presentation_days_allowed}d after B/L / expiry).",
        })
    if insurance_amount is None or invoice_amount is None:
        checks.append({"rule_id": "DC-02", "status": "NEEDS_REVIEW", "message": "Insurance amount or invoice amount missing."})
    else:
        required_ins = invoice_amount * (insurance_min_pct / 100.0)
        ok = insurance_amount + 0.01 >= required_ins
        checks.append({
            "rule_id": "DC-02",
            "status": "PASS" if ok else "FAIL",
            "message": f"Insurance {insurance_amount:.2f} vs required {required_ins:.2f} ({insurance_min_pct}% of invoice).",
        })
    return checks
