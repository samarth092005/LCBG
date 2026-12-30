"""Tests covering improvements I-01 through I-13 (guardrails, exceptions, blockers, audit, draft package)."""

from __future__ import annotations

import json
import threading
import unittest
import urllib.request
from datetime import date

from lcbg_engine.agents.guardrails import evaluate_guardrails
from lcbg_engine.audit_checks import build_audit_pack
from lcbg_engine.blockers import derive_blockers
from lcbg_engine.draft_package import build_draft_package
from lcbg_engine.exceptions import evaluate_daily_exceptions
from lcbg_engine.http_service import create_server


class TestImprovementsI1ToI13(unittest.TestCase):
    # I-01: DoA loaded from config/doa.yaml; APPROVER = CFO; >50 Cr triggers BOARD_ESCALATION HOLD; SoD enforced
    def test_i01_doa_yaml_and_sod(self) -> None:
        r_ok = evaluate_guardrails({
            "kind": "ISSUED_BG",
            "request_amount_inr": 80_000_000,  # 8 Cr <= 10 Cr (APPROVER_L1)
            "approver_role": "APPROVER",
            "creator_id": "maker1",
            "approver_id": "cfo1",
        })
        self.assertEqual(r_ok["overall"], "PASS")
        self.assertEqual(r_ok["rules"][0]["details"]["tier"], "APPROVER_L1")

        r_board = evaluate_guardrails({
            "kind": "ISSUED_BG",
            "request_amount_inr": 600_000_000,  # 60 Cr > 50 Cr -> BOARD_ESCALATION
            "approver_role": "APPROVER",
        })
        self.assertEqual(r_board["overall"], "HOLD")
        self.assertTrue(r_board["rules"][0]["details"]["requires_escalation"])

        r_sod = evaluate_guardrails({
            "kind": "ISSUED_BG",
            "request_amount_inr": 10_000_000,
            "approver_role": "APPROVER",
            "creator_id": "cfo1",
            "approver_id": "cfo1",
        })
        self.assertEqual(r_sod["overall"], "BLOCK")

    # I-06..I-10: G1 sublimit, G2 diff, G4 warranty & strict claim expiry, G5 commission, G6 cumulative drawdown
    def test_i06_to_i10_tightened_guardrails(self) -> None:
        g1 = evaluate_guardrails({
            "kind": "ISSUED_BG",
            "request_amount_inr": 5_000_000,
            "sublimit_headroom_inr": 20_000_000,
            "bg_sublimit_headroom_inr": 3_000_000,
        })
        self.assertEqual(g1["overall"], "BLOCK")

        g2 = evaluate_guardrails({
            "party_name_doc": "Acme Infra Ltd",
            "party_name_contract": "Acme Infra Pvt Ltd",
            "bank_details_doc": "HDFC0001234",
            "bank_details_contract": "HDFC0009999",
        })
        self.assertEqual(g2["overall"], "BLOCK")
        self.assertIn("party_name", g2["rules"][0]["details"]["diff"])
        self.assertIn("bank_details", g2["rules"][0]["details"]["diff"])

        g4_w = evaluate_guardrails({
            "bg_end_date": date(2027, 6, 30),
            "contract_end_date": date(2027, 6, 1),
            "warranty_period_days": 60,
            "claim_expiry_date": date(2027, 7, 30),
        })
        self.assertEqual(g4_w["overall"], "BLOCK")

        g4_eq = evaluate_guardrails({
            "bg_end_date": date(2027, 6, 30),
            "claim_expiry_date": date(2027, 6, 30),
        })
        self.assertEqual(g4_eq["overall"], "BLOCK")

        g5 = evaluate_guardrails({
            "margin_pct": 10,
            "sanction_margin_pct": 10,
            "commission_rate_pct": 1.5,
            "sanction_commission_rate_pct": 1.2,
        })
        self.assertEqual(g5["rules"][0]["status"], "WARN")
        self.assertIn("Commission rate", g5["rules"][0]["message"])

        g6 = evaluate_guardrails({
            "face_amount": 100,
            "tolerance_pct": 0.1,
            "cumulative_drawdowns": 80,
            "claim_amount": 35,
        })
        self.assertEqual(g6["overall"], "BLOCK")
        self.assertIn("Cumulative", g6["rules"][0]["message"])

    # I-02..I-05, I-11: Dead BG split, enriched fields, 30/15/7d, >90% limit, IDPMS 180d, EDPMS 270d, 5bd BG verify SLA
    def test_i02_to_i05_i11_enriched_exceptions_and_blockers(self) -> None:
        as_of = date(2027, 3, 24)
        deals = [
            {
                "deal_no": "BG-IN-CLAIM",
                "kind": "ISSUED_BG",
                "status": "ACTIVE",
                "bank": "HDFC",
                "counterparty": "NTPC Ltd",
                "end_date": "2027-03-01",
                "claim_expiry_date": "2027-04-30",
                "amount_inr": 5_000_000,
            },
            {
                "deal_no": "BG-DEAD",
                "kind": "ISSUED_BG",
                "status": "ACTIVE",
                "bank": "SBI",
                "counterparty": "PWD",
                "end_date": "2027-01-01",
                "claim_expiry_date": "2027-02-01",
                "amount_inr": 2_000_000,
            },
            {
                "deal_no": "BG-7D",
                "kind": "ISSUED_BG",
                "status": "ACTIVE",
                "end_date": "2027-03-29",
                "claim_expiry_date": "2027-04-29",
                "amount_inr": 1_000_000,
            },
            {
                "deal_no": "RBG-SLA",
                "kind": "RECEIVED_BG",
                "status": "ACTIVE",
                "receipt_date": "2027-03-10",
                "end_date": "2027-12-01",
                "claim_expiry_date": "2028-01-01",
                "bank_verified": False,
                "amount_inr": 500_000,
            },
            {
                "deal_no": "LC-IDPMS",
                "kind": "IMPORT_LC",
                "status": "ACTIVE",
                "settled": True,
                "settlement_date": "2026-09-01",
                "docs": [],
                "amount_inr": 3_000_000,
            },
            {
                "deal_no": "LC-EDPMS",
                "kind": "EXPORT_LC",
                "status": "ACTIVE",
                "latest_shipment_date": "2025-12-01",
                "realisation_closed": False,
                "discrepancy_received_date": "2027-03-18",
                "amount_inr": 4_000_000,
            },
        ]
        limits = [{"bank_short": "ICICI", "limit_type": "BG", "utilisation_pct": 92.5, "used_inr": 740, "sanctioned_inr": 800}]
        hits = evaluate_daily_exceptions(deals, as_of, limits=limits)
        by_id = {}
        for h in hits:
            by_id.setdefault(h["exception_id"], []).append(h)

        # Enriched fields present
        sample = hits[0]
        for key in ("rule_id", "owner", "suggested_next_action", "days_to_deadline", "amount_inr"):
            self.assertIn(key, sample)

        # Dead vs in-claim split
        buckets = {h["deal_no"]: h["lifecycle_bucket"] for h in by_id["EX-02"]}
        self.assertEqual(buckets["BG-IN-CLAIM"], "IN_CLAIM_PERIOD")
        self.assertEqual(buckets["BG-DEAD"], "DEAD_PAST_CLAIM")

        # Tiered 7d expiry = CRITICAL
        self.assertEqual(by_id["EX-05"][0]["severity"], "CRITICAL")
        # New checks fired
        self.assertIn("EX-12", by_id)
        self.assertIn("EX-13", by_id)
        self.assertIn("EX-14", by_id)
        self.assertIn("EX-15", by_id)
        self.assertIn("EX-16", by_id)

        # Blockers IDPMS threshold aligned to 150d warn / 180d crit
        self.assertEqual(derive_blockers({"kind": "IMPORT_LC", "deal_no": "L1", "inputs": {"boe_pending_days": 120}}), [])
        b_185 = derive_blockers({"kind": "IMPORT_LC", "deal_no": "L1", "inputs": {"boe_pending_days": 185}})
        self.assertEqual(b_185[0].severity, "CRITICAL")

    # I-12 & I-13: Audit pack & read-only draft package generator + HTTP endpoints
    def test_i12_audit_pack_and_i13_draft_package_http(self) -> None:
        deals = [
            {"deal_no": "BG-1", "kind": "ISSUED_BG", "status": "ACTIVE", "issue_date": "2027-03-29", "end_date": "2028-03-28", "amount_inr": 100},
            {"deal_no": "BG-2", "kind": "ISSUED_BG", "status": "ACTIVE", "issue_date": "2027-01-01", "end_date": "2027-03-30", "form": "PAPER", "amount_inr": 200},
        ]
        events = [
            {"id": "E1", "deal_no": "BG-1", "action": "APPROVE", "creator_id": "u1", "approver_id": "u1"},
            {"id": "E2", "deal_no": "BG-1", "event_type": "BENEFICIARY_BANK_CHANGE", "old_value": "A", "new_value": "B", "actor_id": "u2"},
        ]
        pack = build_audit_pack(deals, events, date(2027, 3, 31))
        self.assertEqual(pack["summary"]["cutoff_count"], 2)
        self.assertEqual(pack["summary"]["sod_violations"], 1)
        self.assertEqual(pack["summary"]["custody_gaps"], 2)
        self.assertEqual(pack["summary"]["bank_detail_changes"], 1)

        draft = build_draft_package({
            "kind": "IMPORT_LC",
            "currency": "USD",
            "amount": 250000,
            "request_amount_inr": 21_000_000,
            "sublimit_headroom_inr": 50_000_000,
            "approver_role": "APPROVER",
            "issue_date": "2027-03-24",
            "latest_shipment_date": "2027-05-01",
            "lc_end_date": "2027-06-01",
            "party_name_doc": "Global Steel Ltd",
            "party_name_contract": "Global Steel Ltd",
            "goods_description": "HR Coils",
        })
        self.assertEqual(draft["message_type"], "MT700")
        self.assertTrue(draft["sap_dry_run_preview"]["sap_read_only"])
        self.assertEqual(draft["sap_dry_run_preview"]["TESTRUN"], "X")
        self.assertEqual(draft["guardrails"]["overall"], "PASS")

        srv = create_server("127.0.0.1", 0)
        port = srv.server_address[1]
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            for path, payload in (
                ("/audit/checks", {"deals": deals, "events": events, "period_end": "2027-03-31"}),
                ("/draft/package", {"kind": "ISSUED_BG", "bg_end_date": "2027-12-31", "claim_expiry_date": "2028-01-31"}),
            ):
                req = urllib.request.Request(
                    f"http://127.0.0.1:{port}{path}",
                    data=json.dumps(payload).encode(),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=5) as resp:
                    self.assertEqual(resp.status, 200)
                    body = json.loads(resp.read().decode())
                    self.assertIsInstance(body, dict)
        finally:
            srv.shutdown()
            srv.server_close()


if __name__ == "__main__":
    unittest.main()
