"""Exercise the scheduler thread, queue, cache and HTTP controls without loading a GPU."""

import io
import json
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from queue import Empty, Queue
from types import SimpleNamespace
from unittest.mock import patch

from fastapi.testclient import TestClient

from engine import Jobs
from server import create_app
from tests.local_jobs import FakeMonitor


class Telemetry(FakeMonitor):
    def __init__(self):
        self.external = 0
        self.dual = threading.Event()
        self.sampled = threading.Event()
        self.compute = 0
        self.probes = 0

    def external_compute_mib(self, pids=()):
        self.probes += 1
        self.excluded = set(pids)
        return self.compute

    def sample(self, pids=()):
        result = super().sample(pids)
        result["free_mib"] -= self.external
        if len(pids) == 2:
            self.dual.set()
        self.sampled.set()
        return result


class ControlledWorker:
    def __init__(self, slot, starts):
        self.pid = 20000 + slot
        self.starts = starts
        self.events = Queue()
        self.closed = threading.Event()
        self.close_gate = None

    def submit(self, key, source, output, tier):
        self.starts.put(SimpleNamespace(worker=self, key=key, source=source, output=output))

    def poll(self):
        try:
            return self.events.get_nowait()
        except Empty:
            return None

    def close(self, force=False):
        self.forced = force
        self.closed.set()
        if self.close_gate:
            self.close_gate.wait(5)


class SchedulerTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.config = self.root / "settings.json"
        self.offset = 0
        clock = SimpleNamespace(monotonic=lambda: time.monotonic() + self.offset)
        self.enterContext(patch("scheduler.time", clock))
        self.starts = Queue()
        self.monitor = Telemetry()
        self.jobs = Jobs(self.root / "out", config_path=self.config, monitor=self.monitor,
                         worker_factory=lambda slot: ControlledWorker(slot, self.starts),
                         prepare=lambda path: (path, 1, path.read_bytes().startswith(b"heavy")))
        self.addCleanup(self.jobs.shutdown)
        self.s = self.jobs.scheduler

    def submit(self, name, priority="normal"):
        path = self.root / (name + ".pdf")
        path.write_bytes(name.encode())
        return self.jobs.submit(path, priority=priority)["id"]

    def advance(self, seconds=0, external=0):
        with self.s.changed:
            self.offset += seconds
            self.monitor.external = external
            self.monitor.sampled.clear()
            self.s.next_sample = 0
            self.s.changed.notify_all()
        self.assertTrue(self.monitor.sampled.wait(5))

    def take(self, key):
        task = self.starts.get(timeout=5)
        self.assertEqual(task.key, key)
        self.assertEqual(self.jobs.lookup(key)["status"], "running")
        return task

    def complete(self, task, oom=False):
        if not oom:
            for name in ("paper.md", "middle_json.json", "structured_content.json"):
                (task.output / name).write_bytes(task.source.read_bytes())
        task.worker.events.put((task.key, 1, "CUDA out of memory" if oom else None, oom))
        with self.s.changed:
            self.s.changed.notify_all()

    def warm(self):
        task = self.take(self.submit("warm"))
        self.complete(task)
        self.assertTrue(self.jobs.wait(5))
        self.advance(5)
        return task.worker

    def queue_batch(self, names):
        self.s.control("pause", {})
        keys = [self.submit(name) for name in names]
        self.s.cpu.submit(lambda: None).result(5)
        # Windows' monotonic clock can assign several consecutive jobs the same tick.
        with self.s.changed:
            for key in keys:
                self.s.pending[key].created = self.s.pending[keys[0]].created
        self.s.control("resume", {})
        return keys

    def test_priority_and_aging(self):
        self.s.control("pause", {})
        old = self.jobs.submit_pdf(io.BytesIO(b"heavy-old"))["id"]
        bulk = self.submit("bulk", "batch")
        normal = self.submit("normal")
        direct = self.submit("direct", "interactive")
        self.s.cpu.submit(lambda: None).result(5)
        self.assertEqual([self.jobs.lookup(k)["position"] for k in (direct, normal, bulk, old)], [1, 2, 3, 4])
        with self.s.changed:
            self.s.pending[old].created -= 136
        self.assertEqual(self.jobs.lookup(old)["position"], 1)
        self.s.control("resume", {})
        for key in (old, direct, normal, bulk):
            self.complete(self.take(key))
        self.assertTrue(self.jobs.wait(5))

    def test_estimates_prioritize_short_work_and_update_pending(self):
        self.warm()
        self.s.prepare = lambda path: (path, 20 if path.read_bytes() == b"long" else 1, False, {"kind": "普通"})
        long, short = self.queue_batch(["long", "short"])
        task = self.take(short)
        before = self.jobs.lookup(long)
        self.assertEqual(before["pages"], 20)
        self.assertEqual(before["document_type"], "普通")
        self.assertGreater(before["estimate_seconds"], self.jobs.lookup(short)["estimate_seconds"])
        self.advance(2)
        self.complete(task)
        task = self.take(long)
        self.assertGreater(self.jobs.lookup(long)["estimate_seconds"], before["estimate_seconds"])
        with self.s.changed:
            status = self.s.status()
        self.assertEqual(status["completed"], 2)
        self.assertGreater(status["remaining_seconds"], 0)
        self.complete(task)
        self.assertTrue(self.jobs.wait(5))

    def test_duplicate_promotes_without_second_job_or_demotion(self):
        self.s.control("pause", {})
        normal = self.submit("normal")
        shared = self.jobs.submit_pdf(io.BytesIO(b"shared"))["id"]
        self.assertEqual(self.jobs.lookup(shared)["position"], 2)
        self.assertEqual(self.submit("shared", "interactive"), shared)
        self.assertEqual(self.submit("shared", "batch"), shared)
        self.assertEqual(self.jobs.lookup(shared)["position"], 1)
        # Only prepared jobs compete for a slot. Compare priority after both are ready.
        with self.s.changed:
            self.assertTrue(self.s.changed.wait_for(
                lambda: all(self.s.pending[key].pages for key in (shared, normal)), 5))
        self.s.control("resume", {})
        for key in (shared, normal):
            self.complete(self.take(key))
        self.assertTrue(self.jobs.wait(5))
        self.assertTrue(self.starts.empty())

    def test_unverified_serial_and_verified_shared(self):
        primary = self.warm()
        first, second = self.queue_batch(["one", "two"])
        a = self.take(first)
        self.advance()
        self.assertEqual(self.jobs.lookup(second)["status"], "queued")
        with self.s.changed:
            self.s.profile = {"shared": True}
            self.s.changed.notify_all()
        b = self.take(second)
        self.assertIs(a.worker, primary)
        self.assertIs(b.worker, primary)
        self.complete(b)
        self.complete(a)
        self.assertTrue(self.jobs.wait(5))
        for name, key in (("one", first), ("two", second)):
            self.assertEqual(Path(self.jobs.lookup(key)["markdown"]).read_text(), name)

    def test_heavy_runs_alone_even_with_verified_profile(self):
        self.s.profile = {"shared": True, "dual": True}
        self.warm()
        self.s.control("pause", {})
        heavy = self.submit("heavy", "interactive")
        keys = [self.submit(str(i)) for i in range(3)]
        self.s.cpu.submit(lambda: None).result(5)
        self.s.control("resume", {})
        task = self.take(heavy)
        self.advance()
        self.assertTrue(all(self.jobs.lookup(k)["status"] == "queued" for k in keys))
        self.complete(task)
        for key in keys:
            self.complete(self.take(key))
        self.assertTrue(self.jobs.wait(5))

    def test_external_pressure_drains_second_only(self):
        self.s.profile = {"dual": True}
        primary = self.warm()
        keys = self.queue_batch(["one", "two", "three", "four"])
        a, b = self.take(keys[0]), self.take(keys[1])
        self.assertIsNot(a.worker, b.worker)
        self.assertTrue(self.monitor.dual.wait(5))
        self.advance(1, external=1500)
        self.complete(b)
        self.assertTrue(b.worker.closed.wait(5))
        self.assertFalse(b.worker.forced)
        self.assertFalse(primary.closed.is_set())
        self.complete(a)
        for key in keys[2:]:
            task = self.take(key)
            self.assertIs(task.worker, primary)
            self.complete(task)
        self.assertTrue(self.jobs.wait(5))

    def test_pressure_retires_idle_primary_when_second_is_busy(self):
        self.s.profile = {"dual": True}
        self.warm()
        keys = self.queue_batch(["one", "two", "three", "four"])
        a, b = self.take(keys[0]), self.take(keys[1])
        self.assertTrue(self.monitor.dual.wait(5))
        self.advance(1, external=1500)
        self.complete(a)
        self.assertTrue(a.worker.closed.wait(5))
        self.assertFalse(a.worker.forced or b.worker.closed.is_set())
        self.complete(b)
        for key in keys[2:]:
            task = self.take(key)
            self.assertIs(task.worker, b.worker)
            self.complete(task)
        self.assertTrue(self.jobs.wait(5))

    def test_backlog_growth_does_not_combine_shared_and_dual(self):
        self.s.profile = {"shared": True, "dual": True}
        self.warm()
        initial = self.queue_batch(["one", "two"])
        first, second = map(self.take, initial)
        self.assertIs(first.worker, second.worker)
        extra = self.queue_batch(["three", "four"])
        self.advance()
        self.assertTrue(all(self.jobs.lookup(k)["status"] == "queued" for k in extra))
        self.complete(first)
        self.complete(second)
        for key in extra:
            self.complete(self.take(key))
        self.assertTrue(self.jobs.wait(5))

    def test_simultaneous_mixed_clients_share_one_job_per_document(self):
        self.s.profile = {"shared": True}
        self.warm()
        self.s.control("pause", {})
        papers = [self.root / f"simulated-{i}.pdf" for i in range(32)]
        for i, path in enumerate(papers):
            path.write_bytes(f"%PDF-{i}".encode())

        def submit(index):
            path = papers[index % len(papers)]
            if (index // len(papers)) % 2:
                job = self.jobs.submit_pdf(io.BytesIO(path.read_bytes()))
            else:
                job = self.jobs.submit(path, priority="interactive" if index % 2 else "batch")
            return job["id"]

        with ThreadPoolExecutor(16) as clients:
            ids = list(clients.map(submit, range(16 * len(papers))))
        self.s.cpu.submit(lambda: None).result(5)
        self.assertEqual(ids, ids[:32] * 16)
        self.assertEqual(len(set(ids)), 32)
        self.assertEqual(len(list(self.jobs.output.glob(".pending-*"))), 32)
        order = sorted(set(ids), key=lambda k: self.jobs.lookup(k)["position"])
        self.assertEqual(set(order[:16]), set(ids[1:32:2]))
        self.s.control("resume", {})
        for i in range(0, len(order), 2):
            first, second = map(self.take, order[i:i+2])
            self.assertIs(first.worker, second.worker)
            self.complete(second)
            self.complete(first)
        self.assertTrue(self.jobs.wait(5))
        self.assertTrue(self.starts.empty())
        self.assertFalse(list(self.jobs.output.glob(".pending-*")))
        for key, paper in zip(ids, papers):
            state = self.jobs.lookup(key)
            self.assertEqual(state["status"], "done")
            self.assertEqual(Path(state["markdown"]).read_bytes(), paper.read_bytes())

    def test_emergency_requeues_and_preserves_input(self):
        task = self.take(self.submit("urgent"))
        self.advance(external=20000)
        self.assertTrue(task.worker.closed.wait(5))
        self.assertTrue(task.worker.forced)
        with self.s.changed:
            self.assertTrue(self.s.changed.wait_for(lambda: task.key in self.s.pending, 5))
        self.assertEqual(self.jobs.lookup(task.key)["status"], "queued")
        self.advance(31)
        retry = self.take(task.key)
        self.assertIsNot(task.worker, retry.worker)
        self.assertNotEqual(task.output, retry.output)
        self.assertEqual(retry.source.read_bytes(), b"urgent")
        self.complete(retry)
        self.assertTrue(self.jobs.wait(5))

    def test_oom_serializes_retry_and_limits_repeated_failures(self):
        self.s.profile = {"dual": True, "shared": True}
        self.warm()
        keys = self.queue_batch(["one", "two", "three", "four"])
        a, b = self.take(keys[0]), self.take(keys[1])
        self.complete(b, oom=True)
        self.assertTrue(b.worker.closed.wait(5))
        self.assertTrue(b.worker.forced)
        self.complete(a)
        retry = self.take(b.key)
        self.assertIs(retry.worker, a.worker)
        self.assertGreater(self.s.serial_until, time.monotonic())
        with self.assertLogs(level="ERROR"):
            self.complete(retry, oom=True)
            for key in keys[2:]:
                self.complete(self.take(key))
            self.assertTrue(self.jobs.wait(5))
        self.assertEqual(self.jobs.lookup(b.key)["error"], "CUDA out of memory")
        self.assertEqual([self.jobs.lookup(k)["status"] for k in keys], ["done", "error", "done", "done"])

    def test_submission_during_release_survives_until_resume(self):
        task = self.take(self.submit("one"))
        gate = task.worker.close_gate = threading.Event()
        self.addCleanup(gate.set)
        self.s.control("release", {})
        self.assertTrue(task.worker.closed.wait(5))
        new = self.submit("two")
        with self.s.changed:
            self.s.pending[new].created = self.s.slots[0].active[task.key].created
        with self.assertRaises(ValueError):
            self.s.control("resume", {})
        gate.set()
        with self.s.changed:
            self.assertTrue(self.s.changed.wait_for(lambda: not self.s.releasing, 5))
        self.assertTrue(self.s.paused)
        self.assertTrue(all(self.jobs.lookup(k)["status"] == "queued" for k in (task.key, new)))
        self.s.control("resume", {})
        for key in (task.key, new):
            self.complete(self.take(key))
        self.assertTrue(self.jobs.wait(5))

    def test_idle_unload_and_cache_does_not_reload(self):
        primary = self.warm()
        self.advance(301)
        self.assertTrue(primary.closed.wait(5))
        self.assertFalse(primary.forced)
        self.assertTrue(self.jobs.submit(self.root / "warm.pdf")["cached"])
        self.assertTrue(self.starts.empty())

    def test_pin_cancel_and_discard_after_emergency(self):
        self.s.control("pause", {})
        direct = self.submit("direct", "interactive")
        pinned = self.submit("heavy-pin", "batch")
        self.s.cpu.submit(lambda: None).result(5)
        self.assertEqual(self.jobs.promote(pinned)["position"], 1)
        self.assertTrue(self.jobs.cancel(direct)["cancelled"])
        self.s.control("resume", {})
        task = self.take(pinned)
        self.assertTrue(self.jobs.cancel(pinned)["cancel_requested"])
        self.advance(external=20000)
        self.assertTrue(task.worker.closed.wait(5))
        self.assertTrue(self.jobs.wait(5))
        self.assertTrue(self.jobs.lookup(pinned)["cancelled"])
        self.assertFalse((self.jobs.output / pinned).exists())
        self.assertNotIn(pinned, self.s.pending)

    def test_low_idle_limit_and_simulation_release(self):
        self.s.control("configure", {"strategy": "low"})
        first = self.warm()
        self.advance(26)
        self.assertTrue(first.closed.wait(5))
        self.s.control("configure", {"strategy": "simulation"})
        next_task = self.take(self.submit("simulation"))
        self.complete(next_task)
        self.assertTrue(next_task.worker.closed.wait(5))
        self.assertFalse(next_task.worker.forced)

    def test_prewarm_runs_a_synthetic_page_in_the_same_worker(self):
        self.s.control("prewarm", {})
        warmup = self.starts.get(timeout=5)
        self.assertIsNone(warmup.key)
        self.assertTrue(warmup.source.read_bytes().startswith(b"%PDF"))
        self.assertEqual(self.s.prewarm, "running")
        self.assertFalse(self.jobs.jobs)
        self.complete(warmup)
        with self.s.changed:
            self.assertTrue(self.s.changed.wait_for(lambda: self.s.prewarm == "ready", 5))
        self.assertFalse(warmup.source.exists())
        self.assertEqual(self.s.completed, 0)
        task = self.take(self.submit("hot"))
        self.assertIs(task.worker, warmup.worker)
        self.complete(task)
        self.assertTrue(self.jobs.wait(5))
        state = self.jobs.lookup(task.key)
        self.assertFalse(state["cold"])
        self.assertGreaterEqual(state["wait_seconds"], 0)
        self.assertEqual(self.s.completed, 1)
        self.assertEqual(self.s.status()["memory"]["peak_worker_mib"], 10000)

    def test_prewarm_release_and_cancel_never_enqueue_a_document(self):
        self.s.control("prewarm", {})
        warmup = self.starts.get(timeout=5)
        self.s.control("release", {})
        self.assertTrue(warmup.worker.closed.wait(5))
        with self.s.changed:
            self.assertTrue(self.s.changed.wait_for(lambda: not self.s.releasing, 5))
        self.assertTrue(warmup.worker.forced)
        self.assertEqual(self.s.prewarm, "cancelled")
        self.assertFalse(warmup.source.exists())
        self.assertFalse(self.jobs.jobs or self.s.pending)
        with self.assertRaises(ValueError):
            self.s.control("prewarm", {})
        self.s.control("resume", {})
        self.advance(1, external=19000)
        self.s.control("prewarm", {})
        self.advance(1, external=19000)
        self.assertEqual(self.s.prewarm, "queued")
        self.s.control("release", {})
        self.assertEqual(self.s.prewarm, "cancelled")
        self.assertTrue(self.starts.empty())

    def test_failed_prewarm_leaves_queue_usable(self):
        with self.assertLogs(level="ERROR"), patch("scheduler.tempfile.TemporaryDirectory", side_effect=OSError):
            self.s.control("prewarm", {})
            with self.s.changed:
                self.assertTrue(self.s.changed.wait_for(lambda: self.s.prewarm == "failed", 5))
        self.s.control("prewarm", {})
        warmup = self.starts.get(timeout=5)
        warmup.worker.events.put((None, 0, "model unavailable", True))
        with self.s.changed:
            self.s.changed.notify_all()
            self.assertTrue(self.s.changed.wait_for(lambda: self.s.prewarm == "failed", 5))
        self.assertFalse(self.s.paused or self.s.slots)
        self.assertEqual(self.s.failed, 0)
        self.complete(self.take(self.submit("after-failure")))
        self.assertTrue(self.jobs.wait(5))

    def test_impossible_compute_counters_are_unavailable(self):
        self.s.control("configure", {"simulation_link": True})
        for amount in (-1, 74000, None):
            self.monitor.compute = amount
            self.advance(1)
            with self.s.changed:
                self.assertIsNone(self.s.memory["compute_mib"])
                self.assertFalse(self.s.policy.simulation_active)

    def test_other_model_blocks_then_requeues_and_respects_pause(self):
        self.assertEqual(self.monitor.probes, 0)
        self.s.control("configure", {"simulation_link":True})
        first, later = self.queue_batch(["first", "later"])
        task = self.take(first)
        self.assertTrue(self.s.status()['external_compute'])
        self.monitor.compute = 2048
        self.advance(1, external=2048)
        with self.s.changed:
            self.assertEqual(self.monitor.excluded, {task.worker.pid})
        self.assertFalse(task.worker.closed.is_set())
        self.advance(3, external=2048)
        self.assertTrue(task.worker.closed.wait(5))
        self.s.control("pause", {})
        self.monitor.compute = 0
        self.advance(12)
        self.assertTrue(self.s.status()["simulation_active"])
        self.advance(31)
        with self.s.changed:
            self.assertTrue(self.s.paused)
            self.assertFalse(self.s.status()["simulation_active"])
        self.assertTrue(self.starts.empty())
        self.s.control("resume", {})
        for key in (first, later):
            self.complete(self.take(key))
        self.assertTrue(self.jobs.wait(5))
        self.assertTrue(self.jobs.lookup(first)["cold"])

    def test_adaptive_idle_never_extends_the_user_limit(self):
        self.s.control("configure", {"adaptive_idle":True})
        worker = self.warm()
        self.assertLess(self.s.status()["effective_idle_seconds"], self.s.settings["idle_seconds"])
        self.s.control("configure", {"idle_seconds":35})
        self.assertEqual(self.s.status()["effective_idle_seconds"], 35)
        self.advance(31)
        self.assertTrue(worker.closed.wait(5))

    def test_calibration_excludes_submissions_and_stop_then_cancels(self):
        client = self.enterContext(TestClient(create_app(self.jobs, "test", "fake"), base_url="http://localhost"))
        client.headers["Authorization"] = "Bearer test"
        entered = threading.Event()

        def benchmark(work, reserve, cancel):
            entered.set()
            cancel.wait(5)
            raise InterruptedError()

        with patch("benchmark_gpu.benchmark", benchmark):
            self.assertEqual(client.post("/control", json={"action": "calibrate"}).status_code, 200)
            self.assertTrue(entered.wait(5))
            self.assertFalse(client.get("/health").json()["idle"])
            self.assertEqual(client.post("/stop").status_code, 409)
            self.assertEqual(client.post("/jobs", json={"path": "fake.pdf"}).status_code, 409)
            self.assertEqual(client.post("/control", json={"action": "cancel_calibration"}).status_code, 200)
            self.s.cpu.submit(lambda: None).result(5)
            self.assertEqual(self.s.calibration, "cancelled")
        self.assertFalse(self.config.with_name("gpu-profile.json").exists())

    def test_calibration_requires_idle_and_retains_last_good_profile_on_failure(self):
        self.s.control("pause", {})
        key = self.submit("queued")
        with self.assertRaises(ValueError):
            self.s.control("calibrate", {})
        self.s.cpu.submit(lambda: None).result(5)
        self.jobs.cancel(key)
        profile = self.config.with_name("gpu-profile.json")
        profile.write_bytes(b"previous")
        self.s.profile = {"shared": True}
        with self.assertLogs(level="ERROR"), patch("benchmark_gpu.benchmark", side_effect=RuntimeError):
            self.s.control("calibrate", {})
            self.s.cpu.submit(lambda: None).result(5)
        self.assertEqual(self.s.calibration, "failed")
        self.assertEqual(self.s.profile, {"shared": True})
        self.assertEqual(profile.read_bytes(), b"previous")

    def test_secondary_expires_before_primary(self):
        self.s.profile = {"dual": True}
        primary = self.warm()
        keys = self.queue_batch(["one", "two", "three", "four"])
        first, second = self.take(keys[0]), self.take(keys[1])
        self.complete(first)
        self.complete(second)
        for key in keys[2:]:
            self.complete(self.take(key))
        self.assertTrue(self.jobs.wait(5))
        self.advance(31)
        self.assertTrue(second.worker.closed.wait(5))
        self.assertFalse(second.worker.forced)
        self.assertFalse(primary.closed.is_set())

    def test_control_auth_validation_and_persistence(self):
        client = self.enterContext(TestClient(create_app(self.jobs, "test", "fake"), base_url="http://localhost"))
        settings = {"idle_seconds": 45, "secondary_idle_seconds": 10, "max_workers": 1, "reserve_mib": 6144,
                    "service_idle_seconds": 0, "strategy": "balanced", "simulation_link": False, "adaptive_idle": False}
        data = {"action": "configure", **settings}
        for action in ("pause", "release", "resume", "configure"):
            self.assertEqual(client.post("/control", json={"action":action}).status_code, 401)
        self.assertFalse(self.config.exists())
        client.headers["Authorization"] = "Bearer test"
        response = client.post("/control", json=data)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(json.loads(self.config.read_bytes()), settings)
        for invalid in ({"action":"configure"}, {"action":"pause", "max_workers":1},
                        {**data, "max_workers":3}, {**data, "idle_seconds":0}):
            self.assertEqual(client.post("/control", json=invalid).status_code, 400)
        self.assertEqual(client.post("/control", json={**data,"idle_seconds":True}).status_code, 422)
        self.assertEqual(json.loads(self.config.read_bytes()), settings)
        for action in ("pause", "resume"):
            status = client.post("/control", json={"action":action}).json()["scheduler"]
            self.assertEqual(status["paused"], action == "pause")
