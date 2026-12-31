import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import DEFAULT, Mock, patch

import httpx

import client
from client import batch, documents, stop


class DocumentTest(unittest.TestCase):
    def test_nested_batch(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "子目录").mkdir()
            files = [root / "paper.PDF", root / "子目录" / "论文.caj"]
            for path in [*files, root / "notes.md"]:
                path.touch()
            self.assertCountEqual(documents([root]), files)


class BatchTest(unittest.TestCase):
    health = {"status": "ok", "engine": "lmdeploy", "gpu": "Test GPU", "build": "0123456789abcdef"}

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.enterContext(patch("client.ROOT", root))
        self.files = [root / "一.pdf", root / "二.caj"]
        self.md = str(root / "paper.md")
        self.messages = []
        self.requests = []
        self.payloads = []
        self.enterContext(patch("client.time.sleep"))
        self.start = self.enterContext(patch("client.subprocess.Popen"))
        self.enterContext(patch("client.TOKEN")).read_text.return_value = "synthetic"

    def submit(self, *replies, provider="local"):
        responses = iter(replies)

        def handle(request):
            self.requests.append(request.url.path)
            if request.method == "POST":
                self.payloads.append(json.loads(request.content))
            if request.url.path != "/health":
                self.assertEqual(request.headers.get("Authorization"), "Bearer synthetic")
            reply = next(responses)
            if isinstance(reply, Exception):
                raise reply
            return reply if isinstance(reply, httpx.Response) else httpx.Response(200, json=reply)

        api = httpx.Client(base_url="http://test.invalid", transport=httpx.MockTransport(handle))
        with patch("client.httpx.Client", return_value=api):
            return batch(self.files, "advanced", lambda *args: self.messages.append(args), provider=provider)

    def test_explicit_cloud_and_legacy_guard(self):
        with self.assertRaisesRegex(RuntimeError, "不支持官方云端"):
            self.submit(self.health, provider="cloud")
        self.assertFalse(self.payloads)
        info = dict(self.health, scheduler={}, cloud={"model":"vlm", "configured":True})
        done = dict(id="job", provider="cloud", status="done", markdown=self.md, cached=True)
        self.assertEqual(self.submit(info, done, done, provider="cloud"), 0)
        self.assertEqual([p["provider"] for p in self.payloads], ["cloud", "cloud"])
        self.assertEqual(self.submit(info, dict(done, provider="local"), done, provider="cloud"), 0)
        with self.assertRaisesRegex(RuntimeError, "不匹配"):
            self.submit(info, dict(done, provider="local", cached=False), provider="cloud")

    def test_queue_changes_cache_hit_and_legacy_result(self):
        queued = {"status": "queued", "id": "job", "position": 2}
        done = {"status": "done", "id": "job", "markdown": self.md}
        failed = self.submit(self.health, queued, queued, dict(queued, position=1),
                             dict(queued, position=0, status="running"), dict(done, cached=True),
                             {"status": "queued", "id": "job"}, dict(done, cached=False, pages=2, seconds=1.5))
        self.assertEqual(failed, 0)
        waiting = [m[1] for m in self.messages if "排队" in m[1]]
        self.assertEqual(len(waiting), 3)
        self.assertIn("2", waiting[0])
        self.assertIn("1", waiting[1])
        self.assertTrue(any("识别中" in m[1] for m in self.messages))
        self.assertIn((self.files[0], "已复用", self.md), self.messages)
        self.assertEqual(self.messages[-1], (self.files[1], "2 页 · 1.5 秒", self.md))
        self.assertTrue(all("priority" not in job for job in self.payloads))

    def test_rolling_window_replaces_finished_jobs_without_waiting_for_first(self):
        self.files += [self.files[0].with_name(f"论文{i}.pdf") for i in range(3)]
        waiting = [{"status": "queued", "id": str(i), "position": i + 1} for i in range(5)]
        ready = [dict(job, status="done", markdown=self.md) for job in waiting]
        delayed = dict(waiting[0], wait_reason="正在让出显存")
        failed = self.submit(dict(self.health, scheduler={}), *waiting[:4], delayed, *ready[1:4],
                             waiting[4], ready[0], ready[4])
        self.assertEqual(self.requests, ["/health"] + ["/jobs"] * 4 + [f"/jobs/{i}" for i in range(4)]
                         + ["/jobs", "/jobs/0", "/jobs/4"])
        self.assertTrue(all(job["priority"] == "batch" for job in self.payloads))
        self.assertIn("正在让出显存", " ".join(m[1] for m in self.messages))
        self.assertEqual(failed, 0)
        self.assertCountEqual([m[0] for m in self.messages if len(m) == 3], self.files)

    def test_priority_and_duplicate_content(self):
        modern = dict(self.health, scheduler={})
        running = {"status": "running", "id": "shared"}
        ready = dict(running, status="done", markdown=self.md, cached=True)
        self.assertEqual(self.submit(modern, running, running, ready, ready), 0)
        self.assertEqual([job["priority"] for job in self.payloads], ["normal", "normal"])
        self.assertCountEqual([m[0] for m in self.messages if len(m) == 3], self.files)
        self.files.pop()
        self.assertEqual(self.submit(modern, ready), 0)
        self.assertEqual(self.payloads[-1]["priority"], "interactive")

    def test_job_estimate_describes_only_the_current_paper(self):
        self.files.pop()
        job = {"id": "x", "status": "running", "pages": 21, "document_type": "公式密集", "estimate_seconds": 68.2}
        self.assertEqual(self.submit(dict(self.health, scheduler={}), job, dict(job, status="done",
                                     markdown=self.md, seconds=52)), 0)
        line = next(m[1] for m in self.messages if "识别中" in m[1])
        for fragment in ("21 页", "公式密集", "预计识别 1 分 9 秒"):
            self.assertIn(fragment, line)

    def release(self, *samples):
        def health(**fields):
            return httpx.Response(200, json=dict(self.health, scheduler={"mode": "暂停", "paused": True, **fields}))

        command = health(workers=[{"slot": 1}], memory={"worker_mib": 8192})
        snapshots = iter([command, *(health(**sample) for sample in samples)])

        def handle(request):
            self.requests.append(request.url.path)
            if request.method == "POST":
                self.assertEqual(json.loads(request.content), {"action": "release"})
                return command
            return next(snapshots)

        api = httpx.Client(transport=httpx.MockTransport(handle), base_url="http://test.invalid")
        with patch("client.httpx.Client", return_value=api):
            return client.control("release")["scheduler"]

    def test_release_waits_for_exit_and_memory_refresh(self):
        state = self.release(
            {"workers": [{"slot": 1}], "memory": {"worker_mib": 0}},
            {"workers": [], "memory": {"worker_mib": 32}},
            {"workers": [], "memory": {"worker_mib": 0}})
        self.assertEqual(self.requests, ["/health", "/control", "/health", "/health", "/health"])
        self.assertIn("0 MiB", client.release_note(state))
        unknown = self.release({"workers": [], "memory": {"worker_mib": None}})
        self.assertIn("读数不可用", client.release_note(unknown))
        self.assertIsNone(client.release_note(dict(state, prewarm="running")))
        self.start.assert_not_called()

    def test_release_never_repauses_or_claims_success_on_uncertainty(self):
        with self.assertRaisesRegex(RuntimeError, "未暂停"):
            self.release({"workers": [], "paused": False, "memory": {"worker_mib": 0}})
        self.assertEqual(self.requests.count("/control"), 1)
        with patch("client.time.monotonic", side_effect=[0,100]):
            with self.assertRaisesRegex(RuntimeError, "未确认"):
                self.release({"workers": [], "memory": {}})
        self.start.assert_not_called()

    def test_status_and_controls_do_not_start_service(self):
        def handle(request):
            self.requests.append(request.url.path)
            if request.url.path == "/control":
                self.assertEqual(request.headers.get("Authorization"), "Bearer synthetic")
                self.payloads.append(json.loads(request.content))
            else:
                self.assertNotIn("Authorization", request.headers)
            return httpx.Response(200, json=dict(self.health, scheduler={
                "mode": "测试", "paused": True, "workers": [], "memory": {"worker_mib": 0}}))

        api = httpx.Client
        with patch("client.httpx.Client", side_effect=lambda **kw: api(transport=httpx.MockTransport(handle), **kw)):
            client.control()
            for action in ("pause", "release", "resume"):
                client.control(action)
            client.control("configure", idle_seconds=300, max_workers=2, reserve_mib=5120)
        self.assertEqual(self.payloads, [{"action": "pause"}, {"action": "release"}, {"action": "resume"},
                         {"action": "configure", "idle_seconds": 300, "max_workers": 2, "reserve_mib": 5120}])
        with patch("client.httpx.Client") as cls:
            get = cls.return_value.__enter__.return_value.get
            get.side_effect = httpx.ConnectError("offline")
            with self.assertRaises((RuntimeError, httpx.ConnectError)):
                client.control("release")
            get.side_effect = None
            get.return_value = httpx.Response(200, json=self.health)
            with self.assertRaisesRegex(RuntimeError, "旧版"):
                client.control("pause")
            cls.return_value.__enter__.return_value.post.assert_not_called()
        self.start.assert_not_called()

    def test_document_errors_continue(self):
        result = self.submit(self.health, httpx.Response(400, json={"detail": "bad file"}),
                             {"status": "error", "error": "bad PDF"})
        self.assertEqual(result, 2)
        self.assertEqual(self.requests, ["/health", "/jobs", "/jobs"])

    def test_stopping_does_not_restart_or_submit(self):
        with self.assertRaisesRegex(RuntimeError, "停止"):
            self.submit(dict(self.health, status="stopping"))
        self.start.assert_not_called()
        self.assertEqual(self.requests, ["/health"])

    def test_service_failure_aborts_before_next_file(self):
        for failure, reason in [
            (httpx.Response(401), "令牌"),
            (httpx.Response(404), "任务"),
            (httpx.Response(503), "503"),
            (httpx.ReadError("error"), "连接"),
            (httpx.Response(200, text="<html>"), "响应"),
            ([], "响应"),
            ({"id": "other", "status": "done", "markdown": self.md}, "编号"),
            ({"id": "job", "status": "done"}, "结果"),
            ({"id": "job", "status": "done", "markdown": r"\\remote\share\x.md"}, "结果"),
            ({"id": "job", "status": "unknown"}, "状态"),
        ]:
            with self.subTest(reason=reason, failure=failure):
                self.requests.clear()
                with self.assertRaisesRegex(RuntimeError, reason):
                    self.submit(self.health, {"id": "job", "status": "running"}, failure)
                self.assertEqual(self.requests, ["/health", "/jobs", "/jobs/job"])
                self.start.assert_not_called()

    def test_stop_non_json_error(self):
        with patch("client.httpx.Client") as cls:
            api = cls.return_value.__enter__.return_value
            api.get.return_value = httpx.Response(200, json=self.health)
            api.post.return_value = httpx.Response(500, text="<html>")
            with self.assertRaisesRegex(SystemExit, "500"):
                stop()

    @patch.multiple("desktop", tk=DEFAULT, ttk=DEFAULT, ctypes=DEFAULT, os=DEFAULT, SchedulerPanel=DEFAULT,
                    batch=DEFAULT, threading=DEFAULT, filedialog=DEFAULT, messagebox=DEFAULT)
    def test_desktop_retry_does_not_reopen_old_folder(self, **mocks):
        import desktop

        mocks["filedialog"].askopenfilenames.return_value = [str(self.files[0])]
        mocks["tk"].Tk.return_value.after.side_effect = lambda _, fn, *args: fn(*args)
        mocks["threading"].Thread.side_effect = lambda target, daemon: Mock(start=target)
        tree = mocks["ttk"].Treeview.return_value
        tree.insert.return_value = tree.focus.return_value = "row"
        desktop.main(language="zh")
        commands = {call.kwargs["text"]: call.kwargs["command"]
                    for call in mocks["ttk"].Button.call_args_list}
        activate = tree.bind.call_args.args[1]
        commands["添加文件"]()
        mocks["batch"].side_effect = lambda paths, tier, report: report(paths[0], "已复用", self.md) or 0
        commands["开始识别"]()
        activate(Mock(keysym="Return"))
        mocks["os"].startfile.assert_called_once_with(Path(self.md).parent)
        mocks["batch"].side_effect = RuntimeError("服务正在停止")
        commands["开始识别"]()
        activate(Mock(keysym="Return"))
        self.assertEqual(mocks["os"].startfile.call_count, 1)
        mocks["messagebox"].showinfo.assert_called_once()
