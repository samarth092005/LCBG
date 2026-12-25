"""Phase 2 read-only SAP S21 OData client interface (GET/HEAD only; ZERO write-back)."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Dict, List, Optional


class ReadOnlyS21ODataClient:
    """Implements the same interface as excel_loader.py for SOURCE_MODE=odata.

    IMPORTANT: Strictly read-only (HTTP GET only). Never sends POST/PUT/PATCH/DELETE.
    """

    def __init__(self, base_url: str, username: str, password: str) -> None:
        self.base_url = base_url.rstrip("/")
        self.username = username
        self.password = password

    def load_deals(self, since: Optional[datetime] = None) -> List[Dict[str, Any]]:
        raise NotImplementedError("Phase 2 OData connection not configured. Use SOURCE_MODE=dummy or excel.")

    def load_flows(self, since: Optional[datetime] = None) -> List[Dict[str, Any]]:
        raise NotImplementedError("Phase 2 OData connection not configured. Use SOURCE_MODE=dummy or excel.")

    def load_postings(self, since: Optional[datetime] = None) -> List[Dict[str, Any]]:
        raise NotImplementedError("Phase 2 OData connection not configured. Use SOURCE_MODE=dummy or excel.")

    def load_partners(self, since: Optional[datetime] = None) -> List[Dict[str, Any]]:
        raise NotImplementedError("Phase 2 OData connection not configured. Use SOURCE_MODE=dummy or excel.")

    def load_fx_rates(self, since: Optional[datetime] = None) -> List[Dict[str, Any]]:
        raise NotImplementedError("Phase 2 OData connection not configured. Use SOURCE_MODE=dummy or excel.")
