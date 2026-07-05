# volfit-ui

An engine-agnostic **vol-fit service skeleton**: a FastAPI transport layer, a typed
Plotly/TypeScript web UI, and a demo engine that serves canned synthetic data with
simulated latency. Plug in your own engine to turn it into a real service.

```
volfit_ui/    FastAPI app (app.py), schemas, engine interface, demo engine
web/          Vite + TypeScript + Plotly single-page frontend
tools/        make_fixture.py — regenerates the synthetic demo fixture
tests/        API, engine, and schema tests
```

## Quick start (demo)

```
pip install -e .
cd web && npm install && npm run build && cd ..
uvicorn volfit_ui.app:app --port 8000
```

Open http://localhost:8000 — pick root `DEMO`, any weekday date, an expiration, and
press **Fit**. The demo engine streams staged progress events (~1s total) and returns a
synthetic smile with a calibration overlay, exercising the exact SSE/chart path a real
engine uses.

Dev mode (hot reload): `uvicorn volfit_ui.app:app --reload` in one shell,
`cd web && npm run dev` in another, then open http://localhost:5173.

## Plugging in a real engine

Implement the `FitEngine` protocol (see `volfit_ui/engine.py`):

- `list_roots() -> list[str]`
- `list_expirations(root) -> list[str]` (YYYYMMDD, raises `NoDataError` for unknown roots)
- `fit(root, exp, date, time, calibrate, progress, partial) -> dict` — returns a
  `FitResponse`-shaped dict (see `volfit_ui/schemas.py`), emits `progress` events, calls
  `partial` once market data is ready (before calibration), and treats calibration as
  best-effort (`calib_failed` progress event + `calibration=None` on failure).

Then point the app at a zero-argument factory:

```
VOLFIT_ENGINE="my_package.my_engine:create_engine" uvicorn volfit_ui.app:app
```

The calibration payload is generic by design — named curves (last one is primary),
named vertical markers, an x-range — so the frontend renders any engine's output
without modification.

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | liveness |
| GET | `/api/roots` | all roots (cached per process) |
| GET | `/api/expirations?root=` | expirations for a root |
| POST | `/api/fit` | one snapshot fit, JSON in/out |
| GET | `/api/fit/stream` | same fit over SSE: `progress` / `partial` / `result` / `failed` |

## Tests

```
pip install -e .[test]
pytest
```
