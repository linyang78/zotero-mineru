"""Run local-only checks in a fresh Zotero profile. No real notebook credentials are used."""
import argparse
import hashlib
import json
import re
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from zipfile import ZipFile

from build import HERE, windows_bundle
from test import launch, new_workspace
from headless import run_headless


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def gpu_checks(root, inputs, result):
    exports = list((root / "exports").glob("*/*.md"))
    assert len(exports) == 2
    for index, (doc, anchors, pages) in enumerate([
        (inputs[0], ["blue rotor completed seven cycles", "copper winding stayed cool"], 2),
        (inputs[1], ["amber sensor recorded nine pulses"], 1),
    ]):
        folder = HERE.parent / "outputs" / ("advanced-" + doc.suffix[1:] + "-" + digest(doc))
        md = folder / "paper.md"
        text = md.read_text(encoding="utf-8")
        exported, = [path for path in exports if path.stem == doc.stem]
        middle = json.loads((folder / "middle_json.json").read_bytes())
        images = re.findall(r'!\[[^\]]*\]\((images/[^)]+)\)', text)
        assert len(middle["pages"]) == pages and all(a in text for a in anchors)
        assert digest(md) == digest(exported)
        assert all(digest(exported.parent / p) == digest(folder / p) for p in images)
        compact = re.sub(r"[\s{}]", "", text)
        assert ("s=2t^2" if index == 0 else "y=3x+2") in compact
        assert "\\tag1" in compact
        if index == 0:
            assert images and "|2|24|" in compact and "|3|36|" in compact
        result["documents"].append(dict(name=doc.name, pages=pages, md_bytes=md.stat().st_size,
            input_sha256=digest(doc), md_sha256=digest(md), image_links=len(images),
            display_math=text.count("$$")//2, table_rows_checked=2 if index == 0 else 0, anchors=anchors))


class SyntheticHTTP(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path == "/installer":
            self.send_response(200)
            self.end_headers()
            self.wfile.write(windows_bundle() if self.server.valid else b"invalid")
            self.server.valid = True
            return
        if self.path == "/disconnect":
            self.close_connection = True
            return
        status = int(self.path[1:]) if self.path[1:].isdigit() else 200
        if self.path == "/redirected":
            self.server.followed = True
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        if status == 302:
            self.send_header("Location", "/redirected")
        self.end_headers()
        body = {"status":"ok", "detail":"synthetic error"}
        if self.path == "/health":
            body.update(gpu="GPU Test", engine="lmdeploy", scheduler={"mode":"idle","idle_seconds":300,
                        "reserve_mib":5120,"server_version":"1.7.0"}, cloud={"token_setup":True,"configured":False})
        if self.command == "POST":
            raw = self.rfile.read(int(self.headers["Content-Length"]))
            if self.path == "/settings/cloud-token":
                body = {"configured":raw == b"synthetic-cloud-secret"
                        and self.headers.get("Authorization") == "Bearer local-test"}
            else:
                body = json.loads(raw)
            body["auth"] = self.headers.get("Authorization") == "Bearer local-test"
        self.wfile.write(b"invalid" if self.path == "/invalid" else json.dumps(body).encode())

    do_POST = do_GET


def instrument_transport(script, url):
    # Only the disposable XPI gets a loopback URL, a fake home, short timer and offline CLI.
    script = re.sub(r"const COMPONENT_URL = '[^']+';", f"const COMPONENT_URL = '{url}/installer';", script)
    changes = {
        "'http://127.0.0.1:18765'": json.dumps(url),
        "PathUtils.join(home, '.mineru-local', 'token')": "PathUtils.join(fixture.root, 'token')",
        "const command = await findCLI(options.path);":
            "const command = args[0] === 'missing' ? fixture.missing : fixture.python;",
        "arguments: login ? args : [...args, '--json']":
            "arguments: [fixture.fake, fixture.root, ...args, ...(login ? [] : ['--json'])]",
        "listing ? 90000 : 660000": "args[0] === 'sleep' ? 300 : 30000",
    }
    for old, new in changes.items():
        if script.count(old) != 1:
            raise ValueError("Check the isolation hook: " + old)
        script = script.replace(old, new)
    return script


def run(mode):
    root = new_workspace()
    config = {"mode":mode, "live":mode=="gpu"}
    scripts = ["qa.js"]
    if mode == "gpu":
        from qa_documents import make_documents
        inputs = make_documents(root)
        (root / "exports").mkdir()
        config["documents"] = list(map(str, inputs))
        before = [digest(p) for p in inputs]
        scripts.append("qa_gpu.js")
    elif mode == "restart":
        config["knowledgeRestart"] = True
        scripts.extend(["qa_notebook_notes.js", "qa_knowledge_index.js"])
    elif mode == "formulas":
        from qa_motor import make_motor_fixture
        pdf, labels = make_motor_fixture(root)
        config.update(pdf=str(pdf), labels=str(labels))
        scripts.extend(["qa_formulas.js", "qa_pdf_view.js"])
    elif mode == "offline":
        from qa_documents import make_documents
        from reportlab.pdfgen.canvas import Canvas
        pdf, _ = make_documents(root)
        long_pdf = root / "long.pdf"
        document = Canvas(str(long_pdf), pagesize=(612, 792), invariant=1)
        for page in range(1, 121):
            document.drawString(56, 720, f"Synthetic page {page}")
            if page == 120:
                document.rect(90, 180, 425, 405, fill=1)
            document.showPage()
        document.save()
        config.update(pdf=str(pdf), longPdf=str(long_pdf))
        scripts.extend(["qa_files.js", "qa_notebook.js", "qa_notebook_notes.js", "qa_notebook_query.js",
                        "qa_notebook_read.js", "qa_tasks.js", "qa_sync.js",
                        "qa_attachment.js", "qa_storage.js", "qa_storage_dialog.js",
                        "qa_quality.js", "qa_page_changes.js", "qa_review.js",
                        "qa_pdf_view.js", "qa_markdown_view.js", "qa_workspace.js",
                        "qa_history.js", "qa_history_backup.js", "qa_history_dialog.js",
                        "qa_columns.js", "qa_library_status.js", "qa_collection_rules.js", "qa_reader_sidebar.js",
                        "qa_docx.js", "qa_export_latex.js", "qa_export_bundle.js", "qa_formats.js",
                        "qa_evidence.js", "qa_knowledge_index.js", "qa_knowledge.js"])
    elif mode == "ui":
        scripts.append("qa_ui.js")
    elif mode == "transport":
        scripts.extend(["qa_transport.js", "qa_settings.js"])
    harness = "\n".join((HERE / f).read_text(encoding="utf-8") for f in scripts)
    if mode == "transport":
        python = Path(os.environ["APPDATA"]) / "uv/tools/notebooklm-mcp-cli/Scripts/python.exe"
        if not python.is_file():
            raise SystemExit("Missing local nlm Python, transport checks unavailable.")
        with ThreadingHTTPServer(("127.0.0.1", 0), SyntheticHTTP) as server:
            server.followed = False
            server.valid = False
            config.update(localURL=f"http://127.0.0.1:{server.server_port}", python=str(python),
                          missing=str(root / "missing.exe"), fake=str(HERE / "qa_nlm.py"))
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                launch(root, config, harness, instrument=lambda s: instrument_transport(s, config["localURL"]))
                assert not server.followed
            finally:
                server.shutdown()
    elif mode == "ui":
        # Only set the initial directory. The real system picker still needs a user selection.
        def initial_directory(script):
            return script.replace("return await fp.show()", """
  fp.displayDirectory = PathUtils.join(fixture.root, 'exports');
  fp.addToRecentDocs = false;
  return await fp.show()""")
        launch(root, config, harness, timeout=960, visible=True, instrument=initial_directory)
    else:
        launch(root, config, harness, timeout=600 if mode == "gpu" else 150)
    result = json.loads((root / "qa.json").read_bytes())
    if "error" in result:
        raise AssertionError(result["error"])
    if mode == "restart":
        assert not result["reopened"] and all(c["pass"] for c in result["checks"])
        run_headless(Path(os.environ["ProgramFiles"]) / "Zotero/zotero.exe", root, 90)
        again = json.loads((root / "qa.json").read_bytes())
        if "error" in again:
            raise AssertionError(again["error"])
        assert again["reopened"] and {"KIR1", "KIR2", "KIR3", "NIR1", "NIR2"} <= {c["id"] for c in again["checks"]}
        result["checks"].extend(again["checks"])
    with ZipFile(root / "production.xpi") as bundle:
        assert sorted(bundle.namelist()) == ["bootstrap.js", "locale/en-US/zotero-mineru.ftl",
                                            "manifest.json", "preferences.xhtml"]
        result["bundle_js_sha256"] = hashlib.sha256(bundle.read("bootstrap.js")).hexdigest()
    if mode == "gpu":
        assert before == [digest(p) for p in inputs]
        gpu_checks(root, inputs, result)
    (root / "summary.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    failures = [row for row in result["checks"] if not row["pass"]]
    print(f'{mode}: {len(result["checks"])} checks, {len(failures)} failed')
    assert not failures, failures
    print(root / "summary.json")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["offline", "restart", "gpu", "ui", "transport", "formulas"])
    run(parser.parse_args().mode)
