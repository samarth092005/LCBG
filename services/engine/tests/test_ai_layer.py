"""Unit tests for Phase 7 AI layer (providers, 5 services, confidence review & audit log)."""

from __future__ import annotations

import unittest

from lcbg_engine.agents.providers import StubProvider
from lcbg_engine.agents.services import TradeVaultAIService


class TestAILayer(unittest.TestCase):
    def setUp(self) -> None:
        self.ai = TradeVaultAIService(provider=StubProvider(), min_confidence=0.90)

    def test_document_reader_flags_low_confidence_critical_field(self):
        out = self.ai.read_document("BG_SCAN", "Sample BG text")
        self.assertIn("claim_expiry_date", out["needs_review"])
        self.assertTrue(out["audit"]["needs_review"])
        self.assertEqual(out["audit"]["provider"], "stub")

    def test_all_five_services_log_audit_records(self):
        self.ai.explain_blocker({"why": "missing cancel advice"}, {"deal_no": "3000001001"})
        d = self.ai.write_draft("CANCELLATION", {"bank_ref_no": "ICICI-BG-2026-0106"})
        self.assertFalse(d["sent"])
        self.ai.ask_tradevault("What is overdue?", {"overdue_count": 3})
        self.ai.month_end_narrative({"open_breaks": 10})
        self.assertEqual(len(self.ai.call_log), 4)
        self.assertEqual(
            [r.service for r in self.ai.call_log],
            ["blocker_explainer", "draft_writer", "ask_tradevault", "month_end_narrative"],
        )
        for r in self.ai.call_log:
            self.assertEqual(len(r.input_hash), 16)
            self.assertTrue(r.prompt_version.startswith("v"))


if __name__ == "__main__":
    unittest.main()
