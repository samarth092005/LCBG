# Decision record: SAP edition and interface
Status: proposed  Date: ______  Decided by: ______
- System: S21, S/4HANA Private Cloud, client 200, company code 1000.
- Interface: released OData v2 services, read-only (17 verified); write path only through BAPI/OData with TESTRUN after sign-off (R15).
- Deployment pattern: full TRM Trade Finance (850/860), product types 311 (LC) and 86A (BG). BG may start from an Excel register (EXCEL mode) until 86A deals exist.
- Why: the Project Explanation assumed Public Cloud; the brief assumed on-prem/Private TRM; S21 is Private Cloud.
