"""Tests for returning and resubmitting claims, and for approving with a reason."""

import sqlite3

import pytest
from fastapi.testclient import TestClient

from app import db, llm
from app.main import app

PITCH_LINE = {
    "description": "Dinner for 3",
    "category": "meal",
    "amount": 620,
    "people": 3,
    "nights": 1,
    "has_receipt": False,
}

CLEAN_LINE = {
    "description": "Team lunch for 4",
    "category": "meal",
    "amount": 340,
    "people": 4,
    "nights": 1,
    "has_receipt": True,
}


@pytest.fixture
def client(tmp_path, monkeypatch) -> TestClient:
    monkeypatch.setenv("EXPENSE_CHECK_DB", str(tmp_path / "test.db"))
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key")
    monkeypatch.setenv("CLAUDE_MODEL", "claude-haiku-5-5")
    return TestClient(app)


@pytest.fixture
def model(monkeypatch) -> dict:
    """A fake model whose next extraction can be swapped per test."""
    state = {"lines": [dict(PITCH_LINE)], "calls": 0}

    def extract(text: str) -> list:
        state["calls"] += 1
        return [dict(line) for line in state["lines"]]

    monkeypatch.setattr(llm, "extract_lines", extract)
    monkeypatch.setattr(llm, "summarise", lambda checked: llm.template_summary(checked))
    return state


def check(client, name="Sara A.", text="Dinner for 3, 620 SAR, no receipt", replaces=None):
    body = {"text": text, "submitted_by": name}
    if replaces is not None:
        body["replaces_id"] = replaces
    return client.post("/api/claims/check", json=body)


def submitted(client, **kwargs) -> dict:
    claim = check(client, **kwargs).json()
    response = client.post(f"/api/claims/{claim['id']}/submit")
    assert response.status_code == 200
    return response.json()


def returned(client, comment="Please attach the dinner receipt.", **kwargs) -> dict:
    claim = submitted(client, **kwargs)
    response = client.post(
        f"/api/claims/{claim['id']}/decision",
        json={"decision": "return", "comment": comment},
    )
    assert response.status_code == 200
    return response.json()


# Approving with a reason


def test_approving_violations_without_a_reason_is_refused(client, model) -> None:
    claim = submitted(client)
    response = client.post(
        f"/api/claims/{claim['id']}/decision", json={"decision": "approve", "comment": "  "}
    )
    assert response.status_code == 422
    assert "reason" in response.json()["detail"]
    assert client.get(f"/api/claims/{claim['id']}").json()["status"] == "submitted"


