"""Resident CUDA worker shared by the desktop client, Zotero and Agentero."""

import hashlib
import logging
import os
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import BinaryIO, Literal

import caj
import cloud
from scheduler import Document, Scheduler

ROOT = Path(__file__).resolve().parent
TOKEN = Path.home() / ".mineru-local" / "token"
Tier = Literal["advanced", "standard"]
Priority = Literal["interactive", "normal", "batch"]
MAX_BYTES = 512 * 1024**2
BUFFER_BYTES = 8 * 1024**2
CANCELLED = "已取消本地等待。已上传的云端任务可能继续计费，请在官网核对。"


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
        self.jobs = {}
        self.stopping = False
        self.preparing = 0
        self.scheduler = Scheduler(self, **options)
        self.cloud_pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="mineru-cloud")
        self.cloud_tasks = {}

    def shutdown(self):
        self.cloud_pool.shutdown(wait=True)
        self.scheduler.shutdown()

    def wait(self, timeout):
        with self.scheduler.changed:
            return self.scheduler.changed.wait_for(
                lambda: not any(s["status"] in ("running", "queued") for s in self.jobs.values()), timeout)

    def _snapshot(self, state):
        result = state.copy()
        if state.get("provider") == "cloud":
            return result
        if state["status"] == "queued":
            pending = self.scheduler.pending[state["id"]]
            result["position"] = self.scheduler.order().index(pending) + 1
            result["wait_reason"] = self.scheduler.reason if pending.pages else "文档预处理"
        elif state["status"] == "running":
            result["position"] = 0
            if any(not slot.warm and state["id"] in slot.active for slot in self.scheduler.slots):
                result["wait_reason"] = "正在加载模型"
        return result

    def lookup(self, job_id):
        with self.lock:
            return self._snapshot(self.jobs[job_id])

    def cancel(self, job_id):
        with self.scheduler.changed:
            state = self.jobs[job_id]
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
            return self._snapshot(state)

    def _reuse(self, job_id, dest, priority, provider):
        prev = self.jobs.get(job_id)
        if prev and prev["status"] in ("queued", "running"):
            if prev.get("provider", "local") != provider:
                raise ValueError("同一文档已在另一模式处理中，请完成后直接复用。")
            if prev["status"] == "queued" and prev.get("provider") != "cloud":
                self.scheduler.pending[job_id].promote(priority)
            return self._snapshot(prev)
        remote = (dest / "cloud.json").is_file()
        names = ("paper.md", "cloud.json") if remote else ("paper.md", "middle_json.json", "structured_content.json")
        required = (dest / name for name in names)
        if all(file.is_file() and file.stat().st_size > 0 for file in required):
            state = dict(id=job_id, markdown=str(dest / "paper.md"), error=None, status="done", cached=True)
            if remote:
                state["provider"] = "cloud"
            if prev and prev["status"] == "done":
                state.update({k: prev[k] for k in ("pages", "seconds") if k in prev})
            self.jobs[job_id] = state
            return state.copy()

    def submit(self, path: Path, tier: Tier = "advanced", priority: Priority = "normal", *, provider="local"):
        if provider not in ("local", "cloud"):
            raise ValueError("未知解析方式。")
        if provider == "cloud" and tier != "advanced":
            raise ValueError("云端 VLM 不接受本地 Standard 档位。")
        ext = path.suffix.lower()
        if (not path.is_absolute() or path.drive.startswith("\\") or ext not in {".pdf", ".caj"}
                or not path.is_file() or not 0 < path.stat().st_size <= MAX_BYTES):
            raise ValueError("需要本机 PDF 或 CAJ 文件的绝对路径，大小不能超过 512 MiB。")
        with path.open("rb") as src:
            return self._submit(src, ext, tier, priority, provider)

    def submit_pdf(self, stream: BinaryIO):
        return self._submit(stream, ".pdf", "advanced", "agentero")

    def _submit(self, src, ext, tier, priority, provider="local"):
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
        dest = self.output / job_id
        with self.lock:
            if existing := self._reuse(job_id, dest, priority, provider):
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
                existing = self._reuse(job_id, dest, priority, provider)
                if existing is None:
                    state = dict(id=job_id, markdown=None, error=None, status="queued", cached=False)
                    if provider == "cloud":
                        state.update(provider="cloud", wait_reason="等待云端提交")
                        future = self.cloud_pool.submit(self._cloud_job, state, temp, source, dest)
                        self.cloud_tasks[job_id] = future, temp
                    else:
                        self.scheduler.enqueue(Document(state, temp, source, dest, tier, priority))
                    self.jobs[job_id] = state
                    return self._snapshot(state)
        except Exception:
            temp.cleanup()
            raise
        temp.cleanup()
        return existing

    def _cloud_job(self, state, temp, source, dest):
        def progress(message):
            with self.lock:
                if state.get("cancel_requested"):
                    raise cloud.CloudError(CANCELLED)
                state.update(status="running", wait_reason=message)

        started = time.monotonic()
        try:
            with temp:
                progress("本地预检 PDF")
                # Share the one PDFium thread, but never hold it during a network call.
                pdf, pages, *_ = self.scheduler.cpu.submit(self.scheduler.prepare, source).result()
                result = source.parent / "cloud-result"
                result.mkdir()
                with self.lock:
                    state["pages"] = pages
                cloud.recognize_cloud(pdf, pages, result, progress)
                # Serialize the final cancellation check with committing the new files.
                with self.lock:
                    if not state.get("cancel_requested"):
                        self.publish(result, dest)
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
            state.pop("wait_reason", None)
            state.update(final)
            self.scheduler.changed.notify_all()

    @staticmethod
    def publish(result, dest):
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
