"""AI provider interface: StubProvider (deterministic default) & GeminiProvider (live Google Gemini API)."""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from abc import ABC, abstractmethod
from typing import Any, Dict, Optional


class LLMProvider(ABC):
    name: str
    model: str

    @abstractmethod
    def generate(self, system_prompt: str, user_prompt: str, *, json_mode: bool = False) -> str:
        """Return text completion from the model."""


class StubProvider(LLMProvider):
    """Deterministic offline provider for tests, CI, and simulator default."""

    name = "stub"
    model = "stub-deterministic-v1"

    def generate(self, system_prompt: str, user_prompt: str, *, json_mode: bool = False) -> str:
        if json_mode:
            return json.dumps({
                "doc_type": "BG_SCAN",
                "fields": {
                    "bank_ref_no": {"value": "HDFC-BG-2026-0789", "confidence": 0.98, "critical": True},
                    "amount": {"value": 50000000, "currency": "INR", "confidence": 0.99, "critical": True},
                    "validity_date": {"value": "2028-01-14", "confidence": 0.94, "critical": True},
                    "claim_expiry_date": {"value": "2028-04-14", "confidence": 0.88, "critical": True},
                },
                "needs_review": ["claim_expiry_date"],
            })
        return (
            "Stub mode response (LLM_PROVIDER=stub). "
            "Based on stored facts, review the cited deals and confirm with Treasury before taking action."
        )


class GeminiProvider(LLMProvider):
    """Live Google Gemini API provider using stdlib urllib (zero extra packages)."""

    name = "gemini"

    def __init__(self, api_key: Optional[str] = None, model: Optional[str] = None) -> None:
        self.api_key = api_key or os.getenv("GEMINI_API_KEY") or os.getenv("LLM_API_KEY") or ""
        self.model = model or os.getenv("GEMINI_MODEL") or "gemini-2.5-flash"
        if not self.api_key:
            raise ValueError("GEMINI_API_KEY / LLM_API_KEY is not set.")

    def generate(self, system_prompt: str, user_prompt: str, *, json_mode: bool = False) -> str:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{self.model}:generateContent"
        gen_cfg: Dict[str, Any] = {"temperature": 0.15}
        if json_mode:
            gen_cfg["responseMimeType"] = "application/json"

        payload: Dict[str, Any] = {
            "systemInstruction": {"parts": [{"text": system_prompt}]},
            "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
            "generationConfig": gen_cfg,
        }
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "x-goog-api-key": self.api_key,
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=25) as resp:
                data = json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", errors="replace")[:280]
            raise RuntimeError(f"Gemini API HTTP {e.code}: {detail}") from e

        candidates = data.get("candidates") or []
        if not candidates:
            return ""
        parts = candidates[0].get("content", {}).get("parts") or []
        return "".join(p.get("text", "") for p in parts).strip()


def get_provider(provider_name: Optional[str] = None) -> LLMProvider:
    name = (provider_name or os.getenv("LLM_PROVIDER") or "stub").lower().strip()
    if name == "gemini":
        key = os.getenv("GEMINI_API_KEY") or os.getenv("LLM_API_KEY")
        if key:
            return GeminiProvider(api_key=key)
    return StubProvider()
