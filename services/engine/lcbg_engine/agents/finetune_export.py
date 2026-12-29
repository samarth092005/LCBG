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
