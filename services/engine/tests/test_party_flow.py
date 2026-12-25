"""Unit tests for the 3-party swimlane flow engine (LC_BG_PARTY_FLOW_SPEC.md §9 & v6 D1)."""

from __future__ import annotations

import tempfile
import unittest
from datetime import date
from decimal import Decimal
from pathlib import Path

from lcbg_engine.derive.party_flow import derive_party_flow, verify_document_fields
from lcbg_engine.dummy.generator import write_dummy_bundle
from lcbg_engine.pipeline import derive_single_instrument, run_pipeline


class TestPartyFlowSpec(unittest.TestCase):
    def test_pipeline_has_no_alert_triggers_reference(self) -> None:
        """Spec §9.11 / v6 D1: production pipeline must never read alert_triggers."""
        pipeline_src = (Path(__file__).resolve().parents[1] / "lcbg_engine" / "pipeline.py").read_text(encoding="utf-8")
        self.assertNotIn("alert_triggers", pipeline_src)

    def test_document_verification_rejects_mismatches(self) -> None:
        inst = {
            "bank_ref_no": "HDFC-BG-2027-0101",
            "currency": "INR",
            "amount": Decimal("1000000"),
            "tolerance_pct": Decimal("0.05"),
            "counterparty_name": "Maharashtra State Electricity Board",
        }
        # Spec §9.1: wrong beneficiary name -> REJECTED
        st, reason = verify_document_fields({"party_name": "Fake Vendor Pvt Ltd"}, inst)
        self.assertEqual(st, "REJECTED")
        self.assertIn("Party name mismatch", reason or "")

        # Spec §9.9: wrong bank ref -> REJECTED
        st, reason = verify_document_fields({"bank_ref_no": "ICICI-BG-9999"}, inst)
        self.assertEqual(st, "REJECTED")
        self.assertIn("Bank reference mismatch", reason or "")

        # Amount over tolerance -> REJECTED
        st, reason = verify_document_fields({"amount": "1200000"}, inst)
        self.assertEqual(st, "REJECTED")
        self.assertIn("exceeds available", reason or "")

        # Duplicate SHA-256 -> REJECTED
        st, reason = verify_document_fields({}, inst, duplicate_sha=True)
        self.assertEqual(st, "REJECTED")
        self.assertIn("Duplicate", reason or "")

        # Valid document -> VERIFIED
        st, reason = verify_document_fields(
            {"bank_ref_no": "HDFC-BG-2027-0101", "currency": "INR", "amount": "1000000", "party_name": "Maharashtra State Electricity Board"},
            inst,
        )
        self.assertEqual(st, "VERIFIED")
        self.assertIsNone(reason)

    def test_margin_without_bank_debit_leaves_pb4_unknown(self) -> None:
        """Spec §9.5: FI posting without bank debit -> PB-4 UNKNOWN."""
        as_of = date(2027, 3, 24)
        inst = {
            "kind": "IMPORT_LC",
            "direction": "ISSUED",
            "amount_inr": Decimal("20000000"),
            "required_margin_inr": Decimal("2000000"),
            "start_date": date(2027, 3, 1),
            "end_date": date(2027, 6, 30),
            "bank_ref_no": "HDFC-LC-2027-0010",
            "created_by": "TRY01",
            "checked_by": "TRY02",
            "counterparty_id": 1,
            "counterparty_name": "Global Resin Corp",
            "has_margin_posting": True,
            "has_margin_debit": False,
        }
        pf = derive_party_flow(inst, docs=[], as_of=as_of)
        pb4 = next(c for c in pf["party_checks"] if c["code"] == "PB-4")
        self.assertEqual(pb4["status"], "UNKNOWN")

    def test_expired_sanction_blocks_until_treasury_head_override(self) -> None:
        """Spec §9.8: expired sanction on issue date -> IL-06 BLOCKED until override."""
        as_of = date(2027, 3, 24)
        inst = {
            "kind": "IMPORT_LC",
            "direction": "ISSUED",
            "amount_inr": Decimal("10000000"),
            "start_date": date(2027, 3, 10),
            "end_date": date(2027, 6, 30),
            "bank_ref_no": "KOTAK-LC-0001",
            "counterparty_id": 1,
            "counterparty_name": "Supplier X",
        }
        pf = derive_party_flow(inst, docs=[], as_of=as_of, sanction_valid_to=date(2027, 2, 28))
        il06 = next(s for s in pf["steps"] if s["step_id"] == "IL-06")
        self.assertEqual(il06["state"], "BLOCKED")

        # Apply override -> PB-1 PASS, step no longer BLOCKED
        pf2 = derive_party_flow(
            inst,
            docs=[],
            as_of=as_of,
            sanction_valid_to=date(2027, 2, 28),
            overrides={"PB-1": ("treasury.head@astral.local", "Renewal approved in board meeting")},
        )
        il06_after = next(s for s in pf2["steps"] if s["step_id"] == "IL-06")
        self.assertNotEqual(il06_after["state"], "BLOCKED")

    def test_single_instrument_derive_returns_party_flow(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            inbox = Path(tmp) / "sap"
            db_path = Path(tmp) / "test.db"
            db_url = f"sqlite:///{db_path.as_posix()}"
            as_of = date(2027, 3, 24)

            write_dummy_bundle(inbox, as_of=as_of, seed=42)
            run_pipeline(as_of=as_of, source_mode="excel", inbox_dir=inbox, database_url=db_url)
            res = derive_single_instrument(instrument_id=1, as_of=as_of, database_url=db_url)
            self.assertTrue(res["ok"])
            self.assertGreaterEqual(len(res["steps"]), 6)


if __name__ == "__main__":
    unittest.main()
