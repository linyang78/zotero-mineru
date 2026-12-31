"""Build the Zotero plugin without bundling any local configuration or tests."""

import argparse
import hashlib
import io
import json
from pathlib import Path
from zipfile import ZipFile, ZipInfo

HERE = Path(__file__).resolve().parent
XPI = HERE.parent / "dist" / "zotero-mineru.xpi"
REPO = "https://github.com/linyang78/zotero-mineru"
WINDOWS = XPI.with_name("zotero-mineru-windows.zip")
COMPONENT_FILES = (
    "components.ps1", "gpu.lock", "cloud.lock", "notebook.lock", "models.sha256", "requirements.txt",
    "setup.ps1", "install-caj.ps1", "download.py", "zotero/manifest.json", "zotero/qa_documents.py",
    "job_store.py", "review_pages.py", "semantic.py",
    "agentero/bridge.py", "agentero/configure.py", "server.py", "service_update.py", "engine.py", "cloud.py",
    "scheduler.py", "gpu_policy.py", "gpu_worker.py", "doc_cost.py", "benchmark_gpu.py",
    "caj.py", "client.py", "desktop.py", "desktop_locale.py", "status.py",
    "start.cmd", "stop.cmd", "desktop.cmd", "status.cmd",
)


def write(archive, name, text):
    # Fixed timestamps, LF and uncompressed entries give the same digest on all hosts.
    info = ZipInfo(name)
    info.create_system = 3
    info.external_attr = 0o100644 << 16
    archive.writestr(info, text)


def windows_bundle():
    data = io.BytesIO()
    with ZipFile(data, "w") as archive:
        for name in COMPONENT_FILES:
            text = (HERE.parent / name).read_text(encoding="utf-8")
            if name.endswith(".cmd"):
                text = text.replace("\n", "\r\n")
            write(archive, name, text)
    return data.getvalue()


def katex():
    vendor = HERE / "vendor"
    code = (vendor / "katex.min.js").read_text(encoding="utf-8")
    license_text = (vendor / "KATEX-LICENSE.txt").read_text(encoding="utf-8")
    if hashlib.sha256(code.encode()).hexdigest() != "44911655bc66ff7c0e5c0b9b60b6cc9a8f53aafee64c7e3398da672d306c5cf8":
        raise ValueError("KaTeX 0.19.6 bundle digest mismatch")
    return (f"/* KaTeX 0.19.6\n{license_text}\n*/\n"
            "const MineruKatex = (() => { const module = {exports:{}}; const exports = module.exports;\n"
            + code + "\nreturn module.exports; })();\n")


def build(target=XPI, *, release=False):
    target.parent.mkdir(exist_ok=True)
    blob = windows_bundle()
    if release:
        WINDOWS.write_bytes(blob)
    version = json.loads((HERE / "manifest.json").read_bytes())["version"]
    installer = (f"const COMPONENT_VERSION = '{version}';\n"
                 f"const COMPONENT_URL = '{REPO}/releases/download/v{version}/{WINDOWS.name}';\n"
                 f"const COMPONENT_SHA256 = '{hashlib.sha256(blob).hexdigest()}';\n")
    with ZipFile(target, "w") as archive:
        for name in ("manifest.json", "preferences.xhtml", "locale/en-US/zotero-mineru.ftl"):
            write(archive, name, (HERE / name).read_text(encoding="utf-8"))
        scripts = ("language.js", "bootstrap.js", "notebook.js", "notebook_notes.js",
                   "notebook_query.js", "notebook_read.js", "sync.js", "settings.js",
                   "components.js", "installer.js", "tasks.js", "attachment.js", "storage.js", "storage_dialog.js",
                   "quality.js", "page_changes.js", "review.js", "pdf_view.js", "markdown_view.js", "workspace.js",
                   "history.js", "history_backup.js", "history_dialog.js", "columns.js", "library_status.js",
                   "collection_rules.js", "reader_sidebar.js", "docx.js", "export_latex.js", "export_bundle.js",
                   "formats.js", "evidence.js", "knowledge_index.js", "knowledge.js")
        write(archive, "bootstrap.js", installer + katex() + "\n".join(
            (HERE / name).read_text(encoding="utf-8") for name in scripts))


def update_manifest(package):
    with ZipFile(package) as archive:
        manifest = json.loads(archive.read("manifest.json"))
    app = manifest["applications"]["zotero"]
    version = manifest["version"]
    update = {
        "version": version,
        "update_link": f"{REPO}/releases/download/v{version}/{XPI.name}",
        "update_hash": "sha256:" + hashlib.sha256(package.read_bytes()).hexdigest(),
        "applications": {"zotero": {k: app[k] for k in ("strict_min_version", "strict_max_version")}},
    }
    return {"addons": {app["id"]: {"updates": [update]}}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--release", action="store_true", help="Also write the GitHub update feed")
    args = parser.parse_args()
    build(release=args.release)
    print(XPI)
    if args.release:
        print(WINDOWS)
        feed = HERE.parent / "updates.json"
        feed.write_text(json.dumps(update_manifest(XPI), indent=2) + "\n", encoding="utf-8")
        print(feed)
