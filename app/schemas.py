"""Pydantic request models for the Budget4 API."""
import datetime
from typing import Any, Optional

from pydantic import BaseModel, Field


class TransactionCreate(BaseModel):
    date: datetime.date
    amount: float
    description: str
    account: str
    category: str = ""
    necessity_level: str = ""


class TransactionUpdateItem(BaseModel):
    id: int
    category: Optional[str] = None
    necessity_level: Optional[str] = None
    # Typed Any so bad values are parsed/validated in the endpoint (400, not 422).
    month_spread: Any = None
    spread_day: Any = None
    ignore: Optional[bool] = None


class TransactionUpdateRequest(BaseModel):
    updates: list[TransactionUpdateItem] = Field(default_factory=list)


class CategoryCreate(BaseModel):
    name: str


class RenameRequest(BaseModel):
    new_name: str


class NecessityLevelCreate(BaseModel):
    name: str


class ImportConfigPut(BaseModel):
    date_column: str
    amount_column: str
    description_column: str
    expenditure_sign: str


class RuleCreate(BaseModel):
    regex: str
    category: str
    necessity_level: str


class ReviewKeys(BaseModel):
    keys: list[str] = Field(default_factory=list)
