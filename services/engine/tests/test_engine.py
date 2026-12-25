"""Comprehensive unit tests for lcbg_engine matching 11_TEST_PLAN.md & 16_CALCULATIONS_AND_METRICS.md."""

from __future__ import annotations

import unittest
from datetime import date
from decimal import Decimal

from lcbg_engine.agents.guardrails import evaluate_guardrails
from lcbg_engine.agents.tools import assert_read_only_registry
from lcbg_engine.alerts.engine import evaluate_alerts
from lcbg_engine.derive.calc import (
    add_banking_days,
    available_with_interchange,
    bg_validity_from_tenor,
    commission_break_check,
    commission_for_period,
    commission_wasted,
    fx_gain_loss,
    gst_split,
    lc_drawable_metrics,
    next_banking_day,
    presentation_deadline,
    required_margin,
    stamp_duty,
    yearly_commission_avoided,
)
from lcbg_engine.derive.limits import compute_bank_limits, what_if_check
from lcbg_engine.derive.status import derive_milestones, derive_status
from lcbg_engine.dummy.generator import generate_dataset
from lcbg_engine.reconcile.engine import reconcile_flows_and_postings, reconcile_statement
from lcbg_engine.validate.rules import has_blocking_error, validate_instrument


class TestCalculationsExactPaisa(unittest.TestCase):
    def test_bg_commission_and_gst_split(self):
        # §3.1 & §3.2: BG Rs 5 cr, 1.2% p.a., 1 Apr - 30 Jun (91 days inclusive)
        comm = commission_for_period(50_000_000, Decimal("0.012"), date(2026, 4, 1), date(2026, 6, 30))
        self.assertEqual(comm, Decimal("149589.04"))
        tax = gst_split(comm, Decimal("0.18"), inter_state=False)
        self.assertEqual(tax["gst"], Decimal("26926.03"))
        self.assertEqual(tax["cgst"], Decimal("13463.02"))
        self.assertEqual(tax["sgst"], Decimal("13463.01"))
        self.assertEqual(tax["total"], Decimal("176515.07"))

    def test_commission_wasted_120_days(self):
        # §3.7: Rs 5 cr at 1.2%, 120 days overdue
        w = commission_wasted(50_000_000, Decimal("0.012"), date(2026, 11, 24), date(2027, 3, 24))
        self.assertEqual(w, Decimal("232767.12"))

    def test_calc_01_end_to_end(self):
        # §11 CALC-01: Performance BG, HDFC, Rs 5 cr, 15 Jan 2026 -> 14 Jan 2027, claim 14 Apr 2027
        as_of = date(2027, 3, 24)
        self.assertEqual((date(2027, 4, 14) - as_of).days, 21)
        self.assertEqual(required_margin(50_000_000, Decimal("0.15")), Decimal("7500000.00"))
        comm = commission_for_period(50_000_000, Decimal("0.012"), date(2027, 1, 15), date(2027, 4, 14))
        self.assertEqual(comm, Decimal("147945.21"))
        tax = gst_split(comm)
        self.assertEqual(tax["gst"], Decimal("26630.14"))
        self.assertEqual(tax["cgst"], Decimal("13315.07"))
        self.assertEqual(tax["sgst"], Decimal("13315.07"))
        self.assertEqual(yearly_commission_avoided(50_000_000, Decimal("0.012")), Decimal("708000.00"))
        status = derive_status(
            {"kind": "ISSUED_BG", "end_date": date(2027, 1, 14), "claim_expiry_date": date(2027, 4, 14), "issued": True},
            as_of=as_of,
            milestone="B5",
        )
        self.assertEqual(status, "IN_CLAIM_PERIOD")

    def test_lc_drawable_and_ucp600_dates(self):
        m = lc_drawable_metrics(100_000_000, Decimal("0.10"), [40_000_000, 50_000_000])
        self.assertEqual(m["max_drawable"], Decimal("110000000.00"))
        self.assertEqual(m["utilised"], Decimal("90000000.00"))
        self.assertEqual(m["unutilised"], Decimal("20000000.00"))
        # UCP 600 Art 14c
        self.assertEqual(presentation_deadline(date(2027, 3, 1), 21, date(2027, 3, 15)), date(2027, 3, 15))
        # UCP 600 Art 29: Sunday -> Monday
        self.assertEqual(next_banking_day(date(2027, 3, 28)), date(2027, 3, 29))
        # UCP 600 Art 14b: 5 banking days
        self.assertGreaterEqual((add_banking_days(date(2027, 3, 22), 5) - date(2027, 3, 22)).days, 5)
        # Leap year BG tenor (EX-27)
        end, claim = bg_validity_from_tenor(date(2024, 2, 29), 12, 3)
        self.assertEqual(end, date(2025, 2, 27))
        self.assertEqual(claim, date(2025, 5, 27))

    def test_fx_stamp_and_interchange(self):
        self.assertEqual(fx_gain_loss(100_000, Decimal("84.00"), Decimal("85.50")), Decimal("150000.00"))
        self.assertEqual(stamp_duty(50_000_000, flat_inr=1000), Decimal("1000.00"))
        self.assertEqual(available_with_interchange(2, 10, 8, True, 5), Decimal("7.00"))
        is_brk, diff = commission_break_check(100_000, 102_000)
        self.assertTrue(is_brk)
        self.assertEqual(diff, Decimal("2000.00"))


