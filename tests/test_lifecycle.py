"""Isolated tests for the service process, client leases and safe shutdown."""
import json
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

import client
from agentero.configure import check_service
from server import create_app
from tests.local_jobs import LocalJobs


class LifecycleTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.jobs = LocalJobs(self.root / "outputs")
        self.jobs.scheduler.config_path = self.root / "scheduler.json"
        self.clock = self.enterContext(patch("server.monotonic", return_value=100))
        self.enterContext(patch("server.IDLE_CHECK_SECONDS", .01))
        self.app = create_app(self.jobs, "test", "fake", install_id="a"*32)
        self.app.state.server = SimpleNamespace(should_exit=False)
        self.api = self.enterContext(TestClient(self.app, base_url="http://localhost"))

    def test_local_semantic_search_protects_text_and_never_creates_a_job(self):
        data = {"query": "test-private-query", "passages": ["test-private-passage"]}
        post = lambda value: self.api.post("/semantic", json=value)
        with patch("server.semantic_search", return_value=[0.85]) as score:
            self.assertEqual(post(data).status_code, 401)
            self.api.headers["Authorization"] = "Bearer test"
            for invalid in (dict(data, provider="cloud"), dict(data, passages="wrong"), dict(data, query=123)):
                failure = post(invalid)
                self.assertEqual(failure.status_code, 400)
                self.assertNotIn("test-private", failure.text)
            score.assert_not_called()
            success = post(data)
            self.assertEqual(success.json(), {"scores": [0.85]})
            self.assertEqual(success.headers["cache-control"], "no-store")
            score.assert_called_once_with(data["query"], data["passages"])
            score.side_effect = RuntimeError("test-private-passage")
            failure = post(data)
            self.assertEqual(failure.status_code, 503)
            self.assertNotIn("test-private", failure.text)
        self.assertEqual(post(dict(data, query=" ")).status_code, 400)
        self.assertEqual(self.jobs.preparing, 0)
        self.assertFalse(self.jobs.jobs)

    def test_heartbeat_expiry_release_auth_and_ownership(self):
        data = self.api.get("/health").json()
        self.assertEqual(data["service_idle_seconds"], 0)
        self.assertEqual(data["scheduler"]["service_idle_seconds"], 0)
        self.assertEqual(data["install_id"], "a"*32)
        self.assertEqual(data["api_version"], 1)
        beat = {"client_id":"test-client"}
        post = lambda value: self.api.post("/heartbeat", json=value)
        self.assertEqual(post(beat).status_code, 401)
        self.api.headers["Authorization"] = "Bearer test"
        for invalid in ({"client_id":"../bad"}, {"client_id":"x"*65}, dict(beat, active="false")):
            self.assertEqual(post(invalid).status_code, 422)
        self.assertEqual(post(beat).json()["clients"], 1)
        self.assertEqual(post(beat).json()["clients"], 1)
        self.clock.return_value += data["heartbeat_ttl"]-1
        self.assertEqual(post({"client_id":"desktop"}).json()["clients"], 2)
        self.assertEqual(self.api.post("/stop").status_code, 409)
        self.clock.return_value += 1
        self.assertEqual(self.api.get("/health").json()["clients"], 1)
        self.assertEqual(post({"client_id":"desktop", "active":False}).json()["clients"], 0)
        self.assertEqual(self.api.post("/stop?install_id=other").status_code, 409)
        self.assertEqual(self.api.post("/stop?install_id="+"a"*32).status_code, 200)
        self.assertEqual(post(beat).status_code, 503)

    def test_prewarm_is_protected_and_counts_as_active_work(self):
        self.assertEqual(self.api.post('/control', json={'action':'prewarm'}).status_code, 401)
        self.api.headers["Authorization"] = "Bearer test"
        scheduler = self.jobs.scheduler
        with patch.object(scheduler, 'control') as control:
            self.assertEqual(self.api.post('/control', json={'action':'prewarm'}).status_code, 200)
            control.assert_called_once_with('prewarm', {})
            response = self.api.post('/control', json={'action':'configure', 'simulation_link':True, 'adaptive_idle':False})
            self.assertEqual(response.status_code, 200)
            control.assert_called_with('configure', {'simulation_link':True, 'adaptive_idle':False})
            self.assertEqual(self.api.post('/control', json={'action':'configure', 'adaptive_idle':1}).status_code, 422)
        for stage in ('queued', 'running'):
            with patch.object(scheduler, 'prewarm', stage, create=True):
                self.assertFalse(self.api.get('/health').json()['idle'])
                self.assertEqual(self.api.post('/stop').status_code, 409)
                self.assertFalse(self.app.state.server.should_exit)

    def test_idle_exit_waits_for_preparation_local_cloud_and_active_client(self):
        self.api.headers["Authorization"] = "Bearer test"
        def configure(seconds):
            return self.api.post("/control", json={"action":"configure", "service_idle_seconds":seconds})
        for invalid in (-1, 299, 86401):
            self.assertEqual(configure(invalid).status_code, 400)
        self.assertEqual(configure(True).status_code, 422)
        self.assertEqual(configure(86400).status_code, 200)
        self.assertEqual(configure(0).status_code, 200)
        self.assertEqual(configure(300).json()["service_idle_seconds"], 300)
        self.assertEqual(json.loads(self.jobs.scheduler.config_path.read_bytes())["service_idle_seconds"], 300)
        for state in ("preparing", "queued", "running", "cloud"):
            with self.jobs.lock:
                self.jobs.preparing = int(state == "preparing")
                self.jobs.jobs.clear()
                if state != "preparing":
                    self.jobs.jobs["test"] = ({"provider":"cloud", "status":"running"} if state=="cloud"
                                              else {"status":state})
                self.clock.return_value += 400
            time.sleep(.04)
            self.assertFalse(self.app.state.server.should_exit)
        self.api.post("/heartbeat", json={"client_id":"desktop"})
        with self.jobs.lock:
            self.jobs.jobs.clear()
        self.clock.return_value += 80
        time.sleep(.04)
        self.assertFalse(self.app.state.server.should_exit)
        self.api.post("/heartbeat", json={"client_id":"desktop", "active":False})
        self.clock.return_value += 299
        self.api.get("/health")
        time.sleep(.04)
        self.assertFalse(self.app.state.server.should_exit)
        self.clock.return_value += 1
        for _ in range(100):
            if self.app.state.server.should_exit:
                break
            time.sleep(.01)
        self.assertTrue(self.app.state.server.should_exit)


class StartupTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch("client.ROOT", root))
        (root / ".local").mkdir()
        (root / ".local/installation-id").write_text("a"*32)
        self.token = self.enterContext(patch("client.TOKEN"))
        self.token.read_text.return_value = "synthetic"
        self.spawn = self.enterContext(patch("client.subprocess.Popen"))
        self.enterContext(patch("client.time.sleep"))
        self.info = {"status":"ok", "api_version":1, "install_id":"a"*32,
                     "engine":"lmdeploy", "gpu":"fake", "build":"b"*16}

    def test_retries_start_once_and_timeout(self):
        def offline(request):
            raise httpx.ConnectError("offline")
        self.spawn.return_value.poll.return_value = None
        with httpx.Client(transport=httpx.MockTransport(offline), base_url="http://test.invalid") as api:
            with self.assertRaisesRegex(RuntimeError, "超时"):
                client.connect(api, start=True)
        self.spawn.assert_called_once()
        self.token.read_text.assert_not_called()

    def test_port_conflicts_never_receive_token(self):
        for invalid in ({"status":"ok"}, dict(self.info, api_version=2), dict(self.info, install_id="c"*32),
                        dict(self.info, build="malformed")):
            with patch("client.httpx.Client") as factory:
                api = factory.return_value.__enter__.return_value
                api.get.return_value = httpx.Response(200, json=invalid)
                with self.assertRaises(RuntimeError):
                    client.heartbeat("desktop")
                with self.assertRaises(SystemExit):
                    client.stop()
                api.post.assert_not_called()
        self.spawn.assert_not_called()
        self.token.read_text.assert_not_called()
        with patch("agentero.configure.HTTPConnection") as conn:
            response = conn.return_value.getresponse.return_value
            response.status = 200
            response.read.return_value = b'{"status":"ok"}'
            with self.assertRaises(ValueError):
                check_service("x"*32)
            conn.return_value.request.assert_called_once_with("GET", "/health")

    def test_batch_releases_lease_and_rejects_bad_auth_without_retry(self):
        events = []
        allowed = True
        def handle(request):
            if request.url.path == "/health":
                self.assertNotIn("Authorization", request.headers)
                return httpx.Response(200, json=self.info)
            self.assertEqual(request.headers["Authorization"], "Bearer synthetic")
            if request.url.path == "/heartbeat":
                events.append(json.loads(request.content)["active"])
                return httpx.Response(200 if allowed else 401, json={"status":"ok"})
            events.append(request.url.path)
            return httpx.Response(400, json={"detail":"bad document"})
        api = httpx.Client
        with patch("client.httpx.Client", side_effect=lambda **kw: api(transport=httpx.MockTransport(handle), **kw)):
            self.assertEqual(client.batch([Path("x.pdf")], "advanced", lambda *args:None), 1)
            self.assertEqual(events, [True, "/jobs", False])
            events.clear()
            allowed = False
            with self.assertRaisesRegex(RuntimeError, "令牌"):
                client.batch([Path("x.pdf")], "advanced", lambda *args:None)
            self.assertEqual(events, [True])
        self.spawn.assert_not_called()
