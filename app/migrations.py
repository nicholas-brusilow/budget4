"""Idempotent schema migrations for databases created by older versions.

This project has no Alembic; `Base.metadata.create_all` never alters existing
tables, so additive column changes are applied here at startup. Migrations
may also drop legacy columns that are no longer part of the model.
"""
from sqlalchemy import inspect, text
from sqlalchemy.engine import Engine

from .db import SessionLocal
from .settings import get_data_source


def ensure_transaction_source(engine: Engine) -> None:
    """Add ``transactions.data_source`` to pre-existing databases.

    Existing rows belong to whichever dataset was active before the column
    existed, so they are tagged with the current data source.
    """
    inspector = inspect(engine)
    if "transactions" not in inspector.get_table_names():
        return
    columns = {col["name"] for col in inspector.get_columns("transactions")}
    if "data_source" in columns:
        return

    with SessionLocal() as session:
        source = get_data_source(session)

    with engine.begin() as conn:
        conn.execute(
            text(
                "ALTER TABLE transactions ADD COLUMN data_source "
                "VARCHAR(16) NOT NULL DEFAULT 'live'"
            )
        )
        conn.execute(
            text("UPDATE transactions SET data_source = :source"),
            {"source": source},
        )
        conn.execute(
            text(
                "CREATE INDEX IF NOT EXISTS ix_transactions_data_source "
                "ON transactions (data_source)"
            )
        )


def ensure_month_spread(engine: Engine) -> None:
    """Replace legacy timescale columns with ``transactions.month_spread``.

    Adds ``month_spread INTEGER NOT NULL DEFAULT 1`` and, when it is newly
    added on a database that still has the old ``timescale``/``timescale_end``
    columns, backfills it by converting the inclusive day span into an
    approximate number of months. Legacy columns are then dropped. The whole
    migration runs in one transaction so a crash cannot leave the column
    present without the backfill.
    """
    inspector = inspect(engine)
    if "transactions" not in inspector.get_table_names():
        return
    columns = {col["name"] for col in inspector.get_columns("transactions")}
    legacy = [c for c in ("timescale", "timescale_end") if c in columns]

    with engine.begin() as conn:
        if "month_spread" not in columns:
            conn.execute(
                text(
                    "ALTER TABLE transactions "
                    "ADD COLUMN month_spread INTEGER NOT NULL DEFAULT 1"
                )
            )
            if {"timescale", "timescale_end"} <= columns:
                conn.execute(
                    text(
                        "UPDATE transactions SET month_spread = GREATEST("
                        "ROUND(((timescale_end - timescale) + 1) / 30.4375)::int, 1)"
                    )
                )

        if legacy:
            conn.execute(
                text(
                    "ALTER TABLE transactions "
                    "DROP COLUMN IF EXISTS timescale, "
                    "DROP COLUMN IF EXISTS timescale_end"
                )
            )

        conn.execute(
            text(
                """
                DO $$
                BEGIN
                  IF NOT EXISTS (
                    SELECT 1 FROM pg_constraint
                    WHERE conname = 'ck_transactions_month_spread'
                      AND conrelid = 'transactions'::regclass
                  ) THEN
                    ALTER TABLE transactions
                      ADD CONSTRAINT ck_transactions_month_spread
                      CHECK (month_spread >= 1);
                  END IF;
                END $$;
                """
            )
        )


def ensure_spread_day(engine: Engine) -> None:
    """Add ``transactions.spread_day`` and backfill legacy spread rows.

    A NULL ``spread_day`` marks a transaction as not spread. Existing rows with
    ``month_spread > 1`` were spread on the first of each month, so they are
    backfilled with day 1 to preserve their previous placement.
    """
    inspector = inspect(engine)
    if "transactions" not in inspector.get_table_names():
        return
    columns = {col["name"] for col in inspector.get_columns("transactions")}

    with engine.begin() as conn:
        if "spread_day" not in columns:
            conn.execute(
                text("ALTER TABLE transactions ADD COLUMN spread_day INTEGER")
            )
            conn.execute(
                text(
                    "UPDATE transactions SET spread_day = 1 "
                    "WHERE month_spread > 1"
                )
            )
        conn.execute(
            text(
                """
                DO $$
                BEGIN
                  IF NOT EXISTS (
                    SELECT 1 FROM pg_constraint
                    WHERE conname = 'ck_transactions_spread_day'
                      AND conrelid = 'transactions'::regclass
                  ) THEN
                    ALTER TABLE transactions
                      ADD CONSTRAINT ck_transactions_spread_day
                      CHECK (spread_day IS NULL OR (spread_day BETWEEN 1 AND 31));
                  END IF;
                END $$;
                """
            )
        )
        conn.execute(
            text(
                "CREATE INDEX IF NOT EXISTS ix_transactions_spread_day "
                "ON transactions (spread_day)"
            )
        )
