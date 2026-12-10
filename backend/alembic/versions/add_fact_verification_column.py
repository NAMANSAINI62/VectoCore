"""Add fact_verification JSONB column to cache_telemetry.

Revision ID: b2c3d4e5f6a3
Revises: b2c3d4e5f6a2
"""

from alembic import op

revision = "b2c3d4e5f6a3"
down_revision = "b2c3d4e5f6a2"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE cache_telemetry ADD COLUMN IF NOT EXISTS fact_verification JSONB"
    )


def downgrade() -> None:
    op.execute(
        "ALTER TABLE cache_telemetry DROP COLUMN IF EXISTS fact_verification"
    )
