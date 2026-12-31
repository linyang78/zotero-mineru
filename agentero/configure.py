"""Point an existing Agentero desktop profile at the local MinerU service."""

import argparse
import json
import os
import re
import subprocess
import sys
from copy import deepcopy
from datetime import datetime
from http.client import HTTPConnection
from pathlib import Path
from tempfile import NamedTemporaryFile

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from status import check_health

HOST = "127.0.0.1:18765"
BASE = f"http://{HOST}/agentero"


def check_service(token):
    if not re.fullmatch(r"[A-Za-z0-9_-]{32,}", token):
        raise ValueError("本地令牌无效")
    conn = HTTPConnection(HOST, timeout=5)
    try:
        conn.request("GET", "/health")
        response = conn.getresponse()
        if response.status != 200:
            raise ValueError("本地服务状态异常")
        check_health(json.loads(response.read(65536)), Path(__file__).resolve().parents[1])
        if conn.sock is None:
            raise ValueError("本地服务连接中断")
        conn.request("GET", "/agentero/health", headers={"Authorization": f"Bearer {token}"})
        response = conn.getresponse()
        if response.status != 200 or json.load(response).get("version") != "mineru-local-bridge":
            raise ValueError("本地 Agentero 接口验证失败")
    finally:
        conn.close()


def configure(path, token, apply=False):
    original = path.read_bytes()
    settings = json.loads(original.decode("utf-8-sig"))
    layout = settings.setdefault("layout", {})
    previous = deepcopy(layout)
    card = layout.setdefault("providerConfigs", {}).setdefault("mineru", {})
    layout.update(backend="mineru", parserBackend="mineru", autoFailover=False,
                  bodyAutoFailover=False, remoteConcurrency=2)
    card.update(apiKey=token, baseUrl=BASE, selfHosted=True, isOcr=False, language="ch")
    if layout == previous:
        print("Agentero 已配置本机 MinerU。")
        return
    if not apply:
        print(f"预览：正文和版面将使用 {BASE}，关闭云端解析故障转移。未写入设置。")
        return
    replace_settings(path, original, json.dumps(settings, ensure_ascii=False, indent=2).encode("utf-8"), "mineru")
    print(f"已切换到 {BASE}，请重新打开 Agentero。")


def restore(path):
    backup = max(path.parent.glob("settings.pre-mineru-*.json"), default=None)
    if not backup or backup.is_symlink():
        raise ValueError("未找到可用备份")
    saved = backup.read_bytes()
    if not isinstance(json.loads(saved.decode("utf-8-sig")), dict):
        raise ValueError("备份格式错误")
    original = path.read_bytes()
    if original != saved:
        replace_settings(path, original, saved, "restore")
    print("已恢复上次切换前的设置。")


def replace_settings(path, original, replacement, action):
    backup = path.with_name(f"settings.pre-{action}-{datetime.now():%Y%m%d-%H%M%S-%f}.json")
    with backup.open("xb") as out:
        out.write(original)
    print(f"原配置已备份至 {backup}，其中含私密设置，请勿分享。")
    temp = NamedTemporaryFile(dir=path.parent, delete=False)
    try:
        with temp:
            temp.write(replacement)
        if path.read_bytes() != original:
            raise ValueError("配置已被其他进程改动，本次未覆盖")
        os.replace(temp.name, path)
    finally:
        Path(temp.name).unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--apply", action="store_true", help="备份后写入 Agentero 设置")
    mode.add_argument("--restore", action="store_true", help="备份当前配置后还原最近一次切换前的设置")
    args = parser.parse_args()
    root = os.getenv("XDG_CONFIG_HOME") or os.getenv("APPDATA") or Path.home() / ".config"
    try:
        if (args.apply or args.restore) and os.name == "nt":
            processes = subprocess.check_output(["tasklist.exe", "/FI", "IMAGENAME eq Agentero.exe"],
                                                creationflags=subprocess.CREATE_NO_WINDOW)
            if b"agentero.exe" in processes.lower():
                raise SystemExit("请先退出 Agentero 再应用配置。")
        path = Path(root) / "agentero" / "settings.json"
        if args.restore:
            restore(path)
        else:
            secret = (Path.home() / ".mineru-local" / "token").read_text(encoding="ascii").strip()
            check_service(secret)
            configure(path, secret, args.apply)
    except (OSError, ValueError, AttributeError) as exc:
        raise SystemExit(f"未修改 Agentero，请检查本地服务和配置文件。{exc}") from None
