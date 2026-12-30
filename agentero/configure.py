"""Point an existing Agentero desktop profile at the local MinerU service."""

import argparse
import json
import os
import re
import subprocess
from copy import deepcopy
from datetime import datetime
from http.client import HTTPConnection
from pathlib import Path
from tempfile import NamedTemporaryFile

HOST = "127.0.0.1:18765"
BASE = f"http://{HOST}/agentero"


def check_service(token):
    if not re.fullmatch(r"[A-Za-z0-9_-]{32,}", token):
        raise ValueError("本地令牌无效")
    conn = HTTPConnection(HOST, timeout=5)
    try:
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
    backup = path.with_name(f"settings.pre-mineru-{datetime.now():%Y%m%d-%H%M%S-%f}.json")
    with backup.open("xb") as out:
        out.write(original)
    print(f"原配置已备份至 {backup}，其中含私密设置，请勿分享。")
    temp = NamedTemporaryFile(dir=path.parent, delete=False)
    try:
        with temp:
            temp.write(json.dumps(settings, ensure_ascii=False, indent=2).encode("utf-8"))
        if path.read_bytes() != original:
            raise ValueError("配置已被其他进程改动，本次未覆盖")
        os.replace(temp.name, path)
    finally:
        Path(temp.name).unlink(missing_ok=True)
    print(f"已切换到 {BASE}，请重新打开 Agentero。")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="备份后写入 Agentero 设置")
    args = parser.parse_args()
    root = os.getenv("XDG_CONFIG_HOME") or os.getenv("APPDATA") or Path.home() / ".config"
    try:
        if args.apply and os.name == "nt":
            processes = subprocess.check_output(["tasklist.exe", "/FI", "IMAGENAME eq Agentero.exe"],
                                                creationflags=subprocess.CREATE_NO_WINDOW)
            if b"agentero.exe" in processes.lower():
                raise SystemExit("请先退出 Agentero 再应用配置。")
        secret = (Path.home() / ".mineru-local" / "token").read_text(encoding="ascii").strip()
        check_service(secret)
        configure(Path(root) / "agentero" / "settings.json", secret, args.apply)
    except (OSError, ValueError, AttributeError) as exc:
        raise SystemExit(f"未修改 Agentero，请检查本地服务和配置文件。{exc}") from None
