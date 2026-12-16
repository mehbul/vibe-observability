"""Run from the repository root with Python Playwright and Chromium."""
from contextlib import contextmanager
import json
import hashlib
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import subprocess
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright


@contextmanager
def launch(command, env, cwd=None):
    if cwd is None:
        env = {**os.environ, **env}
    process = subprocess.Popen(
        command, cwd=cwd, env={**env, "PORT": "0"},
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, start_new_session=True,
    )
    try:
        for line in process.stdout:
            match = re.search(r"http://127\.0\.0\.1:\d+", line)
            if match:
                yield match.group()
                break
        else:
            raise RuntimeError("Server exited before reporting its listening address")
    finally:
        if process.poll() is None:
            os.killpg(process.pid, signal.SIGTERM)
        process.wait(timeout=10)


def audit(page, scenario):
    source = Path(__file__).parent / "a11y/node_modules/axe-core/axe.min.js"
    page.evaluate(source.read_text())
    violations = page.evaluate("""async () => {
      const result = await axe.run(document, {
        runOnly: {type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]}
      });
      return result.violations.map(v => ({id: v.id, targets: v.nodes.flatMap(n => n.target)}));
    }""")
    assert not violations, (scenario, violations)
    print(f"axe-core: {scenario} passed.")

def sentry_import(browser, url, token=None, widths=(1440, 320)):
    fixture = Path("fixtures/sentry-event.example.json")
    source = "src/checkout.js"
    event = json.loads(fixture.read_text())
    event["exception"]["values"][0]["value"] = "PRIVATE_EXCEPTION_NEVER_SHARE"
    event["user"] = {"email": "PRIVATE_OTHER_NEVER_SHARE@example.invalid"}
    payload = {"name": "PRIVATE_FILENAME.json", "mimeType": "application/json",
               "buffer": json.dumps(event).encode()}
    expected = json.loads(subprocess.check_output(
        ["node", "scripts/import-sentry.js", str(fixture), "--source", source,
         "--revision", event["release"]], text=True))
    for width in widths:
        context = browser.new_context(viewport={"width":width, "height":840},
                                      permissions=["clipboard-read", "clipboard-write"],
                                      http_credentials={"username":"viewer","password":token} if token else None)
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(url)
        # Hold the importer's dependency to exercise the pre-initialization shell.
        held = []
        page.route("**/sentry-case.js", lambda route: held.append(route))
        with page.expect_request("**/sentry-case.js"):
            page.get_by_role("link", name="Import Sentry event").click()
        expect(page.get_by_role("heading", name="Bring a Sentry error into Vibe")).to_be_visible()
        expect(page.locator("#import-status")).to_have_text("Loading the local importer…")
        expect(page.get_by_role("button", name="Try an example")).to_be_disabled()
        expect(page.get_by_role("button", name="Build case")).to_be_disabled()
        expect(page.get_by_label("Sentry event JSON")).to_be_disabled()
        assert len(held) == 1
        held.pop().continue_()
        page.unroute("**/sentry-case.js")
        expect(page.get_by_role("button", name="Try an example")).to_be_enabled()
        expect(page.locator('meta[http-equiv="Content-Security-Policy"]')).to_have_attribute(
            "content", re.compile("connect-src 'none'"))
        requests = []
        page.on("request", lambda request: requests.append(request.url))
        context.set_offline(True)
        build = page.get_by_role("button", name="Build case")
        file = page.get_by_label("Sentry event JSON")
        status = page.locator("#import-status")
        panel = page.locator("#case-output")
        page.get_by_role("button", name="Try an example").press("Enter")
        expect(status).to_contain_text("Fictional example")
        expect(page.get_by_role("heading", name="Agent case")).to_be_focused()
        expect(panel).to_contain_text("Unverified. No test was run.")
        file.set_input_files(payload)
        expect(panel).to_be_hidden()
        build.click()
        expect(panel).to_contain_text("Location withheld")
        page.get_by_text("Optional: include reviewed code evidence").click()
        page.get_by_label("Approved repository paths, one per line").fill(source)
        revision = page.get_by_label("Reviewed Git SHA")
        revision.fill(event["release"])
        build.click()
        expect(panel).to_contain_text("src/checkout.js:34")
        expect(panel).to_contain_text("Deployment is not verified.")
        expect(panel).not_to_contain_text("PRIVATE_")
        page.get_by_text("Preview the exact agent handoff").click()
        handoff = page.get_by_label("Agent instructions and case JSON")
        assert json.loads(handoff.input_value().split("\n\n", 1)[1]) == expected
        assert "PRIVATE_" not in handoff.input_value()
        page.get_by_role("button", name="Copy agent handoff").click()
        expect(status).to_have_text("Agent handoff copied.")
        assert page.evaluate("navigator.clipboard.readText()") == handoff.input_value()
        with page.expect_download() as download:
            page.get_by_role("button", name="Download case JSON").click()
        assert download.value.suggested_filename == "vibe-sentry-case.json"
        assert json.loads(download.value.path().read_text()) == expected
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        audit(page, f"Sentry import review {width}px")
        revision.fill("f" * 40)
        expect(panel).to_be_hidden()
        build.click()
        expect(panel).to_contain_text("Label does not match the reviewed SHA.")
        file.set_input_files({"name":"bad.json","mimeType":"application/json","buffer":b'{ PRIVATE_'})
        build.click()
        expect(status).to_have_text("The event must be valid UTF-8 JSON.")
        expect(panel).to_be_hidden()
        expect(handoff).to_have_value("")
        file.set_input_files({"name":"large.json","mimeType":"application/json","buffer":b" " * (512 * 1024 + 1)})
        build.click()
        expect(status).to_have_text("The event must be at most 512 KiB.")
        page.get_by_role("button", name="Clear").click()
        expect(file).to_have_value("")
        expect(revision).to_have_value("")
        expect(panel).to_be_hidden()
        page.get_by_text("Open an already redacted Vibe case", exact=True).click()
        redacted = page.get_by_label("Redacted Vibe case JSON")
        redacted.set_input_files({"name":"raw.json","mimeType":"application/json","buffer":json.dumps(event).encode()})
        expect(status).to_contain_text("Expected a valid redacted Vibe case")
        expect(panel).to_be_hidden()
        redacted.set_input_files({"name":"case.json","mimeType":"application/json","buffer":json.dumps(expected).encode()})
        expect(status).to_contain_text("Redacted case opened")
        expect(panel).to_contain_text("src/checkout.js:34")
        expect(panel).to_contain_text("Unverified. No test was run.")
        assert not requests, requests
        assert not errors, errors
        assert page.evaluate("localStorage.length === 0 && sessionStorage.length === 0")
        context.close()
    print("Sentry workbench: no post-load network requests; CLI parity, withholding, clipboard, download and reflow passed.")


