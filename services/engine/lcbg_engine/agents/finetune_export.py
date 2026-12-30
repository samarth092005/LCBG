"""Export human-verified OCR review records to Hugging Face LoRA / TRL JSONL format.

Only records with `review_status == 'VERIFIED'` and an explicit `verified_by` are exported
(never raw unreviewed LLM outputs). Ready for future Qwen2.5-VL / Llama-3.1 fine-tuning
once 1,000+ reviewed documents accumulate.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, Iterable, List

SYSTEM_PROMPT = (
    "You are a trade-finance OCR extractor for SAP TRM LC/BG documents. "
    "Extract bank_ref_no, party_name, currency, amount, issue_date, expiry_date, "
    "claim_expiry_date, and boe_no strictly as JSON."
)


def build_finetune_records(reviewed_docs: Iterable[Dict[str, Any]]) -> List[Dict[str, Any]]:
    records: List[Dict[str, Any]] = []
    for doc in reviewed_docs:
        if str(doc.get("review_status") or "").upper() != "VERIFIED":
            continue
        if not doc.get("verified_by"):
            continue
        raw_text = str(doc.get("extracted_text") or "").strip()
        gold_fields = doc.get("corrected_fields") or doc.get("fields")
        if not raw_text or not isinstance(gold_fields, dict) or not gold_fields:
            continue
        records.append(
            {
                "messages": [
                    {"role": "system", "content": SYSTEM_PROMPT},
                    {"role": "user", "content": f"Document ({doc.get('doc_type', 'UNKNOWN')}):\n{raw_text}"},
                    {"role": "assistant", "content": json.dumps(gold_fields, ensure_ascii=False, sort_keys=True)},
                ]
            }
        )
    return records


def export_finetune_jsonl(reviewed_docs: Iterable[Dict[str, Any]], out_path: str | Path) -> Dict[str, Any]:
    records = build_finetune_records(reviewed_docs)
    path = Path(out_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as fh:
        for rec in records:
            fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
    return {"exported": len(records), "path": str(path)}


def compute_extraction_accuracy(reviewed_docs: Iterable[Dict[str, Any]], *, lora_target: int = 1000) -> Dict[str, Any]:
    """Compare raw extracted fields against human-verified ``corrected_fields``."""
    per_field: Dict[str, Dict[str, int]] = {}
    verified_count = 0
    exact_docs = 0

    for doc in reviewed_docs:
        if str(doc.get("review_status") or "").upper() != "VERIFIED" or not doc.get("verified_by"):
            continue
        raw_fields = doc.get("extracted_fields") or doc.get("fields") or {}
        gold_fields = doc.get("corrected_fields") or {}
        if not isinstance(gold_fields, dict) or not gold_fields:
            continue
        verified_count += 1
        doc_exact = True
        for key, gold_val in gold_fields.items():
            stats = per_field.setdefault(str(key), {"matched": 0, "total": 0})
            stats["total"] += 1
            raw_val = raw_fields.get(key)
            is_match = str(raw_val or "").strip().lower() == str(gold_val or "").strip().lower()
            if is_match:
                stats["matched"] += 1
            else:
                doc_exact = False
        if doc_exact:
            exact_docs += 1

    field_accuracy_pct = {
        k: round((v["matched"] / v["total"]) * 100.0, 2) if v["total"] > 0 else 0.0
        for k, v in sorted(per_field.items())
    }
    return {
        "verified_docs": verified_count,
        "exact_match_docs": exact_docs,
        "straight_through_pct": round((exact_docs / verified_count) * 100.0, 2) if verified_count > 0 else 0.0,
        "field_accuracy_pct": field_accuracy_pct,
        "lora_target_docs": lora_target,
        "lora_readiness_pct": round(min(100.0, (verified_count / lora_target) * 100.0), 2) if lora_target > 0 else 0.0,
    }
