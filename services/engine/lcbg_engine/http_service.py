"""AR-3 / SEC-10 / DO-3: Engine HTTP service (zero external deps, FastAPI-compatible JSON contracts).

Exposes deterministic engine operations over HTTP so the NestJS API does not need fragile
`python -c` subprocess spawns. Start with:
    python -m lcbg_engine.http_service --host 0.0.0.0 --port 8001
"""

from __future__ import annotations

import argparse
import hmac
import json
import logging
import os
import sys
import time
from datetime import date, datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict

from lcbg_engine.agents.guardrails import evaluate_guardrails
from lcbg_engine.agents.uc_orchestrator import (
    advance_case_on_clock_or_event,
    evaluate_bank_chase,
    group_queue_by_actor,
    render_blocker_draft,
)
from lcbg_engine.audit_checks import build_audit_pack
from lcbg_engine.blockers import derive_blockers
from lcbg_engine.config_engine import evaluate_config_rules
from lcbg_engine.deal_state import build_deal_state, situation
from lcbg_engine.docs.doc_checks import classify_document, parse_mt700_46a_47a, run_cross_document_checks
from lcbg_engine.draft_package import build_draft_package
from lcbg_engine.dummy.scenario_generator import generate_curated_scenarios
from lcbg_engine.exceptions import evaluate_daily_exceptions
from lcbg_engine.intake_rules import (
    check_r02_legal_name,
    check_trm_approval_activity,
    detect_duplicate_deal,
    match_request_to_trm_deal,
)
from lcbg_engine.p5_finance_and_reports import (
    build_month_end_tieout_pack,
    build_statutory_notes,
    build_usance_maturity_ladder,
    check_idpms_edpms_ageing,
    compute_fx_revaluation,
    compute_linked_po_exposure,
    compute_partial_drawings_balance,
    evaluate_invocation_flow,
)
from lcbg_engine.reconcile.engine import reconcile_portal_vs_sap

logging.basicConfig(level=logging.INFO, format="%(message)s")
log = logging.getLogger("lcbg.engine.http")


def _log_json(event: str, **fields: Any) -> None:
    payload = {"ts": datetime.now(timezone.utc).isoformat(), "service": "lcbg-engine", "event": event, **fields}
    log.info(json.dumps(payload, default=str))


def _coerce_dates(ctx: Dict[str, Any]) -> Dict[str, Any]:
    out = dict(ctx)
    for k in ("lc_end_date", "latest_shipment_date", "bg_end_date", "contract_end_date", "claim_expiry_date", "as_of"):
        v = out.get(k)
        if isinstance(v, str) and len(v) >= 10:
            try:
                out[k] = date.fromisoformat(v[:10])
            except ValueError:
                pass
    return out


