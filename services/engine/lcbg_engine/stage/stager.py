"""Persist raw extracted rows into stg_row for lineage and replay."""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any, Dict, Iterable, List

from sqlalchemy.orm import Session

from lcbg_engine.db.models import StgRow


def _json_safe(obj: Any) -> Any:
    if isinstance(obj, (date, datetime)):
        return obj.isoformat()
    if isinstance(obj, Decimal):
        return str(obj)
    if isinstance(obj, dict):
        return {str(k): _json_safe(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_json_safe(v) for v in obj]
    return obj


def stage_rows(
    session: Session,
    run_id: int,
    entity: str,
    rows: Iterable[Dict[str, Any]],
) -> int:
    """Insert raw extracted rows into stg_row linked to pipeline_run.id."""
    batch: List[StgRow] = []
    for r in rows:
        batch.append(
            StgRow(
                run_id=run_id,
                entity=entity,
                source_ref=str(r.get("_source_ref") or ""),
                payload=_json_safe(r),
            )
        )
    if batch:
        session.add_all(batch)
        session.flush()
    return len(batch)
