"""Exercise Wrangler's local Workers/D1 runtime and signed-in browser entry."""
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import json
import os
import re
from pathlib import Path
import secrets
import shutil
import signal
import socket
import subprocess
import tempfile
import time
import uuid

from playwright.sync_api import expect, sync_playwright
from browser_smoke import sentry_import


def local_config(folder):
    # Wrangler export uses the state directory relative to the config.
    folder.mkdir()
    original = Path("cloudflare/wrangler.json").resolve()
    config = json.loads(original.read_text())
    config["main"] = str(original.parent / config["main"])
    config["assets"]["directory"] = str(Path("public").resolve())
    config["d1_databases"][0]["migrations_dir"] = str(Path("migrations").resolve())
    path = folder / "wrangler.json"
    path.write_text(json.dumps(config))
    return ["--config", str(path), "--local"]


def main():
    with tempfile.TemporaryDirectory() as tmp:
        wrangler = ["cloudflare/node_modules/.bin/wrangler"]
        config = local_config(Path(tmp, "source"))
        env = {**os.environ, "WRANGLER_SEND_METRICS": "false", "WRANGLER_LOG_PATH": tmp + "/wrangler.log",
               "CI": "true", "XDG_CONFIG_HOME": tmp + "/config", "XDG_CACHE_HOME": tmp + "/cache"}
        read, write = secrets.token_hex(32), secrets.token_hex(32)
        source_map = json.dumps(json.loads(Path("fixtures/sources.json").read_text()), separators=(",", ":"))
        source_env = f"VIBE_SOURCE_MAP_JSON={source_map}\n"
        variables = Path(tmp, "credentials.env")
        variables.write_text(f"VIBE_READ_TOKEN={read}\nVIBE_INGEST_TOKEN={write}\n{source_env}")
        subprocess.run(wrangler + ["d1", "migrations", "apply", "DB", *config],
                       env=env, check=True, stdout=subprocess.DEVNULL)
        if os.environ.get("VIBE_D1_LOAD") == "1":
            with local_worker(tmp, wrangler, config, env, variables, read, write) as url:
                subprocess.run(["node","scripts/load-workspace.js","1000","8"],check=True,env={
                    **env,"VIBE_FIXTURE_ORIGIN":url,"VIBE_READ_TOKEN":read,"VIBE_INGEST_TOKEN":write})
            return
        with local_worker(tmp,wrangler,config,env,variables,read,write) as url:
            with sync_playwright() as p:
                api = p.request.new_context(base_url=url)
                for protected in ("/", "/index.html", "/app.js", "/style.css", "/investigation.js",
                                  "/import-sentry", "/sentry-case.js", "/saved-sentry-case.js", "/imported-fix-proof.js", "/sentry-import.css", "/sentry-import-ui.js",
                                  "/api/v1/incidents", "/api/v1/incidents/" + ("a" * 24),
                                  "/api/v1/incidents/" + ("a" * 24) + "/bundle"):
                    assert api.get(protected, max_redirects=0).status == 401, protected
                for intake in ("/api/v1/events", "/api/v1/signals", "/api/v1/release-traffic", "/v1/traces", "/v1/logs"):
                    assert api.post(intake, data={}).status == 401, intake
                path="/api/v1/events"
                event = {"eventId":str(uuid.uuid4()), "traceId":uuid.uuid4().hex,
                         "occurredAt":datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00","Z"),
                         "kind":"timeout", "service":"checkout-api", "method":"POST", "route":"/checkout",
                         "status":504, "release":"v2.9.0", "durationMs":2050,
                         "spans":[{"stage":"upstream","durationMs":2000,"outcome":"error"}]}
                event["dimensions"] = {"region":"us-east-1","runtime":"node-24"}
                auth={"Authorization":"Bearer "+write}
                assert api.post(path,data=event,headers={"Authorization":"Bearer "+read}).status == 401
                deployed = (datetime.fromisoformat(event["occurredAt"]) - timedelta(minutes=7))
                marker = {"type": "deployment", "eventId": str(uuid.uuid4()),
                          "service": event["service"], "release": event["release"], "previousRelease": "v2.8.1",
                          "occurredAt": deployed.isoformat(timespec="milliseconds").replace("+00:00","Z")}
                assert api.post("/api/v1/signals", data=marker, headers=auth).status == 201
                first=api.post(path,data=event,headers=auth)
                assert first.status == 201, (first.status, first.text())
                assert api.post(path,data=event,headers=auth).json()["duplicate"]
                assert api.post(path,data={**event,"durationMs":2500},headers=auth).status == 409
                assert api.get("/api/v1/incidents",headers=auth).status == 401
                assert api.get("/style.css",headers=auth).status == 401
                reader = {"Authorization":"Bearer "+read}
                payload = api.get("/api/v1/incidents?q=absent",headers=reader).json()
                capacity = payload["intake"]
                by_channel = {r["channel"]:r for r in payload["telemetryReceipts"]["channels"]}
                assert by_channel["failures"]["state"] == "recent"
                assert by_channel["failures"]["receiptMinute"] % 60000 == 0
                assert set((r["channel"], r["state"]) for r in by_channel.values()) == {
                    ("failures", "recent"), ("logs", "not_observed"),
                    ("traces", "not_observed"), ("traffic", "not_observed"),
                }
                assert capacity["state"] == "available"
                assert capacity["retained"] == {"used": 2, "limit": 5000}
                assert capacity["daily"]["limit"] == 1000
                assert capacity["remaining"] == 1000 - capacity["daily"]["used"]
                success = {key:event[key] for key in ("service", "release", "route", "method", "occurredAt")}
                success["dimensions"] = {"region":"eu-west-1","runtime":"node-22"}
                success.update(type="success",eventId=str(uuid.uuid4()),status=200,durationMs=250)
                assert api.post("/api/v1/signals",data=success,headers=auth).status == 201
                detail_path = "/api/v1/incidents/" + first.json()["incident"]
                initial = api.get(detail_path, headers=reader).json()
                assert initial["comparison"]["state"] == "insufficient"
                assert initial["comparison"]["breakdowns"][0]["values"] == []
                assert initial["releaseBaseline"]["state"] == "insufficient"
                assert initial["sources"][0]["status"] == "exact_mapping"
                assert initial["sources"][0]["href"].endswith("/src/payments/gateway-client.ts#L84")
                pinned = {**reader, "Vibe-Evidence-Version": initial["evidenceVersion"]}
                assert api.get(detail_path, headers=pinned).ok
                assert api.get(detail_path, headers={**reader, "Vibe-Evidence-Version": "bad"}).status == 400
                assert api.get(detail_path, headers={**auth, "Vibe-Evidence-Version": "bad"}).status == 401
                assert initial["releaseTraffic"]["before"]["coverage"] == "missing"
                floor = deployed.replace(second=0, microsecond=0)
                ceil = floor if deployed == floor else floor + timedelta(minutes=1)
                for index in range(5):
                    for version, start, errors in (("v2.8.1", floor - timedelta(minutes=5-index), 1),
                                                   (event["release"], ceil + timedelta(minutes=index), 10)):
                        counter = {k:event[k] for k in ("service", "method", "route")}
                        counter.update(release=version, minuteStart=start.isoformat(timespec="milliseconds").replace("+00:00","Z"),
                                       coverage="complete", totalRequests=100, serverErrors=errors)
                        assert api.post("/api/v1/release-traffic",data=counter,headers=auth).status == 201
                assert api.post("/api/v1/release-traffic",data=counter,headers=auth).json()["duplicate"]
                assert api.post("/api/v1/release-traffic",data={**counter,"serverErrors":0},headers=auth).status == 409
                assert api.get(detail_path, headers=pinned).status == 409
                for i, ms in enumerate((100, 150, 200), 1):
                    before = (deployed - timedelta(seconds=i)).isoformat(timespec="milliseconds").replace("+00:00", "Z")
                    baseline_sample = {**success, "eventId": str(uuid.uuid4()), "durationMs": ms,
                                       "release": "v2.8.1", "occurredAt": before}
                    assert api.post("/api/v1/signals", data=baseline_sample, headers=auth).status == 201
                for i in (1, 2):
                    earlier = datetime.fromisoformat(event["occurredAt"]) - timedelta(seconds=i)
                    stamp = earlier.isoformat(timespec="milliseconds").replace("+00:00", "Z")
                    failing = {**event, "eventId": str(uuid.uuid4()), "occurredAt": stamp,
                               "durationMs": event["durationMs"] + i * 100}
                    healthy = {**success, "eventId": str(uuid.uuid4()), "occurredAt": stamp,
                               "durationMs": success["durationMs"] + i * 50}
                    assert api.post(path, data=failing, headers=auth).status == 201
                    assert api.post("/api/v1/signals", data=healthy, headers=auth).status == 201
                snapshot = api.get(detail_path, headers=reader).json()
                conflict = api.get(detail_path, headers=pinned)
                assert conflict.status == 409 and conflict.json() == {"state": "evidence_changed"}
                assert any(row["ref"] == "S1" for row in snapshot["context"])
                deployment = next(row for row in snapshot["sources"] if row["ref"] == "D1")
                diff_url = deployment["releaseDiff"]["href"]
                assert diff_url == ("https://github.com/vibe-fictional/shop-checkout/compare/"
                                    "51b1c5b4c3a2d1e9f0046ec612ff541020c40ee0.."
                                    "be8590e6fca8a5070bbbad1ab49bada47c2df3d5")
                bundle = api.get(detail_path + "/bundle", headers=reader).text()
                for private in ("sources", "evidenceVersion", "shop-checkout", "gateway-client", "releaseDiff", "51b1c5b4", "releaseBaseline"):
                    assert private not in bundle
                region, runtime = snapshot["comparison"]["breakdowns"]
                assert region["state"] == runtime["state"] == "compared"
                assert region["coverage"]["failed"] == {"labeled":3,"total":3,"missing":0}
                assert {v["value"]:(v["failed"], v["healthy"]) for v in region["values"]} == {"us-east-1":(3,0), "eu-west-1":(0,3)}
                assert runtime["values"][1]["refs"]["failed"] == ["F1","F2","F3"]
                assert all(v not in bundle for v in ("us-east-1", "node-22", "dimensions", "breakdowns"))
                assert snapshot["releaseTraffic"]["before"]["errorRate"] == 0.01
                assert snapshot["releaseTraffic"]["after"]["errorRate"] == 0.1
                assert snapshot["releaseTraffic"]["before"]["requests"] == 500
                assert snapshot["comparison"]["medianMs"] == {"failed": 2150, "healthy": 300}
                assert snapshot["releaseBaseline"]["medianMs"] == {"before": 150, "after": 300}
                scoped = api.get("/api/v1/incidents?q=checkout&limit=1",headers=reader)
                assert scoped.ok and len(scoped.json()["incidents"]) == 1
                assert api.get("/api/v1/incidents?q=absent",headers=reader).json()["incidents"] == []
                chrome = os.environ.get("CHROME_BIN") or shutil.which("chromium") or shutil.which("google-chrome")
                browser=p.chromium.launch(executable_path=chrome)
                page=browser.new_page(http_credentials={"username":"viewer","password":read})
                page.goto(url)
                expect(page.get_by_role("heading",name="Upstream timeout")).to_be_visible()
                expect(page.locator("#total")).to_have_text("3")
                cohort = page.get_by_role("region", name="Healthy vs. failing requests")
                expect(cohort).to_contain_text("Median 2150 ms")
                cohort.get_by_text("Compare region and runtime version", exact=True).click()
                expect(cohort).to_contain_text("us-east-1: 3 failed [F1, F2, F3] · 0 successful")
                expect(cohort).to_contain_text("Labeled samples: 3/3 failed · 3/3 successful.")
                cohort.get_by_text("Inspect successful samples", exact=True).click()
                expect(cohort.get_by_text("S3 ·", exact=False)).to_contain_text("350 ms")
                page.get_by_role("link",name="Show evidence E1",exact=True).first.click()
                expect(page.locator("#evidence-E1 ul")).to_contain_text("2000 ms")
                traffic_card = page.get_by_role("region",name="Release traffic and error rate")
                expect(traffic_card).to_contain_text("500 requests · 5 HTTP 5xx · 1% error rate")
                expect(traffic_card).to_contain_text("500 requests · 50 HTTP 5xx · 10% error rate")
                baseline_card = page.get_by_role("region", name="Before and after deployment")
                expect(baseline_card).to_contain_text("Median 150 ms")
                expect(baseline_card).to_contain_text("Median 300 ms")
                baseline_card.get_by_text("Inspect before samples", exact=True).click()
                expect(baseline_card.get_by_text("B1 · HTTP", exact=False)).to_be_visible()
                page.locator("#evidence-D1 summary").click()
                expect(page.get_by_role("link",name="Compare deployed revisions: v2.8.1 → v2.9.0")).to_have_attribute("href", diff_url)
                page.get_by_role("button",name="Preview agent brief").click()
                expect(page.get_by_role("textbox",name="Agent brief preview")).to_have_value(
                    re.compile(r"Deployment diff \[D1\]"))
                expect(page.get_by_role("textbox",name="Agent brief preview")).to_have_value(
                    re.compile(r"Before and after deployment \[D1\]"))
                expect(page.get_by_role("textbox",name="Agent brief preview")).to_have_value(re.compile(r"node-22: 0 failed · 3 successful"))
                page.keyboard.press("Escape")
                with page.expect_download() as download:
                    page.get_by_role("button",name="Export redacted bundle").click()
                exported=Path(tmp,"fixture.json")
                download.value.save_as(exported)
                projected=json.loads(subprocess.check_output(["node","scripts/replay.js",str(exported)],text=True))
                assert projected["events"][0]["status"] == 504
                assert api.get("/cdn-cgi/handler/scheduled?cron=17+%2A+%2A+%2A+%2A").ok
                before_copy = api.get("/api/v1/incidents",headers=reader).json()["telemetryReceipts"]["channels"]
                assert next(r for r in before_copy if r["channel"] == "traffic")["state"] == "recent"
                sentry_import(browser, url, read, widths=(390,))
                browser.close()
                api.dispose()
            print("Local Workers + D1: migrations, scopes, ingest, retry, conflict, browser evidence, fixture replay and cron invocation passed.")
        dump = str(Path(tmp, "recovery.sql"))
        subprocess.run(wrangler + ["d1","export","DB","--output",dump,*config],
                       env=env,check=True,stdout=subprocess.DEVNULL,timeout=30)
        fresh_config = local_config(Path(tmp, "restored"))
        subprocess.run(wrangler + ["d1","execute","DB","--file",dump,*fresh_config],
                       env=env,check=True,stdout=subprocess.DEVNULL,timeout=30)
        # The restored migration ledger must allow a normal migration check.
        subprocess.run(wrangler + ["d1","migrations","apply","DB",*fresh_config],
                       env=env,check=True,stdout=subprocess.DEVNULL,timeout=30)
        new_read,new_write = secrets.token_hex(32),secrets.token_hex(32)
        variables.write_text(f"VIBE_READ_TOKEN={new_read}\nVIBE_INGEST_TOKEN={new_write}\n{source_env}")
        with local_worker(tmp,wrangler,fresh_config,env,variables,new_read,new_write) as url:
            with sync_playwright() as p:
                api = p.request.new_context(base_url=url)
                assert api.get(detail_path,headers=reader).status == 401
                auth = {"Authorization":"Bearer "+new_read}
                restored = api.get(detail_path,headers=auth).json()
                assert restored.pop("evidenceVersion") != snapshot.pop("evidenceVersion")
                assert restored == snapshot
                saved_index = api.get("/api/v1/incidents",headers=auth).json()
                assert saved_index["incidents"][0]["count"] == 3
                assert [r.get("receiptMinute") for r in saved_index["telemetryReceipts"]["channels"]] == [
                    r.get("receiptMinute") for r in before_copy
                ]
                writer = {"Authorization":"Bearer "+new_write}
                assert api.post(path,data=event,headers=writer).json()["duplicate"]
                assert api.post(path,data={**event,"eventId":str(uuid.uuid4())},headers=writer).status == 201
                assert api.get("/api/v1/incidents",headers=auth).json()["incidents"][0]["count"] == 4
                api.dispose()
            subprocess.run(["node","test/otel-http.js"],check=True,env={
                **env,"VIBE_OTLP_FIXTURE_ORIGIN":url,"VIBE_READ_TOKEN":new_read,"VIBE_INGEST_TOKEN":new_write,
                    "VIBE_OTLP_FIXTURE_PREVIOUS_RELEASE":"v2.8.1"})
            with sync_playwright() as p:
                api = p.request.new_context(base_url=url)
                prior = api.get(detail_path,headers=auth).json()["evidenceVersion"]
                collected = api.get("/api/v1/incidents",headers=auth).json()["telemetryReceipts"]["channels"]
                assert {r["channel"] for r in collected if r["state"] == "recent"} == {
                    "failures", "logs", "traces", "traffic"
                }
                api.dispose()
        remapped = source_env.replace("gateway-client.ts", "gateway-v2.ts")
        variables.write_text(f"VIBE_READ_TOKEN={new_read}\nVIBE_INGEST_TOKEN={new_write}\n{remapped}VIBE_DAILY_LIMIT=1\n")
        with local_worker(tmp,wrangler,fresh_config,env,variables,new_read,new_write) as url:
            with sync_playwright() as p:
                api = p.request.new_context(base_url=url)
                updated = api.get(detail_path,headers=auth).json()
                assert updated["sources"][0]["location"]["path"].endswith("gateway-v2.ts")
                assert api.get(detail_path,headers={**auth,"Vibe-Evidence-Version":prior}).status == 409
                assert api.post(path,data=event,headers=writer).json()["duplicate"]
                assert api.post(path,data={**event,"eventId":str(uuid.uuid4())},headers=writer).status == 429
                capacity = api.get("/api/v1/incidents",headers=auth).json()["intake"]
                assert capacity["state"] == "full" and capacity["remaining"] == 0
                assert capacity["daily"]["limit"] == 1 and capacity["daily"]["used"] >= 1
                api.dispose()
        print("Local D1: SQL export restored to fresh state, with matching evidence, deduplication and writable counters.")



