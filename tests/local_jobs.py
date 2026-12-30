"""Run the real scheduler with synthetic telemetry and an in-process recognizer."""
from concurrent.futures import ThreadPoolExecutor

import engine


class FakeMonitor:
    name = "synthetic GPU"

    def sample(self, pids=()):
        used = 10000 * len(set(pids))
        return dict(total_mib=32607, free_mib=32000 - used, worker_mib=used, utilization=10)

    def close(self):
        pass


class LocalWorker:
    def __init__(self, slot):
        self.pid = 10000 + slot
        self.pool = ThreadPoolExecutor(max_workers=2)
        self.tasks = {}

    def submit(self, key, source, output, tier):
        self.tasks[key] = self.pool.submit(engine.recognize, source, output, tier)

    def poll(self):
        for key, future in self.tasks.items():
            if future.done():
                del self.tasks[key]
                try:
                    return key, future.result(), None, False
                except (Exception, SystemExit) as exc:
                    return key, 0, str(exc), False
        return None

    def close(self, force=False):
        self.pool.shutdown()


class LocalJobs(engine.Jobs):
    def __init__(self, output):
        super().__init__(output, worker_factory=LocalWorker, monitor=FakeMonitor(),
                         prepare=lambda path: (path, 1, False))
