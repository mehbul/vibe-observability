"""Exercise Wrangler's local Workers/D1 runtime and signed-in browser entry."""
from datetime import datetime, timezone
import json
import os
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


def main():
    with tempfile.TemporaryDirectory() as tmp:
        wrangler = ["cloudflare/node_modules/.bin/wrangler"]
        config = ["--config", "cloudflare/wrangler.json", "--local", "--persist-to", tmp + "/state"]
        env = {**os.environ, "WRANGLER_SEND_METRICS": "false", "WRANGLER_LOG_PATH": tmp + "/wrangler.log",
               "CI": "true", "XDG_CONFIG_HOME": tmp + "/config", "XDG_CACHE_HOME": tmp + "/cache"}
        read, write = secrets.token_hex(32), secrets.token_hex(32)
        variables = Path(tmp, "credentials.env")
        variables.write_text(f"VIBE_READ_TOKEN={read}\nVIBE_INGEST_TOKEN={write}\n")
        subprocess.run(wrangler + ["d1", "migrations", "apply", "DB", *config],
                       env=env, check=True, stdout=subprocess.DEVNULL)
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
                with sync_playwright() as p:
                    api = p.request.new_context(base_url=url)
                    assert api.get("/").status == 401
                    assert api.get("/app.js").status == 401
                    path="/api/v1/events"
                    event = {"eventId":str(uuid.uuid4()), "traceId":uuid.uuid4().hex,
                             "occurredAt":datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00","Z"),
                             "kind":"timeout", "service":"checkout-api", "method":"POST", "route":"/checkout",
                             "status":504, "release":"v2.9.0", "durationMs":2050,
                             "spans":[{"stage":"upstream","durationMs":2000,"outcome":"error"}]}
                    auth={"Authorization":"Bearer "+write}
                    assert api.post(path,data=event,headers={"Authorization":"Bearer "+read}).status == 401
                    first=api.post(path,data=event,headers=auth)
                    assert first.status == 201, (first.status, first.text())
                    assert api.post(path,data=event,headers=auth).json()["duplicate"]
                    assert api.post(path,data={**event,"durationMs":2500},headers=auth).status == 409
                    assert api.get("/api/v1/incidents",headers=auth).status == 401
                    reader = {"Authorization":"Bearer "+read}
                    success = {key:event[key] for key in ("service", "release", "route", "method", "occurredAt")}
                    success.update(type="success",eventId=str(uuid.uuid4()),status=200,durationMs=250)
                    assert api.post("/api/v1/signals",data=success,headers=auth).status == 201
                    assert api.get("/api/v1/incidents/"+first.json()["incident"],headers=reader).json()["context"][0]["ref"] == "S1"
                    scoped = api.get("/api/v1/incidents?q=checkout&limit=1",headers=reader)
                    assert scoped.ok and len(scoped.json()["incidents"]) == 1
                    assert api.get("/api/v1/incidents?q=absent",headers=reader).json()["incidents"] == []
                    chrome = os.environ.get("CHROME_BIN") or shutil.which("chromium") or shutil.which("google-chrome")
                    browser=p.chromium.launch(executable_path=chrome)
                    page=browser.new_page(http_credentials={"username":"viewer","password":read})
                    page.goto(url)
                    expect(page.get_by_role("heading",name="Upstream timeout")).to_be_visible()
                    expect(page.locator("#total")).to_have_text("1")
                    page.get_by_role("link",name="Show evidence E1",exact=True).first.click()
                    expect(page.locator("#evidence-E1 ul")).to_contain_text("2000 ms")
                    with page.expect_download() as download:
                        page.get_by_role("button",name="Export redacted bundle").click()
                    exported=Path(tmp,"fixture.json")
                    download.value.save_as(exported)
                    projected=json.loads(subprocess.check_output(["node","scripts/replay.js",str(exported)],text=True))
                    assert projected["events"][0]["status"] == 504
                    assert api.get("/cdn-cgi/handler/scheduled?cron=17+%2A+%2A+%2A+%2A").ok
                    browser.close()
                    api.dispose()
                print("Local Workers + D1: migrations, scopes, ingest, retry, conflict, browser evidence, fixture replay and cron invocation passed.")
            finally:
                if server.poll() is None:
                    os.killpg(server.pid, signal.SIGTERM)
                server.wait(timeout=10)

if __name__ == "__main__":
    main()
