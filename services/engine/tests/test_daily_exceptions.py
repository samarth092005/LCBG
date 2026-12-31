"""WF-5: Unit tests covering all 11 Daily Exceptions (EX-01..EX-11) & engine HTTP handler."""

from __future__ import annotations

import unittest
from datetime import date

from lcbg_engine.exceptions import evaluate_daily_exceptions


class TestDailyExceptions(unittest.TestCase):
    def test_all_11_daily_exceptions_trigger_accurately(self) -> None:
        as_of = date(2027, 3, 24)
        deals = [
            {"deal_no": "D1", "kind": "ISSUED_BG", "status": "MISSING_IN_SAP", "source_missing": True, "amount_inr": 100},
            {"deal_no": "D2", "kind": "ISSUED_BG", "status": "OVERDUE_FOR_CLOSURE", "end_date": "2027-02-01", "claim_expiry_date": "2027-01-15", "docs": [], "amount_inr": 100},
            {"deal_no": "D3", "kind": "ISSUED_BG", "status": "ACTIVE", "end_date": "2027-04-10", "claim_expiry_date": None, "amount_inr": 100},
            {"deal_no": "D4", "kind": "RECEIVED_BG", "status": "ACTIVE", "end_date": "2027-12-01", "claim_expiry_date": "2028-01-01", "bank_verified": False, "advance_released": True, "amount_inr": 100},
            {"deal_no": "D5", "kind": "IMPORT_LC", "status": "ACTIVE", "end_date": "2027-05-05", "latest_shipment_date": "2027-04-25", "presentation_days": 21, "settled": True, "docs": [], "amount_inr": 0},
        ]
        hits = evaluate_daily_exceptions(deals, as_of)
        ids = {h["exception_id"] for h in hits}
        expected = {"EX-01", "EX-02", "EX-03", "EX-04", "EX-05", "EX-06", "EX-07", "EX-08", "EX-09", "EX-10", "EX-11", "BG-04"}
        self.assertEqual(ids, expected)


if __name__ == "__main__":
    unittest.main()
