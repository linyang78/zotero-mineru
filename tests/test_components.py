import hashlib
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest.mock import Mock, patch

import download
import service_update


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
        cloud = pins("cloud.lock")
        self.assertTrue({"fastapi", "pypdfium2", "uvicorn", "httpx"} <= {p.split("==")[0] for p in cloud})
        self.assertTrue(cloud < pins("gpu.lock"))
        self.assertIn("notebooklm-mcp-cli==0.21.3", cli)
        self.assertFalse(any(p.startswith(("torch", "nvidia-", "mineru", "lmdeploy")) for p in cli | cloud))
        requirements = (download.ROOT / "requirements.txt").read_text("ascii").replace("[full]", "")
        self.assertTrue(set(requirements.splitlines()) <= pins("gpu.lock"))


class ServiceUpdates(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.token = self.root / "token"
        self.token.write_text("synthetic")
        self.identity = self.root / ".local" / "installation-id"
        self.identity.parent.mkdir()
        self.identity.write_text("a" * 32)
        self.status = dict(status="ok", api_version=1, install_id="a" * 32, idle=True,
                           clients=0, queue={"preparing": 0, "queued": 0, "running": 0})

    def listener(self):
        fixture = self
        self.calls = []
        self.stop_status = 200

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args):
                pass

            def reply(self, code, value):
                fixture.calls.append((self.path, self.headers.get("Authorization")))
                body = json.dumps(value).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                self.reply(200, fixture.status)

            def do_POST(self):
                self.reply(fixture.stop_status, {"status": "stopping"})
                if fixture.stop_status == 200:
                    threading.Thread(target=self.server.shutdown, daemon=True).start()

        server = HTTPServer(("127.0.0.1", 0), Handler)
        def run():
            with server:
                server.serve_forever(.05)

        worker = threading.Thread(target=run, daemon=True)
        worker.start()
        self.addCleanup(worker.join, 2)
        self.addCleanup(server.shutdown)
        return server.server_port

    def test_foreign_old_busy_or_incompatible_service_never_gets_token(self):
        port = self.listener()
        for field, value, error in (("install_id", "", "external"), ("install_id", "b" * 32, "external"),
                                    ("api_version", 2, "incompatible"), ("clients", 1, "busy"),
                                    ("idle", False, "busy"), ("queue", {"running": 1}, "busy")):
            with self.subTest(field=field), patch.dict(self.status, {field: value}):
                with self.assertRaisesRegex(service_update.UpdateError, error):
                    service_update.guard(self.root, port, self.token, stop=True)
        self.assertEqual(self.calls, [("/health", None)] * 6)
        self.identity.unlink()
        with self.assertRaisesRegex(service_update.UpdateError, "external"):
            service_update.guard(self.root, port, self.token, stop=True)

    def test_recheck_idle_and_identity_at_stop(self):
        port = self.listener()
        service_update.guard(self.root, port, self.token, stop=False)
        self.assertEqual(self.calls, [("/health", None)])
        for code, error in ((401, "auth"), (409, "busy")):
            self.stop_status = code
            with self.assertRaisesRegex(service_update.UpdateError, error):
                service_update.guard(self.root, port, self.token, stop=True)
        self.stop_status = 200
        service_update.guard(self.root, port, self.token, stop=True)
        self.assertEqual(self.calls[-1], ("/stop?install_id=" + "a" * 32, "Bearer synthetic"))

    def test_candidate_starts_and_authenticates_off_the_default_port(self):
        import server
        from tests.local_jobs import FakeMonitor

        scratch = self.root / "probe"
        paper = self.root / "outputs" / "edited.md"
        paper.parent.mkdir()
        paper.write_bytes(b"existing")
        jobs = server.Jobs
        with patch.dict(os.environ), patch.object(sys, "path", list(sys.path)), \
                patch.object(server.cloud, "KEY", scratch / "absent"), \
                patch.object(server, "Jobs", lambda *a, **kw: jobs(*a, monitor=FakeMonitor(), **kw)):
            version = json.loads((download.ROOT / "zotero/manifest.json").read_bytes())["version"]
            service_update.probe(self.root, version, scratch)
            with self.assertRaisesRegex(service_update.UpdateError, "probe"):
                service_update.probe(self.root, "99.0.0", scratch)
        self.assertEqual(paper.read_bytes(), b"existing")

    def test_cloud_candidate_does_not_require_gpu_modules(self):
        import server

        (self.identity.parent / "cloud-only").touch()
        version = json.loads((download.ROOT / "zotero/manifest.json").read_bytes())["version"]
        with patch.dict(os.environ), patch.object(sys, "path", list(sys.path)), \
                patch.object(server.cloud, "KEY", self.root / "absent"), \
                patch.dict(sys.modules, {"gpu_worker": None, "gpu_policy": None}):
            sys.modules.pop("torch", None)
            service_update.probe(self.root, version, self.root / "probe")


