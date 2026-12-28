"""P6 — LC document classification, MT700 tag extraction, 46A/47A checklists & prompt-injection guard."""

from __future__ import annotations

import re
from typing import Any, Dict, List

MT700_TAGS = [
    "31C", "31D", "32B", "39A", "41A", "42C", "43P", "43T",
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


def classify_document(filename: str, text: str = "") -> str:
    """Deterministic document classifier before any AI fallback."""
    blob = f"{filename} {text[:400]}".upper().replace("_", " ").replace("-", " ")
    if ":20:" in blob or "MT700" in blob or "46A:" in blob:
        return "MT700"
    if "COMMERCIAL INVOICE" in blob or "INVOICE" in blob:
        return "COMMERCIAL_INVOICE"
    if "BILL OF LADING" in blob or "ON BOARD" in blob or "B/L" in blob:
        return "BILL_OF_LADING"
    if "PACKING LIST" in blob:
        return "PACKING_LIST"
    if "INSURANCE" in blob or "POLICY" in blob:
        return "INSURANCE_CERT"
    if "ORIGIN" in blob:
        return "CERT_OF_ORIGIN"
    if "BILL OF ENTRY" in blob or "BOE" in blob:
        return "BILL_OF_ENTRY"
    if "CANCEL" in blob:
        return "CANCELLATION_ADVICE"
    if "RELEASE" in blob:
        return "RELEASE_LETTER"
    return "UNKNOWN"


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


def extract_and_check_document(filename: str, text: str) -> Dict[str, Any]:
    """Single deterministic entry point: sanitize -> classify -> MT700 regex -> 46A/47A lists."""
    guard = sanitize_doc_text(text)
    doc_type = classify_document(filename, text)
    tags = extract_mt700_tags(text) if doc_type == "MT700" else {}
    return {
        "filename": filename,
        "doc_type": doc_type,
        "injection_detected": guard["injection_detected"],
        "matched_patterns": guard["matched_patterns"],
        "extracted_tags": tags,
        "required_docs_46a": build_46a_required_docs(tags.get("46A", "")),
        "checklist_47a": build_47a_checklist(tags.get("47A", "")),
        "status": "NEEDS_REVIEW" if (guard["injection_detected"] or doc_type == "UNKNOWN") else "EXTRACTED",
        "human_verify_required": True,
    }