def saved_sentry_import(browser, url):
    context = browser.new_context(viewport={"width":320, "height":840})
    page = context.new_page()
    reqs = []
    try:
        page.goto(url)
        page.get_by_role("link", name="Import Sentry event").click()
        label = page.get_by_label("Sentry event JSON")
        expect(label).to_be_enabled()
        page.on("request", lambda request: reqs.append(request.url))
        context.set_offline(True)
        raw = json.loads(Path("fixtures/sentry-event.example.json").read_text())
        raw["user"] = {"email": "PRIVATE_NEVER_STORE@example.invalid"}
        label.set_input_files({"name":"PRIVATE_NEVER_STORE.json","mimeType":"application/json","buffer":json.dumps(raw).encode()})
        page.get_by_role("button", name="Build case").click()
        assert page.evaluate("localStorage.length") == 0
        page.get_by_role("button", name="Save redacted case here").click()
        expect(page.locator("#saved-status")).to_have_text("1 of 20 cases saved.")
        assert "PRIVATE_NEVER_STORE" not in page.evaluate("JSON.stringify(localStorage)")
        with page.expect_download() as export:
            page.get_by_role("button", name="Export saved case for MCP").click()
        saved = json.loads(export.value.path().read_text())
        assert export.value.suggested_filename == saved["id"] + ".json"
        assert not reqs, reqs
        context.set_offline(False)
        page.reload()
        expect(page.locator("#case-output")).to_be_hidden()
        page.get_by_label("Filter by exception or case ID").fill("not here")
        expect(page.locator("#saved-status")).to_have_text("No matching cases.")
        page.get_by_label("Filter by exception or case ID").fill(saved["id"])
        page.get_by_role("button", name="Open case " + saved["id"][:10]).click()
        expect(page.locator("#import-status")).to_contain_text("Saved redacted case")
        page.get_by_text("Verify a local fix", exact=True).click()
        spec = {"path":"/checkout", "field":"ready", "reproduces":{"status":503, "value":False},
                "fixed":{"status":200, "value":True}}
        page.get_by_label("Reviewed Vibe local test JSON").set_input_files({
            "name":"reviewed-test.json","mimeType":"application/json","buffer":json.dumps(spec).encode()})
        page.get_by_label("Known-bad Git SHA").fill("a"*40)
        candidate = page.get_by_label("Candidate Git SHA")
        candidate.fill("b"*40)
        with page.expect_download() as request_download:
            page.get_by_role("button", name="Download verification request").click()
        request = json.loads(request_download.value.path().read_text())
        assert request["binding"] == {"caseId":saved["id"], "evidenceSha256":saved["evidenceSha256"],
                                      "badRevision":"a"*40,"candidateRevision":"b"*40}
        digest = hashlib.sha256(json.dumps(spec, separators=(",",":")).encode()).hexdigest()
        report = {"type":"vibe-imported-fix-report/v1", "binding":request["binding"], "caseSha256":digest,
                  "reason":"probe_result", "state":"passed", "baseline":"matched", "candidate":"matched"}
        result = page.get_by_label("Result JSON from the local verifier")
        wrong = {**report, "binding":{**report["binding"], "candidateRevision":"c"*40}}
        result.set_input_files({"name":"wrong.json","mimeType":"application/json","buffer":json.dumps(wrong).encode()})
        expect(page.locator("#import-fix-status")).to_contain_text("Result rejected")
        expect(page.locator("#import-fix-result")).to_contain_text("Unverified")
        changed = {**report, "reason":"checkout_changed", "state":"unverified",
                   "baseline":"unverified", "candidate":"unverified"}
        result.set_input_files({"name":"drift.json","mimeType":"application/json","buffer":json.dumps(changed).encode()})
        expect(page.locator("#import-fix-status")).to_contain_text("checkout changed")
        expect(page.locator("#import-fix-result")).to_contain_text("Unverified")
        result.set_input_files({"name":"matched.json","mimeType":"application/json","buffer":json.dumps(report).encode()})
        expect(page.locator("#import-fix-result")).to_have_text("Passed · operator-supplied local result.")
        audit(page, "saved Sentry and fix proof at 320px")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        candidate.fill("c"*40)
        expect(page.locator("#import-fix-result")).to_contain_text("Unverified")
        expect(result).to_be_disabled()
        candidate.fill("b"*40)
        with page.expect_download():
            page.get_by_role("button", name="Download verification request").click()
        result.set_input_files({"name":"matched.json","mimeType":"application/json","buffer":json.dumps(report).encode()})
        expect(page.locator("#import-fix-result")).to_have_text("Passed · operator-supplied local result.")

        # A second tab can delete the case while this one still shows proof.
        peer = context.new_page()
        peer.goto(page.url)
        delete = peer.get_by_role("button", name="Delete case " + saved["id"][:10])
        delete.click()
        expect(page.locator("#saved-status")).to_have_text("No matching cases.")
        expect(page.locator("#case-output")).to_be_hidden()
        expect(page.locator("#handoff")).to_have_value("")
        expect(page.locator("#export-saved")).to_be_hidden()
        expect(page.locator("#import-fix-result")).to_contain_text("Unverified")
        expect(page.locator("#import-fix-report")).to_be_disabled()
        expect(candidate).to_have_value("")
        assert page.evaluate("localStorage.length") == 0

        # Hold only the open-time digest. A late continuation must not
        # redisplay an already deleted record, even after a storage clear.
        key = "vibe.saved-sentry-case.v1:" + saved["id"]
        peer.evaluate("([key, entry]) => localStorage.setItem(key, JSON.stringify(entry))", [key, saved])
        open_case = page.get_by_role("button", name="Open case " + saved["id"][:10])
        expect(open_case).to_be_enabled()
        page.evaluate("""() => {
          const digest = crypto.subtle.digest.bind(crypto.subtle);
          crypto.subtle.digest = (...args) => new Promise(resolve => {
            window.resumeOpen = async () => resolve(await digest(...args));
          });
        }""")
        open_case.click()
        page.wait_for_function("typeof window.resumeOpen === 'function'")
        peer.evaluate("localStorage.clear()")
        expect(page.locator("#saved-status")).to_have_text("No matching cases.")
        expect(page.locator("#import-status")).to_contain_text("no longer available")
        page.evaluate("window.resumeOpen()")
        expect(page.locator("#case-output")).to_be_hidden()
        expect(page.locator("#handoff")).to_have_value("")
        assert page.evaluate("localStorage.length") == 0
    finally:
        context.close()
    print("Saved Sentry: offline opt-in save, reload, search, MCP export, proof binding and deletion passed.")


