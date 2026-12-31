import ctypes
import os
import threading
import time
import tkinter as tk
import httpx
from pathlib import Path
from tkinter import filedialog, messagebox, simpledialog, ttk

from client import batch, control, documents, duration, heartbeat, release_note
from desktop_locale import Language, LANGUAGES, save_language, selected_language
import cloud


class SchedulerPanel:
    def __init__(self, root, body, language=None):
        self.root = root
        self.language = language or Language("zh")
        self.last = None
        self.action = None
        self.state = {}
        self.client_id = f"desktop-{os.getpid()}"
        self.renew_at = 0
        self.timer = None
        self.revision = 0
        top = ttk.Frame(body)
        top.pack(fill="x")
        self.title = ttk.Label(top, foreground="#176856")
        self.title.pack(side="left")
        self.settings = ttk.Button(top, command=self.configure)
        self.prewarm = ttk.Button(top, command=self.start_prewarm)
        self.release = ttk.Button(top, command=lambda: self.fetch("release"))
        self.pause = ttk.Button(top, command=lambda: self.fetch(
            "resume" if self.state["paused"] else "pause"))
        self.buttons = (self.settings, self.release, self.pause, self.prewarm)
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
        self.refresh_language()
        root.after(0, self.fetch)

    def refresh_language(self):
        t = self.language
        self.settings.config(text=t("调度设置…", "Scheduler settings…"))
        self.prewarm.config(text=t("预热…", "Prewarm…"))
        self.release.config(text=t("立即让出 GPU", "Release GPU now"))
        if self.last:
            self.update(*self.last)
        else:
            self.title.config(text=t("正在检查本机服务…", "Checking the local service…"))
            self.pause.config(text=t("暂停队列", "Pause queue"))
        if self.action:
            self.show_pending()

    def start_prewarm(self):
        t = self.language
        if messagebox.askokcancel(t("预热模型", "Prewarm model"),
                t("使用一页合成文档加载本地模型？预热会占用显存，可点“立即让出 GPU”中止。",
                  "Load the local model using a synthetic page? This uses GPU memory. Release the GPU to cancel."),
                parent=self.root):
            self.fetch("prewarm")

    def show_pending(self):
        t = self.language
        for button in self.buttons:
            button.state(["disabled"])
        self.activity.config(text=t("正在等待 GPU 工作进程退出…", "Waiting for GPU workers to exit…")
                             if self.action == "release" else t("正在发送调度请求…", "Sending scheduler request…"))

    def fetch(self, action=None, **settings):
        # An earlier health poll must never overwrite a newer user command.
        self.revision += 1
        revision = self.revision
        if self.timer is not None:
            self.root.after_cancel(self.timer)
            self.timer = None
        self.action = action
        if action:
            self.show_pending()

        def finish(data, error):
            if revision != self.revision:
                return
            self.action = None
            try:
                self.update(data, error)
            except (KeyError, TypeError, ValueError):
                error = "调度状态不完整，正在等待服务刷新。"
                self.update({}, error)
            self.timer = self.root.after(2500, self.fetch)
            if error and action:
                messagebox.showerror(self.language("调度操作未确认", "Scheduler action unconfirmed"),
                                     self.language.message(error))

        def worker():
            try:
                data, error = control(action, **settings), None
                if data.get("api_version") == 1 and time.monotonic() >= self.renew_at:
                    heartbeat(self.client_id)
                    self.renew_at = time.monotonic() + 25
            except Exception as exc:
                data, error = {}, str(exc)
            self.root.after(0, finish, data, error)

        threading.Thread(target=worker, daemon=True).start()

    def update(self, info, error=None):
        self.last = info, error
        t = self.language
        self.state = state = info.get("scheduler") or {}
        if info.get("edition") == "cloud":
            for button in self.buttons:
                button.state(["disabled"])
            self.title.config(text=t("轻量云端", "Cloud only") + " · v" + state["server_version"])
            self.pause.config(text=t("暂停队列", "Pause queue"))
            self.meter.config(value=0)
            self.memory.config(text=t("本机不加载 GPU 模型。", "No GPU models are loaded."))
            self.service.config(text=t("准备 {preparing}    排队 {queued}    运行 {running}",
                                       "Preparing {preparing}    Queued {queued}    Running {running}").format(**info["queue"]))
            self.activity.config(text=t("Token 已配置", "Token configured") if info["cloud"]["configured"]
                                 else t("请配置官方 API Token。", "Set your MinerU API token."))
            return
        for button in self.buttons:
            button.state(["!disabled" if state else "disabled"])
        if ("prewarm" not in state or state["prewarm"] in ("queued", "running", "ready") or state.get("paused")
                or state.get("simulation_active") or state.get("calibration") == "running"
                or state.get("strategy") == "simulation" or not info.get("idle")):
            self.prewarm.state(["disabled"])
        self.pause.config(text=t("继续识别", "Resume") if state.get("paused") else t("暂停队列", "Pause queue"))
        if not state:
            self.title.config(text=t("调度不可用", "Scheduler unavailable") if error
                              else t("旧版服务在线", "Legacy service online"))
            self.memory.config(text="")
            self.service.config(text="")
            self.meter.config(value=0)
            self.activity.config(text=t.message(error) if error else t(
                "仍可识别文档。调度功能需要在空闲时重启新版服务。",
                "Recognition is available. Restart the updated service when idle to enable scheduling."))
            return
        version = state.get("server_version") or info.get("server_version")
        prefix = f'v{version}   ·   ' if version else ''
        self.title.config(text=prefix + f'{t.message(state["mode"])}   ·   {info["gpu"]}')
        if state.get("calibration") == "running":
            self.pause.state(["disabled"])
            self.settings.state(["disabled"])
        memory = state["memory"]
        total, free, owned = memory["total_mib"], memory["free_mib"], memory["worker_mib"]
        if total and free is not None:
            self.meter.config(value=100 * (total - free) / total)
            values = [t("可用", "Free") + f" {free/1024:.1f} / {total/1024:.1f} GiB"]
            if owned is not None:
                values += [f"MinerU {owned/1024:.1f} GiB", t("其他约", "Other apps ≈") + f" {max(0, total-free-owned)/1024:.1f} GiB"]
            if memory.get("utilization") is not None:
                values.append(t("GPU 利用率", "GPU usage") + f' {memory["utilization"]}%')
            if memory.get("peak_worker_mib") is not None:
                values.append(t("峰值", "Peak") + f' {memory["peak_worker_mib"]/1024:.1f} GiB')
            self.memory.config(text="    ·    ".join(values))
        else:
            self.meter.config(value=0)
            self.memory.config(text=t("显存状态暂不可用", "VRAM data unavailable"))
        queue = info["queue"]
        modes = state.get("verified_modes", [])
        verified = ["单实例"]
        if "shared" in modes:
            verified.append("共享并发")
        if "dual" in modes:
            verified.append("双实例")
        summary = [t("已验证模式 ", "Verified modes · ") + t("、", ", ").join(map(t.message, verified))]
        if state.get("calibration") == "running":
            summary.insert(0, t("正在校准 GPU，结束后请核对可用显存。", "GPU calibration in progress. Check free VRAM when it finishes."))
        if "completed" in state and "failed" in state:
            summary.append(t("本地累计完成 {}  失败 {}", "Local · {} completed, {} failed").format(
                state["completed"], state["failed"]))
        remote = info.get("cloud") or {}
        if "remaining_seconds" in state and not state["paused"] and any(queue.values()) and state["remaining_seconds"] != 0:
            summary.append(t("本地已提交任务预计剩余 ", "Estimated local time left · ") +
                           t.message(duration(state["remaining_seconds"])))
        self.service.config(text="    ·    ".join(summary))
        lines = [t("准备 {preparing}    排队 {queued}    运行 {running}",
                   "Preparing {preparing}    Queued {queued}    Running {running}").format(**queue)]
        if state.get("prewarm") in ("queued", "running", "ready", "cancelled", "failed"):
            label = {"queued":t("等待", "waiting"), "running":t("进行中", "running"), "ready":t("就绪", "ready"),
                     "cancelled":t("已取消", "canceled"), "failed":t("失败", "failed")}[state["prewarm"]]
            lines.append(t("预热 ", "Prewarm ") + label)
        if state.get("adaptive_idle") and state.get("effective_idle_seconds") is not None:
            lines.append(t("当前保温 ", "Idle limit ") + str(state["effective_idle_seconds"]) + t(" 秒", " s"))
        if state.get("simulation_link"):
            if state.get("external_compute") is True:
                compute = memory.get("compute_mib")
                lines.append(t("其他 GPU 计算进程 ", "Other GPU compute processes ") + (
                    f"{compute} MiB" if type(compute) is int and compute >= 0 else t("显存读数不可用", "VRAM unavailable")))
                if state.get("simulation_active"):
                    lines.append(t("正在让出显存", "Yielding VRAM"))
            else:
                lines.append(t("旧版联动已开启，请在调度设置中关闭并更新服务。",
                               "Legacy monitoring is on. Disable it in scheduler settings and update the service."))
        if remote:
            key = t("已配置", "configured") if remote.get("configured") else t("未配置", "not set")
            lines.append(t("其中云端 {} 份 · Token {}", "Cloud jobs {} · Token {}").format(
                remote.get("queued", 0) + remote.get("running", 0), key))
        for worker in state["workers"]:
            active = t("（{} 份）", " ({} active)").format(worker["active"]) if worker["active"] else ""
            lines.append(t("实例", "Worker") + f' {worker["slot"]} {t.message(worker["state"])}{active}')
        reason = release_note(state) or state.get("reason")
        if reason:
            lines.append(t.message(reason))
        self.activity.config(text="    ·    ".join(lines))

    def configure(self):
        t = self.language
        win = tk.Toplevel(self.root)
        win.title(t("GPU 调度设置", "GPU scheduler settings"))
        win.transient(self.root)
        win.resizable(False, False)
        box = ttk.Frame(win, padding=20)
        box.pack()
        fields = {}
        settings = [
            ("idle_seconds", t("空闲卸载时间（秒）", "Unload after idle (s)"), 30, 3600, 30),
            ("max_workers", t("最大模型实例数", "Maximum model instances"), 1, 2, 1),
            ("reserve_mib", t("显存预留（MiB）", "VRAM reserve (MiB)"), 4096, 16384, 512),
        ]
        if "service_idle_seconds" in self.state:
            settings.append(("service_idle_seconds", t("服务闲置退出（秒，0 关闭）", "Exit idle service (s, 0 disables)"),
                             0, 86400, 300))
        for index, (name, label, low, high, step) in enumerate(settings):
            ttk.Label(box, text=label).grid(row=index, column=0, sticky="w", pady=6)
            field = ttk.Spinbox(box, width=9, from_=low, to=high, increment=step)
            field.set(self.state[name])
            field.grid(row=index, column=1, padx=10)
            limits = "0 / 300 – 86400" if name == "service_idle_seconds" else f"{low} – {high}"
            ttk.Label(box, text=limits).grid(row=index, column=2, sticky="w")
            fields[name] = field, label, low, high

        strategies = ("balanced", "fast", "low", "simulation")
        row = len(fields)
        strategy = None
        if self.state.get("strategy") in strategies:
            ttk.Label(box, text=t("资源策略", "Resource strategy")).grid(row=row, column=0, sticky="w")
            strategy = ttk.Combobox(box, state="readonly", width=19,
                values=t(("智能均衡", "极速识别", "低占用", "显存优先"),
                         ("Balanced", "Fast", "Low usage", "VRAM first")))
            strategy.current(strategies.index(self.state["strategy"]))
            strategy.grid(row=row, column=1, columnspan=2)
            row += 1
        switches = {}
        external = self.state.get("external_compute") is True
        for name, label in [
            ("adaptive_idle", t("根据任务间隔缩短空闲保温时间", "Shorten the idle timeout based on recent jobs")),
            ("simulation_link", t("为其他本地模型让出显存", "Yield VRAM to other local models")),
        ]:
            if name in self.state and (name != "simulation_link" or external):
                switches[name] = tk.BooleanVar(win, self.state[name])
                ttk.Checkbutton(box, text=label, variable=switches[name]).grid(
                    row=row, column=0, columnspan=3, sticky="w", pady=4)
                row += 1
        disable_legacy = None
        if not external and self.state.get("simulation_link"):
            disable_legacy = tk.BooleanVar(win, False)
            ttk.Checkbutton(box, text=t("关闭旧版联动", "Turn off legacy monitoring"), variable=disable_legacy).grid(
                row=row, column=0, columnspan=3, sticky="w", pady=4)
            row += 1

        def save():
            options = {}
            for name, (field, label, low, high) in fields.items():
                value = field.get().strip()
                if not value.isdecimal() or len(value) > 5 or not low <= int(value) <= high:
                    messagebox.showerror(t("参数无效", "Invalid setting"),
                        t(f"{label}需为 {low} 至 {high} 之间的整数。",
                          f"{label} must be a whole number between {low} and {high}."), parent=win)
                    field.focus_set()
                    return
                options[name] = int(value)
                if name == "service_idle_seconds" and 0 < options[name] < 300:
                    messagebox.showerror(t("参数无效", "Invalid setting"),
                        t("请选择 0 或至少 300 秒。", "Choose 0 or at least 300 seconds."), parent=win)
                    return
            if strategy is not None:
                options["strategy"] = strategies[strategy.current()]
            options.update({key: var.get() for key, var in switches.items()})
            if disable_legacy is not None and disable_legacy.get():
                options["simulation_link"] = False
            if options.get("simulation_link") and self.state.get("external_compute") is not True:
                messagebox.showerror(t("服务已变化", "Service changed"),
                    t("请更新服务并重新打开调度设置。", "Update the service and reopen scheduler settings."), parent=win)
                return
            win.destroy()
            self.fetch("configure", **options)

        note = t("第二实例空闲 {} 秒后卸载。显存优先采用单并发，并增加显存预留。",
                 "The second worker unloads after {} idle seconds. VRAM first runs one job at a time and reserves more memory.")
        if external:
            note += t("\n按 MinerU 以外的 GPU 计算进程的显存占用让出资源。可能包含非模型任务，不会停止其他进程。",
                      "\nUses VRAM occupied by GPU compute processes outside MinerU. These may include non-model workloads. Other processes are never stopped.")
        else:
            note += t("\n请更新本机服务至支持其他 GPU 计算进程监测的版本（2.6.1）。",
                      "\nUpdate to a service with external GPU compute monitoring (2.6.1).")
        ttk.Label(box, text=note.format(self.state["secondary_idle_seconds"]),
                  foreground="#536881", wraplength=440).grid(row=row, column=0, columnspan=3, pady=12)
        ttk.Button(box, text=t("取消", "Cancel"), command=win.destroy).grid(row=row+1, column=1)
        ttk.Button(box, text=t("应用", "Apply"), command=save, style="Run.TButton").grid(row=row+1, column=2)
        win.bind("<Escape>", lambda _: win.destroy())
        win.grab_set()


