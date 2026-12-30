"""Tests for Phase 1 additions: dual-mode SAP adapter and optional email/folder intake."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from lcbg_engine.connectors.adapter import (
    ExcelFallbackAdapter,
    PublicCloudAdapter,
    SapAdapterError,
    get_sap_adapter,
    resolve_edition,
)
from lcbg_engine.intake import IntakeConfigError, load_intake_settings, run_email_intake


class TestDualModeSapAdapter(unittest.TestCase):
    def test_resolve_edition_default_and_invalid(self) -> None:
        self.assertEqual(resolve_edition(env={}), "onprem_s21")
        self.assertEqual(resolve_edition("public_cloud", env={}), "public_cloud")
        self.assertEqual(resolve_edition("excel_fallback", env={}), "excel_fallback")
        with self.assertRaises(SapAdapterError):
            resolve_edition("unknown_edition", env={})

    def test_public_cloud_dry_run_flags_placeholders(self) -> None:
        adapter = get_sap_adapter("public_cloud", env={})
        self.assertIsInstance(adapter, PublicCloudAdapter)
        status = adapter.status()
        self.assertEqual(status["edition"], "public_cloud")
        self.assertFalse(status["enabled"])
        self.assertFalse(status["configured"])
        self.assertTrue(len(status["settings"]["unconfirmed_placeholders"]) > 0)

        plan = adapter.pull("./data/inbox/public_cloud", dry_run=True)
        self.assertTrue(plan["dry_run"])
        self.assertTrue(plan["read_only"])
        self.assertTrue(all(r["method"] == "GET" for r in plan["planned_requests"]))

    def test_public_cloud_blocks_live_when_disabled(self) -> None:
        adapter = PublicCloudAdapter(env={"SAP_PUBLIC_CLOUD_ENABLED": "false"})
        with self.assertRaises(SapAdapterError):
            adapter.pull("./data/inbox/public_cloud", dry_run=False)

    def test_public_cloud_blocks_live_with_unconfirmed_placeholders(self) -> None:
        adapter = PublicCloudAdapter(
            env={
                "SAP_PUBLIC_CLOUD_ENABLED": "true",
                "SAP_PUBLIC_CLOUD_READ_ONLY_ACK": "true",
                "SAP_PUBLIC_CLOUD_BASE_URL": "https://example.invalid",
                "SAP_PUBLIC_CLOUD_USER": "COMM_USER",
                "SAP_PUBLIC_CLOUD_PASSWORD": "secret",
            }
        )
        with self.assertRaises(SapAdapterError) as ctx:
            adapter.pull("./data/inbox/public_cloud", dry_run=False)
        self.assertIn("CONFIRM_WITH_CLIENT", str(ctx.exception))

    def test_excel_fallback_lists_csv_and_xlsx(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            (d / "deals.csv").write_text("a,b\n1,2\n", encoding="utf-8")
            (d / "stmt.xlsx").write_bytes(b"fake-xlsx")
            (d / "ignore.txt").write_text("no", encoding="utf-8")
            adapter = get_sap_adapter("excel_fallback", inbox_dir=d)
            self.assertIsInstance(adapter, ExcelFallbackAdapter)
            res = adapter.pull(d)
            self.assertEqual(res["file_count"], 2)
            self.assertEqual(res["files"], ["deals.csv", "stmt.xlsx"])


class TestEmailIntake(unittest.TestCase):
    def test_disabled_blocks_non_dry_run(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            st = load_intake_settings(inbox_dir=tmp, queue_dir=tmp, env={"EMAIL_INGEST_ENABLED": "false"})
            with self.assertRaises(IntakeConfigError):
                run_email_intake(st, dry_run=False)

    def test_folder_intake_queues_dedupes_and_rejects(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            inbox = root / "inbox"
            queue = root / "queue"
            inbox.mkdir()
            (inbox / "bank_advice.pdf").write_bytes(b"%PDF-1.4 sample advice")
            (inbox / "empty.pdf").write_bytes(b"")
            (inbox / "malware.exe").write_bytes(b"MZ")

            st = load_intake_settings(
                inbox_dir=inbox,
                queue_dir=queue,
                provider="folder",
                env={"EMAIL_INGEST_ENABLED": "true"},
            )
            first = run_email_intake(st, dry_run=False)
            self.assertEqual(len(first["queued"]), 1)
            self.assertEqual(first["queued"][0]["status"], "NEEDS_HUMAN_REVIEW")
            self.assertFalse(first["queued"][0]["auto_committed"])
            self.assertEqual(len(first["duplicates"]), 0)
            self.assertEqual(len(first["rejected"]), 2)

            # Re-running detects SHA-256 duplicate and does not queue again
            second = run_email_intake(st, dry_run=False)
            self.assertEqual(len(second["queued"]), 0)
            self.assertEqual(len(second["duplicates"]), 1)

            saved = json.loads((queue / "review_queue.json").read_text(encoding="utf-8"))
            self.assertEqual(len(saved), 1)

    def test_imap_stub_safe_dry_run_and_block(self) -> None:
        st = load_intake_settings(provider="imap", env={"EMAIL_INGEST_ENABLED": "true"})
        dry = run_email_intake(st, dry_run=True)
        self.assertTrue(dry["dry_run"])
        self.assertEqual(dry["queued"], [])
        with self.assertRaises(IntakeConfigError):
            run_email_intake(st, dry_run=False)


if __name__ == "__main__":
    unittest.main()
