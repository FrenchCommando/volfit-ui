"""Schema and engine-loader checks."""

import json
from importlib import resources

from volfit_ui.demo_engine import DemoEngine
from volfit_ui.engine import ENGINE_ENV_VAR, load_engine
from volfit_ui.schemas import FitResponse


def test_fixture_validates_against_schema() -> None:
    text = resources.files("volfit_ui").joinpath("demo_fixture.json").read_text(encoding="utf-8")
    fit = FitResponse.model_validate(json.loads(text))
    assert fit.calibration is not None
    assert set(fit.calibration.curves) == {"smooth", "final"}
    lengths = {len(curve) for curve in fit.calibration.curves.values()}
    assert lengths == {len(fit.calibration.logStrikes)}
    assert len(fit.quotes) == len(fit.vols.strikes)


def test_load_engine_default_is_demo(monkeypatch) -> None:
    monkeypatch.delenv(ENGINE_ENV_VAR, raising=False)
    assert isinstance(load_engine(), DemoEngine)


def test_load_engine_env_factory(monkeypatch) -> None:
    monkeypatch.setenv(ENGINE_ENV_VAR, "volfit_ui.demo_engine:DemoEngine")
    engine = load_engine()
    assert isinstance(engine, DemoEngine)
