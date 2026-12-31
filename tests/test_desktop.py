"""Exercise the real Windows Tk controls with synthetic service responses only."""

import gc
import sys
import tempfile
import tkinter as tk
import unittest
from pathlib import Path
from tkinter import ttk
from unittest.mock import Mock, patch

from desktop import SchedulerPanel
from desktop_locale import Language, save_language, selected_language


def setUpModule():
    # A scheduler thread must never collect a prior test's Tcl interpreter.
    if gc.isenabled():
        gc.disable()
        unittest.addModuleCleanup(gc.enable)
    unittest.addModuleCleanup(gc.collect)


@unittest.skipUnless(sys.platform == "win32", "Windows desktop")
class CloudPickerTests(unittest.TestCase):
    def test_lightweight_requires_explicit_selection_and_confirmation(self):
        import desktop
        root = tk.Tk()
        root.withdraw()
        self.addCleanup(root.destroy)
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (folder / ".local").mkdir()
        (folder / ".local/cloud-only").touch()
        self.enterContext(patch.object(desktop, "__file__", str(folder / "desktop.py")))
        self.enterContext(patch("desktop.tk.Tk", return_value=root))
        self.enterContext(patch.object(root, "mainloop"))
        self.enterContext(patch("desktop.SchedulerPanel"))
        self.enterContext(patch("desktop.filedialog.askopenfilenames", return_value=["C:/synthetic.pdf"]))
        self.enterContext(patch("desktop.cloud.configured", return_value=True))
        self.enterContext(patch("desktop.threading.Thread", side_effect=lambda target, **kw: Mock(start=target)))
        self.enterContext(patch("desktop.messagebox.showinfo"))
        confirm = self.enterContext(patch("desktop.messagebox.askokcancel", side_effect=[False, True]))
        batch = self.enterContext(patch("desktop.batch", return_value=0))
        desktop.main(language="en")
        body, = root.winfo_children()
        _, bar = [c for c in body.winfo_children() if isinstance(c, ttk.Frame)]
        buttons = {c["text"]:c for c in bar.winfo_children() if isinstance(c, ttk.Button)}
        mode = next(c for c in bar.winfo_children() if isinstance(c, ttk.Combobox))
        buttons["Add files"].invoke()
        buttons["Start"].invoke()
        confirm.assert_not_called()
        mode.current(1)
        buttons["Start"].invoke()
        batch.assert_not_called()
        buttons["Start"].invoke()
        self.assertEqual(batch.call_args.args[1], "advanced")
        self.assertEqual(batch.call_args.kwargs, {"provider":"cloud"})
        root.update()

    def test_local_default_and_cloud_confirmation(self):
        import desktop
        root = tk.Tk()
        root.withdraw()
        self.addCleanup(root.destroy)
        self.enterContext(patch("desktop.tk.Tk", return_value=root))
        self.enterContext(patch.object(root, "mainloop"))
        self.enterContext(patch("desktop.SchedulerPanel"))
        self.enterContext(patch("desktop.filedialog.askopenfilenames", return_value=["C:/synthetic.pdf"]))
        self.enterContext(patch("desktop.cloud.configured", return_value=True))
        self.enterContext(patch("desktop.threading.Thread", side_effect=lambda target, **kw: Mock(start=target)))
        confirm = self.enterContext(patch("desktop.messagebox.askokcancel", side_effect=[False, True]))
        batch = self.enterContext(patch("desktop.batch", return_value=0))
        desktop.main(language="zh")
        body, = root.winfo_children()
        header, bar = [c for c in body.winfo_children() if isinstance(c, ttk.Frame)]
        controls = {c["text"]:c for c in bar.winfo_children() if isinstance(c, ttk.Button)}
        mode = next(c for c in bar.winfo_children() if isinstance(c, ttk.Combobox))
        self.assertIn("本地", mode.get())
        self.assertIn("云端 Token", controls)
        controls["添加文件"].invoke()
        mode.current(2)
        selector = next(c for c in header.winfo_children() if isinstance(c, ttk.Combobox))
        preference = Path(self.enterContext(tempfile.TemporaryDirectory())) / "desktop-language"
        self.enterContext(patch("desktop_locale.PREFERENCE", preference))
        selector.current(2)
        selector.event_generate("<<ComboboxSelected>>")
        root.update()
        self.assertEqual(selected_language(), "en")
        self.assertEqual(mode.get(), "MinerU Cloud · VLM")
        self.assertEqual(controls["开始识别"]["text"], "Start")
        tree = next(c for c in body.winfo_children() if isinstance(c, ttk.Treeview))
        self.assertEqual(tree.item(tree.get_children()[0], "values")[1], "Pending")
        controls["开始识别"].invoke()
        batch.assert_not_called()
        self.assertEqual(confirm.call_args.args[0], "Confirm MinerU Cloud upload")
        controls["开始识别"].invoke()
        root.update()
        self.assertEqual(confirm.call_count, 2)
        self.assertEqual(batch.call_args.kwargs, {"provider":"cloud"})
        selector.current(1)
        selector.event_generate("<<ComboboxSelected>>")
        root.update()
        self.assertEqual(mode.get(), "官方云端 · VLM")
        self.assertEqual(selected_language(), "zh")


