"""SAP S21 ALV Excel/CSV loader using config/sap_columns.yaml synonyms.

Handles:
- File prefixes: deals_, flows_, postings_, partners_, po_, so_, fx_
- Case-insensitive column synonym matching
- Date formats: YYYY-MM-DD, DD.MM.YYYY, DD/MM/YYYY, YYYYMMDD, Excel date/datetime (EX-12)
- Decimal formats: 1,234.56, 1.234,56, Indian 1,23,456.78, trailing minus 123.45- (EX-13)
- Skipping blank rows and SAP ALV total/subtotal rows (EX-14)
"""

from __future__ import annotations

import csv
import re
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import yaml

# Default column synonyms for entities not listed in sap_columns.yaml (po, so, fx)
EXTRA_SYNONYMS: Dict[str, Dict[str, List[str]]] = {
    "po": {
        "deal_no": ["TransactionNo", "DealNo", "RFHA"],
        "ref_no": ["PONumber", "EBELN", "PO No", "PO", "RefNo"],
        "ref_value_inr": ["POValue", "Value", "NETWR", "Amount"],
        "ref_party": ["VendorName", "Vendor", "Supplier", "Party"],
    },
    "so": {
        "deal_no": ["TransactionNo", "DealNo", "RFHA"],
        "ref_no": ["SONumber", "VBELN", "SO No", "SO", "RefNo"],
        "ref_value_inr": ["SOValue", "Value", "NETWR", "Amount"],
        "ref_party": ["CustomerName", "Customer", "Buyer", "Party"],
    },
    "fx": {
        "currency": ["Currency", "FromCurr", "FCURR", "Curr", "WAERS"],
        "rate_date": ["RateDate", "Date", "GDATU", "ValidFrom"],
        "inr_per_unit": ["Rate", "INRPerUnit", "UKURS", "FXRate", "ExchangeRate"],
        "source": ["Source", "KURST"],
    },
}

DEFAULT_BANK_STMT_MAP: Dict[str, List[str]] = {
    "bank_ref_no": ["BankRefNo", "BGRefNo", "LCRefNo", "RefNo", "Reference", "InstrumentNo", "BG/LC Number", "Guarantee No", "LC No"],
    "instrument_type": ["Type", "InstrumentType", "Product", "Category"],
    "counterparty_name": ["Beneficiary", "Counterparty", "CounterpartyName", "Applicant/Beneficiary", "Party Name", "Name"],
    "amount": ["Amount", "Value", "NominalAmount", "BG Amount", "LC Amount", "Outstanding"],
    "currency": ["Currency", "Curr", "CCY"],
    "issue_date": ["IssueDate", "StartDate", "Date of Issue", "Issued On"],
    "expiry_date": ["ExpiryDate", "EndDate", "ValidityDate", "Expiry"],
    "claim_expiry_date": ["ClaimExpiryDate", "ClaimExpiry", "Claim Date"],
    "status": ["Status", "State"],
    "charges_period_inr": ["Charges", "Commission", "ChargesPeriodINR", "PeriodCharges", "Fee"],
    "margin_held_inr": ["Margin", "MarginHeld", "MarginHeldINR", "FDAmount", "CashMargin"],
}

DATE_FIELDS = {
    "start_date", "end_date", "claim_expiry_date", "latest_shipment_date",
    "changed_on", "due_date", "period_from", "period_to", "posting_date",
    "rate_date", "issue_date", "expiry_date", "acceptance_date", "maturity_date",
    "cancellation_date", "release_date", "contract_end_date", "final_expiry_date",
}

DECIMAL_FIELDS = {
    "amount", "tolerance_pct", "inr_per_unit", "ref_value_inr",
    "charges_period_inr", "margin_held_inr", "margin_pct", "commission_rate",
    "required_margin_inr", "amount_inr", "limit_sanctioned_inr", "limit_used_inr",
}

BOOL_FIELDS = {
    "posted", "confirmed", "revolving", "transferable", "first_demand",
    "auto_renewal", "e_bg", "sfms_advised", "back_to_back", "red_clause",
}

INT_FIELDS = {
    "usance_days", "fiscal_year", "line_no", "renewal_period_months",
    "non_renewal_notice_days", "claim_period_months", "presentation_days",
}

TOTAL_ROW_RE = re.compile(r"^\s*(\*+|(?:total|sub\s*total|grand\s*total|overall\s*result|sum)\b)", re.IGNORECASE)


def _norm_header(h: Any) -> str:
    return re.sub(r"[^a-z0-9]", "", str(h or "").strip().lower())


def parse_sap_date(value: Any) -> Optional[date]:
    """Parse SAP/Excel date strings across common formats (EX-12)."""
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    s = str(value).strip()
    if not s or s.lower() in ("nat", "nan", "none", "null", "00000000", "00.00.0000"):
        return None
    # Strip trailing time component if ISO-like
    s_date = s.split("T")[0].split(" ")[0].strip()
    for fmt in ("%Y-%m-%d", "%d.%m.%Y", "%d/%m/%Y", "%Y%m%d", "%d-%m-%Y", "%d-%b-%Y"):
        try:
            return datetime.strptime(s_date, fmt).date()
        except ValueError:
            continue
    return None


