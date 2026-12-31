"""Submit local paths to the loopback service. Only explicit cloud jobs allow upload."""

import argparse
import math
import subprocess
import sys
import time
from collections import deque
from contextlib import suppress
from pathlib import Path
from uuid import uuid4

import httpx

from engine import ROOT, TOKEN
from status import check_health

SERVICE = "http://127.0.0.1:18765"


def authorization():
    return {"Authorization": "Bearer " + TOKEN.read_text(encoding="ascii").strip()}


def response_data(response):
    if response.status_code in (401, 403):
        raise RuntimeError("本机访问令牌无效，请核对服务与当前用户。")
    if response.status_code == 404:
        raise RuntimeError("找不到任务或服务接口，请检查服务后重新提交。")
    try:
        data = response.json()
    except ValueError:
        data = None
    if not isinstance(data, dict):
        raise RuntimeError(f"本机服务响应格式错误（HTTP {response.status_code}）。")
    if not response.is_success:
        message = data.get("detail") or f"HTTP {response.status_code}"
        if response.status_code in (400, 422):
            raise ValueError(message)
        raise RuntimeError(message)
    return data


def stop():
    try:
        with httpx.Client(base_url=SERVICE, trust_env=False) as client:
            info = response_data(client.get("/health"))
            check_health(info, ROOT)
            params = {"install_id": info["install_id"]} if "install_id" in info else {}
            response_data(client.post("/stop", params=params, headers=authorization()))
    except (FileNotFoundError, httpx.ConnectError):
        return
    except (OSError, httpx.HTTPError, RuntimeError, ValueError) as exc:
        raise SystemExit(str(exc)) from None


def documents(paths):
    for path in paths:
        if path.is_dir():
            yield from sorted(p for p in path.rglob("*") if p.is_file() and p.suffix.lower() in (".pdf", ".caj"))
        else:
            yield path


