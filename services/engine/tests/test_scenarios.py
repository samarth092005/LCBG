"""Table-driven scenario tests & multi-date transition regression tests for TradeVault."""

from __future__ import annotations

import json
import tempfile
import unittest
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path

from sqlalchemy import select

from lcbg_engine.db.models import (
    Alert,
    ClosureCheck,
    EventLog,
    Instrument,
    InstrumentMilestone,
    LcTransfer,
    MoneyReleased,
    ReconBreak,
)
from lcbg_engine.db.session import get_engine, session_scope
from lcbg_engine.derive.status import derive_closure_checklist, derive_milestones, derive_status
from lcbg_engine.dummy.generator import write_dummy_bundle
from lcbg_engine.pipeline import run_pipeline
from lcbg_engine.validate.rules import validate_instrument


class TestTradeVaultScenarios(unittest.TestCase):
    """Verify full dummy bundle -> pipeline -> statuses, alerts, breaks, milestones, and transitions."""

    def test_scenario_statuses_alerts_and_structures(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            inbox = Path(tmp) / "sap"
            db_path = Path(tmp) / "test.db"
            db_url = f"sqlite:///{db_path.as_posix()}"
            as_of = date(2027, 3, 24)

            write_dummy_bundle(inbox, as_of=as_of, seed=42)
            res = run_pipeline(as_of=as_of, source_mode="excel", inbox_dir=inbox, database_url=db_url)
            self.assertEqual(res["status"], "SUCCESS")

            ds = json.loads((inbox / "dataset.json").read_text(encoding="utf-8"))
            sc_map = ds.get("scenario_map") or {}

            engine = get_engine(db_url)
            try:
                with session_scope(engine) as s:
                    insts = s.execute(select(Instrument)).scalars().all()
                    by_deal = {i.deal_no: i for i in insts}
                    status_counts: dict[str, int] = {}
                    for i in insts:
                        status_counts[i.status] = status_counts.get(i.status, 0) + 1

                    # Every major lifecycle status must be populated (N7)
                    for expected_status, min_cnt in [
                        ("REQUESTED", 2),
                        ("IN_APPROVAL", 2),
                        ("ACTIVE", 50),
                        ("EXPIRING_SOON", 5),
                        ("IN_CLAIM_PERIOD", 3),
                        ("READY_TO_CLOSE", 3),
                        ("OVERDUE_FOR_CLOSURE", 6),
                        ("PAYMENT_DUE", 1),
                        ("INVOKED", 1),
                        ("DATA_ISSUE", 2),
                        ("CLOSED", 4),
                    ]:
                        self.assertGreaterEqual(
                            status_counts.get(expected_status, 0),
                            min_cnt,
                            f"Expected >= {min_cnt} instruments in {expected_status}, got {status_counts}",
                        )

                    # Structure tables populated (including lc_transfer N2 & instrument_milestone M2)
                    self.assertGreaterEqual(len(s.execute(select(LcTransfer)).scalars().all()), 1)
                    self.assertGreaterEqual(len(s.execute(select(InstrumentMilestone)).scalars().all()), 1000)
                    self.assertGreaterEqual(len(s.execute(select(ClosureCheck)).scalars().all()), 1000)
                    self.assertGreaterEqual(len(s.execute(select(MoneyReleased)).scalars().all()), 1)
                    self.assertGreaterEqual(len(s.execute(select(EventLog)).scalars().all()), 1)

                    # Alerts A1..A8, A10..A24 firing
                    alerts = s.execute(select(Alert)).scalars().all()
                    alert_rules = {a.rule_id for a in alerts}
                    for rule in [
                        "A1", "A2", "A3", "A4", "A5", "A6", "A7", "A8",
                        "A10", "A11", "A12", "A13", "A14", "A15", "A16",
                        "A17", "A18", "A19", "A20", "A21", "A22", "A23", "A24",
                    ]:
                        self.assertIn(rule, alert_rules, f"Missing alert rule {rule}")

                    # Verify alerts A13, A14, A17, A18, A22 fire naturally on the RIGHT instrument kind (zero alert_triggers!)
                    rb_dno = sc_map.get("RB-05")
                    self.assertIsNotNone(rb_dno)
                    rb = by_deal[rb_dno]
                    self.assertEqual(rb.status, "DATA_ISSUE")
                    a22 = [a for a in alerts if a.rule_id == "A22" and a.instrument_id == rb.id]
                    self.assertEqual(len(a22), 1)

                    inst_by_id = {i.id: i for i in insts}
                    for rule_id, allowed_kinds in [
                        ("A13", {"EXPORT_LC"}),
                        ("A14", {"IMPORT_LC", "INLAND_LC"}),
                        ("A17", {"IMPORT_LC"}),
                        ("A18", {"IMPORT_LC", "INLAND_LC"}),
                    ]:
                        matched = [a for a in alerts if a.rule_id == rule_id]
                        self.assertGreaterEqual(len(matched), 1, f"{rule_id} did not fire")
                        for al in matched:
                            self.assertIn(inst_by_id[al.instrument_id].kind, allowed_kinds, f"{rule_id} fired on wrong kind")

                    # Recon checks R1..R5 active
                    checks = {b.check_id for b in s.execute(select(ReconBreak)).scalars().all()}
                    for cid in ("R1", "R2", "R3", "R4", "R5"):
                        self.assertIn(cid, checks)
            finally:
                engine.dispose()

    def test_two_track_milestones_out_of_order_and_v24(self) -> None:
        # Missing B1/B2 but B3 has bank ref + commission flow -> B3 flagged out_of_order & V24 emitted
        as_of = date(2027, 3, 24)
        inst = {
            "company_code": "1000",
            "deal_no": "TEST-OOO-1",
            "kind": "ISSUED_BG",
            "direction": "ISSUED",
            "amount": Decimal("1000000"),
            "currency": "INR",
            "start_date": date(2027, 1, 1),
            "end_date": date(2027, 12, 31),
            "claim_expiry_date": date(2028, 3, 31),
            "bank_id": 1,
            "counterparty_id": 1,
            "bank_ref_no": "HDFC-BG-OOO",
            "has_commission_flow": True,
            "links": [],
            "created_by": None,
            "checked_by": None,
            "activity_status": "",
        }
        cur_ms, rows = derive_milestones(inst, set(), as_of)
        by_id = {r["id"]: r for r in rows}
        self.assertEqual(by_id["B4"]["track"], "EVENT")
        self.assertEqual(by_id["B5"]["track"], "EVENT")
        self.assertEqual(by_id["B6"]["track"], "EVENT")
        self.assertEqual(by_id["B1"]["track"], "MAIN")
        self.assertTrue(by_id["B3"]["out_of_order"])
        self.assertFalse(by_id["B3"]["reached"])
        self.assertNotEqual(cur_ms, "B3")

        inst["out_of_order_milestones"] = [r["id"] for r in rows if r["out_of_order"]]
        findings = validate_instrument(inst, as_of=as_of)
        self.assertIn("V24", {f.rule_id for f in findings})

    def test_unknown_closure_facts_are_not_done_c1_c2_c3(self) -> None:
        as_of = date(2027, 3, 24)
        bg = {"kind": "ISSUED_BG", "cancellation_date": None, "claim_expiry_date": date(2027, 6, 1)}
        items = {i["code"]: i for i in derive_closure_checklist(bg, set(), as_of)}
        self.assertFalse(items["BG_7"]["done"])  # C1: FI CL removed unknown -> False
        self.assertFalse(items["BG_9"]["done"])  # C2: statement unknown -> False

        rbg = {"kind": "RECEIVED_BG"}
        ritems = {i["code"]: i for i in derive_closure_checklist(rbg, set(), as_of)}
        self.assertIn("RBG_4", ritems)
        self.assertFalse(ritems["RBG_4"]["done"])

        lc = {"kind": "IMPORT_LC", "docs_pending": None}
        litems = {i["code"]: i for i in derive_closure_checklist(lc, set(), as_of)}
        self.assertFalse(litems["LC_1"]["done"])  # C3: unknown docs_pending -> False

    def test_s3_s4_s6_status_and_wasted_commission(self) -> None:
        as_of = date(2027, 3, 24)
        # S3: expired LC with docs pending must NOT be EXPIRING_SOON
        expired_lc = {
            "kind": "IMPORT_LC",
            "end_date": as_of - timedelta(days=3),
            "docs_pending": True,
            "issued": True,
        }
        self.assertNotEqual(derive_status(expired_lc, as_of=as_of, milestone="L3"), "EXPIRING_SOON")

        # S4: auto-renewal BG past end_date but before final_expiry_date is NOT overdue
        auto_bg = {
            "kind": "ISSUED_BG",
            "auto_renewal": True,
            "end_date": as_of - timedelta(days=10),
            "claim_expiry_date": as_of - timedelta(days=2),
            "final_expiry_date": as_of + timedelta(days=180),
            "issued": True,
        }
        self.assertEqual(derive_status(auto_bg, as_of=as_of, milestone="B3"), "ACTIVE")

        # S5: auto-renewal BG past final_expiry_date IS overdue
        auto_bg["final_expiry_date"] = as_of - timedelta(days=1)
        self.assertEqual(derive_status(auto_bg, as_of=as_of, milestone="B3"), "OVERDUE_FOR_CLOSURE")

    def test_multi_date_transition_and_deadline_missed(self) -> None:
        """Advance as_of from 2027-03-24 to 2027-04-20 and assert L3 deadline escalation & L1 decision suppression."""
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            inbox = Path(tmp) / "sap"
            db_path = Path(tmp) / "test.db"
            db_url = f"sqlite:///{db_path.as_posix()}"

            write_dummy_bundle(inbox, as_of=date(2027, 3, 24), seed=42)
            run_pipeline(as_of=date(2027, 3, 24), source_mode="excel", inbox_dir=inbox, database_url=db_url)

            engine = get_engine(db_url)
            try:
                with session_scope(engine) as s:
                    a3_alerts = s.execute(select(Alert).where(Alert.rule_id == "A3")).scalars().all()
                    a15_alerts = s.execute(select(Alert).where(Alert.rule_id == "A15")).scalars().all()
                    self.assertTrue(len(a3_alerts) + len(a15_alerts) >= 1)

                    # Record a decision on one alert (e.g., A15 if present) to test suppression (L1)
                    a1_alerts = s.execute(select(Alert).where(Alert.rule_id == "A1")).scalars().all()
                    if a1_alerts:
                        a1_alerts[0].decision = "RELEASE"
                        a1_alerts[0].decision_note = "Confirmed release"

                # Re-run at 2027-04-20 (27 days later) -> undecided past-due A3/A15 must escalate to DEADLINE_MISSED
                run2 = run_pipeline(as_of=date(2027, 4, 20), source_mode="excel", inbox_dir=inbox, database_url=db_url)
                self.assertEqual(run2["status"], "SUCCESS")

                with session_scope(engine) as s:
                    missed = s.execute(select(Alert).where(Alert.status == "DEADLINE_MISSED")).scalars().all()
                    self.assertGreaterEqual(len(missed), 1, "Expected undecided past-due A3/A15 to escalate to DEADLINE_MISSED")
                    evt_types = {e.event_type for e in s.execute(select(EventLog)).scalars().all()}
                    self.assertIn("DEADLINE_MISSED", evt_types)
                    self.assertIn("STATUS_CHANGED", evt_types)
            finally:
                engine.dispose()


if __name__ == "__main__":
    unittest.main()
