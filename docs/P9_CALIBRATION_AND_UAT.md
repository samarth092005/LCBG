# P9 — Real S21 Calibration & CFO Demo Checklist

**Status:** Ready — pending real LC/BG deals in S21 Client `200` (~1 week).

## 1. Real-Data Week Steps
- [ ] Run read-only `GET` extraction on `C_FINTRANSACTIONMANAGE_CDS`, `FTR_POS_FLOWS_SRV`, `FTR_ALERTS_SRV`.
- [ ] Generate **field-availability report** (`present / empty / missing`) using `build_field_availability_report()`.
- [ ] Confirm Structure-tab field locations with TRM consultant (`docs/S21_CUSTOM_CDS_SPEC.md`).
- [ ] Confirm `ZBANKIQ_I_EBS_LINES_CDS` vs file-upload bank statement source with Finance.
- [ ] Switch confirmed fields from `SIMULATED` to `SAP` provenance badges.
- [ ] Log any unknown codes/empty fields/status quirks as calibration issues.

## 2. CFO Demo Story (5 Minutes)
1. **NFB limit headroom released** from closing dead/expired BGs.
2. **Commission & margin FD freed** with exact `₹` impact.
3. **Audit tie-out (`RC-1..RC-5`)**: TRM vs FI vs Bank Outstanding statement.
4. **One Import LC journey** with planted discrepancy caught by fixed rules.
5. **One fake received BG stop** blocked before PO advance release.

## 3. UAT Sign-Off
- [ ] Treasury Head validates expiry, claim-period, and `R11` closure logic.
- [ ] Finance validates `RC-1..RC-5` tie-out and FI posting visibility.
- [ ] Basis confirms zero write calls / zero transports generated.
