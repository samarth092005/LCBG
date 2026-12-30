# TradeVault — SAP BTP ↔ S21 Deployment & Connectivity Guide

> **Safety Rule:** Always connect BTP to SAP S21 using a dedicated **display-only** technical user (`LCBG_READ`, `ACTVT=03`, `S_SERVICE` only). **Never** store `int_samarth` (`SAP_ALL`) credentials in BTP Destinations or Git.

---

## 1. Architecture Flow

```text
User Browser (HTTPS)
   │
   ▼
SAP BTP App Router (approuter/xs-app.json + XSUAA JWT)
   ├── /            → TradeVault React Web UI (HTML5 Repo)
   └── /api/v1/*    → tradevault-api (NestJS) → PostgreSQL DB
                                 │
                                 ▼
                    tradevault-engine (Python)
                                 │
                                 ▼
        BTP Destination: S21_TRADEFIN_READONLY (BasicAuth: LCBG_READ)
                                 │
                                 ▼
        SAP Cloud Connector (on-prem LAN tunnel — zero inbound ports)
                                 │
                                 ▼
        SAP S21 Client 200 (192.168.1.55:44300, /sap/opu/odata/sap/*)
```

---

## 2. Cloud Connector Setup (On-Prem LAN)

1. Install **SAP Cloud Connector** on a machine inside the S21 network (`192.168.1.x`).
2. Add BTP Subaccount (region host + subaccount ID + admin login).
3. **Cloud To On-Premise → Mapping Virtual To Internal System:**
   - **Back-end Type:** `ABAP System`
   - **Protocol:** `HTTPS`
   - **Internal Host:** `192.168.1.55` | **Internal Port:** `44300`
   - **Virtual Host:** `s21.internal` | **Virtual Port:** `44300`
   - **Principal Type:** `None`
4. **Resources (Path Prefix — Strictly Read-Only Paths):**
   - `/sap/opu/odata/sap/C_FINTRANSACTIONMANAGE_CDS`
   - `/sap/opu/odata/sap/C_BANKGUARANTEEOVERVIEWQRY_CDS`
   - `/sap/opu/odata/sap/C_FTR_CL_KEYDATE_UTIL_Q_CDS`
   - `/sap/opu/odata/sap/FTR_POS_FLOWS_SRV`
   - `/sap/opu/odata/sap/FTR_ALERTS_SRV`
   - `/sap/opu/odata/sap/FTR_POSTING_JOURNAL_SRV`
   - `/sap/opu/odata/sap/API_PURCHASEORDER_PROCESS_SRV`
   - `/sap/opu/odata/sap/API_PURCHASECONTRACT_PROCESS_SRV` *(once Basis unlocks 403)*
   - `/sap/opu/odata/sap/API_SALES_ORDER_SRV`
   - `/sap/opu/odata/sap/API_SALES_CONTRACT_SRV`
   - `/sap/opu/odata/sap/API_OPLACCTGDOCITEMCUBE_SRV`
   - `/sap/opu/odata/sap/API_SUPPLIERINVOICE_PROCESS_SRV`
   - `/sap/opu/odata/sap/API_BILLING_DOCUMENT_SRV`
   - `/sap/opu/odata/sap/API_MATERIAL_DOCUMENT_SRV`
   - `/sap/opu/odata/sap/API_BUSINESS_PARTNER`
   - `/sap/opu/odata/sap/FCLM_BAM_FS_HOUSEBANK_SRV_01`
   - `/sap/opu/odata/sap/UI_CURRENCYEXCHANGERATE`
   - `/sap/opu/odata/sap/API_CV_ATTACHMENT_SRV`

---

## 3. BTP Destination Setup

In **BTP Cockpit → Connectivity → Destinations → New Destination:**

| Field | Value |
| :--- | :--- |
| **Name** | `S21_TRADEFIN_READONLY` |
| **Type** | `HTTP` |
| **URL** | `https://s21.internal:44300/sap/opu/odata/sap` |
| **Proxy Type** | `OnPremise` |
| **Authentication** | `BasicAuthentication` |
| **User** | `LCBG_READ` *(display-only — never `int_samarth`)* |
| **Password** | *(from Basis vault)* |
| **Additional Properties** | `sap-client = 200`, `WebIDEEnabled = false` |

Click **Check Connection** → must return `200 OK` / reachable.

---

## 4. XSUAA Role Collections (SoD-Compliant)

After deploying `mta.yaml` with `xs-security.json`, assign users in **BTP Cockpit → Security → Role Collections:**
- **TradeVault Viewer** → Auditors / read-only stakeholders
- **TradeVault Maker** → Treasury ops / contract owners
- **TradeVault Approver (CFO)** → CFO / authorized approvers *(do **not** assign Maker + Approver to the same user)*

---

## 5. Build & Deploy (When Ready)

```bash
# 1. Build MTA archive locally (offline)
mbt build -t ./mta_archives

# 2. Log in to Cloud Foundry org/space and deploy
cf login -a <api-endpoint>
cf deploy mta_archives/tradevault-lcbg_1.0.0.mtar
```

---

## 6. Post-Deploy Verification Checklist

1. Verify `/api/v1/health` reports `dbConnected: true` and `demoSnapshot: false`.
2. Run `lcbg s21-check` through the destination (metadata only).
3. Verify `API_BUSINESS_PARTNER` (`1,177`+), `FCLM_BAM_FS_HOUSEBANK_SRV_01` (`31`+), `UI_CURRENCYEXCHANGERATE` (`6,471`+), SD/MM/FI sync.
4. Once Aman Sir creates/settles the first LC (`311`) / BG (`86A`) in `FTR_CREATE` + `TBB1`, compare `s21-pull` against `FTR_EDIT`, `TPM13`, and `TPM20`.
5. Keep `Reference Key` (`TPM20` / `FTR_POSTING_JOURNAL_SRV`) strictly restricted to **Approver / Finance** role.
