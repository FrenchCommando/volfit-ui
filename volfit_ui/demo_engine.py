"""Demo engine: canned synthetic data with simulated latency.

Serves the committed demo_fixture.json (generated from scratch by tools/make_fixture.py —
a smooth synthetic smile, fabricated quotes, placeholder parameters) through the same
staged flow a real engine would use, so the SSE path, progress timings, and charts are
all exercised without any data provider. Total simulated latency ~1s, scaled by `pace`
(VOLFIT_DEMO_PACE env var, 0 disables the sleeps for tests).
"""

import copy
import datetime as dt
import json
import os
import time
from importlib import resources

from .engine import NoDataError, PartialFn, ProgressFn

DEMO_ROOTS = ("DEMO", "ACME", "XMPL")

# (stage, message, sleep-seconds) played back before the partial payload.
_STAGES = (
    ("connecting", "Connecting to demo data…", 0.15),
    ("chain", "Loading chain snapshot…", 0.30),
    ("forward", "Resolving forward and discount…", 0.15),
    ("vols", "Computing implied vols…", 0.0),
    ("vols_done", "Implied vols ready", 0.20),
)
_CALIB_SLEEP = 0.25


def _load_fixture() -> dict:
    text = resources.files(__package__).joinpath("demo_fixture.json").read_text(encoding="utf-8")
    return json.loads(text)


class DemoEngine:
    def __init__(self, pace: float | None = None) -> None:
        if pace is None:
            pace = float(os.environ.get("VOLFIT_DEMO_PACE", "1.0"))
        self.pace = pace
        self._fixture = _load_fixture()

    def _sleep(self, seconds: float) -> None:
        if self.pace > 0:
            time.sleep(seconds * self.pace)

    def list_roots(self) -> list[str]:
        return list(DEMO_ROOTS)

    def list_expirations(self, root: str) -> list[str]:
        """Fridays for the next ~6 months, relative to today (so any picked date works)."""
        if root.upper() not in DEMO_ROOTS:
            raise NoDataError(f"unknown demo root {root!r}")
        day = dt.date.today()
        day += dt.timedelta(days=(4 - day.weekday()) % 7)  # next Friday
        return [(day + dt.timedelta(weeks=week)).strftime("%Y%m%d") for week in range(26)]

    def fit(
        self, root: str, exp: str, date: str, time: str, calibrate: bool,
        progress: ProgressFn | None = None, partial: PartialFn | None = None,
    ) -> dict:
        if root.upper() not in DEMO_ROOTS:
            raise NoDataError(f"unknown demo root {root!r}")

        def emit(stage: str, message: str) -> None:
            if progress is not None:
                progress({"stage": stage, "message": message})

        for stage, message, sleep_s in _STAGES:
            emit(stage, message)
            self._sleep(sleep_s)

        response = copy.deepcopy(self._fixture)
        response["query"] = {"root": root.upper(), "expiration": exp, "date": date, "time": time}

        if partial is not None:
            uncalibrated = dict(response)
            uncalibrated["calibration"] = None
            partial(uncalibrated)

        if not calibrate:
            response["calibration"] = None
            return response

        emit("calibrating", "Calibrating smile…")
        self._sleep(_CALIB_SLEEP)
        emit("calibrated", "Calibration complete")
        return response
