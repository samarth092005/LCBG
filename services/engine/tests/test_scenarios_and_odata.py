"""Tests for full 177-scenario coverage, reference data, volume, and mock OData client."""

from __future__ import annotations

import json
import threading
import unittest
from datetime import date
from http.server import BaseHTTPRequestHandler, HTTPServer

from lcbg_engine.dummy.generator import generate_dataset
from lcbg_engine.dummy.reference_data import ALL_SCENARIO_IDS, EX_EDGE_CASE_IDS
from lcbg_engine.extract.odata_client import ReadOnlyS21ODataClient


class _MockODataHandler(BaseHTTPRequestHandler):
    methods_seen = []

    def do_GET(self):
        self.methods_seen.append("GET")
        entity = self.path.split("?")[0].strip("/")
        body = json.dumps({"value": [{"entity": entity, "deal_no": "MOCK-1"}]}).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        return


class TestScenariosAndReferenceData(unittest.TestCase):
    def test_all_177_scenarios_and_inland_lc_present(self) -> None:
        data = generate_dataset(as_of=date(2027, 3, 24), seed=42)
        self.assertEqual(len(ALL_SCENARIO_IDS), 177)
        self.assertEqual(len(data["scenario_map"]), 177)
        for sc in ALL_SCENARIO_IDS:
            self.assertIn(sc, data["scenario_map"], f"Scenario {sc} missing")

        kinds = {i["kind"] for i in data["instruments"]}
        self.assertIn("INLAND_LC", kinds)
        self.assertIn("IMPORT_LC", kinds)
        self.assertIn("EXPORT_LC", kinds)
        self.assertIn("SBLC", kinds)
        self.assertIn("ISSUED_BG", kinds)
        self.assertIn("RECEIVED_BG", kinds)

        # Volume target: ~190+ instruments (dedicated deals added for pre-issue & special scenarios)
        self.assertGreaterEqual(len(data["instruments"]), 171)
        self.assertLessEqual(len(data["instruments"]), 240)

        # Reference data & edge cases
        self.assertEqual(len(data["edge_cases"]), len(EX_EDGE_CASE_IDS))
        self.assertGreaterEqual(len(data["holiday_calendar"]), 20)
        self.assertGreaterEqual(len(data["charge_tariffs"]), 15)
        self.assertGreaterEqual(len(data["stamp_duty_rules"]), 5)
        self.assertGreaterEqual(len(data["bank_aliases"]), 10)

        # ICICI BG remains tuned at 92.5%
        icici_bg = next(r for r in data["bank_limits"] if r["bank_short"] == "ICICI" and r["limit_type"] == "BG")
        self.assertTrue(91.0 <= icici_bg["utilisation_pct"] <= 94.0)


class TestReadOnlyODataClient(unittest.TestCase):
    def test_mock_odata_get_only(self) -> None:
        _MockODataHandler.methods_seen = []
        server = HTTPServer(("127.0.0.1", 0), _MockODataHandler)
        port = server.server_address[1]
        t = threading.Thread(target=server.serve_forever, daemon=True)
        t.start()
        try:
            client = ReadOnlyS21ODataClient(f"http://127.0.0.1:{port}")
            self.assertEqual(client.load_deals()[0]["deal_no"], "MOCK-1")
            self.assertEqual(client.load_flows()[0]["entity"], "Flows")
            self.assertEqual(client.load_postings()[0]["entity"], "Postings")
            self.assertEqual(client.load_partners()[0]["entity"], "Partners")
            self.assertEqual(client.load_fx_rates()[0]["entity"], "FxRates")
            self.assertTrue(all(m == "GET" for m in _MockODataHandler.methods_seen))
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
