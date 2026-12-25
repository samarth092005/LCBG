"""Phase 2 read-only SAP S21 OData client interface (GET/HEAD only; ZERO write-back)."""

from __future__ import annotations

import base64
import json
from datetime import datetime
from typing import Any, Dict, List, Optional
from urllib.parse import urlencode
from urllib.request import Request, urlopen


class ReadOnlyS21ODataClient:
    """Implements the same interface as ExcelSapLoader for SOURCE_MODE=odata.

    SAFETY: Strictly read-only (HTTP GET only). Never sends POST/PUT/PATCH/DELETE.
    """

    def __init__(self, base_url: str, username: str = "", password: str = "", timeout: int = 30) -> None:
        self.base_url = base_url.rstrip("/")
        self.username = username
        self.password = password
        self.timeout = timeout

    def _get_json(self, entity_set: str, since: Optional[datetime] = None) -> List[Dict[str, Any]]:
        if not self.base_url:
            raise ValueError("ODATA_BASE_URL is not configured. Use SOURCE_MODE=excel or dummy.")
        params: Dict[str, str] = {"$format": "json"}
        if since is not None:
            params["$filter"] = f"ChangedOn ge datetime'{since.strftime('%Y-%m-%dT%H:%M:%S')}'"
        url = f"{self.base_url}/{entity_set}?{urlencode(params)}"
        headers = {"Accept": "application/json"}
        if self.username:
            token = base64.b64encode(f"{self.username}:{self.password}".encode("utf-8")).decode("ascii")
            headers["Authorization"] = f"Basic {token}"
        # Explicitly enforce GET method (zero write-back)
        req = Request(url, headers=headers, method="GET")
        with urlopen(req, timeout=self.timeout) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        # Support both OData v2 (d.results) and OData v4 (value)
        if isinstance(payload, dict):
            if "value" in payload and isinstance(payload["value"], list):
                return payload["value"]
            if "d" in payload and isinstance(payload["d"], dict) and isinstance(payload["d"].get("results"), list):
                return payload["d"]["results"]
        return []

    def load_deals(self, since: Optional[datetime] = None) -> List[Dict[str, Any]]:
        return self._get_json("Deals", since=since)

    def load_flows(self, since: Optional[datetime] = None) -> List[Dict[str, Any]]:
        return self._get_json("Flows", since=since)

    def load_postings(self, since: Optional[datetime] = None) -> List[Dict[str, Any]]:
        return self._get_json("Postings", since=since)

    def load_partners(self, since: Optional[datetime] = None) -> List[Dict[str, Any]]:
        return self._get_json("Partners", since=since)

    def load_fx_rates(self, since: Optional[datetime] = None) -> List[Dict[str, Any]]:
        return self._get_json("FxRates", since=since)
