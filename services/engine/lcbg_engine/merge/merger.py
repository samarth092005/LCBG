"""Upsert normalised entities into DB, track instrument_version changes, mark source_missing (EX-01)."""

from __future__ import annotations

from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation
from typing import Any, Dict, List, Optional, Set, Tuple

from sqlalchemy import select
from sqlalchemy.orm import Session

from lcbg_engine.db.models import (
    Bank,
    Counterparty,
    EventLog,
    FiPosting,
    Flow,
    FxRate,
    Instrument,
    InstrumentVersion,
    Link,
)

TRACKED_VERSION_FIELDS = (
    "end_date",
    "claim_expiry_date",
    "amount",
    "currency",
    "latest_shipment_date",
    "tolerance_pct",
    "bank_ref_no",
    "contract_end_date",
    "auto_renewal",
)


def _str_val(v: Any) -> Optional[str]:
    if v is None:
        return None
    if isinstance(v, date):
        return v.isoformat()
    if isinstance(v, Decimal):
        return str(v.quantize(Decimal("0.01")))
    return str(v)


def _change_type(field: str, old_v: Any, new_v: Any) -> str:
    if field in ("end_date", "claim_expiry_date"):
        return "EXTEND"
    if field == "amount":
        try:
            if Decimal(str(new_v)) < Decimal(str(old_v)):
                return "REDUCE"
            if Decimal(str(new_v)) > Decimal(str(old_v)):
                return "INCREASE"
        except (InvalidOperation, ValueError, TypeError):
            pass
        return "AMEND"
    return "AMEND"


def _derive_short_code(name: str, bp_no: str) -> str:
    n = name.upper()
    for code in ("HDFC", "ICICI", "SBI", "AXIS", "KOTAK", "CITI", "HSBC", "SCB", "YES", "IDFC", "BOB", "PNB"):
        if code in n or (code == "SBI" and "STATE BANK" in n):
            return code
    return (n.split()[0][:6] if n.split() else bp_no[:6]).upper()


def merge_partners(session: Session, partners: List[Dict[str, Any]], source: str) -> Dict[str, int]:
    banks_upserted = 0
    cps_upserted = 0
    existing_banks = {b.bp_no: b for b in session.execute(select(Bank)).scalars().all() if b.bp_no}
    existing_cps = {c.bp_no: c for c in session.execute(select(Counterparty)).scalars().all() if c.bp_no}

    for p in partners:
        bp_no = p.get("bp_no")
        if not bp_no:
            continue
        if p.get("is_bank"):
            b = existing_banks.get(bp_no)
            if b is None:
                b = Bank(
                    bp_no=bp_no,
                    name=p["name"] or bp_no,
                    short_code=p.get("short_code") or _derive_short_code(p["name"] or "", bp_no),
                    swift_bic=p.get("swift_bic"),
                    ifsc=p.get("ifsc"),
                    source=source,
                    source_ref=p.get("source_ref"),
                )
                session.add(b)
                existing_banks[bp_no] = b
                banks_upserted += 1
            else:
                b.name = p["name"] or b.name
                if p.get("short_code"):
                    b.short_code = p["short_code"]
                if p.get("swift_bic"):
                    b.swift_bic = p["swift_bic"]
                if p.get("ifsc"):
                    b.ifsc = p["ifsc"]
        else:
            c = existing_cps.get(bp_no)
            if c is None:
                c = Counterparty(
                    bp_no=bp_no,
                    legal_name=p["name"] or bp_no,
                    address=p.get("address"),
                    city=p.get("city"),
                    country=p.get("country") or "IN",
                    vendor_no=p.get("vendor_no"),
                    customer_no=p.get("customer_no"),
                    is_government=bool(p.get("is_government")),
                    source=source,
                    source_ref=p.get("source_ref"),
                )
                session.add(c)
                existing_cps[bp_no] = c
                cps_upserted += 1
            else:
                c.legal_name = p["name"] or c.legal_name
                c.country = p.get("country") or c.country
    session.flush()
    return {"banks": banks_upserted, "counterparties": cps_upserted}


