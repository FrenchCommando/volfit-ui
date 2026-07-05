"""The engine plug interface: the app is pure transport, an engine does the work.

An engine produces FitResponse-shaped dicts (see schemas.py). The default engine is the
built-in demo (canned data, simulated latency). To plug in a real engine, point the
VOLFIT_ENGINE env var at a factory:

    VOLFIT_ENGINE="my_package.my_module:create_engine"

The factory is called with no arguments and must return an object satisfying FitEngine.
"""

import importlib
import os
from collections.abc import Callable
from typing import Protocol

ENGINE_ENV_VAR = "VOLFIT_ENGINE"

# progress({"stage": ..., "message": ...}) — stages the frontend times: "vols",
# "vols_done", "calibrating", "calibrated", "calib_failed"; anything else is informative.
ProgressFn = Callable[[dict], None]
# partial(fit_response_dict) — market data ready, calibration still None.
PartialFn = Callable[[dict], None]


class NoDataError(Exception):
    """No data exists for the requested root/expiration/date/time (mapped to HTTP 404)."""


class FitEngine(Protocol):
    def list_roots(self) -> list[str]:
        """All roots offered in the UI's root search."""
        ...

    def list_expirations(self, root: str) -> list[str]:
        """Available expirations for a root, sorted YYYYMMDD. Raises NoDataError."""
        ...

    def fit(
        self, root: str, exp: str, date: str, time: str, calibrate: bool,
        progress: ProgressFn | None = None, partial: PartialFn | None = None,
    ) -> dict:
        """Run one snapshot fit; returns a FitResponse-shaped dict.

        exp/date are YYYYMMDD, time is HH:MM[:SS]. Emits progress events as it goes and
        calls `partial` once market data is ready (before calibration). Calibration is
        best-effort: on failure, emit a "calib_failed" progress event and return the
        response with calibration=None. Raises NoDataError (-> 404) or ValueError (-> 422).
        """
        ...


def load_engine() -> FitEngine:
    """Build the engine from VOLFIT_ENGINE ("module:factory"), or the demo by default."""
    spec = os.environ.get(ENGINE_ENV_VAR, "").strip()
    if not spec:
        from .demo_engine import DemoEngine

        return DemoEngine()
    module_name, _, factory_name = spec.partition(":")
    module = importlib.import_module(module_name)
    factory = getattr(module, factory_name or "create_engine")
    return factory()
