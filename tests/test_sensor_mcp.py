import json
import tempfile
import unittest
from pathlib import Path

from vibe_observability import SensorMiddleware
from vibe_observability.mcp import _reply


class SensorTests(unittest.TestCase):
    def test_records_server_error_and_adds_trace_header(self):
        with tempfile.TemporaryDirectory() as temp:
            db = Path(temp) / "events.sqlite3"
            captured = {}

            def app(environ, start_response):
                start_response("503 Service Unavailable", [("Content-Type", "text/plain")])
                return [b"unavailable"]

            response = SensorMiddleware(app, db_path=db)(
                {"REQUEST_METHOD": "GET", "PATH_INFO": "/health", "QUERY_STRING": "token=do-not-store"},
                lambda status, headers, exc_info=None: captured.update(status=status, headers=headers))
            self.assertEqual(list(response), [b"unavailable"])
            self.assertTrue(any(name == "X-Vibe-Trace-Id" for name, _ in captured["headers"]))
            # MCP reads the configured default database; inspect this isolated file directly.
            import sqlite3
            with sqlite3.connect(db) as conn:
                row = conn.execute("SELECT method, path, status FROM issues").fetchone()
            self.assertEqual(row, ("GET", "/health", 503))

    def test_mcp_registers_read_only_issue_tool(self):
        response = _reply({"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
        self.assertEqual(response["result"]["tools"][0]["name"], "recent_issues")
        self.assertNotIn("write", json.dumps(response).lower())


if __name__ == "__main__":
    unittest.main()
