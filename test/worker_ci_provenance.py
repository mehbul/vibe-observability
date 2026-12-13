"""Run the same real checkout/exception on disposable loopback Workers and D1, never remote."""
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
from worker_smoke import local_config, local_worker


def main():
    with tempfile.TemporaryDirectory() as tmp:
        wrangler = ["cloudflare/node_modules/.bin/wrangler"]
        config = local_config(Path(tmp, "db"))
        env = {**os.environ, "CI": "true", "WRANGLER_SEND_METRICS": "false", "XDG_CONFIG_HOME": tmp,
               "WRANGLER_LOG_PATH": tmp + "/wrangler.log"}
        read, write, deploy = (secrets.token_hex(32) for _ in range(3))
        variables = Path(tmp, "credentials.env")
        variables.write_text(f"VIBE_READ_TOKEN={read}\nVIBE_INGEST_TOKEN={write}\nVIBE_DEPLOY_TOKEN={deploy}\n"
                             "VIBE_DEPLOY_SERVICE=checkout-api\nVIBE_DEPLOY_REPOSITORY=sample-vibe/checkout-fixture\n")
        subprocess.run(wrangler + ["d1", "migrations", "apply", "DB", *config], env=env, check=True, stdout=subprocess.DEVNULL)
        with local_worker(tmp, wrangler, config, env, variables, read, write) as url:
            subprocess.run(["node", "--input-type=module", "-e",
                            'import {checkCi} from "./test/ci-provenance-scenario.mjs"; '
                            'await checkCi(JSON.parse(process.env.VIBE_SCENARIO));'],
                           env={**env, "VIBE_SCENARIO": json.dumps(dict(url=url,read=read,write=write,deploy=deploy))},
                           check=True, timeout=45)
            if os.environ.get("CHROME_BIN"):
                from playwright.sync_api import expect, sync_playwright
                with sync_playwright() as pw:
                    browser = pw.chromium.launch(executable_path=os.environ["CHROME_BIN"])
                    page = browser.new_page(viewport={"width":320,"height":740},
                                            http_credentials={"username":"viewer","password":read})
                    page.goto(url)
                    expect(page.locator("#deployment-registry")).to_have_text("CI releases: 1/128")
                    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                    browser.close()
        print("Loopback Worker/D1: registered Git blob, matched exception line, withheld unrecognized frames, redacted export.")


if __name__ == "__main__":
    main()
