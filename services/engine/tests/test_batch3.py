"""Batch 3 tests: N-09 portal-vs-SAP closure drift, C9 strict 1-to-1 matching, AR-3 HTTP endpoints."""

from __future__ import annotations

import json
import threading
import unittest
import urllib.request
from datetime import date
from decimal import Decimal

from lcbg_engine.http_service import create_server
from lcbg_engine.reconcile.engine import (
    reconcile_flows_and_postings,
    reconcile_portal_vs_sap,
    reconcile_statement,
)


class TestBatch3ReconAndHttp(unittest.TestCase):
    def test_c9_duplicate_statement_line_flagged_1to1(self):
        sap = [
            {
                "id": 1,
                "bank_id": "ICICI",
                "direction": "ISSUED",
                "bank_ref_no": "ICICI-BG-001",
                "amount": Decimal("100000"),
                "amount_inr": Decimal("100000"),
                "currency": "INR",
                "status": "ACTIVE",
            }
        ]
        stmt = [
            {"id": "L1", "bank_ref_no": "ICICI-BG-001", "amount": Decimal("100000"), "currency": "INR", "status": "OPEN"},
            {"id": "L2", "bank_ref_no": "ICICI-BG-001", "amount": Decimal("100000"), "currency": "INR", "status": "OPEN"},
        ]
        matches, breaks = reconcile_statement("ICICI", sap, stmt)
        self.assertEqual(matches[0]["method"], "REF")
        self.assertEqual(matches[1]["method"], "DUPLICATE_STMT_LINE")
        self.assertTrue(any(b.break_type == "DUPLICATE_STMT_LINE" for b in breaks))

    def test_c9_flows_postings_strict_1to1(self):
        flows = [
            {"id": 1, "instrument_id": 10, "sap_flow_id": "F1", "amount": Decimal("500"), "due_date": date(2027, 3, 1)},
            {"id": 2, "instrument_id": 10, "sap_flow_id": "F2", "amount": Decimal("500"), "due_date": date(2027, 3, 1)},
        ]
        postings = [
            {"id": 100, "instrument_id": 10, "flow_id": None, "fi_doc_no": "FI1", "amount": Decimal("500"), "posting_date": date(2027, 3, 1)},
        ]
        breaks = reconcile_flows_and_postings(flows, postings)
        # First flow consumes posting 100; second flow must see FLOW_NOT_POSTED (strict 1-to-1)
        self.assertEqual(len(breaks), 1)
        self.assertEqual(breaks[0].break_type, "FLOW_NOT_POSTED")

    def test_n09_portal_vs_sap_closure_drift(self):
        items = [
            {"deal_no": "BG-1", "bank_id": "HDFC", "status": "ACTIVE", "portal_status": "CLOSED", "amount_inr": "5000000"},
            {"deal_no": "BG-2", "bank_id": "SBI", "status": "CLOSED", "portal_status": "ACTIVE", "amount_inr": "2000000"},
            {"deal_no": "BG-3", "bank_id": "ICICI", "status": "CLOSED", "portal_status": "CLOSED", "amount_inr": "1000000"},
        ]
        breaks = reconcile_portal_vs_sap(items)
        btypes = {b.instrument_id: b.break_type for b in breaks}
        self.assertEqual(btypes, {"BG-1": "PORTAL_CLOSED_SAP_OPEN", "BG-2": "SAP_CLOSED_PORTAL_OPEN"})

    def test_ar3_http_service_rules_and_portal_vs_sap(self):
        srv = create_server("127.0.0.1", 0)
        port = srv.server_address[1]
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            req = urllib.request.Request(
                f"http://127.0.0.1:{port}/rules/evaluate",
                data=json.dumps({"kind": "ISSUED_BG", "inputs": {"validity_covers_contract_plus_dlp": False}}).encode(),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=5) as resp:
                data = json.loads(resp.read().decode())
            r04 = next(r for r in data["results"] if r["rule_id"] == "R04")
            self.assertEqual(r04["status"], "FAIL")

            req2 = urllib.request.Request(
                f"http://127.0.0.1:{port}/recon/portal-vs-sap",
                data=json.dumps({"instruments": [{"deal_no": "BG-9", "status": "ACTIVE", "portal_closed": True, "amount_inr": "100"}]}).encode(),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req2, timeout=5) as resp2:
                data2 = json.loads(resp2.read().decode())
            self.assertEqual(data2["breaks"][0]["break_type"], "PORTAL_CLOSED_SAP_OPEN")
        finally:
            srv.shutdown()
            srv.server_close()


if __name__ == "__main__":
    unittest.main()
