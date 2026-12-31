"""Disposable Zotero tests. MINERU_TEST_NOTEBOOK_LIST=1 also checks read-only notebook discovery."""

import json
import os
import subprocess
import sys
from pathlib import Path
from tempfile import mkdtemp
from zipfile import ZipFile

from build import HERE, build
from headless import run_headless


def new_workspace():
    work = HERE.parent / ".work"
    work.mkdir(exist_ok=True)
    root = Path(mkdtemp(prefix="zotero-", dir=work))
    print(f"Isolated run in {root}", flush=True)
    return root


def prepare_profile(root, extra_prefs=None):
    profile = root / "profile"
    extensions = profile / "extensions"
    extensions.mkdir(parents=True)
    data = root / "data"
    data.mkdir()
    prefs = {
        "extensions.autoDisableScopes": 0,
        "extensions.startupScanScopes": 1,
        "extensions.zotero.firstRun2": False,
        "extensions.zotero.firstRunGuidance": False,
        "extensions.zotero.httpServer.enabled": False,
        "extensions.zotero.sync.autoSync": False,
        "extensions.zotero.automaticScraperUpdates": False,
        "extensions.zoteroWinWordIntegration.skipInstallation": True,
        "extensions.zoteroOpenOfficeIntegration.skipInstallation": True,
        "extensions.update.enabled": False,
        "network.proxy.type": 1,
        "network.proxy.http": "127.0.0.1",
        "network.proxy.http_port": 1,
        "network.proxy.ssl": "127.0.0.1",
        "network.proxy.ssl_port": 1,
        "network.proxy.no_proxies_on": "localhost, 127.0.0.1",
        "extensions.zotero.useDataDir": True,
        "extensions.zotero.dataDir": str(data),
        "app.update.auto": False,
        "app.update.enabled": False,
        "network.captive-portal-service.enabled": False,
        "network.connectivity-service.enabled": False,
        "extensions.getAddons.cache.enabled": False,
        "extensions.systemAddon.update.enabled": False,
    }
    prefs.update(extra_prefs or {})
    (profile / "user.js").write_text(
        "".join(f'user_pref("{k}", {json.dumps(v)});\n' for k, v in prefs.items())
    )
    return profile, data, extensions


def launch(root, config, harness, *, timeout=120, visible=False, instrument=None):
    exe = Path(os.environ["ProgramFiles"]) / "Zotero" / "zotero.exe"
    profile, data, extensions = prepare_profile(root)
    config.update(root=str(root), data=str(data))
    bundle = root / "production.xpi"
    build(bundle)
    with ZipFile(bundle) as zipin:
        manifest = zipin.read("manifest.json")
        preferences = zipin.read("preferences.xhtml")
        locale = zipin.read("locale/en-US/zotero-mineru.ftl")
        plugin_id = json.loads(manifest)["applications"]["zotero"]["id"]
        script = zipin.read("bootstrap.js").decode()
    if instrument:
        script = instrument(script)
    if not visible:
        harness = """if (!Components.classes["@mozilla.org/gfx/info;1"]
            .getService(Components.interfaces.nsIGfxInfo).isHeadless) throw new Error("Expected headless Zotero");
        """ + harness
    with ZipFile(extensions / (plugin_id + ".xpi"), "w") as archive:
        archive.writestr("manifest.json", manifest)
        archive.writestr("preferences.xhtml", preferences)
        archive.writestr("locale/en-US/zotero-mineru.ftl", locale)
        archive.writestr("bootstrap.js", script + "\nconst fixture = " + json.dumps(config) + ";\n" + harness)
    if not visible:
        return run_headless(exe, root, timeout, real_home=bool(config.get("readNotebooks") or config.get("live")))
    subprocess.run([exe, "-wait-for-browser", "-no-remote", "-profile", profile, "-datadir", data],
                   timeout=timeout, check=True, env={**os.environ, "TEMP": str(root), "TMP": str(root)})


def test_zotero(pdf=None):
    root = new_workspace()
    source = root / "测试 论文.pdf"
    if pdf:
        source = Path(pdf).resolve(strict=True)
        if source.suffix.lower() != ".pdf":
            raise ValueError("Expected a PDF")
    else:
        source.write_bytes(
            b"%PDF-1.4\n"
            b"1 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj\n"
            b"2 0 obj\n<</Type/Pages/Count 1/Kids[3 0 R]>>\nendobj\n"
            b"3 0 obj\n<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 300]>>\nendobj\n"
            b"xref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n"
            b"0000000054 00000 n \n0000000105 00000 n \n"
            b"trailer\n<</Root 1 0 R/Size 4>>\nstartxref\n170\n%%EOF\n"
        )
        (root / "补充.caj").write_bytes(b"CAJ")
        for kind in ("pdf", "caj"):
            folder = root / kind
            (folder / "images").mkdir(parents=True)
            (folder / "images" / "fig.jpg").write_bytes(b"fixture")
            (folder / "paper.md").write_text(f"{kind}\n![Figure](images/fig.jpg)\n", encoding="utf-8")
    out = root / "out"
    out.mkdir()
    config = {"path": str(source), "live": bool(pdf),
              "readNotebooks": os.getenv("MINERU_TEST_NOTEBOOK_LIST") == "1"}
    launch(root, config, (HERE / "test.js").read_text(encoding="utf-8"), timeout=3600 if pdf else 120)
    report = (root / "report.txt").read_text(encoding="utf-8")
    print(report)
    assert report.startswith("PASS"), report
    exports = list(out.glob("*/*.md"))
    assert len(exports) == (2 if pdf else 4)
    if not pdf:
        assert all((md.parent / "images" / "fig.jpg").read_bytes() == b"fixture" for md in exports)


if __name__ == "__main__":
    test_zotero(*sys.argv[1:])
