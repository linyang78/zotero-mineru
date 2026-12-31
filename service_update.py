"""Validate a staged service on a private port before changing the active version."""

import json
import os
import re
import secrets
import socket
import sys
import tempfile
import threading
import time
from contextlib import closing
from http.client import HTTPConnection
from pathlib import Path


class UpdateError(Exception):
    pass


def identity(root):
    path = root / ".local" / "installation-id"
    value = path.read_text("ascii").strip() if path.is_file() else ""
    return value if re.fullmatch("[0-9a-f]{32}", value) else ""


def request(connection, path, *, token="", method="GET"):
    headers = {"Authorization": "Bearer " + token} if token else {}
    connection.request(method, path, headers=headers)
    response = connection.getresponse()
    return response.status, json.loads(response.read(65536))


def guard(root, port, token_file, *, stop):
    """No credentials or control commands go to an external or unidentified service."""
    with closing(HTTPConnection("127.0.0.1", port, timeout=5)) as conn:
        try:
            conn.connect()
        except ConnectionRefusedError:
            return
        expected = identity(root)
        if not expected:
            raise UpdateError("external")
        status, data = request(conn, "/health")
        if status != 200 or data.get("install_id") != expected:
            raise UpdateError("external")
        if data.get("api_version") != 1:
            raise UpdateError("incompatible")
        if (data.get("status") != "ok" or data.get("clients") != 0 or data.get("idle") is not True
                or any(data.get("queue", {}).get(key) != 0 for key in ("preparing", "queued", "running"))):
            raise UpdateError("busy")
        if not stop:
            return
        if not token_file.is_file() or conn.sock is None:
            raise UpdateError("auth")
        token = token_file.read_text("ascii").strip()
        status, data = request(conn, "/stop?install_id=" + expected, token=token, method="POST")
        if status in (401, 403):
            raise UpdateError("auth")
        if status != 200 or data.get("status") != "stopping":
            raise UpdateError("busy")
    for _ in range(60):
        try:
            socket.create_connection(("127.0.0.1", port), timeout=5).close()
        except ConnectionRefusedError:
            return
        time.sleep(.25)
    raise UpdateError("busy")


def probe(root, version, scratch):
    # The staged server must not see saved credentials, old tasks or real outputs.
    os.environ.update(USERPROFILE=str(scratch), HOME=str(scratch))
    sys.path.insert(0, str(root))
    import server
    import uvicorn

    legacy = version == "1.9.0"
    expected = identity(root)
    if not legacy and not expected:
        raise UpdateError("incompatible")
    token = secrets.token_urlsafe(32)
    cloud = (root / ".local/cloud-only").is_file()
    jobs = server.Jobs(scratch / "outputs", config_path=root / ".local" / "scheduler.json")
    options = {} if legacy else {"install_id": expected}
    gpu = "Cloud only" if cloud else jobs.scheduler.monitor.name
    app = server.create_app(jobs, token, gpu, **options)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        config = uvicorn.Config(app, access_log=False, proxy_headers=False, log_level="error")
        runner = app.state.server = uvicorn.Server(config)
        thread = threading.Thread(target=runner.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            for _ in range(150):
                if runner.started or not thread.is_alive():
                    break
                time.sleep(.1)
            if not runner.started:
                raise UpdateError("probe")
            with closing(HTTPConnection(*sock.getsockname(), timeout=5)) as conn:
                status, data = request(conn, "/health")
                if (status != 200 or data.get("status") != "ok" or data.get("build") != server.BUILD
                        or data.get("scheduler", {}).get("server_version") != version):
                    raise UpdateError("probe")
                if not legacy and (data.get("api_version") != 1 or data.get("install_id") != expected):
                    raise UpdateError("incompatible")
                if data.get("engine") != ("cloud" if cloud else "lmdeploy") or (cloud and "torch" in sys.modules):
                    raise UpdateError("incompatible")
                if (request(conn, "/jobs/test")[0] != 401
                        or request(conn, "/jobs/test", token=token)[0] != 404):
                    raise UpdateError("auth")
                if request(conn, "/stop", token=token, method="POST")[0] != 200:
                    raise UpdateError("probe")
        finally:
            runner.should_exit = True
            thread.join(5)
        if thread.is_alive():
            raise UpdateError("probe")


if __name__ == "__main__":
    action, target = sys.argv[1:]
    try:
        if action == "probe":
            with tempfile.TemporaryDirectory() as folder:
                probe(Path.cwd(), target, Path(folder))
        elif action in ("check", "stop"):
            guard(Path(target), 18765, Path.home() / ".mineru-local/token", stop=action == "stop")
        else:
            raise UpdateError("incompatible")
    except UpdateError as exc:
        sys.exit("update:" + str(exc))
    except Exception:
        sys.exit("update:probe" if action == "probe" else "update:external")
