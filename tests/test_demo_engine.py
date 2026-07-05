"""Demo engine behavior: stage order, partial-before-result, calibrate flag, errors."""

import pytest

from volfit_ui.demo_engine import DEMO_ROOTS, DemoEngine
from volfit_ui.engine import NoDataError


def make_engine() -> DemoEngine:
    return DemoEngine(pace=0.0)


def test_roots_and_expirations() -> None:
    engine = make_engine()
    assert engine.list_roots() == list(DEMO_ROOTS)
    exps = engine.list_expirations("DEMO")
    assert len(exps) == 26
    assert exps == sorted(exps)
    assert all(len(exp) == 8 and exp.isdigit() for exp in exps)


def test_unknown_root_raises() -> None:
    engine = make_engine()
    with pytest.raises(NoDataError):
        engine.list_expirations("NOPE")
    with pytest.raises(NoDataError):
        engine.fit(root="NOPE", exp="20260731", date="20260710", time="14:15", calibrate=True)


def test_fit_stages_and_partial() -> None:
    engine = make_engine()
    stages: list[str] = []
    partials: list[dict] = []
    result = engine.fit(
        root="demo", exp="20260731", date="20260710", time="14:15", calibrate=True,
        progress=lambda evt: stages.append(evt["stage"]),
        partial=partials.append,
    )
    assert stages == ["connecting", "chain", "forward", "vols", "vols_done", "calibrating", "calibrated"]
    assert len(partials) == 1
    assert partials[0]["calibration"] is None  # market data first, no calibration yet
    assert result["calibration"] is not None
    assert result["query"] == {"root": "DEMO", "expiration": "20260731", "date": "20260710", "time": "14:15"}


def test_fit_without_calibration() -> None:
    engine = make_engine()
    stages: list[str] = []
    result = engine.fit(
        root="ACME", exp="20260731", date="20260710", time="14:15", calibrate=False,
        progress=lambda evt: stages.append(evt["stage"]),
    )
    assert result["calibration"] is None
    assert "calibrating" not in stages


def test_fit_does_not_mutate_fixture() -> None:
    engine = make_engine()
    first = engine.fit(root="DEMO", exp="20260731", date="20260710", time="14:15", calibrate=False)
    assert first["calibration"] is None
    second = engine.fit(root="DEMO", exp="20260731", date="20260710", time="14:15", calibrate=True)
    assert second["calibration"] is not None  # earlier calibrate=False must not have stripped the fixture
