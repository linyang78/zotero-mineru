"""Language selection for the standalone Tk application. Service messages stay unchanged on the wire."""
import ctypes
import os
import re
from pathlib import Path
from tempfile import NamedTemporaryFile

PREFERENCE = Path.home() / ".mineru-local" / "desktop-language"
LANGUAGES = {"auto": "System", "zh": "简体中文", "en": "English"}


def selected_language():
    try:
        choice = PREFERENCE.read_text(encoding="ascii").strip()
    except (OSError, UnicodeError):
        return "auto"
    return choice if choice in LANGUAGES else "auto"


def save_language(choice):
    if choice not in LANGUAGES:
        raise ValueError(choice)
    PREFERENCE.parent.mkdir(parents=True, exist_ok=True)
    temp = NamedTemporaryFile(dir=PREFERENCE.parent, delete=False)
    path = Path(temp.name)
    try:
        with temp:
            temp.write(choice.encode("ascii"))
        path.replace(PREFERENCE)
    finally:
        path.unlink(missing_ok=True)


def system_language():
    if os.name == "nt" and ctypes.windll.kernel32.GetUserDefaultUILanguage() & 0x3FF == 4:
        return "zh"
    return "en"


# Normalize messages from older services without claiming they monitor all compute processes.
LEGACY = {
    "检测到仿真显存占用，暂停调度": "旧版联动已暂停调度",
    "等待仿真显存稳定": "旧版联动正在等待显存稳定",
    "仿真让出": "旧版联动正在让出显存",
    "仿真优先时不保留预热模型。": "显存优先时不保留预热模型。",
    "仿真联动期间暂不支持校准。": "让出显存期间暂不支持校准。",
    "仿真优先，检测到外部显存需求增长": "显存优先，检测到外部显存需求增长",
}

