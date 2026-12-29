"""Permanent automated invariant audit across ALL deals in engine_snapshot.json."""

from __future__ import annotations

import json
import pathlib
import unittest


class TestAllDealsInvariants(unittest.TestCase):
    def test_zero_hard_contradictions_across_all_deals(self):
        root = pathlib.Path(__file__).resolve().parents[3]
        snap_path = root / "data" / "inbox" / "sap" / "engine_snapshot.json"
        if not snap_path.exists():
            self.skipTest("engine_snapshot.json not present")
        snap = json.loads(snap_path.read_text(encoding="utf-8"))
        insts = snap.get("instruments", [])
        self.assertGreater(len(insts), 0)

        violations = []
        for i in insts:
            ref = i.get("bank_ref_no") or i.get("deal_no")
            kind = i.get("kind", "")
            status = i.get("status", "")
            docs = set(i.get("docs") or [])
            is_bg = kind in ("ISSUED_BG", "RECEIVED_BG", "SBLC")

            if float(i.get("amount_inr") or 0) <= 0:
                violations.append(f"NON_POSITIVE_AMOUNT:{ref}")
            if i.get("start_date") and i.get("end_date") and i["end_date"] < i["start_date"]:
                violations.append(f"END_BEFORE_START:{ref}")
            if is_bg and i.get("end_date") and i.get("claim_expiry_date") and i["claim_expiry_date"] < i["end_date"]:
                violations.append(f"BG_CLAIM_BEFORE_VALIDITY:{ref}")
            if not is_bg and i.get("claim_expiry_date"):
                violations.append(f"LC_HAS_BG_CLAIM_DATE:{ref}")
            if status == "CLOSED" and len(docs) == 0:
                violations.append(f"CLOSED_WITHOUT_ANY_DOC:{ref}")
            for c in (i.get("closure_checks") or []):
                label = str(c.get("item_label") or "").lower()
                if not c.get("auto") and c.get("done") and "no documents pending" in label and status != "CLOSED" and len(docs) < 3:
                    violations.append(f"MANUAL_CHECK_DONE_WITH_MISSING_DOCS:{ref}")

        self.assertEqual(violations, [], f"Invariant violations found: {violations}")


if __name__ == "__main__":
    unittest.main()
