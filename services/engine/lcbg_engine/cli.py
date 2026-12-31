"""LCBG Engine CLI — supports generate-dummy, dummy-report, run-pipeline, reconcile, send-alerts."""

from __future__ import annotations

import argparse
import json
import os
from datetime import date
from pathlib import Path

from lcbg_engine.dummy.generator import generate_dataset, write_dummy_bundle
from lcbg_engine.pipeline import derive_single_instrument, run_pipeline, run_reconcile_only, send_alerts


def cmd_generate_dummy(args: argparse.Namespace) -> None:
    as_of = date.fromisoformat(args.as_of)
    data = write_dummy_bundle(args.out, as_of=as_of, seed=args.seed)
    print(
        f"Generated dummy bundle at {args.out}: "
        f"{len(data['instruments'])} instruments, {len(data['flows'])} flows, "
        f"{len(data['postings'])} postings, {len(data['statements'])} bank statements."
    )


def cmd_dummy_report(args: argparse.Namespace) -> None:
    as_of = date.fromisoformat(args.as_of)
    data = generate_dataset(as_of=as_of, seed=args.seed)
    print(f"=== LCBG Dummy Report (as_of={data['as_of']}, seed={data['seed']}) ===")
    print(f"Instruments: {len(data['instruments'])} | Counterparties: {len(data['counterparties'])} | Banks: {len(data['banks'])}")
    print(f"Flows: {len(data['flows'])} | FI Postings: {len(data['postings'])}")
    print("\n--- Bank Limit Utilisation ---")
    for row in data["bank_limits"]:
        if row["limit_type"] == "BG":
            print(f"  {row['bank_short']:6s} BG: used Rs {row['used_inr']/1e7:6.2f} cr / {row['sanctioned_inr']/1e7:6.2f} cr ({row['utilisation_pct']}%)")
    print(f"\n--- Planted Break Groups ({len(data['planted_breaks'])}) ---")
    for pb in data["planted_breaks"]:
        print(f"  #{pb['id']:2d} {pb['bank']:6s} {pb['type']}")
    print(f"\n--- Scenarios Mapped: {len(data['scenario_map'])} ---")
    print(", ".join(sorted(data["scenario_map"].keys())))


def cmd_run_pipeline(args: argparse.Namespace) -> None:
    as_of = date.fromisoformat(args.as_of)
    source = args.source
    if source == "s21":
        # Pull from S21 (GET only) into the inbox as CSV, then run the normal file pipeline.
        from lcbg_engine.connectors.s21 import load_settings, pull_all

        summary = pull_all(load_settings(), args.inbox, since=getattr(args, "since", None), as_of=args.as_of)
        print(json.dumps({"s21_pull": summary}, indent=2, default=str))
        source = "excel"
    result = run_pipeline(
        as_of=as_of,
        source_mode=source,
        inbox_dir=args.inbox,
        database_url=args.db,
        statements_dir=args.statements,
    )
    print(json.dumps(result, indent=2, default=str))


def cmd_derive(args: argparse.Namespace) -> None:
    as_of = date.fromisoformat(args.as_of)
    result = derive_single_instrument(instrument_id=int(args.instrument), as_of=as_of, database_url=args.db)
    print(json.dumps(result, indent=2, default=str))


def cmd_s21_check(args: argparse.Namespace) -> None:
    """Validate S21 config and call $metadata of each service (no business data is read)."""
    from lcbg_engine.connectors.s21 import S21ReadOnlyClient, load_settings

    st = load_settings(args.config)
    print(json.dumps({"settings": st.redacted()}, indent=2))
    st.require_enabled()
    cli = S21ReadOnlyClient(st)
    seen = set()
    results = {}
    for ds in st.datasets.values():
        if ds.service in seen:
            continue
        seen.add(ds.service)
        try:
            cli.check_metadata(ds)
            results[ds.service] = "OK"
        except Exception as e:  # noqa: BLE001
            results[ds.service] = f"FAILED: {e}"
    print(json.dumps({"metadata": results}, indent=2))


def cmd_s21_pull(args: argparse.Namespace) -> None:
    """Read S21 datasets (GET only) and write CSV files into the inbox."""
    from lcbg_engine.connectors.s21 import load_settings, pull_all

    st = load_settings(args.config)
    only = [x.strip() for x in args.only.split(",")] if args.only else None
    summary = pull_all(st, args.out, since=args.since, only=only, max_rows=args.max_rows, dry_run=args.dry_run, as_of=getattr(args, "as_of", None))
    print(json.dumps(summary, indent=2, default=str))


def cmd_reconcile(args: argparse.Namespace) -> None:
    as_of = date.fromisoformat(args.as_of)
    result = run_reconcile_only(as_of=as_of, database_url=args.db)
    print(json.dumps(result, indent=2, default=str))


def cmd_send_alerts(args: argparse.Namespace) -> None:
    as_of = date.fromisoformat(args.as_of)
    result = send_alerts(
        as_of=as_of,
        database_url=args.db,
        smtp_host=args.smtp_host,
        smtp_port=args.smtp_port,
        dry_run=args.dry_run,
    )
    print(json.dumps(result, indent=2, default=str))


