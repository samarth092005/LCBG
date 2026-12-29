"""Tests for the read-only S21 connector, against a local mock OData server (no real SAP)."""

from __future__ import annotations

import csv
import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import pytest

from lcbg_engine.connectors.s21 import (
    ReadOnlyViolation,
    S21ConfigError,
    S21ReadOnlyClient,
    load_settings,
    pull_all,
)
from lcbg_engine.connectors.s21.extract import normalise_value
from lcbg_engine.extract.excel_loader import ExcelSapLoader

REQUESTS: list = []

DEALS = [
    {"CompanyCode": "1000", "FinancialTransaction": "3000009001", "FinancialInstrumentProductType": "86A",
     "FinancialInstrTransactionType": "100", "FinancialInstrumentReference": "HDFC/BG/2027/0001",
     "Counterparty": "BP-PWD", "BusinessPartnerName": "PWD Division 4", "ProfitCenter": "1100",
     "CostCenter": "11000", "CreatedByUser": "MAKER1", "FinTransCreationDate": "/Date(1767225600000)/",
     "LastChangedByUser": "CHECKER1", "LastChangeDate": "/Date(1767225600000)/"},
    {"CompanyCode": "1000", "FinancialTransaction": "3000009002", "FinancialInstrumentProductType": "311",
     "FinancialInstrTransactionType": "100", "FinancialInstrumentReference": "SBI/LC/2027/0002",
     "Counterparty": "BP-NIPPON", "BusinessPartnerName": "Nippon Exports", "ProfitCenter": "2100",
     "CostCenter": "21000", "CreatedByUser": "MAKER1", "FinTransCreationDate": "2027-01-10T00:00:00",
     "LastChangedByUser": "CHECKER2", "LastChangeDate": "2027-01-10T00:00:00"},
]


class MockS21(BaseHTTPRequestHandler):
    def log_message(self, *a):  # silence
        pass

    def _send(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):  # noqa: N802
        REQUESTS.append(("GET", self.path, dict(self.headers)))
        u = urlparse(self.path)
        q = parse_qs(u.query)
        if u.path.endswith("$metadata"):
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"<edmx:Edmx/>")
            return
        if self.headers.get("Authorization") is None:
            return self._send(401, {"error": "no auth"})
        if (
            u.path.endswith("/C_FinTransactionManageResults")
            or ("/C_FinTransactionManage(" in u.path and u.path.endswith("/Results"))
            or u.path.endswith("/DealSet")
        ):
            top = int(q.get("$top", ["1000"])[0])
            skip = int(q.get("$skip", ["0"])[0])
            return self._send(200, {"d": {"results": DEALS[skip:skip + top]}})
        if u.path.endswith("/C_TreasuryPositionFlow") or u.path.endswith("/FlowSet"):
            if int(q.get("$skip", ["0"])[0]) > 0:
                return self._send(200, {"value": []})
            return self._send(200, {"value": [
                {"TreasuryLedgerFlow": "1", "TreasuryPosition": "3000009001", "TreasuryUpdateType": "1860",
                 "TreasuryUpdateTypeName": "Nominal increase", "AmountInPositionCurrency": "5000000",
                 "PositionCurrency": "INR", "DueDate": "2027-01-01", "CalculationPeriodStartDate": None,
                 "CalculationPeriodEndDate": None, "TreasuryBusinessTransStatus": "Posted"}]})
        return self._send(404, {"error": "unknown entity set"})

    def do_POST(self):  # noqa: N802 — must never be called
        REQUESTS.append(("POST", self.path, dict(self.headers)))
        self._send(405, {"error": "write attempted"})


@pytest.fixture()
def mock_server():
    REQUESTS.clear()
    srv = HTTPServer(("127.0.0.1", 0), MockS21)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    yield f"http://127.0.0.1:{srv.server_port}/sap/opu/odata/sap"
    srv.shutdown()


def _env(url: str, **extra):
    env = {"S21_ENABLED": "true", "S21_READ_ONLY_ACK": "true", "S21_BASE_URL": url, "S21_USER": "LCBG_READ",
           "S21_PASSWORD": "secret-pw", "S21_ALLOW_HTTP": "true"}
    env.update(extra)
    return env