def main(language=None):
    ctypes.windll.user32.SetProcessDPIAware()
    choice = language or selected_language()
    t = Language(choice)
    root = tk.Tk()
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
    header = ttk.Frame(body)
    header.pack(fill="x")
    heading = ttk.Label(header, font=(font[0], 18, "bold"))
    heading.pack(side="left")
    selector = ttk.Combobox(header, values=tuple(LANGUAGES.values()), state="readonly", width=12)
    selector.current(list(LANGUAGES).index(choice))
    selector.pack(side="right")
    language_label = ttk.Label(header)
    language_label.pack(side="right", padx=8)
    description = ttk.Label(body, foreground="#536881", wraplength=825)
    description.pack(anchor="w", pady=(4, 12))
    panel = SchedulerPanel(root, body, t)
    lightweight = (Path(__file__).resolve().parent / ".local/cloud-only").is_file()
    bar = ttk.Frame(body)
    bar.pack(fill="x", pady=(0, 14))
    rows, outputs, states = {}, {}, {}
    status, progress = tk.StringVar(), tk.StringVar()
    english = Language("en")

    def show(var, zh, en):
        var.labels = (zh, en)
        var.set(t(zh, en))

    def reset_progress():
        show(progress, "本批尚未开始", "Batch not started")

    def add(paths):
        for path in documents(map(Path, paths)):
            if path not in rows:
                states[path] = "待识别"
                rows[path] = tree.insert("", "end", values=(path.name, t.message(states[path])))
        show(status, f"已选择 {len(rows)} 份文档", f"Selected documents · {len(rows)}")
        reset_progress()

    def clear():
        tree.delete(*tree.get_children())
        rows.clear()
        outputs.clear()
        states.clear()
        show(status, "已清空列表，磁盘文件保留。", "List cleared. Files on disk were kept.")
        reset_progress()

    def set_token():
        value = simpledialog.askstring(t("MinerU 官方精准解析 API", "MinerU Precision API"),
            t("在 mineru.net/apiManage 创建 API Token。\n仅加密保存在当前 Windows 账户，留空取消。",
              "Create a token at mineru.net/apiManage.\nIt is encrypted for this Windows account. Leave blank to cancel."),
            show="*", parent=root)
        if not value:
            return
        try:
            cloud.save_token(value)
        except (OSError, ValueError) as error:
            messagebox.showerror(t("保存失败", "Could not save token"), t.message(str(error)), parent=root)
            return
        show(status, "官方 Token 已加密保存，首次云端请求时验证。",
             "Cloud token saved securely. The first cloud request will verify it.")

    def run():
        if not rows:
            return messagebox.showinfo(t("论文识别", "Paper recognition"),
                                       t("请先添加文件或文件夹。", "Add files or a folder first."))
        if lightweight and tier.current() == 0:
            return messagebox.showinfo(t("选择识别方式", "Select a mode"),
                                       t("如需上传，请明确选择官方云端。", "Select MinerU Cloud to enable uploads."))
        remote = lightweight or tier.current() == 2
        if remote:
            if not cloud.configured():
                set_token()
                if not cloud.configured():
                    return
            if not messagebox.askokcancel(t("确认使用 MinerU 官方云端", "Confirm MinerU Cloud upload"),
                    t(f"列表共 {len(rows)} 份。没有缓存的 PDF 将发送到 mineru.net，可能消耗额度。\n"
                      "CAJ 将先在本机转为 PDF。请确认有权上传列表中的所有文件。",
                      f"Selected documents · {len(rows)}. Uncached PDFs will be sent to mineru.net and may use your quota.\n"
                      "CAJ files are converted to PDF locally. Confirm that you have permission to upload all listed files."),
                    parent=root):
                return
        for widget in bar.winfo_children():
            widget.state(["disabled"])
        outputs.clear()
        for path, row in rows.items():
            states[path] = "未提交"
            tree.item(row, values=(path.name, t.message(states[path])))
        mode = "standard" if not remote and tier.current() == 1 else "advanced"
        if remote:
            show(status, "正在连接本机服务，使用 MinerU 官方云端…", "Connecting to the local service for MinerU Cloud…")
        else:
            show(status, "正在连接本机服务，首次加载模型需要一些时间…", "Connecting to the local service. Initial model loading can take a while…")
        failures = cached = 0
        show(progress, f"本批进度 0 / {len(rows)}", f"Batch progress 0 / {len(rows)}")

        def report(path, text, markdown=None):
            nonlocal failures, cached
            row = rows[path]
            states[path] = text
            tree.item(row, values=(path.name, t.message(text)))
            tree.see(row)
            if markdown:
                outputs[row] = Path(markdown).parent
                cached += text == "已复用"
            elif text.startswith("失败"):
                failures += 1
            finished = failures + len(outputs)
            show(progress, f"本批进度 {finished} / {len(rows)}    成功 {len(outputs)}（复用 {cached}）    失败 {failures}",
                 f"Batch progress {finished} / {len(rows)}    Completed {len(outputs)} ({cached} reused)    Failed {failures}")
            show(status, f"{text}    {path.name}", f"{english.message(text)}    {path.name}")

        def finish(zh, en):
            show(status, zh, en)
            for widget in bar.winfo_children():
                widget.state(["!disabled"])

        def worker():
            try:
                options = {"provider": "cloud"} if remote else {}
                failed = batch(list(rows), mode, lambda *args: root.after(0, report, *args), **options)
                zh = f"共 {len(rows)} 份，成功 {len(rows)-failed} 份，失败 {failed} 份。双击打开结果目录。"
                en = f"Completed {len(rows)-failed} of {len(rows)}, failed {failed}. Double-click to open a results folder."
            except Exception as exc:
                zh, en = str(exc), english.message(str(exc))
            root.after(0, finish, zh, en)

        threading.Thread(target=worker, daemon=True).start()

    def choose_folder():
        folder = filedialog.askdirectory(title=t("添加文件夹", "Add folder"))
        if folder:
            add([folder])

    def open_folder(event):
        row = tree.focus() if event.keysym == "Return" else tree.identify_row(event.y)
        folder = outputs.get(row)
        if folder and folder.is_dir():
            os.startfile(folder)
        elif row:
            messagebox.showinfo(t("当前状态", "Current status"), tree.item(row, "values")[1])

    def choose_files():
        add(filedialog.askopenfilenames(title=t("添加文件", "Add files"),
                                       filetypes=[(t("论文", "Papers"), "*.pdf *.caj")]))

    buttons = {}
    for zh, en, action in (("添加文件", "Add files", choose_files), ("添加文件夹", "Add folder", choose_folder),
                           ("清空列表", "Clear list", clear), ("云端 Token", "Cloud token", set_token),
                           ("开始识别", "Start", run)):
        button = ttk.Button(bar, text=t(zh, en), command=action, style="Run.TButton" if action is run else "TButton")
        button.pack(side="right" if action is run else "left", padx=(0, 6))
        buttons[zh, en] = button
    tier = ttk.Combobox(bar, state="readonly", width=23)
    tier.pack(side="right", padx=8)
    ttk.Label(body, textvariable=status, wraplength=825).pack(side="bottom", anchor="w", pady=(5, 0))
    ttk.Label(body, textvariable=progress, foreground="#176856").pack(side="bottom", anchor="w", pady=(14, 0))
    tree = ttk.Treeview(body, columns=("file", "state"), show="headings", height=7)
    tree.column("file", width=385)
    tree.column("state", width=410)
    scroll = ttk.Scrollbar(body, command=tree.yview)
    scroll.pack(side="right", fill="y")
    tree.configure(yscrollcommand=scroll.set)
    tree.pack(fill="both", expand=True)
    tree.bind("<Double-1>", open_folder)
    tree.bind("<Return>", open_folder)

    def render(index):
        root.title("Zotero MinerU  •  " + t("论文识别", "Paper recognition"))
        heading.config(text=t("论文识别", "Paper recognition"))
        language_label.config(text=t("语言", "Language"))
        description.config(text=t("本地识别不上传文件。官方云端会发送 PDF 至 MinerU。GPU 调度仅控制本地推理。",
            "Local processing keeps files on this PC. Cloud mode sends PDFs to MinerU. GPU controls apply only to local processing."))
        for labels, button in buttons.items():
            button.config(text=t(*labels))
        if lightweight:
            description.config(text=t("轻量版仅使用官方云端。确认后上传未缓存的 PDF，限 200 页、200 MB，可能消耗额度。",
                "Cloud only. Confirm to send uncached PDFs to MinerU. Limit 200 pages and 200 MB per file. Quotas apply."))
            tier.config(values=t(("请选择识别方式", "官方云端 · VLM"), ("Select a mode", "MinerU Cloud · VLM")))
        else:
            tier.config(values=t(("本地 · 高精度  Advanced", "本地 · 均衡  Standard", "官方云端 · VLM"),
                                 ("Local · Advanced", "Local · Standard", "MinerU Cloud · VLM")))
        tier.current(index)
        tree.heading("file", text=t("文档", "Document"), anchor="w")
        tree.heading("state", text=t("进度与结果", "Progress and results"), anchor="w")
        for path, row in rows.items():
            tree.item(row, values=(path.name, t.message(states[path])))
        for var in (status, progress):
            var.set(t(*var.labels))

    def switch_language(event):
        nonlocal choice
        selected = list(LANGUAGES)[selector.current()]
        try:
            save_language(selected)
        except OSError as exc:
            selector.current(list(LANGUAGES).index(choice))
            messagebox.showerror(t("保存失败", "Could not save language"), str(exc), parent=root)
            return
        choice = selected
        t.code = Language(choice).code
        panel.refresh_language()
        render(tier.current())

    show(status, "添加论文或文件夹，完成后双击行可打开结果目录。",
         "Add papers or a folder. Double-click a completed row to open its results folder.")
    reset_progress()
    render(0)
    selector.bind("<<ComboboxSelected>>", switch_language)
    def close():
        root.destroy()
        if panel.renew_at:
            try:
                heartbeat(panel.client_id, False)
            except (OSError, RuntimeError, ValueError, httpx.HTTPError):
                pass  # The lease expires if the service disappeared.
    root.protocol("WM_DELETE_WINDOW", close)
    root.mainloop()


if __name__ == "__main__":
    main()
