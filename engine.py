"""Resident CUDA worker shared by the desktop client, Zotero and Agentero."""

import hashlib
import logging
import os
import sqlite3
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import BinaryIO, Literal

import caj
import cloud
from job_store import JobStore
from scheduler import Document, Scheduler

ROOT = Path(__file__).resolve().parent
TOKEN = Path.home() / ".mineru-local" / "token"
Tier = Literal["advanced", "standard"]
Priority = Literal["interactive", "normal", "batch"]
MAX_BYTES = 512 * 1024**2
BUFFER_BYTES = 8 * 1024**2
CANCELLED = "已取消本地等待。已上传的云端任务可能继续计费，请在官网核对。"
REVIEW = "云端任务状态不明，已阻止重复上传，请在官网核对。"


def prepare_cuda():
    os.environ.update(
        MINERU_HOME=str(ROOT / ".local" / "mineru"),
        MINERU_CONFIG="",
        MINERU_MODEL_BASE_DIR=str(ROOT / "models"),
        MINERU_MODEL_SOURCE="local",
        MINERU_MODEL_SMALL_BACKEND="torch",
        MINERU_MODEL_VLM_ENGINE="lmdeploy",
        MINERU_MODEL_VLM_SERVER_URL="",
        MINERU_LMDEPLOY_BACKEND="turbomind",
        MINERU_LMDEPLOY_DEVICE="cuda",
        MINERU_DEVICE_MODE="cuda",
        HF_HUB_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1",
    )
    import torch
    from mineru.config import get_config

    if not torch.cuda.is_available():
        raise RuntimeError("CUDA 不可用，已停止。请检查 NVIDIA 驱动和 GPU 版 PyTorch。")
    config = get_config()
    if config.model.vlm.server_url or any(config.llm_aided.features.model_dump().values()):
        raise RuntimeError("请关闭远端 VLM 和大模型辅助处理。")
    # LMDeploy's Windows wheel links CUDA 12 even with CUDA 13 PyTorch.
    nvidia = Path(sys.prefix) / "Lib/site-packages/nvidia"
    handles = [os.add_dll_directory(p) for p in (nvidia / "cuda_runtime/bin", nvidia / "cublas/bin") if p.exists()]
    try:
        from lmdeploy import __version__, turbomind
        if not turbomind.is_available():
            raise RuntimeError(f"TurboMind CUDA 加载失败，请运行 setup.ps1。{turbomind._import_error}")
    finally:
        for handle in handles:
            handle.close()
    # Reuse TurboMind kernel measurements only for this GPU and runtime.
    gpu = torch.cuda.get_device_properties(0)
    cache = ROOT / ".local" / f"gemm-{__version__}-{gpu.uuid}.bin"
    cache.parent.mkdir(exist_ok=True)
    os.environ.pop("TM_GEMM_EXPORT", None)
    os.environ.pop("TM_GEMM_IMPORT", None)
    if cache.is_file() and cache.stat().st_size:
        os.environ["TM_GEMM_IMPORT"] = str(cache)
    else:
        os.environ["TM_GEMM_EXPORT"] = str(cache.with_suffix(".pending"))
    return torch.cuda.get_device_name(0)


def recognize(source: Path, dest: Path, tier: Tier):
    from mineru import parse
    from mineru.parser.writer import FileBasedDataWriter

    result = parse(source, tier=tier)
    pending = os.environ.pop("TM_GEMM_EXPORT", None)
    if pending and Path(pending).is_file():
        try:
            Path(pending).replace(Path(pending).with_suffix(".bin"))
        except OSError:
            logging.warning("未保存 TurboMind 调优缓存", exc_info=True)
    result.save(FileBasedDataWriter(str(dest)))
    md = dest / "markdown.md"
    if not md.read_text(encoding="utf-8").strip():
        raise ValueError("未识别到正文，请检查文档和页码。")
    md.rename(dest / "paper.md")
    return len(result.pages)


