"""Local PDF admission, priority scheduling and GPU process lifetime."""
import json
import logging
import os
import shutil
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
            self.state["priority"] = priority

    def rank(self, now):
        priority = PRIORITY[self.priority]
        waited = now - self.created
        # A long-waiting document eventually outranks all new arrivals, including short ones.
        cost = (int(self.heavy), int(self.estimate // 5)) if waited < 135 else (0, 0)
        rank = -1 if self.state.get("pinned") or waited >= 135 else max(0, priority - int(waited // 45))
        return rank, cost, self.created, self.sequence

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
    warming: tempfile.TemporaryDirectory | None = None


# Keep the original configuration and wire keys for existing clients and rollback.
DEFAULTS = dict(idle_seconds=300, secondary_idle_seconds=30, reserve_mib=5120, max_workers=2,
                service_idle_seconds=0, strategy="balanced", simulation_link=False, adaptive_idle=False)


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
        self.calibration = "idle"
        self.prewarm = "idle"
        self.last_completion = self.warm_window = None
        self.peak_worker_mib = self.min_free_mib = None
        self.cancel_calibration = threading.Event()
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
        from gpu_worker import Worker

        self.monitor = monitor or Monitor()
        self.name = self.monitor.name
        self.memory = self.monitor.sample()
        self.min_free_mib = self.memory.get("free_mib")
        self.worker_factory = worker_factory or Worker
        self.policy = Policy()
        self.costs = CostModel()
        self.profile = profile or {}
        if profile is None and config_path:
            calibrated = config_path.with_name("gpu-profile.json")
            if calibrated.is_file():
                from benchmark_gpu import verified_profile
                self.profile = verified_profile(calibrated, self.monitor)
        self.thread = threading.Thread(target=self._loop, name="gpu-scheduler", daemon=True)
        self.thread.start()

    @staticmethod
    def _validated(settings):
        bounds = {"idle_seconds":(30, 3600), "secondary_idle_seconds":(5, 300), "service_idle_seconds":(300, 86400),
                  "reserve_mib":(4096, 16384), "max_workers":(1, 2)}
        for name, value in settings.items():
            if name in ("adaptive_idle", "simulation_link") and type(value) is bool:
                continue
            if name == "strategy" and value in ("balanced", "fast", "low", "simulation"):
                continue
            if name == "service_idle_seconds" and type(value) is int and value == 0:
                continue
            if name not in bounds or type(value) is not int or not bounds[name][0] <= value <= bounds[name][1]:
                raise ValueError("调度设置无效。")
        return settings

    def control(self, action, options):
        if self.cloud_only and (action != "configure" or set(options) != {"service_idle_seconds"}):
            raise ValueError("轻量版不支持 GPU 调度。")
        with self.changed:
            if action == "cancel_calibration" or (action == "release" and self.calibration == "running"):
                self.cancel_calibration.set()
                if action == "release":
                    self.paused = True
            elif self.calibration == "running":
                raise ValueError("正在校准 GPU，请完成或取消校准后再操作。")
            elif action == "prewarm":
                if (self.jobs.stopping or self.paused or self.releasing or self.pending or self.jobs.preparing
                        or any(s.active or s.closing or s.warming for s in self.slots)):
                    raise ValueError("请在本地队列空闲且未暂停时预热。")
                if self.settings["strategy"] == "simulation":
                    raise ValueError("显存优先时不保留预热模型。")
                if self.slots and self.slots[0].warm:
                    self.slots[0].last_used = time.monotonic()
                    self.prewarm = "ready"
                else:
                    self.prewarm = "queued"
            elif action == "calibrate":
                if self.policy.simulation_active:
                    raise ValueError("让出显存期间暂不支持校准。")
                if (not self.config_path or self.jobs.stopping or self.slots or self.pending or self.jobs.preparing
                        or self.prewarm == "queued"
                        or any(s["status"] in ("queued", "running") for s in self.jobs.jobs.values())):
                    raise ValueError("请先完成任务并释放 GPU。")
                reserve = max(self.settings["reserve_mib"], 5120)
                if (self.memory.get("free_mib") or 0) < 10752 + reserve:
                    raise ValueError("空闲显存不足，暂时无法校准。")
                self.cancel_calibration.clear()
                self.calibration = "running"
                self.cpu.submit(self._calibrate, reserve)
            elif action == "configure":
                updated = {**self.settings, **self._validated(options)}
                if self.config_path:
                    self.config_path.parent.mkdir(parents=True, exist_ok=True)
                    tmp = self.config_path.with_suffix(".pending")
                    tmp.write_text(json.dumps(updated), encoding="utf-8")
                    tmp.replace(self.config_path)
                self.settings = updated
            elif action in ("pause", "release"):
                self.paused = True
                if self.prewarm == "queued":
                    self.prewarm = "cancelled"
                if action == "release" or self.prewarm == "running":
                    self.releasing = bool(self.slots)
            elif action == "resume":
                if self.releasing:
                    raise ValueError("显存正在释放，请等工作进程退出。")
                self.paused = False
            else:
                raise ValueError("未知控制指令。")
            self.next_sample = 0
            self.changed.notify_all()

    def _calibrate(self, reserve):
        outcome = "failed"
        try:
            from benchmark_gpu import benchmark, verified_profile
            path = benchmark(self.config_path.parent.parent / ".work", reserve, self.cancel_calibration)
            modes = verified_profile(path, self.monitor)
            with self.changed:
                if not self.cancel_calibration.is_set():
                    profile = self.config_path.with_name("gpu-profile.json")
                    pending = profile.with_suffix(".pending")
                    shutil.copyfile(path, pending)
                    pending.replace(profile)
                    self.profile = modes
                    outcome = "complete"
        except Exception:
            if not self.cancel_calibration.is_set():
                logging.exception("GPU 校准未完成")
        finally:
            with self.changed:
                if outcome != "complete" and self.cancel_calibration.is_set():
                    outcome = "cancelled"
                self.calibration = outcome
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

    def _idle_limit(self):
        limit = self.settings["idle_seconds"]
        if self.settings["strategy"] == "simulation":
            return 0
        if self.settings["strategy"] == "low":
            return min(30, limit)
        if self.settings["adaptive_idle"]:
            if (self.memory.get("free_mib") or 0) < self.settings["reserve_mib"] + 2048:
                return min(30, limit)
            if self.warm_window is not None:
                return min(self.warm_window, limit)
        return limit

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
        if self.prewarm in ("queued", "running") and not self.releasing:
            mode = "等待预热" if self.prewarm == "queued" else "正在预热"
        if self.calibration == "running":
            mode = "正在校准"
        memory = dict(self.memory, peak_worker_mib=self.peak_worker_mib, min_free_mib=self.min_free_mib)
        return dict(server_version="2.6.1", mode="轻量云端" if self.cloud_only else mode, calibration=self.calibration,
                    external_compute=not self.cloud_only, prewarm=self.prewarm,
                    simulation_active=not self.cloud_only and self.policy.simulation_active,
                    effective_idle_seconds=self._idle_limit(),
                    paused=self.paused, reason=self.reason, workers=workers,
                    completed=self.completed, failed=self.failed, remaining_seconds=self._remaining(),
                    memory=memory, verified_modes=list(self.profile), **self.settings)

    def order(self):
        now = time.monotonic()
        return sorted(self.pending.values(), key=lambda doc: doc.rank(now))

    def enqueue(self, doc):
        self.cpu.submit(self._prepare, doc)
        self.pending[doc.key] = doc
        self.next_sample = 0
        self.changed.notify_all()

    def promote(self, job_id):
        doc = self.pending.get(job_id)
        if not doc or doc.state.get("cancel_requested"):
            raise ValueError("只能置顶等待中的任务。")
        doc.promote("interactive")
        doc.state.update(priority="interactive", pinned=True)
        self.jobs.record(doc.state)
        self.changed.notify_all()

    def cancel(self, job_id):
        doc = self.pending.get(job_id)
        if not doc:
            doc = next((s.active[job_id] for s in self.slots if job_id in s.active), None)
        if not doc:
            raise ValueError("只能取消未完成的本地任务。")
        doc.state.update(cancel_requested=True, wait_reason="正在取消")
        if doc.pages and job_id in self.pending:
            self._cancelled(doc)
        else:
            self.jobs.record(doc.state)
        self.changed.notify_all()

    def _cancelled(self, doc):
        if not doc.state.pop("cancel_requested", False):
            return False
        self.pending.pop(doc.key, None)
        doc.state.pop("wait_reason", None)
        doc.state.update(cancelled=True, status="error", error="已取消本地识别。")
        self.jobs.record(doc.state)
        doc.temp.cleanup()
        self.changed.notify_all()
        return True

    def _prepare(self, doc):
        with self.changed:
            if self._cancelled(doc):
                return
        try:
            ready = self.prepare(doc.source)
        except Exception as exc:
            with self.changed:
                self.pending.pop(doc.key, None)
                if not self._cancelled(doc):
                    self._failed(doc, str(exc))
                self.changed.notify_all()
            return
        with self.changed:
            if self._cancelled(doc):
                return
            doc.source, doc.pages, doc.heavy, *details = ready
            doc.features = details[0] if details else {}
            doc.update_estimate(self.costs)
            doc.state.update(pages=doc.pages, document_type=doc.features.get("kind", "普通"),
                             cost_basis=doc.features.get("basis", ""))
            self.jobs.record(doc.state)
            self.changed.notify_all()

    def _failed(self, doc, error):
        self.failed += 1
        logging.error("MinerU task failed: %s", error)
        doc.state.update(status="error", error=error or "识别失败")
        self.jobs.record(doc.state)
        doc.temp.cleanup()

    def _finish(self, slot, doc, pages, error):
        slot.last_used = time.monotonic()
        if self._cancelled(doc):
            return
        if error:
            self._failed(doc, error)
            return
        cold = not slot.warm
        slot.warm = True
        try:
            self.jobs.publish(doc.result, doc.dest, doc.state)
        except OSError as exc:
            self._failed(doc, str(exc))
            return
        elapsed = slot.last_used - doc.started
        self.warm_window = (120 if self.last_completion is None
                            else max(60, round((doc.created - self.last_completion) * 1.5)))
        self.last_completion = slot.last_used
        self.completed += 1
        if self.costs.observe(pages, doc.tier, doc.features, elapsed, cold=cold, retry=doc.attempts > 1):
            for pending in self.pending.values():
                if pending.pages and pending.tier == doc.tier:
                    pending.update_estimate(self.costs)
        doc.state.update(status="done", markdown=str(doc.dest / "paper.md"), pages=pages,
                         seconds=round(elapsed, 2))
        self.jobs.record(doc.state)
        doc.temp.cleanup()

    def _retire(self, slot, *, failure=None, force=False):
        slot.closing = True
        self.changed.release()
        try:
            slot.worker.close(force or bool(slot.active) or bool(slot.warming))
        finally:
            self.changed.acquire()
        self.slots.remove(slot)
        if slot.warming:
            slot.warming.cleanup()
            self.prewarm = "failed" if failure else "cancelled"
        elif not self.slots and self.prewarm == "ready":
            self.prewarm = "idle"
        for number, remaining in enumerate(self.slots, 1):
            remaining.number = number
        self.next_sample = 0
        if failure:
            self.serial_until = time.monotonic() + 120
        for doc in slot.active.values():
            if self._cancelled(doc):
                continue
            if failure:
                doc.failures += 1
            if doc.failures > 1:
                self._failed(doc, failure)
            else:
                doc.state.update(status="queued")
                self.pending[doc.key] = doc
                self.jobs.record(doc.state)
        self.changed.notify_all()

    def _collect(self):
        for slot in list(self.slots):
            try:
                while (event := slot.worker.poll()) is not None:
                    key, pages, error, fatal = event
                    if fatal or (slot.warming and (error or pages != 1)):
                        self._retire(slot, failure=error or "GPU worker failed", force=True)
                        break
                    if slot.warming:
                        slot.warming.cleanup()
                        slot.warming = None
                        slot.warm = True
                        slot.last_used = time.monotonic()
                        self.prewarm = "cancelled" if self.releasing else "ready"
                        self.changed.notify_all()
                        continue
                    self._finish(slot, slot.active.pop(key), pages, error)
                    self.changed.notify_all()
            except (EOFError, OSError):
                if slot in self.slots:
                    self._retire(slot, failure="GPU 工作进程意外退出", force=True)

    def _start_prewarm(self):
        temp = None
        try:
            from reportlab.pdfgen.canvas import Canvas

            temp = tempfile.TemporaryDirectory(prefix="mineru-warm-", ignore_cleanup_errors=True)
            folder = Path(temp.name)
            source = folder / "warm.pdf"
            pdf = Canvas(str(source), invariant=1)
            pdf.setFont("Helvetica", 18)
            pdf.drawString(64, 700, "Synthetic rotor position at time t")
            pdf.setFont("Times-Italic", 24)
            pdf.drawString(215, 570, "s = 2t")
            pdf.setFont("Times-Roman", 14)
            pdf.drawString(275, 580, "2")
            pdf.drawString(480, 570, "(1)")
            pdf.save()
            result = folder / "result"
            result.mkdir()
            slot = Slot(self.worker_factory(1), 1, warming=temp, last_used=time.monotonic())
            self.slots.append(slot)
            self.prewarm = "running"
            self.next_sample = 0
            slot.worker.submit(None, source, result, "advanced")
        except Exception:
            if self.slots:
                self._retire(self.slots[0], failure="prewarm", force=True)
            elif temp:
                temp.cleanup()
            self.prewarm = "failed"
            logging.exception("GPU prewarm failed")
            self.changed.notify_all()

    def _start(self, slot, doc):
        doc.attempts += 1
        doc.started = time.monotonic()
        self.pending.pop(doc.key)
        slot.active[doc.key] = doc
        doc.state.update(status="running", wait_seconds=round(max(0, doc.started - doc.created), 3), cold=not slot.warm)
        self.jobs.record(doc.state)
        try:
            doc.result.mkdir()
            slot.worker.submit(doc.key, doc.source, doc.result, doc.tier)
        except (OSError, EOFError) as exc:
            self._retire(slot, failure=str(exc) or "提交到 GPU 失败", force=True)

    def _other_vram(self, pids=()):
        if not self.settings["simulation_link"]:
            return None
        value = self.monitor.external_compute_mib(pids)
        total, free = self.memory.get("total_mib"), self.memory.get("free_mib")
        # Windows process counters can report allocations larger than the physical card.
        if value is not None and total and free is not None and 0 <= value <= total - free:
            return value
        return None

    def _step(self):
        if self.calibration == "running":
            self.reason = "正在校准 GPU"
            self.memory = self.monitor.sample()
            self.memory["worker_mib"] = None  # Calibration has a separate pool of workers.
            if self.settings["simulation_link"]:
                self.memory["compute_mib"] = self._other_vram()
                if (self.memory["compute_mib"] or 0) >= 1024:
                    self.cancel_calibration.set()
            return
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
            pids = [slot.worker.pid for slot in self.slots]
            self.memory = self.monitor.sample(pids)
            link = self.settings["simulation_link"]
            self.memory["compute_mib"] = self._other_vram(pids)
            free, own = self.memory["free_mib"], self.memory["worker_mib"]
            if free is not None:
                self.min_free_mib = free if self.min_free_mib is None else min(free, self.min_free_mib)
            if self.slots and own is not None:
                self.peak_worker_mib = max(self.peak_worker_mib or 0, own)
            self.next_sample = now + (1 if self.slots or self.pending or link else 5)
        heavy = any(doc.heavy for doc in active) or bool(ready and ready[0].heavy)
        expansion = now >= self.serial_until and self.settings["max_workers"] > 1
        strategy = self.settings["strategy"]
        decision = self.policy.decide(
            self.memory, now=now, workers=len(self.slots), backlog=len(ready), active=len(active),
            strategy=strategy, simulation_link=self.settings["simulation_link"],
            heavy=heavy, reserve_mib=self.settings["reserve_mib"], max_workers=self.settings["max_workers"],
            shared_verified=expansion and self.profile.get("shared", False),
            dual_verified=expansion and self.profile.get("dual", False),
            primary_peak_mib=self.profile.get("primary_peak_mib", 10752),
            secondary_peak_mib=self.profile.get("secondary_peak_mib", 12288))
        self.reason = "队列已暂停" if self.paused else decision.reason
        if self.prewarm == "queued" and (self.pending or strategy == "simulation"):
            self.prewarm = "cancelled"
        if self.prewarm == "running" and (strategy == "simulation" or now - self.slots[0].last_used > 240):
            self._retire(self.slots[0], failure=None if strategy == "simulation" else "timeout", force=True)
            return
        if len(self.slots) > decision.limit:
            # Either instance can finish first. Reclaim an idle one before interrupting work.
            spare = next((s for s in reversed(self.slots) if not s.active), None)
            if spare or decision.emergency:
                self._retire(spare or self.slots[-1], force=decision.emergency)
                return
        if self.prewarm == "running":
            return
        if self.prewarm == "queued" and not self.paused and decision.limit and not decision.hold:
            if self.slots:
                self._retire(self.slots[0])
            else:
                self._start_prewarm()
            return
        for slot in reversed(self.slots):
            idle = not slot.active and (self.paused or (not self.pending and not self.jobs.preparing))
            ttl = self._idle_limit() if slot.number == 1 else self.settings["secondary_idle_seconds"]
            if idle and now - slot.last_used >= ttl:
                self._retire(slot)
                return
        if self.paused or not ready or decision.hold or not decision.limit or len(active) >= 2:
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
                    active = [d for s in self.slots for d in s.active.values()]
                    quick = any(d.pages <= 3 or time.monotonic() - d.started < 2 for d in active)
                    self.changed.wait(.025 if quick else .1 if active or self.prewarm == "running" else 1)
            finally:
                while self.slots:
                    self._retire(self.slots[-1], force=True)
                for doc in self.pending.values():
                    doc.temp.cleanup()
                self.monitor.close()

    def shutdown(self):
        self.cancel_calibration.set()
        self.cpu.shutdown(wait=True)
        with self.changed:
            self.exiting = True
            self.changed.notify_all()
        if self.thread:
            self.thread.join()