@unittest.skipUnless(sys.platform == "win32", "Windows desktop")
class SchedulerControlsTest(unittest.TestCase):
    def setUp(self):
        self.root = tk.Tk()
        self.root.withdraw()
        self.addCleanup(self.root.destroy)
        self.control = self.enterContext(patch("desktop.control"))
        self.errors = self.enterContext(patch("desktop.messagebox.showerror"))
        self.data = {
            "gpu": "Synthetic GPU",
            "queue": {"preparing": 1, "queued": 2, "running": 1},
            "scheduler": {
                "mode": "均衡", "paused": False, "reason": "等待显存恢复",
                "server_version": "1.5.0", "verified_modes": ["shared"],
                "remaining_seconds": 70, "completed": 9, "failed": 1,
                "workers": [{"slot": 1, "state": "推理中", "active": 1}],
                "memory": {"total_mib": 32768, "free_mib": 12288, "worker_mib": 10240, "utilization": 42},
                "idle_seconds": 300, "secondary_idle_seconds": 30, "max_workers": 2, "reserve_mib": 5120
            }
        }
        self.control.return_value = self.data
        self.panel = SchedulerPanel(self.root, self.root)
        self.wait_for_response()
        self.addCleanup(lambda: self.root.after_cancel(self.panel.timer) if self.panel.timer else None)

    def wait_for_response(self):
        def poll():
            if self.panel.timer is not None:
                self.root.quit()
            else:
                self.root.after(10, poll)
        self.root.after(10, poll)
        timer = self.root.after(3000, self.root.quit)
        self.root.mainloop()
        self.root.after_cancel(timer)
        self.assertIsNotNone(self.panel.timer, "UI refresh failed")

    def test_monitor_and_paused_controls(self):
        self.control.assert_called_once_with(None)
        self.assertIn("推理中", self.panel.activity["text"])
        self.assertIn("等待显存恢复", self.panel.activity["text"])
        self.assertIn("1.5.0", self.panel.title["text"])
        self.assertIn("共享并发", self.panel.service["text"])
        self.assertIn("已提交", self.panel.service["text"])
        self.assertIn("1 分 10 秒", self.panel.service["text"])
        self.assertIn("完成 9", self.panel.service["text"])
        self.assertIn("失败 1", self.panel.service["text"])
        self.assertIn("MinerU 10.0", self.panel.memory["text"])
        self.assertEqual(float(self.panel.meter["value"]), 62.5)
        for button, command in [(self.panel.pause, "pause"), (self.panel.pause, "resume"),
                                (self.panel.release, "release")]:
            self.control.return_value = dict(self.data, scheduler=dict(self.data["scheduler"], paused=command != "resume"))
            button.invoke()
            self.wait_for_response()
            self.control.assert_called_with(command)
            self.assertEqual(self.panel.pause["text"], "暂停队列" if command == "resume" else "继续识别")
        self.panel.update({"gpu": "legacy"})
        self.assertTrue(all(b.instate(["disabled"]) for b in self.panel.buttons))
        self.assertIn("旧版", self.panel.title["text"])

    def test_no_eta_for_paused_or_unknown_and_no_unverified_release(self):
        state = self.data["scheduler"]
        self.panel.update(dict(self.data, scheduler=dict(state, remaining_seconds=None)))
        self.assertIn("待估算", self.panel.service["text"])
        self.panel.update(dict(self.data, scheduler=dict(state, paused=True)))
        self.assertNotIn("1 分 10 秒", self.panel.service["text"])
        self.assertNotIn("已退出", self.panel.activity["text"])
        self.panel.update(dict(self.data, scheduler=dict(state, paused=True, workers=[],
                          memory=dict(state["memory"], worker_mib=0))))
        self.assertIn("已退出", self.panel.activity["text"])

    def test_missing_status_disables_controls_until_healthy(self):
        self.control.return_value = {"scheduler": {"paused": True}}
        self.panel.fetch()
        self.wait_for_response()
        self.assertTrue(self.panel.release.instate(["disabled"]))
        self.control.return_value = self.data
        self.panel.fetch()
        self.wait_for_response()
        self.assertTrue(self.panel.release.instate(["!disabled"]))
        self.assertEqual(self.errors.call_count, 0)

    def test_validation_and_configuration(self):
        self.panel.settings.invoke()
        window, = [child for child in self.root.winfo_children() if isinstance(child, tk.Toplevel)]
        window.withdraw()
        frame, = window.winfo_children()
        spins = [child for child in frame.winfo_children() if isinstance(child, ttk.Spinbox)]
        save, = [child for child in frame.winfo_children() if isinstance(child, ttk.Button) and child["text"] == "应用"]
        for field, invalid in zip(spins, ["29", "3", "4095"]):
            previous = field.get()
            field.set(invalid)
            save.invoke()
            self.control.assert_called_once_with(None)
            field.set(previous)
        self.assertEqual(self.errors.call_count, 3)
        for field, value in zip(spins, [600, 1, 8192]):
            field.set(value)
        save.invoke()
        self.wait_for_response()
        self.control.assert_called_with("configure", idle_seconds=600, max_workers=1, reserve_mib=8192)

    def test_prewarm_needs_explicit_confirmation_and_supported_idle_service(self):
        self.assertTrue(self.panel.prewarm.instate(["disabled"]))
        state = self.data["scheduler"]
        state.update(prewarm="idle", simulation_link=False, external_compute=True, adaptive_idle=True, effective_idle_seconds=88)
        self.data["idle"] = True
        self.panel.update(self.data)
        self.assertIn("88", self.panel.activity["text"])
        with patch("desktop.messagebox.askokcancel", side_effect=[False, True]):
            self.panel.prewarm.invoke()
            self.control.assert_called_once_with(None)
            state["prewarm"] = "running"
            self.panel.prewarm.invoke()
            self.wait_for_response()
            self.control.assert_called_with("prewarm")
            self.assertTrue(self.panel.prewarm.instate(["disabled"]))
        state["prewarm"] = "idle"
        self.panel.settings.invoke()
        win, = [w for w in self.root.winfo_children() if isinstance(w, tk.Toplevel)]
        win.withdraw()
        box, = win.winfo_children()
        for item in box.winfo_children():
            if isinstance(item, ttk.Checkbutton):
                item.invoke()
        next(w for w in box.winfo_children() if isinstance(w, ttk.Button) and w["text"] == "应用").invoke()
        self.wait_for_response()
        self.assertIs(self.control.call_args.kwargs["simulation_link"], True)
        self.assertIs(self.control.call_args.kwargs["adaptive_idle"], False)

    def test_external_compute_policy_and_unknown_measurement(self):
        state = self.data["scheduler"]
        state.update(strategy="simulation", external_compute=True, simulation_link=True, simulation_active=True,
                     reason="检测到其他计算任务占用显存，暂停调度")
        state["memory"].update(compute_mib=2048)
        self.panel.update(self.data)
        self.assertIn("2048 MiB", self.panel.activity["text"])
        self.assertIn("其他计算任务", self.panel.activity["text"])
        self.panel.settings.invoke()
        win, = [w for w in self.root.winfo_children() if isinstance(w, tk.Toplevel)]
        win.withdraw()
        frame, = win.winfo_children()
        self.assertEqual(next(w for w in frame.winfo_children() if isinstance(w, ttk.Combobox)).get(), "显存优先")
        self.assertEqual(next(w for w in frame.winfo_children() if isinstance(w, ttk.Checkbutton))["text"],
                         "为其他本地模型让出显存")
        win.destroy()
        self.panel.language.code = "en"
        state["memory"]["compute_mib"] = None
        state["reason"] = "等待其他计算任务的显存占用稳定"
        self.panel.update(self.data)
        self.assertIn("unavailable", self.panel.activity["text"])
        self.assertIn("stabilize", self.panel.activity["text"])
        self.panel.settings.invoke()
        win, = [w for w in self.root.winfo_children() if isinstance(w, tk.Toplevel)]
        win.withdraw()
        box, = win.winfo_children()
        self.assertEqual(next(w for w in box.winfo_children() if isinstance(w, ttk.Combobox)).get(), "VRAM first")
        self.assertEqual(next(w for w in box.winfo_children() if isinstance(w, ttk.Checkbutton))["text"],
                         "Yield VRAM to other local models")
        win.destroy()

    def test_old_service_never_enables_old_monitoring(self):
        state = self.data["scheduler"]
        state.update(server_version="3.0.0", simulation_link=False, adaptive_idle=True)
        state["memory"]["simulation_mib"] = 1234
        self.panel.language.code = "en"
        for old_enabled in (False, True):
            state["simulation_link"] = old_enabled
            self.panel.update(self.data)
            self.assertNotIn("1234", self.panel.activity["text"])
            self.panel.settings.invoke()
            win, = [w for w in self.root.winfo_children() if isinstance(w, tk.Toplevel)]
            win.withdraw()
            frame, = win.winfo_children()
            switches = [w for w in frame.winfo_children() if isinstance(w, ttk.Checkbutton)]
            self.assertTrue(any("2.6.1" in w["text"] for w in frame.winfo_children() if isinstance(w, ttk.Label)))
            self.assertFalse(any("Yield VRAM" in w["text"] for w in switches))
            self.assertEqual(len(switches), 1 + old_enabled)
            if old_enabled:
                next(w for w in switches if "legacy" in w["text"]).invoke()
            next(w for w in frame.winfo_children() if isinstance(w, ttk.Button) and w["text"] == "Apply").invoke()
            self.wait_for_response()
            if old_enabled:
                self.assertIs(self.control.call_args.kwargs["simulation_link"], False)
            else:
                self.assertNotIn("simulation_link", self.control.call_args.kwargs)

    def test_idle_exit_and_heartbeat(self):
        self.data["api_version"] = 1
        self.data["scheduler"]["service_idle_seconds"] = 0
        self.data["scheduler"]["strategy"] = "balanced"
        with patch("desktop.heartbeat") as renew:
            for _ in range(2):
                self.panel.fetch()
                self.wait_for_response()
            renew.assert_called_once_with(self.panel.client_id)
            self.panel.settings.invoke()
            win, = [child for child in self.root.winfo_children() if isinstance(child, tk.Toplevel)]
            win.withdraw()
            box, = win.winfo_children()
            field = [c for c in box.winfo_children() if isinstance(c, ttk.Spinbox)][-1]
            next(c for c in box.winfo_children() if isinstance(c, ttk.Combobox)).current(3)
            save = next(c for c in box.winfo_children() if isinstance(c, ttk.Button) and c["text"] == "应用")
            field.set("299")
            save.invoke()
            self.errors.assert_called_once()
            field.set("600")
            save.invoke()
            self.wait_for_response()
            self.assertEqual(self.control.call_args.kwargs["service_idle_seconds"], 600)
            self.assertEqual(self.control.call_args.kwargs["strategy"], "simulation")

    def test_switch_scheduler_and_messages(self):
        self.panel.language.code = "en"
        self.panel.refresh_language()
        self.assertIn("Running", self.panel.activity["text"])
        self.assertIn("Waiting for VRAM", self.panel.activity["text"])
        self.assertIn("Shared model", self.panel.service["text"])
        self.assertIn("1 min 10 s", self.panel.service["text"])
        self.assertEqual(self.panel.pause["text"], "Pause queue")
        self.assertIn("GPU usage", self.panel.memory["text"])
        self.panel.settings.invoke()
        window, = [w for w in self.root.winfo_children() if isinstance(w, tk.Toplevel)]
        window.withdraw()
        self.assertEqual(window.title(), "GPU scheduler settings")
        frame, = window.winfo_children()
        buttons = {w["text"]: w for w in frame.winfo_children() if isinstance(w, ttk.Button)}
        self.assertEqual(set(buttons), {"Apply", "Cancel"})
        buttons["Cancel"].invoke()
        self.panel.update({}, "服务未启动，请运行 start.cmd。")
        self.assertIn("Service offline", self.panel.activity["text"])
        self.control.assert_called_once_with(None)


class LanguageTests(unittest.TestCase):
    def test_preferences(self):
        path = Path(self.enterContext(tempfile.TemporaryDirectory())) / "private" / "desktop-language"
        self.enterContext(patch("desktop_locale.PREFERENCE", path))
        with patch("desktop_locale.system_language", return_value="en"):
            self.assertEqual(Language(selected_language()).code, "en")
            save_language("zh")
            self.assertEqual(Language(selected_language()).code, "zh")
            save_language("auto")
            self.assertEqual(Language(selected_language()).code, "en")
            path.write_bytes(b"invalid")
            self.assertEqual(selected_language(), "auto")

    def test_client_progress(self):
        message = "排队中 · 第 3 位 · 等待 GPU 资源充足 · 公式密集 · 15 页 · 预计识别 25 秒"
        self.assertEqual(Language("en").message(message),
                         "Queued · #3 · Waiting for GPU capacity · Equation-heavy · 15 pages · Estimated 25 s")
        self.assertEqual(Language("zh").message(message), message)