def merge_fx_rates(session: Session, fx_rows: List[Dict[str, Any]], source: str) -> int:
    count = 0
    for r in fx_rows:
        curr = (r.get("currency") or "").upper()
        rdate = r.get("rate_date")
        rate = r.get("inr_per_unit")
        if not curr or not rdate or rate is None:
            continue
        existing = session.get(FxRate, (curr, rdate))
        if existing is None:
            session.add(FxRate(currency=curr, rate_date=rdate, inr_per_unit=rate, source=r.get("source") or source))
            count += 1
        else:
            existing.inr_per_unit = rate
    session.flush()
    return count


def merge_deals(
    session: Session,
    deals: List[Dict[str, Any]],
    *,
    source: str,
    as_of: date,
    full_snapshot: bool = True,
) -> Dict[str, int]:
    """Upsert instruments by (company_code, deal_no). Creates instrument_version on term changes."""
    bank_by_bp = {b.bp_no: b for b in session.execute(select(Bank)).scalars().all() if b.bp_no}
    cp_by_bp = {c.bp_no: c for c in session.execute(select(Counterparty)).scalars().all() if c.bp_no}
    existing = {
        (i.company_code, i.deal_no): i
        for i in session.execute(select(Instrument)).scalars().all()
    }

    inserted = 0
    updated = 0
    versions_created = 0
    duplicates_quarantined = 0
    seen_keys: Set[Tuple[str, str]] = set()

    for d in deals:
        cc = d["company_code"]
        dn = d["deal_no"]
        if not dn:
            continue
        key = (cc, dn)
        # P0-08: Never silently overwrite a deal when a duplicate (company_code, deal_no) appears in the same batch.
        if key in seen_keys:
            duplicates_quarantined += 1
            session.add(EventLog(
                actor_type="PIPELINE",
                actor_id=source,
                entity="instrument",
                entity_id=f"{cc}:{dn}",
                event_type="DUPLICATE_DEAL_QUARANTINED",
                after={"company_code": cc, "deal_no": dn, "amount": _str_val(d.get("amount")), "source_ref": d.get("source_ref")},
            ))
            continue
        seen_keys.add(key)

        bank = bank_by_bp.get(d.get("bank_bp_no") or "")
        cp = cp_by_bp.get(d.get("counterparty_bp_no") or "")
        inst = existing.get(key)

        if inst is None:
            inst = Instrument(
                company_code=cc,
                deal_no=dn,
                kind=d["kind"],
                bg_type=d.get("bg_type"),
                bg_structure=d.get("bg_structure") or "DIRECT",
                product_type=d.get("product_type"),
                transaction_type=d.get("transaction_type"),
                direction=d["direction"],
                bank_id=bank.id if bank else None,
                bank_ref_no=d.get("bank_ref_no"),
                counterparty_id=cp.id if cp else None,
                amount=Decimal(str(d.get("amount") or 0)),
                original_amount=Decimal(str(d.get("amount") or 0)),
                currency=d.get("currency") or "INR",
                tolerance_pct=Decimal(str(d.get("tolerance_pct") or 0)),
                start_date=d.get("start_date") or as_of,
                end_date=d.get("end_date") or as_of,
                claim_expiry_date=d.get("claim_expiry_date"),
                latest_shipment_date=d.get("latest_shipment_date"),
                presentation_days=d.get("presentation_days"),
                usance_days=int(d.get("usance_days") or 0),
                maturity_date=d.get("maturity_date"),
                cancellation_date=d.get("cancellation_date"),
                release_date=d.get("release_date"),
                contract_end_date=d.get("contract_end_date"),
                place_of_expiry=d.get("place_of_expiry"),
                conditions_text=d.get("conditions_text"),
                profit_center=d.get("profit_center"),
                cost_center=d.get("cost_center"),
                business=d.get("business"),
                margin_pct=d.get("margin_pct"),
                commission_rate=d.get("commission_rate"),
                margin_fd_no=d.get("margin_fd_no"),
                lc_payment_type=d.get("lc_payment_type"),
                usance_base=d.get("usance_base"),
                confirmed=bool(d.get("confirmed")),
                revolving=bool(d.get("revolving")),
                revolve_count=d.get("revolve_count"),
                revolutions_used=int(d.get("revolutions_used") or 0),
                transferable=bool(d.get("transferable")),
                incoterm=d.get("incoterm"),
                first_demand=d.get("first_demand"),
                auto_renewal=bool(d.get("auto_renewal")),
                renewal_period_months=d.get("renewal_period_months"),
                non_renewal_notice_days=d.get("non_renewal_notice_days"),
                final_expiry_date=d.get("final_expiry_date"),
                claim_period_months=d.get("claim_period_months"),
                governing_rules=d.get("governing_rules"),
                e_bg=bool(d.get("e_bg")),
                nesl_ebg_id=d.get("nesl_ebg_id"),
                sfms_advised=bool(d.get("sfms_advised")),
                closed_reason=d.get("closed_reason"),
                created_by=d.get("created_by"),
                checked_by=d.get("checked_by"),
                activity_status=d.get("activity_status"),
                version_no=1,
                source=source,
                source_ref=d.get("source_ref"),
                source_missing=False,
            )
            session.add(inst)
            session.flush()
            session.add(InstrumentVersion(
                instrument_id=inst.id,
                version_no=1,
                change_type="CREATE",
                effective_date=inst.start_date,
                source=source,
                source_ref=d.get("source_ref"),
            ))
            existing[key] = inst
            inserted += 1
            versions_created += 1
        else:
            diffs: List[Tuple[str, Any, Any]] = []
            for f in TRACKED_VERSION_FIELDS:
                if f not in d or d[f] is None:
                    continue
                old_v = getattr(inst, f)
                new_v = d[f]
                if _str_val(old_v) != _str_val(new_v):
                    diffs.append((f, old_v, new_v))
                    setattr(inst, f, new_v)

            if diffs:
                inst.version_no = int(inst.version_no or 1) + 1
                before_map = {f: _str_val(ov) for f, ov, _ in diffs}
                after_map = {f: _str_val(nv) for f, _, nv in diffs}
                for f, ov, nv in diffs:
                    session.add(InstrumentVersion(
                        instrument_id=inst.id,
                        version_no=inst.version_no,
                        change_type=_change_type(f, ov, nv),
                        field=f,
                        old_value=_str_val(ov),
                        new_value=_str_val(nv),
                        effective_date=as_of,
                        source=source,
                        source_ref=d.get("source_ref"),
                    ))
                    versions_created += 1
                session.add(EventLog(
                    actor_type="PIPELINE",
                    actor_id=source,
                    instrument_id=inst.id,
                    entity="instrument",
                    entity_id=str(inst.id),
                    event_type="INSTRUMENT_VERSIONED",
                    before=before_map,
                    after=after_map,
                ))
                updated += 1

            # Update non-versioned reference attributes if provided
            if bank:
                inst.bank_id = bank.id
            if cp:
                inst.counterparty_id = cp.id
            for attr in ("profit_center", "cost_center", "business", "bg_type", "closed_reason", "cancellation_date", "release_date", "maturity_date", "created_by", "checked_by", "activity_status"):
                if d.get(attr) is not None:
                    setattr(inst, attr, d[attr])
            inst.source_missing = False
            inst.loaded_at = datetime.now(timezone.utc)

    missing_marked = 0
    if full_snapshot and deals:
        for key, inst in existing.items():
            if key not in seen_keys and inst.status not in ("CLOSED", "MISSING_IN_SAP"):
                prev_status = inst.status
                inst.source_missing = True
                # P0-09: Transition deleted-in-SAP deals out of ACTIVE so exposure is not overstated.
                inst.status = "MISSING_IN_SAP"
                missing_marked += 1
                session.add(EventLog(
                    actor_type="PIPELINE",
                    actor_id=source,
                    instrument_id=inst.id,
                    entity="instrument",
                    entity_id=str(inst.id),
                    event_type="DEAL_MISSING_IN_SAP",
                    before={"status": prev_status, "source_missing": False},
                    after={"status": "MISSING_IN_SAP", "source_missing": True},
                ))

    session.flush()
    return {
        "inserted": inserted,
        "updated": updated,
        "versions_created": versions_created,
        "duplicates_quarantined": duplicates_quarantined,
        "source_missing": missing_marked,
    }


