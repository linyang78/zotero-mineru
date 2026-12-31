"""Read-only service check. Never starts a server or reads its access token."""

import hashlib
import json
from http.client import HTTPConnection, HTTPException
from pathlib import Path


def service_build():
    root = Path(__file__).resolve().parent
    digest = hashlib.sha256()
    for name in ("server.py", "engine.py", "caj.py", "agentero/bridge.py", "status.py",
                 "scheduler.py", "gpu_policy.py", "gpu_worker.py", "doc_cost.py", "cloud.py"):
        digest.update(hashlib.sha256((root / name).read_bytes()).digest())
    return digest.hexdigest()[:16]


def describe(data):
    if data.get("engine") != "lmdeploy" or data.get("status") not in ("ok", "stopping"):
        raise ValueError("端口响应不属于预期的 MinerU 服务。")
    lines = [f'Zotero MinerU  ·  {data["gpu"]}  ·  LMDeploy']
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
    if scheduler:
        memory = scheduler["memory"]
        reason = scheduler.get("reason")
        lines.append(f'服务 {scheduler.get("server_version", "旧版")}  ·  调度 {scheduler["mode"]}  ·  '
                     f'GPU 实例 {len(scheduler["workers"])}  ·  空闲卸载 {scheduler["idle_seconds"]} 秒'
                     + (f"  ·  {reason}" if reason else ""))
        if memory.get("free_mib") is not None:
            lines.append(f'可用显存 {memory["free_mib"]} MiB  ·  推理进程 '
                         f'{memory["worker_mib"] if memory["worker_mib"] is not None else "未知"} MiB')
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
