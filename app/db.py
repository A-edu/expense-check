"""SQLite storage for Expense Check claims, lines and decisions."""

import json
import os
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from typing import Optional

DEFAULT_DB = "expense_check.db"

STATUSES = ("draft", "submitted", "approved", "returned")

CLAIM_COLUMNS = (
    "id",
    "submitted_by",
    "status",
    "policy_version",
    "total",
    "violation_count",
    "review_count",
    "summary",
    "created_at",
    "replaces_id",
)

REPLACED_BY_SQL = (
    "(SELECT r.id FROM claims r WHERE r.replaces_id = c.id AND r.status != 'draft'"
    " ORDER BY r.id DESC LIMIT 1) AS replaced_by_id"
)

LATEST_COMMENT_SQL = (
    "(SELECT d.comment FROM decisions d WHERE d.claim_id = c.id"
    " ORDER BY d.id DESC LIMIT 1) AS decision_comment"
)

STATUS_CHECK = ", ".join(f"'{status}'" for status in STATUSES)

SCHEMA = f"""
CREATE TABLE IF NOT EXISTS claims (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    submitted_by TEXT NOT NULL,
    raw_text TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ({STATUS_CHECK})),
    policy_version TEXT NOT NULL,
    total REAL NOT NULL,
    violation_count INTEGER NOT NULL,
    review_count INTEGER NOT NULL,
    summary TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    replaces_id INTEGER REFERENCES claims(id)
);

CREATE TABLE IF NOT EXISTS lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    claim_id INTEGER NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    description TEXT NOT NULL,
    category TEXT NOT NULL,
    amount REAL NOT NULL,
    people INTEGER NOT NULL,
    nights INTEGER NOT NULL,
    has_receipt INTEGER NOT NULL,
    flags_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS decisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    claim_id INTEGER NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
    decision TEXT NOT NULL,
    comment TEXT NOT NULL,
    decided_at TEXT NOT NULL
);
"""


def db_path() -> str:
    """The database file, from EXPENSE_CHECK_DB when it is set."""
    return os.environ.get("EXPENSE_CHECK_DB") or DEFAULT_DB


def connect(path: Optional[str] = None) -> sqlite3.Connection:
    """Open the database and create any missing tables."""
    conn = sqlite3.connect(path if path is not None else db_path())
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.executescript(SCHEMA)
    _add_missing_columns(conn)
    conn.commit()
    return conn


def _add_missing_columns(conn: sqlite3.Connection) -> None:
    """Upgrade a database created before resubmission existed."""
    columns = {row["name"] for row in conn.execute("PRAGMA table_info(claims)")}
    if "replaces_id" not in columns:
        conn.execute("ALTER TABLE claims ADD COLUMN replaces_id INTEGER")


def init_db(path: Optional[str] = None) -> None:
    """Create the tables on startup if they are missing."""
    with closing(connect(path)):
        pass


def save_claim(
    conn: sqlite3.Connection,
    *,
    submitted_by: str,
    raw_text: str,
    checked: dict,
    summary: str,
    replaces_id: Optional[int] = None,
) -> int:
    """Store a checked claim as a draft and return its id."""
    now = _now()
    cursor = conn.execute(
        "INSERT INTO claims (submitted_by, raw_text, status, policy_version, total,"
        " violation_count, review_count, summary, created_at, updated_at, replaces_id)"
        " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            submitted_by,
            raw_text,
            "draft",
            checked["policy_version"],
            checked["total"],
            checked["violation_count"],
            checked["review_count"],
            summary,
            now,
            now,
            replaces_id,
        ),
    )
    claim_id = int(cursor.lastrowid)
    for position, line in enumerate(checked["lines"], start=1):
        conn.execute(
            "INSERT INTO lines (claim_id, position, description, category, amount,"
            " people, nights, has_receipt, flags_json)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                claim_id,
                position,
                line["description"],
                line["category"],
                line["amount"],
                line["people"],
                line["nights"],
                1 if line["has_receipt"] else 0,
                json.dumps(line["flags"]),
            ),
        )
    conn.commit()
    return claim_id


