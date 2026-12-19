"""Visualization data endpoint.

Expands each spread transaction into equal monthly installments on its chosen
day of the month (clamped to the month's end, with an installment suffix in
the description), leaving unspread rows as-is in a single SQL statement.
"""
import datetime
from typing import Optional

from fastapi import APIRouter, Depends, Query
from sqlalchemy import bindparam, text
from sqlalchemy.orm import Session

from ..db import get_session
from ..settings import get_data_source
from ..spread_sql import SPREAD_SELECT_SQL

router = APIRouter(tags=["visual"])

_BASE_SQL = f"""
SELECT x.date AS date,
       x.description AS description,
       x.category AS category,
       x.necessity_level AS necessity_level,
       x.amount AS amount,
       x.tx_id AS tx_id,
       x.installment AS installment
FROM ({SPREAD_SELECT_SQL}) x
WHERE x.ignore = false AND x.data_source = :source
"""


@router.get("/visual/data")
def visual_data(
    date_start: Optional[datetime.date] = None,
    date_end: Optional[datetime.date] = None,
    category: list[str] = Query(default=[]),
    necessity: list[str] = Query(default=[]),
    exclude_necessity: list[str] = Query(default=[]),
    session: Session = Depends(get_session),
) -> dict:
    sql = _BASE_SQL + " AND TRUE"
    params: dict = {"source": get_data_source(session)}
    expanding: list[str] = []

    if date_start is not None:
        sql += " AND x.date >= :date_start"
        params["date_start"] = date_start
    if date_end is not None:
        sql += " AND x.date <= :date_end"
        params["date_end"] = date_end
    if category:
        sql += " AND x.category IN :cats"
        params["cats"] = category
        expanding.append("cats")
    if necessity:
        sql += " AND x.necessity_level IN :necs"
        params["necs"] = necessity
        expanding.append("necs")
    if exclude_necessity:
        sql += " AND (x.necessity_level IS NULL OR x.necessity_level NOT IN :exnecs)"
        params["exnecs"] = exclude_necessity
        expanding.append("exnecs")

    sql += " ORDER BY x.date, x.tx_id, x.installment"

    stmt = text(sql)
    for name in expanding:
        stmt = stmt.bindparams(bindparam(name, expanding=True))

    rows = session.execute(stmt, params).all()
    return {
        "rows": [
            {
                "date": row.date.isoformat(),
                "amount": float(row.amount),
                "description": row.description or "",
                "category": row.category or "",
                "necessity_level": row.necessity_level or "",
            }
            for row in rows
        ]
    }
