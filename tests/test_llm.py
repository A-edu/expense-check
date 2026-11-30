"""Tests for the model module. No network, no real model calls."""

import json

import pytest

from app import llm

LINE = {
    "description": "Dinner for 3",
    "category": "meal",
    "amount": 620,
    "people": 3,
    "nights": 1,
    "has_receipt": False,
}


class Block:
    def __init__(self, text: str, type: str = "text") -> None:
        self.text = text
        self.type = type


class Response:
    def __init__(self, blocks: list) -> None:
        self.content = blocks


class Messages:
    def __init__(self, reply) -> None:
        self.reply = reply
        self.calls: list[dict] = []

    def create(self, **kwargs) -> Response:
        self.calls.append(kwargs)
        if isinstance(self.reply, Exception):
            raise self.reply
        return Response([Block(self.reply)])


class Client:
    def __init__(self, reply) -> None:
        self.messages = Messages(reply)


@pytest.fixture
def stub(monkeypatch):
    """Install a fake client and return a function that sets its reply."""
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key")
    monkeypatch.setenv("CLAUDE_MODEL", "claude-haiku-5-5")
    holder = {"client": Client("")}

    monkeypatch.setattr(llm, "_client", lambda: holder["client"])

    def install(reply) -> Client:
        holder["client"] = Client(reply)
        return holder["client"]

    return install


def test_extract_lines_returns_the_lines_the_model_sent(stub) -> None:
    stub(json.dumps({"lines": [LINE]}))

    assert llm.extract_lines("Dinner for 3 people, 620 SAR, no receipt.") == [LINE]


def test_extract_lines_sends_an_object_rooted_schema(stub) -> None:
    client = stub(json.dumps({"lines": [LINE]}))

    llm.extract_lines("anything")

    fmt = client.messages.calls[0]["output_config"]["format"]
    schema = fmt["schema"]
    assert fmt["type"] == "json_schema"
    assert schema["type"] == "object"
    assert schema["properties"]["lines"]["type"] == "array"
    assert schema["additionalProperties"] is False
    assert schema["required"] == ["lines"]
    item = schema["properties"]["lines"]["items"]
    assert item["additionalProperties"] is False
    assert item["required"] == list(llm.FIELDS)


def test_extract_lines_sends_no_sampling_parameters(stub) -> None:
    client = stub(json.dumps({"lines": [LINE]}))

    llm.extract_lines("anything")

    call = client.messages.calls[0]
    assert "temperature" not in call
    assert "top_p" not in call
    assert "top_k" not in call


def test_extract_lines_uses_the_configured_model(stub) -> None:
    client = stub(json.dumps({"lines": [LINE]}))

    llm.extract_lines("anything")

    assert client.messages.calls[0]["model"] == "claude-haiku-5-5"


def test_extract_lines_ignores_non_text_blocks(stub) -> None:
    client = stub(json.dumps({"lines": [LINE]}))
    client.messages.reply = "unused"

    def create(**kwargs):
        client.messages.calls.append(kwargs)
        return Response([Block("", type="thinking"), Block(json.dumps({"lines": [LINE]}))])

    client.messages.create = create

    assert llm.extract_lines("anything") == [LINE]


def test_extract_lines_drops_unknown_fields(stub) -> None:
    stub(json.dumps({"lines": [{**LINE, "notes": "ignored"}]}))

    assert llm.extract_lines("anything") == [LINE]


def test_extract_lines_rejects_prose_instead_of_json(stub) -> None:
    stub("Dinner for 3 people, no receipt.")

    with pytest.raises(llm.LLMError, match="unparseable JSON"):
        llm.extract_lines("anything")


def test_extract_lines_rejects_a_bare_array(stub) -> None:
    stub(json.dumps([LINE]))

    with pytest.raises(llm.LLMError, match="list of expense lines"):
        llm.extract_lines("anything")


def test_extract_lines_wraps_a_failed_call(stub) -> None:
    stub(RuntimeError("connection reset"))

    with pytest.raises(llm.LLMError, match="connection reset"):
        llm.extract_lines("anything")


def test_summarise_returns_the_model_text(stub) -> None:
    stub("MEAL-01 and RCPT-01 are flagged.")

    assert llm.summarise({"lines": []}) == "MEAL-01 and RCPT-01 are flagged."


def test_summarise_falls_back_to_the_template_on_failure(stub) -> None:
    stub(RuntimeError("summary model down"))

    checked = {
        "lines": [{"flags": [{"rule_id": "MEAL-01"}]}],
        "total": 620,
        "violation_count": 1,
        "review_count": 0,
    }

    assert llm.summarise(checked) == llm.template_summary(checked)


def test_config_problem_names_the_missing_settings(monkeypatch) -> None:
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.delenv("CLAUDE_MODEL", raising=False)

    problem = llm.config_problem()

    assert problem is not None
    assert "ANTHROPIC_API_KEY" in problem
    assert "CLAUDE_MODEL" in problem
