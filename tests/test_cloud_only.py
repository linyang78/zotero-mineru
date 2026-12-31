"""The lightweight lockfile is sufficient for these tests. No network or model is used."""
import io
import json
import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from zipfile import ZipFile

import httpx
import pypdfium2
from fastapi.testclient import TestClient

import cloud
from engine import Jobs
from server import create_app
from status import check_health, describe


@unittest.skipUnless(os.name == "nt", "The cloud credential store uses Windows DPAPI")
class CloudOnly(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        local = self.root / ".local"
        local.mkdir()
        (local / "cloud-only").touch()
        (local / "installation-id").write_text("a"*32)
        self.enterContext(patch("caj.CONVERTER", local / "absent.exe"))
        self.enterContext(patch("cloud.KEY", local / "mock.dpapi"))
        self.calls = []
        self.fault = None
        self.enterContext(patch("cloud.httpx", SimpleNamespace(
            Client=lambda **options: httpx.Client(transport=httpx.MockTransport(self.handle), **options),
            HTTPError=httpx.HTTPError)))
        previous = set(sys.modules)
        self.jobs = Jobs(self.root / "outputs", config_path=local / "scheduler.json")
        api = create_app(self.jobs, "synthetic", self.jobs.scheduler.name, install_id="a"*32)
        self.api = self.enterContext(TestClient(api, base_url="http://localhost",
                                                headers={"Authorization":"Bearer synthetic"}))
        self.assertFalse({"gpu_policy", "gpu_worker", "torch", "mineru", "lmdeploy"} & (set(sys.modules)-previous))
        self.pdf = self.root / "合成.pdf"
        self.make_pdf(2)
        self.payload = {"path":str(self.pdf), "provider":"cloud"}

    def make_pdf(self, count):
        with pypdfium2.PdfDocument.new() as pdf:
            for _ in range(count):
                pdf.new_page(400, 600).close()
            pdf.save(self.pdf)

    def handle(self, request):
        self.calls.append(request.method)
        if request.url.host == "mineru.net":
            self.assertEqual(request.headers["Authorization"], "Bearer synthetic-key")
            if request.method == "POST":
                if self.fault == "timeout":
                    raise httpx.ReadTimeout("sensitive detail")
                if self.fault in (401, 429):
                    return httpx.Response(self.fault, text="sensitive detail")
                self.data_id = json.loads(request.content)["files"][0]["data_id"]
                data = {"batch_id":"mock", "file_urls":["https://cdn-mineru.openxlab.org.cn/upload"]}
            else:
                if self.fault == "block":
                    self.entered.set()
                    self.assertTrue(self.finish.wait(5))
                data = {"extract_result":[{"data_id":self.data_id, "state":"done",
                        "full_zip_url":"https://cdn-mineru.openxlab.org.cn/result"}]}
            return httpx.Response(200, json={"code":0, "data":data})
        self.assertNotIn("authorization", request.headers)
        if request.method == "PUT":
            self.assertEqual(request.read(), self.pdf.read_bytes())
            return httpx.Response(200)
        buf = io.BytesIO()
        with ZipFile(buf, "w") as archive:
            archive.writestr("full.md", "Synthetic\n$$x=3$$\n![](images/chart.png)")
            archive.writestr("images/chart.png", b"synthetic")
        return httpx.Response(200, content=b"damaged" if self.fault == "zip" else buf.getvalue())

    def submit(self):
        result = self.api.post("/jobs", json=self.payload)
        self.assertEqual(result.status_code, 200, result.text)
        return result.json()

    def complete(self):
        job = self.submit()
        self.assertTrue(self.jobs.wait(5))
        return self.api.get("/jobs/" + job["id"]).json()

    def test_no_model_and_no_implicit_cloud(self):
        data = self.api.get("/health").json()
        check_health(data, self.root)
        self.assertEqual((data["edition"], data["engine"], data["gpu"]), ("cloud", "cloud", "Cloud only"))
        self.assertFalse(data["caj"])
        self.assertIsNone(self.jobs.scheduler.monitor)
        self.assertIsNone(self.jobs.scheduler.thread)
        self.assertFalse(data["scheduler"]["workers"])
        self.assertNotIn("LMDeploy", "".join(describe(data)))
        self.assertEqual(self.api.post("/control",json={"action":"release"}).status_code,400)
        control = self.api.post("/control",json={"action":"configure","service_idle_seconds":300})
        self.assertEqual(control.json()["service_idle_seconds"], 300)
        self.assertEqual(self.api.post("/jobs",json=self.payload).status_code,400)
        cloud.save_token("synthetic-key")
        self.assertEqual(self.api.post("/jobs",json={"path":str(self.pdf)}).status_code,400)
        files = {"files":("sample.pdf", self.pdf.read_bytes())}
        self.assertEqual(self.api.post("/agentero/tasks",files=files).status_code,400)
        caj = self.root / "样本.caj"
        caj.write_bytes(b"CAJ")
        result = self.api.post("/jobs",json=dict(self.payload,path=str(caj)))
        self.assertIn("CAJ", result.json()["detail"])
        self.assertFalse(self.calls or self.jobs.jobs)

    def test_duplicate_and_shared_result_after_local_upgrade(self):
        cloud.save_token("synthetic-key")
        first = self.complete()
        self.assertEqual(first["status"], "done", first)
        md = Path(first["markdown"])
        self.assertEqual(first["pages"], 2)
        self.assertIn("$$x=3$$", md.read_text(encoding="utf-8"))
        self.assertEqual((md.parent/"images/chart.png").read_bytes(), b"synthetic")
        cloud.KEY.unlink()
        self.assertTrue(self.complete()["cached"])
        self.assertEqual(self.calls, ["POST", "PUT", "GET", "GET"])
        from tests.local_jobs import LocalJobs
        upgraded = LocalJobs(self.jobs.output)
        self.addCleanup(upgraded.shutdown)
        reused = upgraded.submit(self.pdf)
        self.assertTrue(reused["cached"])
        self.assertEqual(reused["markdown"], str(md))
        self.assertFalse(upgraded.scheduler.slots)

    def test_rejections_no_partial_results_or_sensitive_details(self):
        cloud.save_token("synthetic-key")
        with patch("cloud.MAX_PDF", 1):
            self.assertEqual(self.complete()["status"], "error")
        self.make_pdf(201)
        self.assertEqual(self.complete()["status"], "error")
        self.assertFalse(self.calls)
        self.make_pdf(2)
        for fault, reason in [(401, "过期"), (429, "限流"), ("timeout", "超时"), ("zip", "校验")]:
            with self.subTest(fault=fault):
                self.fault = fault
                result = self.complete()
                self.assertEqual(result["status"], "error")
                self.assertIn(reason, result["error"])
                self.assertNotIn("sensitive", result["error"])
                self.assertFalse(list(self.jobs.output.iterdir()))

    def test_cancel_before_upload(self):
        cloud.save_token("synthetic-key")
        hold = threading.Event()
        blockers = [self.jobs.cloud_pool.submit(hold.wait, 5) for _ in range(2)]
        try:
            job = self.submit()
            url = "/jobs/"+job["id"]+"/cancel"
            self.assertEqual(self.api.post(url,headers={"Authorization":"wrong"}).status_code,401)
            self.assertTrue(self.api.post(url).json()["cancelled"])
            self.assertEqual(self.api.post(url).status_code,409)
            self.assertTrue(self.jobs.wait(1))
        finally:
            hold.set()
            for blocker in blockers:
                blocker.result(5)
        self.assertFalse(self.calls or list(self.jobs.output.iterdir()))

    def test_cancel_in_flight_does_not_publish_or_resubmit(self):
        cloud.save_token("synthetic-key")
        self.entered, self.finish = threading.Event(), threading.Event()
        self.fault = "block"
        job = self.submit()
        url = "/jobs/"+job["id"]
        try:
            self.assertTrue(self.entered.wait(5))
            self.assertEqual(self.submit()["id"], job["id"])
            self.assertTrue(self.api.post(url+"/cancel").json()["cancel_requested"])
            self.assertFalse(self.api.get("/health").json()["idle"])
        finally:
            self.finish.set()
        self.assertTrue(self.jobs.wait(5))
        result = self.api.get(url).json()
        self.assertTrue(result["cancelled"])
        self.assertEqual(result["status"], "error")
        self.assertIn("计费", result["error"])
        self.assertEqual(self.calls, ["POST", "PUT", "GET"])
        self.assertFalse(list(self.jobs.output.iterdir()))