class TestValidationStatusLimits(unittest.TestCase):
    def test_v5_missing_claim_expiry_blocks_and_sets_data_issue(self):
        inst = {
            "company_code": "1000", "deal_no": "3000001999", "kind": "ISSUED_BG",
            "amount": 5_000_000, "currency": "INR", "bank_id": 1, "counterparty_id": 1,
            "start_date": date(2026, 1, 1), "end_date": date(2027, 1, 1), "claim_expiry_date": None,
        }
        findings = validate_instrument(inst, as_of=date(2027, 3, 24))
        self.assertTrue(has_blocking_error(findings))
        self.assertTrue(any(f.rule_id == "V5" for f in findings))
        self.assertEqual(derive_status(inst, as_of=date(2027, 3, 24), has_blocking_validation=True), "DATA_ISSUE")

    def test_v14_lc_over_tolerance_and_v20_v21_v23(self):
        inst = {
            "company_code": "1000", "deal_no": "3000002000", "kind": "IMPORT_LC",
            "amount": 10_000_000, "tolerance_pct": 0.10, "currency": "USD",
            "bank_id": 1, "counterparty_id": 2, "counterparty_name": "PWD Div 4",
            "start_date": date(2026, 1, 1), "end_date": date(2027, 1, 1),
            "usance_days": 400, "is_capital_goods": False,
        }
        findings = validate_instrument(
            inst, as_of=date(2027, 3, 24),
            lc_payments=[Decimal("6000000"), Decimal("6000000")],
            linked_party_name="Public Works Department, Division 4",
        )
        ids = {f.rule_id for f in findings}
        self.assertIn("V14", ids)
        self.assertIn("V20", ids)
        self.assertIn("V23", ids)

    def test_milestones_and_precedence(self):
        ms, _ = derive_milestones({"kind": "RECEIVED_BG", "bank_ref_no": "R1", "links": ["PO1"], "created_by": "A", "checked_by": "B", "has_commission_flow": True}, {"BANK_VERIFICATION"}, date(2027, 3, 24))
        self.assertEqual(ms, "B3V")
        # CLOSED beats OVERDUE
        st = derive_status({"kind": "ISSUED_BG", "end_date": date(2025, 1, 1), "claim_expiry_date": date(2025, 4, 1), "b8_closed": True}, as_of=date(2027, 3, 24), milestone="B8")
        self.assertEqual(st, "CLOSED")