def demo(browser, url, folder, token=None):
    for width, height in [(1440, 920), (390, 844), (320, 740)]:
        context = browser.new_context(viewport={"width": width, "height": height},
                                      permissions=["clipboard-read", "clipboard-write"],
                                      http_credentials={"username":"viewer","password":token} if token else None)
        page = context.new_page()
        errors = []
        requests = []
        page.on("request", lambda request: requests.append(request.url))
        page.on("pageerror", lambda error: errors.append(str(error)))
        held = []
        if width == 1440:
            page.route("**/api/v1/incidents", lambda route: held.append(route))
        page.goto(url, wait_until="commit")
        if width == 1440:
            expect(page.get_by_role("heading", name="Loading workspace…")).to_be_visible()
            expect(page.locator("#detail")).to_have_attribute("aria-busy", "true")
            # The module request can arrive just after the loading shell paints.
            for _ in range(30):
                if held:
                    break
                page.wait_for_timeout(30)
            assert len(held) == 1
            held.pop().continue_()
            page.unroute("**/api/v1/incidents")
        expect(page.get_by_role("heading", name="Upstream timeout")).to_be_visible()
        expect(page.locator("#total")).to_have_text("80")
        expect(page.locator("#mode")).to_have_text("Protected fictional preview" if token else "Fictional demo")
        expect(page.locator("#request-availability")).to_be_hidden()
        expect(page.locator("#intake-headroom")).to_be_hidden()
        if token:
            expect(page.locator("#retention")).to_have_text("Frozen fictional snapshot")
        expect(page.get_by_role("checkbox", name="Ask local model for hypotheses")).to_have_count(0)
        waterfall = page.get_by_role("region", name="Distributed trace waterfall")
        expect(waterfall).to_contain_text("3 timed spans")
        expect(waterfall).to_contain_text("2 services")
        remote = waterfall.locator("details").filter(has=page.locator("summary b", has_text="order-sync"))
        dep_map = waterfall.get_by_role("region", name="Observed service dependencies")
        expect(dep_map).to_contain_text("→ order-sync")
        expect(dep_map).to_contain_text("This trace only")
        link = dep_map.get_by_role("button", name="Inspect span W3 in the waterfall (child of W2)")
        link.focus()
        page.keyboard.press("Enter")
        expect(remote.locator("summary")).to_be_focused()
        expect(remote.get_by_text("retry_scheduled", exact=False)).to_be_visible()
        expect(remote.locator("summary")).to_contain_text("Child of W2")
        remote.locator("summary").click()
        cohorts = page.get_by_role("region", name="Healthy vs. failing requests")
        expect(cohorts).to_contain_text("8 (capped) received samples")
        expect(cohorts).to_contain_text("5 received samples")
        expect(cohorts).to_contain_text("Median")
        expect(cohorts).to_contain_text("production rates")
        samples = cohorts.get_by_text("Inspect successful samples", exact=True)
        samples.focus()
        page.keyboard.press("Enter")
        expect(cohorts.get_by_text(re.compile(r"^S5 .* HTTP 200"))).to_be_visible()
        samples.click()
        if width == 390:
            order = page.get_by_role("button", name=re.compile("Invalid dependency response"))
            order.click()
            expect(cohorts).to_contain_text("Insufficient data")
            expect(cohorts.get_by_text(re.compile(r"^Median"))).to_have_count(0)
            page.get_by_role("button", name=re.compile("Upstream timeout")).click()
            expect(cohorts).to_contain_text("5 received samples")
        if not token:
            page.get_by_role("link", name="Show evidence E1", exact=True).first.click()
            e1 = page.locator("#evidence-E1")
            expect(e1.locator("summary")).to_be_focused()
            expect(e1).to_contain_text("Exact operator mapping for the failed upstream span")
            expect(e1).to_contain_text("src/payments/gateway-client.ts:84")
            expect(e1.get_by_role("link")).to_have_count(0)
            audit(page, f"mapped fictional evidence {width}x{height}")
        jump_to_evidence = page.get_by_role("link", name="Jump to evidence")
        if width <= 1100:
            expect(jump_to_evidence).to_be_visible()
            jump_to_evidence.focus()
            page.keyboard.press("Enter")
            expect(page.get_by_role("heading", name="Evidence timeline")).to_be_focused()
        else:
            expect(jump_to_evidence).not_to_be_visible()
        expect(page.get_by_text("You asked", exact=True)).not_to_be_visible()
        suggestion = page.get_by_role("button", name="Compare success", exact=True)
        suggestion.focus()
        page.keyboard.press("Enter")
        question = page.get_by_role("textbox", name="Ask about this incident")
        expect(question).to_be_focused()
        expect(question).to_have_value("How did a successful request compare?")
        page.get_by_role("button", name="Investigate", exact=True).click()
        expect(page.get_by_role("heading", name="Successful-request comparison")).to_be_visible()
        expect(page.get_by_text("You asked", exact=True)).to_be_visible()
        expect(page.locator(".latest-question")).to_contain_text("How did a successful request compare?")
        expect(page.get_by_text("Analysis complete", exact=False)).to_be_visible()
        page.get_by_role("link", name="Show evidence S1", exact=True).click()
        expect(page.locator("#evidence-S1 summary")).to_be_focused()
        expect(page.locator("#evidence-S1")).to_contain_text("HTTP 200")
        expect(page.locator("#evidence-S1")).to_contain_text("POST /checkout")
        audit(page, f"expanded evidence {width}x{height}")
        expect(page.locator("nav button")).to_have_count(4)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        search = page.get_by_role("searchbox", name="Filter incidents")
        page.keyboard.press("Control+k")
        expect(search).to_be_focused()
        search.fill("unknown")
        expect(page.get_by_text("No matching incidents.", exact=False)).to_be_visible()
        expect(page.get_by_role("heading", name="No results for this filter")).to_be_visible()
        page.get_by_role("button", name="Clear filter").click()
        expect(search).to_be_focused()
        button = page.get_by_role("button", name=re.compile("Connection pool exhausted"))
        button.focus()
        page.keyboard.press("Enter")
        expect(page.get_by_role("heading", name="Connection pool exhausted")).to_be_focused()
        expect(page.get_by_text("You asked", exact=True)).not_to_be_visible()
        page.get_by_role("link", name="Show evidence E1", exact=True).first.click()
        expect(page.locator("#evidence-E1 summary")).to_be_focused()
        expect(page.locator("#evidence-E1 ul")).to_contain_text("database")
        preview = page.get_by_role("button", name="Preview agent brief")
        preview.focus()
        page.keyboard.press("Enter")
        dialog = page.get_by_role("dialog", name="Agent brief")
        expect(dialog).to_be_visible()
        expect(dialog.get_by_role("button", name="Close", exact=True)).to_be_focused()
        preview_text = dialog.get_by_role("textbox", name="Agent brief preview")
        assert preview_text.evaluate("element => element.scrollTop") == 0
        brief = preview_text.input_value()
        assert all(text in brief for text in ("Hypotheses", "[E1]", "search-api", "Request cohort comparison", "[F1]", "[S5]"))
        pin = None
        if not token:
            assert "Configured release commit (fictional)" in brief and "shop-search@" in brief
            pin = json.loads(next(line for line in brief.splitlines() if line.startswith('{"id":')))
            assert re.fullmatch("[a-f0-9]{24}", pin["id"])
            assert re.fullmatch("[a-f0-9]{64}", pin["expectedEvidenceVersion"])
            response = context.request.get(
                f"{url}/api/v1/incidents/{pin['id']}",
                headers={"Vibe-Evidence-Version": pin["expectedEvidenceVersion"]},
            )
            assert response.ok and response.json()["evidenceVersion"] == pin["expectedEvidenceVersion"]
        else:
            assert "expectedEvidenceVersion" not in brief
        audit(page, f"brief dialog {width}x{height}")
        dialog.get_by_role("button", name="Copy agent brief").click()
        expect(dialog.get_by_role("status")).to_contain_text("Agent brief copied")
        assert page.evaluate("navigator.clipboard.readText()") == brief
        with page.expect_download() as brief_download:
            dialog.get_by_role("button", name="Download brief").click()
        assert brief_download.value.suggested_filename == "vibe-agent-brief.txt"
        brief_path = Path(folder, "agent-brief.txt")
        brief_download.value.save_as(brief_path)
        assert brief_path.read_text() == brief
        page.keyboard.press("Escape")
        expect(dialog).not_to_be_visible()
        expect(preview).to_be_focused()
        with page.expect_download() as download:
            page.get_by_role("button", name="Export redacted bundle").click()
        path = Path(folder, "export.json")
        download.value.save_as(path)
        result = subprocess.run(["node", "scripts/replay.js", str(path)], check=True,
                                capture_output=True, text=True)
        replay = json.loads(result.stdout)
        assert replay["mode"] == "offline fixture" and len(replay["events"]) == 12
        assert "search-api" not in path.read_text() and "shop-search" not in path.read_text()
        if pin:
            assert all(value not in path.read_text() for value in pin.values())
        page.get_by_role("button", name="Refresh").click()
        expect(page.get_by_role("heading", name="Connection pool exhausted")).to_be_visible()
        assert not errors, errors
        assert all(request.startswith((url + "/", "blob:" + url, "data:")) for request in requests), requests
        print(f"{width}x{height}: search, keyboard selection, evidence, copy, export and offline replay passed.")
        context.close()