class EngineHandler(BaseHTTPRequestHandler):
    def _send_json(self, status: int, body: Dict[str, Any]) -> None:
        raw = json.dumps(body, default=str).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        return  # Replaced by structured JSON logging

    def do_GET(self) -> None:  # noqa: N802
        t0 = time.perf_counter()
        if self.path in ("/health", "/ready"):
            self._send_json(200, {"status": "ok", "service": "lcbg-engine", "ts": datetime.now(timezone.utc).isoformat()})
            _log_json("http_request", method="GET", path=self.path, status=200, ms=round((time.perf_counter() - t0) * 1000, 2))
            return
        if self.path.startswith("/scenarios/100"):
            if not self._is_authorized():
                self._send_json(401, {"error": "Unauthorized: missing or invalid ENGINE_SERVICE_TOKEN"})
                return
            self._send_json(200, generate_curated_scenarios())
            _log_json("http_request", method="GET", path=self.path, status=200, ms=round((time.perf_counter() - t0) * 1000, 2))
            return
        self._send_json(404, {"error": f"Unknown route: {self.path}"})

    def _is_authorized(self) -> bool:
        expected = os.environ.get("ENGINE_SERVICE_TOKEN", "").strip()
        if not expected:
            return True  # Local dev mode (token optional when unset)
        provided = (self.headers.get("X-Engine-Token") or "").strip()
        if not provided:
            auth = (self.headers.get("Authorization") or "").strip()
            if auth.lower().startswith("bearer "):
                provided = auth[7:].strip()
        return bool(provided) and hmac.compare_digest(provided, expected)

    def do_POST(self) -> None:  # noqa: N802
        t0 = time.perf_counter()
        if not self._is_authorized():
            self._send_json(401, {"error": "Unauthorized: missing or invalid ENGINE_SERVICE_TOKEN"})
            _log_json("http_request", method="POST", path=self.path, status=401, ms=round((time.perf_counter() - t0) * 1000, 2))
            return
        length = int(self.headers.get("Content-Length") or "0")
        raw = self.rfile.read(length) if length > 0 else b"{}"
        try:
            body = json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError as e:
            self._send_json(400, {"error": f"Invalid JSON: {e}"})
            return

        try:
            if self.path == "/guardrails":
                res = evaluate_guardrails(_coerce_dates(body if isinstance(body, dict) else {}))
                self._send_json(200, res)
            elif self.path == "/exceptions":
                deals = body.get("deals") if isinstance(body, dict) else []
                as_of_raw = body.get("as_of") if isinstance(body, dict) else None
                as_of = date.fromisoformat(str(as_of_raw)[:10]) if as_of_raw else date.today()
                self._send_json(200, {"as_of": as_of.isoformat(), "exceptions": evaluate_daily_exceptions(deals or [], as_of)})
            elif self.path == "/rules/evaluate":
                kind = str((body or {}).get("kind") or "")
                inputs = (body or {}).get("inputs") or {}
                results = evaluate_config_rules(kind, inputs)
                self._send_json(200, {
                    "kind": kind,
                    "results": [
                        {
                            "rule_id": r.rule_id,
                            "status": r.status,
                            "severity": r.severity,
                            "message": r.message,
                            "fix": r.fix,
                        }
                        for r in results
                    ],
                })
            elif self.path == "/blockers":
                state = _coerce_dates(body if isinstance(body, dict) else {})
                blockers = derive_blockers(state)
                self._send_json(200, {
                    "deal_no": state.get("deal_no"),
                    "blockers": [
                        {
                            "id": b.id,
                            "deal_no": b.deal_no,
                            "step": b.step,
                            "rule_id": b.rule_id,
                            "why": b.why,
                            "whose_move": b.whose_move,
                            "reason_code": b.reason_code,
                            "days_waiting": b.days_waiting,
                            "normal_days": b.normal_days,
                            "severity": b.severity,
                            "fix_types": b.fix_types,
                            "status": "CLEARED" if b.cleared else "OPEN",
                        }
                        for b in blockers
                    ],
                })
            elif self.path == "/recon/portal-vs-sap":
                instruments = (body or {}).get("instruments") or []
                breaks = reconcile_portal_vs_sap(instruments)
                self._send_json(200, {
                    "breaks": [
                        {
                            "check_id": b.check_id,
                            "break_type": b.break_type,
                            "instrument_id": b.instrument_id,
                            "bank_id": b.bank_id,
                            "field": b.field,
                            "sap_value": b.sap_value,
                            "bank_value": b.bank_value,
                            "diff_inr": str(b.diff_inr),
                        }
                        for b in breaks
                    ],
                })
            elif self.path == "/audit/checks":
                deals = (body or {}).get("deals") or []
                events = (body or {}).get("events") or []
                pe_raw = (body or {}).get("period_end")
                period_end = date.fromisoformat(str(pe_raw)[:10]) if pe_raw else date.today()
                window_days = int((body or {}).get("window_days") or 5)
                self._send_json(200, build_audit_pack(deals, events, period_end, window_days=window_days))
            elif self.path == "/draft/package":
                self._send_json(200, build_draft_package(_coerce_dates(body if isinstance(body, dict) else {})))
            elif self.path == "/deal-state":
                inst = (body or {}).get("inst") or {}
                as_of_raw = (body or {}).get("as_of")
                as_of = date.fromisoformat(str(as_of_raw)[:10]) if as_of_raw else date.today()
                blockers = (body or {}).get("blockers")
                default_source = str((body or {}).get("default_source") or "SAP")
                self._send_json(200, build_deal_state(inst, as_of=as_of, blockers=blockers, default_source=default_source))
            elif self.path == "/situation":
                deal = (body or {}).get("deal") or {}
                as_of_raw = (body or {}).get("as_of")
                as_of = date.fromisoformat(str(as_of_raw)[:10]) if as_of_raw else date.today()
                self._send_json(200, situation(deal, as_of=as_of))
            elif self.path == "/docs/classify":
                text = str((body or {}).get("text") or "")
                slot = (body or {}).get("declared_slot")
                self._send_json(200, classify_document(text, declared_slot=slot))
            elif self.path == "/docs/check":
                lc = (body or {}).get("lc") or {}
                docs = (body or {}).get("docs") or []
                req = (body or {}).get("required_doc_types")
                self._send_json(200, run_cross_document_checks(lc, docs, required_doc_types=req))
            elif self.path == "/docs/parse-46a":
                self._send_json(200, parse_mt700_46a_47a(str((body or {}).get("text") or "")))
            elif self.path == "/agents/advance":
                deal = (body or {}).get("deal") or {}
                as_of_raw = (body or {}).get("as_of")
                as_of = date.fromisoformat(str(as_of_raw)[:10]) if as_of_raw else date.today()
                ev = (body or {}).get("event")
                self._send_json(200, advance_case_on_clock_or_event(deal, as_of, event=ev))
            elif self.path == "/agents/chase":
                sent_raw = (body or {}).get("sent_date")
                as_of_raw = (body or {}).get("as_of")
                sent_d = date.fromisoformat(str(sent_raw)[:10]) if sent_raw else date.today()
                as_of = date.fromisoformat(str(as_of_raw)[:10]) if as_of_raw else date.today()
                self._send_json(200, evaluate_bank_chase(sent_d, as_of, replied=bool((body or {}).get("replied"))))
            elif self.path == "/agents/draft-letter":
                self._send_json(
                    200,
                    render_blocker_draft(
                        str((body or {}).get("blocker_type") or "CHASE"),
                        (body or {}).get("deal") or {},
                        new_expiry_date=(body or {}).get("new_expiry_date"),
                        extend_cost_inr=(body or {}).get("extend_cost_inr"),
                    ),
                )
            elif self.path == "/reports/month-end-pack":
                self._send_json(
                    200,
                    build_month_end_tieout_pack(
                        bank_short=str((body or {}).get("bank_short") or ""),
                        period=str((body or {}).get("period") or ""),
                        trm_total_inr=(body or {}).get("trm_total_inr") or 0,
                        fi_total_inr=(body or {}).get("fi_total_inr") or 0,
                        bank_total_inr=(body or {}).get("bank_total_inr") or 0,
                        breaks=(body or {}).get("breaks"),
                        signed_by=(body or {}).get("signed_by"),
                    ),
                )
            elif self.path == "/reports/statutory-notes":
                as_of_raw = (body or {}).get("as_of")
                as_of = date.fromisoformat(str(as_of_raw)[:10]) if as_of_raw else date.today()
                self._send_json(200, build_statutory_notes((body or {}).get("deals") or [], as_of))
            elif self.path == "/reports/maturity-ladder":
                as_of_raw = (body or {}).get("as_of")
                as_of = date.fromisoformat(str(as_of_raw)[:10]) if as_of_raw else date.today()
                self._send_json(200, {"as_of": as_of.isoformat(), "weeks": build_usance_maturity_ladder((body or {}).get("deals") or [], as_of)})
            elif self.path == "/intake/check":
                candidate = (body or {}).get("candidate") or {}
                existing = (body or {}).get("existing_deals") or []
                master_name = str((body or {}).get("master_legal_name") or candidate.get("counterparty_name") or "")
                provided_name = str((body or {}).get("provided_name") or candidate.get("counterparty_name") or "")
                activities = (body or {}).get("activities") or []
                self._send_json(200, {
                    "match": match_request_to_trm_deal(candidate, existing),
                    "duplicate": detect_duplicate_deal(candidate, existing),
                    "r02_name": check_r02_legal_name(provided_name, master_name),
                    "trm_activity": check_trm_approval_activity(activities),
                })
            elif self.path == "/agents/group-queue":
                items = (body or {}).get("items") or []
                self._send_json(200, group_queue_by_actor(items))
            elif self.path == "/p5/case-extras":
                as_of_raw = (body or {}).get("as_of")
                as_of = date.fromisoformat(str(as_of_raw)[:10]) if as_of_raw else date.today()
                ref_raw = (body or {}).get("reference_date")
                ref_d = date.fromisoformat(str(ref_raw)[:10]) if ref_raw else as_of
                due_raw = (body or {}).get("contract_due_date")
                due_d = date.fromisoformat(str(due_raw)[:10]) if due_raw else None
                kind = str((body or {}).get("kind") or "IMPORT_LC")
                amount_inr = (body or {}).get("amount_inr") or 0
                currency = str((body or {}).get("currency") or "INR").upper()
                amount_fc = (body or {}).get("amount_fc") or amount_inr
                tol_pct = (body or {}).get("tolerance_pct") or 0
                drawings = (body or {}).get("drawings") or []
                linked = (body or {}).get("linked_instruments") or []
                po_value = (body or {}).get("po_value_inr") or amount_inr
                out: Dict[str, Any] = {
                    "drawings": compute_partial_drawings_balance(amount_inr, tol_pct, drawings) if "LC" in kind.upper() else None,
                    "ageing": check_idpms_edpms_ageing(kind=kind, reference_date=ref_d, as_of=as_of, amount_inr=amount_inr, contract_due_date=due_d) if "LC" in kind.upper() else None,
                    "fx_revaluation": compute_fx_revaluation(amount_fc, currency, (body or {}).get("booking_rate") or 1, (body or {}).get("closing_rate") or 1) if currency != "INR" else None,
                    "linked_po_exposure": compute_linked_po_exposure(po_value, linked) if linked else None,
                    "invocation": None,
                }
                if (body or {}).get("invocation_demand_date"):
                    dem_d = date.fromisoformat(str(body["invocation_demand_date"])[:10])
                    out["invocation"] = evaluate_invocation_flow(
                        demand_amount_inr=(body or {}).get("invocation_amount_inr") or amount_inr,
                        bg_amount_inr=amount_inr,
                        demand_date=dem_d,
                        as_of=as_of,
                        recovered_inr=(body or {}).get("recovered_inr") or 0,
                        paid=bool((body or {}).get("invocation_paid")),
                    )
                self._send_json(200, out)
            else:
                self._send_json(404, {"error": f"Unknown route: {self.path}"})
                return
            _log_json("http_request", method="POST", path=self.path, status=200, ms=round((time.perf_counter() - t0) * 1000, 2))
        except Exception as e:  # pragma: no cover - defensive boundary
            _log_json("http_error", method="POST", path=self.path, error=str(e))
            self._send_json(500, {"error": str(e)})


def create_server(host: str = "127.0.0.1", port: int = 8001) -> ThreadingHTTPServer:
    return ThreadingHTTPServer((host, port), EngineHandler)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="LCBG Python Engine HTTP service")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8001)
    args = parser.parse_args(argv)
    srv = create_server(args.host, args.port)
    _log_json("engine_http_started", host=args.host, port=args.port)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
