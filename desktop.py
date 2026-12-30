import ctypes
import os
import threading
import tkinter as tk
from pathlib import Path
from tkinter import filedialog, messagebox, simpledialog, ttk

from client import batch, control, documents, duration, release_note
import cloud


class SchedulerPanel:
    def __init__(self, root, body):
        self.root = root
        self.state = {}
        self.timer = None
        self.revision = 0
        top = ttk.Frame(body)
        top.pack(fill="x")
        self.title = ttk.Label(top, text="正在检查本机服务…", foreground="#176856")
        self.title.pack(side="left")
        self.settings = ttk.Button(top, text="调度设置…", command=self.configure)
        self.release = ttk.Button(top, text="立即让出 GPU", command=lambda: self.fetch("release"))
        self.pause = ttk.Button(top, text="暂停队列", command=lambda: self.fetch(
            "resume" if self.state["paused"] else "pause"))
        self.buttons = (self.settings, self.release, self.pause)
        for button in self.buttons:
            button.pack(side="right", padx=(6, 0))
            button.state(["disabled"])
        self.meter = ttk.Progressbar(body, maximum=100, length=1)
        self.meter.pack(fill="x", pady=(10, 4))
        self.memory = ttk.Label(body)
        self.memory.pack(anchor="w")
        self.service = ttk.Label(body, wraplength=825)
        self.service.pack(anchor="w", pady=(3, 0))
        self.activity = ttk.Label(body, foreground="#536881", wraplength=825)
        self.activity.pack(anchor="w", pady=(3, 14))
        root.after(0, self.fetch)

    def fetch(self, action=None, **settings):
        # An earlier health poll must never overwrite a newer user command.
        self.revision += 1
        revision = self.revision
        if self.timer is not None:
            self.root.after_cancel(self.timer)
            self.timer = None
        if action:
            for button in self.buttons:
                button.state(["disabled"])
            self.activity.config(text="正在等待 GPU 工作进程退出…" if action == "release" else "正在发送调度请求…")

        def finish(data, error):
            if revision != self.revision:
                return
            try:
                self.update(data, error)
            except (KeyError, TypeError, ValueError):
                error = "调度状态不完整，正在等待服务刷新。"
                self.update({}, error)
            self.timer = self.root.after(2500, self.fetch)
            if error and action:
                messagebox.showerror("调度操作未确认", error)

        def worker():
            try:
                data, error = control(action, **settings), None
            except Exception as exc:
                data, error = {}, str(exc)
            self.root.after(0, finish, data, error)

        threading.Thread(target=worker, daemon=True).start()

    def update(self, info, error=None):
        self.state = state = info.get("scheduler") or {}
        for button in self.buttons:
            button.state(["!disabled" if state else "disabled"])
        if not state:
            self.title.config(text="调度不可用" if error else "旧版服务在线")
            self.memory.config(text="")
            self.service.config(text="")
            self.meter.config(value=0)
            self.activity.config(text=error or "仍可识别文档。调度功能需要在空闲时重启新版服务。")
            return
        version = state.get("server_version") or info.get("server_version")
        prefix = f'v{version}   ·   ' if version else ''
        self.title.config(text=prefix + f'{state["mode"]}   ·   {info["gpu"]}')
        self.pause.config(text="继续识别" if state["paused"] else "暂停队列")
        memory = state["memory"]
        total, free, owned = memory["total_mib"], memory["free_mib"], memory["worker_mib"]
        if total and free is not None:
            self.meter.config(value=100 * (total - free) / total)
            values = [f"可用 {free/1024:.1f} / {total/1024:.1f} GiB"]
            if owned is not None:
                values += [f"MinerU {owned/1024:.1f} GiB", f"其他约 {max(0, total-free-owned)/1024:.1f} GiB"]
            if memory.get("utilization") is not None:
                values.append(f'GPU 利用率 {memory["utilization"]}%')
            self.memory.config(text="    ·    ".join(values))
        else:
            self.meter.config(value=0)
            self.memory.config(text="显存状态暂不可用")
        queue = info["queue"]
        modes = state.get("verified_modes", [])
        verified = ["单实例"]
        if "shared" in modes:
            verified.append("共享并发")
        if "dual" in modes:
            verified.append("双实例")
        summary = ["已验证模式 " + "、".join(verified)]
        if "completed" in state and "failed" in state:
            summary.append(f'本地累计完成 {state["completed"]}  失败 {state["failed"]}')
        remote = info.get("cloud") or {}
        if "remaining_seconds" in state and not state["paused"] and any(queue.values()) and state["remaining_seconds"] != 0:
            summary.append("本地已提交任务预计剩余 " + duration(state["remaining_seconds"]))
        self.service.config(text="    ·    ".join(summary))
        lines = [f'准备 {queue["preparing"]}    排队 {queue["queued"]}    运行 {queue["running"]}']
        if remote:
            key = "已配置" if remote.get("configured") else "未配置"
            lines.append(f'其中云端 {remote.get("queued",0)+remote.get("running",0)} 份 · Token {key}')
        for worker in state["workers"]:
            active = f'（{worker["active"]} 份）' if worker["active"] else ""
            lines.append(f'实例 {worker["slot"]} {worker["state"]}{active}')
        reason = release_note(state) or state.get("reason")
        if reason:
            lines.append(reason)
        self.activity.config(text="    ·    ".join(lines))

    def configure(self):
        win = tk.Toplevel(self.root)
        win.title("GPU 调度设置")
        win.transient(self.root)
        win.resizable(False, False)
        box = ttk.Frame(win, padding=20)
        box.pack()
        fields = {}
        for index, (name, label, low, high, step) in enumerate((
            ("idle_seconds", "空闲卸载时间（秒）", 30, 3600, 30),
            ("max_workers", "最大模型实例数", 1, 2, 1),
            ("reserve_mib", "显存预留（MiB）", 4096, 16384, 512),
        )):
            ttk.Label(box, text=label).grid(row=index, column=0, sticky="w", pady=6)
            field = ttk.Spinbox(box, width=9, from_=low, to=high, increment=step)
            field.set(self.state[name])
            field.grid(row=index, column=1, padx=10)
            ttk.Label(box, text=f"{low} – {high}").grid(row=index, column=2, sticky="w")
            fields[name] = field, label, low, high

        def save():
            options = {}
            for name, (field, label, low, high) in fields.items():
                value = field.get().strip()
                if not value.isdecimal() or len(value) > 5 or not low <= int(value) <= high:
                    messagebox.showerror("参数无效", f"{label}需为 {low} 至 {high} 之间的整数。", parent=win)
                    field.focus_set()
                    return
                options[name] = int(value)
            win.destroy()
            self.fetch("configure", **options)

        ttk.Label(box, text=f'第二实例空闲 {self.state["secondary_idle_seconds"]} 秒后卸载。实际并发受显存和实测结果限制。',
                  foreground="#536881").grid(row=3, column=0, columnspan=3, pady=12)
        ttk.Button(box, text="取消", command=win.destroy).grid(row=4, column=1)
        ttk.Button(box, text="应用", command=save, style="Run.TButton").grid(row=4, column=2)
        win.bind("<Escape>", lambda _: win.destroy())
        win.grab_set()


