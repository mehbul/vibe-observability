"""Minimal MCP stdio server exposing read-only captured issue context."""

from __future__ import annotations

import json
import sqlite3
import sys

from .sensor import _database_path


def recent_issues(limit: int = 20):
    path = _database_path()
    if not path.exists():
        return []
    with sqlite3.connect(path) as db:
        db.row_factory = sqlite3.Row
        return [dict(row) for row in db.execute(
            "SELECT id, occurred_at, service, method, path, status, duration_ms, message, trace_id "
            "FROM issues ORDER BY occurred_at DESC LIMIT ?", (max(1, min(int(limit), 100)),))]


def _reply(message: dict):
    method, request_id = message.get("method"), message.get("id")
    if method == "initialize":
        result = {"protocolVersion": message.get("params", {}).get("protocolVersion", "2024-11-05"),
                  "capabilities": {"tools": {}}, "serverInfo": {"name": "vibe-observability", "version": "0.1.0"}}
    elif method == "notifications/initialized":
        return None
    elif method == "ping":
        result = {}
    elif method == "tools/list":
        result = {"tools": [{"name": "recent_issues", "description": "Read recent captured server errors. No production actions are available.",
                             "inputSchema": {"type": "object", "properties": {"limit": {"type": "integer", "minimum": 1, "maximum": 100}}, "additionalProperties": False}}]}
    elif method == "tools/call":
        params = message.get("params", {})
        if params.get("name") != "recent_issues":
            error = {"code": -32602, "message": "Unknown tool"}
            return {"jsonrpc": "2.0", "id": request_id, "error": error}
        text = json.dumps(recent_issues(params.get("arguments", {}).get("limit", 20)), indent=2)
        result = {"content": [{"type": "text", "text": text}], "isError": False}
    else:
        return {"jsonrpc": "2.0", "id": request_id, "error": {"code": -32601, "message": "Method not found"}}
    return {"jsonrpc": "2.0", "id": request_id, "result": result}


def serve():
    for line in sys.stdin:
        try:
            response = _reply(json.loads(line))
            if response is not None:
                sys.stdout.write(json.dumps(response) + "\n")
                sys.stdout.flush()
        except Exception as exc:
            sys.stdout.write(json.dumps({"jsonrpc": "2.0", "id": None,
                                         "error": {"code": -32603, "message": str(exc)}}) + "\n")
            sys.stdout.flush()
