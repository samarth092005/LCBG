"""Phase 7 AI services — AI reads, rules decide, people approve.

All 5 services log every call (provider, model, prompt_version, input_hash, output, latency_ms).
AI NEVER modifies a deal status or sends anything to a bank.
"""

from __future__ import annotations

import hashlib
import json
import time
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from lcbg_engine.agents.providers import LLMProvider, get_provider

PROMPT_VERSION = "v1.0.0"

CRITICAL_DOC_FIELDS = {"bank_ref_no", "amount", "currency", "validity_date", "claim_expiry_date", "beneficiary"}


@dataclass
class AICallRecord:
    service: str
    provider: str
    model: str
    prompt_version: str
    input_hash: str
    output_preview: str
    latency_ms: int
    occurred_at: str
    confidence: Optional[float] = None
    needs_review: bool = False


class TradeVaultAIService:
    """Unified wrapper for the 5 grounded AI services with audit logging."""

    def __init__(self, provider: Optional[LLMProvider] = None, min_confidence: float = 0.90) -> None:
        self.provider = provider or get_provider()
        self.min_confidence = min_confidence
        self.call_log: List[AICallRecord] = []

    def _run(self, service: str, system_prompt: str, user_prompt: str, *, json_mode: bool = False) -> tuple[str, AICallRecord]:
        t0 = time.perf_counter()
        ihash = hashlib.sha256(f"{system_prompt}\n---\n{user_prompt}".encode("utf-8")).hexdigest()[:16]
        text = self.provider.generate(system_prompt, user_prompt, json_mode=json_mode)
        ms = int((time.perf_counter() - t0) * 1000)
        rec = AICallRecord(
            service=service,
            provider=self.provider.name,
            model=self.provider.model,
            prompt_version=PROMPT_VERSION,
            input_hash=ihash,
            output_preview=text[:240],
            latency_ms=ms,
            occurred_at=datetime.now(timezone.utc).isoformat(),
        )
        self.call_log.append(rec)
        return text, rec

    def read_document(self, doc_type: str, raw_text: str) -> Dict[str, Any]:
        """Extract structured fields with confidence; flag critical fields < min_confidence."""
        sys_p = (
            "You are a trade-finance document reader. Extract fields strictly from the text as JSON "
            "with shape: {\"doc_type\": str, \"fields\": {field: {\"value\": any, \"confidence\": 0..1}}}. "
            "Never invent missing values — omit or set null."
        )
        raw, rec = self._run("document_reader", sys_p, f"Document type: {doc_type}\n\n{raw_text}", json_mode=True)
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError:
            parsed = {"doc_type": doc_type, "fields": {}, "parse_error": True}

        fields = parsed.get("fields") or {}
        needs_review: List[str] = []
        for fname, fval in fields.items():
            conf = float(fval.get("confidence", 0)) if isinstance(fval, dict) else 0.0
            if conf < self.min_confidence or (fname in CRITICAL_DOC_FIELDS and conf < self.min_confidence):
                needs_review.append(fname)
        rec.needs_review = bool(needs_review)
        return {"result": parsed, "needs_review": needs_review, "audit": asdict(rec)}

    def explain_blocker(self, blocker: Dict[str, Any], deal_facts: Dict[str, Any]) -> Dict[str, Any]:
        """2-line plain explanation: why stuck, what to do — using stored facts only."""
        sys_p = (
            "Explain this LC/BG blocker in exactly 2 crisp plain-English sentences: "
            "(1) why it is stuck using only the supplied facts, (2) the exact next step and owner. "
            "Never invent dates or amounts."
        )
        text, rec = self._run("blocker_explainer", sys_p, json.dumps({"blocker": blocker, "deal": deal_facts}, default=str))
        return {"explanation": text, "audit": asdict(rec)}

    def write_draft(self, letter_type: str, deal_facts: Dict[str, Any]) -> Dict[str, Any]:
        """Draft bank/seller letter (DRAFT ONLY — never sent)."""
        sys_p = (
            "Draft a concise, formal Indian corporate banking letter based strictly on the provided deal facts. "
            "Leave [to be filled] for any missing value. Never claim the letter has been sent."
        )
        text, rec = self._run("draft_writer", sys_p, f"Letter type: {letter_type}\nFacts: {json.dumps(deal_facts, default=str)}")
        return {"draft": text, "sent": False, "audit": asdict(rec)}

    def ask_tradevault(self, question: str, facts: Dict[str, Any]) -> Dict[str, Any]:
        """CFO Q&A strictly grounded in database facts; says 'Not in data' otherwise."""
        sys_p = (
            "You are Ask TradeVault, a CFO treasury assistant. Answer strictly from the JSON facts provided. "
            "Cite exact bank refs, deal numbers, and INR figures in crore/lakh. "
            "If the answer is not present in the facts, say exactly: 'Not in data.'"
        )
        text, rec = self._run("ask_tradevault", sys_p, f"Facts:\n{json.dumps(facts, default=str)}\n\nQuestion: {question}")
        return {"question": question, "answer": text, "audit": asdict(rec)}

    def month_end_narrative(self, recon_summary: Dict[str, Any]) -> Dict[str, Any]:
        """Executive month-end reconciliation narrative (numbers from queries; AI writes words only)."""
        sys_p = (
            "Write a concise 4-bullet executive month-end reconciliation summary using ONLY the exact numbers provided. "
            "Highlight open breaks, banks needing follow-up, and whether period sign-off is blocked."
        )
        text, rec = self._run("month_end_narrative", sys_p, json.dumps(recon_summary, default=str))
        return {"narrative": text, "audit": asdict(rec)}
