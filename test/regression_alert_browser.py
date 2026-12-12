"""Loopback only: record, inspect and deduplicate an alert using real D1 and the UI."""
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile
from datetime import datetime, timezone
import uuid
from playwright.sync_api import expect, sync_playwright
from worker_smoke import local_worker, local_config


def check():
    with tempfile.TemporaryDirectory() as tmp:
        wrangler = ["cloudflare/node_modules/.bin/wrangler"]
        config = local_config(Path(tmp,"source"))
        env = {**os.environ, "WRANGLER_SEND_METRICS":"false", "CI":"true",
               "XDG_CONFIG_HOME":tmp+"/conf", "XDG_CACHE_HOME":tmp+"/cache","WRANGLER_LOG_PATH":tmp+"/wrangler.log"}
        read,write,op = (secrets.token_hex(32) for _ in range(3))
        vars_file=Path(tmp,"credentials.env")
        vars_file.write_text(f"VIBE_READ_TOKEN={read}\nVIBE_INGEST_TOKEN={write}\nVIBE_OPERATOR_TOKEN={op}\n")
        subprocess.run(wrangler+["d1","migrations","apply","DB",*config],env=env,check=True,stdout=subprocess.DEVNULL)
        def now():
            return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00","Z")
        def event(release):
            return dict(eventId=str(uuid.uuid4()),traceId=uuid.uuid4().hex,occurredAt=now(),kind="timeout",
                        service="checkout-api",method="POST",route="/checkout",status=504,release=release,durationMs=130,spans=[])
        with local_worker(tmp,wrangler,config,env,vars_file,read,write) as url, sync_playwright() as pw:
            api=pw.request.new_context(base_url=url)
            reader={"Authorization":"Bearer "+read}
            writer={"Authorization":"Bearer "+write}
            assert api.get("/api/v1/alerts").status == 401
            assert api.get("/api/v1/alerts",headers=writer).status == 401
            id=api.post("/api/v1/events",data=event("v2.8.0"),headers=writer).json()["incident"]
            path="/api/v1/incidents/"+id
            state=api.get(path,headers=reader).json()["lifecycle"]
            assert api.post(path+"/status",data={"revision":state["revision"],"anchor":state["anchor"],"status":"resolved"},
                            headers={"Authorization":"Bearer "+op,"X-Vibe-Operator":"1"}).status == 200
            assert api.post("/api/v1/signals",data=dict(eventId=str(uuid.uuid4()),type="deployment",service="checkout-api",
                release="v2.8.1",previousRelease="v2.8.0",occurredAt=now()),headers=writer).status == 201
            f=event("v2.8.1")
            assert api.post("/api/v1/events",data=f,headers=writer).status == 201
            assert api.get(path,headers=reader).json()["lifecycle"]["recurrence"]
            for _ in range(2):
                assert api.get("/cdn-cgi/handler/scheduled?cron=17+%2A+%2A+%2A+%2A").ok
                feed=api.get("/api/v1/alerts",headers=reader).json()["alerts"]
                assert len(feed)==1 and feed[0]["incident"]==id and feed[0]["kind"]=="recurrence",feed
            browser=pw.chromium.launch(executable_path=os.environ.get("CHROME_BIN") or shutil.which("chromium"))
            page=browser.new_page(viewport={"width":390,"height":844},http_credentials={"username":"viewer","password":read})
            page.goto(url)
            panel=page.locator("#alerts-feed")
            panel.locator("summary").focus()
            page.keyboard.press("Enter")
            expect(panel).to_contain_text("Resolved failure returned")
            panel.get_by_role("button",name="Inspect incident").click()
            expect(page.get_by_role("searchbox")).to_have_value(id)
            expect(page.locator('#detail h2[tabindex="-1"]')).to_be_focused()
            assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
            browser.close()
            api.dispose()
        print("Local D1/Chromium: scoped, deduplicated release recurrence; keyboard disclosure and incident drilldown passed.")


if __name__ == "__main__":
    check()
