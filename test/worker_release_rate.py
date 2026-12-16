"""Send the two-replica example through a disposable local Worker and test its alerts."""
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile

from playwright.sync_api import sync_playwright
from worker_smoke import local_config, local_worker


def auth(token):
    return {"Authorization": "Bearer " + token}


def restore(command, env, tmp, config, variables, read, detail_path, incident, snapshot, alerts):
    def cli(*args, conf=config):
        subprocess.run(command + list(args) + conf, env=env, check=True,
                       stdout=subprocess.DEVNULL, timeout=30)

    dump = str(Path(tmp, "rehearsal-backup.sql"))
    cli("d1", "export", "DB", "--output", dump)
    fresh = local_config(Path(tmp, "restored"))
    cfg = Path(fresh[1])
    data = json.loads(cfg.read_text())
    data["d1_databases"].append({
        **data["d1_databases"][0], "binding": "STAGING_DB",
        "database_name": "vibe-rehearsal-staging",
        "database_id": "00000000-0000-4000-8000-000000000001",
    })
    cfg.write_text(json.dumps(data))
    for binding in ["DB", "STAGING_DB"]:
        # Deliberately restore the same production-marked copy into two
        # disposable files; the staging binding must refuse to serve it.
        cli("d1", "execute", binding, "--file", dump, conf=fresh)
        cli("d1", "migrations", "apply", binding, conf=fresh)
    new_read, new_write, stage_read, stage_write = (secrets.token_hex(32) for _ in range(4))
    variables.write_text(f"VIBE_READ_TOKEN={new_read}\nVIBE_INGEST_TOKEN={new_write}\n"
                         f"VIBE_STAGING_READ_TOKEN={stage_read}\nVIBE_STAGING_INGEST_TOKEN={stage_write}\n")
    with local_worker(tmp, command, fresh, env, variables, new_read, new_write) as url, sync_playwright() as pw:
        api = pw.request.new_context(base_url=url)
        old_pin = snapshot["evidenceVersion"]
        assert api.get(detail_path, headers=auth(read)).status == 401
        assert api.get(detail_path, headers=auth(new_write)).status == 401
        stale = api.get(detail_path, headers={**auth(new_read), "Vibe-Evidence-Version": old_pin})
        assert stale.status == 409 and stale.json() == {"state": "evidence_changed"}
        blocked = api.get("/env/staging" + detail_path, headers=auth(stage_read))
        assert blocked.status == 503
        assert incident not in blocked.text()
        restored = api.get(detail_path, headers=auth(new_read)).json()
        pin = restored.pop("evidenceVersion")
        old = {key: value for key, value in snapshot.items() if key != "evidenceVersion"}
        # The restore is served as an explicitly scoped production workspace.
        assert restored.pop("environment") == "production"
        assert old.pop("environment", None) is None
        assert restored == old
        assert api.get("/api/v1/alerts", headers=auth(new_read)).json()["alerts"] == alerts
        api.dispose()
        mcp(env, url, new_read, incident, old_pin, "stale")
        mcp(env, url, new_read, incident, pin, "matched")
        mcp(env, url, stage_read, incident, pin, "wrong-scope")


def mcp(env, url, read, incident, pin, check):
    subprocess.run(["node", "agent/release-rehearsal.mjs"], env={
        **env, "RATE_ORIGIN": url, "RATE_READ": read, "RATE_INCIDENT": incident,
        "RATE_PIN": pin, "RATE_CHECK": check,
    }, timeout=20, check=True)


def check(mode):
    rehearsal = mode == "complete"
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
        if rehearsal:
            subprocess.run(command + ["d1", "execute", "DB", "--command",
                "INSERT OR REPLACE INTO workspace_scope VALUES (1, 'production');", *config],
                env=env, check=True, stdout=subprocess.DEVNULL, timeout=30)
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
                if rehearsal:
                    incident = result["incident"]
                    detail_path = "/api/v1/incidents/" + incident
                    snapshot = api.get(detail_path).json()
                    # Without an attached staging binding the original worker
                    # still serves the production route without a scope label.
                    saved_alerts = response.json()["alerts"]
                    assert [row["incident"] for row in saved_alerts] == [incident]
                    mcp(env, url, read, incident, snapshot["evidenceVersion"], "matched")
                api.dispose()
            assert result["trafficRows"] == (9 if mode == "missing" else 10)
            assert result["after"]["requests"] == {"complete": 500, "zero": 400, "gap": None, "missing": None}[mode]
            print(f"Local D1: {mode} reconciliation, persisted coverage and alert checked")
        if rehearsal:
            restore(command, env, tmp, config, variables, read, detail_path, incident, snapshot, saved_alerts)
            print("Local private release: same trace, log, release and alert restored; MCP pin and scope verified")


if __name__ == "__main__":
    for mode in ("complete", "gap", "missing", "zero"):
        check(mode)
