import io
import json
import tempfile
import threading
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from agentero.configure import BASE, configure, restore
from server import create_app
from tests.local_jobs import LocalJobs


class AgenteroTest(unittest.TestCase):
    def test_upload_poll_and_zip(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            job = {"id": "asset", "status": "queued", "markdown": str(root / "paper.md")}

            class StubJobs(LocalJobs):
                def submit_pdf(self, stream):
                    self.received = stream
                    assert stream.tell() == 0 and stream.read() == b"%PDF-1.7"
                    return job

                def lookup(self, key):
                    return {"asset": job}[key]

            jobs = StubJobs(root)
            self.addCleanup(jobs.shutdown)
            client = TestClient(create_app(jobs, "test", "test"), base_url="http://localhost")
            url = "/agentero/tasks"
            self.assertEqual(client.post(url).status_code, 401)
            client.headers["Authorization"] = "Bearer test"
            self.assertEqual(client.post(url, files={"files": ("x.pdf", b"bad")}).status_code, 415)
            response = client.post(url, files={"files": ("../../x.pdf", b"%PDF-1.7")})
            self.assertEqual(response.json(), {"task_id": "asset"})
            self.assertTrue(jobs.received.closed)
            self.assertEqual(list(root.iterdir()), [])
            self.assertEqual(client.get(url + "/missing").json()["status"], "failed")
            task = url + "/asset"
            self.assertEqual(client.get(task + "/result").status_code, 409)
            for status, expected in [("queued", "pending"), ("running", "processing"),
                                     ("error", "failed"), ("done", "completed")]:
                job["status"] = status
                self.assertEqual(client.get(task).json()["status"], expected)
            (root / "images").mkdir()
            (root / "images/x.webp").write_bytes(b"image")
            (root / "paper.md").write_bytes(b"$$x^2$$ ![](images/x.webp)")
            (root / "middle_json.json").write_bytes(b'{"pages":[]}')
            (root / "source.pdf").write_bytes(b"excluded")
            with zipfile.ZipFile(io.BytesIO(client.get(task + "/result").content)) as result:
                self.assertEqual(set(result.namelist()), {"images/x.webp", "markdown.md", "middle_json.json"})
                self.assertEqual(result.read("markdown.md"), (root / "paper.md").read_bytes())

    def test_submission_errors_and_size(self):
        with tempfile.TemporaryDirectory() as temp, patch("agentero.bridge.MAX_BYTES", 8):
            jobs = LocalJobs(Path(temp))
            self.addCleanup(jobs.shutdown)
            with patch.object(jobs, "submit_pdf") as submit:
                client = TestClient(create_app(jobs, "test", "test"), base_url="http://localhost")
                client.headers["Authorization"] = "Bearer test"
                url = "/agentero/tasks"
                pdf = ("paper.pdf", b"%PDF-1.7")
                self.assertEqual(client.post(url, headers={"Content-Length": "bad"}).status_code, 411)
                self.assertEqual(client.post(url, headers={"Content-Length": "70000"}).status_code, 413)
                self.assertEqual(client.post(url, files={"wrong": pdf}).status_code, 400)
                self.assertEqual(client.post(url, files=[("files", pdf)] * 2).status_code, 400)
                self.assertEqual(client.post(url, files={"files": ("x.pdf", pdf[1] + b"x")}).status_code, 413)
                submit.assert_not_called()
                def check_in_flight(stream):
                    health = client.get("/health").json()
                    self.assertFalse(health["idle"])
                    self.assertEqual(health["queue"]["preparing"], 1)
                    self.assertEqual(client.post("/stop").status_code, 409)
                    return {"id": "ok"}

                submit.side_effect = check_in_flight
                self.assertEqual(client.post(url, files={"files": pdf}).json(), {"task_id": "ok"})
                self.assertTrue(client.get("/health").json()["idle"])
                for error in (ValueError, OSError):
                    submit.side_effect = error("private-path")
                    response = client.post(url, files={"files": pdf})
                    self.assertEqual(response.status_code, 400)
                    self.assertNotIn("private-path", response.text)
                self.assertEqual(jobs.preparing, 0)
                jobs.stopping = True
                self.assertEqual(client.post(url, files={"files": pdf}).status_code, 503)
                self.assertEqual(submit.call_count, 3)

    def test_uploaded_snapshot_outlives_request_and_shares_cache(self):
        # A PDF larger than Starlette's 1 MiB in-memory spool exercises its disk-backed stream.
        payload = b"%PDF-1.7" + b"x" * 1024**2
        ready = threading.Event()

        def worker(source, dest, tier):
            self.assertTrue(ready.wait(5))
            self.assertEqual(source.read_bytes(), payload)
            for name in ("paper.md", "middle_json.json", "structured_content.json"):
                (dest / name).write_bytes(b"{}")
            return 1

        with tempfile.TemporaryDirectory() as temp, patch("engine.recognize", side_effect=worker) as parse:
            root = Path(temp)
            local = root / "same.pdf"
            local.write_bytes(payload)
            jobs = LocalJobs(root / "results")
            self.addCleanup(jobs.shutdown)
            with TestClient(create_app(jobs, "test", "test"), base_url="http://localhost") as client:
                client.headers["Authorization"] = "Bearer test"
                files = {"files": ("合成.pdf", payload)}
                try:
                    job = client.post("/agentero/tasks", files=files).json()["task_id"]
                finally:
                    ready.set()
                self.assertTrue(jobs.wait(5))
                self.assertEqual(jobs.lookup(job)["status"], "done")
                cached = client.post("/jobs", json={"path": str(local)}).json()
                self.assertEqual(cached["id"], job)
                self.assertTrue(cached["cached"])
                with patch("engine.tempfile.TemporaryDirectory", side_effect=AssertionError("Extra PDF copy")):
                    self.assertEqual(client.post("/agentero/tasks", files=files).json(), {"task_id": job})
                parse.assert_called_once()
                self.assertEqual(list(jobs.output.iterdir()), [jobs.output / job])

    def test_backup_and_idempotence(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "settings.json"
            original = b'{"theme":"dark","layout":{"providerConfigs":{"mineru":{"apiKey":"old"}}}}'
            path.write_bytes(original)
            configure(path, "new")
            self.assertEqual(path.read_bytes(), original)
            configure(path, "new", True)
            configure(path, "new", True)
            backup, = path.parent.glob("settings.pre-mineru-*.json")
            self.assertEqual(backup.read_bytes(), original)
            settings = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual(settings["theme"], "dark")
            layout = settings["layout"]
            self.assertEqual(layout["parserBackend"], "mineru")
            self.assertFalse(layout["bodyAutoFailover"])
            card = layout["providerConfigs"]["mineru"]
            self.assertTrue(card["selfHosted"])
            self.assertEqual((card["baseUrl"], card["apiKey"]), (BASE, "new"))
            changed = path.read_bytes()
            restore(path)
            restore(path)
            self.assertEqual(path.read_bytes(), original)
            safety, = path.parent.glob("settings.pre-restore-*.json")
            self.assertEqual(safety.read_bytes(), changed)
            backup.write_bytes(b"[]")
            with self.assertRaises(ValueError):
                restore(path)
            self.assertEqual(path.read_bytes(), original)
