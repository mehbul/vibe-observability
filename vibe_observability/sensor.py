"""Dependency-free WSGI sensor with conservative data collection defaults."""

from __future__ import annotations

import json
import os
import re
import sqlite3
import time
import uuid
from pathlib import Path
from typing import Callable, Iterable

_SECRET = re.compile(r"(?i)(authorization|cookie|password|secret|token|api[_-]?key)=([^&\s]+)")


def _database_path() -> Path:
    return Path(os.environ.get("VIBE_OBSERVABILITY_DB", ".vibe-observability/events.sqlite3"))


def _record(event: dict, db_path: Path | None = None) -> None:
    path = db_path or _database_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(path) as db:
        db.execute("""CREATE TABLE IF NOT EXISTS issues (
            id TEXT PRIMARY KEY, occurred_at REAL NOT NULL, service TEXT NOT NULL,
            method TEXT NOT NULL, path TEXT NOT NULL, status INTEGER NOT NULL,
            duration_ms REAL NOT NULL, message TEXT NOT NULL, trace_id TEXT NOT NULL
        )""")
        db.execute("INSERT INTO issues VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", tuple(event[k] for k in (
            "id", "occurred_at", "service", "method", "path", "status", "duration_ms", "message", "trace_id"
        )))


class SensorMiddleware:
    """Wrap a WSGI app; records server errors without capturing bodies or headers."""

    def __init__(self, app: Callable, service: str = "app", db_path: Path | None = None):
        self.app, self.service, self.db_path = app, service, db_path

    def __call__(self, environ: dict, start_response: Callable) -> Iterable[bytes]:
        started = time.perf_counter()
        trace_id = uuid.uuid4().hex
        status_code = 500
        captured = False
        method = environ.get("REQUEST_METHOD", "GET")[:16]
        # Query strings can contain credentials or personal data; never persist them.
        path = _SECRET.sub(r"\1=[REDACTED]", environ.get("PATH_INFO", "/"))[:512]

        def wrapped_start(status: str, headers: list, exc_info=None):
            nonlocal status_code
            status_code = int(status.split(" ", 1)[0])
            headers = list(headers) + [("X-Vibe-Trace-Id", trace_id)]
            return start_response(status, headers, exc_info)

        try:
            result = self.app(environ, wrapped_start)
        except Exception as exc:
            self._capture(method, path, 500, started, str(exc), trace_id)
            raise

        def observed():
            nonlocal captured
            try:
                yield from result
            except Exception as exc:
                self._capture(method, path, 500, started, str(exc), trace_id)
                captured = True
                raise
            finally:
                if status_code >= 500 and not captured:
                    self._capture(method, path, status_code, started, f"HTTP {status_code}", trace_id)
                close = getattr(result, "close", None)
                if close:
                    close()

        return observed()

    def _capture(self, method, path, status, started, message, trace_id):
        clean_message = _SECRET.sub(r"\1=[REDACTED]", str(message))[:1000]
        _record({"id": uuid.uuid4().hex, "occurred_at": time.time(), "service": self.service[:128],
                 "method": method, "path": path, "status": status,
                 "duration_ms": round((time.perf_counter() - started) * 1000, 2),
                 "message": clean_message, "trace_id": trace_id}, self.db_path)