# Stable replies from the command-line client and the Windows service.
EN = {
    "等待预热": "Waiting to prewarm",
    "正在预热": "Prewarming",
    "检测到其他计算任务占用显存，暂停调度": "Other compute workloads are using VRAM. Scheduling paused.",
    "等待其他计算任务的显存占用稳定": "Waiting for VRAM use by other compute workloads to stabilize",
    "显存优先，检测到外部显存需求增长": "VRAM first. External VRAM demand is increasing.",
    "旧版联动已暂停调度": "Legacy monitoring paused scheduling",
    "旧版联动正在等待显存稳定": "Legacy monitoring is waiting for VRAM usage to stabilize",
    "旧版联动正在让出显存": "Legacy monitoring is yielding VRAM",
    "请在本地队列空闲且未暂停时预热。": "Wait until the local queue is idle and not paused.",
    "显存优先时不保留预热模型。": "VRAM first does not keep a warm model.",
    "让出显存期间暂不支持校准。": "Calibration is unavailable while yielding VRAM.",
    "预热需要本地 GPU 服务 2.2.0 或以上版本。": "Prewarming requires local GPU service 2.2.0 or later.",
    "此任务的记录损坏，已阻止重复提交。请先核对任务记录。": "This job record is damaged. Check the job history before submitting again.",
    "正在校准": "Calibrating",
    "正在校准 GPU": "Calibrating the GPU",
    "正在校准 GPU，请完成或取消校准后再操作。": "Finish or cancel calibration first.",
    "请等待 GPU 校准结束。": "Wait for GPU calibration to finish.",
    "请先完成任务并释放 GPU。": "Finish pending work and release the GPU first.",
    "空闲显存不足，暂时无法校准。": "Insufficient free VRAM for calibration.",
    "只能置顶等待中的任务。": "Only queued tasks can be prioritized.",
    "只能取消未完成的本地任务。": "Only unfinished local tasks can be canceled.",
    "已取消本地识别。": "Local processing canceled.",
    "云端任务状态不明，已阻止重复上传，请在官网核对。": "Cloud status unknown. Check the provider before resubmitting. Duplicate upload blocked.",
    "源文件已变化，请核对后作为新文件提交。": "Source changed. Review and submit it as a new file.",
    "原文件不可用，请检查源文件。": "Source file unavailable.",
    "无法确认上次上传是否完成，请在官网核对。": "Upload unconfirmed. Check your MinerU account.",
    "此任务无法重试或重新识别。": "This job cannot be retried or reprocessed.",
    "无法保存任务记录，请检查本机磁盘。": "Cannot save job history. Check the disk.",
    "请重新核对云端任务和源文件。": "Review the cloud job and source file again.",
    "轻量云端": "Cloud only", "正在取消": "Canceling",
    "查询云端进度": "Checking cloud progress",
    "轻量版不支持 GPU 调度。": "GPU controls require the local edition.",
    "官方 API 请求超时，请先核对云端记录，避免重复提交。": "Cloud request timed out. Check the remote task before retrying.",
    "请先安装 CAJ 转换器。": "Install the CAJ converter first.",
    "轻量版不支持本地识别，请安装本地版或明确选择官方云端。": "Install the GPU service or select MinerU Cloud explicitly.",
    "已取消本地等待。已上传的云端任务可能继续计费，请在官网核对。": "Stopped waiting locally. Check MinerU for uploaded jobs that may still be billed.",
    "已提交": "Submitted", "状态未知": "Status unknown", "识别失败": "Recognition failed",
    "已复用": "Reused", "已完成": "Completed", "待识别": "Pending", "未提交": "Not submitted",
    "正在提交": "Submitting", "排队中": "Queued", "失败": "Failed", "中止": "Stopped",
    "批次中止": "Batch stopped", "待估算": "Pending estimate", "空闲": "Idle", "暂停": "Paused",
    "释放中": "Releasing", "加载中": "Loading", "识别中": "Processing", "推理中": "Running",
    "均衡": "Balanced", "单实例": "Single worker", "双实例": "Two workers",
    "共享并发": "Shared model", "等待资源": "Waiting for resources", "休眠": "Sleeping",
    "普通": "Text", "长文档": "Long document", "扫描": "Scan", "图文": "Illustrated",
    "公式密集": "Equation-heavy", "正在加载模型": "Loading model", "复杂文档独占": "Complex document in exclusive mode",
    "文档预处理": "Preparing document", "队列已暂停": "Queue paused", "调度异常，已暂停": "Scheduler error, queue paused",
    "等待显存恢复": "Waiting for VRAM", "无法获取显存，等待恢复": "Waiting for VRAM telemetry",
    "显存紧张，优先其他程序": "Low VRAM, yielding to other applications",
    "外部显存需求增长，释放空闲实例": "Releasing idle workers for other applications",
    "等待 GPU 资源充足": "Waiting for GPU capacity", "等待显存持续稳定": "Waiting for VRAM to stabilize",
    "外部显存需求增长，限制并发": "Reducing concurrency for other applications",
    "GPU 工作进程已退出，显存读数不可用。队列已暂停，需手动继续。": "Workers exited. VRAM reading unavailable. Resume manually.",
    "GPU 工作进程已退出，工作进程显存 0 MiB。队列已暂停，需手动继续。": "Workers exited. Worker VRAM 0 MiB. Resume manually.",
    "显存正在释放，请等工作进程退出。": "Wait for the workers to exit before resuming.",
    "调度设置无效。": "Invalid scheduler settings.",
    "本机访问令牌无效，请核对服务与当前用户。": "Invalid local token. Check the service and Windows account.",
    "找不到任务或服务接口，请检查服务后重新提交。": "Job or endpoint missing. Check the service and resubmit.",
    "本机服务正在停止，请稍后重试。": "The local service is stopping. Try again later.",
    "服务正在停止，暂不接受新任务。": "Service shutting down. New tasks are on hold.",
    "18765 端口已被其他程序占用。": "Another program is using port 18765.",
    "服务未启动，请运行 start.cmd。": "Service offline. Run start.cmd.",
    "服务启动失败，请运行 start.cmd 查看错误。": "Startup failed. Run start.cmd for diagnostics.",
    "旧版服务不支持调度控制，请在空闲时重启服务。": "Upgrade the service and restart it when idle to enable controls.",
    "调度服务未返回有效状态，请核对后再操作。": "Invalid scheduler response. Check the service first.",
    "队列未暂停，无法确认已让出 GPU。请核对当前服务状态。": "Queue is active. GPU release is unconfirmed. Check status.",
    "等待超时，未确认 GPU 工作进程已退出。请查看服务状态。": "Timed out waiting for workers to exit. Check status.",
    "服务返回的任务编号不匹配。": "The returned job ID did not match.",
    "服务返回的解析方式不匹配。": "The returned provider did not match.",
    "服务未返回有效的任务编号。": "Missing or invalid job ID.",
    "无法识别服务返回的任务状态。": "Unknown job status.",
    "服务未返回有效的 Markdown 结果路径。": "Invalid Markdown output path.",
    "本机服务连接中断或超时，请检查服务后重新提交。": "Connection lost or timed out. Check the local service and resubmit.",
    "当前服务不支持官方云端，请先启动新版服务。": "Start the updated local service to use MinerU Cloud.",
    "无法保存调度设置。": "Could not save scheduler settings.",
    "调度状态不完整，正在等待服务刷新。": "Incomplete scheduler status. Waiting for the next update.",
    "未知控制指令。": "Unknown scheduler command.",
    "任务不存在，服务重启后请重新提交。": "Job missing. Resubmit it after restarting the service.",
    "需要本机访问令牌": "Local access token required.",
    "请选择本地 Advanced / Standard 或官方云端 VLM。": "Choose a local mode or MinerU Cloud.",
    "需要本机 PDF 或 CAJ 文件的绝对路径，大小不能超过 512 MiB。": "Use a local PDF or CAJ file up to 512 MiB.",
    "文件为空。": "Empty file.", "文件超过 512 MiB。": "File exceeds 512 MiB.",
    "同一文档已在另一模式处理中，请完成后直接复用。": "Already processing in another mode. Reuse the result when ready.",
    "未知解析方式。": "Unknown processing mode.",
    "云端 VLM 不接受本地 Standard 档位。": "The local Standard tier is unavailable in cloud mode.",
    "未识别到正文，请检查文档和页码。": "No text found. Check the document and page range.",
    "PDF 没有可识别的页面。": "No readable PDF pages.",
    "请在项目目录运行 install-caj.ps1 安装 CAJ 转换器。": "Run install-caj.ps1 in the project to install the CAJ converter.",
    "CUDA 不可用，已停止。请检查 NVIDIA 驱动和 GPU 版 PyTorch。": "CUDA unavailable. Check your NVIDIA driver and GPU build of PyTorch.",
    "请关闭远端 VLM 和大模型辅助处理。": "Disable the remote VLM and LLM assistance for local processing.",
    "GPU 工作进程意外退出": "GPU worker exited unexpectedly", "提交到 GPU 失败": "GPU submission failed",
    "文件为空或超过 512 MiB。": "File is empty or larger than 512 MiB.",
    "文件在读取期间发生变化，请重新提交。": "File changed while reading. Resubmit it.",
    "请先在 desktop.cmd 中设置 MinerU 官方 API Token。": "Set a MinerU API token using Cloud token.",
    "无法使用当前 Windows 账户保护或读取 Token。": "Windows could not protect or read the token.",
    "请输入有效的 MinerU 官方 API Token。": "Enter a valid MinerU API token.",
    "未配置或无法读取官方 Token，请在 desktop.cmd 中设置。": "Missing or unreadable token. Use Cloud token to configure it.",
    "等待云端提交": "Waiting to submit", "本地预检 PDF": "Checking PDF locally",
    "申请官方上传地址": "Requesting an upload URL", "上传 PDF 至 MinerU 官方云端": "Uploading PDF to MinerU Cloud",
    "云端排队": "Queued in the cloud", "云端解析中": "Cloud processing", "下载并校验云端结果": "Downloading and checking results",
    "官方 Token 无效": "Invalid cloud token", "官方 Token 已过期": "Cloud token expired",
    "官方 Token 无效、已过期或没有权限，请重新配置。": "The cloud token is invalid, expired or unauthorized. Update it.",
    "官方 API 限流，请稍后重试。": "Cloud rate limit reached. Try again later.",
    "今日云端解析额度已用完": "Daily cloud quota reached", "云端队列已满": "Cloud queue full",
    "文件超过云端大小限制": "File exceeds the cloud size limit", "文件超过云端页数限制": "File exceeds the cloud page limit",
    "官方云端限 200 页、200 MB，请改用本地识别或拆分 PDF。": "Cloud limit: 200 pages and 200 MB. Use local mode or split the PDF.",
    "等待云端超时，请先在官网核对任务，避免重复提交。": "Timed out. Check the cloud job before retrying.",
    "官方 API 网络请求失败，请先核对云端记录，避免重复提交。": "Network request failed. Check the cloud job before retrying.",
    "云端处理失败，请核对文件、网络及官方任务记录。": "Check the file, network and cloud job history.",
    "官方存储地址无效。": "Invalid cloud storage address.",
    "拒绝非官方存储地址，请核对 MinerU API 文档。": "Unrecognized storage address. Check the MinerU API documentation.",
    "官方 API 响应格式异常。": "Invalid cloud API response.",
    "官方 API 缺少任务数据。": "Missing cloud job data.",
    "云端返回空白 Markdown。": "The cloud returned empty Markdown.",
    "官方 API 未返回有效的 JSON。": "The cloud API returned invalid JSON.",
    "官方 API 请求失败，请检查额度、令牌和文件。": "Cloud API request failed. Check quota, token and file.",
    "云端压缩包展开后过大。": "Expanded cloud results exceed the size limit.",
    "云端结果中未找到唯一的 Markdown。": "Expected one Markdown file in cloud results.",
    "无法校验或保存云端结果包。": "Could not verify or save cloud results.",
    "拒绝压缩包中的不安全路径或链接。": "Unsafe archive path or link rejected.",
    "云端结果目录异常。": "Invalid cloud results directory.",
    "官方 API 返回的批次或上传链接无效。": "The cloud API returned an invalid batch or upload URL.",
    "云端 PDF 上传失败，请检查网络。": "PDF upload failed. Check your connection.",
    "云端结果批次不匹配。": "Cloud batch ID mismatch.",
    "云端结果与提交的文档不匹配。": "Cloud results did not match the submitted document.",
    "官方云端解析失败或返回未知状态，请核对官方任务记录。": "Cloud parsing failed or returned an unknown status. Check your cloud job.",
    "官方结果缺少对应文档编号。": "Missing document ID in cloud results.",
    "云端结果下载失败。": "Cloud results download failed.",
    "云端结果包过大。": "Cloud results exceed the size limit.",
}


