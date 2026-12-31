"""Restart, user-initiated actions and cloud recovery with synthetic inputs only."""
import hashlib
import io
import json
import sqlite3
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from zipfile import ZipFile

import httpx

import cloud
from engine import Jobs
from job_store import JobStore
from tests.local_jobs import FakeMonitor, LocalWorker


class JournalTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.pdf = self.root / "合成 论文.pdf"
        self.pdf.write_bytes(b"%PDF-synthetic")
        self.parse = self.enterContext(patch("engine.recognize", side_effect=self.worker))
        self.enterContext(patch("cloud.KEY", self.root / "fake.dpapi"))
        self.enterContext(patch("cloud.get_token", return_value="mock-secret"))
        self.enterContext(patch("cloud.httpx", SimpleNamespace(
            Client=lambda **kw: httpx.Client(transport=httpx.MockTransport(self.handle), **kw),
            HTTPError=httpx.HTTPError)))
        self.calls = []

    def open(self):
        jobs = Jobs(self.root / "outputs", config_path=self.root / "scheduler.json",
                    monitor=FakeMonitor(), worker_factory=LocalWorker, prepare=lambda path:(path, 2, False))
        self.addCleanup(jobs.shutdown)
        return jobs

    @staticmethod
    def worker(source, dest, tier):
        (dest / "paper.md").write_bytes(source.read_bytes())
        for file in ("middle_json.json", "structured_content.json"):
            (dest / file).write_text("{}")
        return 2

    def test_resume_unchanged_paths_and_streams_but_reject_modified_input(self):
        jobs = self.open()
        jobs.scheduler.control("pause", {})
        first = jobs.submit(self.pdf)
        changed = self.root / "changed.pdf"
        changed.write_bytes(b"%PDF-1")
        other = jobs.submit(changed)
        stream = jobs.submit_pdf(io.BytesIO(b"%PDF-from stream"))
        jobs.shutdown()
        changed.write_bytes(b"%PDF-2")
        restored = self.open()
        self.assertTrue(restored.wait(5))
        self.assertEqual(restored.lookup(first["id"])["status"], "done")
        self.assertEqual(restored.lookup(stream["id"])["status"], "done")
        self.assertFalse(restored.store.snapshot(stream["id"]).exists())
        self.assertIn("变化", restored.lookup(other["id"])["error"])
        self.assertEqual(self.parse.call_count, 2)
        self.assertEqual(len(restored.history()), 3)
        restored.shutdown()
        self.assertEqual(len(self.open().history()), 3)
        self.assertEqual(self.parse.call_count, 2)

    def test_promote_cancel_retry_and_reprocess_preserve_edits(self):
        jobs = self.open()
        jobs.scheduler.control("pause", {})
        jobs.submit(self.pdf)
        source = self.root / "b.pdf"
        source.write_bytes(b"%PDF-second")
        key = jobs.submit(source,priority="batch")["id"]
        jobs.scheduler.cpu.submit(lambda: None).result(5)
        self.assertEqual(jobs.promote(key)["position"], 1)
        self.assertTrue(jobs.cancel(key)["cancelled"])
        self.assertEqual(jobs.retry(key)["status"], "queued")
        jobs.scheduler.control("resume", {})
        self.assertTrue(jobs.wait(5))
        item = jobs.lookup(key)
        self.assertEqual((item["path"], item["provider"], item["tier"]), (str(source), "local", "advanced"))
        self.assertTrue(item["can_force"])
        md = Path(item["markdown"])
        md.write_text("manual corrections")
        self.assertFalse(jobs.retry(key, force=True)["cached"])
        self.assertTrue(jobs.wait(5))
        backup, = jobs.output.glob(key + ".bak-*")
        self.assertEqual((backup/"paper.md").read_text(), "manual corrections")
        self.assertEqual(md.read_bytes(), source.read_bytes())
        source.write_bytes(b"%PDF-replaced")
        with self.assertRaisesRegex(ValueError, "变化"):
            jobs.retry(key, force=True)
        self.assertEqual(md.read_bytes(), b"%PDF-second")

    def test_running_cancel_cannot_publish(self):
        jobs = self.open()
        ready, release = threading.Event(), threading.Event()
        def wait(*args):
            ready.set()
            self.assertTrue(release.wait(5))
            return self.worker(*args)
        self.parse.side_effect = wait
        key = jobs.submit(self.pdf)["id"]
        try:
            self.assertTrue(ready.wait(5))
            self.assertTrue(jobs.cancel(key)["cancel_requested"])
        finally:
            release.set()
        self.assertTrue(jobs.wait(5))
        self.assertTrue(jobs.lookup(key)["cancelled"])
        self.assertFalse((jobs.output / key).exists())

    def handle(self, request):
        self.calls.append(request.method)
        if request.method == "POST":
            self.data_id = json.loads(request.content)["files"][0]["data_id"]
            return httpx.Response(200,json={"code":0,"data":{"batch_id":"fixture",
                "file_urls":["https://cdn-mineru.openxlab.org.cn/post?private=1"]}})
        if request.method == "PUT":
            raise httpx.ReadTimeout("unknown upload outcome")
        if request.url.host == "mineru.net":
            self.assertEqual(request.url.path, "/api/v4/extract-results/batch/fixture")
            data = {"extract_result":[{"state":"done","data_id":self.data_id,
                    "full_zip_url":"https://cdn-mineru.openxlab.org.cn/result"}]}
            return httpx.Response(200,json={"code":0,"data":data})
        buf = io.BytesIO()
        with ZipFile(buf,"w") as z:
            z.writestr("full.md","synthetic")
        return httpx.Response(200,content=buf.getvalue())

    def test_upload_timeout_retry_only_polls_and_receipt_survives_restart(self):
        cloud.KEY.touch()
        jobs = self.open()
        key = jobs.submit(self.pdf, provider="cloud")["id"]
        self.assertTrue(jobs.wait(5))
        self.assertTrue(jobs.lookup(key)["poll_only"])
        self.assertNotIn(self.data_id, json.dumps(jobs.history()))
        self.assertTrue(jobs.submit(self.pdf, provider="cloud")["poll_only"])
        self.assertEqual(self.calls, ["POST","PUT"])
        pending = jobs.store.load()[key]
        self.assertEqual(pending["_receipt"], {"batch_id":"fixture","data_id":self.data_id})
        self.assertNotIn("mock-secret",json.dumps(pending))
        self.assertNotIn("private=1",json.dumps(pending))
        for invalid in ({}, {"approved_path":str(self.pdf)}, {"approved_path":"other","poll_only":True}):
            with self.assertRaisesRegex(ValueError, "核对"):
                jobs.retry(key, **invalid)
        jobs.retry(key, approved_path=str(self.pdf), poll_only=True)
        self.assertTrue(jobs.wait(5))
        self.assertEqual(jobs.lookup(key)["status"], "done")
        self.assertEqual(self.calls, ["POST","PUT","GET","GET"])
        with self.assertRaisesRegex(ValueError, "核对"):
            jobs.retry(key, force=True, approved_path=str(self.pdf), poll_only=True)
        with self.assertRaisesRegex(ValueError, "核对"):
            jobs.retry(key, force=True)
        jobs.store.save(dict(pending,status="running"))
        jobs.shutdown()
        self.pdf.unlink()
        restored = self.open()
        self.assertTrue(restored.wait(5))
        self.assertEqual(restored.lookup(key)["status"], "done")
        self.assertEqual(self.calls, ["POST","PUT","GET","GET","GET","GET"])

    def test_missing_cloud_receipt_blocks_resubmission(self):
        key = "advanced-pdf-"+hashlib.sha256(self.pdf.read_bytes()).hexdigest()
        journal = JobStore(self.root / "outputs")
        journal.save(dict(id=key,status="running",provider="cloud",path=str(self.pdf),tier="advanced",priority="normal"))
        journal.db.close()
        jobs = self.open()
        self.assertTrue(jobs.lookup(key)["review_required"])
        self.assertFalse(jobs.lookup(key)["can_retry"])
        self.assertEqual(jobs.submit(self.pdf,provider="cloud")["status"], "error")
        for force in (False,True):
            with self.assertRaisesRegex(ValueError, "官网"):
                jobs.retry(key,force=force)
        self.assertFalse(self.calls)

    def test_journal_failure_blocks_submission(self):
        jobs = self.open()
        cloud.KEY.touch()
        with patch.object(jobs.store, "save", side_effect=sqlite3.OperationalError):
            with self.assertRaisesRegex(OSError, "任务记录"):
                jobs.submit(self.pdf, provider="cloud")
        self.assertFalse(jobs.history() or self.calls)

    def test_damaged_record_does_not_block_healthy_recovery_or_allow_resubmission(self):
        jobs = self.open()
        jobs.scheduler.control("pause", {})
        healthy = jobs.submit(self.pdf)["id"]
        affected = self.root / "other.pdf"
        affected.write_bytes(b"%PDF-uncertain")
        key = jobs.submit(affected)["id"]
        jobs.shutdown()

        store = JobStore(self.root/"outputs")
        broken = '{"unreadable":"private-marker"'
        with store.db:
            store.db.execute("UPDATE jobs SET state=? WHERE id=?", (broken, key))
        store.db.close()
        cloud.KEY.touch()
        with self.assertLogs(level="WARNING") as warnings:
            restored = self.open()
        self.assertNotIn("private-marker", str(warnings.output))
        self.assertNotIn(key, str(warnings.output))
        self.assertTrue(restored.wait(5))
        self.assertEqual(restored.lookup(healthy)["status"], "done")
        self.assertEqual([row["id"] for row in restored.history()], [healthy])
        for provider in ("local", "cloud"):
            with self.assertRaisesRegex(ValueError, "损坏"):
                restored.submit(affected, provider=provider)
        self.assertEqual(self.parse.call_count, 1)
        self.assertFalse(self.calls)
        self.assertEqual(restored.store.db.execute("SELECT state FROM jobs WHERE id=?", (key,)).fetchone(), (broken,))

    def test_invalid_fields_and_encoding_are_isolated_per_row(self):
        store = JobStore(self.root/"outputs")
        valid = dict(id="advanced-pdf-"+"a"*64, tier="advanced", path=str(self.pdf),
                     provider="local", priority="interactive", status="done")
        store.save(valid)
        bad = [None, [], dict(valid, path=None), dict(valid, updated_at="yesterday"),
               dict(valid, seconds="bad", pages=1), dict(valid, force="false"),
               dict(valid, provider="cloud", status="running", _receipt={"batch_id":"?"}),
               dict(valid, status="queued", path={}), dict(valid, seconds=float("nan"))]
        with store.db:
            for i, item in enumerate(bad):
                key = f"advanced-pdf-{i:064x}"
                if isinstance(item, dict):
                    item["id"] = key
                store.db.execute("INSERT INTO jobs VALUES (?,?)", (key, json.dumps(item)))
            store.db.execute("INSERT INTO jobs VALUES (?,CAST(x'FF' AS TEXT))", ("advanced-pdf-"+"e"*64,))
            store.db.execute("INSERT INTO jobs VALUES ('unexpected',?)", (json.dumps(valid),))
        store.db.close()
        with self.assertLogs(level="WARNING"):
            restored = self.open()
        self.assertEqual([item["id"] for item in restored.history()], [valid["id"]])
        self.assertEqual(restored.store.db.execute("SELECT count(*) FROM jobs").fetchone()[0], len(bad)+3)
        self.assertFalse(self.calls)
        self.parse.assert_not_called()

    def test_damaged_history_still_allows_read_only_cache_reuse(self):
        jobs = self.open()
        key = jobs.submit(self.pdf)["id"]
        self.assertTrue(jobs.wait(5))
        markdown = Path(jobs.lookup(key)["markdown"])
        markdown.write_text("manual revision")
        with jobs.store.db:
            jobs.store.db.execute("UPDATE jobs SET state='{}' WHERE id=?", (key,))
        jobs.shutdown()
        with self.assertLogs(level="WARNING"):
            restored = self.open()
        cached = restored.submit(self.pdf, provider="cloud")
        self.assertTrue(cached["cached"])
        self.assertFalse(cached["can_force"])
        self.assertEqual(markdown.read_text(), "manual revision")
        self.assertEqual(restored.store.db.execute("SELECT state FROM jobs WHERE id=?", (key,)).fetchone(), ("{}",))
        self.assertFalse(self.calls)
        self.assertEqual(self.parse.call_count, 1)