def test_disabled_by_default():
    st = load_settings(env={})
    assert st.enabled is False
    with pytest.raises(S21ConfigError):
        S21ReadOnlyClient(st)


def test_requires_read_only_ack_and_https(monkeypatch):
    st = load_settings(env={"S21_ENABLED": "true", "S21_BASE_URL": "https://s21.example", "S21_USER": "u", "S21_PASSWORD": "p"})
    with pytest.raises(S21ConfigError, match="READ_ONLY_ACK"):
        st.require_enabled()
    monkeypatch.delenv("S21_ALLOW_HTTP", raising=False)
    st2 = load_settings(env={"S21_ENABLED": "true", "S21_READ_ONLY_ACK": "true", "S21_BASE_URL": "http://s21.example",
                             "S21_USER": "u", "S21_PASSWORD": "p"})
    with pytest.raises(S21ConfigError, match="https"):
        st2.require_enabled()


def test_redacted_never_shows_password():
    st = load_settings(env=_env("https://x"))
    assert "secret-pw" not in json.dumps(st.redacted())


def test_non_get_is_blocked(mock_server, monkeypatch):
    monkeypatch.setenv("S21_ALLOW_HTTP", "true")
    cli = S21ReadOnlyClient(load_settings(env=_env(mock_server)))
    with pytest.raises(ReadOnlyViolation):
        cli._request(mock_server + "/X", method="POST")
    assert all(m == "GET" for m, _, _ in REQUESTS)


def test_filter_has_company_code_product_types_and_delta(monkeypatch):
    monkeypatch.setenv("S21_ALLOW_HTTP", "true")
    st = load_settings(env=_env("http://127.0.0.1:9"))
    cli = S21ReadOnlyClient(st)
    f = cli.build_filter(st.datasets["deals"], since="2027-01-01")
    assert "CompanyCode eq '1000'" in f
    assert "FinancialInstrumentProductType eq '311'" in f and "FinancialInstrumentProductType eq '86A'" in f
    assert "LastChangeDate ge datetime'2027-01-01T00:00:00'" in f


def test_pull_writes_csv_that_existing_loader_reads(mock_server, tmp_path, monkeypatch):
    monkeypatch.setenv("S21_ALLOW_HTTP", "true")
    st = load_settings(env=_env(mock_server))
    st.page_size = 1  # force paging over 2 pages
    summary = pull_all(st, tmp_path, only=["deals", "flows"], stamp="20270324")
    assert summary["datasets"]["deals"]["rows"] == 2
    assert summary["datasets"]["flows"]["rows"] == 1
    # only GETs, with sap-client and $select, never a CSRF fetch
    assert REQUESTS and all(m == "GET" for m, _, _ in REQUESTS)
    assert any("sap-client=200" in p for _, p, _ in REQUESTS)
    assert not any("x-csrf-token" in {k.lower() for k in h} for _, _, h in REQUESTS)
    # dates converted; files readable by the normal loader
    rows = list(csv.DictReader((tmp_path / "deals_s21_20270324.csv").open()))
    assert len(rows) == 2
    assert any("company" in k.lower() for k in rows[0])
    deals = ExcelSapLoader(Path(tmp_path)).load_deals()
    assert {d["deal_no"] for d in deals} == {"3000009001", "3000009002"}
    assert {d["product_type"] for d in deals} == {"86A", "311"}


def test_optional_dataset_missing_is_skipped(mock_server, tmp_path, monkeypatch):
    monkeypatch.setenv("S21_ALLOW_HTTP", "true")
    st = load_settings(env=_env(mock_server))
    summary = pull_all(st, tmp_path, only=["activities"], stamp="20270324")
    assert summary["datasets"]["activities"]["status"] == "SKIPPED"


def test_dry_run_makes_no_network_call(tmp_path):
    REQUESTS.clear()
    st = load_settings(env={})  # disabled is fine for a dry run
    summary = pull_all(st, tmp_path, dry_run=True)
    assert "deals" in summary["datasets"] and REQUESTS == []


def test_normalise_value():
    assert normalise_value("/Date(1767225600000)/") == "2026-01-01"
    assert normalise_value("2027-05-31T00:00:00") == "2027-05-31"
    assert normalise_value(True) == "X" and normalise_value(None) == ""