def merge_flows(session: Session, flows: List[Dict[str, Any]], source: str) -> int:
    inst_by_deal = {i.deal_no: i for i in session.execute(select(Instrument)).scalars().all()}
    count = 0
    for f in flows:
        inst = inst_by_deal.get(f.get("deal_no") or "")
        if not inst:
            continue
        sap_fid = f.get("sap_flow_id")
        existing = session.execute(
            select(Flow).where(Flow.instrument_id == inst.id, Flow.sap_flow_id == sap_fid)
        ).scalar_one_or_none()
        amt = Decimal(str(f.get("amount") or 0))
        if existing is None:
            session.add(Flow(
                instrument_id=inst.id,
                sap_flow_id=sap_fid,
                flow_type=f.get("flow_type") or "OTHER",
                category=f.get("category") or "OTHER",
                update_type=f.get("update_type"),
                amount=amt,
                currency=f.get("currency") or "INR",
                amount_inr=amt if (f.get("currency") or "INR") == "INR" else None,
                due_date=f.get("due_date"),
                period_from=f.get("period_from"),
                period_to=f.get("period_to"),
                posted=bool(f.get("posted")),
                source=source,
                source_ref=f.get("source_ref"),
            ))
            count += 1
        else:
            existing.amount = amt
            existing.posted = bool(f.get("posted"))
            existing.due_date = f.get("due_date") or existing.due_date
    session.flush()
    return count