def _digest(src: BinaryIO, dst: BinaryIO | None = None):
    digest = hashlib.sha256()
    size = 0
    while data := src.read(1024**2):
        size += len(data)
        if size > MAX_BYTES:
            raise ValueError("文件超过 512 MiB。")
        digest.update(data)
        if dst is not None:
            dst.write(data)
    if not size:
        raise ValueError("文件为空。")
    return digest.hexdigest()


class Jobs:
    def __init__(self, output: Path, **options):
        self.output = output
        output.mkdir(parents=True, exist_ok=True)
        self.lock = threading.Lock()
        self.store = JobStore(output) if options.get("config_path") is not None else None
        self.jobs = self.store.load() if self.store else {}
        self.stopping = False
        self.preparing = 0
        self.scheduler = Scheduler(self, **options)
        self.cloud_pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="mineru-cloud")
        self.cloud_tasks = {}
        self._recover()

    def shutdown(self):
        self.cloud_pool.shutdown(wait=True)
        self.scheduler.shutdown()
        if self.store:
            self.store.db.close()

    def record(self, state, *, required=False):
        state["updated_at"] = time.time()
        if self.store:
            try:
                self.store.save(state)
            except (sqlite3.Error, OSError):
                if required:
                    raise OSError("无法保存任务记录，请检查本机磁盘。") from None
                logging.error("无法更新任务记录，请检查本机磁盘。")

    def _recover(self):
        pending = [s for s in self.jobs.values() if s["status"] in ("queued", "running")]
        for state in pending:
            key = state["id"]
            try:
                if state.pop("cancel_requested", False):
                    state["cancelled"] = True
                    raise ValueError(CANCELLED if state["provider"] == "cloud" else "已取消本地识别。")
                if state["provider"] == "cloud":
                    if not state.get("_receipt"):
                        state["review_required"] = True
                        raise ValueError(REVIEW)
                    with self.lock:
                        self._resume_cloud(state)
                else:
                    with self.lock:
                        del self.jobs[key]
                    self._resubmit(state, force=state.get("force", False))
            except (ValueError, OSError) as exc:
                with self.lock:
                    state.update(status="error", error=str(exc), poll_only=bool(state.get("_receipt")))
                    self.jobs[key] = state
                    self.record(state)

    def wait(self, timeout):
        with self.scheduler.changed:
            return self.scheduler.changed.wait_for(
                lambda: not any(s["status"] in ("running", "queued") for s in self.jobs.values()), timeout)

    def _snapshot(self, state, positions=None):
        result = {k:v for k,v in state.items() if not k.startswith("_")}
        available = bool(state.get("path") and not state.get("review_required")
                         and not (self.store and state["id"] in self.store.damaged))
        result.update(can_retry=state["status"]=="error" and (available or bool(state.get("poll_only"))),
                      can_force=state["status"]=="done" and available)
        result.setdefault("review_required", False)
        if not state.get("cached") and state.get("seconds") and state.get("pages"):
            result["speed"] = round(state["pages"]/state["seconds"], 2)
        if state.get("provider") == "cloud":
            return result
        if state["status"] == "queued":
            pending = self.scheduler.pending[state["id"]]
            result["wait_seconds"] = round(max(0, time.monotonic() - pending.created), 3)
            result["position"] = positions[pending.key] if positions else self.scheduler.order().index(pending) + 1
            result["wait_reason"] = self.scheduler.reason if pending.pages else "文档预处理"
        elif state["status"] == "running":
            result["position"] = 0
            if any(not slot.warm and state["id"] in slot.active for slot in self.scheduler.slots):
                result["wait_reason"] = "正在加载模型"
        if state.get("cancel_requested"):
            result["wait_reason"] = "正在取消"
        return result

    def history(self):
        with self.lock:
            positions = {doc.key:i for i,doc in enumerate(self.scheduler.order(), 1)}
            rows = sorted(self.jobs.values(), key=lambda s:s.get("updated_at",0), reverse=True)
            active = [s for s in rows if s["status"] in ("queued","running")]
            recent = [s for s in rows if s["status"] in ("done","error")][:200]
            return [self._snapshot(s, positions) for s in active + recent]

    def promote(self, job_id):
        with self.scheduler.changed:
            state = self.jobs[job_id]
            self.scheduler.promote(job_id)
            return self._snapshot(state)

    def retry(self, job_id, *, force=False, approved_path=None, poll_only=False, candidate_only=False):
        with self.lock:
            state = self.jobs[job_id]
            if state.get("review_required"):
                raise ValueError(REVIEW)
            if state["provider"] == "cloud" and (
                not approved_path or state["path"] != approved_path or state.get("poll_only", False) is not poll_only
            ):
                raise ValueError("请重新核对云端任务和源文件。")
            if not self._snapshot(state)["can_force" if force else "can_retry"]:
                raise ValueError("此任务无法重试或重新识别。")
            if state.get("poll_only"):
                return self._resume_cloud(state)
            if candidate_only and not force:
                raise ValueError("只有重新识别才能生成对照候选。")
            if force:
                state = dict(state, candidate_only=candidate_only)
        return self._resubmit(state, force=force or state.get("force", False))

    def _resubmit(self, state, *, force):
        path = Path(state["path"]) if state["path"] else self.store.snapshot(state["id"])
        if not path.is_absolute() or path.drive.startswith("\\") or not path.is_file():
            raise ValueError("原文件不可用，请检查源文件。")
        with path.open("rb") as src:
            return self._submit(src, path.suffix.lower(), state["tier"], state["priority"], state["provider"],
                                path=state["path"], expected=state["id"], force=force, pinned=state.get("pinned", False),
                                page_range=state.get("page_range"), candidate_only=state.get("candidate_only", False))

    def lookup(self, job_id):
        with self.lock:
            return self._snapshot(self.jobs[job_id])

    def cancel(self, job_id):
        with self.scheduler.changed:
            state = self.jobs[job_id]
            if state.get("provider") != "cloud":
                self.scheduler.cancel(job_id)
                return self._snapshot(state)
            if job_id not in self.cloud_tasks:
                raise ValueError("只能取消尚未完成的云端任务。")
            future, temp = self.cloud_tasks[job_id]
            if future.cancel():
                del self.cloud_tasks[job_id]
                temp.cleanup()
                state.pop("wait_reason", None)
                state.update(status="error", error=CANCELLED, cancelled=True)
                self.scheduler.changed.notify_all()
            else:
                state.update(cancel_requested=True, wait_reason="正在取消")
            self.record(state)
            return self._snapshot(state)

    def _reuse(self, job_id, dest, priority, provider, path, force, page_range):
        prev = self.jobs.get(job_id)
        if prev and prev["status"] in ("queued", "running"):
            if prev.get("provider", "local") != provider:
                raise ValueError("同一文档已在另一模式处理中，请完成后直接复用。")
            if prev["status"] == "queued" and prev.get("provider") != "cloud":
                self.scheduler.pending[job_id].promote(priority)
            return self._snapshot(prev)
        if prev and provider == "cloud" and (prev.get("review_required") or prev.get("poll_only")):
            return self._snapshot(prev)
        damaged = self.store and job_id in self.store.damaged
        if force and not damaged:
            return None
        remote = (dest / "cloud.json").is_file()
        names = ("paper.md", "cloud.json") if remote else ("paper.md", "middle_json.json", "structured_content.json")
        required = (dest / name for name in names)
        if all(file.is_file() and file.stat().st_size > 0 for file in required):
            state = dict(id=job_id, markdown=str(dest / "paper.md"), error=None, status="done", cached=True)
            state.update(provider="cloud" if remote else "local", tier=job_id.split("-")[0],
                         priority=priority, path=path or (prev or {}).get("path", ""))
            if page_range and not state["path"]:
                state["page_range"] = list(page_range)
            if prev and prev["status"] == "done":
                state.update({k: prev[k] for k in ("pages", "seconds", "candidate") if k in prev})
            self.jobs[job_id] = state
            if not damaged:
                self.record(state)
            return self._snapshot(state)
        if damaged:
            # The unreadable row may be the only receipt for a paid upload.
            raise ValueError("此任务的记录损坏，已阻止重复提交。请先核对任务记录。")

    def submit(self, path: Path, tier: Tier = "advanced", priority: Priority = "normal", *, provider="local", page_range=None):
        if provider not in ("local", "cloud"):
            raise ValueError("未知解析方式。")
        if provider == "cloud" and tier != "advanced":
            raise ValueError("云端 VLM 不接受本地 Standard 档位。")
        ext = path.suffix.lower()
        if (not path.is_absolute() or path.drive.startswith("\\") or ext not in {".pdf", ".caj"}
                or not path.is_file() or not 0 < path.stat().st_size <= MAX_BYTES):
            raise ValueError("需要本机 PDF 或 CAJ 文件的绝对路径，大小不能超过 512 MiB。")
        with path.open("rb") as src:
            return self._submit(src, ext, tier, priority, provider, path="" if page_range else str(path),
                                page_range=page_range)

    def submit_pdf(self, stream: BinaryIO):
        return self._submit(stream, ".pdf", "advanced", "agentero")

    def _submit(self, src, ext, tier, priority, provider="local", *, path="", expected=None, force=False, pinned=False,
                page_range=None, candidate_only=False):
        entered = time.monotonic()
        size = src.seek(0, os.SEEK_END)
        if not 0 < size <= MAX_BYTES:
            raise ValueError("文件为空或超过 512 MiB。")
        src.seek(0)
        # Keep small papers in memory until the cache check. Bound memory for scans.
        data = src.read(size + 1) if size <= BUFFER_BYTES else None
        if data is not None and len(data) != size:
            raise ValueError("文件在读取期间发生变化，请重新提交。")
        checksum = hashlib.sha256(data).hexdigest() if data is not None else _digest(src)
        # Both VLM providers share the existing Advanced output and Zotero link.
        job_id = f"{tier}-{ext[1:]}-{checksum}"
        if expected and job_id != expected:
            raise ValueError("源文件已变化，请核对后作为新文件提交。")
        dest = self.output / job_id
        with self.lock:
            if existing := self._reuse(job_id, dest, priority, provider, path, force, page_range):
                return existing
        if self.scheduler.cloud_only:
            if provider != "cloud":
                raise ValueError("轻量版不支持本地识别，请安装本地版或明确选择官方云端。")
            if ext == ".caj" and not caj.CONVERTER.is_file():
                raise ValueError("请先安装 CAJ 转换器。")
        if provider == "cloud" and not cloud.configured():
            raise ValueError("请先在 desktop.cmd 中设置 MinerU 官方 API Token。")

        # A queued job must own a stable copy before the client closes its file.
        temp = tempfile.TemporaryDirectory(dir=self.output, prefix=".pending-")
        try:
            source = Path(temp.name) / ("source" + ext)
            with source.open("xb") as dst:
                if data is not None:
                    dst.write(data)
                else:
                    src.seek(0)
                    if _digest(src, dst) != checksum:
                        raise ValueError("文件在读取期间发生变化，请重新提交。")
            with self.lock:
                # Another submitter may have queued the same content while we copied it.
                existing = self._reuse(job_id, dest, priority, provider, path, force, page_range)
                if existing is None:
                    state = dict(id=job_id, markdown=None, error=None, status="queued", cached=False, path=path,
                                 provider=provider, tier=tier, priority=priority, force=force, pinned=pinned)
                    state["model"] = "MinerU Cloud VLM" if provider == "cloud" else "MinerU2.5-Pro-2605-1.2B"
                    if candidate_only:
                        state["candidate_only"] = True
                    if page_range:
                        state["page_range"] = list(page_range)
                    snapshot = self.store.snapshot(job_id) if self.store and not path and provider == "local" else None
                    created = snapshot and not snapshot.exists()
                    try:
                        if snapshot:
                            self.store.keep_stream(job_id, source)
                        self.record(state, required=True)
                    except OSError:
                        if created:
                            snapshot.unlink(missing_ok=True)
                        raise
                    if provider == "cloud":
                        state.update(provider="cloud", wait_reason="等待云端提交")
                        future = self.cloud_pool.submit(self._cloud_job, state, temp, source, dest)
                        self.cloud_tasks[job_id] = future, temp
                    else:
                        self.scheduler.enqueue(Document(state, temp, source, dest, tier, priority, created=entered))
                    self.jobs[job_id] = state
                    return self._snapshot(state)
        except Exception:
            temp.cleanup()
            raise
        temp.cleanup()
        return existing

    def _resume_cloud(self, previous):
        key = previous["id"]
        temp = tempfile.TemporaryDirectory(dir=self.output, prefix=".pending-")
        state = dict(previous, status="queued", error=None, cancelled=False, wait_reason="查询云端进度")
        try:
            self.record(state, required=True)
            future = self.cloud_pool.submit(self._cloud_job, state, temp, None, self.output / key)
            self.cloud_tasks[key] = future, temp
            self.jobs[key] = state
            return self._snapshot(state)
        except Exception:
            temp.cleanup()
            raise

    def _cloud_job(self, state, temp, source, dest):
        def progress(message):
            with self.lock:
                if state.get("cancel_requested"):
                    raise cloud.CloudError(CANCELLED)
                state.update(status="running", wait_reason=message)

        def checkpoint(receipt):
            with self.lock:
                if state.get("cancel_requested"):
                    raise cloud.CloudError(CANCELLED)
                state["_receipt"] = receipt
                self.record(state, required=True)

        started = time.monotonic()
        try:
            with temp:
                result = Path(temp.name) / "cloud-result"
                result.mkdir()
                if source is None:
                    progress("查询云端进度")
                    cloud.recognize_cloud(None, state["pages"], result, progress, receipt=state["_receipt"])
                else:
                    progress("本地预检 PDF")
                    # Share the one PDFium thread, but never hold it during a network call.
                    pdf, pages, *_ = self.scheduler.cpu.submit(self.scheduler.prepare, source).result()
                    with self.lock:
                        state["pages"] = pages
                    cloud.recognize_cloud(pdf, pages, result, progress, checkpoint=checkpoint)
                # Serialize the final cancellation check with committing the new files.
                with self.lock:
                    if not state.get("cancel_requested"):
                        self.publish(result, dest, state)
                        self.cloud_tasks.pop(state["id"])
            final = dict(status="done", markdown=str(dest / "paper.md"),
                         seconds=round(time.monotonic() - started, 2))
        except cloud.CloudError as exc:
            final = dict(status="error", error=str(exc))
        except (Exception, SystemExit):
            # Never surface a signed URL or token through errors or logs.
            final = dict(status="error", error="云端处理失败，请核对文件、网络及官方任务记录。")
        with self.scheduler.changed:
            self.cloud_tasks.pop(state["id"], None)
            if state.pop("cancel_requested", False):
                final = dict(status="error", error=CANCELLED, cancelled=True)
            state["poll_only"] = final["status"]=="error" and bool(state.get("_receipt"))
            if not state["poll_only"]:
                state.pop("_receipt", None)
            state.pop("wait_reason", None)
            state.update(final)
            self.record(state)
            self.scheduler.changed.notify_all()

    @staticmethod
    def publish(result, dest, state):
        if state.get("candidate_only"):
            candidate = dest.with_name(dest.name + f".candidate-{time.time_ns()}")
            result.rename(candidate)
            state["candidate"] = str(candidate / "paper.md")
            return
        backup = None
        if dest.exists():
            # Preserve partially deleted or user-edited outputs during recovery.
            backup = dest.rename(dest.with_name(dest.name + f".bak-{time.time_ns()}"))
        try:
            result.rename(dest)
        except OSError:
            if backup and not dest.exists():
                backup.rename(dest)
            raise
