# Rule sign-off sheet (Treasury head)
Company: ______  Date: ______  Signed by: ______

| Rule | What it checks | Value we use | Treasury value | Severity (block / warn / review) | OK? |
|---|---|---|---|---|---|
| R01 | Amount + utilisation <= facility limit per bank and type | Sanctioned limits | | Block | |
| R02 | Name matches contract / PO / BP exactly | Exact, suffix matters | | Block until confirmed | |
| R03 | LC expiry >= latest shipment + presentation period | 21 days | | Block | |
| R04 | BG validity >= contract end + DLP; claim expiry set and later | Claim period ___ days | | Block | |
| R05 | Margin % and commission = sanction | Per bank table | | Warn | |
| R06 | Drawdown <= face value x (1 + tolerance) | 39A | | Block | |
| R07 | Late / discrepant documents -> waiver gate; decision in ___ banking days | 2 | | Gate | |
| R08 | Amendment effective on beneficiary acceptance | | | Hold | |
| R09 | Extend-or-release alert days before expiry | 30 / 15 / 7 | | Escalate | |
| R10 | Received BG verified before PO advance; within ___ working days | 5 | | Block | |
| R11 | BG closes only with bank cancellation advice or original | | | Block | |
| R12 | BoE within ___ days of payment; EDPMS within ___ months | 180 / 9 | | Warn, escalate | |
| R13 | DoA bands (see OWNERS_AND_DOA.md) | | | Block | |
| R14 | FX revaluation at period end | Month-end RBI rate | | Report | |
| R15 | SAP write only after clean TESTRUN | | | Block | |
| Alert | Limit utilisation warning level | 90% | | Warn | |
| Closure | Evidence list for closure | Cancellation advice, margin credit, commission stop, FI reversal, BoE (LC) | | | |
