"""Loopback only: record, inspect and deduplicate an alert using real D1 and the UI."""
import os
import hashlib
import hmac
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile
from datetime import datetime, timezone
import uuid
from playwright.sync_api import expect, sync_playwright
from worker_smoke import local_worker, local_config
from browser_smoke import audit


def check():
    with tempfile.TemporaryDirectory() as tmp:
        wrangler = ["cloudflare/node_modules/.bin/wrangler"]
        config = local_config(Path(tmp,"source"))
        env = {**os.environ, "WRANGLER_SEND_METRICS":"false", "CI":"true",
               "XDG_CONFIG_HOME":tmp+"/conf", "XDG_CACHE_HOME":tmp+"/cache","WRANGLER_LOG_PATH":tmp+"/wrangler.log"}
        read,write,op,feed_token,signing_secret = (secrets.token_hex(32) for _ in range(5))
        vars_file=Path(tmp,"credentials.env")
        vars_file.write_text(f"VIBE_READ_TOKEN={read}\nVIBE_INGEST_TOKEN={write}\nVIBE_OPERATOR_TOKEN={op}\nVIBE_ALERT_FEED_TOKEN={feed_token}\n")
        subprocess.run(wrangler+["d1","migrations","apply","DB",*config],env=env,check=True,stdout=subprocess.DEVNULL)
        def now():
            return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00","Z")
        def make_event(release):
            return dict(eventId=str(uuid.uuid4()),traceId=uuid.uuid4().hex,occurredAt=now(),kind="timeout",
                        service="checkout-api",method="POST",route="/checkout",status=504,release=release,durationMs=130,spans=[])
        with local_worker(tmp,wrangler,config,env,vars_file,read,write) as url, sync_playwright() as pw:
            api=pw.request.new_context(base_url=url)
            reader={"Authorization":"Bearer "+read}
            writer={"Authorization":"Bearer "+write}
            assert api.get("/api/v1/alerts").status == 401
            assert api.get("/api/v1/alerts",headers=writer).status == 401
            delivery_path="/api/v1/alerts/delivery"
            auth={"Authorization":"Bearer "+feed_token}
            assert api.get(delivery_path,headers=reader).status == 401
            assert api.get("/api/v1/alerts",headers=auth).status == 401
            outbound=api.get(delivery_path,headers=auth).json()
            assert outbound["alerts"] == [] and "coverage" not in outbound
            pressure=api.get("/api/v1/alerts",headers=reader).json()["coverage"]
            assert pressure["state"]=="unverified" and pressure["assurance"]=="best_effort"
            assert pressure["nominalPassesPerDay"]==24 and pressure["activeGroupLowerBound"]==0
            received=[]
            class Receiver(BaseHTTPRequestHandler):
                def log_message(self, *_):
                    pass

                def do_POST(self):
                    body=self.rfile.read(int(self.headers["Content-Length"]))
                    received.append((dict(self.headers),body))
                    self.send_response(204)
                    self.end_headers()

            receiver=ThreadingHTTPServer(("127.0.0.1",0),Receiver)
            thread=threading.Thread(target=receiver.serve_forever,daemon=True)
            thread.start()
            relay_env={**env,"VIBE_ALERT_LOCAL_TEST":"1","VIBE_ALERT_WORKSPACE":url,
                "VIBE_ALERT_WEBHOOK":f"http://127.0.0.1:{receiver.server_port}/alerts",
                "VIBE_ALERT_FEED_TOKEN":feed_token,"VIBE_ALERT_SIGNING_SECRET":signing_secret,
                "VIBE_ALERT_RELAY_STATE":tmp+"/relay.sqlite"}

            def relay():
                return json.loads(subprocess.check_output(["node","scripts/alert-relay.js"],env=relay_env,timeout=15))

            try:
                assert relay()["attempted"] == 0  # Activate before generating the alert.
                id=api.post("/api/v1/events",data=make_event("v2.8.0"),headers=writer).json()["incident"]
                path="/api/v1/incidents/"+id
                state=api.get(path,headers=reader).json()["lifecycle"]
                assert api.post(path+"/status",data={"revision":state["revision"],"anchor":state["anchor"],"status":"resolved"},
                                headers={"Authorization":"Bearer "+op,"X-Vibe-Operator":"1"}).status == 200
                assert api.post("/api/v1/signals",data=dict(eventId=str(uuid.uuid4()),type="deployment",service="checkout-api",
                    release="v2.8.1",previousRelease="v2.8.0",occurredAt=now()),headers=writer).status == 201
                f=make_event("v2.8.1")
                assert api.post("/api/v1/events",data=f,headers=writer).status == 201
                assert api.get(path,headers=reader).json()["lifecycle"]["recurrence"]
                for _ in range(2):
                    assert api.get("/cdn-cgi/handler/scheduled?cron=17+%2A+%2A+%2A+%2A").ok
                    feed=api.get("/api/v1/alerts",headers=reader).json()["alerts"]
                    assert len(feed)==1 and feed[0]["incident"]==id and feed[0]["kind"]=="recurrence",feed
                assert relay()["sent"] == 1 and relay()["attempted"] == 0
                assert len(received) == 1
                headers,body=received[0]
                expected=hmac.new(signing_secret.encode(),headers["x-vibe-timestamp"].encode()+b":"+body,hashlib.sha256)
                assert headers["x-vibe-signature"] == "sha256="+expected.hexdigest()
                event=json.loads(body)
                assert set(event) == {"version","environment","incident","id","kind","detectedAt"}
                assert event["incident"] == id and event["kind"] == "recurrence"
                assert headers["idempotency-key"] == event["id"]
                assert "authorization" not in headers
            finally:
                receiver.shutdown()
                receiver.server_close()
                thread.join()
            browser=pw.chromium.launch(executable_path=os.environ.get("CHROME_BIN") or shutil.which("chromium"))
            page=browser.new_page(viewport={"width":320,"height":844},http_credentials={"username":"viewer","password":read})
            page.goto(url)
            panel=page.locator("#alerts-feed")
            panel.locator("summary").focus()
            page.keyboard.press("Enter")
            expect(panel).to_contain_text("Resolved failure returned")
            coverage = panel.get_by_role("status")
            expect(coverage).to_contain_text("Scan coverage unverified")
            assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
            audit(page, "320px regression coverage")
            panel.get_by_role("button",name="Inspect incident").click()
            expect(page.get_by_role("searchbox")).to_have_value(id)
            expect(page.locator('#detail h2[tabindex="-1"]')).to_be_focused()
            # Simulated presentation cases use the same private UI; the real
            # D1 query and the real recorded alert were exercised above.
            url_pattern = "**/api/v1/alerts"
            def state_response(response):
                page.route(url_pattern, lambda route: route.fulfill(status=200, json=response))
                page.locator("#refresh").click()
            state_response({"alerts": [], "coverage": {"state": "over_nominal_capacity", "assurance": "best_effort"}})
            expect(coverage).to_contain_text("Scan capacity exceeded")
            expect(panel).to_contain_text("This is not an all-clear.")
            assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
            page.unroute(url_pattern)
            state_response({"alerts": []})
            expect(coverage).to_contain_text("Scan coverage unavailable")
            expect(panel).not_to_contain_text("Scan capacity exceeded")
            page.unroute(url_pattern)
            page.route(url_pattern, lambda route: route.fulfill(status=503, json={}))
            page.locator("#refresh").click()
            expect(coverage).to_have_text("Scan coverage could not be read.")
            expect(panel).to_contain_text("Alert feed unavailable.")
            expect(panel).not_to_contain_text("Resolved failure returned")
            browser.close()
            api.dispose()
        print("Local D1/Chromium: signed and deduplicated alert delivery, keyboard disclosure and incident drilldown passed.")


if __name__ == "__main__":
    check()
