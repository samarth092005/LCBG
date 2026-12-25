"""LCBG Engine CLI — supports generate-dummy, dummy-report, run-pipeline, reconcile, send-alerts."""

from __future__ import annotations

import argparse
import json
from datetime import date
from pathlib import Path

from lcbg_engine.dummy.generator import generate_dataset, write_dummy_bundle


def cmd_generate_dummy(args: argparse.Namespace) -> None:
    as_of = date.fromisoformat(args.as_of)
    data = write_dummy_bundle(args.out, as_of=as_of, seed=args.seed)
    print(f"Generated dummy bundle at {args.out}: {len(data['instruments'])} instruments, {len(data['statements'])} bank statements.")


def cmd_dummy_report(args: argparse.Namespace) -> None:
    as_of = date.fromisoformat(args.as_of)
    data = generate_dataset(as_of=as_of, seed=args.seed)
    print(f"=== LCBG Dummy Report (as_of={data['as_of']}, seed={data['seed']}) ===")
    print(f"Instruments: {len(data['instruments'])} | Counterparties: {len(data['counterparties'])} | Banks: {len(data['banks'])}")
    print("\n--- Bank Limit Utilisation ---")
    for row in data["bank_limits"]:
        if row["limit_type"] == "BG":
            print(f"  {row['bank_short']:6s} BG: used Rs {row['used_inr']/1e7:6.2f} cr / {row['sanctioned_inr']/1e7:6.2f} cr ({row['utilisation_pct']}%)")
    print(f"\n--- Planted Break Groups ({len(data['planted_breaks'])}) ---")
    for pb in data["planted_breaks"]:
        print(f"  #{pb['id']:2d} {pb['bank']:6s} {pb['type']}")
    print(f"\n--- Scenarios Mapped: {len(data['scenario_map'])} ---")
    print(", ".join(sorted(data["scenario_map"].keys())))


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

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
