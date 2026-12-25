"""Run the 9-step LCBG engine pipeline into local SQLite and export engine_snapshot.json."""

from __future__ import annotations

import json
import sys
from datetime import date
from decimal import Decimal
from pathlib import Path

from sqlalchemy import select

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services" / "engine"))

from lcbg_engine.db.models import (
    Alert,
    AppUser,
    Bank,
    BankStatement,
    ClosureCheck,
    Counterparty,
    Document,
    EventLog,
    FiPosting,
    Flow,
    Instrument,
    InstrumentVersion,
    LimitSnapshot,
    Link,
    MoneyReleased,
    PipelineRun,
    ReconBreak,
    Setting,
    ValidationResult,
)
from lcbg_engine.db.session import get_engine, session_scope
from lcbg_engine.pipeline import run_pipeline


def _j(v):
    if isinstance(v, Decimal):
        return float(v)
    if hasattr(v, "isoformat"):
        return v.isoformat()
    return v


def main() -> None:
    as_of = date(2027, 3, 24)
    inbox = ROOT / "data" / "inbox" / "sap"
    db_path = ROOT / "data" / "lcbg.db"
    db_url = f"sqlite:///{db_path.as_posix()}"
    res = run_pipeline(as_of=as_of, source_mode="excel", inbox_dir=inbox, database_url=db_url)
    print("Pipeline run:", json.dumps(res["stats"], default=str))

    engine = get_engine(db_url)
    with session_scope(engine) as s:
        banks = {b.id: b for b in s.execute(select(Bank)).scalars().all()}
        cps = {c.id: c for c in s.execute(select(Counterparty)).scalars().all()}
        users = s.execute(select(AppUser)).scalars().all()
        insts = s.execute(select(Instrument)).scalars().all()
        inst_by_id = {i.id: i for i in insts}

        links_by_inst: dict[int, list[str]] = {}
        for l in s.execute(select(Link)).scalars().all():
            if l.instrument_id:
                links_by_inst.setdefault(l.instrument_id, []).append(l.ref_no)

        docs_by_inst: dict[int, list[str]] = {}
        for d in s.execute(select(Document)).scalars().all():
            if d.instrument_id:
                docs_by_inst.setdefault(d.instrument_id, []).append(d.doc_type)

        out = {
            "as_of": as_of.isoformat(),
            "generated_from": str(db_path),
            "banks": [
                {"id": b.id, "short_code": b.short_code, "name": b.name, "swift_bic": b.swift_bic}
                for b in banks.values()
            ],
            "users": [
                {
                    "id": u.id, "email": u.email, "name": u.name, "role": u.role,
                    "is_finance_controller": u.is_finance_controller, "profit_centers": u.profit_centers or [],
                }
                for u in users
            ],
            "instruments": [
                {
                    "id": i.id,
                    "company_code": i.company_code,
                    "deal_no": i.deal_no,
                    "kind": i.kind,
                    "bg_type": i.bg_type,
                    "bg_structure": i.bg_structure,
                    "direction": i.direction,
                    "bank_id": i.bank_id,
                    "bank_short": banks[i.bank_id].short_code if i.bank_id in banks else None,
                    "bank_name": banks[i.bank_id].name if i.bank_id in banks else None,
                    "bank_swift": banks[i.bank_id].swift_bic if i.bank_id in banks else None,
                    "bank_ref_no": i.bank_ref_no,
                    "counterparty_id": i.counterparty_id,
                    "counterparty_name": cps[i.counterparty_id].legal_name if i.counterparty_id in cps else None,
                    "amount": _j(i.amount),
                    "currency": i.currency,
                    "amount_inr": _j(i.amount_inr or i.amount),
                    "tolerance_pct": _j(i.tolerance_pct or 0),
                    "start_date": _j(i.start_date),
                    "end_date": _j(i.end_date),
                    "claim_expiry_date": _j(i.claim_expiry_date),
                    "latest_shipment_date": _j(i.latest_shipment_date),
                    "maturity_date": _j(i.maturity_date),
                    "release_date": _j(i.release_date),
                    "cancellation_date": _j(i.cancellation_date),
                    "contract_end_date": _j(i.contract_end_date),
                    "profit_center": i.profit_center,
                    "cost_center": i.cost_center,
                    "business": i.business,
                    "margin_pct": _j(i.margin_pct),
                    "commission_rate": _j(i.commission_rate),
                    "margin_fd_no": i.margin_fd_no,
                    "required_margin_inr": _j(i.required_margin_inr or 0),
                    "first_demand": i.first_demand,
                    "auto_renewal": i.auto_renewal,
                    "e_bg": i.e_bg,
                    "nesl_ebg_id": i.nesl_ebg_id,
                    "status": i.status,
                    "milestone": i.milestone,
                    "version_no": i.version_no,
                    "days_to_end": i.days_to_end,
                    "days_to_claim_expiry": i.days_to_claim_expiry,
                    "days_overdue": i.days_overdue,
                    "commission_wasted_to_date": _j(i.commission_wasted_to_date or 0),
                    "closure_items_done": i.closure_items_done,
                    "closure_items_total": i.closure_items_total,
                    "data_issue": i.data_issue,
                    "source_missing": i.source_missing,
                    "links": links_by_inst.get(i.id, []),
                    "docs": docs_by_inst.get(i.id, []),
                }
                for i in insts
            ],
            "bank_limits": [
                {
                    "bank_id": ls.bank_id,
                    "bank_short": banks[ls.bank_id].short_code if ls.bank_id in banks else None,
                    "limit_type": ls.limit_type,
                    "sanctioned_inr": _j(ls.sanctioned_inr or 0),
                    "used_inr": _j(ls.used_inr or 0),
                    "headroom_inr": _j(ls.headroom_inr or 0),
                    "utilisation_pct": _j(ls.utilisation_pct or 0),
                }
                for ls in s.execute(select(LimitSnapshot).where(LimitSnapshot.as_of == as_of)).scalars().all()
            ],
            "money_released": [
                {
                    "id": mr.id,
                    "instrument_id": mr.instrument_id,
                    "deal_no": inst_by_id[mr.instrument_id].deal_no if mr.instrument_id in inst_by_id else None,
                    "bank_short": banks[mr.bank_id].short_code if mr.bank_id in banks else None,
                    "closed_on": _j(mr.closed_on),
                    "limit_freed_inr": _j(mr.limit_freed_inr or 0),
                    "margin_released_inr": _j(mr.margin_released_inr or 0),
                    "yearly_commission_avoided_inr": _j(mr.yearly_commission_avoided_inr or 0),
                }
                for mr in s.execute(select(MoneyReleased)).scalars().all()
            ],
            "recon_breaks": [
                {
                    "id": b.id,
                    "check_id": b.check_id,
                    "break_type": b.break_type,
                    "bank": banks[b.bank_id].short_code if b.bank_id in banks else "FI",
                    "deal_no": inst_by_id[b.instrument_id].deal_no if b.instrument_id in inst_by_id else None,
                    "bank_ref_no": inst_by_id[b.instrument_id].bank_ref_no if b.instrument_id in inst_by_id else None,
                    "field": b.field,
                    "sap_value": b.sap_value,
                    "bank_value": b.bank_value,
                    "diff_inr": _j(b.diff_inr or 0),
                    "age_days": 0,
                    "status": b.status,
                    "owner": None,
                    "note": b.note,
                    "accepted_reason": b.accepted_reason,
                }
                for b in s.execute(select(ReconBreak)).scalars().all()
            ],
            "alerts": [
                {
                    "id": a.id,
                    "rule_id": a.rule_id,
                    "severity": a.severity,
                    "title": a.title,
                    "detail": a.detail,
                    "deal_no": inst_by_id[a.instrument_id].deal_no if a.instrument_id in inst_by_id else None,
                    "bank_ref_no": inst_by_id[a.instrument_id].bank_ref_no if a.instrument_id in inst_by_id else None,
                    "counterparty": cps[inst_by_id[a.instrument_id].counterparty_id].legal_name
                    if a.instrument_id in inst_by_id and inst_by_id[a.instrument_id].counterparty_id in cps
                    else None,
                    "amount_inr": _j(inst_by_id[a.instrument_id].amount_inr) if a.instrument_id in inst_by_id else None,
                    "due_date": _j(a.due_date),
                    "owner": "Priya Nair",
                    "status": a.status,
                    "recommended_action": a.recommended_action,
                    "decision": a.decision,
                    "decision_note": a.decision_note,
                }
                for a in s.execute(select(Alert)).scalars().all()
            ],
            "statements": len(s.execute(select(BankStatement)).scalars().all()),
            "pipeline_runs": [
                {
                    "id": r.id, "as_of": _j(r.as_of), "source_mode": r.source_mode,
                    "status": r.status, "stats": r.stats, "error": r.error,
                    "started_at": _j(r.started_at), "finished_at": _j(r.finished_at),
                }
                for r in s.execute(select(PipelineRun)).scalars().all()
            ],
            "settings": {st.key: st.value for st in s.execute(select(Setting)).scalars().all()},
            "event_log": [
                {
                    "id": e.id, "occurred_at": _j(e.occurred_at), "actor_type": e.actor_type,
                    "actor_id": e.actor_id, "entity": e.entity, "entity_id": e.entity_id,
                    "event_type": e.event_type, "before": e.before, "after": e.after,
                }
                for e in s.execute(select(EventLog).order_by(EventLog.id.desc()).limit(200)).scalars().all()
            ],
        }
        snap_path = inbox / "engine_snapshot.json"
        snap_path.write_text(json.dumps(out, indent=2), encoding="utf-8")
        print(f"Wrote {snap_path}: {len(out['instruments'])} instruments, {len(out['recon_breaks'])} breaks, {len(out['alerts'])} alerts")


if __name__ == "__main__":
    main()
