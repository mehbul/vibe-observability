"""Run the same real checkout/exception on disposable loopback Workers and D1, never remote."""
import json
import os
from pathlib import Path
import secrets
import shutil
from urllib.error import HTTPError
from urllib.request import Request, urlopen
import subprocess
import tempfile
from worker_smoke import local_config, local_worker


def main():
    with tempfile.TemporaryDirectory() as tmp:
        wrangler = ["cloudflare/node_modules/.bin/wrangler"]
        config = local_config(Path(tmp, "db"))
        # Copy only runtime inputs so a separate catalog can be rolled out to the
        # same local D1 state without editing the repository or any hosted binding.
        runtime = Path(tmp,"runtime")
        runtime.mkdir()
        for directory in ("src","fixtures","public"):
            shutil.copytree(directory,runtime/directory)
        (runtime/"cloudflare").mkdir()
        shutil.copy("cloudflare/worker.js",runtime/"cloudflare/worker.js")
        cfg=Path(config[1])
        settings=json.loads(cfg.read_text())
        settings["main"]=str(runtime/"cloudflare/worker.js")
        cfg.write_text(json.dumps(settings))
        env = {**os.environ, "CI": "true", "WRANGLER_SEND_METRICS": "false", "XDG_CONFIG_HOME": tmp,
               "WRANGLER_LOG_PATH": tmp + "/wrangler.log"}
        read, write, deploy = (secrets.token_hex(32) for _ in range(3))
        variables = Path(tmp, "credentials.env")
        variables.write_text(f"VIBE_READ_TOKEN={read}\nVIBE_INGEST_TOKEN={write}\nVIBE_DEPLOY_TOKEN={deploy}\n"
                             "VIBE_DEPLOY_SERVICE=checkout-api\nVIBE_DEPLOY_REPOSITORY=sample-vibe/checkout-fixture\n")
        subprocess.run(wrangler + ["d1", "migrations", "apply", "DB", *config], env=env, check=True, stdout=subprocess.DEVNULL)
        def request(url,path,token,body=None,pin=None):
            headers={"Authorization":"Bearer "+token}
            if body is not None:
                headers["Content-Type"]="application/json"
            if pin:
                headers["Vibe-Evidence-Version"]=pin
            req=Request(url+path,headers=headers,data=json.dumps(body).encode() if body is not None else None)
            try:
                with urlopen(req,timeout=10) as res:
                    return res.status,json.loads(res.read())
            except HTTPError as error:
                return error.code,json.loads(error.read())

        with local_worker(tmp, wrangler, config, env, variables, read, write) as url:
            completed=subprocess.run(["node", "--input-type=module", "-e",
                            'import {checkCi} from "./test/ci-provenance-scenario.mjs"; '
                            'console.log(JSON.stringify(await checkCi(JSON.parse(process.env.VIBE_SCENARIO))));'],
                           env={**env, "VIBE_SCENARIO": json.dumps(dict(url=url,read=read,write=write,deploy=deploy))},
                           check=True, timeout=45, stdout=subprocess.PIPE, text=True)
            scenario=json.loads(completed.stdout)
            path="/api/v1/incidents/"+scenario["incident"]
            old=request(url,path,read)[1]
            assert any(source["status"]=="reported_ci_frame" for source in old["sources"])
            if os.environ.get("CHROME_BIN"):
                from playwright.sync_api import expect, sync_playwright
                with sync_playwright() as pw:
                    browser = pw.chromium.launch(executable_path=os.environ["CHROME_BIN"])
                    page = browser.new_page(viewport={"width":320,"height":740},
                                            http_credentials={"username":"viewer","password":read})
                    page.goto(url)
                    expect(page.locator("#deployment-registry")).to_have_text("CI releases: 1/128 active · 0 archived · 1/4096 stored")
                    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                    browser.close()
        catalog=runtime/"fixtures/catalog.json"
        data=json.loads(catalog.read_text())
        data["releases"].remove("v2.9.0")
        data["releases"].append("v3.0.0")
        catalog.write_text(json.dumps(data))
        with local_worker(tmp, wrangler, config, env, variables, read, write) as url:
            assert request(url,path,read,pin=old["evidenceVersion"])[0]==200
            assert request(url,path,read)[1]["sources"]==old["sources"]
            overview="/api/v1/incidents"
            registry=request(url,overview,read)[1]["deploymentRegistry"]
            assert (registry["used"],registry["archived"],registry["total"])==(0,1,1)
            endpoint="/api/v1/ci/deployments"
            manifest=dict(service="checkout-api",release="v2.9.0",repository="sample-vibe/checkout-fixture",
                          commit=scenario["revision"],files=[dict(path=scenario["path"],lines=3)])
            assert request(url,endpoint,deploy,manifest)[0]==200
            assert request(url,endpoint,deploy,{**manifest,"commit":"b"*40})[0]==409
            assert request(url,endpoint,deploy,{**manifest,"release":"v3.0.0"})[0]==201
            registry=request(url,overview,read)[1]["deploymentRegistry"]
            assert (registry["used"],registry["archived"],registry["total"])==(1,1,2)
            assert request(url,path,read,pin=old["evidenceVersion"])[0]==200
        dump=str(Path(tmp,"restore.sql"))
        subprocess.run(wrangler+["d1","export","DB","--output",dump,*config],
                       env=env,check=True,stdout=subprocess.DEVNULL,timeout=45)
        fresh=local_config(Path(tmp,"restored"))
        Path(fresh[1]).write_text(json.dumps(settings))
        subprocess.run(wrangler+["d1","execute","DB","--file",dump,*fresh],
                       env=env,check=True,stdout=subprocess.DEVNULL,timeout=45)
        with local_worker(tmp, wrangler, fresh, env, variables, read, write) as url:
            assert request(url,path,read)[1]["sources"]==old["sources"]
            restored=request(url,overview,read)[1]["deploymentRegistry"]
            assert restored==registry
        print("Loopback Worker/D1: archived line, pinned evidence and registry counters survive rollover and restore.")


if __name__ == "__main__":
    main()
