"""Tests for OCR confidence policy, DLQ lifecycle, and dry-run retention checker."""

from __future__ import annotations

import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from lcbg_engine.agents.ocr_policy import evaluate_ocr_review, load_ocr_policy
from lcbg_engine.ops import check_retention, list_dlq, mark_dlq_resolved, record_job_failure, retry_dlq_job


class TestOcrPolicy(unittest.TestCase):
    def test_loads_thresholds_yaml(self) -> None:
        policy = load_ocr_policy()
        self.assertAlmostEqual(policy["high_min"], 0.92)
        self.assertAlmostEqual(policy["medium_min"], 0.75)
        self.assertFalse(policy["auto_pass_enabled"])
        self.assertIn("claim_expiry_date", policy["critical_fields"])

    def test_flags_low_confidence_and_missing_critical_fields(self) -> None:
        fields = {
            "bank_ref_no": "BG-1",
            "beneficiary_name": "Acme Ltd",
            "amount": "500000",
            "currency": "INR",
            "expiry_date": "2027-09-30",
        }
        confs = {
            "bank_ref_no": 0.95,
            "beneficiary_name": 0.95,
            "amount": 0.91,  # just below 0.92
            "currency": 0.99,
            "expiry_date": 0.94,
        }
        res = evaluate_ocr_review(fields, confs)
        self.assertTrue(res["needs_human_review"])
        self.assertIn("missing_critical:claim_expiry_date", res["reasons"])
        self.assertTrue(any(r.startswith("low_confidence:amount:") for r in res["reasons"]))

    def test_injection_forces_review_even_with_auto_pass(self) -> None:
        policy = {
            "high_min": 0.90,
            "medium_min": 0.70,
            "auto_pass_enabled": True,
            "critical_fields": ["amount"],
        }
        res = evaluate_ocr_review({"amount": 100}, {"amount": 0.99}, policy=policy, injection_risk="HIGH")
        self.assertTrue(res["needs_human_review"])
        self.assertIn("prompt_injection_flagged", res["reasons"])


class TestOpsDlqAndRetention(unittest.TestCase):
    def test_dlq_lifecycle(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            dlq_file = Path(tmp) / "dlq.json"
            e1 = record_job_failure("email-intake", "advice.pdf", "OCR timeout", max_attempts=2, dlq_path=dlq_file)
            self.assertEqual(e1["status"], "RETRYING")
            self.assertEqual(e1["attempt_count"], 1)

            e2 = record_job_failure("email-intake", "advice.pdf", "OCR timeout", max_attempts=2, dlq_path=dlq_file)
            self.assertEqual(e2["status"], "DEAD_LETTER")
            self.assertEqual(len(list_dlq(status="DEAD_LETTER", dlq_path=dlq_file)), 1)

            retried = retry_dlq_job(e2["job_id"], dlq_path=dlq_file)
            self.assertIsNotNone(retried)
            self.assertEqual(retried["status"], "RETRYING")

            resolved = mark_dlq_resolved(e2["job_id"], dlq_path=dlq_file)
            self.assertIsNotNone(resolved)
            self.assertEqual(resolved["status"], "RESOLVED")

    def test_retention_check_dry_run_only(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            qdir = Path(tmp)
            old_ts = (datetime.now(timezone.utc) - timedelta(days=120)).isoformat()
            new_ts = datetime.now(timezone.utc).isoformat()
            (qdir / "review_queue.json").write_text(
                json.dumps([{"item_id": "old-1", "ingested_at": old_ts}, {"item_id": "new-1", "ingested_at": new_ts}]),
                encoding="utf-8",
            )
            (qdir / "dlq.json").write_text(
                json.dumps([{"job_id": "dlq-old", "status": "RESOLVED", "resolved_at": old_ts}]),
                encoding="utf-8",
            )
            report = check_retention(queue_dir=qdir)
            self.assertTrue(report["dry_run"])
            self.assertEqual(report["candidates"]["email_intake_queue"], ["old-1"])
            self.assertEqual(report["candidates"]["dlq_resolved"], ["dlq-old"])
            # Ensure nothing was deleted
            self.assertTrue((qdir / "review_queue.json").exists())


if __name__ == "__main__":
    unittest.main()
