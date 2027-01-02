# Why the 216 random deals become 100 curated scenarios

| | 216 random deals (today) | 100 curated scenarios (new) |
|---|---|---|
| How they are made | Loops with random amounts, dates and types (`rng.choice`) | One row per scenario in config/demo_scenarios.yaml |
| What a deal is for | Fill the register; tagged with rule/test codes (SC-B1, BG-44, LC-09) | Proves one business situation, e.g. "BG past validity, still in claim period, still costing commission" |
| Status | Warnings stored as status: Expiring soon, Payment due, Overdue for closure | Status from the brief's model (Requested ... Closed) + a separate attention flag |
| Story | Numbers look real, but you cannot say why a deal is there | Each row says what the demo shows, whose move it is and the next status |
| Documents | Same 1-2 placeholder PDFs, unreadable (ASCII85) | Per scenario: correct documents and a deliberately wrong one with a named error |
| Expected result | None written down, so a bug cannot be told from a feature | Start status, flag, rules and next status written down, so tests check all 100 |
| Repeatable | Same seed, but one code change reshuffles everything | Stable IDs S001-S100; reset returns exactly the same set |
| Future | Thrown away when S21 data comes | Stays as the regression set and training/demo environment after go-live |

## Why this is right for the future
Live S21 deals will go through exactly the same pipeline, import checks, status model and journeys. The 100 scenarios are the test cases that prove those pieces before real data arrives, and keep proving them afterwards (every release runs them). When a live LC behaves unexpectedly, you find the scenario closest to it and compare.

The types you had in the 216 (expiring soon, invoked, active, dead, to be paid, requested) are all still there, as statuses or flags:

| Old label | Where it is now | Scenarios |
|---|---|---|
| Expiring soon | Flag "Expires in 30/15/7 days, no decision" / "Expiry in 15 days, unused balance" | S039, S062-S064 |
| Invoked | Status Invoked | S075, S076 |
| Active | Status Active (about a third of the set, quiet cases) | many |
| Dead / overdue for closure | Flag "Past claim expiry, still open" / "Past validity, inside claim period" | S069, S070 |
| To be paid / payment due | Status Utilised + flag "Usance due in 7 days, no funding" | S024, S025 |
| Requested | Status Requested / In approval | S001, S002, S006-S008, S051-S053, S057 |
| Closed | Status Closed | S050, S073, S089, S091, S092 |
| Linked deals | Same PO / SO across several instruments | S093-S096 |

## Groups (10 x 10)
1 Import LC request and issuance · 2 shipment and documents · 3 discrepancy, acceptance, payment · 4 amendments and special types · 5 export and inland LC · 6 issued BG issuance · 7 issued BG lifecycle and expiry · 8 BG release, closure, invocation · 9 received BG verification · 10 closed, linked deals and reconciliation.

Mix: 42 import LC, 8 export LC, 2 inland LC, 1 SBLC, 35 issued BG, 12 received BG. All 15 statuses and rules R01-R14 appear.
