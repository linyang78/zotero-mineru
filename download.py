"""Download and verify the exact model family required by the CUDA worker."""

import os
import subprocess
from pathlib import Path

root = Path(__file__).resolve().parent
env = {k: v for k, v in os.environ.items() if not k.lower().endswith("_proxy")}
env.update(NO_PROXY="*", MINERU_CONFIG="", HF_HUB_DISABLE_XET="1", HF_HUB_DOWNLOAD_TIMEOUT="180",
           HF_ENDPOINT="https://huggingface.co", MINERU_HOME=str(root / ".local" / "mineru"),
           MINERU_MODEL_BASE_DIR=str(root / "models"), PYTHONUTF8="1")
kit = root / ".venv" / "Scripts" / "mineru-kit.exe"
for action in ("download", "verify"):
    cmd = [kit, "models", action, "--tier", "standard", "--small-backend", "torch", "--vlm-engine", "lmdeploy"]
    if action == "download":
        cmd += ["--source", "huggingface"]
    subprocess.run(cmd, env=env, check=True)
