"""HTTP client for SAP S21 OData services — GET only, no write-back.

Safety rules enforced in code (not just documentation):
- Only GET requests are possible; any other method raises ReadOnlyViolation.
- No CSRF token is ever fetched (CSRF is only needed for writes).
- Passwords are never logged; URLs in logs carry no credentials.
- The client refuses to run unless S21Settings.require_enabled() passes.
"""

from __future__ import annotations

import base64
import json
import logging
import ssl
import time
from typing import Any, Dict, Iterator, List, Optional
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urljoin
import os
from urllib.request import HTTPSHandler, ProxyHandler, Request, build_opener

from datetime import date
from lcbg_engine.connectors.s21.config import Dataset, S21Settings
from lcbg_engine.connectors.s21.helpers import build_parameterized_entity_url

log = logging.getLogger("lcbg.s21")

ALLOWED_METHODS = frozenset({"GET"})


class ReadOnlyViolation(RuntimeError):
    """Raised if any code path attempts a non-GET request."""


class S21HttpError(RuntimeError):
    def __init__(self, status: int, url: str, body: str) -> None:
        super().__init__(f"S21 HTTP {status} for {url}: {body[:300]}")
        self.status = status
        self.url = url


def _odata_date(value: str, version: str) -> str:
    # value expected as YYYY-MM-DD
    return f"datetime'{value}T00:00:00'" if version == "v2" else value


