"""Transaction listing, editing, and manual creation endpoints."""
import datetime
import math
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import bindparam, func, or_, select, text
from sqlalchemy.orm import Session

from ..categorize import income_category_name
from ..db import get_session
from ..dedup import make_dedup_key
from ..models import Transaction
from ..schemas import TransactionCreate, TransactionUpdateRequest
from ..settings import get_data_source
from ..spread_sql import SPREAD_SELECT_SQL

router = APIRouter(tags=["transactions"])

MAX_MONTH_SPREAD = 1200
MAX_SPREAD_DAY = 31


def _parse_int_range(raw: Any, name: str, lo: int, hi: int) -> int:
    """Validate an integer in [lo, hi], raising a 400 HTTPException otherwise."""
    if isinstance(raw, bool):
        raise HTTPException(
            status_code=400, detail=f"{name} must be an integer between {lo} and {hi}"
        )
    if isinstance(raw, int):
        value = raw
    elif isinstance(raw, str):
        stripped = raw.strip()
        if not (stripped.isascii() and stripped.isdigit()):
            raise HTTPException(status_code=400, detail=f"invalid {name}: {raw!r}")
        value = int(stripped)
    else:
        raise HTTPException(status_code=400, detail=f"invalid {name}: {raw!r}")
    if value < lo or value > hi:
        raise HTTPException(
            status_code=400, detail=f"{name} must be between {lo} and {hi}"
        )
    return value


def _parse_month_spread(raw: Any) -> int:
    """Validate a month_spread value, raising a 400 HTTPException on bad input."""
    return _parse_int_range(raw, "month_spread", 1, MAX_MONTH_SPREAD)


def _parse_spread_day(raw: Any) -> int:
    """Validate a spread_day value (1-31), raising a 400 HTTPException on bad input."""
    return _parse_int_range(raw, "spread_day", 1, MAX_SPREAD_DAY)


def _spread_state(month_spread: int, spread_day: Any) -> bool:
    return spread_day is not None or month_spread > 1


SORT_COLUMNS = {
    "date": Transaction.date,
    "amount": Transaction.amount,
    "description": Transaction.description,
    "account": Transaction.account,
    "category": Transaction.category,
    "necessity_level": Transaction.necessity_level,
}

EXPANDED_SORT_COLUMNS = {
    "date": "x.date",
    "amount": "x.amount",
    "description": "x.description",
    "account": "x.account",
    "category": "x.category",
    "necessity_level": "x.necessity_level",
}

EXPANDED_SELECT = f"""
SELECT x.tx_id AS id,
       x.date AS date,
       x.description AS description,
       x.account AS account,
       x.category AS category,
       x.necessity_level AS necessity_level,
       x.amount AS amount,
       x.ignore AS ignore,
       x.dedup_key AS dedup_key,
       x.month_spread AS month_spread,
       x.spread_day AS spread_day,
       x.is_spread AS is_spread,
       x.installment AS installment,
       x.installment_count AS installment_count
FROM ({SPREAD_SELECT_SQL}) x
"""


def transaction_out(tx: Transaction) -> dict:
    return {
        "id": tx.id,
        "date": tx.date.isoformat(),
        "amount": round(float(tx.amount), 2),
        "description": tx.description,
        "account": tx.account,
        "category": tx.category,
        "necessity_level": tx.necessity_level,
        "month_spread": int(tx.month_spread),
        "spread_day": int(tx.spread_day) if tx.spread_day is not None else None,
        "is_spread": _spread_state(int(tx.month_spread), tx.spread_day),
        "ignore": bool(tx.ignore),
        "dedup_key": tx.dedup_key,
        "is_income": float(tx.amount) > 0,
    }


def expanded_row_out(row: Any) -> dict:
    return {
        "id": row.id,
        "date": row.date.isoformat(),
        "amount": round(float(row.amount), 2),
        "description": row.description,
        "account": row.account,
        "category": row.category,
        "necessity_level": row.necessity_level,
        "month_spread": int(row.month_spread),
        "spread_day": int(row.spread_day) if row.spread_day is not None else None,
        "is_spread": bool(row.is_spread),
        "installment": int(row.installment),
        "installment_count": int(row.installment_count),
        "ignore": bool(row.ignore),
        "dedup_key": row.dedup_key,
        "is_income": float(row.amount) > 0,
    }


