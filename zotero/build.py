"""Build the Zotero plugin without bundling any local configuration or tests."""

from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

HERE = Path(__file__).resolve().parent
XPI = HERE.parent / "dist" / "mineru-local.xpi"


def build(target=XPI):
    target.parent.mkdir(exist_ok=True)
    with ZipFile(target, "w", ZIP_DEFLATED) as archive:
        archive.write(HERE / "manifest.json", "manifest.json")
        archive.write(HERE / "preferences.xhtml", "preferences.xhtml")
        scripts = ("bootstrap.js", "notebook.js", "settings.js")
        archive.writestr("bootstrap.js", b"\n".join((HERE / name).read_bytes() for name in scripts))


if __name__ == "__main__":
    build()
    print(XPI)
