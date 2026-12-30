"""Repeatable scale & latency benchmark for TradeDesk guardrails & sanitizer (2,000 deals).

Run:
    $env:PYTHONPATH = "services/engine"
    python scripts/benchmark_engine.py --deals 2000
"""

from __future__ import annotations

import argparse
import json
import time
import tracemalloc
from datetime import date, timedelta

from lcbg_engine.agents.guardrails import evaluate_guardrails
from lcbg_engine.agents.sanitize import sanitize_untrusted_document


def main() -> None:
    parser = argparse.ArgumentParser(description="Benchmark TradeDesk core guardrails & sanitizer")
    parser.add_argument("--deals", type=int, default=2000)
    args = parser.parse_args()

    base = date(2027, 3, 24)
    sample_doc = "MT760 BANK GUARANTEE\nRef: HDFC-BG-2027-001\nAmount: INR 50,000,000\nExpiry: 2027-09-30"

    tracemalloc.start()
    t0 = time.perf_counter()
    blocked = 0
    for i in range(args.deals):
        san = sanitize_untrusted_document(sample_doc, source=f"bg_{i}.pdf")
        res = evaluate_guardrails(
            {
                "kind": "ISSUED_BG" if i % 2 == 0 else "RECEIVED_BG",
                "request_amount_inr": 5_000_000 + (i % 50) * 1_000_000,
                "sublimit_headroom_inr": 40_000_000,
                "approver_role": "APPROVER",
                "expiry_date": (base + timedelta(days=90 + (i % 120))).isoformat(),
                "action": "CLOSE_BG" if i % 3 == 0 else "RELEASE_ADVANCE",
                "has_cancellation_advice": i % 4 != 0,
                "bank_verified": i % 5 != 0,
            }
        )
        if san.force_human_review or res["overall"] == "BLOCK":
            blocked += 1
    elapsed = time.perf_counter() - t0
    _, peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()

    report = {
        "deals": args.deals,
        "elapsed_seconds": round(elapsed, 4),
        "deals_per_second": round(args.deals / elapsed, 1) if elapsed > 0 else 0.0,
        "peak_memory_kb": round(peak / 1024.0, 1),
        "blocked_or_flagged": blocked,
    }
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
