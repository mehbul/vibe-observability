"""Exercise environment scope checks through real loopback Wrangler + D1."""
import json
from browser_smoke import audit
import os
from pathlib import Path
import secrets
import tempfile
from datetime import datetime, timedelta, timezone
import uuid

from playwright.sync_api import expect, sync_playwright
from worker_smoke import local_config, local_worker
import subprocess


PREFIX = "/env/staging"
INBOX = "/api/v1/incidents"
DELIVERY = "/api/v1/alerts/delivery"
TRACE_MATCH = "/api/v1/imported-cases/trace-match"


REQUEST_WINDOW = "/api/v1/request-window"


def window_query():
    end = datetime.now(timezone.utc).replace(second=0, microsecond=0) - timedelta(minutes=1)
    return dict(service="checkout-api", route="/checkout", method="POST", release="v2.9.0", minutes="5",
                end=end.isoformat(timespec="milliseconds").replace("+00:00", "Z"))


def check_request_window(api, auth, read, write, stage_reader):
    query = window_query()
    assert api.get(REQUEST_WINDOW, params=query).status == 401
    assert api.get(REQUEST_WINDOW, params=query, headers=auth(write)).status == 401
    assert api.post(REQUEST_WINDOW, params=query, headers=auth(read)).status == 405
    assert api.get(REQUEST_WINDOW, params={**query, "minutes": "61"}, headers=auth(read)).status == 400

    def get(path=REQUEST_WINDOW, token=read, **overrides):
        response = api.get(path, params={**query, **overrides}, headers=auth(token))
        assert response.ok, response.text()
        return response.json()

    assert get()["state"] == "missing"
    end = datetime.fromisoformat(query["end"])
    for method, size in [("POST", 5), ("GET", 5), ("PUT", 1)]:
        for i in range(1, size + 1):
            row = {key: query[key] for key in ("service", "route", "release")}
            row.update(method=method, minuteStart=(end - timedelta(minutes=i)).isoformat(
                timespec="milliseconds").replace("+00:00", "Z"),
                coverage="partial" if method == "PUT" else "complete",
                totalRequests=20 if method != "GET" else 0, serverErrors=i if method != "GET" else 0)
            response = api.post("/api/v1/release-traffic", data=row, headers=auth(write))
            assert response.status == 201, response.text()
    actual = get()
    assert actual["state"] == "measured" and actual["availability"] == 0.85
    assert actual["coverage"] == {"complete": 5, "partial": 0, "missing": 0}
    idle = get(method="GET")
    assert idle["state"] == "measured_zero" and idle["totals"]["requests"] == 0 and idle["availability"] is None
    partial = get(method="PUT")
    assert partial["state"] == "incomplete" and partial["coverage"] == {"complete": 0, "partial": 1, "missing": 4}
    assert partial["totals"] is None and partial["availability"] is None
    assert get(targetBps="9000")["objective"] == {
        "targetBps": 9000, "status": "missed",
        "budget": {"allowed": 10, "used": 15, "remaining": 0, "exceededBy": 5},
    }
    assert get(PREFIX + REQUEST_WINDOW, stage_reader, targetBps="9990")["objective"] == {
        "targetBps": 9990, "status": "unknown", "reason": "missing", "budget": None,
    }
    assert api.get(PREFIX + REQUEST_WINDOW, params=query, headers=auth(read)).status == 401
    return query


