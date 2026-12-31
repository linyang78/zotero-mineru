"""Read GPU 0 on this Windows workstation without opening a CUDA context."""

import ctypes as ct
import hashlib
import uuid
from collections import deque
from dataclasses import dataclass

MIB = 1024**2


class _GPUProcess(ct.Structure):
    _fields_ = [("pid", ct.c_uint32), ("used", ct.c_uint64),
                ("gpu_instance", ct.c_uint32), ("compute_instance", ct.c_uint32)]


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

    def _dedicated(self, pids, *, adapter=None):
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
            if pid not in pids or item.value < 0:
                continue
            if adapter is not None:
                # GPU Process Memory may include other display adapters for the same PID.
                fields = item.name.split("_")
                if len(fields) != 7 or fields[2] != "luid" or fields[5] != "phys":
                    continue
                luid = int(fields[3], 16) << 32 | int(fields[4], 16)
                node = int(fields[6])
                if luid != adapter[0] or not 0 <= node < 32 or not adapter[1] & (1 << node):
                    continue
            usage[pid] = usage.get(pid, 0) + item.value
        return sum(usage.values()) // MIB if usage.keys() == pids else None

    def _processes(self, kind):
        read = getattr(self._nv, "nvmlDeviceGet" + kind + "RunningProcesses_v3")
        count = ct.c_uint32(64)
        for _ in range(3):
            items = (_GPUProcess * count.value)()
            status = read(self._gpu, ct.byref(count), items)
            if not status:
                return {p.pid: None if p.used == 2**64 - 1 else p.used // MIB
                        for p in items[:count.value] if p.pid}
            if status != 7 or count.value > 32768:  # NVML_ERROR_INSUFFICIENT_SIZE
                break
            count.value += 16
        raise OSError("GPU process counters unavailable")

    def _adapter(self):
        # Match the NVML UUID to the Windows counter LUID without creating a CUDA context.
        if hasattr(self, "_adapter_id"):
            return self._adapter_id
        name = ct.create_string_buffer(128)
        cuda = ct.WinDLL("nvcuda.dll", winmode=0x800)
        count, device = ct.c_int(), ct.c_int()
        if (self._nv.nvmlDeviceGetUUID(self._gpu, name, len(name)) or cuda.cuInit(0)
                or cuda.cuDeviceGetCount(ct.byref(count))):
            return None
        for index in range(count.value):
            raw = ct.create_string_buffer(16)
            if cuda.cuDeviceGet(ct.byref(device), index) or cuda.cuDeviceGetUuid(raw, device):
                continue
            if name.value.decode().lower() != "gpu-" + str(uuid.UUID(bytes=raw.raw)):
                continue
            luid, mask = ct.c_uint64(), ct.c_uint32()
            if not cuda.cuDeviceGetLuid(ct.byref(luid), ct.byref(mask), device) and mask.value:
                self._adapter_id = (luid.value, mask.value)
                return self._adapter_id
        return None

    @staticmethod
    def _owned_pids():
        import psutil
        try:
            service = psutil.Process()
            return {service.pid, *(p.pid for p in service.children(recursive=True))}
        except psutil.Error as exc:
            raise OSError("Worker identity unavailable") from exc

    def external_compute_mib(self, pids=()):
        """Exclude graphics contexts and this service's worker and calibration processes."""
        if not self._nv:
            return None
        try:
            compute = self._processes("Compute")
            if not compute:
                return 0
            others = compute.keys() - self._processes("Graphics").keys() - set(pids)
            if not others:
                return 0
            others -= self._owned_pids()
            if all(compute[pid] is not None for pid in others):
                return sum(compute[pid] for pid in others)
            adapter = self._adapter()
            if adapter is not None:
                return self._dedicated(others, adapter=adapter)
        except (AttributeError, ImportError, OSError, ValueError):
            pass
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
        self._pressure_since = None
        self._yield_until = 0

    def decide(self, memory, *, now, workers, backlog, active=0, heavy=False,
               reserve_mib=5120, max_workers=2, dual_verified=False, shared_verified=False,
               primary_peak_mib=10752, secondary_peak_mib=12288, strategy="balanced", simulation_link=False):
        total, free = memory.get("total_mib"), memory.get("free_mib")
        own, util = memory.get("worker_mib"), memory.get("utilization")
        if not simulation_link:
            self.simulation_active = False
            self._pressure_since = None
            self._yield_until = 0
        if workers != self._workers:
            self._workers = workers
            self._samples.clear()
            if workers == 1:
                self._expand_at = max(self._expand_at, now + 2)
        if not total or free is None or not 0 <= free <= total:
            self._samples.clear()
            self._expand_at = now + 30
            if self.simulation_active:
                self._yield_until = now + 30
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
                return Decision(0, True, "显存优先，检测到外部显存需求增长")
        if simulation_link:
            compute = memory.get("compute_mib")
            pressure = compute is not None and (compute >= 1024 or
                       (compute >= 256 and (spike or free < reserve + 2048)))
            if pressure:
                if self._pressure_since is None:
                    self._pressure_since = now
                self._yield_until = now + 30
            else:
                self._pressure_since = None
                if self.simulation_active and (spike or free < reserve
                        or (not workers and (free < primary + reserve or (util or 0) >= 90))):
                    self._yield_until = now + 30
            self.simulation_active = now < self._yield_until
            if self.simulation_active:
                reason = "检测到其他计算任务占用显存，暂停调度" if pressure else "等待其他计算任务的显存占用稳定"
                if free <= 2048 or (pressure and now - self._pressure_since >= 2):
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
