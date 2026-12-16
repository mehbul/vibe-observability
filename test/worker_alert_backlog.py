"""Exercise bounded quarter-hour scan triggers, D1 cursor restart and scope isolation."""
from datetime import datetime, timedelta, timezone
from itertools import islice, product
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
import time
import uuid

from playwright.sync_api import sync_playwright
from worker_smoke import local_config, local_worker


def main():
    with tempfile.TemporaryDirectory() as tmp:
        wrangler = ["cloudflare/node_modules/.bin/wrangler"]
        config = local_config(Path(tmp, "database"))
        cfg = Path(config[1])
        data = json.loads(cfg.read_text())
        assert data["triggers"]["crons"] == ["17 * * * *", "2,32,47 * * * *"]
        data["d1_databases"].append({
            **data["d1_databases"][0], "binding": "STAGING_DB",
            "database_name": "vibe-alert-local-staging",
            "database_id": "00000000-0000-4000-8000-000000000001",
        })
        cfg.write_text(json.dumps(data))
        env = {**os.environ, "CI": "true", "WRANGLER_SEND_METRICS": "false",
               "WRANGLER_LOG_PATH": tmp + "/wrangler.log", "XDG_CONFIG_HOME": tmp + "/config"}
        read, write, op, sr, sw = (secrets.token_hex(32) for _ in range(5))
        credentials = Path(tmp, "credentials.env")
        credentials.write_text(f"VIBE_READ_TOKEN={read}\nVIBE_INGEST_TOKEN={write}\nVIBE_OPERATOR_TOKEN={op}\n"
                               f"VIBE_STAGING_READ_TOKEN={sr}\nVIBE_STAGING_INGEST_TOKEN={sw}\n")
        for binding, scope in [("DB", "production"), ("STAGING_DB", "staging")]:
            subprocess.run(wrangler + ["d1", "migrations", "apply", binding, *config],
                           env=env, check=True, stdout=subprocess.DEVNULL)
            subprocess.run(wrangler + ["d1", "execute", binding, *config, "--command",
                                       f"INSERT OR REPLACE INTO workspace_scope VALUES (1, '{scope}');"],
                           env=env, check=True, stdout=subprocess.DEVNULL)

        def auth(token):
            return {"Authorization": "Bearer " + token}

        def iso(offset=0):
            return (datetime.now(timezone.utc) + timedelta(seconds=offset)).isoformat(timespec="milliseconds").replace("+00:00", "Z")

        def event(service="checkout-api", route="/checkout", method="POST", kind="timeout", release="v2.8.0", at=None):
            return dict(eventId=str(uuid.uuid4()), traceId=uuid.uuid4().hex, occurredAt=at or iso(),
                        service=service, route=route, method=method, kind=kind, status=504, release=release,
                        durationMs=100, spans=[])

        def tick(api, cron="2,32,47 * * * *"):
            response = api.get("/cdn-cgi/handler/scheduled", params={"cron": cron})
            assert response.ok, response.text()

        def feed(api, path="/api/v1/alerts", token=read):
            response = api.get(path, headers=auth(token))
            assert response.ok, response.text()
            return response.json()

        with sync_playwright() as pw:
            with local_worker(tmp, wrangler, config, env, credentials, read, write) as url:
                api = pw.request.new_context(base_url=url)
                first = api.post("/api/v1/events", headers=auth(write), data=event(at=iso(-4)))
                assert first.status == 201, first.text()
                incident = first.json()["incident"]
                path = "/api/v1/incidents/" + incident
                current = api.get(path, headers=auth(read)).json()["lifecycle"]
                response = api.post(path + "/status", headers={**auth(op), "X-Vibe-Operator": "1"},
                                    data={"status": "resolved", "revision": current["revision"], "anchor": current["anchor"]})
                assert response.status == 200, response.text()
                time.sleep(0.02)
                deployment = api.post("/api/v1/signals", headers=auth(write), data=dict(
                    eventId=str(uuid.uuid4()), type="deployment", service="checkout-api", occurredAt=iso(),
                    previousRelease="v2.8.0", release="v2.8.1"))
                assert deployment.status == 201, deployment.text()
                time.sleep(0.02)
                failure = api.post("/api/v1/events", headers=auth(write), data=event(release="v2.8.1"))
                assert failure.status == 201, failure.text()
                assert api.get(path, headers=auth(read)).json()["lifecycle"]["recurrence"]
                time.sleep(0.02)
                at = iso()
                dimensions = product(["checkout-api", "order-sync", "media-worker", "search-api"],
                                     ["/checkout", "/search", "/thumbnail", "/orders/:id"],
                                     ["GET", "POST", "PATCH", "PUT", "DELETE"],
                                     ["timeout", "http_error", "capacity", "invalid_response", "missing_resource"])
                for fields in islice((fields for fields in dimensions if fields != ("checkout-api", "/checkout", "POST", "timeout")), 144):
                    response = api.post("/api/v1/events", headers=auth(write), data=event(*fields, at=at))
                    assert response.status == 201, response.text()
                assert feed(api)["coverage"]["activeGroupLowerBound"] == 145
                tick(api, "1 * * * *")
                assert not feed(api)["coverage"]["continuationSaved"]
                for n in range(12):
                    tick(api, "17 * * * *" if n % 4 == 0 else "2,32,47 * * * *")
                saved = feed(api)
                assert saved["coverage"]["continuationSaved"] and not saved["alerts"]
                api.dispose()

            with local_worker(tmp, wrangler, config, env, credentials, read, write) as url:
                api = pw.request.new_context(base_url=url)
                assert feed(api) == saved  # cursor and empty inbox survived the restart
                for n in range(12, 25):
                    tick(api, "17 * * * *" if n % 4 == 0 else "2,32,47 * * * *")
                    observed = feed(api)["alerts"]
                    assert [row["incident"] for row in observed] == ([incident] if n == 24 else [])
                for _ in range(25):  # another full scan, with no duplicate notification rows
                    tick(api)
                assert [row["incident"] for row in feed(api)["alerts"]] == [incident]
                stage = feed(api, "/env/staging/api/v1/alerts", sr)
                assert stage["alerts"] == [] and stage["coverage"]["activeGroupLowerBound"] == 0
                assert not stage["coverage"]["continuationSaved"]
                api.dispose()
    print("Local D1: 145 groups, recurrence on tick 25 across restart; no duplicate or staging leak")


if __name__ == "__main__":
    main()