def live(browser, folder):
    checkout = Path(folder, "private-checkout")
    checkout.mkdir()
    for name in ("src", "scripts", "public", "fixtures", "migrations"):
        shutil.copytree(name, checkout / name)
    shutil.copyfile("package.json", checkout / "package.json")
    env = {**os.environ, "VIBE_DB": str(checkout / ".vibe/events.sqlite")}
    for key in ("VIBE_READ_TOKEN", "VIBE_INGEST_TOKEN", "VIBE_CATALOG"):
        env.pop(key, None)
    setup = ["npm", "run", "setup"]
    completed = subprocess.run(setup,cwd=checkout,env=env,check=True,capture_output=True,text=True)
    root = checkout / ".vibe"
    mapping = json.loads(Path("fixtures/sources.json").read_text())[:1]
    mapping[0]["repository"] = "internal-example/private-checkout"
    def proof_build(name, status, quantity):
        path=Path(folder,name)
        path.mkdir()
        (path/"app.mjs").write_text(
            'import {createServer} from "node:http";\n'
            'const server=createServer((req,res)=>{'
            'if(req.url!=="/inventory") return res.writeHead(404).end();'
            'res.writeHead('+str(status)+',{"content-type":"application/json","x-vibe-local-revision":process.env.TEST_REV});'
            'res.end('+json.dumps(json.dumps({"quantity":quantity}))+');'
            '}).listen(0,"127.0.0.1",()=>console.log("http://127.0.0.1:"+server.address().port));\n'
        )
        def git(*args):
            return subprocess.check_output(["git","-C",str(path),*args],text=True).strip()
        git("init","-q")
        git("add","app.mjs")
        git("-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","commit.gpgsign=false","commit","-qm","Fixture")
        return path,git("rev-parse","HEAD")
    bad,bad_revision=proof_build("proof-bad",502,21)
    good,good_revision=proof_build("proof-candidate",200,3)
    mapping[0]["commit"]=bad_revision
    source_map = root / "sources.json"
    source_map.write_text(json.dumps(mapping))
    env["VIBE_SOURCE_MAP"] = str(source_map)
    reader,writer = root / "reader.env",root / "ingest.env"
    assert root.stat().st_mode & 0o777 == 0o700
    assert all(f.stat().st_mode & 0o777 == 0o600 for f in (reader,writer))
    read,write = (f.read_text().strip().split("=",1)[1] for f in (reader,writer))
    assert read != write and len(read) == len(write) == 64
    assert read not in completed.stdout and write not in completed.stdout
    assert subprocess.run(setup,cwd=checkout,env=env,capture_output=True).returncode != 0
    assert reader.read_text().endswith(read+"\n") and writer.read_text().endswith(write+"\n")
    with launch(["npm", "run", "private"], env, checkout) as url:
        page = browser.new_page(http_credentials={"username": "viewer", "password": read},
                                permissions=["clipboard-read","clipboard-write"])
        page.goto(url)
        expect(page.get_by_role("heading", name="Connect your first service")).to_be_visible()
        expect(page.locator("#intake-summary")).to_have_text("Intake: 10,000 rows left")
        audit(page, "private empty workspace")
        expect(page.get_by_role("region", name="Collect a failure in Vibe")).to_be_visible()
        expect(page.get_by_role("region", name="Already have a Sentry event?")).to_contain_text("won’t add an incident")
        page.get_by_text("Send a sample from a local workspace", exact=True).click()
        expect(page.get_by_text("npm run private:sample", exact=True)).to_be_visible()
        expect(page.get_by_text("preview the read-only agent brief", exact=False)).to_be_visible()
        audit(page, "private empty workspace quickstart expanded")
        phone = browser.new_page(viewport={"width":320,"height":740},
                                 http_credentials={"username":"viewer","password":read})
        phone.goto(url)
        expect(phone.get_by_role("heading", name="Connect your first service")).to_be_visible()
        assert phone.evaluate("document.documentElement.scrollWidth <= innerWidth")
        audit(phone, "private empty workspace at 320px")
        phone.get_by_role("link", name="Open offline Sentry import").click()
        phone.get_by_role("button", name="Try an example").click()
        expect(phone.locator("#import-status")).to_contain_text("Fictional example")
        phone.go_back()
        expect(phone.get_by_role("heading", name="Connect your first service")).to_be_visible()
        phone.close()
        page.route("**/api/v1/incidents", lambda route: route.fulfill(status=503))
        page.get_by_role("button", name="Refresh").click()
        expect(page.get_by_role("heading", name="Workspace unavailable")).to_be_visible()
        audit(page, "recoverable workspace error")
        page.unroute("**/api/v1/incidents")
        page.get_by_role("button", name="Retry workspace").click()
        expect(page.get_by_role("heading", name="Connect your first service")).to_be_visible()
        subprocess.run(["npm", "run", "private:sample"], cwd=checkout, check=True, capture_output=True,
                       env={**env, "PORT": url.rsplit(":", 1)[1]})
        page.get_by_role("button", name="Refresh").click()
        expect(page.get_by_role("heading", name="Upstream timeout")).to_be_visible()
        expect(page.locator("#total")).to_have_text("1")
        page.get_by_role("link", name="Show evidence E1", exact=True).first.click()
        expect(page.locator("#evidence-E1")).to_contain_text("2389 ms")
        source = page.locator("#evidence-E1").get_by_role("link", name=re.compile("Open.*GitHub"))
        href = "https://github.com/internal-example/private-checkout/blob/" + mapping[0]["commit"] + "/src/payments/gateway-client.ts#L84"
        expect(source).to_have_attribute("href", href)
        expect(source).to_have_attribute("rel", "noreferrer")
        expect(page.get_by_role("region", name="Source link diagnostic")).to_have_count(0)
        # Feed the optional API contract through the real browser renderer.
        # Keep this separate from the mapped case used for local fix proof.
        diagnosis_page = browser.new_page(
            viewport={"width": 320, "height": 740},
            http_credentials={"username": "viewer", "password": read},
        )
        detail_pattern = re.compile(r"/api/v1/incidents/[a-f0-9]{24}$")
        variant = {}
        def source_snapshot(route):
            response = route.fetch()
            data = response.json()
            data.pop("sources", None)
            data.update(variant)
            route.fulfill(response=response, json=data)
        diagnosis_page.route(detail_pattern, source_snapshot)
        cards = (
            ("mapping_not_configured", "for this failure's service and release", "Set up source mapping"),
            ("build_not_registered", "no registered build", "Register the observed release"),
            ("frame_unavailable", "no usable stack frame", "Check how frames are captured"),
            ("source_unavailable", "could not safely match", "Review source setup"),
        )
        for code, message, label in cards:
            variant["sourceDiagnosis"] = {"code": code, "nextStep": "not-rendered.example"}
            diagnosis_page.goto(url)
            warning = diagnosis_page.get_by_role("region", name="Source link diagnostic")
            expect(warning).to_be_visible()
            expect(warning.get_by_role("heading")).to_have_text("No exact source line for E1")
            expect(warning).to_contain_text(message)
            expect(warning.get_by_role("link", name=label)).to_have_attribute(
                "href", "https://github.com/mehbul/vibe-observability/blob/main/docs/source-diagnosis.md#" + code.replace("_", "-")
            )
            expect(warning).not_to_contain_text("not-rendered.example")
        assert diagnosis_page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        audit(diagnosis_page, "missing source link diagnosis")
        for code in ("source_linked", "unknown_future_code"):
            variant["sourceDiagnosis"] = {"code": code}
            diagnosis_page.goto(url)
            expect(diagnosis_page.get_by_role("heading", name="Upstream timeout")).to_be_visible()
            expect(diagnosis_page.get_by_role("region", name="Source link diagnostic")).to_have_count(0)
        diagnosis_page.close()
        proof = page.get_by_role("region", name="Verify a fix locally")
        # Start the disclosure keyboard flow without a preceding modal focus restore.
        proof.get_by_role("button",name="Verify a fix locally").press("Enter")
        expect(proof.get_by_label("GET path")).to_be_visible()
        proof.get_by_label("GET path").fill("/inventory?bad=1")
        proof.get_by_label("JSON field").fill("quantity")
        known=proof.get_by_role("group",name="Known-bad build")
        candidate=proof.get_by_role("group",name="Candidate build")
        known.get_by_label("HTTP status").fill("502")
        known.get_by_label("Expected JSON value").fill("21")
        candidate.get_by_label("Expected JSON value").fill("3")
        proof.get_by_role("button",name="Review fix handoff").click()
        expect(proof.locator(".fix-case-form [role=status]")).to_contain_text("concrete GET path")
        expect(proof.get_by_role("button", name="Download fix request")).to_be_hidden()
        proof.get_by_label("GET path").fill("/inventory")
        proof.get_by_role("button",name="Review fix handoff").click()
        preview=proof.get_by_label("Fix handoff preview")
        expect(preview).to_have_value(re.compile(r"\[E1\].*prove-incident-fix\.js.*quantity",re.DOTALL))
        proof.get_by_role("button",name="Copy fix handoff").click()
        expect(page.locator("#notice")).to_have_text("Reviewed fix handoff copied.")
        assert page.evaluate("navigator.clipboard.readText()")==preview.input_value()
        with page.expect_download() as requested:
            proof.get_by_role("button", name="Download fix request").click()
        request_path = Path(folder, "proof-request.json")
        requested.value.save_as(request_path)
        request = json.loads(request_path.read_text())
        assert request["case"] == {"path":"/inventory","field":"quantity","reproduces":{"status":502,"value":21},
                                   "fixed":{"status":200,"value":3}}
        assert request["binding"]["badRevision"]==bad_revision
        # Run the exact browser export against real committed bad and candidate apps.
        with launch(["node","app.mjs"],{**os.environ,"TEST_REV":bad_revision},bad) as bad_url:
            with launch(["node","app.mjs"],{**os.environ,"TEST_REV":good_revision},good) as good_url:
                outcome=subprocess.run(["node","scripts/prove-incident-fix.js",str(request_path),
                    bad_url.rsplit(":",1)[1],good_url.rsplit(":",1)[1],str(bad),str(good)],
                    cwd=checkout,text=True,capture_output=True,check=True,timeout=15)
        report=json.loads(outcome.stdout)
        assert report["state"]=="passed"
        field = proof.get_by_label("Attach local fix result")
        status = proof.locator(".fix-result [role=status]")
        def attach(value):
            field.set_input_files({"name":"report.json","mimeType":"application/json","buffer":json.dumps(value).encode()})
        attach(report)
        expect(status).to_contain_text("Passed: the known-bad build reproduced")
        audit(page, "incident-local fix handoff and result")
        page.set_viewport_size({"width":320,"height":740})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        audit(page,"incident-local fix handoff at 320px")
        page.set_viewport_size({"width":1280,"height":800})
        page.get_by_role("button", name="Preview agent brief").click()
        expect(page.get_by_role("textbox", name="Agent brief preview")).to_have_value(re.compile("Result: passed"))
        expect(page.get_by_role("dialog")).to_contain_text("private source locations")
        brief = page.get_by_role("textbox", name="Agent brief preview").input_value()
        assert "gateway-client.ts:84" in brief and "[E1]" in brief
        page.keyboard.press("Escape")
        attach({**report,"caseSha256":"e"*64})
        expect(status).to_contain_text("different case")
        attach({**report,"binding":{**report["binding"],"evidenceVersion":"d"*64}})
        expect(status).to_contain_text("different evidence snapshot")
        attach({**report,"state":"unverified","candidate":"unverified"})
        expect(status).to_contain_text("Unverified: the candidate build or response")
        attach({**report,"state":"failed","candidate":"different"})
        expect(status).to_contain_text("Failed: the known-bad build reproduced")
        candidate.get_by_label("Expected JSON value").fill("4")
        expect(field).to_be_hidden()
        expect(proof.locator(".fix-case-form [role=status]")).to_contain_text("Case changed")
        page.get_by_role("button",name="Preview agent brief").click()
        assert "Local fix check (operator-supplied" not in page.get_by_role("textbox",name="Agent brief preview").input_value()
        page.keyboard.press("Escape")
        subprocess.run(["npm", "run", "private:otel-sample"], cwd=checkout, check=True,
                       capture_output=True, env={**env, "PORT": url.rsplit(":", 1)[1]})
        page.get_by_role("button", name="Refresh").click()
        page.get_by_role("button", name=re.compile("HTTP request failed")).click()
        expect(page.get_by_role("heading", name="HTTP request failed")).to_be_visible()
        page.get_by_role("link", name="Show evidence S1", exact=True).click()
        expect(page.locator("#evidence-S1")).to_contain_text("HTTP 200")
        page.close()
    with launch(["npm", "run", "private"], env, checkout) as url:
        page = browser.new_page(http_credentials={"username": "viewer", "password": read})
        page.goto(url)
        expect(page.get_by_role("button", name=re.compile("HTTP request failed"))).to_be_visible()
        page.get_by_role("button", name=re.compile("Upstream timeout")).click()
        expect(page.get_by_role("heading", name="Upstream timeout")).to_be_visible()
        page.close()
    print("Private workspace: browser authentication, SDK intake, refresh, evidence and persistence passed.")


