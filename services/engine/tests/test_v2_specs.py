"""TradeVault v2 product-plan tests: RulePack isolation (03), Money Chain R-M1..R-M24 (04),
Document Verification 8 training samples (05 §6), and Worked Timer examples (06 §4–5).
"""

from __future__ import annotations

import unittest
from datetime import date
from decimal import Decimal

from lcbg_engine.derive.rule_pack import assert_no_cross_kind_leak, route_rule_pack
from lcbg_engine.derive.timers import compute_presentation_deadline, compute_timers_for_instrument
from lcbg_engine.docs.verify import verify_bg_document, verify_lc_document_set
from lcbg_engine.reconcile.money_chain import build_expected_legs, evaluate_money_chain_breaks


class TestRulePackIsolation(unittest.TestCase):
    def test_cross_kind_isolation(self) -> None:
        self.assertTrue(assert_no_cross_kind_leak("IMPORT_LC", {"IL-01", "IL-10", "IL-16"}, {"T-01", "T-03", "T-14"}))
        self.assertFalse(assert_no_cross_kind_leak("IMPORT_LC", {"BG-06"}, set()))
        self.assertFalse(assert_no_cross_kind_leak("IMPORT_LC", {"IL-01"}, {"T-09"}))

        # SBLC strictly follows BG lifecycle (no LC steps or LC timers)
        self.assertEqual(route_rule_pack("SBLC").name, "BG_ISSUED")
        self.assertTrue(assert_no_cross_kind_leak("SBLC", {"BG-06", "BG-11"}, {"T-09", "T-10"}))
        self.assertFalse(assert_no_cross_kind_leak("SBLC", {"IL-06"}, set()))
        self.assertFalse(assert_no_cross_kind_leak("SBLC", {"BG-06"}, {"T-03"}))

        # Inland LC must NOT have Bill of Entry timer T-14 (IN-03)
        self.assertNotIn("T-14", route_rule_pack("INLAND_LC").timer_codes)
        # Draft deal produces empty rule pack (no R3 breaks)
        self.assertEqual(route_rule_pack("IMPORT_LC", is_draft=True).name, "DRAFT")
        self.assertEqual(build_expected_legs({"kind": "IMPORT_LC", "is_draft": True}), [])


class TestMoneyChainReconciliation(unittest.TestCase):
    def test_import_lc_money_breaks(self) -> None:
        as_of = date(2027, 3, 24)
        base = {
            "kind": "IMPORT_LC",
            "deal_no": "3000009001",
            "amount_inr": Decimal("10000000"),
            "tolerance_pct": Decimal("0.10"),
            "ml4_bank_debits": [{"value_date": date(2027, 3, 10), "amount_inr": Decimal("10000000"), "bl_no": "BL-1"}],
            "ml5_seller_paid_proof": False,
            "il10_exam_date": date(2027, 3, 12),  # paid before verified -> R-M5
            "discrepancy_decision": "REJECT",  # paid after rejected -> R-M6
            "ml6_vendor_cleared": False,  # uncleared > 5d -> R-M8
            "total_drawn_inr": Decimal("11200000"),  # > 110% -> R-M4
        }
        codes = {b.code for b in evaluate_money_chain_breaks(base, as_of=as_of)}
        for expected in ("R-M1", "R-M4", "R-M5", "R-M6", "R-M8"):
            self.assertIn(expected, codes)

    def test_duplicate_debit_r_m3_and_margin_r_m10(self) -> None:
        as_of = date(2027, 3, 24)
        inst = {
            "kind": "IMPORT_LC",
            "deal_no": "3000009002",
            "amount_inr": Decimal("5000000"),
            "required_margin_inr": Decimal("500000"),
            "ml4_bank_debits": [
                {"value_date": date(2027, 3, 10), "amount_inr": Decimal("5000000"), "bl_no": "BL-X"},
                {"value_date": date(2027, 3, 11), "amount_inr": Decimal("5000000"), "bl_no": "BL-X"},
            ],
            "ml5_seller_paid_proof": True,
            "il10_exam_date": date(2027, 3, 5),
            "closed_or_expired_date": date(2027, 3, 5),
            "ml7_margin_refunded": False,
        }
        codes = {b.code for b in evaluate_money_chain_breaks(inst, as_of=as_of)}
        self.assertIn("R-M3", codes)
        self.assertIn("R-M10", codes)

    def test_export_bg_and_received_bg_breaks(self) -> None:
        as_of = date(2027, 3, 24)
        ex = {
            "kind": "EXPORT_LC",
            "deal_no": "EL-TEST",
            "amount_inr": Decimal("8000000"),
            "ml9_proceeds_inr": Decimal("7500000"),
            "expected_net_proceeds_inr": Decimal("8000000"),
            "ml10_customer_cleared": False,
            "fx_loss_pct": Decimal("1.2"),
            "edpms_closed": False,
            "edpms_open_days": 40,
        }
        ex_codes = {b.code for b in evaluate_money_chain_breaks(ex, as_of=as_of)}
        self.assertTrue({"R-M12", "R-M13", "R-M14", "R-M15"}.issubset(ex_codes))

        bg = {
            "kind": "ISSUED_BG",
            "deal_no": "BG-TEST",
            "amount_inr": Decimal("5000000"),
            "cancellation_date": date(2027, 2, 1),
            "charge_after_cancel": True,
            "invoked_bank_paid_no_fi": True,
        }
        bg_codes = {b.code for b in evaluate_money_chain_breaks(bg, as_of=as_of)}
        self.assertTrue({"R-M16", "R-M20"}.issubset(bg_codes))

        rb = {
            "kind": "RECEIVED_BG",
            "deal_no": "RB-TEST",
            "amount_inr": Decimal("2000000"),
            "advance_paid_date": date(2027, 3, 1),
            "rb03_verified_date": None,
            "claim_expiry_date": date(2027, 6, 1),
            "contract_end_date": date(2027, 12, 31),
        }
        rb_codes = {b.code for b in evaluate_money_chain_breaks(rb, as_of=as_of)}
        self.assertTrue({"R-M22", "R-M24"}.issubset(rb_codes))


