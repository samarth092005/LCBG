"""LCBG Engine CLI — supports generate-dummy, dummy-report, run-pipeline, reconcile, send-alerts."""

from __future__ import annotations

import argparse
import json
import os
from datetime import date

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
    result = run_pipeline(
        as_of=as_of,
        source_mode=args.source,
        inbox_dir=args.inbox,
        database_url=args.db,
        statements_dir=args.statements,
    )
    print(json.dumps(result, indent=2, default=str))


def cmd_derive(args: argparse.Namespace) -> None:
    as_of = date.fromisoformat(args.as_of)
    result = derive_single_instrument(instrument_id=int(args.instrument), as_of=as_of, database_url=args.db)
    print(json.dumps(result, indent=2, default=str))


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
    p_run.add_argument("--source", choices=["excel", "odata"], default="excel")
    p_run.add_argument("--inbox", default="./data/inbox/sap")
    p_run.add_argument("--statements", default=None)
    p_run.add_argument("--db", default=None)
    p_run.set_defaults(func=cmd_run_pipeline)

    p_der = sub.add_parser("derive", help="Immediately re-derive a single instrument (party flow, status, checklist, alerts)")
    p_der.add_argument("--instrument", required=True, type=int)
    p_der.add_argument("--as-of", default=os.environ.get("AS_OF_DATE", "2027-03-24"))
    p_der.add_argument("--db", default=None)
    p_der.set_defaults(func=cmd_derive)

    p_rec = sub.add_parser("reconcile", help="Re-run reconciliation and alerts against existing DB data")
    p_rec.add_argument("--as-of", default=os.environ.get("AS_OF_DATE", "2027-03-24"))
    p_rec.add_argument("--db", default=None)
    p_rec.set_defaults(func=cmd_reconcile)

    p_al = sub.add_parser("send-alerts", help="Send alert digest email via SMTP (never to banks)")
    p_al.add_argument("--as-of", default=os.environ.get("AS_OF_DATE", "2027-03-24"))
    p_al.add_argument("--db", default=None)
    p_al.add_argument("--smtp-host", default=os.environ.get("SMTP_HOST", "localhost"))
    p_al.add_argument("--smtp-port", type=int, default=int(os.environ.get("SMTP_PORT", "1025")))
    p_al.add_argument("--dry-run", action="store_true")
    p_al.set_defaults(func=cmd_send_alerts)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
