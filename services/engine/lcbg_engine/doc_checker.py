"""Phase 4 — Document Intake, SHA-256 Dedupe, 46A Check & Coverage %."""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Set

from lcbg_engine.config_engine import evaluate_config_rules


@dataclass
class DocCheckResult:
    doc_type: str
    status: str  # VERIFIED | DISCREPANT | REJECTED | NEEDS_REVIEW
    coverage_pct: float
    failed_rules: List[str]
    needs_review_rules: List[str]
    sha256: str


def check_document(
    kind: str,
    doc_type: str,
    raw_bytes: bytes,
    extracted_inputs: Dict[str, Any],
    *,
    seen_hashes_other_deals: Optional[Set[str]] = None,
    required_46a_docs: Optional[List[str]] = None,
    received_docs: Optional[List[str]] = None,
    thresholds: Optional[Dict[str, Any]] = None,
    rules: Optional[List[Dict[str, Any]]] = None,
) -> DocCheckResult:
    """Validate uploaded/simulated document deterministically; compute coverage %."""
    digest = hashlib.sha256(raw_bytes).hexdigest()

    # Duplicate SHA-256 on another deal -> REJECTED immediately
    if seen_hashes_other_deals and digest in seen_hashes_other_deals:
        return DocCheckResult(doc_type, "REJECTED", 0.0, ["DUP_SHA256"], [], digest)

    results = evaluate_config_rules(kind, extracted_inputs, thresholds=thresholds, rules=rules)
    applicable = [r for r in results if r.status != "NA"]
    failed = [r.rule_id for r in applicable if r.status == "FAIL"]
    review = [r.rule_id for r in applicable if r.status == "NEEDS_REVIEW"]
    passed = [r.rule_id for r in applicable if r.status == "PASS"]

    # Coverage % = rules cleanly evaluated (PASS or FAIL, not NEEDS_REVIEW) + 46A doc receipt
    rule_cov = (len(passed) + len(failed)) / len(applicable) if applicable else 1.0
    if required_46a_docs:
        rec = set(received_docs or []) | {doc_type}
        doc_cov = len([d for d in required_46a_docs if d in rec]) / len(required_46a_docs)
    else:
        doc_cov = 1.0
    coverage_pct = round(((rule_cov + doc_cov) / 2) * 100, 1)

    if failed:
        status = "DISCREPANT"
    elif review or coverage_pct < 100.0:
        status = "NEEDS_REVIEW"
    else:
        status = "VERIFIED"

    return DocCheckResult(doc_type, status, coverage_pct, failed, review, digest)
