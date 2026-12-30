"""AR-1: Schema drift checker comparing SQLAlchemy tables against Prisma schema models."""

from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "services" / "engine"))

from lcbg_engine.db.models import Base  # noqa: E402


def extract_prisma_tables(schema_path: Path) -> set[str]:
    text = schema_path.read_text(encoding="utf-8")
    tables: set[str] = set()
    current_model: str | None = None
    mapped: bool = False
    for line in text.splitlines():
        m = re.match(r"^\s*model\s+(\w+)\s*\{", line)
        if m:
            if current_model and not mapped:
                tables.add(current_model.lower())
            current_model = m.group(1)
            mapped = False
            continue
        mm = re.search(r'@@map\("([^"]+)"\)', line)
        if mm and current_model:
            tables.add(mm.group(1))
            mapped = True
            continue
        if line.strip() == "}" and current_model:
            if not mapped:
                tables.add(current_model.lower())
            current_model = None
            mapped = False
    return tables


def main() -> int:
    prisma_path = ROOT / "apps" / "api" / "prisma" / "schema.prisma"
    if not prisma_path.exists():
        print(f"ERROR: Prisma schema not found at {prisma_path}")
        return 1
    sa_tables = set(Base.metadata.tables.keys())
    prisma_tables = extract_prisma_tables(prisma_path)
    only_sa = sorted(sa_tables - prisma_tables)
    only_prisma = sorted(prisma_tables - sa_tables)
    common = sorted(sa_tables & prisma_tables)
    print(f"Schema summary: {len(common)} shared, {len(only_sa)} SQLAlchemy-only, {len(only_prisma)} Prisma-only")
    if only_sa:
        print("  SQLAlchemy-only:", ", ".join(only_sa))
    if only_prisma:
        print("  Prisma-only:    ", ", ".join(only_prisma))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
