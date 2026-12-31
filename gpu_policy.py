"""Read GPU 0 on this Windows workstation without opening a CUDA context."""

import ctypes as ct
import hashlib
from collections import deque
from dataclasses import dataclass

MIB = 1024**2
SIMULATORS = {"matlab.exe", "matlabworker.exe", "ansysedt.exe", "ansysedt-ng.exe",
              "maxwell.exe", "maxwell2d.exe", "maxwell3d.exe"}


class _CounterItem(ct.Structure):
    # PDH_FMT_COUNTERVALUE_ITEM_W with PDH_FMT_LARGE.
    _fields_ = [("name", ct.c_wchar_p), ("status", ct.c_uint32), ("value", ct.c_int64)]


class Monitor:
    """Use NVML for the card and PDH for per-process VRAM missing under WDDM."""

    def __init__(self):
        self.name = "NVIDIA GPU"
        self.hardware = ""
        self._nv = self._pdh = None
        self._gpu, self._query, self._counter = ct.c_void_p(), ct.c_void_p(), ct.c_void_p()
        try:
            nv = ct.WinDLL("nvml.dll", winmode=0x800)  # System32 only
            if nv.nvmlInit_v2():
                return
            self._nv = nv
            if nv.nvmlDeviceGetHandleByIndex_v2(0, ct.byref(self._gpu)):
                self.close()
                return
            name = ct.create_string_buffer(128)
            if not nv.nvmlDeviceGetName(self._gpu, name, len(name)):
                self.name = name.value.decode(errors="replace")
            uuid, driver = ct.create_string_buffer(128), ct.create_string_buffer(128)
            if (not nv.nvmlDeviceGetUUID(self._gpu, uuid, len(uuid))
                    and not nv.nvmlSystemGetDriverVersion(driver, len(driver))):
                self.hardware = hashlib.sha256(uuid.value + b":" + driver.value).hexdigest()
            pdh = ct.WinDLL("pdh.dll", winmode=0x800)
            if not pdh.PdhOpenQueryW(None, 0, ct.byref(self._query)):
                key = r"\GPU Process Memory(*)\Dedicated Usage"
                if pdh.PdhAddEnglishCounterW(self._query, key, 0, ct.byref(self._counter)):
                    pdh.PdhCloseQuery(self._query)
                else:
                    self._pdh = pdh
        except (AttributeError, OSError):
            pass

    def _dedicated(self, pids, *, partial=False):
        if not pids:
            return 0
        if not self._pdh or self._pdh.PdhCollectQueryData(self._query):
            return None
        size, count = ct.c_uint32(), ct.c_uint32()
        read = self._pdh.PdhGetFormattedCounterArrayW
        args = self._counter, 0x400, ct.byref(size), ct.byref(count)
        if read(*args, None) & 0xFFFFFFFF != 0x800007D2:  # PDH_MORE_DATA
            return None
        buffer = ct.create_string_buffer(size.value)
        if read(*args, buffer):
            return None
        usage = {}
        for item in (_CounterItem * count.value).from_buffer(buffer):
            if item.status not in (0, 1) or not item.name.startswith("pid_"):
                continue
            pid = int(item.name.split("_", 2)[1])
            if pid in pids:
                usage[pid] = usage.get(pid, 0) + item.value
        return sum(usage.values()) // MIB if partial or usage.keys() == pids else None

    def simulation_mib(self):
        """An open application alone is not evidence of GPU work."""
        try:
            import psutil
        except ImportError:
            return None
        try:
            pids = {p.pid for p in psutil.process_iter(["name"])
                    if (p.info["name"] or "").lower() in SIMULATORS}
            return self._dedicated(pids, partial=True)
        except (psutil.Error, OSError, ValueError):
            return None

    def sample(self, pids=()):
        data = dict(total_mib=None, free_mib=None, utilization=None, worker_mib=None)
        if not self._nv:
            return data
        memory, utilization = (ct.c_uint64 * 3)(), (ct.c_uint32 * 2)()
        try:
            if not self._nv.nvmlDeviceGetMemoryInfo(self._gpu, ct.byref(memory)):
                data.update(total_mib=memory[0] // MIB, free_mib=memory[1] // MIB)
            if not self._nv.nvmlDeviceGetUtilizationRates(self._gpu, ct.byref(utilization)):
                data["utilization"] = utilization[0]
            own = self._dedicated(set(pids))
            if own is not None and own <= (memory[0] - memory[1]) // MIB:
                data["worker_mib"] = own
        except (AttributeError, OSError, ValueError):
            pass
        return data

    def close(self):
        if self._pdh:
            self._pdh.PdhCloseQuery(self._query)
            self._pdh = None
        if self._nv:
            self._nv.nvmlShutdown()
            self._nv = None


@dataclass(frozen=True)
class Decision:
    limit: int
    emergency: bool = False
    reason: str = ""
    shared: bool = False
    hold: bool = False


class Policy:
    """Return process limits. The scheduler owns worker lifetime, pause and retries."""

    def __init__(self):
        self._samples = deque()
        self._recover_at = self._expand_at = float("-inf")
        self._workers = 0
        self._peak = 0
        self.simulation_active = False
        self._sim_since = None
        self._sim_until = 0

    def decide(self, memory, *, now, workers, backlog, active=0, heavy=False,
               reserve_mib=5120, max_workers=2, dual_verified=False, shared_verified=False,
               primary_peak_mib=10752, secondary_peak_mib=12288, strategy="balanced", simulation_link=False):
        total, free = memory.get("total_mib"), memory.get("free_mib")
        own, util = memory.get("worker_mib"), memory.get("utilization")
        if not simulation_link:
            self.simulation_active = False
            self._sim_since = None
            self._sim_until = 0
        if workers != self._workers:
            self._workers = workers
            self._samples.clear()
            if workers == 1:
                self._expand_at = max(self._expand_at, now + 2)
        if not total or free is None or not 0 <= free <= total:
            self._samples.clear()
            self._expand_at = now + 30
            if self.simulation_active:
                self._sim_until = now + 30
            return Decision(0, reason="无法获取显存，等待恢复")

        # A drop in free VRAM alone can be our own model loading.
        spike = False
        if not workers:
            own = 0
            # A retired worker's large document peak is not a cold-start requirement.
            self._peak = 0
        if own is not None and 0 <= own <= total - free and (not workers or own):
            external = total - free - own
            while self._samples and now - self._samples[0][0] > 2.5:
                self._samples.popleft()
            spike = any(external - previous >= 1024 for _, previous in self._samples)
            if not self._samples or now - self._samples[-1][0] >= 1 or external != self._samples[-1][1]:
                self._samples.append((now, external))
            if workers == 1:
                self._peak = max(self._peak, own)
        else:
            self._samples.clear()

        primary = max(primary_peak_mib, self._peak)
        reserve = max(reserve_mib, 4096)
        if strategy in ("low", "simulation"):
            shared_verified = dual_verified = False
        if strategy == "simulation":
            reserve = max(reserve, 8192)
            if spike and workers:
                self._recover_at = now + 30
                return Decision(0, True, "仿真优先，检测到外部显存需求增长")
        if simulation_link:
            simulation = memory.get("simulation_mib")
            pressure = simulation is not None and (simulation >= 1024 or
                       (simulation >= 256 and (spike or free < reserve + 2048)))
            if pressure:
                if self._sim_since is None:
                    self._sim_since = now
                self._sim_until = now + 30
            else:
                self._sim_since = None
                if self.simulation_active and (simulation is None or spike or free < reserve
                        or (not workers and (free < primary + reserve or (util or 0) >= 90))):
                    self._sim_until = now + 30
            self.simulation_active = now < self._sim_until
            if self.simulation_active:
                reason = "检测到仿真显存占用，暂停调度" if pressure else "等待仿真显存稳定"
                if free <= 2048 or (pressure and now - self._sim_since >= 2):
                    return Decision(0, True, reason)
                return Decision(workers if free >= reserve else 0, reason=reason, hold=True)
        if free < 4096 or (workers < 2 and free < reserve):
            self._recover_at = now + 30
            return Decision(0, free <= 2048, "显存紧张，优先其他程序")
        if spike and (not workers or (workers == 1 and not active)):
            self._recover_at = now + 30
            return Decision(0, reason="外部显存需求增长，释放空闲实例")
        if not workers and (free < primary + reserve or (util or 0) >= 90):
            self._recover_at = now + 30
            return Decision(0, reason="等待 GPU 资源充足")
        if now < self._recover_at:
            return Decision(0, reason="等待显存持续稳定")
        if spike or free < reserve:
            self._expand_at = now + 30
            return Decision(1, reason="外部显存需求增长，限制并发")
        if heavy or not workers or now < max(self._expand_at, self._recover_at + 2):
            return Decision(1)
        if workers == 2:
            return Decision(2 if dual_verified and max_workers == 2 else 1)
        if not self._samples or util is None or util >= 90 or not backlog:
            return Decision(1)
        # Reserve room for the first worker to reach its peak again.
        budget = free - reserve - max(primary - own, 0)
        minimum = 2 if strategy == "fast" else 4
        if dual_verified and max_workers == 2 and active + backlog >= minimum and budget >= secondary_peak_mib:
            return Decision(2)
        return Decision(1, shared=shared_verified and active + backlog >= 2 and budget >= 2048)
