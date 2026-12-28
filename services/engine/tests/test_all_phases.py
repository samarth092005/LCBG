"""Phase 8 — Golden Set, Mutation Generator, Rule Coverage & Script Blocker Timing Tests."""

from __future__ import annotations

import unittest

from lcbg_engine.blockers import derive_blockers
from lcbg_engine.config_engine import evaluate_config_rules, load_rules, load_thresholds, safe_eval_expr
from lcbg_engine.doc_checker import check_document
from lcbg_engine.simulator import SimulatorClock, default_scripts


class TestAllTradeVaultPhases(unittest.TestCase):
    def test_phase1_yaml_threshold_override_changes_result(self):
        # Raising insurance_min_pct from 110 -> 115 turns a 110% policy from PASS to FAIL without code edits
        base = evaluate_config_rules("IMPORT_LC", {"insurance_pct": 110}, thresholds={"insurance_min_pct": 110})
        strict = evaluate_config_rules("IMPORT_LC", {"insurance_pct": 110}, thresholds={"insurance_min_pct": 115})
        self.assertEqual(next(r for r in base if r.rule_id == "DC-02").status, "PASS")
        self.assertEqual(next(r for r in strict if r.rule_id == "DC-02").status, "FAIL")

    def test_phase1_safe_evaluator_blocks_arbitrary_code(self):
        with self.assertRaises(ValueError):
            safe_eval_expr("__import__('os').system('echo hi')", {})

    def test_phase2_and_3_simulator_scripts_blocker_timing(self):
        scripts = {s.script_id: s for s in default_scripts()}

        # Import LC: discrepancy opens on d28, clears on d31 waiver, gpi blocker opens d33, clears d36
        lc_clk = SimulatorClock(scripts["SIM-LC-01"])
        b28 = {b.rule_id for b in derive_blockers(lc_clk.state_at_day(28))}
        b31 = {b.rule_id for b in derive_blockers(lc_clk.state_at_day(31))}
        b33 = {b.rule_id for b in derive_blockers(lc_clk.state_at_day(33))}
        b36 = {b.rule_id for b in derive_blockers(lc_clk.state_at_day(36))}
        self.assertIn("DC-01", b28)
        self.assertNotIn("DC-01", b31)
        self.assertIn("MONEY-GPI", b33)
        self.assertNotIn("MONEY-GPI", b36)

        # BG: wrong cancellation ref rejected d410, clears d415
        bg_clk = SimulatorClock(scripts["SIM-BG-01"])
        self.assertIn("DB-03", {b.rule_id for b in derive_blockers(bg_clk.state_at_day(410))})
        self.assertNotIn("CLOSE-BG", {b.rule_id for b in derive_blockers(bg_clk.state_at_day(415))})

        # Received BG denied by bank -> DB-02 blocker
        rbg_clk = SimulatorClock(scripts["SIM-RBG-01"])
        self.assertIn("DB-02", {b.rule_id for b in derive_blockers(rbg_clk.state_at_day(3))})

    def test_phase4_duplicate_sha256_rejected(self):
        clean_bytes = b"PDF-BYTES-GOLDEN-001"
        clean_fields = {
            "invoice_amount": 100,
            "max_drawable": 100,
            "insurance_pct": 110,
            "presentation_days_after_ship": 10,
            "lc_f48_days": 21,
            "lc_ref_present": True,
            "facility_available_inr": 500,
            "amount_inr": 100,
            "counterparty_name_exact_match": True,
            "end_after_start": True,
            "shipment_before_or_equal_expiry": True,
            "doa_approved": True,
            "underlying_linked": True,
            "commission_rate_within_tariff": True,
            "margin_pct_within_sanction": True,
            "boe_submitted": True,
            "fi_contingent_matches_trm": True,
        }
        first = check_document("IMPORT_LC", "COMMERCIAL_INVOICE", clean_bytes, clean_fields)
        self.assertEqual(first.status, "VERIFIED")
        self.assertEqual(first.coverage_pct, 100.0)
        dup = check_document("IMPORT_LC", "COMMERCIAL_INVOICE", clean_bytes, {}, seen_hashes_other_deals={first.sha256})
        self.assertEqual(dup.status, "REJECTED")

    def test_phase8_mutation_generator_100pct_recall_and_rule_coverage(self):
        rules = load_rules()
        golden = {
            "presentation_days_after_ship": 10,
            "lc_f48_days": 21,
            "invoice_amount": 1000,
            "max_drawable": 1000,
            "insurance_pct": 110,
            "lc_ref_present": True,
            "claim_after_or_equal_validity": True,
            "bank_confirmed": True,
            "advice_ref_matches": True,
            "facility_available_inr": 5000,
            "amount_inr": 1000,
            "counterparty_name_exact_match": True,
            "end_after_start": True,
            "shipment_before_or_equal_expiry": True,
            "doa_approved": True,
            "underlying_linked": True,
            "commission_rate_within_tariff": True,
            "margin_pct_within_sanction": True,
            "auto_renewal_reviewed": True,
            "boe_submitted": True,
            "release_evidence_present": True,
            "fi_contingent_matches_trm": True,
        }
        mutations = [
            ("IMPORT_LC", "DL-06", {**golden, "presentation_days_after_ship": 25}),
            ("IMPORT_LC", "DC-01", {**golden, "invoice_amount": 1020}),
            ("IMPORT_LC", "DC-02", {**golden, "insurance_pct": 100}),
            ("IMPORT_LC", "DC-03", {**golden, "lc_ref_present": False}),
            ("ISSUED_BG", "DB-01", {**golden, "claim_after_or_equal_validity": False}),
            ("RECEIVED_BG", "DB-02", {**golden, "bank_confirmed": False}),
            ("ISSUED_BG", "DB-03", {**golden, "advice_ref_matches": False}),
            ("IMPORT_LC", "R01", {**golden, "facility_available_inr": 500}),
            ("IMPORT_LC", "R02", {**golden, "counterparty_name_exact_match": False}),
            ("IMPORT_LC", "R03", {**golden, "end_after_start": False}),
            ("IMPORT_LC", "R04", {**golden, "shipment_before_or_equal_expiry": False}),
            ("IMPORT_LC", "R05", {**golden, "doa_approved": False}),
            ("IMPORT_LC", "R06", {**golden, "underlying_linked": False}),
            ("IMPORT_LC", "R07", {**golden, "commission_rate_within_tariff": False}),
            ("IMPORT_LC", "R08", {**golden, "margin_pct_within_sanction": False}),
            ("ISSUED_BG", "R09", {**golden, "auto_renewal_reviewed": False}),
            ("IMPORT_LC", "R10", {**golden, "boe_submitted": False}),
            ("ISSUED_BG", "R11", {**golden, "release_evidence_present": False}),
            ("IMPORT_LC", "R12", {**golden, "fi_contingent_matches_trm": False}),
        ]
        covered_pass = set()
        covered_fail = set()
        detected = 0
        for kind, target_rule, mutated in mutations:
            # Clean PASS
            for r in evaluate_config_rules(kind, golden, rules=rules):
                if r.status == "PASS":
                    covered_pass.add(r.rule_id)
            # Mutated FAIL
            res_map = {r.rule_id: r.status for r in evaluate_config_rules(kind, mutated, rules=rules)}
            if res_map.get(target_rule) == "FAIL":
                detected += 1
                covered_fail.add(target_rule)

        # Release gate: 100% discrepancy recall & 100% PASS+FAIL rule coverage
        self.assertEqual(detected, len(mutations))
        all_ids = {r["id"] for r in rules}
        self.assertEqual(covered_pass, all_ids)
        self.assertEqual(covered_fail, all_ids)


if __name__ == "__main__":
    unittest.main()