class Language:
    def __init__(self, choice):
        self.code = system_language() if choice == "auto" else choice

    def __call__(self, zh, en):
        return zh if self.code == "zh" else en

    def message(self, raw):
        parts = (LEGACY.get(s, s) for s in raw.split(" · "))
        return " · ".join(parts if self.code == "zh" else map(self._part, parts))

    @staticmethod
    def _part(part):
        if part in EN:
            return EN[part]
        if match := re.fullmatch(r"第 (\d+) 位", part):
            return f"#{match[1]}"
        if match := re.fullmatch(r"(\d+) 页", part):
            return match[1] + (" page" if match[1] == "1" else " pages")
        if match := re.fullmatch(r"(预计识别 )?(?:(\d+) 分 )?([\d.]+) 秒", part):
            return ("Estimated " if match[1] else "") + (f"{match[2]} min " if match[2] else "") + match[3] + " s"
        if match := re.fullmatch(r"本机服务响应格式错误（HTTP (\d+)）。", part):
            return f"Invalid local service response (HTTP {match[1]})."
        if match := re.fullmatch(r"官方 API 返回 HTTP (\d+)。", part):
            return f"Cloud API returned HTTP {match[1]}."
        for message, translated in (
            ("TurboMind CUDA 加载失败，请运行 setup.ps1。", "TurboMind CUDA failed to load. Run setup.ps1. "),
            ("CAJ 转换失败或有字符缺失，请从原阅读器导出 PDF。", "CAJ conversion failed or lost characters. Export a PDF from your reader. "),
            ("GPU 进程退出，退出码 ", "GPU worker exited with code "),
        ):
            if part.startswith(message):
                return translated + part[len(message):]
        return part
