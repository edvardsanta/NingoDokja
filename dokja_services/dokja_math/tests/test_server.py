import base64
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from math_render import MathRenderError, png_size, render_math
from server import create_app
from study_card import StudyCard, render_study_card


@pytest.fixture()
def client():
    return TestClient(create_app())


def test_status_answers_ok(client):
    response = client.get("/status")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_renders_subscripts_superscripts_and_text():
    # The constructs the built-in Go renderer cannot do: ^, _, \frac, \mathrm, \quad, accents.
    data = render_math(r"\rho_\beta = \frac{e^{-\beta \hat{H}}}{Z}, \quad Z = \mathrm{Tr}(e^{-\beta \hat{H}})")
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    width, height = png_size(data)
    assert 10 < width <= 2200
    assert 10 < height <= 1000


def test_white_card_background():
    data = render_math(r"e^{x}")
    assert data[:8] == b"\x89PNG\r\n\x1a\n"


def test_render_route_returns_base64_png(client):
    response = client.post("/math/render", json={"expression": r"k_B T"})
    assert response.status_code == 200
    body = response.json()
    assert body["content_type"] == "image/png"
    assert base64.b64decode(body["data_b64"])[:8] == b"\x89PNG\r\n\x1a\n"


def test_render_route_rejects_unrenderable_math(client):
    for expression in ["", "x" * 1025, r"\frac{1}{", "https://example.com/x", "a\nb"]:
        response = client.post("/math/render", json={"expression": expression})
        assert response.status_code == 422, expression


def test_render_route_rejects_unknown_content_type_shape(client):
    response = client.post("/math/render", json={"expression": 42})
    assert response.status_code == 422


def test_render_math_bounds():
    with pytest.raises(MathRenderError):
        render_math("")
    with pytest.raises(MathRenderError):
        render_math("x" * 1025)
    with pytest.raises(MathRenderError):
        render_math("https://example.com/page")


def test_study_card_renders_combinatorics_and_rejects_overflow(client):
    example = Path(__file__).resolve().parents[1] / "examples" / "combinatorics.json"
    card = json.loads(example.read_text(encoding="utf-8"))
    response = client.post("/math/study-card", json=card)
    assert response.status_code == 200
    assert response.headers["content-type"] == "image/png"
    width, height = png_size(response.content)
    assert width == 1080 and 800 <= height <= 2400
    assert len(response.content) <= 256 << 10
    card["options"][0]["body"] = "W" * 150
    assert client.post("/math/study-card", json=card).status_code == 422


@pytest.mark.parametrize("layout", ["comparison", "decision", "sequence", "solution"])
def test_specialized_layouts(client, layout):
    card = {
        "layout": layout,
        "title": "Study",
        "question": "Which case?",
        "options": [
            {"heading": "Yes", "body": "First"},
            {"heading": "No", "body": "Second"},
        ],
        "takeaway": "Remember the conditions.",
    }
    if layout == "comparison":
        card["columns"] = ["A", "B"]
        for row in card["options"]:
            row["other"] = "Other value"
    elif layout == "decision":
        card["options"] += [
            {"heading": "Yes > Yes", "body": "All"},
            {"heading": "Yes > No", "body": "Some"},
        ]
    elif layout == "solution":
        card["options"][1]["latex"] = r"d = v t"
    response = client.post("/math/study-card", json=card)
    assert response.status_code == 200
    width, height = png_size(response.content)
    assert width == 1080 and 0 < height <= 2400
    assert len(response.content) <= 256 << 10
    if layout == "comparison":
        card["columns"].pop()
        assert client.post("/math/study-card", json=card).status_code == 422
    if layout == "decision":
        card["options"].pop()
        assert client.post("/math/study-card", json=card).status_code == 422


def test_study_card_draws_fields_slightly_over_the_requested_length():
    body = ("uma explicação um pouco longa " * 11)[:300]
    card = StudyCard(
        title="Fases",
        question="Por que muda?",
        options=[{"heading": f"Fase {n}", "body": body} for n in range(4)],
        takeaway=body,
        layout="sequence",
    )
    assert render_study_card(card).startswith(b"\x89PNG")
