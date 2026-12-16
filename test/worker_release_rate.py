"""Send the two-replica example through a disposable local Worker and test its alerts."""
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile

from playwright.sync_api import sync_playwright
from worker_smoke import local_config, local_worker


def check(mode):
    incomplete = mode in {"gap", "missing"}
    with tempfile.TemporaryDirectory() as tmp:
        command = ["cloudflare/node_modules/.bin/wrangler"]
        config = local_config(Path(tmp, "db"))
        env = {**os.environ, "CI": "true", "WRANGLER_SEND_METRICS": "false",
               "WRANGLER_LOG_PATH": tmp + "/wrangler.log", "XDG_CONFIG_HOME": tmp + "/cfg",
               "XDG_CACHE_HOME": tmp + "/cache"}
        read, write = secrets.token_hex(32), secrets.token_hex(32)
        variables = Path(tmp, "credentials.env")
        variables.write_text(f"VIBE_READ_TOKEN={read}\nVIBE_INGEST_TOKEN={write}\nVIBE_DAILY_LIMIT=13\n")
        subprocess.run(command + ["d1", "migrations", "apply", "DB", *config],
                       env=env, check=True, stdout=subprocess.DEVNULL)
        with local_worker(tmp, command, config, env, variables, read, write) as url:
            output = subprocess.check_output(
                ["node", "--input-type=module", "--eval",
                 'import {verifyReleaseRate} from "./scripts/first-release-rate.js"; '
                 'const {RATE_ORIGIN:url,RATE_READ:read,RATE_WRITE:write,RATE_MODE}=process.env; '
                 'console.log(JSON.stringify(await verifyReleaseRate({url,read,write}, {mode:RATE_MODE})));'],
                text=True, env={**env, "RATE_ORIGIN": url, "RATE_READ": read,
                                "RATE_WRITE": write, "RATE_MODE": mode}, timeout=30)
            result = json.loads(output)
            assert result["state"] == ("insufficient" if incomplete else "compared")
            with sync_playwright() as pw:
                api = pw.request.new_context(base_url=url, extra_http_headers={"Authorization": "Bearer " + read})
                for _ in range(2):
                    tick = api.get("/cdn-cgi/handler/scheduled?cron=17+%2A+%2A+%2A+%2A")
                    assert tick.ok, tick.text()
                    response = api.get("/api/v1/alerts")
                    assert response.ok, response.text()
                    kinds = [row["kind"] for row in response.json()["alerts"]]
                    assert kinds == ([] if incomplete else ["rate_spike"]), kinds
                api.dispose()
            assert result["trafficRows"] == (9 if mode == "missing" else 10)
            assert result["after"]["requests"] == {"complete": 500, "zero": 400, "gap": None, "missing": None}[mode]
            print(f"Local D1: {mode} reconciliation, persisted coverage and alert checked")


if __name__ == "__main__":
    for mode in ("complete", "gap", "missing", "zero"):
        check(mode)
