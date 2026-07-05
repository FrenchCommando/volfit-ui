"""API transport tests against the demo engine (pace=0: no simulated latency)."""

from fastapi.testclient import TestClient

from volfit_ui.app import create_app
from volfit_ui.demo_engine import DemoEngine
from volfit_ui.schemas import FitResponse

FIT_BODY = {"root": "DEMO", "exp": "20260731", "date": "20260710", "time": "14:15", "calibrate": True}


def make_client() -> TestClient:
    return TestClient(create_app(engine=DemoEngine(pace=0.0)))


def test_health() -> None:
    response = make_client().get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_roots() -> None:
    response = make_client().get("/api/roots")
    assert response.status_code == 200
    assert response.json()["roots"] == ["ACME", "DEMO", "XMPL"]


def test_expirations_ok_and_404() -> None:
    client = make_client()
    ok = client.get("/api/expirations", params={"root": "DEMO"})
    assert ok.status_code == 200
    assert len(ok.json()["expirations"]) == 26
    missing = client.get("/api/expirations", params={"root": "NOPE"})
    assert missing.status_code == 404


def test_fit_returns_valid_response() -> None:
    response = make_client().post("/api/fit", json=FIT_BODY)
    assert response.status_code == 200
    fit = FitResponse.model_validate(response.json())
    assert fit.calibration is not None
    assert fit.calibration.success
    assert list(fit.calibration.curves)  # at least one named curve
    assert fit.query.root == "DEMO"


def test_fit_without_calibration() -> None:
    response = make_client().post("/api/fit", json={**FIT_BODY, "calibrate": False})
    assert response.status_code == 200
    assert response.json()["calibration"] is None


def test_fit_bad_input_422_and_unknown_root_404() -> None:
    client = make_client()
    assert client.post("/api/fit", json={**FIT_BODY, "date": "2026-07-10"}).status_code == 422
    assert client.post("/api/fit", json={**FIT_BODY, "time": "2pm"}).status_code == 422
    assert client.post("/api/fit", json={**FIT_BODY, "root": "NOPE"}).status_code == 404


def _sse_events(text: str) -> list[str]:
    return [line.split(" ", 1)[1] for line in text.splitlines() if line.startswith("event: ")]


def test_stream_event_sequence() -> None:
    client = make_client()
    with client.stream("GET", "/api/fit/stream", params={
        "root": "DEMO", "exp": "20260731", "date": "20260710", "time": "14:15", "calibrate": "true",
    }) as response:
        assert response.status_code == 200
        body = "".join(response.iter_text())
    events = _sse_events(body)
    # progress events surround exactly one partial, and the stream ends with the result
    assert events[-1] == "result"
    assert events.count("partial") == 1
    assert events.index("partial") < events.index("result")
    assert "failed" not in events
    assert events.count("progress") >= 5


def test_stream_failure_is_failed_event() -> None:
    client = make_client()
    with client.stream("GET", "/api/fit/stream", params={
        "root": "NOPE", "exp": "20260731", "date": "20260710", "time": "14:15",
    }) as response:
        body = "".join(response.iter_text())
    assert _sse_events(body) == ["failed"]
