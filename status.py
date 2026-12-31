"""Read-only service check. Never starts a server or reads its access token."""

import hashlib
import json
import re
from http.client import HTTPConnection, HTTPException
from pathlib import Path


def identity(root):
    path = root / ".local" / "installation-id"
    value = path.read_text("ascii").strip() if path.is_file() else ""
    return value if re.fullmatch("[0-9a-f]{32}", value) else ""


def check_health(info, root):
    if not isinstance(info, dict) or (info.get("engine") != "lmdeploy" and not (
            info.get("engine") == "cloud" and info.get("edition") == "cloud" and info.get("api_version") == 1)):
        raise ValueError("18765 端口已被其他程序占用。")
    if info.get("status") == "stopping":
        raise ValueError("本机服务正在停止，请稍后重试。")
    if (info.get("status") != "ok" or not isinstance(info.get("gpu"), str) or not info["gpu"]
            or not re.fullmatch("[0-9a-f]{16}", str(info.get("build", "")))):
        raise ValueError("无法验证 18765 端口上的服务。")
    if "api_version" in info:
        if type(info["api_version"]) is not int or info["api_version"] != 1:
            raise ValueError("本机服务 API 版本不兼容。")
        expected = identity(root)
        if not expected or info.get("install_id") != expected:
            raise ValueError("运行中的服务不属于此安装目录。")
    elif "install_id" in info or identity(root):
        raise ValueError("无法验证旧版服务的安装目录。")


def service_build():
    root = Path(__file__).resolve().parent
    digest = hashlib.sha256()
    for name in ("server.py", "engine.py", "job_store.py", "review_pages.py", "semantic.py", "caj.py", "agentero/bridge.py", "status.py",
                 "scheduler.py", "gpu_policy.py", "gpu_worker.py", "doc_cost.py", "cloud.py"):
        digest.update(hashlib.sha256((root / name).read_bytes()).digest())
    return digest.hexdigest()[:16]


def describe(data):
    if data.get("engine") not in ("lmdeploy", "cloud") or data.get("status") not in ("ok", "stopping"):
        raise ValueError("端口响应不属于预期的 MinerU 服务。")
    light = data["engine"] == "cloud"
    lines = ["Zotero MinerU  ·  轻量云端" if light else f'Zotero MinerU  ·  {data["gpu"]}  ·  LMDeploy']
    if "api_version" in data:
        seconds = data["service_idle_seconds"]
        idle = f"{seconds} 秒后退出" if seconds else "保持运行"
        lines.append(f'服务 API {data["api_version"]}  ·  活动客户端 {data["clients"]}  ·  空闲时{idle}')
    if "queue" not in data:
        return lines + ["旧版服务在线，无法确认队列是否空闲或已加载哪个版本。"]
    q = data["queue"]
    cloud = data.get("cloud")
    if cloud:
        key = "已配置（状态查询不调用云端）" if cloud["configured"] else "未配置"
        lines.append(f'官方云端 VLM  ·  Token {key}  ·  云端排队 {cloud["queued"]}  ·  云端运行 {cloud["running"]}')
    state = "正在停止" if data["status"] == "stopping" else ("空闲" if data["idle"] else "忙碌")
    version = "与项目一致" if data["build"] == service_build() else "与项目不同，请在空闲时重启"
    scheduler = data.get("scheduler")
    if light:
        lines.append(f'服务 {scheduler["server_version"]}  ·  CAJ 转换器' + ("已安装" if data["caj"] else "未安装"))
    elif scheduler:
        memory = scheduler["memory"]
        reason = scheduler.get("reason")
        lines.append(f'服务 {scheduler.get("server_version", "旧版")}  ·  调度 {scheduler["mode"]}  ·  '
                     f'GPU 实例 {len(scheduler["workers"])}  ·  空闲卸载 {scheduler["idle_seconds"]} 秒'
                     + (f"  ·  {reason}" if reason else ""))
        if memory.get("free_mib") is not None:
            lines.append(f'可用显存 {memory["free_mib"]} MiB  ·  推理进程 '
                         f'{memory["worker_mib"] if memory["worker_mib"] is not None else "未知"} MiB')
        if "prewarm" in scheduler:
            lines.append(f'预热 {scheduler["prewarm"]}  ·  生效保温 {scheduler["effective_idle_seconds"]} 秒'
                         + ('  ·  正在为仿真让出资源' if scheduler["simulation_active"] else ''))
    return lines + [
        f'{state}  ·  准备中 {q["preparing"]}  ·  排队 {q["queued"]}  ·  运行 {q["running"]}',
        f'启动于 {data["started_at"]}  ·  服务代码 {data["build"]}（{version}）',
    ]


if __name__ == "__main__":
    conn = HTTPConnection("127.0.0.1", 18765, timeout=3)
    try:
        conn.request("GET", "/health")
        response = conn.getresponse()
        if response.status != 200:
            raise SystemExit(f"状态请求失败，HTTP {response.status}。")
        print(*describe(json.load(response)), sep="\n")
    except (OSError, HTTPException, ValueError, TypeError, AttributeError, KeyError):
        raise SystemExit("无法读取本机 MinerU 状态，请检查服务和 18765 端口。") from None
    finally:
        conn.close()
