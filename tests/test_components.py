import hashlib
import io
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import download


class ModelDownloads(unittest.TestCase):
    def test_retry_interrupted_range_and_reject_bad_digest(self):
        with tempfile.TemporaryDirectory() as root, patch("download.time.sleep"):
            path = Path(root) / "model"
            path.write_bytes(b"keep")
            part = path.with_name("model.part")
            part.write_bytes(b"ab")
            digest = hashlib.sha256(b"abcd").hexdigest()
            opener = Mock()
            response = io.BytesIO(b"cd")
            response.headers = {"Content-Range": "bytes 2-3/4"}
            opener.open.side_effect = [TimeoutError(), response]
            download.fetch(opener, "https://example.invalid/weights", path, 4, digest)
            self.assertEqual(opener.open.call_args.args[0].get_header("Range"), "bytes=2-")
            self.assertEqual(path.read_bytes(), b"abcd")
            self.assertFalse(part.exists())
            invalid = [io.BytesIO(b"xxxx") for _ in range(3)]
            for item in invalid:
                item.headers = {}
            opener.open.side_effect = invalid
            with self.assertRaisesRegex(OSError, "integrity"):
                download.fetch(opener, "https://example.invalid/weights", path, 4, digest)
            self.assertEqual(path.read_bytes(), b"abcd")

    def test_pinned_windows_distributions(self):
        def pins(file):
            lines = (download.ROOT / file).read_text("ascii").splitlines()
            pins = set()
            for line in lines:
                if line.startswith("#"):
                    continue
                self.assertRegex(line, r"^[\w.-]+==[\w.+-]+( --hash=sha256:[0-9a-f]{64})+$")
                pins.add(line.split()[0])
            return pins

        cli = pins("notebook.lock")
        self.assertIn("notebooklm-mcp-cli==0.21.3", cli)
        self.assertFalse(any(p.startswith(("torch", "nvidia-", "mineru")) for p in cli))
        requirements = (download.ROOT / "requirements.txt").read_text("ascii").replace("[full]", "")
        self.assertTrue(set(requirements.splitlines()) <= pins("gpu.lock"))


@unittest.skipUnless(os.name == "nt", "Windows PowerShell installer")
class Components(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name) / "临时 path"
        self.state = self.root.parent / "state.json"
        self.base = self.root / "ZoteroMinerU"
        self.script = download.ROOT / "components.ps1"

    def install(self, action, *extra, success=False):
        result = subprocess.run([
            "powershell.exe", "-NonInteractive", "-NoProfile", "-ExecutionPolicy", "Bypass",
            "-File", self.script, "-Root", self.root, "-Action", action, "-State", self.state,
            "-Plan", "notebook", *extra,
        ], capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW, timeout=20)
        self.assertEqual(result.returncode, 0 if success else 1, result.stderr)
        state = json.loads(self.state.read_bytes())
        self.assertTrue(state["done"])
        self.assertEqual(state["ok"], success)
        return state

    def test_external_not_owned_and_cancellation(self):
        exe = self.root.parent / "nlm.exe"
        exe.write_bytes(b"external")
        result = self.install("install", "-Cli", exe, success=True)
        self.assertEqual(result["cli"], str(exe))
        self.assertFalse((self.base / "active.json").exists())
        self.install("uninstall")
        self.assertEqual(exe.read_bytes(), b"external")
        Path(str(self.state) + ".cancel").touch()
        self.assertEqual(self.install("install")["step"], "cancelled")
        self.assertFalse((self.base / "cache").exists())

    def test_uninstall_and_failed_restore_preserve_other_files(self):
        self.base.mkdir(parents=True)
        doc = self.base / "edited.md"
        doc.write_text("user edit")
        active = self.base / "active.json"
        missing = str(self.base / "n-12345678" / "Scripts" / "nlm.exe")
        active.write_text(json.dumps(dict(service="", serviceVersion="", cli=missing, cliVersion="0.21.3")))
        self.install("uninstall", success=True)
        self.assertEqual(json.loads(active.read_bytes())["cli"], "")
        self.assertEqual(json.loads((self.base / "previous.json").read_bytes())["cli"], missing)
        self.install("rollback")
        self.assertEqual(json.loads(active.read_bytes())["cli"], "")
        self.assertEqual(doc.read_text(), "user edit")

    def test_reject_foreign_registration(self):
        self.base.mkdir(parents=True)
        active = self.base / "active.json"
        original = json.dumps(dict(service="", cli=str(self.base / ".." / "nlm.exe")))
        active.write_text(original)
        self.install("uninstall")
        self.assertEqual(active.read_text(), original)

    def test_simulated_space_and_permission_fail_before_download(self):
        source = self.script.read_text("ascii")
        self.script = self.root.parent / "components.ps1"
        self.script.write_text(source.replace("$drive.AvailableFreeSpace", "0"), encoding="ascii")
        self.assertEqual(self.install("install")["message"], "space")
        self.script.write_text(source.replace("[IO.Directory]::CreateDirectory($base) | Out-Null",
                                              "throw [UnauthorizedAccessException]::new()"), encoding="ascii")
        self.assertEqual(self.install("install")["message"], "permission")
        self.assertFalse((self.base / "cache").exists())
