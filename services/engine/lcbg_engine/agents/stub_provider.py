"""Stub LLM provider for Phase 3 dev/testing (used when LLM_PROVIDER=stub)."""

from __future__ import annotations

from typing import Any, Dict


def stub_extract_bg_scan(file_name: str, bank_ref_no: str = "HDFC-BG-2026-0789") -> Dict[str, Any]:
    return {
        "doc_type": "BG_SCAN",
        "source_file": file_name,
        "fields": {
            "bank_ref_no": {"value": bank_ref_no, "confidence": 0.98},
            "issuing_bank": {"value": "HDFC Bank Ltd", "confidence": 0.99},
            "beneficiary": {"value": "Public Works Department, Division 4", "confidence": 0.95},
            "amount": {"value": 50000000, "currency": "INR", "confidence": 0.99},
            "issue_date": {"value": "2026-01-15", "confidence": 0.96},
            "validity_date": {"value": "2028-01-14", "confidence": 0.93},
            "claim_expiry_date": {"value": "2028-04-14", "confidence": 0.88},  # < 0.90 -> human review
            "first_demand": {"value": True, "confidence": 0.91},
        },
        "mismatches": [{"field": "claim_expiry_date", "sap": None, "document": "2028-04-14"}],
    }


def stub_cfo_answer(question: str) -> Dict[str, Any]:
    return {
        "question": question,
        "answer": "Stub mode active: live LLM is disabled. Review the Limits and Dashboard screens for live headroom and overdue exposure figures.",
        "citations": [{"entity": "limit_snapshot", "id": "latest"}],
    }