def catalog_pages(browser, folder):
    read = secrets.token_hex(32)
    db = str(Path(folder, "catalog.sqlite"))
    catalog = str(Path(folder, "catalog.json"))
    subprocess.run(["node", "--input-type=module", "-e", """
        import { writeFileSync } from "node:fs";
        import { catalogFixture } from "./test/catalog-fixture.js";
        import { Store } from "./src/store.js";
        const {catalog, inputs} = catalogFixture(Date.now());
        writeFileSync(process.argv[2], JSON.stringify(catalog));
        const store = new Store(process.argv[1], {catalog});
        for (const input of inputs) store.ingest(input);
        store.db.close();
    """, db, catalog], check=True)
    env = {"VIBE_READ_TOKEN": read, "VIBE_INGEST_TOKEN": secrets.token_hex(32),
           "VIBE_DB": db, "VIBE_CATALOG": catalog, "VIBE_MAX_EVENTS": "256"}
    with launch(["npm", "start"], env) as url:
        page = browser.new_page(http_credentials={"username":"viewer", "password":read},
                                viewport={"width":390,"height":844})
        page.goto(url)
        nav = page.get_by_role("navigation",name="Incident list")
        expect(nav.get_by_role("button")).to_have_count(25)
        expect(page.locator("#range")).to_contain_text("Page 1")
        capacity = page.locator("#intake-summary")
        expect(capacity).to_have_text("Intake full: storage limit")
        capacity.press("Enter")
        expect(page.locator("#intake-info")).to_contain_text("Stored: 256 / 256 rows")
        page.set_viewport_size({"width":320, "height":844})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        expect(page.locator("#intake-headroom")).to_contain_text("not provider usage")
        receipts = page.get_by_role("region", name="Telemetry receipts")
        expect(receipts).to_contain_text("Failure events: Received recently")
        expect(receipts).to_contain_text("Logs: No receipt recorded")
        expect(receipts).to_contain_text("not proof of complete data")
        audit(page, "intake storage limit and telemetry receipts at 320px")
        capacity.press("Enter")
        page.set_viewport_size({"width":390, "height":844})
        first = nav.get_by_role("button").first.get_attribute("data-id")
        page.get_by_role("button",name="Next incident page").click()
        expect(page.locator("#range")).to_contain_text("Page 2")
        expect(nav.get_by_role("button").first).to_be_focused()
        assert nav.get_by_role("button").first.get_attribute("data-id") != first
        page.get_by_role("button",name="Previous incident page").click()
        expect(nav.get_by_role("button").first).to_have_attribute("data-id",first)
        page.get_by_role("searchbox",name="Filter incidents").fill("legacy-checkout")
        expect(nav.get_by_role("button")).to_have_count(16)
        expect(capacity).to_have_text("Intake full: storage limit")
        nav.get_by_role("button",name=re.compile("service-15")).click()
        expect(page.locator(".path")).to_contain_text("service-15")
        expect(page.locator(".path")).to_contain_text("/legacy-checkout")
        page.route("**/api/v1/incidents?*", lambda route: route.fulfill(status=503))
        page.get_by_role("button", name="Refresh").click()
        expect(page.locator("#mode")).to_have_text("Disconnected")
        expect(page.locator("#intake-headroom")).to_be_hidden()
        page.close()
    print("Mobile inbox: next/previous cursor navigation, focus and full catalog search passed.")


