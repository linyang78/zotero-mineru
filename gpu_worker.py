"""A private Windows spawn process owns all CUDA resources for one model instance."""
import hashlib
import json
import multiprocessing as mp
import os
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path


def recipe():
    root = Path(__file__).resolve().parent
    return hashlib.sha256((root / "requirements.txt").read_bytes() +
                          (root / "gpu_worker.py").read_bytes()).hexdigest()


def read_profile(path, gpu):
    """A local benchmark can enable a mode only after two matching quality checks."""
    try:
        report = json.loads(path.read_bytes())
        if report["gpu"] != gpu or report["recipe"] != recipe():
            return {}
        runs = report["runs"]
        control = runs["serial"]["signatures"]
        if not control or runs["serial2"]["signatures"] != control:
            return {}
        baseline = runs["serial"]["seconds"] + runs["serial2"]["seconds"]
        best = baseline
        chosen = {}
        for name in ("shared", "dual"):
            pair = [runs.get(name), runs.get(name + "2")]
            if not all(r and r["signatures"] == control and r["min_free_mib"] >= 5120 for r in pair):
                continue
            cost = sum(r["seconds"] for r in pair)
            if 0 < cost < best and cost * 1.1 <= baseline:
                chosen[name] = True
                best = cost
        return chosen
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return {}


def _serve(pipe, slot):
    from engine import prepare_cuda, recognize

    # Windows PDF rendering itself spawns processes. This process cannot be a daemon.
    os.environ["MINERU_PROCESSING_WINDOW_SIZE"] = "16"
    try:
        prepare_cuda()
        if slot != 1:
            os.environ.pop("TM_GEMM_EXPORT", None)
    except (Exception, SystemExit) as exc:
        pipe.send((None, 0, str(exc) or type(exc).__name__, True))
        return

    send_lock = threading.Lock()

    def run(key, source, output, tier):
        try:
            result = key, recognize(source, output, tier), None, False
        except (Exception, SystemExit) as exc:
            text = str(exc) or type(exc).__name__
            fatal = isinstance(exc, SystemExit) or any(s in text.lower() for s in (
                "out of memory", "cuda error", "cuda_error", "engine dead", "cublas_status_alloc_failed"))
            result = key, 0, text, fatal
        with send_lock:
            pipe.send(result)

    with ThreadPoolExecutor(max_workers=2, thread_name_prefix="parse") as pool:
        try:
            while (request := pipe.recv()) is not None:
                pool.submit(run, *request)
        except (EOFError, OSError):
            return


class Worker:
    def __init__(self, slot):
        ctx = mp.get_context("spawn")
        self.pipe, end = ctx.Pipe()
        self.process = ctx.Process(target=_serve, args=(end, slot), daemon=False)
        try:
            self.process.start()
        finally:
            end.close()
        self.pid = self.process.pid

    def submit(self, key, source, output, tier):
        self.pipe.send((key, source, output, tier))

    def poll(self):
        if self.pipe.poll():
            return self.pipe.recv()
        if not self.process.is_alive():
            raise EOFError(f"GPU 进程退出，退出码 {self.process.exitcode}")
        return None

    def close(self, force=False):
        if not force and self.process.is_alive():
            try:
                self.pipe.send(None)
            except OSError:
                pass
            self.process.join(4)
        if self.process.is_alive():
            self.process.terminate()
        self.process.join()
        self.pipe.close()
        self.process.close()