def get_claim(conn: sqlite3.Connection, claim_id: int) -> Optional[dict]:
    """Return one claim with its lines, decisions and resubmission links, or None."""
    row = conn.execute(
        f"SELECT *, {REPLACED_BY_SQL}, {LATEST_COMMENT_SQL} FROM claims c WHERE id = ?",
        (claim_id,),
    ).fetchone()
    if row is None:
        return None
    claim = _claim(row)
    claim["raw_text"] = row["raw_text"]
    claim["lines"] = _lines(conn, claim_id)
    claim["decisions"] = _decisions(conn, claim_id)
    claim["replaces"] = _replaces(conn, row["replaces_id"])
    return claim


def list_claims(
    conn: sqlite3.Connection,
    status: Optional[str] = None,
    submitted_by: Optional[str] = None,
) -> list[dict]:
    """Return claims without their lines, newest first.

    submitted_by matches names case-insensitively, ignoring outer spaces.
    """
    where, params = [], []
    if status is not None:
        where.append("status = ?")
        params.append(status)
    if submitted_by is not None:
        where.append("lower(trim(submitted_by)) = lower(trim(?))")
        params.append(submitted_by)
    clause = f" WHERE {' AND '.join(where)}" if where else ""
    rows = conn.execute(
        f"SELECT *, {REPLACED_BY_SQL}, {LATEST_COMMENT_SQL} FROM claims c{clause}"
        " ORDER BY created_at DESC, id DESC",
        params,
    ).fetchall()
    return [_claim(row) for row in rows]


def replacement_of(conn: sqlite3.Connection, claim_id: int) -> Optional[int]:
    """The id of the claim sent in place of claim_id, ignoring drafts, or None."""
    row = conn.execute(
        "SELECT id FROM claims WHERE replaces_id = ? AND status != 'draft'"
        " ORDER BY id DESC LIMIT 1",
        (claim_id,),
    ).fetchone()
    return int(row["id"]) if row else None


def set_status(conn: sqlite3.Connection, claim_id: int, status: str) -> None:
    """Move a claim to another status."""
    conn.execute(
        "UPDATE claims SET status = ?, updated_at = ? WHERE id = ?",
        (status, _now(), claim_id),
    )
    conn.commit()


def add_decision(
    conn: sqlite3.Connection, claim_id: int, decision: str, comment: str
) -> None:
    """Store a decision and move the claim to approved or returned."""
    status = "approved" if decision == "approve" else "returned"
    now = _now()
    conn.execute(
        "INSERT INTO decisions (claim_id, decision, comment, decided_at)"
        " VALUES (?, ?, ?, ?)",
        (claim_id, decision, comment, now),
    )
    conn.execute(
        "UPDATE claims SET status = ?, updated_at = ? WHERE id = ?",
        (status, now, claim_id),
    )
    conn.commit()


def _claim(row: sqlite3.Row) -> dict:
    claim = {name: row[name] for name in CLAIM_COLUMNS}
    claim["replaced_by_id"] = row["replaced_by_id"]
    claim["decision_comment"] = row["decision_comment"]
    return claim


def _replaces(conn: sqlite3.Connection, replaces_id: Optional[int]) -> Optional[dict]:
    """The returned claim this one replaces, with the manager's comment."""
    if replaces_id is None:
        return None
    decisions = _decisions(conn, replaces_id)
    latest = decisions[-1] if decisions else None
    return {
        "id": replaces_id,
        "returned_comment": latest["comment"] if latest else "",
        "returned_at": latest["decided_at"] if latest else None,
    }


def _lines(conn: sqlite3.Connection, claim_id: int) -> list[dict]:
    rows = conn.execute(
        "SELECT description, category, amount, people, nights, has_receipt, flags_json"
        " FROM lines WHERE claim_id = ? ORDER BY position",
        (claim_id,),
    ).fetchall()
    return [
        {
            "description": row["description"],
            "category": row["category"],
            "amount": row["amount"],
            "people": row["people"],
            "nights": row["nights"],
            "has_receipt": bool(row["has_receipt"]),
            "flags": json.loads(row["flags_json"]),
        }
        for row in rows
    ]


def _decisions(conn: sqlite3.Connection, claim_id: int) -> list[dict]:
    rows = conn.execute(
        "SELECT id, decision, comment, decided_at FROM decisions"
        " WHERE claim_id = ? ORDER BY id",
        (claim_id,),
    ).fetchall()
    return [dict(row) for row in rows]


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")
