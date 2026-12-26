# SAP S21 Connection — Setup Guide (prepared, switched off)

The portal reads S21 **read-only**. The connector is built and tested against a mock SAP server, but stays **off** until the switches in `.env` are set. Nothing in this connector can write to SAP: only HTTP GET is possible, no CSRF token is fetched, and any other method raises `ReadOnlyViolation`.

## 1. What is in the repo

| File | Purpose |
| --- | --- |
| `config/s21_connection.yaml` | Which datasets to read, from which OData service/entity set, and how SAP fields map to our columns. No secrets. |
| `.env.example` → `.env` | URL, client, technical user, password, switches. `.env` is git-ignored; the repo is public, so never commit it. |
| `services/engine/lcbg_engine/connectors/s21/` | `config.py` (settings + safety checks), `client.py` (GET-only HTTP, paging, retries), `extract.py` (map rows → CSV files the existing loader reads) |
| `services/engine/tests/test_s21_connector.py` | 9 tests with a local mock S21 (off by default, GET only, filters, paging, dates, loader compatibility) |
| CLI | `lcbg s21-check`, `lcbg s21-pull`, `lcbg run-pipeline --source s21` |

The pipeline is unchanged: S21 rows are written as `deals_s21_<date>.csv`, `flows_s21_<date>.csv`, … into `data/inbox/s21/`, and the normal loader processes them exactly like manual SAP exports. `data/` is git-ignored, so live data never reaches GitHub.

## 2. What to ask Basis (one request, not one SU53 at a time)

1. **Technical user** `LCBG_READ` (type *System* or *Communication*, not a dialog user, not a personal login).
2. **Role** `Z_LCBG_READONLY` with only:
   - `S_SERVICE` for the OData service(s) below;
   - display authorisations behind the CDS views (TRM: `T_DEAL_PD` / `T_DEAL_DP` with activity **03 display** only; FI: `F_BKPF_BUK` activity 03; BP display; bank statement display);
   - company code 1000 only;
   - **no** SAP_ALL, no activity 01/02 (create/change), no settlement.
3. Gateway: the service registered in `/IWFND/MAINT_SERVICE` (OData v2) or published as an OData v4 service binding.
4. The HTTPS URL, sap-client number, and the company's root CA certificate (if internal).
5. Network: which server the portal runs on, and that it can reach S21 on the HTTPS port.

Authorisation object names differ between systems; Basis confirms the final list. The rule stays the same: **display only**.

## 3. What to ask the ABAP team

One read-only OData service, `ZLCBG_TRADEFIN_SRV`, built on CDS views (names are suggestions; change `s21_connection.yaml` if they choose others):

| Entity set | Suggested CDS | Based on | Key fields |
| --- | --- | --- | --- |
| `DealSet` | `ZC_LCBG_DEAL` | VTBFHA + Trade Finance structure tables | CompanyCode, TransactionNo, ProductType, TransactionType, ExternalRef (LC/BG no.), PartnerBank, PartnerCounterparty, NominalAmount, Currency, StartDate, EndDate, ClaimExpiryDate, LatestShipmentDate, TolerancePct, PlaceOfExpiry, AdditionalText, ProfitCenter, CostCenter, ActivityStatus, CreatedBy, CheckedBy, ChangedOn |
| `FlowSet` | `ZC_LCBG_FLOW` | VTBFHAPO (TPM13) | TransactionNo, FlowSeq, FlowType, UpdateType, Amount, Currency, DueDate, PeriodFrom, PeriodTo, Posted |
| `PostingSet` | `ZC_LCBG_POSTING` | ACDOCA / TPM20 link | TransactionNo, FlowSeq, DocumentNumber, FiscalYear, LineItem, GLAccount, AmountInCompanyCodeCurrency, Currency, TaxCode, PostingDate, ReferenceKey, ProfitCenter |
| `ActivitySet` | `ZC_LCBG_ACTIVITY` | VTBFHAZU / I_FINTRANSACTIVITY | TransactionNo, ActivityNo, ActivityCategory, ActivityStatus, CreatedBy, CreatedOn, ChangedOn |
| `PartnerSet` | `ZC_LCBG_PARTNER` | BUT000 / BUT100 / BUT0BK (roles TR0151 bank, TR0150 counterparty) | BusinessPartner, OrganizationName, Role, Street, City, Country, SwiftCode, BankKey, Supplier, Customer |
| `PurchaseOrderLinkSet` | `ZC_LCBG_POLINK` | EKKO + agreed LC/BG link field | TransactionNo, PurchaseOrder, NetValue, SupplierName |
| `SalesOrderLinkSet` | `ZC_LCBG_SOLINK` | VBAK + link field | TransactionNo, SalesOrder, NetValue, CustomerName |
| `ExchangeRateSet` | `ZC_LCBG_FXRATE` | TCURR (rate type M) | FromCurrency, ValidFrom, ExchangeRate, RateType |
| `BankStatementItemSet` | `ZC_LCBG_BANKSTMT` | FEBKO / FEBEP (only if statements are imported via FF_5 / camt.053) | HouseBank, StatementNo, StatementDate, ValueDate, Amount, Currency, DebitCredit, NoteToPayee, BankReference |

Requirements for every entity set: read-only (no create/update/delete handlers), `$filter` on CompanyCode/ProductType/ChangedOn, `$select`, paging with `$top`/`$skip` (or server-side `__next`), JSON format, dates as Edm.DateTime.

If OData isn't possible, the fallback already works: SE16N/ALV exports saved as Excel into `data/inbox/sap/` with the column names in `config/sap_columns.yaml`.

## 4. Switching it on (later)

```bash
cp .env.example .env              # fill S21_* values; keep S21_ENABLED=false for now
cd services/engine

# 1. See exactly what would be requested — no network call
python -m lcbg_engine.cli s21-pull --dry-run

# 2. When Basis confirms the user is display-only:
#    set S21_ENABLED=true and S21_READ_ONLY_ACK=true in .env
python -m lcbg_engine.cli s21-check                     # $metadata only, no business data

# 3. First real read: 5 rows per dataset, deals and flows only
python -m lcbg_engine.cli s21-pull --only deals,flows --max-rows 5

# 4. Compare those rows with FTR_EDIT / TPM13 / TPM20 in SAP GUI with the TRM consultant

# 5. Full read + processing into the database
python -m lcbg_engine.cli run-pipeline --source s21 --inbox ./data/inbox/s21
```

## 5. Rules for anyone (or any agent) using the connection

- Use only the technical user from `.env`; never a personal login.
- Never add POST/PUT/PATCH/DELETE, BAPI, RFC write or CSRF code to this connector.
- Never commit `.env` or anything under `data/`.
- Start with `--max-rows 5`, compare with SAP screens, then widen.
- Any 401/403 → send the error to Basis; don't ask for wider roles than display.
