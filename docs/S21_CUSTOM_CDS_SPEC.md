# S21 Read-Only Custom CDS Specification (Trade Finance Structure Fields)

**Status:** Proposal for ABAP team review — **ZERO writes to S21** (`GET` read-only only).

## Why Needed
Verified standard OData services on **S21 Client 200** (`C_FINTRANSACTIONMANAGE_CDS`, `FTR_POS_FLOWS_SRV`, `FTR_POSITION_VALUES_SRV`, `FTR_ALERTS_SRV`) expose deal headers, positions, flows, and TRM alerts, but the following Trade Finance **Structure tab** fields are not directly present on `C_FinTransactionManageResults`:
- Nominal Amount & Currency
- Start / Issue Date & Validity / End Date
- BG Claim Expiry Date
- LC Latest Shipment Date & Presentation Period (48)
- Tolerance % (39A)
- Place of Expiry & Time Zone
- Issuing / Advising Bank SWIFT & Legal Name

## Proposed Read-Only CDS View (`ZI_LCBG_Deal_ReadOnly`)
- Join `VTBFHA` (header) + `VTBFHAPO` (nominal flows) + Trade Finance extension fields (to be confirmed by TRM consultant during real-data week) + `BUT000` (counterparty / bank legal name).
- Filter strictly to `bukrs = '1000'` and product categories `850` (LC) / `860` (BG).
- Expose as **read-only OData V2/V4** (`@AccessControl.authorizationCheck: #CHECK`, **no** behavior definition / **no** CUD operations).
- Exclude internal FI reference keys from non-Finance roles.