def main():
    ctypes.windll.user32.SetProcessDPIAware()
    root = tk.Tk()
    root.title("MinerU Local  •  论文识别")
    root.minsize(880, 550)
    root.configure(bg="#f3f6fa")
    style = ttk.Style(root)
    style.theme_use("clam")
    font = ("Microsoft YaHei UI", 10)
    style.configure(".", font=font, background="#f3f6fa", foreground="#182f49")
    style.configure("Treeview", rowheight=36, background="white", fieldbackground="white")
    style.configure("Treeview.Heading", padding=8, background="#e9eff6")
    style.configure("TButton", padding=(14, 8), background="white")
    style.configure("Run.TButton", foreground="white", background="#176856")
    style.configure("Horizontal.TProgressbar", background="#19866d", troughcolor="#dbe4ef", thickness=8)
    style.map("Run.TButton", background=[("active", "#125141"), ("disabled", "#849e9a")])
    body = ttk.Frame(root, padding=24)
    body.pack(expand=True, fill="both")
    ttk.Label(body, text="论文识别", font=(font[0], 18, "bold")).pack(anchor="w")
    ttk.Label(body, text="本地识别不上传文件。官方云端会发送 PDF 至 MinerU。GPU 调度仅控制本地推理。",
              foreground="#536881").pack(anchor="w", pady=(4, 12))
    SchedulerPanel(root, body)
    bar = ttk.Frame(body)
    bar.pack(fill="x", pady=(0, 14))
    rows, outputs = {}, {}
    tier = tk.StringVar(value="本地 · 高精度  Advanced")
    cloud_mode = "官方云端 · VLM"
    status = tk.StringVar(value="添加论文或文件夹，完成后双击行可打开结果目录。")
    progress = tk.StringVar(value="本批尚未开始")

    def add(paths):
        for path in documents(map(Path, paths)):
            if path not in rows:
                rows[path] = tree.insert("", "end", values=(path.name, "待识别"))
        status.set(f"已选择 {len(rows)} 份文档")
        progress.set("本批尚未开始")

    def clear():
        tree.delete(*tree.get_children())
        rows.clear()
        outputs.clear()
        status.set("已清空列表，磁盘文件保留。")
        progress.set("本批尚未开始")

    def set_token():
        value = simpledialog.askstring("MinerU 官方精准解析 API",
            "在 mineru.net/apiManage 创建 API Token。\n仅加密保存在当前 Windows 账户，留空取消。", show="*", parent=root)
        if not value:
            return
        try:
            cloud.save_token(value)
        except (OSError, ValueError) as error:
            messagebox.showerror("保存失败", str(error), parent=root)
            return
        status.set("官方 Token 已加密保存，首次云端请求时验证。")

    def run():
        if not rows:
            return messagebox.showinfo("论文识别", "请先添加文件或文件夹。")
        remote = tier.get() == cloud_mode
        if remote:
            if not cloud.configured():
                set_token()
                if not cloud.configured():
                    return
            if not messagebox.askokcancel("确认使用 MinerU 官方云端",
                    f"列表共 {len(rows)} 份。未命中云端缓存的 PDF 将发送到 mineru.net，可能消耗额度。\n"
                    "CAJ 将先在本机转为 PDF。请确认有权上传列表中的所有文件。", parent=root):
                return
        for widget in bar.winfo_children():
            widget.state(["disabled"])
        outputs.clear()
        for path, row in rows.items():
            tree.item(row, values=(path.name, "未提交"))
        mode = "advanced" if remote else tier.get().split()[-1].lower()
        status.set("正在连接本机服务，使用 MinerU 官方云端…" if remote else "正在连接本机服务，首次加载模型需要一些时间…")
        failures = cached = 0
        progress.set(f"本批进度 0 / {len(rows)}")

        def report(path, text, markdown=None):
            nonlocal failures, cached
            row = rows[path]
            tree.item(row, values=(path.name, text))
            tree.see(row)
            if markdown:
                outputs[row] = Path(markdown).parent
                cached += text == "已复用"
            elif text.startswith("失败"):
                failures += 1
            finished = failures + len(outputs)
            summary = f"本批进度 {finished} / {len(rows)}    成功 {len(outputs)}（复用 {cached}）    失败 {failures}"
            progress.set(summary)
            status.set(f"{text}    {path.name}")

        def finish(text):
            status.set(text)
            for widget in bar.winfo_children():
                widget.state(["!disabled"])

        def worker():
            try:
                options = {"provider": "cloud"} if remote else {}
                failed = batch(list(rows), mode, lambda *args: root.after(0, report, *args), **options)
                text = f"共 {len(rows)} 份，成功 {len(rows)-failed} 份，失败 {failed} 份。双击打开结果目录。"
            except Exception as exc:
                text = str(exc)
            root.after(0, finish, text)

        threading.Thread(target=worker, daemon=True).start()

    def choose_folder():
        folder = filedialog.askdirectory()
        if folder:
            add([folder])

    def open_folder(event):
        row = tree.focus() if event.keysym == "Return" else tree.identify_row(event.y)
        folder = outputs.get(row)
        if folder and folder.is_dir():
            os.startfile(folder)
        elif row:
            messagebox.showinfo("当前状态", tree.item(row, "values")[1])

    ttk.Button(bar, text="添加文件", command=lambda: add(filedialog.askopenfilenames(
        filetypes=[("论文", "*.pdf *.caj")]))).pack(side="left")
    ttk.Button(bar, text="添加文件夹", command=choose_folder).pack(side="left", padx=8)
    ttk.Button(bar, text="清空列表", command=clear).pack(side="left")
    ttk.Button(bar, text="云端 Token", command=set_token).pack(side="left", padx=8)
    ttk.Button(bar, text="开始识别", command=run, style="Run.TButton").pack(side="right")
    ttk.Combobox(bar, textvariable=tier, state="readonly", width=23,
                 values=[tier.get(), "本地 · 均衡  Standard", cloud_mode]).pack(side="right", padx=8)
    ttk.Label(body, textvariable=status, wraplength=825).pack(side="bottom", anchor="w", pady=(5, 0))
    ttk.Label(body, textvariable=progress, foreground="#176856").pack(side="bottom", anchor="w", pady=(14, 0))
    tree = ttk.Treeview(body, columns=("file", "state"), show="headings", height=7)
    for col, title, width in (("file", "文档", 385), ("state", "进度与结果", 410)):
        tree.heading(col, text=title, anchor="w")
        tree.column(col, width=width)
    scroll = ttk.Scrollbar(body, command=tree.yview)
    scroll.pack(side="right", fill="y")
    tree.configure(yscrollcommand=scroll.set)
    tree.pack(fill="both", expand=True)
    tree.bind("<Double-1>", open_folder)
    tree.bind("<Return>", open_folder)
    root.mainloop()


if __name__ == "__main__":
    main()