def parse_sap_decimal(value: Any) -> Optional[Decimal]:
    """Parse SAP/Indian/European decimal strings including trailing minus (EX-13)."""
    if value is None or value == "":
        return None
    if isinstance(value, Decimal):
        return value
    if isinstance(value, (int, float)):
        if value != value:  # NaN
            return None
        return Decimal(str(value))
    s = str(value).strip()
    if not s or s.lower() in ("nan", "none", "null", "-"):
        return None
    # Remove currency prefixes/symbols
    s = re.sub(r"(?i)(rs\.?|inr|usd|eur|gbp|₹|\$|€|£)", "", s).strip()
    neg = False
    if s.endswith("-"):
        neg = True
        s = s[:-1].strip()
    elif s.startswith("(") and s.endswith(")"):
        neg = True
        s = s[1:-1].strip()
    elif s.startswith("-"):
        neg = True
        s = s[1:].strip()

    s = s.replace(" ", "")
    # European format: 1.234,56 -> last comma after last dot
    if "," in s and "." in s:
        if s.rfind(",") > s.rfind("."):
            s = s.replace(".", "").replace(",", ".")
        else:
            s = s.replace(",", "")
    elif "," in s:
        # Either thousands separator (1,23,456) or decimal comma (123,45)
        parts = s.split(",")
        if len(parts) == 2 and len(parts[1]) in (1, 2):
            s = parts[0] + "." + parts[1]
        else:
            s = "".join(parts)

    try:
        d = Decimal(s)
        return -d if neg else d
    except InvalidOperation:
        return None


def parse_bool(value: Any) -> Optional[bool]:
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        return value
    s = str(value).strip().upper()
    if s in ("X", "Y", "YES", "TRUE", "1", "T"):
        return True
    if s in ("", "N", "NO", "FALSE", "0", "F"):
        return False
    return None


def _is_total_or_blank_row(raw_row: Dict[str, Any]) -> bool:
    vals = [v for v in raw_row.values() if v is not None and str(v).strip() != ""]
    if not vals:
        return True
    first_str = str(vals[0]).strip()
    if TOTAL_ROW_RE.match(first_str):
        return True
    return False


def load_column_config(config_path: Optional[str | Path] = None) -> Dict[str, Dict[str, List[str]]]:
    candidates = []
    if config_path:
        candidates.append(Path(config_path))
    candidates.extend([
        Path(__file__).resolve().parents[4] / "config" / "sap_columns.yaml",
        Path.cwd() / "config" / "sap_columns.yaml",
        Path("/app/config/sap_columns.yaml"),
    ])
    cfg: Dict[str, Dict[str, List[str]]] = {}
    for p in candidates:
        if p.exists():
            raw = yaml.safe_load(p.read_text(encoding="utf-8")) or {}
            cfg = dict(raw)
            break
    for k, v in EXTRA_SYNONYMS.items():
        cfg.setdefault(k, v)
    return cfg


def _build_header_map(headers: List[str], synonyms: Dict[str, List[str]]) -> Dict[str, str]:
    norm_to_raw = {_norm_header(h): h for h in headers if h is not None}
    mapping: Dict[str, str] = {}
    for canonical, candidates in synonyms.items():
        if _norm_header(canonical) in norm_to_raw:
            mapping[norm_to_raw[_norm_header(canonical)]] = canonical
            continue
        for cand in candidates:
            nc = _norm_header(cand)
            if nc in norm_to_raw:
                mapping[norm_to_raw[nc]] = canonical
                break
    return mapping


def _read_tabular_file(file_path: Path) -> Tuple[List[str], List[Dict[str, Any]]]:
    suffix = file_path.suffix.lower()
    if suffix == ".csv":
        with file_path.open("r", encoding="utf-8-sig", newline="") as f:
            reader = csv.DictReader(f)
            headers = list(reader.fieldnames or [])
            rows = [dict(r) for r in reader]
        return headers, rows

    if suffix in (".xlsx", ".xlsm", ".xltx"):
        import openpyxl

        wb = openpyxl.load_workbook(file_path, data_only=True, read_only=True)
        try:
            ws = wb.active
            it = ws.iter_rows(values_only=True)
            header_row = next(it, None)
            if not header_row:
                return [], []
            headers = [str(h).strip() if h is not None else "" for h in header_row]
            rows = []
            for r in it:
                row_dict = {headers[i]: (r[i] if i < len(r) else None) for i in range(len(headers)) if headers[i]}
                rows.append(row_dict)
            return headers, rows
        finally:
            wb.close()

    raise ValueError(f"Unsupported file format: {file_path.suffix}")