class TestReconAlertsAndGuardrails(unittest.TestCase):
    def test_recon_clean_and_breaks(self):
        sap = [{"id": 1, "bank_id": 1, "direction": "ISSUED", "bank_ref_no": "HDFC-BG-1", "amount": 1000, "amount_inr": 1000, "currency": "INR", "start_date": date(2026, 1, 1), "end_date": date(2027, 6, 1), "status": "ACTIVE", "required_margin_inr": 150, "expected_period_commission_inr": 300}]
        clean_stmt = [{"id": 1, "bank_ref_no": "HDFC-BG-1", "amount": 1000, "currency": "INR", "issue_date": date(2026, 1, 1), "expiry_date": date(2027, 6, 1), "status": "OPEN", "charges_period_inr": 300, "margin_held_inr": 150}]
        _, breaks = reconcile_statement(1, sap, clean_stmt)
        self.assertEqual(len(breaks), 0)

        dirty_stmt = clean_stmt + [{"id": 2, "bank_ref_no": "HDFC-BG-999", "amount": 500, "currency": "INR", "status": "OPEN"}]
        _, breaks2 = reconcile_statement(1, sap, dirty_stmt)
        self.assertTrue(any(b.break_type == "BANK_NOT_SAP" for b in breaks2))

    def test_flow_posting_r3_breaks(self):
        flows = [{"id": 1, "instrument_id": 1, "sap_flow_id": "F1", "category": "COMMISSION", "amount_inr": 500, "due_date": date(2027, 1, 1)}]
        self.assertEqual(reconcile_flows_and_postings(flows, [])[0].break_type, "FLOW_NOT_POSTED")
        postings = [{"id": 10, "instrument_id": 1, "flow_id": 1, "fi_doc_no": "510001", "amount": 500, "posting_date": date(2027, 1, 1)}]
        self.assertEqual(len(reconcile_flows_and_postings(flows, postings)), 0)

    def test_alerts_and_guardrails_read_only(self):
        self.assertTrue(assert_read_only_registry())
        g = evaluate_guardrails({
            "request_amount_inr": 20_000_000,
            "sublimit_headroom_inr": 10_000_000,
            "approver_role": "TREASURY",
            "sap_write_requested": True,
            "test_run_zero_errors": False,
        })
        self.assertEqual(g["overall"], "BLOCK")
        blocked_ids = {r["rule_id"] for r in g["rules"] if r["status"] == "BLOCK"}
        self.assertTrue({"G1", "G10", "G11"}.issubset(blocked_ids))

        alerts = evaluate_alerts(
            [{"id": 1, "kind": "ISSUED_BG", "status": "OVERDUE_FOR_CLOSURE", "bank_ref_no": "HDFC-1", "claim_expiry_date": date(2027, 1, 1)},
             {"id": 2, "kind": "RECEIVED_BG", "status": "ACTIVE", "verification_failed": True, "bank_ref_no": "FAKE-1"}],
            [{"bank_id": 3, "bank_short": "ICICI", "limit_type": "BG", "utilisation_pct": 92.5, "used_inr": 740_000_000, "sanctioned_inr": 800_000_000}],
            [],
            as_of=date(2027, 3, 24),
        )
        rids = {a.rule_id for a in alerts}
        self.assertTrue({"A5", "A10", "A22"}.issubset(rids))


class TestDummyGeneratorRealism(unittest.TestCase):
    def test_icici_bg_utilisation_and_planted_breaks(self):
        data = generate_dataset(as_of=date(2027, 3, 24), seed=42)
        self.assertEqual(len(data["planted_breaks"]), 10)
        icici_bg = next(r for r in data["bank_limits"] if r["bank_short"] == "ICICI" and r["limit_type"] == "BG")
        self.assertGreaterEqual(icici_bg["utilisation_pct"], 91.0)
        self.assertLessEqual(icici_bg["utilisation_pct"], 94.0)
        self.assertIn("SC-B17", data["scenario_map"])
        self.assertIn("SC-L12", data["scenario_map"])
        self.assertIn("SC-X5", data["scenario_map"])


if __name__ == "__main__":
    unittest.main()