def main():
    with tempfile.TemporaryDirectory() as tmp:
        command = ["cloudflare/node_modules/.bin/wrangler"]
        config = local_config(Path(tmp, "scopes"))
        cfg = Path(config[1])
        data = json.loads(cfg.read_text())
        data["d1_databases"].append({
            **data["d1_databases"][0], "binding": "STAGING_DB",
            "database_name": "vibe-obs-local-staging",
            "database_id": "00000000-0000-4000-8000-000000000001",
        })
        cfg.write_text(json.dumps(data))
        env = {**os.environ, "CI": "true", "WRANGLER_SEND_METRICS": "false",
               "WRANGLER_LOG_PATH": tmp + "/wrangler.log", "XDG_CONFIG_HOME": tmp + "/config"}
        read, write, sr, sw, pf, sf = (secrets.token_hex(32) for _ in range(6))
        credentials = Path(tmp, "credentials.env")
        credentials.write_text(
            f"VIBE_READ_TOKEN={read}\nVIBE_INGEST_TOKEN={write}\n"
            f"VIBE_STAGING_READ_TOKEN={sr}\nVIBE_STAGING_INGEST_TOKEN={sw}\n"
            f"VIBE_ALERT_FEED_TOKEN={pf}\nVIBE_STAGING_ALERT_FEED_TOKEN={sf}\n"
        )
        auth = lambda token: {"Authorization": "Bearer " + token}
        for db in ("DB", "STAGING_DB"):
            subprocess.run(command + ["d1", "migrations", "apply", db, *config],
                           env=env, check=True, stdout=subprocess.DEVNULL)

        def mark(binding, scope):
            subprocess.run(command + ["d1", "execute", binding, *config,
                "--command", f"INSERT OR REPLACE INTO workspace_scope VALUES (1, '{scope}');"],
                env=env, check=True, stdout=subprocess.DEVNULL)

        mark("DB", "production")
        # Wrong marker emulates a stage binding pointed at a production D1 DB.
        mark("STAGING_DB", "production")
        with sync_playwright() as p:
            with local_worker(tmp, command, config, env, credentials, read, write) as url:
                api = p.request.new_context(base_url=url)
                assert api.get(INBOX, headers=auth(read)).status == 200
                assert api.get(PREFIX + INBOX, headers=auth(sr)).status == 503
                assert api.get(PREFIX + REQUEST_WINDOW, params=window_query(), headers=auth(sr)).status == 503
                assert api.post(PREFIX + TRACE_MATCH, data={"traceId": "a" * 32},
                                headers={**auth(sr), "X-Vibe-Trace-Match": "1"}).status == 503
                assert api.get(PREFIX + DELIVERY, headers=auth(sf)).status == 503
                assert api.post(PREFIX + "/v1/traces", data={}, headers=auth(sw)).status == 503
                api.dispose()

            mark("STAGING_DB", "staging")
            with local_worker(tmp, command, config, env, credentials, read, write) as url:
                api = p.request.new_context(base_url=url)
                measured_query = check_request_window(api, auth, read, write, sr)
                event = {"eventId":str(uuid.uuid4()), "traceId":uuid.uuid4().hex,
                         "occurredAt":datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00","Z"),
                         "kind":"timeout", "service":"checkout-api", "method":"POST", "route":"/checkout",
                         "status":504, "release":"v2.9.0", "durationMs":200,
                         "spans":[{"stage":"upstream","durationMs":190,"outcome":"error"}]}
                assert api.get(INBOX, headers=auth(sr)).status == 401
                assert api.get(PREFIX + DELIVERY, headers=auth(pf)).status == 401
                assert api.get(DELIVERY, headers=auth(sf)).status == 401
                assert api.get(PREFIX + DELIVERY, headers=auth(sf)).json()["environment"] == "staging"
                assert api.get(DELIVERY, headers=auth(pf)).json()["environment"] == "production"
                assert api.get(PREFIX + INBOX, headers=auth(read)).status == 401
                assert api.post(PREFIX + "/api/v1/events", data=event, headers=auth(write)).status == 401
                staged = api.post(PREFIX + "/api/v1/events", data=event, headers=auth(sw))
                assert staged.status == 201, staged.text()
                incident = staged.json()["incident"]
                assert api.get(INBOX + "/" + incident, headers=auth(read)).status == 404
                production = api.get(INBOX, headers=auth(read)).json()
                staging = api.get(PREFIX + INBOX, headers=auth(sr)).json()
                assert production["incidents"] == []
                assert production["telemetryReceipts"]["channels"][0] == {
                    "channel": "failures", "state": "not_observed"
                }
                assert staging["telemetryReceipts"]["channels"][0]["state"] == "recent"
                snapshot = api.get(PREFIX + INBOX + "/" + incident, headers=auth(sr)).json()
                assert snapshot["environment"] == "staging"
                approval = {"X-Vibe-Trace-Match": "1"}
                trace_hint = {"traceId": event["traceId"]}
                assert api.post(PREFIX + TRACE_MATCH, data=trace_hint, headers=approval).status == 401
                assert api.post(PREFIX + TRACE_MATCH, data=trace_hint, headers={**auth(sw), **approval}).status == 401
                assert api.post(PREFIX + TRACE_MATCH, data=trace_hint, headers={**auth(read), **approval}).status == 401
                assert api.post(TRACE_MATCH, data=trace_hint, headers={**auth(sr), **approval}).status == 401
                assert api.post(PREFIX + TRACE_MATCH, data=trace_hint, headers=auth(sr)).status == 403
                assert api.post(PREFIX + TRACE_MATCH, data=trace_hint,
                                headers={**auth(sr), **approval, "Origin": "https://other.example"}).status == 403
                assert api.post(PREFIX + TRACE_MATCH, data=trace_hint,
                                headers={**auth(sr), **approval, "Sec-Fetch-Site": "cross-site"}).status == 403
                assert api.post(TRACE_MATCH, data=trace_hint, headers={**auth(read), **approval}).json() == {
                    "state": "no_exact_match"}
                stage_match = api.post(PREFIX + TRACE_MATCH, data={"traceId": event["traceId"].upper()},
                                       headers={**auth(sr), **approval, "Origin": url})
                assert stage_match.status == 200, stage_match.text()
                assert stage_match.headers["cache-control"] == "no-store"
                assert stage_match.json() == {"state": "matched", "incidentId": incident,
                                              "evidenceVersion": snapshot["evidenceVersion"]}
                prod = api.post("/api/v1/events", data=event, headers=auth(write))
                assert prod.status == 201 and prod.json()["incident"] == incident
                production_match = api.post(TRACE_MATCH, data=trace_hint,
                                            headers={**auth(read), **approval}).json()
                assert production_match["state"] == "matched" and production_match["incidentId"] == incident
                assert production_match["evidenceVersion"] != stage_match.json()["evidenceVersion"]

                logs_path = "/api/v1/logs?severity=warn&q=retry"
                assert api.get(PREFIX + logs_path, headers=auth(sw)).status == 401
                assert api.get(PREFIX + logs_path, headers=auth(read)).status == 401
                log_trace = uuid.uuid4().hex
                for _ in range(26):
                    log = {key:event[key] for key in ("service","release","occurredAt")}
                    log.update(traceId=log_trace, type="log", eventId=str(uuid.uuid4()), stage="upstream", severity="warn", code="retry_scheduled")
                    assert api.post(PREFIX+"/api/v1/signals", data=log, headers=auth(sw)).status == 201
                assert api.get(logs_path, headers=auth(read)).json()["logs"] == []
                first_logs = api.get(PREFIX + logs_path, headers=auth(sr))
                assert first_logs.status == 200, first_logs.text()
                first = first_logs.json()
                assert len(first["logs"]) == 25
                assert log_trace not in first_logs.text() and log["eventId"] not in first_logs.text()
                second_url = logs_path + "&cursor=" + first["nextCursor"]
                assert api.get(second_url, headers=auth(read)).status == 400
                assert len(api.get(PREFIX + second_url, headers=auth(sr)).json()["logs"]) == 1

                browser = p.chromium.launch(executable_path=os.environ.get("CHROME_BIN"))
                page = browser.new_page(viewport={"width": 320, "height": 720},
                                        http_credentials={"username":"viewer", "password":sr})
                page.goto(url + PREFIX + "/")
                expect(page.locator("#mode")).to_have_text("Staging workspace")
                expect(page.get_by_role("link", name="Staging")).to_have_attribute("aria-current", "page")
                expect(page.get_by_role("link", name="Production")).to_have_attribute("href", "/")
                expect(page.locator("#list").get_by_role("button")).to_have_count(1)
                page.get_by_text("Find incident by trace ID", exact=True).click()
                field = page.get_by_label("Reviewed trace ID")
                field.fill(event["traceId"])
                with page.expect_request("**/env/staging" + TRACE_MATCH) as scoped_request:
                    page.get_by_role("button", name="Check for exact match").click()
                assert scoped_request.value.post_data_json == trace_hint
                expect(field).to_have_value("")
                with page.expect_request("**/env/staging" + INBOX + "/" + incident) as scoped_open:
                    page.get_by_role("button", name="Open matched evidence").click()
                assert scoped_open.value.headers["vibe-evidence-version"] == stage_match.json()["evidenceVersion"]
                expect(page.get_by_text("Exact trace match · pinned Vibe evidence")).to_be_visible()
                panel = page.locator("#logs-explorer")
                panel.locator("summary").press("Enter")
                panel.get_by_label("Severity").select_option("warn")
                panel.get_by_label("Match service, release, stage or code").fill("retry")
                with page.expect_request("**/env/staging/api/v1/logs?*"):
                    panel.get_by_role("button",name="Search logs").click()
                expect(panel.locator("li")).to_have_count(25)
                audit(page, "320px scoped Logs Explorer")
                panel.get_by_role("button",name="Continue log search").click()
                expect(panel.locator("li")).to_have_count(1)
                expect(panel).to_contain_text("End of this search window.")
                assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
                def select_window(target, method):
                    section = target.locator("#request-availability")
                    section.locator("summary").press("Enter")
                    for key in ("service", "route", "method", "release"):
                        section.locator('[name="' + key + '"]').select_option(method if key == "method" else measured_query[key])
                    section.locator('[name="endUtc"]').fill(measured_query["end"][:16])
                    return section

                stage_availability = select_window(page, "POST")
                stage_availability.locator('[name="targetBps"]').select_option("9990")
                with page.expect_request("**/env/staging/api/v1/request-window?*"):
                    stage_availability.get_by_role("button", name="Check availability").press("Enter")
                expect(stage_availability.get_by_role("status")).to_contain_text("No data reported")
                expect(stage_availability.get_by_role("status")).to_contain_text("99.9% target not evaluated")
                assert stage_availability.locator(".request-window-rate").count() == 0

                prod_page = browser.new_page(viewport={"width": 320, "height": 720}, locale="en-US",
                                             http_credentials={"username": "viewer", "password": read})
                prod_page.goto(url)
                expect(prod_page.locator("#mode")).to_have_text("Production workspace")
                availability = select_window(prod_page, "POST")
                button = availability.get_by_role("button", name="Check availability")
                status = availability.locator("#request-window-result")
                button.press("Enter")
                expect(status).to_contain_text("85% non-5xx")
                expect(status).to_contain_text("5 complete · 0 partial · 0 missing")
                assert availability.locator(".request-window-objective").count() == 0
                availability.locator('[name="targetBps"]').select_option("9000")
                expect(status).to_be_empty()
                button.press("Enter")
                expect(status).to_contain_text("90% target missed")
                expect(status).to_contain_text("15 of 10 allowed HTTP 5xx used")
                expect(status).to_contain_text("5 over budget")
                audit(prod_page, "320px private request availability")
                assert prod_page.evaluate("document.documentElement.scrollWidth === innerWidth")
                for method, expected in [("GET", "Measured idle"), ("PUT", "Incomplete coverage"), ("DELETE", "No data reported")]:
                    availability.locator('[name="method"]').select_option(method)
                    expect(status).to_be_empty()
                    button.press("Enter")
                    expect(status).to_contain_text(expected)
                    expect(status).to_contain_text("90% target not evaluated")
                    assert availability.locator(".request-window-rate").count() == 0
                    assert "over budget" not in status.inner_text()
                prod_page.set_viewport_size({"width": 1440, "height": 900})
                audit(prod_page, "1440px private request availability")
                browser.close()
                api.dispose()
        print("Local Workers + D1: separate credentials, databases, scope guards, and 320px workspace verified.")


if __name__ == "__main__":
    main()
