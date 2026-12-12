"""Verify an explicit lifecycle decision through the shipped Node or local D1 entry."""
from contextlib import contextmanager
from datetime import datetime, timezone
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tempfile
import uuid

from playwright.sync_api import expect, sync_playwright
from browser_smoke import audit, launch
from worker_smoke import local_config, local_worker

def stamp():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")

@contextmanager
def workspace(tmp, env, mode):
    if mode == "node":
        with launch(["node", "src/server.js"], {**env, "VIBE_DB": tmp + "/events.sqlite"}) as url:
            yield url
        return
    assert mode == "d1"
    wrangler = ["cloudflare/node_modules/.bin/wrangler"]
    config = local_config(Path(tmp, "source"))
    opts = {**os.environ, "WRANGLER_SEND_METRICS":"false", "CI":"true", "XDG_CONFIG_HOME":tmp+"/cfg",
            "XDG_CACHE_HOME":tmp+"/cache", "WRANGLER_LOG_PATH":tmp+"/wrangler.log"}
    variables = Path(tmp,"test-creds.env")
    variables.write_text("".join(f"{k}={v}\n" for k,v in env.items()))
    subprocess.run(wrangler+["d1","migrations","apply","DB",*config], env=opts, check=True, stdout=subprocess.DEVNULL)
    with local_worker(tmp,wrangler,config,opts,variables,env["VIBE_READ_TOKEN"],env["VIBE_INGEST_TOKEN"]) as url:
        yield url

def run(tmp, mode, width):
    read, write, operator = (secrets.token_hex(32) for _ in range(3))
    env = {"VIBE_READ_TOKEN":read, "VIBE_INGEST_TOKEN":write, "VIBE_OPERATOR_TOKEN":operator}
    with workspace(tmp,env,mode) as url, sync_playwright() as p:
        api = p.request.new_context(base_url=url)
        auth = {"Authorization":"Bearer "+write}
        initial = {"eventId":str(uuid.uuid4()), "traceId":uuid.uuid4().hex, "occurredAt":stamp(),
                   "service":"checkout-api", "route":"/checkout", "method":"POST", "kind":"timeout",
                   "release":"v2.9.0", "status":504, "durationMs":43, "spans":[]}
        res = api.post("/api/v1/events",headers=auth,data=initial)
        assert res.status == 201
        chrome = os.environ.get("CHROME_BIN") or shutil.which("chromium") or shutil.which("google-chrome")
        browser = p.chromium.launch(executable_path=chrome)
        try:
            context = browser.new_context(viewport={"width":width,"height":850},
                                          http_credentials={"username":"viewer","password":read})
            page = context.new_page()
            errors = []
            page.on("pageerror",lambda err:errors.append(str(err)))
            page.goto(url)
            region = page.get_by_role("region", name="Incident status")
            manage = region.get_by_text("Manage incident status", exact=True)
            expect(region.get_by_text("Open", exact=True)).to_be_visible()
            manage.focus()
            page.keyboard.press("Enter")
            page.keyboard.press("Tab")
            field = page.get_by_label("Operator credential", exact=True)
            expect(field).to_be_focused()
            field.fill(read)
            field.press("Enter")
            expect(region).to_contain_text("Operator credential not accepted.")
            expect(field).to_have_value("")
            await_button = region.get_by_role("button",name="Resolve incident")
            field.fill(operator)
            await_button.focus()
            page.keyboard.press("Enter")
            expect(region.get_by_text("Resolved",exact=True)).to_be_visible()
            expect(manage).to_be_focused()
            deploy = {"type":"deployment","eventId":str(uuid.uuid4()),"service":"checkout-api","release":"v2.8.1",
                      "previousRelease":"v2.9.0","occurredAt":stamp()}
            assert api.post("/api/v1/signals",headers=auth,data=deploy).status == 201
            later = {**initial,"release":"v2.8.1","eventId":str(uuid.uuid4()),"occurredAt":stamp()}
            assert api.post("/api/v1/events",headers=auth,data=later).status == 201
            page.get_by_role("button",name="Refresh",exact=False).click()
            expect(region).to_contain_text("Failure observed again · E1 on v2.8.1")
            expect(region).to_contain_text("does not establish cause or reopen")
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            manage.click()
            await_reopen = region.get_by_role("button",name="Reopen incident")
            await_reopen.focus()
            audit(page,f"operator triage, {mode} at {width}px")
            field.fill(operator)
            await_reopen.click()
            expect(region.get_by_text("Open",exact=True)).to_be_visible()
            history = region.get_by_text("Status history (2)",exact=True)
            history.click()
            expect(region.get_by_role("listitem")).to_have_count(2)
            expect(region.get_by_role("listitem").first).to_contain_text("Reopened by operator")
            expect(page.get_by_role("region",name="Healthy vs. failing requests")).to_be_visible()
            assert operator not in page.content() and not errors
            assert page.evaluate("localStorage.length === 0 && sessionStorage.length === 0")
        finally:
            browser.close()
            api.dispose()

if __name__ == "__main__":
    for mode in sys.argv[1:] or ["node","d1"]:
        for width in (1280,320) if mode == "node" else (390,):
            with tempfile.TemporaryDirectory() as tmp:
                run(tmp,mode,width)
            print(f"{mode} {width}px: keyboard triage, scoped rejection, release recurrence, audit, cohorts passed")
        from ownership_browser import run as check_issue_link
        check_issue_link(mode)
        print(f"{mode}: commit-scoped ownership and operator-only issue links passed")
