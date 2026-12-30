"""Exercise the real Windows Tk controls with synthetic service responses only."""

import gc
import sys
import tkinter as tk
import unittest
from tkinter import ttk
from unittest.mock import Mock, patch

from desktop import SchedulerPanel


def tearDownModule():
    # Collect Tk callbacks on the GUI thread before the concurrent engine tests start.
    gc.collect()


@unittest.skipUnless(sys.platform == "win32", "Windows desktop")
class CloudPickerTests(unittest.TestCase):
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
        desktop.main()
        body, = root.winfo_children()
        bar = next(c for c in body.winfo_children() if isinstance(c, ttk.Frame))
        controls = {c["text"]:c for c in bar.winfo_children() if isinstance(c, ttk.Button)}
        mode = next(c for c in bar.winfo_children() if isinstance(c, ttk.Combobox))
        self.assertIn("本地", mode.get())
        self.assertIn("云端 Token", controls)
        controls["添加文件"].invoke()
        mode.current(2)
        controls["开始识别"].invoke()
        batch.assert_not_called()
        controls["开始识别"].invoke()
        root.update()
        self.assertEqual(confirm.call_count, 2)
        self.assertEqual(batch.call_args.kwargs, {"provider":"cloud"})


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
