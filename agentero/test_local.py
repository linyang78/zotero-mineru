"""Exercise a cached formula paper in a disposable Agentero CLI vault."""

import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import httpx

from agentero.configure import BASE, check_service, configure
from engine import ROOT, TOKEN


def verify(pdf: Path):
    cli = shutil.which("agentero-cli")
    if not cli:
        raise SystemExit("找不到 agentero-cli，请先在 Agentero 安装命令行工具。")
    token = TOKEN.read_text(encoding="ascii").strip()
    check_service(token)
    with TemporaryDirectory() as tmp:
        root = Path(tmp)
        local = root / "sample.pdf"
        shutil.copyfile(pdf, local)
        with local.open("rb") as src:
            job_id = "advanced-pdf-" + hashlib.file_digest(src, "sha256").hexdigest()
        cached = ROOT / "outputs" / job_id
        if not (cached / "paper.md").is_file():
            raise SystemExit("请先用 Advanced 档识别这篇含公式和图片的 PDF。")

        env = {**os.environ, "HOME": tmp, "AGENTERO_VAULT": str(root / "vault")}
        for key in ("config", "data", "cache", "state"):
            env[f"XDG_{key.upper()}_HOME"] = str(root / key)
        settings = root / "config/agentero/settings.json"
        settings.parent.mkdir(parents=True)
        settings.write_bytes(b"{}")
        configure(settings, token, True)

        def run(*args):
            subprocess.run([cli, *args, "--json"], cwd=root, env=env, check=True,
                           stdout=subprocess.DEVNULL, timeout=660)

        run("vault", "create", "vault")
        run("paper", "import", "pdf", "sample.pdf", "--no-recognize")
        run("paper", "analyze", "sample", "--provider", "mineru")
        layout = json.loads((root / "vault/papers/sample/source/layout.json").read_bytes())
        assert layout["source"]["mode"] == "mineru-layout"
        formulas = [r for r in layout["regions"] if r["kind"] == "formula"]
        middle = json.loads((cached / "middle_json.json").read_bytes())
        expected = sorted((page["page_idx"], *(round(x, 5) for x in block["bbox"]))
                          for page in middle["pages"] for block in page["blocks"]
                          if block["type"] == "equation")
        actual = []
        for formula in formulas:
            box = formula["bbox"]
            corners = [box["x"], box["y"], box["x"] + box["w"], box["y"] + box["h"]]
            actual.append((formula["pageIndex"], *(round(x, 5) for x in corners)))
        assert expected and sorted(actual) == expected, "公式页号或坐标不一致"

        result = httpx.get(f"{BASE}/tasks/{job_id}/result", headers={"Authorization": f"Bearer {token}"},
                           trust_env=False, timeout=60).raise_for_status()
        with ZipFile(io.BytesIO(result.content)) as bundle:
            assert bundle.read("markdown.md") == (cached / "paper.md").read_bytes()
            assert bundle.read("middle_json.json") == (cached / "middle_json.json").read_bytes()
            images = list((cached / "images").glob("*"))
            assert images and all(bundle.read("images/" + p.name) == p.read_bytes() for p in images)
        print(f"Agentero 版面有 {len(formulas)} 个公式框。Markdown、版面数据和 {len(images)} 张图片一致。")


if __name__ == "__main__":
    verify(Path(sys.argv[1]))