def _list_expanded(
    session: Session,
    *,
    source: str,
    date_start: Optional[datetime.date],
    date_end: Optional[datetime.date],
    category: list[str],
    necessity: list[str],
    account: list[str],
    hide_ignored: bool,
    uncategorized_only: bool,
    search: str,
    spread_only: bool,
    hide_spread: bool,
    page: int,
    page_size: int,
    sort: str,
    order: str,
) -> dict:
    where = ["x.data_source = :source"]
    params: dict = {"source": source}
    expanding: list[str] = []

    if date_start is not None:
        where.append("x.date >= :date_start")
        params["date_start"] = date_start
    if date_end is not None:
        where.append("x.date <= :date_end")
        params["date_end"] = date_end
    if uncategorized_only:
        where.append("x.ignore = false")
        where.append("(x.category = '' OR x.necessity_level = '')")
    else:
        if hide_ignored:
            where.append("x.ignore = false")
        if category:
            where.append("x.category IN :cats")
            params["cats"] = category
            expanding.append("cats")
        if necessity:
            where.append("x.necessity_level IN :necs")
            params["necs"] = necessity
            expanding.append("necs")
    if account:
        where.append("x.account IN :accounts")
        params["accounts"] = account
        expanding.append("accounts")
    if spread_only:
        where.append("x.is_spread = true")
    if hide_spread:
        where.append("x.is_spread = false")
    if search:
        term = f"%{search}%"
        where.append(
            "(x.description ILIKE :search OR x.account ILIKE :search "
            "OR x.category ILIKE :search OR x.necessity_level ILIKE :search)"
        )
        params["search"] = term

    where_sql = " WHERE " + " AND ".join(where)

    count_stmt = text(f"SELECT COUNT(*) FROM ({EXPANDED_SELECT}{where_sql}) c")
    for name in expanding:
        count_stmt = count_stmt.bindparams(bindparam(name, expanding=True))
    total = int(session.execute(count_stmt, params).scalar_one())

    column = EXPANDED_SORT_COLUMNS.get(sort, "x.date")
    direction = "ASC" if order == "asc" else "DESC"
    sql = (
        EXPANDED_SELECT
        + where_sql
        + f" ORDER BY {column} {direction}, x.tx_id {direction}, x.installment ASC"
        + " LIMIT :limit OFFSET :offset"
    )
    stmt = text(sql)
    for name in expanding:
        stmt = stmt.bindparams(bindparam(name, expanding=True))
    rows = session.execute(
        stmt,
        {**params, "limit": page_size, "offset": (page - 1) * page_size},
    ).all()

    pages = math.ceil(total / page_size) if total else 0
    return {
        "items": [expanded_row_out(row) for row in rows],
        "total": total,
        "page": page,
        "page_size": page_size,
        "pages": pages,
    }


