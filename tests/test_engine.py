import io
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi.testclient import TestClient

from server import create_app
from status import describe, service_build
from tests.local_jobs import LocalJobs


class TestJobs(unittest.TestCase):
    def setUp(self):
        workspace = tempfile.TemporaryDirectory()
        self.addCleanup(workspace.cleanup)
        self.root = Path(workspace.name)
        self.pdf = self.root / "样本.pdf"
        self.pdf.write_bytes(b"%PDF-sample")
        self.parse = self.enterContext(patch("engine.recognize", side_effect=self.worker))
        self.jobs = LocalJobs(self.root / "results")
        self.addCleanup(self.jobs.shutdown)

    @staticmethod
    def worker(source, dest, tier):
        (dest / "paper.md").write_text("sample", encoding="utf-8")
        for name in ("middle_json.json", "structured_content.json"):
            (dest / name).write_text("{}", encoding="utf-8")
        return 1

    def finish(self, path, tier="advanced"):
        job = self.jobs.submit(path, tier)
        self.assertTrue(self.jobs.wait(5))
        return self.jobs.lookup(job["id"])

    def service(self):
        app = create_app(self.jobs, "test", "synthetic GPU")
        app.state.server = SimpleNamespace(should_exit=False)
        client = self.enterContext(TestClient(app, base_url="http://localhost"))
        client.headers["Authorization"] = "Bearer test"
        return client

    def test_reprocessing_candidate_preserves_current_and_deduplicated_cache(self):
        api = self.service()
        job = self.finish(self.pdf)
        md = Path(job["markdown"])
        md.write_text("keep my edits")
        route = "/jobs/" + job["id"] + "/reprocess"
        self.assertEqual(api.post(route, json={"candidate_only":True}).status_code, 200)
        self.assertTrue(self.jobs.wait(5))
        result = self.jobs.lookup(job["id"])
        self.assertEqual(md.read_text(), "keep my edits")
        self.assertEqual(result["markdown"], str(md))
        self.assertEqual(Path(result["candidate"]).read_text(), "sample")
        cached = self.jobs.submit(self.pdf)
        self.assertTrue(cached["cached"])
        self.assertEqual(cached["markdown"], str(md))
        self.assertEqual(cached["candidate"], result["candidate"])

    def test_task_center_actions_and_guards(self):
        api = self.service()
        api.headers.clear()
        self.assertEqual(api.get("/jobs").status_code, 401)
        api.headers["Authorization"] = "Bearer test"
        self.jobs.scheduler.control("pause", {})
        key = self.jobs.submit(self.pdf)["id"]
        route = "/jobs/" + key
        jobs = api.get("/jobs")
        self.assertEqual(jobs.headers["Cache-Control"], "no-store")
        self.assertEqual(jobs.json()["jobs"][0]["path"], str(self.pdf))
        self.assertTrue(api.post(route + "/promote").json()["pinned"])
        self.assertEqual(api.post(route + "/cancel").status_code, 200)
        self.assertEqual(api.post(route + "/retry", json={}).status_code, 200)
        self.assertEqual(api.post("/control", json={"action":"resume"}).status_code, 200)
        self.assertTrue(self.jobs.wait(5))
        self.assertEqual(api.post(route + "/reprocess", json={}).status_code, 200)
        self.assertTrue(self.jobs.wait(5))
        self.assertEqual(self.parse.call_count, 2)
        self.jobs.jobs[key]["provider"] = "cloud"
        self.assertEqual(api.post(route + "/reprocess", json={"path":str(self.pdf)}).status_code, 409)
        self.assertEqual(api.post(route + "/reprocess", json={"confirm_cloud":True, "path":"wrong"}).status_code, 409)
        with patch.object(self.jobs.scheduler, "calibration", "running"):
            self.assertFalse(api.get("/health").json()["idle"])
            self.assertEqual(api.post("/stop").status_code, 409)
            self.assertEqual(api.post("/jobs", json={"path":str(self.pdf)}).status_code, 409)

    def test_queue_progress_retry_and_privacy(self):
        client = self.service()
        with self.assertLogs(level="ERROR"):
            self.parse.side_effect = RuntimeError("bad paper")
            retry = self.finish(self.pdf)
        started, release = threading.Event(), threading.Event()

        def paused(source, dest, tier):
            started.set()
            self.assertTrue(release.wait(10))
            return self.worker(source, dest, tier)

        self.parse.side_effect = paused
        try:
            first, second = self.root / "first.pdf", self.root / "second.pdf"
            first.write_bytes(b"%PDF-first")
            second.write_bytes(b"%PDF-second")
            current = self.jobs.submit(first)
            self.assertTrue(started.wait(5))
            next_job = self.jobs.submit(second)
            self.assertGreaterEqual(self.jobs.lookup(next_job["id"])["wait_seconds"], next_job["wait_seconds"])
            self.assertEqual(self.jobs.submit(self.pdf)["position"], 2)
            for position, job in enumerate([current, next_job, retry]):
                self.assertEqual(client.get("/jobs/" + job["id"]).json()["position"], position)
            self.assertEqual(self.jobs.submit(self.pdf)["position"], 2)
            response = client.get("/health")
            self.assertEqual(response.headers["Cache-Control"], "no-store")
            data = response.json()
            self.assertEqual(data["queue"], {"preparing":0, "queued":2, "running":1})
            self.assertFalse(data["idle"])
            self.assertEqual(data["build"], service_build())
            for secret in (self.pdf.name, current["id"], str(self.root), "bad paper"):
                self.assertNotIn(secret, response.text)
            self.assertEqual(client.post("/stop").status_code, 409)
        finally:
            release.set()
        self.assertTrue(self.jobs.wait(5))
        self.assertTrue(client.get("/health").json()["idle"])
        self.assertEqual(self.parse.call_count, 4)
        self.assertNotIn("position", self.jobs.lookup(retry["id"]))

    def test_stop_protects_preparation_and_refuses_late_submissions(self):
        client = self.service()
        entered, finish = threading.Event(), threading.Event()

        def block(path, tier, priority="normal"):
            entered.set()
            self.assertTrue(finish.wait(10))
            raise ValueError("synthetic failure")

        with patch.object(self.jobs, "submit", side_effect=block), ThreadPoolExecutor(1) as pool:
            request = pool.submit(client.post, "/jobs", json={"path": str(self.pdf)})
            try:
                self.assertTrue(entered.wait(5))
                data = client.get("/health").json()
                self.assertEqual(data["queue"], {"preparing":1, "running":0, "queued":0})
                self.assertFalse(data["idle"])
                self.assertEqual(client.post("/stop").status_code, 409)
            finally:
                finish.set()
            self.assertEqual(request.result(5).status_code, 400)
        self.assertTrue(client.get("/health").json()["idle"])
        self.assertEqual(client.post("/stop").status_code, 200)
        self.assertTrue(client.app.state.server.should_exit)
        self.assertEqual(client.get("/health").json()["status"], "stopping")
        self.assertEqual(client.post("/jobs", json={"path": str(self.pdf)}).status_code, 503)
        self.assertEqual(client.post("/agentero/tasks", files={"files":("a.pdf",b"%PDF-")}).status_code, 503)
        self.parse.assert_not_called()

    def test_status_handles_old_and_changed_code(self):
        data = self.service().get("/health").json()
        self.assertIn("与项目一致", "".join(describe(data)))
        with patch("status.service_build", return_value="changed"):
            self.assertIn("与项目不同", "".join(describe(data)))
        legacy = {k:data[k] for k in ("status", "gpu", "engine")}
        self.assertIn("无法确认", "".join(describe(legacy)))

    def test_cache_hit_needs_no_temp_file_and_keeps_metrics(self):
        first = self.finish(self.pdf)
        with patch("engine.tempfile.TemporaryDirectory", side_effect=AssertionError("unexpected write")):
            for cached in (self.jobs.submit(self.pdf), self.jobs.submit_pdf(io.BytesIO(self.pdf.read_bytes()))):
                self.assertTrue(cached["cached"])
                self.assertEqual(cached["pages"], first["pages"])
                self.assertEqual(cached["seconds"], first["seconds"])
                self.assertNotIn("speed", cached)

    @patch("engine.BUFFER_BYTES", 2)
    def test_changed_stream_is_not_queued(self):
        class Replaced(io.BytesIO):
            def seek(self, offset, whence=0):
                if whence == 0 and self.tell() and getattr(self, "read_once", False):
                    super().seek(0)
                    self.write(b"%PDF-other")
                return super().seek(offset, whence)

            def read(self, size=-1):
                self.read_once = True
                return super().read(size)

        with self.assertRaisesRegex(ValueError, "发生变化"):
            self.jobs.submit_pdf(Replaced(b"%PDF-input"))
        self.parse.assert_not_called()
        self.assertFalse(self.jobs.jobs)
        self.assertFalse(list(self.jobs.output.iterdir()))

    def test_failed_publication_restores_user_files(self):
        md = Path(self.finish(self.pdf)["markdown"])
        md.write_bytes(b"reviewer's notes")
        (md.parent / "structured_content.json").unlink()
        rename = Path.rename

        def blocked(path, target):
            if path.name.startswith("result-"):
                raise PermissionError("busy")
            return rename(path, target)

        with patch.object(Path, "rename", blocked), self.assertLogs(level="ERROR"):
            self.assertEqual(self.finish(self.pdf)["status"], "error")
        self.assertEqual(md.read_bytes(), b"reviewer's notes")

    def test_shared_job_and_persistent_cache(self):
        gate = threading.Event()

        def worker(source, dest, tier):
            gate.wait(5)
            self.assertEqual(source.read_bytes(), b"%PDF-sample")
            return self.worker(source, dest, tier)

        other = self.root / "copy.PDF"
        other.write_bytes(self.pdf.read_bytes())
        self.parse.side_effect = worker
        job = self.jobs.submit(self.pdf)
        self.pdf.unlink()
        self.assertEqual(job["id"], self.jobs.submit(other)["id"])
        gate.set()
        self.assertTrue(self.jobs.wait(5))
        self.assertEqual(self.jobs.lookup(job["id"])["status"], "done")
        self.jobs.jobs.clear()
        self.assertTrue(self.jobs.submit(other)["cached"])
        self.parse.assert_called_once()
        self.assertFalse(list(self.jobs.output.glob(".pending-*")))

    def test_failures_are_retryable(self):
        self.parse.side_effect = [RuntimeError("bad input"), SystemExit("bad input")]
        with self.assertLogs(level="ERROR"):
            for _ in range(2):
                self.assertEqual(self.finish(self.pdf)["error"], "bad input")
        self.assertFalse(list(self.jobs.output.iterdir()))
        self.parse.side_effect = self.worker
        self.assertEqual(self.finish(self.pdf)["status"], "done")
        self.assertEqual(self.parse.call_count, 3)

    def test_truncated_cache_files_are_rebuilt_and_originals_backed_up(self):
        for name in ("paper.md", "middle_json.json", "structured_content.json"):
            with self.subTest(empty=name):
                self.pdf.write_bytes(b"%PDF-" + name.encode())
                result = Path(self.finish(self.pdf)["markdown"]).parent
                (result / "review.txt").write_bytes(b"private notes")
                (result / "paper.md").write_bytes(b"manual correction")
                (result / name).write_bytes(b"")
                state = self.finish(self.pdf)
                self.assertFalse(state["cached"])
                self.assertEqual(state["status"], "done")
                self.assertGreater((result / name).stat().st_size, 0)
                backup, = result.parent.glob(result.name + ".bak-*")
                self.assertEqual((backup / "review.txt").read_bytes(), b"private notes")
                if name != "paper.md":
                    self.assertEqual((backup / "paper.md").read_bytes(), b"manual correction")

    def test_manual_markdown_and_failed_recovery(self):
        md = Path(self.finish(self.pdf)["markdown"])
        md.write_bytes(b"manual correction")
        self.assertTrue(self.finish(self.pdf)["cached"])
        self.parse.assert_called_once()
        (md.parent / "middle_json.json").unlink()
        self.parse.side_effect = RuntimeError("repair failed")
        with self.assertLogs(level="ERROR"):
            self.assertEqual(self.finish(self.pdf)["status"], "error")
        self.assertEqual(md.read_bytes(), b"manual correction")
        self.assertEqual(list(md.parent.parent.iterdir()), [md.parent])

    def test_cache_read_error_does_not_leave_a_phantom_job(self):
        md = Path(self.finish(self.pdf)["markdown"])
        is_file = Path.is_file

        def interrupted(path):
            if path == md:
                raise PermissionError("busy")
            return is_file(path)

        with patch.object(Path, "is_file", interrupted), self.assertRaises(PermissionError):
            self.jobs.submit(self.pdf)
        self.assertTrue(self.finish(self.pdf)["cached"])
        self.assertFalse(list(self.jobs.output.glob(".pending-*")))

    def test_cache_separates_tiers_formats_and_changed_content(self):
        caj = self.pdf.with_suffix(".CAJ")
        caj.write_bytes(self.pdf.read_bytes())
        states = [self.finish(self.pdf), self.finish(self.pdf, "standard"), self.finish(caj)]
        self.pdf.write_bytes(b"%PDF-updated")
        states.append(self.finish(self.pdf))
        self.assertEqual(len({s["id"] for s in states}), 4)
        self.assertEqual(self.parse.call_count, 4)

    @patch("engine.MAX_BYTES", 16)
    def test_size_boundary(self):
        for size in [0, 1, 15, 16, 17]:
            with self.subTest(size=size):
                self.pdf.write_bytes(b"x" * size)
                if size in (0, 17):
                    with self.assertRaises(ValueError):
                        self.jobs.submit(self.pdf)
                else:
                    self.assertEqual(self.finish(self.pdf)["status"], "done")
        self.assertEqual(self.parse.call_count, 3)
        self.assertFalse(list(self.jobs.output.glob(".pending-*")))

    def test_auth_and_local_paths(self):
        app = create_app(self.jobs, "test", "cuda")
        with TestClient(app, base_url="http://127.0.0.1") as client:
            self.assertEqual(client.get("/health").status_code, 200)
            self.assertEqual(client.post("/jobs", json={"path": str(self.pdf)}).status_code, 401)
            self.assertEqual(client.get("/agentero/health").status_code, 401)
            self.assertEqual(client.post("/stop").status_code, 401)
            client.headers["Authorization"] = "Bearer wrong"
            self.assertEqual(client.post("/jobs", json={"path": str(self.pdf)}).status_code, 401)
            client.headers["Authorization"] = "Bearer test"
            invalid = self.pdf.with_suffix(".txt")
            invalid.write_bytes(self.pdf.read_bytes())
            folder = self.root / "folder.pdf"
            folder.mkdir()
            for bad in ["relative.pdf", str(folder), str(invalid), str(self.root / "missing.pdf"), r"\\remote\share\a.pdf"]:
                self.assertEqual(client.post("/jobs", json={"path": bad}).status_code, 400)
            for extra in ({"tier": "basic"}, {"overwrite": True}):
                self.assertEqual(client.post("/jobs", json={"path": str(self.pdf), **extra}).status_code, 422)
            self.assertEqual(client.get("/health", headers={"Host": "untrusted.invalid"}).status_code, 400)
            self.parse.assert_not_called()
            self.assertEqual(client.get("/jobs/unknown").status_code, 404)
            app.state.server = SimpleNamespace(should_exit=False)
            self.jobs.jobs["busy"] = {"status": "running"}
            self.assertEqual(client.post("/stop").status_code, 409)
            self.assertFalse(app.state.server.should_exit)
            self.jobs.jobs.clear()
            self.assertEqual(client.post("/stop").status_code, 200)
            self.assertTrue(app.state.server.should_exit)