def test_approving_violations_with_a_reason_stores_it(client, model) -> None:
    claim = submitted(client)
    response = client.post(
        f"/api/claims/{claim['id']}/decision",
        json={"decision": "approve", "comment": "Client dinner agreed in advance."},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "approved"
    assert body["decisions"][-1]["comment"] == "Client dinner agreed in advance."
    assert body["decision_comment"] == "Client dinner agreed in advance."


def test_approving_a_clean_claim_needs_no_reason(client, model) -> None:
    model["lines"] = [dict(CLEAN_LINE)]
    claim = submitted(client)
    assert claim["violation_count"] == 0
    response = client.post(
        f"/api/claims/{claim['id']}/decision", json={"decision": "approve", "comment": ""}
    )
    assert response.status_code == 200
    assert response.json()["status"] == "approved"


def test_review_only_claim_can_be_approved_without_a_reason(client, model) -> None:
    model["lines"] = [dict(CLEAN_LINE, category="other", people=1)]
    claim = submitted(client)
    assert claim["violation_count"] == 0 and claim["review_count"] == 1
    response = client.post(
        f"/api/claims/{claim['id']}/decision", json={"decision": "approve", "comment": ""}
    )
    assert response.status_code == 200


# Listing a person's claims


def test_claims_can_be_listed_by_name(client, model) -> None:
    mine = check(client, name="Sara A.").json()
    check(client, name="Fahad M.")
    response = client.get("/api/claims", params={"submitted_by": "  sara a. "})
    assert [c["id"] for c in response.json()] == [mine["id"]]


def test_name_and_status_filters_combine(client, model) -> None:
    draft = check(client).json()
    sent = submitted(client)
    response = client.get(
        "/api/claims", params={"submitted_by": "Sara A.", "status": "submitted"}
    )
    assert [c["id"] for c in response.json()] == [sent["id"]]
    assert draft["id"] != sent["id"]


def test_list_shows_the_managers_comment(client, model) -> None:
    claim = returned(client, comment="Receipt please.")
    listed = client.get("/api/claims", params={"submitted_by": "Sara A."}).json()
    assert listed[0]["id"] == claim["id"]
    assert listed[0]["decision_comment"] == "Receipt please."


# Resubmitting


def test_resubmission_links_to_the_returned_claim(client, model) -> None:
    original = returned(client, comment="Please attach the dinner receipt.")
    model["lines"] = [dict(PITCH_LINE, has_receipt=True)]
    response = check(client, text="Dinner for 3, 620 SAR, receipt attached", replaces=original["id"])
    assert response.status_code == 200
    fixed = response.json()
    assert fixed["status"] == "draft"
    assert fixed["replaces_id"] == original["id"]
    assert fixed["replaces"]["id"] == original["id"]
    assert fixed["replaces"]["returned_comment"] == "Please attach the dinner receipt."
    assert [f["rule_id"] for f in fixed["lines"][0]["flags"]] == ["MEAL-01"]


def test_original_shows_its_replacement_once_sent(client, model) -> None:
    original = returned(client)
    fixed = check(client, replaces=original["id"]).json()
    assert client.get(f"/api/claims/{original['id']}").json()["replaced_by_id"] is None
    client.post(f"/api/claims/{fixed['id']}/submit")
    again = client.get(f"/api/claims/{original['id']}").json()
    assert again["status"] == "returned"
    assert again["replaced_by_id"] == fixed["id"]


def test_detail_includes_the_original_text(client, model) -> None:
    original = returned(client, text="Dinner for 3, 620 SAR, no receipt")
    detail = client.get(f"/api/claims/{original['id']}").json()
    assert detail["raw_text"] == "Dinner for 3, 620 SAR, no receipt"


def test_only_returned_claims_can_be_resubmitted(client, model) -> None:
    pending = submitted(client)
    calls = model["calls"]
    response = check(client, replaces=pending["id"])
    assert response.status_code == 409
    assert model["calls"] == calls, "no model call for a refused resubmission"


def test_someone_else_cannot_resubmit(client, model) -> None:
    original = returned(client, name="Sara A.")
    response = check(client, name="Fahad M.", replaces=original["id"])
    assert response.status_code == 422


def test_name_match_ignores_case_and_spaces(client, model) -> None:
    original = returned(client, name="Sara A.")
    assert check(client, name=" sara a. ", replaces=original["id"]).status_code == 200


def test_unknown_original_is_404(client, model) -> None:
    assert check(client, replaces=999).status_code == 404


def test_a_claim_can_only_be_resubmitted_once(client, model) -> None:
    original = returned(client)
    first = check(client, replaces=original["id"]).json()
    second = check(client, replaces=original["id"]).json()
    assert client.post(f"/api/claims/{first['id']}/submit").status_code == 200
    late = client.post(f"/api/claims/{second['id']}/submit")
    assert late.status_code == 409
    assert check(client, replaces=original["id"]).status_code == 409


def test_resubmission_is_reviewed_like_any_claim(client, model) -> None:
    original = returned(client)
    fixed = check(client, replaces=original["id"]).json()
    client.post(f"/api/claims/{fixed['id']}/submit")
    queue = client.get("/api/claims", params={"status": "submitted"}).json()
    assert [c["id"] for c in queue] == [fixed["id"]]
    assert queue[0]["replaces_id"] == original["id"]


# Upgrading an existing database


def test_old_database_gains_the_new_column(tmp_path) -> None:
    path = str(tmp_path / "old.db")
    conn = sqlite3.connect(path)
    conn.executescript(
        """
        CREATE TABLE claims (
            id INTEGER PRIMARY KEY AUTOINCREMENT, submitted_by TEXT NOT NULL,
            raw_text TEXT NOT NULL, status TEXT NOT NULL, policy_version TEXT NOT NULL,
            total REAL NOT NULL, violation_count INTEGER NOT NULL,
            review_count INTEGER NOT NULL, summary TEXT NOT NULL,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        INSERT INTO claims (submitted_by, raw_text, status, policy_version, total,
            violation_count, review_count, summary, created_at, updated_at)
        VALUES ('Sara A.', 'Taxi 90 SAR', 'submitted', '2026-11-v1', 90, 1, 0, 's',
            '2026-11-01T10:00:00+00:00', '2026-11-01T10:00:00+00:00');
        """
    )
    conn.commit()
    conn.close()

    upgraded = db.connect(path)
    claim = db.get_claim(upgraded, 1)
    upgraded.close()
    assert claim is not None
    assert claim["replaces_id"] is None
    assert claim["replaces"] is None