def merge_postings(session: Session, postings: List[Dict[str, Any]], source: str) -> int:
    inst_by_deal = {i.deal_no: i for i in session.execute(select(Instrument)).scalars().all()}
    flows_by_key: Dict[Tuple[int, str], int] = {
        (fl.instrument_id, fl.sap_flow_id): fl.id
        for fl in session.execute(select(Flow)).scalars().all()
        if fl.instrument_id and fl.sap_flow_id
    }
    existing_keys: Set[Tuple[str, int, Optional[int]]] = {
        (p.fi_doc_no, p.fiscal_year, p.line_no)
        for p in session.execute(select(FiPosting)).scalars().all()
    }
    count = 0
    for p in postings:
        doc_no = str(p.get("fi_doc_no") or "").strip()
        fyear = int(p.get("fiscal_year") or 0)
        line_no = p.get("line_no")
        if not doc_no or (doc_no, fyear, line_no) in existing_keys:
            continue
        inst = inst_by_deal.get(str(p.get("deal_no") or "").strip())
        if not inst:
            continue
        flow_id = flows_by_key.get((inst.id, str(p.get("sap_flow_id") or "").strip()))
        session.add(FiPosting(
            instrument_id=inst.id,
            flow_id=flow_id,
            fi_doc_no=doc_no,
            fiscal_year=fyear,
            line_no=line_no,
            gl_account=p.get("gl_account"),
            amount=Decimal(str(p.get("amount") or 0)),
            currency=p.get("currency") or "INR",
            tax_code=p.get("tax_code"),
            posting_date=p.get("posting_date"),
            reference_key=p.get("reference_key"),
            profit_center=p.get("profit_center"),
            source=source,
            source_ref=p.get("_source_ref") or p.get("source_ref"),
        ))
        existing_keys.add((doc_no, fyear, line_no))
        count += 1
    session.flush()
    return count


def merge_links(session: Session, rows: List[Dict[str, Any]], link_type: str) -> int:
    inst_by_deal = {i.deal_no: i for i in session.execute(select(Instrument)).scalars().all()}
    existing: Set[Tuple[int, str, str]] = {
        (l.instrument_id, l.link_type, l.ref_no)
        for l in session.execute(select(Link)).scalars().all()
        if l.instrument_id
    }
    count = 0
    for r in rows:
        inst = inst_by_deal.get(str(r.get("deal_no") or "").strip())
        ref_no = str(r.get("ref_no") or "").strip()
        if not inst or not ref_no:
            continue
        key = (inst.id, link_type, ref_no)
        if key in existing:
            continue
        session.add(Link(
            instrument_id=inst.id,
            link_type=link_type,
            ref_no=ref_no,
            ref_value_inr=r.get("ref_value_inr"),
            ref_party=r.get("ref_party"),
        ))
        existing.add(key)
        count += 1
    session.flush()
    return count