@router.get("/transactions")
def list_transactions(
    date_start: Optional[datetime.date] = None,
    date_end: Optional[datetime.date] = None,
    category: list[str] = Query(default=[]),
    necessity: list[str] = Query(default=[]),
    account: list[str] = Query(default=[]),
    hide_ignored: bool = True,
    uncategorized_only: bool = False,
    search: str = "",
    expand_spread: bool = False,
    spread_only: bool = False,
    hide_spread: bool = False,
    page: int = 1,
    page_size: int = 100,
    sort: str = "date",
    order: str = "desc",
    session: Session = Depends(get_session),
) -> dict:
    if page < 1:
        page = 1
    page_size = max(1, min(page_size, 500))
    sort = sort if sort in SORT_COLUMNS else "date"
    order = order.lower() if order.lower() in {"asc", "desc"} else "desc"
    source = get_data_source(session)

    if expand_spread:
        return _list_expanded(
            session,
            source=source,
            date_start=date_start,
            date_end=date_end,
            category=category,
            necessity=necessity,
            account=account,
            hide_ignored=hide_ignored,
            uncategorized_only=uncategorized_only,
            search=search,
            spread_only=spread_only,
            hide_spread=hide_spread,
            page=page,
            page_size=page_size,
            sort=sort,
            order=order,
        )

    filters = [Transaction.data_source == source]
    if date_start is not None:
        filters.append(Transaction.date >= date_start)
    if date_end is not None:
        filters.append(Transaction.date <= date_end)
    if uncategorized_only:
        filters.append(Transaction.ignore.is_(False))
        filters.append(
            or_(Transaction.category == "", Transaction.necessity_level == "")
        )
    else:
        if hide_ignored:
            filters.append(Transaction.ignore.is_(False))
        if category:
            filters.append(Transaction.category.in_(category))
        if necessity:
            filters.append(Transaction.necessity_level.in_(necessity))
    if account:
        filters.append(Transaction.account.in_(account))
    if search:
        term = f"%{search}%"
        filters.append(
            or_(
                Transaction.description.ilike(term),
                Transaction.account.ilike(term),
                Transaction.category.ilike(term),
                Transaction.necessity_level.ilike(term),
            )
        )
    spread_expr = or_(
        Transaction.spread_day.is_not(None), Transaction.month_spread > 1
    )
    if spread_only:
        filters.append(spread_expr)
    if hide_spread:
        filters.append(Transaction.spread_day.is_(None))
        filters.append(Transaction.month_spread <= 1)

    total = session.execute(
        select(func.count()).select_from(Transaction).where(*filters)
    ).scalar_one()

    column = SORT_COLUMNS[sort]
    ordering = column.asc() if order == "asc" else column.desc()
    items = session.execute(
        select(Transaction)
        .where(*filters)
        .order_by(ordering, Transaction.id.desc() if order == "desc" else Transaction.id.asc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).scalars().all()

    pages = math.ceil(total / page_size) if total else 0
    return {
        "items": [transaction_out(tx) for tx in items],
        "total": int(total),
        "page": page,
        "page_size": page_size,
        "pages": pages,
    }


@router.patch("/transactions")
def patch_transactions(
    body: TransactionUpdateRequest,
    session: Session = Depends(get_session),
) -> dict:
    updates = body.updates
    if not updates:
        return {"updated": 0}

    ids = [u.id for u in updates]
    source = get_data_source(session)
    found = {
        tx.id: tx
        for tx in session.execute(
            select(Transaction).where(
                Transaction.id.in_(ids), Transaction.data_source == source
            )
        ).scalars().all()
    }
    for tx_id in ids:
        if tx_id not in found:
            raise HTTPException(status_code=404, detail=f"transaction {tx_id} not found")

    parsed: list[tuple[Transaction, dict]] = []
    for item in updates:
        tx = found[item.id]
        provided = item.model_dump(exclude_unset=True, exclude={"id"})
        changes: dict = {}
        for field in ("category", "necessity_level", "ignore"):
            if field in provided:
                changes[field] = provided[field]

        if "month_spread" in provided and provided["month_spread"] is not None:
            changes["month_spread"] = _parse_month_spread(provided["month_spread"])
        if "spread_day" in provided:
            raw_day = provided["spread_day"]
            changes["spread_day"] = (
                None if raw_day is None else _parse_spread_day(raw_day)
            )

        # Keep the two spread controls coherent:
        # - clearing spread_day deselects the transaction (month_spread -> 1),
        #   unless months > 1 was explicitly requested at the same time;
        # - setting months > 1 on an unspread transaction enables spread with
        #   day 1 so direct API callers cannot create a half-spread row.
        cur_months = int(tx.month_spread)
        cur_day = tx.spread_day
        months_provided = "month_spread" in changes
        day_provided = "spread_day" in changes
        new_months = changes["month_spread"] if months_provided else cur_months
        new_day = changes["spread_day"] if day_provided else cur_day
        if day_provided and new_day is None:
            if months_provided and new_months > 1:
                new_day = 1
            else:
                new_months = 1
        elif new_months > 1 and new_day is None:
            new_day = 1
        if day_provided or new_day != cur_day:
            changes["spread_day"] = new_day
        if months_provided or new_months != cur_months:
            changes["month_spread"] = new_months

        parsed.append((tx, changes))

    for tx, changes in parsed:
        for field, value in changes.items():
            setattr(tx, field, value)

    session.commit()
    return {"updated": len(parsed)}


@router.post("/transactions", status_code=201)
def create_transaction(
    body: TransactionCreate,
    session: Session = Depends(get_session),
) -> dict:
    description = (body.description or "").strip()
    account = (body.account or "").strip()
    if not description:
        raise HTTPException(status_code=400, detail="description is required")
    if not account:
        raise HTTPException(status_code=400, detail="account is required")

    amount = float(body.amount)
    category = body.category or ""
    if amount > 0 and not category:
        # Follow whichever row currently carries the is_income flag, since the
        # Income category may have been renamed.
        category = income_category_name(session)

    tx = Transaction(
        date=body.date,
        amount=amount,
        description=description,
        account=account,
        category=category,
        necessity_level=body.necessity_level or "",
        month_spread=1,
        spread_day=None,
        ignore=False,
        data_source=get_data_source(session),
        dedup_key=make_dedup_key(body.date, amount, description),
    )
    session.add(tx)
    session.commit()
    session.refresh(tx)
    return transaction_out(tx)
