"""JSON API and pages for Expense Check."""

import sqlite3
from contextlib import asynccontextmanager, closing
from pathlib import Path
from typing import Iterator, Literal, Optional

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator

from app import db, llm, pipeline, rules

load_dotenv()

STATIC_DIR = Path(__file__).with_name("static")


@asynccontextmanager
async def lifespan(_: FastAPI) -> Iterator[None]:
    db.init_db()
    yield


app = FastAPI(title="Expense Check", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


class CheckRequest(BaseModel):
    text: str = Field(min_length=1, max_length=2000)
    submitted_by: str = ""
    replaces_id: Optional[int] = None

    @field_validator("text")
    @classmethod
    def text_is_not_blank(cls, value: str) -> str:
        text = value.strip()
        if not text:
            raise ValueError("text must not be empty")
        return text


class DecisionRequest(BaseModel):
    decision: Literal["approve", "return"]
    comment: str = ""


def get_conn() -> Iterator[sqlite3.Connection]:
    with closing(db.connect()) as conn:
        yield conn


@app.get("/", include_in_schema=False)
def staff_page() -> FileResponse:
    return FileResponse(STATIC_DIR / "staff.html", media_type="text/html")


@app.get("/review", include_in_schema=False)
def review_page() -> FileResponse:
    return FileResponse(STATIC_DIR / "review.html", media_type="text/html")


@app.get("/policy", include_in_schema=False)
def policy_page() -> FileResponse:
    return FileResponse(STATIC_DIR / "policy.html", media_type="text/html")


@app.get("/api/policy")
def get_policy() -> dict:
    """The policy the rules engine checks against, read from app/policy.json."""
    return rules.load_policy()


@app.post("/api/claims/check")
def check_claim(body: CheckRequest) -> dict:
    problem = llm.config_problem()
    if problem is not None:
        raise HTTPException(status_code=503, detail=problem)
    if body.replaces_id is not None:
        with closing(db.connect()) as conn:
            _check_resubmission(conn, body.replaces_id, body.submitted_by)
    try:
        return pipeline.run_check(body.text, body.submitted_by, body.replaces_id)
    except llm.LLMError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/api/claims/{claim_id}/submit")
def submit_claim(
    claim_id: int, conn: sqlite3.Connection = Depends(get_conn)
) -> dict:
    claim = _claim_or_404(conn, claim_id)
    if claim["status"] != "draft":
        raise HTTPException(
            status_code=409, detail=f"claim is {claim['status']}, not draft"
        )
    if claim["replaces_id"] is not None:
        _check_resubmission(conn, claim["replaces_id"], claim["submitted_by"])
    db.set_status(conn, claim_id, "submitted")
    return _claim_or_404(conn, claim_id)


@app.get("/api/claims")
def list_claims(
    status: Optional[str] = None,
    submitted_by: Optional[str] = None,
    conn: sqlite3.Connection = Depends(get_conn),
) -> list[dict]:
    return db.list_claims(conn, status, submitted_by)


@app.get("/api/claims/{claim_id}")
def get_claim(claim_id: int, conn: sqlite3.Connection = Depends(get_conn)) -> dict:
    return _claim_or_404(conn, claim_id)


@app.post("/api/claims/{claim_id}/decision")
def decide_claim(
    claim_id: int,
    body: DecisionRequest,
    conn: sqlite3.Connection = Depends(get_conn),
) -> dict:
    claim = _claim_or_404(conn, claim_id)
    if claim["status"] != "submitted":
        raise HTTPException(
            status_code=409, detail=f"claim is {claim['status']}, not submitted"
        )
    comment = body.comment.strip()
    if body.decision == "return" and not comment:
        raise HTTPException(
            status_code=422, detail="returning a claim needs a comment"
        )
    if body.decision == "approve" and claim["violation_count"] > 0 and not comment:
        raise HTTPException(
            status_code=422,
            detail="approving a claim with violations needs a reason",
        )
    db.add_decision(conn, claim_id, body.decision, comment)
    return _claim_or_404(conn, claim_id)


def _check_resubmission(
    conn: sqlite3.Connection, original_id: int, submitted_by: str
) -> None:
    """Allow a claim to replace original_id only if it was returned to this person."""
    original = db.get_claim(conn, original_id)
    if original is None:
        raise HTTPException(
            status_code=404, detail=f"claim {original_id} not found"
        )
    if original["status"] != "returned":
        raise HTTPException(
            status_code=409,
            detail=f"claim {original_id} is {original['status']};"
            " only returned claims can be resubmitted",
        )
    if original["submitted_by"].strip().lower() != submitted_by.strip().lower():
        raise HTTPException(
            status_code=422,
            detail=f"claim {original_id} belongs to {original['submitted_by']};"
            " only they can resubmit it",
        )
    replacement = db.replacement_of(conn, original_id)
    if replacement is not None:
        raise HTTPException(
            status_code=409,
            detail=f"claim {original_id} was already resubmitted as claim {replacement}",
        )


def _claim_or_404(conn: sqlite3.Connection, claim_id: int) -> dict:
    claim = db.get_claim(conn, claim_id)
    if claim is None:
        raise HTTPException(status_code=404, detail=f"claim {claim_id} not found")
    return claim
