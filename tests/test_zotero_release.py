import hashlib
import json
import re
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

from zotero.build import HERE, REPO, WINDOWS, XPI, build, update_manifest, windows_bundle


class ReleaseTest(unittest.TestCase):
    def test_published_feed_matches_reproducible_bundle(self):
        with tempfile.TemporaryDirectory() as folder:
            package = Path(folder) / XPI.name
            build(package)
            published = json.loads((HERE.parent / "updates.json").read_bytes())
            self.assertEqual(update_manifest(package), published)
            with ZipFile(package) as archive:
                self.assertIsNone(archive.testzip())
                self.assertEqual(set(archive.namelist()), {"bootstrap.js", "manifest.json", "preferences.xhtml",
                                                           "locale/en-US/zotero-mineru.ftl"})
                manifest = json.loads(archive.read("manifest.json"))
                script = archive.read("bootstrap.js").decode()
            self.assertIn("KaTeX 0.19.6", script)
            self.assertIn("Copyright (c) 2013-2020 Khan Academy and other contributors", script)
            installer = Path(folder) / WINDOWS.name
            installer.write_bytes(windows_bundle())
            self.assertIn(f"{REPO}/releases/download/v{manifest['version']}/{WINDOWS.name}", script)
            self.assertIn(hashlib.sha256(installer.read_bytes()).hexdigest(), script)
            with ZipFile(installer) as archive:
                self.assertIsNone(archive.testzip())
                self.assertIn("components.ps1", archive.namelist())
                self.assertNotIn("semantic.py", archive.namelist())
                self.assertNotIn("knowledgeIndex(", script)
                self.assertNotIn("/semantic", script)
                self.assertFalse(any(name.startswith("models/") for name in archive.namelist()))
                self.assertEqual(json.loads(archive.read("zotero/manifest.json")), manifest)
                self.assertFalse(any(name.startswith(".") or ".." in name for name in archive.namelist()))
            app = manifest["applications"]["zotero"]
            self.assertEqual(app["id"], "mineru-local@local.zotero")
            self.assertEqual(app["update_url"], "https://raw.githubusercontent.com/linyang78/zotero-mineru/main/updates.json")
            update, = published["addons"][app["id"]]["updates"]
            self.assertEqual(update["update_link"], f"{REPO}/releases/download/v{manifest['version']}/zotero-mineru.xpi")
            self.assertEqual(update["update_hash"], "sha256:" + hashlib.sha256(package.read_bytes()).hexdigest())

    def test_installer_dependencies_have_versions_and_hashes(self):
        for name in ("cloud.lock", "gpu.lock", "notebook.lock"):
            lines = (HERE.parent / name).read_text(encoding="utf8").splitlines()
            requirements = [line.strip() for line in lines if line.strip() and not line.startswith("#")]
            self.assertTrue(requirements)
            for line in requirements:
                self.assertRegex(line, r"^[\w.-]+==[\w.+-]+(?: --hash=sha256:[0-9a-f]{64})+$", name)

    def test_english_readme_has_no_cjk_and_uses_new_filename(self):
        readme = (HERE.parent / "README.md").read_text(encoding="utf-8")
        self.assertIsNone(re.search(r"[\u3000-\u303f\u3400-\u9fff\uf900-\ufaff\uff01-\uffef]", readme))
        self.assertIn("releases/latest/download/zotero-mineru.xpi", readme)
        self.assertNotIn("mineru-local.xpi", readme)
