"""Local PDF admission, priority scheduling and GPU process lifetime."""
import json
import logging
import os
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from itertools import count
from pathlib import Path
from typing import TYPE_CHECKING

from doc_cost import CostModel, prepare_document

if TYPE_CHECKING:
    from gpu_worker import Worker

PRIORITY = {"interactive": 0, "normal": 1, "batch": 2, "agentero": 3}
_arrivals = count()


@dataclass
class Document:
    state: dict
    temp: tempfile.TemporaryDirectory
    source: Path
    dest: Path
    tier: str
    priority: str
    created: float = field(default_factory=time.monotonic)
    sequence: int = field(default_factory=_arrivals.__next__, init=False)
    pages: int = 0
    heavy: bool = False
    features: dict = field(default_factory=dict)
    estimate: float = 0
    attempts: int = 0
    failures: int = 0
    started: float = 0

    @property
    def key(self):
        return self.state["id"]

    @property
    def result(self):
        return self.source.parent / f"result-{self.attempts}"

    def promote(self, priority):
        if PRIORITY[priority] < PRIORITY[self.priority]:
            self.priority = priority

    def rank(self, now):
        priority = PRIORITY[self.priority]
        waited = now - self.created
        # A long-waiting document eventually outranks all new arrivals, including short ones.
        cost = (int(self.heavy), int(self.estimate // 5)) if waited < 135 else (0, 0)
        return max(0, priority - int(waited // 45)), cost, self.created, self.sequence

    def update_estimate(self, model):
        self.estimate = model.estimate_duration(self.pages, self.tier, self.features)
        self.state["estimate_seconds"] = self.estimate


@dataclass
class Slot:
    worker: "Worker"
    number: int
    active: dict = field(default_factory=dict)
    last_used: float = field(default_factory=time.monotonic)
    warm: bool = False
    closing: bool = False


DEFAULTS = dict(idle_seconds=300, secondary_idle_seconds=30, reserve_mib=5120, max_workers=2,
                service_idle_seconds=0)


class Scheduler:
    def __init__(self, jobs, *, config_path=None, worker_factory=None, monitor=None,
                 prepare=prepare_document, profile=None):
        self.jobs = jobs
        self.changed = threading.Condition(jobs.lock)
        self.prepare = prepare
        self.completed = self.failed = 0
        self.settings = DEFAULTS.copy()
        self.config_path = config_path
        if config_path and config_path.is_file():
            self.settings.update(self._validated(json.loads(config_path.read_text(encoding="utf-8"))))
        self.cpu = ThreadPoolExecutor(max_workers=1, thread_name_prefix="pdf-prep")
        self.pending = {}
        self.slots = []
        self.paused = self.releasing = self.exiting = False
        self.reason = ""
        self.next_sample = self.serial_until = 0
        self.cloud_only = config_path is not None and config_path.with_name("cloud-only").is_file()
        self.profile = {}
        if self.cloud_only:
            self.name = "Cloud only"
            self.thread = self.monitor = None
            self.memory = dict(total_mib=None, free_mib=None, utilization=None, worker_mib=None)
            return

        from gpu_policy import Monitor, Policy
        from gpu_worker import Worker, read_profile

        self.monitor = monitor or Monitor()
        self.name = self.monitor.name
        self.memory = self.monitor.sample()
        self.worker_factory = worker_factory or Worker
        self.policy = Policy()
        self.costs = CostModel()
        self.profile = profile or {}
        if profile is None and config_path:
            calibrated = config_path.with_name("gpu-profile.json")
            if calibrated.is_file():
                self.profile = read_profile(calibrated, self.name)
        self.thread = threading.Thread(target=self._loop, name="gpu-scheduler", daemon=True)
        self.thread.start()

    @staticmethod
    def _validated(settings):
        bounds = {"idle_seconds":(30, 3600), "secondary_idle_seconds":(5, 300), "service_idle_seconds":(300, 86400),
                  "reserve_mib":(4096, 16384), "max_workers":(1, 2)}
        for name, value in settings.items():
            if name == "service_idle_seconds" and type(value) is int and value == 0:
                continue
            if name not in bounds or type(value) is not int or not bounds[name][0] <= value <= bounds[name][1]:
                raise ValueError("调度设置无效。")
        return settings

    def control(self, action, options):
        if self.cloud_only and (action != "configure" or set(options) != {"service_idle_seconds"}):
            raise ValueError("轻量版不支持 GPU 调度。")
        with self.changed:
            if action == "configure":
                updated = {**self.settings, **self._validated(options)}
                if self.config_path:
                    self.config_path.parent.mkdir(parents=True, exist_ok=True)
                    tmp = self.config_path.with_suffix(".pending")
                    tmp.write_text(json.dumps(updated), encoding="utf-8")
                    tmp.replace(self.config_path)
                self.settings = updated
            elif action == "pause":
                self.paused = True
            elif action == "release":
                self.paused = True
                self.releasing = bool(self.slots)
            elif action == "resume":
                if self.releasing:
                    raise ValueError("显存正在释放，请等工作进程退出。")
                self.paused = False
            else:
                raise ValueError("未知控制指令。")
            self.next_sample = 0
            self.changed.notify_all()

    def _remaining(self):
        active = [doc for slot in self.slots for doc in slot.active.values()]
        if not active and not self.pending:
            return 0
        if (self.paused or self.releasing or not self.slots or any(not s.warm for s in self.slots)
                or any(not doc.pages for doc in self.pending.values())):
            return None
        now = time.monotonic()
        remaining = [doc.estimate - (now - doc.started) for doc in active]
        if any(t <= 0 for t in remaining):
            return None
        remaining.extend(doc.estimate for doc in self.pending.values() if not doc.heavy)
        serial = sum(doc.estimate for doc in self.pending.values() if doc.heavy)
        lanes = max(1, len(active))
        return round(serial + max(max(remaining, default=0), sum(remaining) / lanes), 1)

    def status(self):
        workers = []
        for slot in self.slots:
            state = ("释放中" if slot.closing or self.releasing else "加载中" if not slot.warm
                     else "识别中" if slot.active else "空闲")
            workers.append(dict(slot=slot.number, state=state, active=len(slot.active)))
        mode = ("释放中" if self.releasing or any(s.closing for s in self.slots)
                else "暂停" if self.paused else "等待资源" if not workers and self.pending
                else "休眠" if not workers else "双实例" if len(workers) > 1
                else "共享并发" if workers[0]["active"] > 1 else "单实例")
        return dict(server_version="1.11.0", mode="轻量云端" if self.cloud_only else mode,
                    paused=self.paused, reason=self.reason, workers=workers,
                    completed=self.completed, failed=self.failed, remaining_seconds=self._remaining(),
                    memory=self.memory, verified_modes=list(self.profile), **self.settings)

    def order(self):
        now = time.monotonic()
        return sorted(self.pending.values(), key=lambda doc: doc.rank(now))

    def enqueue(self, doc):
        self.cpu.submit(self._prepare, doc)
        self.pending[doc.key] = doc
        self.next_sample = 0
        self.changed.notify_all()

    def _prepare(self, doc):
        try:
            ready = self.prepare(doc.source)
        except Exception as exc:
            with self.changed:
                self.pending.pop(doc.key, None)
                self._failed(doc, str(exc))
                self.changed.notify_all()
            return
        with self.changed:
            doc.source, doc.pages, doc.heavy, *details = ready
            doc.features = details[0] if details else {}
            doc.update_estimate(self.costs)
            doc.state.update(pages=doc.pages, document_type=doc.features.get("kind", "普通"),
                             cost_basis=doc.features.get("basis", ""))
            self.changed.notify_all()

    def _failed(self, doc, error):
        self.failed += 1
        logging.error("MinerU task failed: %s", error)
        doc.state.update(status="error", error=error or "识别失败")
        doc.temp.cleanup()

    def _finish(self, slot, doc, pages, error):
        slot.last_used = time.monotonic()
        if error:
            self._failed(doc, error)
            return
        cold = not slot.warm
        slot.warm = True
        try:
            self.jobs.publish(doc.result, doc.dest)
        except OSError as exc:
            self._failed(doc, str(exc))
            return
        elapsed = slot.last_used - doc.started
        self.completed += 1
        if self.costs.observe(pages, doc.tier, doc.features, elapsed, cold=cold, retry=doc.attempts > 1):
            for pending in self.pending.values():
                if pending.pages and pending.tier == doc.tier:
                    pending.update_estimate(self.costs)
        doc.state.update(status="done", markdown=str(doc.dest / "paper.md"), pages=pages,
                         seconds=round(elapsed, 2))
        doc.temp.cleanup()

    def _retire(self, slot, *, failure=None, force=False):
        slot.closing = True
        self.changed.release()
        try:
            slot.worker.close(force or bool(slot.active))
        finally:
            self.changed.acquire()
        self.slots.remove(slot)
        for number, remaining in enumerate(self.slots, 1):
            remaining.number = number
        self.next_sample = 0
        if failure:
            self.serial_until = time.monotonic() + 120
        for doc in slot.active.values():
            if failure:
                doc.failures += 1
            if doc.failures > 1:
                self._failed(doc, failure)
            else:
                doc.state.update(status="queued")
                self.pending[doc.key] = doc
        self.changed.notify_all()

    def _collect(self):
        for slot in list(self.slots):
            try:
                while (event := slot.worker.poll()) is not None:
                    key, pages, error, fatal = event
                    if fatal:
                        self._retire(slot, failure=error, force=True)
                        break
                    self._finish(slot, slot.active.pop(key), pages, error)
                    self.changed.notify_all()
            except (EOFError, OSError):
                if slot in self.slots:
                    self._retire(slot, failure="GPU 工作进程意外退出", force=True)

    def _start(self, slot, doc):
        doc.attempts += 1
        doc.started = time.monotonic()
        self.pending.pop(doc.key)
        slot.active[doc.key] = doc
        doc.state.update(status="running")
        try:
            doc.result.mkdir()
            slot.worker.submit(doc.key, doc.source, doc.result, doc.tier)
        except (OSError, EOFError) as exc:
            self._retire(slot, failure=str(exc) or "提交到 GPU 失败", force=True)

    def _step(self):
        self._collect()
        if self.releasing:
            while self.slots:
                self._retire(self.slots[-1], force=True)
            self.releasing = False
            self.next_sample = 0
        now = time.monotonic()
        active = [doc for s in self.slots for doc in s.active.values()]
        ready = [doc for doc in self.order() if doc.pages]
        if now >= self.next_sample:
            self.memory = self.monitor.sample([s.worker.pid for s in self.slots])
            self.next_sample = now + (1 if self.slots or self.pending else 5)
        heavy = any(doc.heavy for doc in active) or bool(ready and ready[0].heavy)
        expansion = now >= self.serial_until and self.settings["max_workers"] > 1
        decision = self.policy.decide(
            self.memory, now=now, workers=len(self.slots), backlog=len(ready), active=len(active),
            heavy=heavy, reserve_mib=self.settings["reserve_mib"], max_workers=self.settings["max_workers"],
            shared_verified=expansion and self.profile.get("shared", False),
            dual_verified=expansion and self.profile.get("dual", False),
            primary_peak_mib=self.profile.get("primary_peak_mib", 10752),
            secondary_peak_mib=self.profile.get("secondary_peak_mib", 12288))
        self.reason = "队列已暂停" if self.paused else decision.reason
        if len(self.slots) > decision.limit:
            # Either instance can finish first. Reclaim an idle one before interrupting work.
            spare = next((s for s in reversed(self.slots) if not s.active), None)
            if spare or decision.emergency:
                self._retire(spare or self.slots[-1], force=decision.emergency)
                return
        for slot in reversed(self.slots):
            idle = not slot.active and (self.paused or (not self.pending and not self.jobs.preparing))
            ttl = self.settings["idle_seconds" if slot.number == 1 else "secondary_idle_seconds"]
            if idle and now - slot.last_used >= ttl:
                self._retire(slot)
                return
        if self.paused or not ready or not decision.limit or len(active) >= 2:
            return
        if active and (heavy or not all(s.warm for s in self.slots)):
            self.reason = self.reason or ("复杂文档独占" if heavy else "正在加载模型")
            return
        if len(self.slots) > decision.limit:
            return
        doc = ready[0]
        slot = next((s for s in self.slots if not s.active), None)
        if slot is None and len(self.slots) < decision.limit:
            try:
                slot = Slot(self.worker_factory(len(self.slots) + 1), len(self.slots) + 1)
            except Exception as exc:
                self.pending.pop(doc.key)
                self._failed(doc, str(exc))
                self.changed.notify_all()
                return
            self.slots.append(slot)
            self.next_sample = 0
        if slot is None and decision.shared and len(active) == 1 and not heavy:
            slot = self.slots[0]
        if slot:
            self._start(slot, doc)

    def _loop(self):
        with self.changed:
            try:
                while not self.exiting:
                    try:
                        self._step()
                    except Exception:
                        logging.exception("GPU 调度器异常")
                        self.reason = "调度异常，已暂停"
                        self.paused = True
                    self.changed.wait(0.1 if any(s.active for s in self.slots) else 1)
            finally:
                while self.slots:
                    self._retire(self.slots[-1], force=True)
                for doc in self.pending.values():
                    doc.temp.cleanup()
                self.monitor.close()

    def shutdown(self):
        self.cpu.shutdown(wait=True)
        with self.changed:
            self.exiting = True
            self.changed.notify_all()
        if self.thread:
            self.thread.join()
