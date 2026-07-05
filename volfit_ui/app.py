"""FastAPI transport layer: snapshot fit + calibration as JSON, engine-agnostic.

Run dev:  uvicorn volfit_ui.app:app --reload --port 8000
The Vite frontend (web/) proxies /api to this server in dev, and the app serves the
built SPA from web/dist in production. All domain work happens in the engine
(see engine.py); by default that's the built-in demo engine.
"""

import asyncio
import datetime as dt
import json
import queue
import threading
import time
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from fastapi.staticfiles import StaticFiles

from .engine import FitEngine, NoDataError, load_engine
from .schemas import ExpirationsResponse, FitRequest, FitResponse, RootsResponse


def _validate_ymd(text: str, what: str) -> str:
    try:
        dt.datetime.strptime(text, "%Y%m%d")  # noqa: DTZ007
    except ValueError as exc:
        raise ValueError(f"{what} must be YYYYMMDD, got {text!r}") from exc
    return text


def _validate_time(text: str) -> str:
    for fmt in ("%H:%M:%S", "%H:%M"):
        try:
            dt.datetime.strptime(text, fmt)  # noqa: DTZ007
            return text
        except ValueError:
            continue
    raise ValueError(f"time must be HH:MM or HH:MM:SS, got {text!r}")


def _sse(event: str, data: dict) -> str:
    """Format one Server-Sent Event frame."""
    return f"event: {event}\ndata: {json.dumps(data)}\n\n"


def create_app(engine: FitEngine | None = None) -> FastAPI:
    app = FastAPI(title="volfit API", version="1.0")
    app.state.engine = engine if engine is not None else load_engine()

    # Dev convenience: the Vite dev server (localhost:5173) calls this API cross-origin.
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
        allow_methods=["*"],
        allow_headers=["*"],
    )

    _roots_cache: list[str] | None = None

    @app.get("/api/health")
    def health() -> dict:
        return {"status": "ok"}

    @app.get("/api/roots", response_model=RootsResponse)
    def roots() -> dict:
        """All roots for the 'Other…' search; cached for the process lifetime (the list
        is large and effectively static for real providers)."""
        nonlocal _roots_cache
        if _roots_cache is None:
            _roots_cache = sorted(app.state.engine.list_roots())
        return {"roots": _roots_cache}

    @app.get("/api/expirations", response_model=ExpirationsResponse)
    def expirations(root: str) -> dict:
        """List the available expirations for a root (YYYYMMDD), for the form's datalist."""
        try:
            exps = app.state.engine.list_expirations(root)
        except NoDataError as exc:
            raise HTTPException(status_code=404, detail=f"no expirations for {root}") from exc
        return {"root": root, "expirations": sorted(exps)}

    @app.post("/api/fit", response_model=FitResponse)
    def fit(request: FitRequest) -> dict:
        """Load one chain snapshot, derive forward/discount + implied vols, optionally calibrate."""
        try:
            _validate_ymd(request.exp, "exp")
            _validate_ymd(request.date, "date")
            _validate_time(request.time)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

        try:
            return app.state.engine.fit(
                root=request.root, exp=request.exp, date=request.date,
                time=request.time, calibrate=request.calibrate,
            )
        except NoDataError as exc:
            raise HTTPException(
                status_code=404, detail=f"no data for {request.root} {request.exp} @ {request.time}",
            ) from exc
        except ValueError as exc:  # e.g. no two-sided strikes
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.get("/api/fit/stream")
    async def fit_stream(
        root: str, exp: str, date: str,
        time_: str = Query(alias="time"), calibrate: bool = True,
    ):
        """Same fit as POST /api/fit, but streamed: `progress` events per stage, a
        `partial` payload (market data, no calibration) as soon as the snapshot loads,
        then the full `result`.

        The engine work is blocking (live data + numerics), so it runs in a worker
        thread pushing onto a queue; the async generator drains the queue so the event
        loop keeps flushing. All errors (including bad input) come back as a `failed`
        event, so the browser's EventSource `onerror` is reserved for connection loss.
        """
        events: queue.Queue = queue.Queue()
        started = time.monotonic()

        def progress(evt: dict) -> None:
            elapsed = time.monotonic() - started
            events.put(("progress", {**evt, "elapsed": round(elapsed, 1)}))

        def worker() -> None:
            try:
                _validate_ymd(exp, "exp")
                _validate_ymd(date, "date")
                _validate_time(time_)
                result = app.state.engine.fit(
                    root=root, exp=exp, date=date, time=time_, calibrate=calibrate,
                    progress=progress,
                    partial=lambda payload: events.put(("partial", payload)),
                )
                events.put(("result", result))
            except NoDataError:
                events.put(("failed", {"detail": f"no data for {root} {exp} @ {time_}"}))
            except ValueError as exc:
                events.put(("failed", {"detail": str(exc)}))
            except Exception as exc:  # noqa: BLE001 — report any failure over the stream
                events.put(("failed", {"detail": f"{type(exc).__name__}: {exc}"}))
            finally:
                events.put(("done", None))

        async def generate():
            threading.Thread(target=worker, daemon=True).start()
            yield ": open\n\n"  # flush headers so the browser fires `onopen` right away
            while True:
                kind, payload = await asyncio.to_thread(events.get)
                if kind == "done":
                    break
                yield _sse(kind, payload or {})

        return StreamingResponse(
            generate(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    # In production the built SPA is served from web/dist (mounted last so /api/* wins).
    dist = Path(__file__).resolve().parent.parent / "web" / "dist"
    if dist.is_dir():
        app.mount("/", StaticFiles(directory=str(dist), html=True), name="spa")

    return app


app = create_app()
