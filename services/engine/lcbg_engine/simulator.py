"""Phase 2 — TradeVault Simulator (default data source matching the S21 data contract).

Day-by-day clock, deterministic scenario timelines, fault injection & ground-truth JSON.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Any, Dict, List, Optional


@dataclass
class SimEvent:
    day: int
    event_type: str
    payload: Dict[str, Any] = field(default_factory=dict)


@dataclass
class ScenarioScript:
    script_id: str
    kind: str  # IMPORT_LC | ISSUED_BG | RECEIVED_BG
    deal_no: str
    bank_ref_no: str
    amount_inr: float
    events: List[SimEvent]
    faults: List[str] = field(default_factory=list)


def default_scripts() -> List[ScenarioScript]:
    """Core TradeVault demo scripts covering LC discrepancy/gpi, BG closure, and fake received BG."""
    return [
        ScenarioScript(
            script_id="SIM-LC-01",
            kind="IMPORT_LC",
            deal_no="3000009001",
            bank_ref_no="HDFC-LC-2027-9001",
            amount_inr=20_000_000,
            events=[
                SimEvent(0, "PO_LINKED"),
                SimEvent(2, "LC_ISSUED", {"bank_ref_no": "HDFC-LC-2027-9001"}),
                SimEvent(20, "SHIPPED"),
                SimEvent(28, "DOCS_PRESENTED", {"invoice_amount": 20_400_000, "max_drawable": 20_000_000, "insurance_pct": 110, "presentation_days_after_ship": 8, "lc_f48_days": 21, "lc_ref_present": True}),
                SimEvent(31, "DISCREPANCY_WAIVED"),
                SimEvent(33, "BANK_DEBITED"),
                SimEvent(36, "GPI_CREDITED"),
                SimEvent(40, "BOE_SUBMITTED"),
            ],
            faults=["INVOICE_OVER_TOLERANCE", "GPI_DELAY"],
        ),
        ScenarioScript(
            script_id="SIM-BG-01",
            kind="ISSUED_BG",
            deal_no="3000009002",
            bank_ref_no="ICICI-BG-2027-9002",
            amount_inr=60_000_000,
            events=[
                SimEvent(0, "BG_REQUESTED"),
                SimEvent(2, "BG_ISSUED", {"claim_after_or_equal_validity": True}),
                SimEvent(365, "VALIDITY_PASSED"),
                SimEvent(395, "CLAIM_ENDED"),
                SimEvent(410, "CANCEL_ADVICE_UPLOADED", {"advice_ref_matches": False}),
                SimEvent(415, "CANCEL_ADVICE_UPLOADED", {"advice_ref_matches": True}),
                SimEvent(418, "MARGIN_RELEASED"),
            ],
            faults=["WRONG_CANCEL_REF"],
        ),
        ScenarioScript(
            script_id="SIM-RBG-01",
            kind="RECEIVED_BG",
            deal_no="3000009003",
            bank_ref_no="SBI-RBG-2027-9003",
            amount_inr=15_000_000,
            events=[
                SimEvent(0, "BG_RECEIVED"),
                SimEvent(3, "BANK_VERIFICATION_RESPONSE", {"bank_confirmed": False}),
            ],
            faults=["FAKE_RECEIVED_BG"],
        ),
    ]


class SimulatorClock:
    """Deterministic day-by-day simulator returning state + S21-shaped facts on any day."""

    def __init__(self, script: ScenarioScript, start_date: date = date(2027, 1, 1)) -> None:
        self.script = script
        self.start_date = start_date
        self.day = 0

    def state_at_day(self, day: int) -> Dict[str, Any]:
        self.day = day
        as_of = self.start_date + timedelta(days=day)
        seen = [e for e in self.script.events if e.day <= day]
        types = {e.event_type for e in seen}
        latest_inputs: Dict[str, Any] = {}
        for e in seen:
            latest_inputs.update(e.payload)

        return {
            "script_id": self.script.script_id,
            "kind": self.script.kind,
            "deal_no": self.script.deal_no,
            "bank_ref_no": self.script.bank_ref_no if ("LC_ISSUED" in types or "BG_ISSUED" in types or "BG_RECEIVED" in types) else None,
            "amount_inr": self.script.amount_inr,
            "as_of": as_of.isoformat(),
            "day": day,
            "events_seen": sorted(types),
            "inputs": latest_inputs,
            "simulated": True,
        }

    def run_all(self) -> List[Dict[str, Any]]:
        days = sorted({e.day for e in self.script.events})
        return [self.state_at_day(d) for d in days]


def write_sim_inbox(
    out_dir: str | Any,
    *,
    scripts: Optional[List[ScenarioScript]] = None,
    as_of_day: int = 30,
    start_date: date = date(2027, 1, 1),
) -> Dict[str, str]:
    """Write deterministic simulator outputs (S21-shaped CSV + ground-truth JSON) into data/inbox/sim/."""
    import csv
    import json
    from pathlib import Path

    target = Path(out_dir)
    target.mkdir(parents=True, exist_ok=True)
    chosen = scripts if scripts is not None else default_scripts()

    states: List[Dict[str, Any]] = []
    for s in chosen:
        clk = SimulatorClock(s, start_date=start_date)
        states.append(clk.state_at_day(as_of_day))

    csv_path = target / f"sim_deals_day_{as_of_day}.csv"
    with csv_path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(
            f,
            fieldnames=["script_id", "deal_no", "bank_ref_no", "kind", "amount_inr", "as_of", "events_seen"],
        )
        writer.writeheader()
        for st in states:
            writer.writerow({
                "script_id": st["script_id"],
                "deal_no": st["deal_no"],
                "bank_ref_no": st["bank_ref_no"] or "",
                "kind": st["kind"],
                "amount_inr": st["amount_inr"],
                "as_of": st["as_of"],
                "events_seen": "|".join(st["events_seen"]),
            })

    truth_path = target / f"ground_truth_day_{as_of_day}.json"
    truth_path.write_text(
        json.dumps(
            {
                "as_of": (start_date + timedelta(days=as_of_day)).isoformat(),
                "day": as_of_day,
                "simulated": True,
                "deals": states,
            },
            indent=2,
        ),
        encoding="utf-8",
    )
    return {"csv": str(csv_path), "ground_truth": str(truth_path)}
