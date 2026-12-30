"""Official v4 contract exercised entirely against in-memory HTTP transports."""
import io
import json
import os
import stat
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from zipfile import ZipFile, ZipInfo

import httpx
from fastapi.testclient import TestClient

import cloud
from engine import Jobs
from server import create_app
from tests.local_jobs import FakeMonitor, LocalWorker
from zotero.qa_documents import make_documents


def bundle(extra=None):
    data = io.BytesIO()
    with ZipFile(data, "w") as archive:
        archive.writestr("nested/full.md", "# 测试\n![](images/figure.png)\n$$x^2$$")
        archive.writestr("nested/images/figure.png", b"synthetic figure")
        archive.writestr("nested/layout.json", b"{}")
        archive.writestr("nested/paper_content_list.json", b"[]")
        archive.writestr("nested/origin.pdf", b"unwanted copy")
        if extra:
            archive.writestr(extra, b"bad")
    data.seek(0)
    return data


class OfficialAPI(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.pdf, self.caj = make_documents(self.root)
        self.key = self.root / "test" / "token.dpapi"
        self.enterContext(patch("cloud.KEY", self.key))
        self.enterContext(patch("cloud.get_token", return_value="MOCK-SECRET"))
        self.key.parent.mkdir(exist_ok=True)
        self.key.write_bytes(b"test")
        self.calls = []
        self.phases = iter(["waiting-file", "pending", "running", "converting", "done"])
        self.upload = "https://mineru.oss-cn-shanghai.aliyuncs.com/api-upload/upload.pdf?sig=test"
        self.download = "https://cdn-mineru.openxlab.org.cn/pdf/result.zip?sig=test"
        self.enterContext(patch("cloud.time", SimpleNamespace(monotonic=lambda:0, sleep=lambda _:None)))
        self.enterContext(patch("cloud.httpx", SimpleNamespace(
            Client=lambda **kw: httpx.Client(transport=httpx.MockTransport(self.handle), **kw),
            HTTPError=httpx.HTTPError)))
        self.jobs = Jobs(self.root/"output", monitor=FakeMonitor(), worker_factory=LocalWorker)
        self.addCleanup(self.jobs.shutdown)
        app = create_app(self.jobs, "test", "synthetic GPU")
        self.client = self.enterContext(TestClient(app, base_url="http://localhost",
                                                   headers={"Authorization":"Bearer test"}))

    def handle(self, request):
        self.calls.append(request)
        if request.url.host == "mineru.net":
            self.assertEqual(request.headers.get("Authorization"), "Bearer MOCK-SECRET")
            if request.method == "POST":
                self.assertEqual(str(request.url), cloud.API + "/file-urls/batch")
                payload = json.loads(request.content)
                self.assertEqual(payload["model_version"], "vlm")
                self.assertTrue(payload["enable_formula"] and payload["enable_table"])
                self.assertEqual(payload["files"][0]["name"], "paper.pdf")
                self.data_id = payload["files"][0]["data_id"]
                data = {"batch_id":"test-1","file_urls":[self.upload]}
            else:
                self.assertEqual(str(request.url), cloud.API + "/extract-results/batch/test-1")
                data = {"batch_id":"test-1","extract_result":[dict(
                    state=next(self.phases), data_id=self.data_id, full_zip_url=self.download)]}
            return httpx.Response(200,json={"code":0,"data":data})
        self.assertNotIn("authorization", request.headers)
        if request.method == "PUT":
            self.assertEqual(str(request.url), self.upload)
            self.assertNotIn("content-type", request.headers)
            self.uploaded = request.read()
            return httpx.Response(200)
        self.assertEqual(str(request.url), self.download)
        return httpx.Response(200,content=bundle().read())

    def run_cloud(self, doc):
        r = self.client.post("/jobs",json={"path":str(doc),"provider":"cloud"})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertTrue(self.jobs.wait(10))
        return self.client.get("/jobs/"+r.json()["id"]).json()

    def test_vlm_flow_cache_and_location(self):
        self.jobs.scheduler.control("release", {})
        state = self.run_cloud(self.pdf)
        self.assertEqual(state["status"], "done", state)
        self.assertEqual(self.uploaded, self.pdf.read_bytes())
        self.assertEqual(state["provider"], "cloud")
        self.assertEqual(state["pages"], 2)
        md = Path(state["markdown"])
        self.assertIn("$$x^2$$", md.read_text(encoding="utf-8"))
        self.assertEqual((md.parent/"images/figure.png").read_bytes(), b"synthetic figure")
        self.assertFalse((md.parent/"origin.pdf").exists())
        self.assertEqual(len(self.calls), 8)
        self.assertTrue(self.run_cloud(self.pdf)["cached"])
        self.assertEqual(len(self.calls), 8)
        local = self.client.post("/jobs",json={"path":str(self.pdf)}).json()
        self.assertTrue(local["cached"])
        self.assertEqual(local["markdown"], str(md))
        other = self.client.post("/agentero/tasks", files={"files":("copy.pdf",self.pdf.read_bytes())}).json()
        self.assertEqual(other["task_id"], state["id"])
        response = self.client.get(f"/agentero/tasks/{state['id']}/result")
        with ZipFile(io.BytesIO(response.content)) as archive:
            self.assertEqual(set(archive.namelist()), {
                "markdown.md", "layout.json", "content_list.json", "images/figure.png"})
        self.assertFalse(self.jobs.scheduler.slots)
        self.assertNotIn("MOCK-SECRET", json.dumps(state))
        self.assertFalse(list(self.jobs.output.glob(".pending-*")))

    def test_caj_is_converted_before_upload(self):
        state = self.run_cloud(self.caj)
        self.assertEqual(state["status"], "done", state)
        self.assertTrue(self.uploaded.startswith(b"%PDF-"))
        self.assertEqual(state["pages"], 1)

    def test_local_is_default_and_cloud_reuses_manual_edits(self):
        from tests.test_engine import TestJobs
        with patch("engine.recognize", side_effect=TestJobs.worker):
            default = self.client.post("/jobs",json={"path":str(self.pdf)}).json()
            self.assertTrue(self.jobs.wait(5))
            self.assertEqual(self.jobs.lookup(default["id"])["status"], "done")
            self.assertFalse(self.calls)
            original = Path(self.jobs.lookup(default["id"])["markdown"])
            original.write_text("manual correction", encoding="utf-8")
            self.key.unlink()
            other = self.run_cloud(self.pdf)
            self.assertEqual(other["status"], "done")
            self.assertEqual(other["id"], default["id"])
            self.assertTrue(other["cached"])
            self.assertFalse(self.calls)
            self.assertEqual(original.read_text(encoding="utf-8"), "manual correction")
            self.assertEqual(list(self.jobs.output.iterdir()), [original.parent])
            self.assertTrue(self.jobs.submit_pdf(io.BytesIO(self.pdf.read_bytes()))["cached"])

    def test_no_token_never_sends_or_falls_back(self):
        self.key.unlink()
        payload = {"path":str(self.pdf),"provider":"cloud"}
        self.assertFalse(self.client.get("/health").json()["cloud"]["configured"])
        self.assertEqual(self.client.post("/jobs",json=payload).status_code, 400)
        self.assertEqual(self.client.post("/jobs",json={**payload,"provider":"auto"}).status_code, 422)
        self.assertEqual(self.client.post("/jobs",json={**payload,"tier":"standard"}).status_code, 400)
        self.assertFalse(self.calls or self.jobs.jobs)

    def test_zotero_token_setup_is_local_write_only(self):
        url = "/settings/cloud-token"
        secret = "synthetic-test-key"
        self.key.unlink()
        response = self.client.post(url, content=secret, headers={"Authorization":"wrong"})
        self.assertEqual(response.status_code, 401)
        self.assertFalse(self.key.exists())
        for value in ("", "bad token", "a" * 8300):
            self.assertEqual(self.client.post(url, content=value, headers={"Content-Type":"text/plain"}).status_code, 400)
        self.assertFalse(self.key.exists())
        result = self.client.post(url, content=secret, headers={"Content-Type":"text/plain; charset=utf-8"})
        self.assertEqual(result.json(), {"configured":True})
        self.assertNotIn(secret.encode(), self.key.read_bytes())
        self.assertNotIn(secret, self.client.get("/health").text)
        self.assertEqual(self.client.get(url).status_code, 405)
        self.assertFalse(self.calls)

    def test_active_cloud_dedup_and_guard_on_stop(self):
        entered, release = threading.Event(), threading.Event()

        def wait_for_upload():
            entered.set()
            self.assertTrue(release.wait(5))
            yield "done"

        self.phases = wait_for_upload()
        payload = {"path":str(self.pdf),"provider":"cloud"}
        try:
            first = self.client.post("/jobs",json=payload).json()
            self.assertTrue(entered.wait(4))
            self.assertEqual(self.client.post("/jobs",json=payload).json()["id"], first["id"])
            self.assertEqual(self.client.post("/jobs",json={"path":str(self.pdf)}).status_code, 400)
            info = self.client.get("/health").json()
            self.assertFalse(info["idle"])
            self.assertEqual(info["cloud"]["running"], 1)
            self.assertFalse(info["scheduler"]["workers"])
            self.assertEqual(self.client.post("/stop").status_code, 409)
        finally:
            release.set()
        self.assertTrue(self.jobs.wait(4))
        self.assertEqual(self.jobs.lookup(first["id"])["status"],"done")
        self.assertEqual(sum(r.method == "PUT" for r in self.calls), 1)

    def test_page_and_size_limits_before_network(self):
        with self.assertRaises(cloud.CloudError):
            cloud.recognize_cloud(self.pdf,201,self.root,lambda _:None)
        with patch("cloud.MAX_PDF",1):
            state = self.run_cloud(self.pdf)
        self.assertEqual(state["status"], "error")
        self.assertFalse(self.calls)

    def test_reject_untrusted_upload_and_download_hosts(self):
        for link in ("https://127.0.0.1/private", "http://mineru.net/a", "https://mineru.net.bad.tld/",
                     "https://user:pass@mineru.net/", "https://mineru.net:2000/", "file:///C:/fake"):
            with self.subTest(link=link), self.assertRaises(cloud.CloudError):
                cloud._storage_url(link)
        self.upload = "https://untrusted.example/file"
        self.assertEqual(self.run_cloud(self.pdf)["status"], "error")
        self.assertEqual(len(self.calls), 1)

    def test_failed_or_mismatched_cloud_task(self):
        self.phases = iter(["failed"])
        self.assertEqual(self.run_cloud(self.pdf)["status"], "error")
        self.assertFalse(list(self.jobs.output.iterdir()))
        def unrelated():
            self.data_id = "wrong-document"
            yield "done"
        self.phases = unrelated()
        self.assertEqual(self.run_cloud(self.pdf)["status"], "error")
        self.assertFalse(list(self.jobs.output.iterdir()))

    def test_auth_failure_and_redaction(self):
        for code in (401,403,429,503):
            with self.subTest(code=code), httpx.Client(transport=httpx.MockTransport(
                    lambda r:httpx.Response(code, text="MOCK-SECRET"))) as c:
                with self.assertRaises(cloud.CloudError) as exc:
                    cloud._api(c, "MOCK-SECRET", "/test")
                self.assertNotIn("MOCK-SECRET", str(exc.exception))
        with patch("cloud.get_token",side_effect=RuntimeError("MOCK-SECRET")):
            state = self.run_cloud(self.pdf)
        self.assertNotIn("MOCK-SECRET", json.dumps(state))
        self.assertEqual(state["status"],"error")

    def test_no_zip_escape_and_size_cap(self):
        link = ZipInfo("nested/images/link.png")
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        for path in ("../unsafe", "C:/unsafe", "nested/images/../../unsafe.png", link):
            with self.subTest(path=path),self.assertRaises(cloud.CloudError):
                cloud._unpack(bundle(path),self.root)
        with patch("cloud.MAX_RESULT",8),self.assertRaises(cloud.CloudError):
            cloud._unpack(bundle(),self.root)
        self.assertFalse((self.root/"paper.md").exists())


@unittest.skipUnless(os.name == "nt","DPAPI requires Windows")
class TokenTests(unittest.TestCase):
    def test_protected_local_token(self):
        with tempfile.TemporaryDirectory() as folder, patch("cloud.KEY",Path(folder)/"cloud.dpapi"):
            cloud.save_token(" Bearer test-secret-token ")
            self.assertNotIn(b"test-secret-token",cloud.KEY.read_bytes())
            self.assertEqual(cloud.get_token(),"test-secret-token")
            with self.assertRaises(ValueError):
                cloud.save_token("invalid token")
            self.assertEqual(cloud.get_token(),"test-secret-token")