@unittest.skipUnless(os.name == "nt", "Windows PowerShell installer")
class Components(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name) / "临时 path"
        self.state = self.root.parent / "state.json"
        self.base = self.root / "ZoteroMinerU"
        self.script = download.ROOT / "components.ps1"
        self.ps = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
        self.env = dict(os.environ, UV_OFFLINE="1")
        for name in ("USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP"):
            self.env[name] = temporary.name

    def install(self, action, *extra, success=False, plan="notebook"):
        result = subprocess.run([
            self.ps, "-NonInteractive", "-NoProfile", "-ExecutionPolicy", "Bypass",
            "-File", self.script, "-Root", self.root, "-Action", action, "-State", self.state,
            "-Plan", plan, *extra,
        ], env=self.env, capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW, timeout=20)
        self.assertEqual(result.returncode, 0 if success else 1, result.stderr)
        state = json.loads(self.state.read_bytes())
        self.assertTrue(state["done"])
        self.assertEqual(state["ok"], success)
        return state

    def test_windows_powershell_uses_inbox_hash_even_with_foreign_module_path(self):
        foreign = self.root.parent / "Modules" / "Microsoft.PowerShell.Utility"
        foreign.mkdir(parents=True)
        (foreign / "Microsoft.PowerShell.Utility.psd1").write_text(
            "@{ModuleVersion='7.0';CmdletsToExport=@('Get-FileHash','ConvertTo-Json');"
            "NestedModules=@('UnavailableCore.dll')}", encoding="ascii")
        self.env["PSMODULEPATH"] = f"{foreign.parent};{self.ps.parent / 'Modules'}"
        self.env["PATH"] = str(self.ps.parent)
        invalid = self.base / "cache" / "uv-0.13.1" / "uv.exe"
        invalid.parent.mkdir(parents=True)
        invalid.write_bytes(b"invalid binary")
        self.assertEqual(self.install("install")["message"], "checksum")
        self.assertFalse((self.base / "active.json").exists())

    def test_rollback_preserves_active_when_previous_is_incomplete(self):
        self.base.mkdir(parents=True)
        active, previous = self.base / "active.json", self.base / "previous.json"
        record = dict(service="", serviceVersion="", cli=str(self.base / "n-12345678/Scripts/nlm.exe"),
                      cliVersion="0.21.3")
        for invalid in ({}, {"service":"", "cli":""}, dict(record, cli=[]), dict(record, cli="")):
            with self.subTest(previous=invalid):
                active.write_text(json.dumps(record))
                previous.write_text(json.dumps(invalid))
                self.assertEqual(self.install("rollback")["message"], "incompatible")
                self.assertEqual(json.loads(active.read_bytes()), record)
                self.assertEqual(json.loads(previous.read_bytes()), invalid)

    def test_locked_activation_retains_both_manifests_and_no_temporary_files(self):
        self.base.mkdir(parents=True)
        active, previous = self.base / "active.json", self.base / "previous.json"
        record = dict(service="", serviceVersion="", cli=str(self.base / "n-12345678/Scripts/nlm.exe"),
                      cliVersion="0.21.3")
        before = dict(record, cli="", cliVersion="")
        active.write_text(json.dumps(record))
        previous.write_text(json.dumps(before))
        for file in (active, previous):
            with self.subTest(file=file.name), file.open("rb"):
                self.assertEqual(self.install("uninstall")["message"], "busy")
                self.assertEqual(json.loads(active.read_bytes()), record)
                self.assertEqual(json.loads(previous.read_bytes()), before)
                self.assertFalse(list(self.base.glob("*.tmp")))
        self.install("uninstall", success=True)
        self.assertEqual(json.loads(active.read_bytes()), before)
        self.assertEqual(json.loads(previous.read_bytes()), record)

    def staged_installer(self):
        from zipfile import ZipFile
        from zotero.build import windows_bundle

        fixture = self.root.parent / "installer"
        with ZipFile(io.BytesIO(windows_bundle())) as package:
            package.extractall(fixture)
        self.script = fixture / "components.ps1"
        # Trace the exact interpreter and authorization target without launching an installer or service.
        fixtures = r"""
function Get-ComponentUV { return 'offline' }
function New-ComponentEnvironment($folder) {
    [IO.Directory]::CreateDirectory("$folder\Scripts") | Out-Null
    [IO.File]::WriteAllText("$folder\Scripts\python.exe", 'healthy')
}
function Invoke-ComponentProcess($exe, $arguments) {
    if ([IO.File]::ReadAllText($exe) -ne 'healthy') { throw 'broken' }
    $mode = $arguments[-2]
    if ($mode -ne 'probe' -and $arguments[-1] -ne $current.service) { throw 'wrong target' }
    [IO.File]::AppendAllText("$State.trace", "$mode ")
    if ($mode -eq 'stop' -and $env:FIXTURE_BLOCK) { throw $env:FIXTURE_BLOCK }
}
"""
        script = self.script.read_text("ascii")
        self.script.write_text(script.replace("\ntry {\n", fixtures + "\ntry {\n"), encoding="ascii")
        return fixture

    def test_withdrawn_service_replacement_is_limited_to_explicit_update_and_reversible(self):
        fixture = self.staged_installer()
        manifest = fixture / "zotero/manifest.json"
        old = self.base / "s-12345678"
        (old / ".venv/Scripts").mkdir(parents=True)
        (old / ".venv/Scripts/python.exe").write_text("healthy")
        (old / ".local").mkdir()
        (old / ".local/cloud-only").touch()
        (self.base / "outputs").mkdir()
        edit = self.base / "outputs/edited.md"
        edit.write_text("manual edits")
        active, previous = self.base / "active.json", self.base / "previous.json"
        original = dict(service=str(old), serviceVersion="3.0.0", cli="", cliVersion="", edition="cloud", caj=False)
        for prior, target, action in (("3.0.0", "2.6.1", "repair"), ("3.0.0", "2.6.0", "update"),
                                      ("3.0.0", "2.6.2", "update"), ("3.0.1", "2.6.1", "update"),
                                      ("2.6.2", "2.6.1", "update")):
            with self.subTest(prior=prior, target=target, action=action):
                manifest.write_text(json.dumps(dict(version=target)))
                active.write_text(json.dumps(dict(original, serviceVersion=prior)))
                self.assertEqual(self.install(action, plan="cloud")["message"], "incompatible")
                self.assertFalse(previous.exists())
        active.write_text(json.dumps(original))
        manifest.write_text(json.dumps(dict(version="2.6.1")))
        for block in ("busy", "external"):
            self.env["FIXTURE_BLOCK"] = block
            self.assertEqual(self.install("update", plan="cloud")["message"], block)
            self.assertEqual(json.loads(active.read_bytes()), original)
            self.assertFalse(previous.exists())
        del self.env["FIXTURE_BLOCK"]
        self.install("update", plan="cloud", success=True)
        updated = json.loads(active.read_bytes())
        self.assertEqual(updated["serviceVersion"], "2.6.1")
        self.assertNotEqual(updated["service"], str(old))
        self.assertEqual(json.loads(previous.read_bytes()), original)
        self.install("rollback", plan="cloud", success=True)
        self.assertEqual(json.loads(active.read_bytes()), original)
        self.assertEqual(json.loads(previous.read_bytes()), updated)
        self.assertEqual(edit.read_text(), "manual edits")

    def test_broken_active_interpreter_never_bypasses_candidate_or_stop_checks(self):
        self.staged_installer()
        old = self.base / "s-12345678"
        (old / ".venv/Scripts").mkdir(parents=True)
        (old / ".venv/Scripts/python.exe").write_bytes(b"damaged")
        active = self.base / "active.json"
        initial = dict(service=str(old), serviceVersion="2.0.0", cli="", cliVersion="", edition="cloud", caj=False)
        active.write_text(json.dumps(initial))
        trace = self.state.with_suffix(".json.trace")
        self.env["FIXTURE_BLOCK"] = "busy"
        self.assertEqual(self.install("repair", plan="cloud")["message"], "busy")
        self.assertEqual(trace.read_text().split(), ["check", "probe", "stop"])
        self.assertEqual(json.loads(active.read_bytes()), initial)
        candidate, = (path for path in self.base.glob("s-*") if path != old)
        previous = self.base / "previous.json"
        previous.write_text(json.dumps(dict(initial, service=str(candidate))))
        self.env["FIXTURE_BLOCK"] = "external"
        self.assertEqual(self.install("rollback", plan="cloud")["message"], "external")
        self.assertEqual(json.loads(active.read_bytes()), initial)
        del self.env["FIXTURE_BLOCK"]
        self.install("rollback", plan="cloud", success=True)
        self.assertEqual(json.loads(active.read_bytes())["service"], str(candidate))
        self.assertEqual(json.loads(previous.read_bytes()), initial)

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
        original = json.dumps(dict(service="", serviceVersion="", cli=str(self.base / ".." / "nlm.exe"), cliVersion="0.21.3"))
        active.write_text(original)
        self.install("uninstall")
        self.assertEqual(active.read_text(), original)

    def test_cloud_upgrade_is_explicit_and_never_downgrades_local(self):
        self.base.mkdir(parents=True)
        active = self.base / "active.json"
        service = self.base / "s-12345678"
        record = dict(service=str(service), cli="", serviceVersion="1.10.0", cliVersion="")
        active.write_text(json.dumps(record))
        self.assertEqual(self.install("install", plan="cloud")["message"], "incompatible")
        self.assertEqual(json.loads(active.read_bytes()), record)
        record.update(edition="cloud", caj=False, serviceVersion="1.11.0")
        active.write_text(json.dumps(record))
        self.assertEqual(self.install("update", plan="local")["message"], "incompatible")
        self.assertEqual(self.install("verify", plan="cloud")["message"], "incompatible")
        self.assertEqual(json.loads(active.read_bytes()), record)
        self.assertFalse((self.base / "cache").exists())

    def test_simulated_space_and_permission_fail_before_download(self):
        source = self.script.read_text("ascii")
        self.script = self.root.parent / "components.ps1"
        self.script.write_text(source.replace("$drive.AvailableFreeSpace", "0"), encoding="ascii")
        self.assertEqual(self.install("install")["message"], "space")
        self.script.write_text(source.replace("[IO.Directory]::CreateDirectory($base) | Out-Null",
                                              "throw [UnauthorizedAccessException]::new()"), encoding="ascii")
        self.assertEqual(self.install("install")["message"], "permission")
        self.assertFalse((self.base / "cache").exists())
