"""Synthetic Chromium check of the private, explicitly pinned trace workflow."""
from datetime import datetime, timezone
import json
import os
import secrets
import shutil
import uuid
from tempfile import TemporaryDirectory

from browser_smoke import audit, launch
from playwright.sync_api import expect, sync_playwright

MATCH = "/api/v1/imported-cases/trace-match"
INBOX = "/api/v1/incidents"

def trace_flow(browser):
    read, write = secrets.token_hex(32), secrets.token_hex(32)
    trace = uuid.uuid4().hex
    event = {"traceId": trace, "kind": "timeout", "service": "checkout-api", "method": "GET",
             "route": "/checkout", "status": 504, "release": "v2.9.0", "durationMs": 50,
             "spans": [{"stage": "upstream", "durationMs": 40, "outcome": "error"}]}
    def ingest(context):
        data = {**event, "eventId": str(uuid.uuid4()),
                "occurredAt": datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")}
        created = context.request.post(url + "/api/v1/events", data=data,
                                       headers={"Authorization": "Bearer " + write})
        assert created.status == 201, created.text()
        return created.json()["incident"]

    with TemporaryDirectory() as tmp, launch(["node", "src/server.js"], {
            "VIBE_READ_TOKEN": read, "VIBE_INGEST_TOKEN": write, "VIBE_DB": tmp + "/events.sqlite"}) as url:
        context = browser.new_context(viewport={"width": 320, "height": 840},
                                      http_credentials={"username": "viewer", "password": read})
        page = context.new_page()
        try:
            incident = ingest(context)
            page.goto(url)
            expect(page.get_by_role("heading", name="Upstream timeout")).to_be_visible()
            page.get_by_text("Find incident by trace ID", exact=True).click()
            field = page.get_by_label("Reviewed trace ID")
            check = page.get_by_role("button", name="Check for exact match")
            show = page.get_by_role("button", name="Open matched evidence")
            status = page.locator("#trace-status")
            expect(field).to_be_visible()
            requests = []
            page.on("request", lambda req: requests.append(req))
            field.fill(trace + "f")
            check.click()
            expect(status).to_contain_text("32-character")
            assert not [r for r in requests if MATCH in r.url]
            expect(field).to_have_value("")
            field.fill("e" * 32)
            check.click()
            expect(status).to_contain_text("No exact match")
            expect(show).to_be_hidden()
            field.fill(trace)
            check.click()
            expect(show).to_be_visible()
            expect(field).to_have_value("")
            posts = [r for r in requests if MATCH in r.url]
            assert len(posts) == 2 and posts[-1].post_data_json == {"traceId": trace}
            assert posts[-1].method == "POST" and posts[-1].headers["x-vibe-trace-match"] == "1"
            assert not [r for r in requests if INBOX + "/" + incident in r.url]
            show.click()
            expect(page.get_by_text("Exact trace match · pinned Vibe evidence")).to_be_visible()
            expect(page.get_by_role("heading", name="Upstream timeout")).to_be_focused()
            reads = [r for r in requests if INBOX + "/" + incident in r.url]
            assert len(reads) == 1 and len(reads[0].headers["vibe-evidence-version"]) == 64
            assert trace not in page.content() and trace not in page.url
            assert trace not in page.evaluate("JSON.stringify({ local: localStorage, session: sessionStorage, history: history.state })")
            audit(page, "private exact trace at 320px")
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            field.fill(trace)
            check.click()
            expect(show).to_be_visible()
            ingest(context)  # Changes the actual pinned evidence, without mocking the API.
            requests.clear()
            show.click()
            expect(page.get_by_role("heading", name="Pinned evidence unavailable")).to_be_visible()
            expect(status).to_contain_text("Check the trace again")
            expect(show).to_be_hidden()
            reads = [r for r in requests if INBOX + "/" + incident in r.url]
            assert len(reads) == 1 and "vibe-evidence-version" in reads[0].headers
        finally:
            context.close()

    with launch(["node", "src/server.js", "--demo"], {}) as url:
        page = browser.new_page()
        page.goto(url)
        expect(page.get_by_role("heading", name="Upstream timeout")).to_be_visible()
        expect(page.locator("#trace-lookup")).to_be_hidden()
        page.close()
    print("Browser exact trace: explicit scoped POST, input clearing, pinned open, real stale stop and demo exclusion passed.")

if __name__ == "__main__":
    chrome = os.environ.get("CHROME_BIN") or shutil.which("chromium") or shutil.which("google-chrome")
    with sync_playwright() as p, p.chromium.launch(executable_path=chrome) as browser:
        trace_flow(browser)