def _coerce_row(raw_row: Dict[str, Any], header_map: Dict[str, str], source_ref: str) -> Dict[str, Any]:
    out: Dict[str, Any] = {"_source_ref": source_ref}
    for raw_key, val in raw_row.items():
        canon = header_map.get(raw_key)
        if not canon:
            # Preserve unknown snake-case columns so extended dummy/SAP fields survive
            out_key = raw_key.strip().lower().replace(" ", "_")
            if out_key and val is not None and val != "":
                out.setdefault(out_key, val)
            continue
        if canon in DATE_FIELDS:
            out[canon] = parse_sap_date(val)
        elif canon in DECIMAL_FIELDS:
            out[canon] = parse_sap_decimal(val)
        elif canon in BOOL_FIELDS:
            out[canon] = parse_bool(val)
        elif canon in INT_FIELDS:
            d = parse_sap_decimal(val)
            out[canon] = int(d) if d is not None else None
        else:
            out[canon] = str(val).strip() if val is not None and str(val).strip() != "" else None
    return out


class ExcelSapLoader:
    """Reads SAP S21 ALV Excel/CSV exports from an inbox directory."""

    def __init__(self, inbox_dir: str | Path, config_path: Optional[str | Path] = None) -> None:
        self.inbox_dir = Path(inbox_dir)
        self.config = load_column_config(config_path)

    def _find_latest_files(self, prefix: str) -> List[Path]:
        if not self.inbox_dir.exists():
            return []
        matches = [
            p for p in self.inbox_dir.iterdir()
            if p.is_file()
            and p.name.lower().startswith(prefix.lower())
            and p.suffix.lower() in (".xlsx", ".xlsm", ".csv")
            and not p.name.startswith("~$")
        ]
        return sorted(matches, key=lambda p: p.name)

    def _load_entity(self, entity: str, prefix: str, required_key: Optional[str] = None) -> List[Dict[str, Any]]:
        files = self._find_latest_files(prefix)
        if not files:
            return []
        # Take the latest file per prefix (sorted lexicographically by date suffix)
        target = files[-1]
        headers, raw_rows = _read_tabular_file(target)
        header_map = _build_header_map(headers, self.config.get(entity, {}))
        results: List[Dict[str, Any]] = []
        for idx, rr in enumerate(raw_rows, start=2):
            if _is_total_or_blank_row(rr):
                continue
            row = _coerce_row(rr, header_map, f"{target.name}:{idx}")
            if required_key and not row.get(required_key):
                continue
            results.append(row)
        return results

    def load_deals(self, since: Optional[datetime] = None) -> List[Dict[str, Any]]:
        return self._load_entity("deals", "deals_", required_key="deal_no")

    def load_flows(self, since: Optional[datetime] = None) -> List[Dict[str, Any]]:
        return self._load_entity("flows", "flows_", required_key="deal_no")

    def load_postings(self, since: Optional[datetime] = None) -> List[Dict[str, Any]]:
        return self._load_entity("postings", "postings_", required_key="fi_doc_no")

    def load_partners(self, since: Optional[datetime] = None) -> List[Dict[str, Any]]:
        return self._load_entity("partners", "partners_", required_key="bp_no")

    def load_po_links(self) -> List[Dict[str, Any]]:
        return self._load_entity("po", "po_", required_key="deal_no")

    def load_so_links(self) -> List[Dict[str, Any]]:
        return self._load_entity("so", "so_", required_key="deal_no")

    def load_fx_rates(self, since: Optional[datetime] = None) -> List[Dict[str, Any]]:
        return self._load_entity("fx", "fx_", required_key="currency")


def load_bank_statement_file(
    file_path: str | Path,
    column_map: Optional[Dict[str, List[str]]] = None,
) -> Dict[str, Any]:
    """Parse a bank statement .xlsx/.csv file into header metadata + normalised line dicts."""
    p = Path(file_path)
    synonyms = dict(DEFAULT_BANK_STMT_MAP)
    if column_map:
        for k, v in column_map.items():
            synonyms[k] = v if isinstance(v, list) else [v]

    headers, raw_rows = _read_tabular_file(p)
    header_map = _build_header_map(headers, synonyms)
    lines: List[Dict[str, Any]] = []
    for idx, rr in enumerate(raw_rows, start=2):
        if _is_total_or_blank_row(rr):
            continue
        row = _coerce_row(rr, header_map, f"{p.name}:{idx}")
        if not row.get("bank_ref_no") and not row.get("counterparty_name"):
            continue
        lines.append(row)

    # Try to infer bank short code and statement date from filename: bankstmt_<BANK>_<YYYYMMDD>.xlsx
    m = re.match(r"bankstmt_([A-Za-z]+)_(\d{8}|\d{4}-\d{2}-\d{2})", p.stem, re.IGNORECASE)
    bank_short = m.group(1).upper() if m else None
    stmt_date = parse_sap_date(m.group(2)) if m else None
    return {
        "file_name": p.name,
        "bank_short": bank_short,
        "statement_date": stmt_date,
        "lines": lines,
    }