@contextmanager
def local_worker(tmp, wrangler, config, env, variables, read, write):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    url = f"http://127.0.0.1:{port}"
    with open(tmp + "/dev.log", "w") as log:
        server = subprocess.Popen(wrangler + ["dev", *config, "--ip", "127.0.0.1", "--port", str(port),
            "--inspector-port", "0", "--env-file", str(variables), "--test-scheduled"],
            env=env, stdout=log, stderr=log, start_new_session=True)
        try:
            for _ in range(200):
                if server.poll() is not None:
                    diagnostic = Path(tmp, "dev.log").read_text().replace(read, "[hidden]").replace(write, "[hidden]")
                    raise RuntimeError("Local Wrangler startup failed: " + diagnostic[-2000:])
                try:
                    with socket.create_connection(("127.0.0.1", port), timeout=0.3):
                        break
                except OSError:
                    time.sleep(0.15)
            else:
                raise RuntimeError("Local Wrangler startup timed out")
            yield url
        finally:
            if server.poll() is None:
                os.killpg(server.pid, signal.SIGTERM)
            server.wait(timeout=10)

if __name__ == "__main__":
    main()
    if os.environ.get("VIBE_D1_LOAD") != "1":
        from worker_environments import main as check_scopes
        check_scopes()
        from regression_alert_browser import check as check_alerts
        check_alerts()
        from worker_ci_provenance import main as check_provenance
        check_provenance()
