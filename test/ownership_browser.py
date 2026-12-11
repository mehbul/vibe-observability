"""Use the real browser editor against a private loopback Node or Wrangler/D1 workspace."""
from datetime import datetime, timezone
import os, json, secrets, sys, tempfile, uuid
from pathlib import Path
from playwright.sync_api import expect, sync_playwright
from lifecycle_browser import workspace

def run(mode):
    with tempfile.TemporaryDirectory() as tmp:
        source = json.loads(Path("fixtures/sources.json").read_text())[0]
        source["codeowners"] = "/src/payments/ @synthetic/team"
        read, write, operator = (secrets.token_hex(32) for _ in range(3))
        env = {"VIBE_READ_TOKEN":read, "VIBE_INGEST_TOKEN":write, "VIBE_OPERATOR_TOKEN":operator}
        raw = json.dumps([source],separators=(",",":"))
        if mode == "node":
            file = Path(tmp, "sources.json"); file.write_text(raw); env["VIBE_SOURCE_MAP"]=str(file)
        else:
            env["VIBE_SOURCE_MAP_JSON"]=raw
        with workspace(tmp,env,mode) as url, sync_playwright() as p:
            api=p.request.new_context(base_url=url)
            event={"eventId":str(uuid.uuid4()),"traceId":uuid.uuid4().hex,
                   "occurredAt":datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00","Z"),
                   "service":"checkout-api","release":"v2.9.0","route":"/checkout","method":"POST","kind":"timeout",
                   "status":504,"durationMs":35,"spans":[{"stage":"upstream","durationMs":20,"outcome":"error"}]}
            response=api.post("/api/v1/events",headers={"Authorization":"Bearer "+write},data=event)
            assert response.status==201, response.text()
            chrome = os.environ.get("CHROME_BIN") or __import__("shutil").which("chromium")
            browser=p.chromium.launch(executable_path=chrome)
            try:
                context=browser.new_context(viewport={"width":390,"height":840},http_credentials={"username":"viewer","password":read})
                requests=[]; errors=[]
                page=context.new_page(); page.on("pageerror",lambda err: errors.append(str(err)))
                page.on("request",lambda req: requests.append(req.url))
                page.goto(url)
                region=page.get_by_role("region",name="GitHub triage")
                expect(region).to_contain_text("Suggested owner: @synthetic/team")
                manage=region.get_by_text("Manage issue link",exact=True)
                manage.focus(); page.keyboard.press("Enter")
                region.get_by_label("Existing GitHub issue number").fill("27")
                key=region.get_by_label("Issue operator credential")
                key.fill(read); region.get_by_role("button",name="Save issue link").click()
                expect(region).to_contain_text("Operator credential not accepted.")
                expect(key).to_have_value("")
                key.fill(operator); region.get_by_role("button",name="Save issue link").click()
                expect(region.get_by_role("link")).to_have_attribute("href","https://github.com/"+source["repository"]+"/issues/27")
                expect(manage).to_be_focused()
                page.reload(); expect(region.get_by_role("link")).to_be_visible()
                manage.click(); key.fill(operator); region.get_by_role("button",name="Remove issue link").click()
                expect(region).to_contain_text("No issue linked")
                assert not errors and not [r for r in requests if not r.startswith(url+"/")]
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                assert page.evaluate("localStorage.length === 0 && sessionStorage.length === 0")
            finally:
                browser.close(); api.dispose()

if __name__ == "__main__":
    for mode in sys.argv[1:] or ["node","d1"]:
        run(mode); print(f"{mode}: operator-only issue linking, ownership, removal, credential handling, no outbound traffic passed")
