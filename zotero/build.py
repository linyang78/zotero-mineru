"""Build the Zotero plugin without bundling any local configuration or tests."""

import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile, ZipInfo

HERE = Path(__file__).resolve().parent
XPI = HERE.parent / "dist" / "zotero-mineru.xpi"
REPO = "https://github.com/linyang78/zotero-mineru"


def build(target=XPI):
    target.parent.mkdir(exist_ok=True)
    # Fixed timestamps, LF and uncompressed entries give the same digest on all hosts.
    with ZipFile(target, "w") as archive:
        def write(name, text):
            info = ZipInfo(name)
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, text)

        for name in ("manifest.json", "preferences.xhtml"):
            write(name, (HERE / name).read_text(encoding="utf-8"))
        scripts = ("language.js", "bootstrap.js", "notebook.js", "settings.js")
        write("bootstrap.js", "\n".join((HERE / name).read_text(encoding="utf-8") for name in scripts))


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
    build()
    print(XPI)
    if args.release:
        feed = HERE.parent / "updates.json"
        feed.write_text(json.dumps(update_manifest(XPI), indent=2) + "\n", encoding="utf-8")
        print(feed)