class S21ReadOnlyClient:
    def __init__(self, settings: S21Settings, opener=None) -> None:
        settings.require_enabled()
        self.s = settings
        if settings.ca_bundle:
            self._ssl = ssl.create_default_context(cafile=settings.ca_bundle)
        elif not settings.verify_tls:
            self._ssl = ssl._create_unverified_context()  # only for a test system with a self-signed cert
        else:
            self._ssl = ssl.create_default_context()
        self._custom_opener = opener is not None
        if opener is not None:
            self._opener = opener
        else:
            # S21 sits on the company network: ignore HTTP(S)_PROXY unless S21_PROXY is set explicitly.
            proxy = os.getenv("S21_PROXY")
            handler = ProxyHandler({"http": proxy, "https": proxy} if proxy else {})
            self._opener = build_opener(handler, HTTPSHandler(context=self._ssl)).open
        token = base64.b64encode(f"{settings.username}:{settings.password}".encode()).decode("ascii")
        self._headers = {"Accept": "application/json", "Authorization": f"Basic {token}"}

    # ---- low level ----------------------------------------------------------------
    def _request(self, url: str, method: str = "GET", accept: Optional[str] = None) -> Dict[str, Any]:
        if method.upper() not in ALLOWED_METHODS:
            raise ReadOnlyViolation(f"Blocked {method} {url}: S21 connector is read-only.")
        attempt = 0
        headers = {**self._headers, "Accept": accept} if accept else self._headers
        while True:
            attempt += 1
            req = Request(url, headers=headers, method="GET")
            try:
                kwargs = {"timeout": self.s.timeout_seconds}
                if self._custom_opener and url.lower().startswith("https://"):
                    kwargs["context"] = self._ssl
                with self._opener(req, **kwargs) as resp:
                    raw = resp.read().decode("utf-8")
                log.info("S21 GET ok %s", url)
                return json.loads(raw) if raw.strip().startswith(("{", "[")) else {"_raw": raw}
            except HTTPError as e:  # 4xx / 5xx
                body = e.read().decode("utf-8", "replace") if hasattr(e, "read") else ""
                if e.code in (401, 403):
                    raise S21HttpError(e.code, url, "Not authorised — check the read-only role (SU53 for the technical user).") from e
                if e.code >= 500 and attempt <= self.s.max_retries:
                    time.sleep(1.5 * attempt)
                    continue
                raise S21HttpError(e.code, url, body) from e
            except URLError as e:
                if attempt <= self.s.max_retries:
                    time.sleep(1.5 * attempt)
                    continue
                raise S21HttpError(0, url, f"Cannot reach S21: {e.reason}") from e

    def _service_url(self, ds: Dataset) -> str:
        return f"{self.s.base_url}/{ds.service.strip('/')}"

    def _common_params(self) -> Dict[str, str]:
        p: Dict[str, str] = {"$format": "json"}
        if self.s.sap_client:
            p["sap-client"] = self.s.sap_client
        return p

    # ---- public -------------------------------------------------------------------
    def check_metadata(self, ds: Dataset) -> bool:
        """GET $metadata only — proves URL, auth and service name without reading business data."""
        params = {k: v for k, v in self._common_params().items() if k != "$format"}
        url = f"{self._service_url(ds)}/$metadata?{urlencode(params)}"
        self._request(url, accept="application/xml")
        return True

    def build_filter(self, ds: Dataset, since: Optional[str] = None) -> Optional[str]:
        parts: List[str] = []
        if ds.company_code_field and self.s.company_codes:
            ors = " or ".join(f"{ds.company_code_field} eq '{c}'" for c in self.s.company_codes)
            parts.append(f"({ors})")
        if ds.product_type_field and self.s.all_product_types():
            ors = " or ".join(f"{ds.product_type_field} eq '{p}'" for p in self.s.all_product_types())
            parts.append(f"({ors})")
        if since and ds.delta_field:
            parts.append(f"{ds.delta_field} ge {_odata_date(since, self.s.odata_version)}")
        return " and ".join(parts) if parts else None

    def iter_rows(
        self,
        ds: Dataset,
        since: Optional[str] = None,
        max_rows: Optional[int] = None,
        as_of: Optional[str] = None,
    ) -> Iterator[Dict[str, Any]]:
        params = self._common_params()
        flt = self.build_filter(ds, since)
        if flt:
            params["$filter"] = flt
        select = ",".join(ds.fields.keys())
        params["$select"] = select
        top = self.s.page_size if not max_rows else min(self.s.page_size, max_rows)
        skip = 0
        yielded = 0
        next_url: Optional[str] = None
        last_first: Optional[str] = None
        while True:
            if next_url:
                url = next_url if next_url.startswith("http") else urljoin(self._service_url(ds) + "/", next_url)
            else:
                q = dict(params, **{"$top": str(top), "$skip": str(skip)})
                # H2: For parameterized CDS entity sets ending in 'Results' (e.g. C_FinTransactionManageResults),
                # automatically use build_parameterized_entity_url with P_KeyDate when needed.
                if ds.entity_set.endswith("Results") and "(" not in ds.entity_set:
                    base_entity = ds.entity_set[: -len("Results")]
                    # P0-02: Use explicit pipeline as_of date for P_KeyDate (never delta 'since' date).
                    key_date = date.fromisoformat(as_of[:10]) if as_of else date.today()
                    param_url = build_parameterized_entity_url(
                        self.s.base_url,
                        ds.service.strip("/"),
                        base_entity,
                        {"P_KeyDate": key_date},
                        sap_client=self.s.sap_client or "200",
                    )
                    extra = {k: v for k, v in q.items() if k not in ("$format", "sap-client")}
                    url = f"{param_url}&{urlencode(extra)}" if extra else param_url
                else:
                    url = f"{self._service_url(ds)}/{ds.entity_set}?{urlencode(q)}"
            payload = self._request(url)
            rows, nxt = _extract_rows(payload)
            first = json.dumps(rows[0], sort_keys=True, default=str) if rows else None
            if first is not None and first == last_first:
                raise S21HttpError(0, url, "Service ignored $skip (same page returned twice) - ask ABAP team to support paging.")
            last_first = first
            for r in rows:
                yield r
                yielded += 1
                if max_rows and yielded >= max_rows:
                    return
            if nxt:
                next_url = nxt
                continue
            next_url = None
            if len(rows) < top:
                return
            skip += top


def _extract_rows(payload: Any) -> tuple[List[Dict[str, Any]], Optional[str]]:
    """Support OData v2 ({d:{results,__next}}) and v4 ({value, @odata.nextLink})."""
    if not isinstance(payload, dict):
        return [], None
    if isinstance(payload.get("value"), list):
        return payload["value"], payload.get("@odata.nextLink")
    d = payload.get("d")
    if isinstance(d, dict) and isinstance(d.get("results"), list):
        return d["results"], d.get("__next")
    if isinstance(d, list):
        return d, None
    return [], None
