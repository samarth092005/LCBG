"""Table-driven test over all 78 scenarios in 07_SCENARIO_MATRIX.md."""

from __future__ import annotations

import unittest
from datetime import date

from lcbg_engine.derive.rule_pack import assert_no_cross_kind_leak, route_rule_pack
from lcbg_engine.derive.timers import compute_timers_for_instrument
from lcbg_engine.dummy.scenarios_v2 import build_78_scenarios
from lcbg_engine.reconcile.money_chain import evaluate_money_chain_breaks


class TestScenarioMatrix78(unittest.TestCase):
    def test_all_78_scenarios_distinct_and_isolated(self) -> None:
        as_of = date(2027, 3, 24)
        rows = build_78_scenarios(as_of=as_of)
        self.assertEqual(len(rows), 78)

        # Every scenario must have a unique scenario_id and unique deal_no
        self.assertEqual(len({r["scenario_id"] for r in rows}), 78)
        self.assertEqual(len({r["deal_no"] for r in rows}), 78)

        for r in rows:
            pack = route_rule_pack(r["kind"], is_draft=r["is_draft"])
            # Cross-kind isolation check for every scenario step
            step = r["expected_step"]
            if step and step not in ("DRAFT", "V2"):
                self.assertTrue(
                    assert_no_cross_kind_leak(r["kind"], {step}, set()),
                    f"Cross-kind step leak on {r['scenario_id']}: {r['kind']} got {step}",
                )

            # Inland LC must never receive BoE timer T-14
            if r["kind"] == "INLAND_LC":
                timers = compute_timers_for_instrument(r, as_of=as_of)
                self.assertNotIn("T-14", {t["code"] for t in timers})

            # Expected R-M money-chain break must actually fire from real money_inputs
            exp_brk = r["expected_break"]
            if exp_brk and exp_brk.startswith("R-M"):
                ctx = {
                    "kind": r["kind"],
                    "deal_no": r["deal_no"],
                    "is_draft": r["is_draft"],
                    "amount_inr": r["amount_inr"],
                    "tolerance_pct": r.get("tolerance_pct", 0),
                    **(r.get("money_inputs") or {}),
                }
                got = {b.code for b in evaluate_money_chain_breaks(ctx, as_of=as_of)}
                self.assertIn(
                    exp_brk,
                    got,
                    f"Scenario {r['scenario_id']} expected {exp_brk}, got {got}",
                )

            # Expected status belongs to the instrument's allowed status set
            self.assertIn(
                r["expected_status"],
                pack.allowed_statuses,
                f"Scenario {r['scenario_id']} status {r['expected_status']} invalid for {pack.name}",
            )


if __name__ == "__main__":
    unittest.main()