def connect(client, *, start=False):
    process = None
    for attempt in range(30):
        try:
            info = response_data(client.get("/health", timeout=3))
            check_health(info, ROOT)
            return info
        except ValueError as exc:
            raise RuntimeError(str(exc)) from None
        except httpx.TimeoutException:
            raise RuntimeError("本机服务响应超时，请检查 18765 端口。") from None
        except httpx.ConnectError:
            if not start:
                raise RuntimeError("服务未启动，请运行 start.cmd。") from None
            if process is None:
                process = subprocess.Popen(
                    [ROOT / ".venv/Scripts/python.exe", "-B", "-X", "utf8", "-u", "server.py"],
                    cwd=ROOT, creationflags=subprocess.CREATE_NO_WINDOW,
                    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            # A simultaneous starter may already own the listening socket.
            elif attempt >= 8 and process.poll() is not None:
                break
            time.sleep(.5)
    raise RuntimeError("服务启动失败或超时，请运行 start.cmd 查看错误。")


def heartbeat(client_id, active=True):
    with httpx.Client(base_url=SERVICE, trust_env=False, timeout=3) as client:
        if connect(client).get("api_version") == 1:
            payload = {"client_id": client_id, "active": active}
            return response_data(client.post("/heartbeat", json=payload, headers=authorization()))


def duration(seconds):
    if type(seconds) not in (float, int) or not math.isfinite(seconds) or seconds <= 0:
        return "待估算"
    minutes, seconds = divmod(math.ceil(seconds), 60)
    return f"{minutes} 分 {seconds} 秒" if minutes else f"{seconds} 秒"


def release_note(state):
    memory = state.get("memory")
    if state.get("calibration") == "running" or state.get("prewarm") in ("queued", "running"):
        return None
    if state.get("paused") is not True or state.get("workers") != [] or not isinstance(memory, dict):
        return None
    owned = memory.get("worker_mib", -1)
    if owned is not None and (type(owned) not in (float, int) or owned != 0):
        return None
    usage = "显存读数不可用" if owned is None else "工作进程显存 0 MiB"
    return f"GPU 工作进程已退出，{usage}。队列已暂停，需手动继续。"


def control(action=None, **settings):
    with httpx.Client(base_url=SERVICE, trust_env=False, timeout=15 if action else 3) as client:
        info = connect(client)
        if not action:
            return info
        if info.get("edition") == "cloud" and (action != "configure" or set(settings) != {"service_idle_seconds"}):
            raise ValueError("轻量版不支持 GPU 调度。")
        if not isinstance(info.get("scheduler"), dict):
            raise RuntimeError("旧版服务不支持调度控制，请在空闲时重启服务。")
        if action == "prewarm" and "prewarm" not in info["scheduler"]:
            raise ValueError("预热需要本地 GPU 服务 2.2.0 或以上版本。")
        result = response_data(client.post("/control", json={"action": action, **settings}, headers=authorization()))
        if not isinstance(result.get("scheduler"), dict) or not result["scheduler"].get("mode"):
            raise RuntimeError("调度服务未返回有效状态，请核对后再操作。")
        if action != "release":
            return result
        # The POST acknowledges the command before the worker has necessarily exited.
        deadline = time.monotonic() + 30
        while True:
            result = connect(client)
            state = result.get("scheduler")
            if not isinstance(state, dict) or state.get("paused") is not True:
                raise RuntimeError("队列未暂停，无法确认已让出 GPU。请核对当前服务状态。")
            if release_note(state):
                return result
            if time.monotonic() >= deadline:
                raise RuntimeError("等待超时，未确认 GPU 工作进程已退出。请查看服务状态。")
            time.sleep(.5)


def batch(paths, tier, report, *, provider="local"):
    if provider not in ("local", "cloud") or (provider == "cloud" and tier != "advanced"):
        raise ValueError("请选择本地 Advanced / Standard 或官方云端 VLM。")
    failed = 0
    waiting, pending = deque(paths), deque()
    with httpx.Client(base_url=SERVICE, trust_env=False, timeout=60) as client:
        info = connect(client, start=True)
        if provider == "cloud" and info.get("cloud", {}).get("model") != "vlm":
            raise RuntimeError("当前服务不支持官方云端，请先启动新版服务。")
        headers = authorization()
        modern = isinstance(info.get("scheduler"), dict)
        priority = "interactive" if len(waiting) == 1 else "normal" if len(waiting) <= 3 else "batch"
        limit = 2 if provider == "cloud" else 4 if modern else 1

        def advance(path, job_id=None, last=None):
            nonlocal failed
            try:
                if job_id is None:
                    report(path, "正在提交")
                    payload = {"path": str(path.resolve()), "tier": tier}
                    if provider == "cloud":
                        payload["provider"] = "cloud"
                    if modern:
                        payload["priority"] = priority
                    job = response_data(client.post("/jobs", json=payload, headers=headers))
                    job_id = job.get("id")
                else:
                    job = response_data(client.get("/jobs/" + job_id, headers=headers))
                    if job.get("id") != job_id:
                        raise RuntimeError("服务返回的任务编号不匹配。")
                if job.get("provider", "local") != provider and not (job.get("cached") is True and job.get("status") == "done"):
                    raise RuntimeError("服务返回的解析方式不匹配。")
                if job.get("status") in ("running", "queued"):
                    if not isinstance(job_id, str) or not job_id:
                        raise RuntimeError("服务未返回有效的任务编号。")
                    position = job.get("position")
                    text = "识别中" if job["status"] == "running" else "排队中"
                    if position and job["status"] == "queued":
                        text += f" · 第 {position} 位"
                    if job.get("wait_reason"):
                        text += f' · {job["wait_reason"]}'
                    if job.get("document_type"):
                        text += f' · {job["document_type"]}'
                    if job.get("pages"):
                        text += f' · {job["pages"]} 页'
                    if job.get("estimate_seconds") is not None:
                        text += ' · 预计识别 ' + duration(job["estimate_seconds"])
                    if text != last:
                        report(path, text)
                    pending.append((path, job_id, text))
                    return
                if job.get("status") == "error":
                    raise ValueError(job.get("error") or "识别失败")
                if job.get("status") != "done":
                    raise RuntimeError("无法识别服务返回的任务状态。")
                md = job.get("markdown")
                if (not isinstance(md, str) or not Path(md).is_absolute()
                        or Path(md).drive.startswith("\\") or Path(md).suffix.lower() != ".md"):
                    raise RuntimeError("服务未返回有效的 Markdown 结果路径。")
                message = "已复用" if job.get("cached") else "已完成"
                if not job.get("cached") and "pages" in job and "seconds" in job:
                    message = f'{job["pages"]} 页 · {job["seconds"]} 秒'
                report(path, message, md)
            except (OSError, ValueError) as exc:
                failed += 1
                report(path, f"失败 · {exc}")
            except (httpx.HTTPError, RuntimeError) as exc:
                reason = "本机服务连接中断或超时，请检查服务后重新提交。" if isinstance(exc, httpx.HTTPError) else str(exc)
                report(path, f"中止 · {reason}")
                for other, *_ in pending:
                    report(other, "已提交 · 状态未知")
                raise RuntimeError("批次中止 · " + reason) from exc

        lease = uuid4().hex if info.get("api_version") == 1 else None
        renew_at = 0
        try:
            while waiting or pending:
                if lease and time.monotonic() >= renew_at:
                    heartbeat(lease)
                    renew_at = time.monotonic() + 30
                while waiting and len(pending) < limit:
                    advance(waiting.popleft())
                if pending:
                    time.sleep(0.5)
                    for _ in range(len(pending)):
                        advance(*pending.popleft())
        finally:
            if lease and renew_at:
                with suppress(OSError, RuntimeError, ValueError, httpx.HTTPError):
                    heartbeat(lease, False)
    return failed


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="识别文件或递归识别文件夹，默认本地。")
    parser.add_argument("paths", type=Path, nargs="*")
    parser.add_argument("--tier", choices=["standard", "advanced"], default="advanced")
    parser.add_argument("--provider", choices=["local", "cloud"], default="local",
                        help="cloud 会将文件发送给 MinerU 官方精准解析 API")
    commands = parser.add_mutually_exclusive_group()
    commands.add_argument("--set-cloud-token", action="store_true", help="通过隐藏输入保存官方 Token")
    for action, help_text in (("pause", "暂停队列"), ("resume", "恢复队列"), ("release", "立即让出 GPU 并暂停队列"),
                              ("prewarm", "用一页合成文档预热本地 GPU 模型")):
        commands.add_argument("--" + action, action="store_const", dest="action", const=action, help=help_text)
    args = parser.parse_args()
    try:
        if args.set_cloud_token:
            if args.paths or not sys.stdin.isatty():
                parser.error("请在交互式终端单独使用 --set-cloud-token。")
            from getpass import getpass
            from cloud import save_token
            save_token(getpass("MinerU 官方 API Token（输入隐藏） "))
            print("已为当前 Windows 用户加密保存 Token。")
            sys.exit(0)
        if args.action:
            if args.paths:
                parser.error("调度控制不能与文件提交一起使用。")
            if args.action == "release":
                print("正在等待 GPU 工作进程退出…", flush=True)
            state = control(args.action)["scheduler"]
            if args.action == "release":
                print(release_note(state))
            elif args.action == "prewarm":
                print("预热状态", state.get("prewarm"), "· 请用 status.cmd 查看进度。")
            else:
                print(state["mode"], state.get("reason") or "")
            sys.exit(0)
        files = list(dict.fromkeys(documents(args.paths)))
        if not files:
            parser.error("未找到 PDF 或 CAJ 文件。")
        sys.exit(int(bool(batch(files, args.tier, print, provider=args.provider))))
    except (OSError, httpx.HTTPError, RuntimeError, ValueError) as exc:
        sys.exit(str(exc))
