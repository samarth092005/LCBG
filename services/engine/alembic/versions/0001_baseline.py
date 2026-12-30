"""AR-1: Baseline migration aligning SQLAlchemy ORM metadata with infra/db/init.sql.

Revision ID: 0001_baseline
Revises:
Create Date: 2026-12-30
"""

from __future__ import annotations

from alembic import op

from lcbg_engine.db.models import Base

revision = "0001_baseline"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    Base.metadata.create_all(bind=bind, checkfirst=True)


def downgrade() -> None:
    bind = op.get_bind()
    Base.metadata.drop_all(bind=bind, checkfirst=True)