def model_assisted(browser, folder):
    with launch(["node", "test/model-peer.js"], {}) as peer:
        read, write = secrets.token_hex(32), secrets.token_hex(32)
        env = {"VIBE_READ_TOKEN": read, "VIBE_INGEST_TOKEN": write,
               "VIBE_DB": str(Path(folder, "model.sqlite")), "VIBE_LOCAL_MODEL": "sample:local",
               "VIBE_LOCAL_MODEL_PORT": peer.rsplit(":",1)[1], "VIBE_LOCAL_MODEL_TIMEOUT_MS": "1500"}
        with launch(["npm","start"], env) as url:
            subprocess.run(["npm","run","sample"],check=True,capture_output=True,
                           env={**os.environ,**env,"PORT": url.rsplit(":",1)[1]})
            for width, height in [(1440, 920), (390, 844), (320, 740)]:
                page = browser.new_page(viewport={"width":width,"height":height},
                    http_credentials={"username":"viewer","password":read})
                page.goto(url)
                expect(page.get_by_role("heading",name="Upstream timeout")).to_be_visible()
                expect(page.get_by_text("Local model available",exact=False)).to_be_visible()
                toggle=page.get_by_role("checkbox",name="Ask local model for hypotheses")
                expect(toggle).not_to_be_checked()
                toggle.focus()
                page.keyboard.press("Space")
                expect(toggle).to_be_checked()
                question=page.get_by_role("textbox",name="Ask about this incident")
                question.fill("What was slow?")
                question.press("Enter")
                expect(page.get_by_text("Local model suggestions are ready.",exact=False)).to_be_visible()
                model=page.locator(".finding").filter(has_text="Model hypotheses")
                expect(model).to_contain_text("failed stage may account")
                model.get_by_role("link",name="Show evidence E1").click()
                expect(page.locator("#evidence-E1 summary")).to_be_focused()
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                audit(page,f"local model hypotheses {width}x{height}")
                question.press("Enter")
                expect(page.get_by_text("Local model unavailable.",exact=False)).to_be_visible()
                expect(model).to_have_count(0)
                expect(page.get_by_text("The request returned HTTP 504",exact=False)).to_be_visible()
                page.close()
    print("Local inference: keyboard opt-in, cited hypotheses, responsive UI and server fallback passed.")


if __name__ == "__main__":
    chrome = os.environ.get("CHROME_BIN") or shutil.which("chromium") or shutil.which("google-chrome")
    with TemporaryDirectory() as folder, sync_playwright() as p:
        browser = p.chromium.launch(executable_path=chrome)
        try:
            with launch(["npm", "run", "demo"], {}) as url:
                demo(browser, url, folder)
                sentry_import(browser, url)
                saved_sentry_import(browser, url)
            token=secrets.token_hex(32)
            with launch(["node","test/vercel-preview-host.mjs"],{"VERCEL_ENV":"preview","VIBE_PREVIEW_TOKEN":token}) as url:
                demo(browser,url,folder,token)
                sentry_import(browser, url, token, widths=(390,))
            from browser_trace_lookup import trace_flow
            trace_flow(browser)
            live(browser, folder)
            catalog_pages(browser, folder)
            model_assisted(browser, folder)
        finally:
            browser.close()