def cmd_s21_fields(args: argparse.Namespace) -> None:
    """Print field-availability report (PRESENT / PARTIAL / MISSING) for a local CSV export (no network call)."""
    import csv
    from lcbg_engine.connectors.s21.helpers import build_field_availability_report
    csv_path = Path(args.csv)
    if not csv_path.exists():
        print(f"CSV not found: {csv_path}")
        return
    with csv_path.open("r", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    fields = list(rows[0].keys()) if rows else []
    rep = build_field_availability_report(rows, fields)
    print(json.dumps({"file": str(csv_path), "rows": len(rows), "fields": rep}, indent=2))


def cmd_sap_check(args: argparse.Namespace) -> None:
    """Check status of the selected SAP adapter (onprem_s21 | public_cloud | excel_fallback)."""
    from lcbg_engine.connectors.adapter import get_sap_adapter

    adapter = get_sap_adapter(args.edition, config_path=args.config, inbox_dir=args.inbox)
    print(json.dumps(adapter.status(), indent=2, default=str))


def cmd_sap_pull(args: argparse.Namespace) -> None:
    """Pull read-only data using the selected SAP adapter."""
    from lcbg_engine.connectors.adapter import get_sap_adapter

    adapter = get_sap_adapter(args.edition, config_path=args.config, inbox_dir=args.out)
    only = [x.strip() for x in args.only.split(",")] if args.only else None
    result = adapter.pull(
        args.out,
        since=args.since,
        only=only,
        max_rows=args.max_rows,
        dry_run=args.dry_run,
        as_of=getattr(args, "as_of", None),
    )
    print(json.dumps(result, indent=2, default=str))


def cmd_email_intake(args: argparse.Namespace) -> None:
    """Scan watched folder / email intake and stage valid files for human review."""
    from lcbg_engine.intake import load_intake_settings, run_email_intake

    settings = load_intake_settings(
        inbox_dir=args.inbox,
        queue_dir=args.queue,
        provider=args.provider,
    )
    result = run_email_intake(settings, dry_run=args.dry_run)
    print(json.dumps(result, indent=2, default=str))


def cmd_dlq_list(args: argparse.Namespace) -> None:
    """List failed background jobs in the dead-letter queue."""
    from lcbg_engine.ops import list_dlq

    entries = list_dlq(status=args.status, dlq_path=args.path)
    print(json.dumps({"count": len(entries), "entries": entries}, indent=2, default=str))


def cmd_dlq_retry(args: argparse.Namespace) -> None:
    """Reset a DLQ job back to RETRYING status."""
    from lcbg_engine.ops import retry_dlq_job

    entry = retry_dlq_job(args.id, dlq_path=args.path)
    if entry is None:
        print(json.dumps({"error": f"DLQ job not found: {args.id}"}, indent=2))
        return
    print(json.dumps(entry, indent=2, default=str))


def cmd_retention_check(args: argparse.Namespace) -> None:
    """Run dry-run data retention check (never deletes audit data)."""
    from lcbg_engine.ops import check_retention

    result = check_retention(queue_dir=args.queue, yaml_path=args.config)
    print(json.dumps(result, indent=2, default=str))


def main() -> None:
    parser = argparse.ArgumentParser(prog="lcbg", description="LC & BG Reconciliation Control Tower Engine")
    sub = parser.add_subparsers(dest="command", required=True)

    p_gen = sub.add_parser("generate-dummy", help="Generate deterministic SAP-shaped dummy dataset")
    p_gen.add_argument("--as-of", default="2027-03-24")
    p_gen.add_argument("--seed", type=int, default=42)
    p_gen.add_argument("--out", default="./data/inbox/sap")
    p_gen.set_defaults(func=cmd_generate_dummy)

    p_rep = sub.add_parser("dummy-report", help="Print realism & coverage report for dummy data")
    p_rep.add_argument("--as-of", default="2027-03-24")
    p_rep.add_argument("--seed", type=int, default=42)
    p_rep.set_defaults(func=cmd_dummy_report)

    p_run = sub.add_parser("run-pipeline", help="Run the 9-step LCBG processing pipeline into the database")
    p_run.add_argument("--as-of", default=os.environ.get("AS_OF_DATE", "2027-03-24"))
    p_run.add_argument("--source", choices=["excel", "s21"], default="excel",
                       help="excel = files in inbox; s21 = pull from SAP S21 (read-only) first, then process")
    p_run.add_argument("--since", default=None, help="S21 delta: only rows changed on/after YYYY-MM-DD")
    p_run.add_argument("--inbox", default="./data/inbox/sap")
    p_run.add_argument("--statements", default=None)
    p_run.add_argument("--db", default=None)
    p_run.set_defaults(func=cmd_run_pipeline)

    p_der = sub.add_parser("derive", help="Immediately re-derive a single instrument (party flow, status, checklist, alerts)")
    p_der.add_argument("--instrument", required=True, type=int)
    p_der.add_argument("--as-of", default=os.environ.get("AS_OF_DATE", "2027-03-24"))
    p_der.add_argument("--db", default=None)
    p_der.set_defaults(func=cmd_derive)

    p_chk = sub.add_parser("s21-check", help="Check S21 connection settings and service metadata (no business data)")
    p_chk.add_argument("--config", default=None, help="Path to s21_connection.yaml")
    p_chk.set_defaults(func=cmd_s21_check)

    p_pull = sub.add_parser("s21-pull", help="Read S21 datasets (GET only) into CSV files in the inbox")
    p_pull.add_argument("--config", default=None)
    p_pull.add_argument("--out", default="./data/inbox/s21", help="Keep S21 files apart from dummy files")
    p_pull.add_argument("--since", default=None, help="Delta: rows changed on/after YYYY-MM-DD")
    p_pull.add_argument("--only", default=None, help="Comma-separated dataset names, e.g. deals,flows")
    p_pull.add_argument("--max-rows", type=int, default=None, help="Limit rows per dataset (first test: 5)")
    p_pull.add_argument("--dry-run", action="store_true", help="Show what would be requested; no network call")
    p_pull.set_defaults(func=cmd_s21_pull)

    p_flds = sub.add_parser("s21-fields", help="Print PRESENT/PARTIAL/MISSING field report for an S21 CSV export")
    p_flds.add_argument("--csv", required=True, help="Path to local S21 CSV file")
    p_flds.set_defaults(func=cmd_s21_fields)

    p_sap_chk = sub.add_parser("sap-check", help="Check status of dual-mode SAP adapter (onprem_s21 | public_cloud | excel_fallback)")
    p_sap_chk.add_argument("--edition", default=None, help="Override SAP_EDITION env var")
    p_sap_chk.add_argument("--config", default=None, help="Optional YAML config path")
    p_sap_chk.add_argument("--inbox", default="./data/inbox/sap", help="Inbox dir for excel_fallback")
    p_sap_chk.set_defaults(func=cmd_sap_check)

    p_sap_pull = sub.add_parser("sap-pull", help="Pull read-only data via dual-mode SAP adapter")
    p_sap_pull.add_argument("--edition", default=None, help="Override SAP_EDITION env var")
    p_sap_pull.add_argument("--config", default=None)
    p_sap_pull.add_argument("--out", default="./data/inbox/sap")
    p_sap_pull.add_argument("--since", default=None)
    p_sap_pull.add_argument("--only", default=None)
    p_sap_pull.add_argument("--max-rows", type=int, default=None)
    p_sap_pull.add_argument("--dry-run", action="store_true")
    p_sap_pull.set_defaults(func=cmd_sap_pull)

    p_em = sub.add_parser("email-intake", help="Stage bank advice / LC / BG files for human review (never auto-commits)")
    p_em.add_argument("--provider", default=None, help="folder | imap | graph")
    p_em.add_argument("--inbox", default=None, help="Watched drop folder (default: ./data/inbox/email)")
    p_em.add_argument("--queue", default=None, help="Queue dir (default: ./data/intake_queue)")
    p_em.add_argument("--dry-run", action="store_true")
    p_em.set_defaults(func=cmd_email_intake)

    p_dlq_l = sub.add_parser("dlq-list", help="List dead-letter queue job entries")
    p_dlq_l.add_argument("--status", default=None, help="RETRYING | DEAD_LETTER | RESOLVED")
    p_dlq_l.add_argument("--path", default="./data/intake_queue/dlq.json")
    p_dlq_l.set_defaults(func=cmd_dlq_list)

    p_dlq_r = sub.add_parser("dlq-retry", help="Mark a DLQ job for retry")
    p_dlq_r.add_argument("--id", required=True, help="DLQ job_id")
    p_dlq_r.add_argument("--path", default="./data/intake_queue/dlq.json")
    p_dlq_r.set_defaults(func=cmd_dlq_retry)

    p_ret = sub.add_parser("retention-check", help="Dry-run data retention policy check (zero deletions)")
    p_ret.add_argument("--queue", default="./data/intake_queue")
    p_ret.add_argument("--config", default=None)
    p_ret.set_defaults(func=cmd_retention_check)


    p_rec = sub.add_parser("reconcile", help="Re-run reconciliation and alerts against existing DB data")
    p_rec.add_argument("--as-of", default=os.environ.get("AS_OF_DATE", "2027-03-24"))
    p_rec.add_argument("--db", default=None)
    p_rec.set_defaults(func=cmd_reconcile)

    p_al = sub.add_parser("send-alerts", help="Send alert digest email via SMTP (never to banks)")
    p_al.add_argument("--as-of", default=os.environ.get("AS_OF_DATE", date.today().isoformat()))
    p_al.add_argument("--db", default=None)
    p_al.add_argument("--smtp-host", default=os.environ.get("SMTP_HOST", "localhost"))
    p_al.add_argument("--smtp-port", type=int, default=int(os.environ.get("SMTP_PORT", "1025")))
    p_al.add_argument("--digest", action="store_true", help="Send daily alert digest")
    p_al.add_argument("--weekly", action="store_true", help="Send weekly executive summary")
    p_al.add_argument("--dry-run", action="store_true")
    p_al.set_defaults(func=cmd_send_alerts)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