class TestTrainingSampleDocuments(unittest.TestCase):
    """Spec 05 §6: all 8 training-sample verification tests."""

    def setUp(self) -> None:
        self.lc_terms = {
            "bank_ref_no": "ENB/LC/2027/000184",
            "currency": "USD",
            "amount": Decimal("50000"),
            "tolerance_pct": Decimal("0"),
            "incoterm": "CIF",
            "f45a_goods": "Industrial Valves RP-40",
            "f44c_latest_shipment": date(2027, 4, 30),
            "f31d_expiry": date(2027, 5, 21),
            "f48_presentation_days": 21,
            "f43p_partial_allowed": False,
            "f43t_transhipment_allowed": True,
        }
        self.bg_terms = {
            "bank_ref_no": "ENB/PBG/2027/000052",
            "beneficiary_name": "Apex Manufacturing Limited",
            "amount": Decimal("2500000"),
            "validity_date": date(2027, 12, 31),
            "claim_expiry_date": date(2028, 1, 31),
        }

    def test_sample_lc_clean_and_discrepancies(self) -> None:
        clean = verify_lc_document_set(self.lc_terms, {
            "lc_no": "ENB/LC/2027/000184",
            "currency": "USD",
            "invoice_amount": Decimal("50000"),
            "goods_description": "Industrial Valves RP-40 as per PO",
            "bl_on_board_date": date(2027, 4, 28),
            "presentation_date": date(2027, 5, 14),
            "insurance_pct": Decimal("110"),
            "bl_count": 1,
        })
        self.assertTrue(all(r.result == "PASS" for r in clean))

        # 2. Presentation 22 days after shipment -> DL-06 FAIL
        late = {r.rule_code: r.result for r in verify_lc_document_set(self.lc_terms, {
            "lc_no": "ENB/LC/2027/000184",
            "bl_on_board_date": date(2027, 4, 28),
            "presentation_date": date(2027, 5, 20),
        })}
        self.assertEqual(late["DL-06"], "FAIL")

        # 3. Insurance 100% CIF -> DL-07 FAIL
        ins = {r.rule_code: r.result for r in verify_lc_document_set(self.lc_terms, {
            "lc_no": "ENB/LC/2027/000184",
            "insurance_pct": Decimal("100"),
        })}
        self.assertEqual(ins["DL-07"], "FAIL")

        # 4. Goods description RP-45 vs RP-40 -> DL-02 FAIL
        goods = {r.rule_code: r.result for r in verify_lc_document_set(self.lc_terms, {
            "lc_no": "ENB/LC/2027/000184",
            "goods_description": "Industrial Valves RP-45",
        })}
        self.assertEqual(goods["DL-02"], "FAIL")

        # 5. Two B/Ls when partial not allowed -> DL-05 FAIL
        partial = {r.rule_code: r.result for r in verify_lc_document_set(self.lc_terms, {
            "lc_no": "ENB/LC/2027/000184",
            "bl_count": 2,
        })}
        self.assertEqual(partial["DL-05"], "FAIL")

    def test_sample_bg_claim_release_and_cancel(self) -> None:
        # 6. Claim > validity PASS; claim < validity FAIL
        ok_bg = {r.rule_code: r.result for r in verify_bg_document(self.bg_terms, "BG_SCAN", {})}
        self.assertEqual(ok_bg["DB-01"], "PASS")
        bad_bg = {r.rule_code: r.result for r in verify_bg_document(self.bg_terms, "BG_SCAN", {"validity_date": date(2027, 12, 31), "claim_expiry_date": date(2027, 12, 30)})}
        self.assertEqual(bad_bg["DB-01"], "FAIL")

        # 7. Release letter Pvt Ltd != Limited -> DB-05 FAIL
        rel = {r.rule_code: r.result for r in verify_bg_document(self.bg_terms, "RELEASE_LETTER", {"signed_by_party": "Apex Manufacturing Pvt Ltd"})}
        self.assertEqual(rel["DB-05"], "FAIL")

        # 8. Cancellation advice different bank ref -> DB-06 FAIL
        can = {r.rule_code: r.result for r in verify_bg_document(self.bg_terms, "CANCELLATION_ADVICE", {"bank_ref_no": "OTHER-REF-999"})}
        self.assertEqual(can["DB-06"], "FAIL")


class TestWorkedTimers(unittest.TestCase):
    def test_sample_lc_presentation_deadline(self) -> None:
        info = compute_presentation_deadline(date(2027, 4, 28), date(2027, 5, 21), 21)
        self.assertEqual(info["due_date"], date(2027, 5, 19))

    def test_inland_lc_has_no_boe_timer(self) -> None:
        timers = compute_timers_for_instrument(
            {"kind": "INLAND_LC", "end_date": date(2027, 6, 30), "payment_date": date(2027, 3, 1)},
            as_of=date(2027, 3, 24),
        )
        codes = {t["code"] for t in timers}
        self.assertIn("T-02", codes)
        self.assertNotIn("T-14", codes)


if __name__ == "__main__":
    unittest.main()
