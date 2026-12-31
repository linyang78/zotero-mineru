"""Fetch the pinned CUDA weights, resuming incomplete downloads on retry."""

import argparse
import hashlib
import os
import time
from pathlib import Path
from urllib.request import ProxyHandler, Request, build_opener

ROOT = Path(__file__).resolve().parent
VLM = "MinerU2.5-Pro-2605-1.2B"
REVISIONS = {
    "MinerU-4.5_models_torch": "e5df960878a95c3798919616c0e3cf7d3e50fb59",
    VLM: "08aaea840498d49ce16247b6263196cf02814885",
}


def matches(path, size, digest):
    if not path.is_file() or path.stat().st_size != size:
        return False
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest() == digest


def fetch(opener, url, path, size, digest):
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_name(path.name + ".part")
    if part.is_symlink():
        raise ValueError("Invalid download target")
    for attempt in range(3):
        if matches(part, size, digest):
            break
        offset = part.stat().st_size if part.exists() else 0
        if offset >= size:
            offset = 0
        try:
            headers = {"Range": f"bytes={offset}-"} if offset else {}
            with opener.open(Request(url, headers=headers), timeout=90) as resp:
                content_range = resp.headers.get("Content-Range")
                if content_range and not content_range.startswith(f"bytes {offset}-"):
                    raise ValueError("Unexpected byte range")
                if not content_range:
                    offset = 0
                with part.open("ab" if offset else "wb") as f:
                    while data := resp.read(1024 * 1024):
                        if f.tell() + len(data) > size:
                            raise ValueError("Oversized model")
                        f.write(data)
            if not matches(part, size, digest):
                raise OSError("Model integrity check failed")
            break
        except OSError:
            if attempt == 2:
                raise
            time.sleep(attempt + 1)
    part.replace(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", choices=("huggingface", "modelscope"), default="huggingface")
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    models = ROOT / "models"
    opener = build_opener(ProxyHandler({}))
    vlm = {}
    for line in (ROOT / "models.sha256").read_text("ascii").splitlines():
        digest, size, name = line.split()
        repo, file = name.split("/", 1)
        path = models / name
        if not path.resolve().is_relative_to(models.resolve()):
            raise ValueError("Invalid model path")
        if not matches(path, int(size), digest):
            if args.verify:
                raise ValueError(f"Missing or damaged model {name}")
            print(name, flush=True)
            if args.source == "modelscope":
                url = f"https://www.modelscope.cn/models/OpenDataLab/{repo}/resolve/master/{file}"
            else:
                url = f"https://huggingface.co/opendatalab/{repo}/resolve/{REVISIONS[repo]}/{file}"
            fetch(opener, url, path, int(size), digest)
        if repo == VLM:
            vlm[file] = int(size)

    os.environ.update(MINERU_HOME=str(ROOT / ".local" / "mineru"), MINERU_CONFIG="",
                      MINERU_MODEL_BASE_DIR=str(models), MINERU_MODEL_SOURCE="local")
    from mineru.model._download_manifest import write_manifest
    from mineru.model.download import verify_model_repo
    from mineru.model.registry import get_model_repo

    if not args.verify:
        write_manifest(models / VLM / ".mineru_complete", vlm)
    for name in REVISIONS:
        if not verify_model_repo(get_model_repo(name)).ready:
            raise ValueError(f"MinerU did not accept {name}")


if __name__ == "__main__":
    main()
