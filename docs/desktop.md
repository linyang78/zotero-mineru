# 桌面与命令行调度

2.2.0 本地版支持点击「预热…」或运行 `.\.venv\Scripts\python.exe client.py --prewarm`。等待队列空闲且未暂停后操作。确认预热完成再提交首篇。预热本身会使用 GPU。立即让出会取消预热并保留手动暂停。

2.6.1 的「调度设置」可分别开启 **为其他本地模型让出显存** 和 **自适应保温**。前者按 GPU 0 上其他计算进程的专用显存占用触发，排除当前服务及其子进程。未使用程序名判断。图形与计算共用上下文的模型可能漏计，非模型计算也可能触发。若读数不可用，仍会按整卡可用显存调度。自适应保温只缩短空闲时限。

## Language / 语言

Open `desktop.cmd` and use **Language** in the upper-right corner. **System** follows your Windows display language, choosing Simplified Chinese for Chinese locales and English otherwise. You can explicitly choose **English** or **简体中文**. Switching languages preserves the selected files, processing mode and results. This setting only affects the desktop app. The CLI and Zotero have independent interfaces.

双击 `desktop.cmd`，通过右上角 **语言** 选择 **System**、**简体中文** 或 **English**。默认按 Windows 显示语言选择，中文系统用简体中文，其他系统用英文。切换立即生效，保留已选文件、识别模式和结果。偏好保存在当前账户的 `%USERPROFILE%\.mineru-local\desktop-language`，不影响 Zotero 或命令行。文件名、系统对话框及第三方错误原文可能仍使用原语言。

## 服务状态

双击根目录的 `desktop.cmd` 打开界面。顶部每 2.5 秒检查本机服务，显示版本、当前模式、工作进程、显存及调度原因。只查看状态、修改参数或发出调度指令不会启动服务。点击「开始识别」时若服务未运行，客户端会尝试启动。

## 为其他本地模型让出显存

1. 需要等当前文件结束时点 **暂停队列**。若要马上回收推理实例，点 **立即让出 GPU**。两个操作作用于所有接入同一服务的客户端。
2. 等到界面确认工作进程退出。读数为 0 MiB 时表示服务报告的工作进程占用已归零。若读数不可用，只确认进程已退出。请结合显卡当前可用显存判断能否启动其他任务。
3. 其他任务结束后，点 **继续识别** 恢复队列。让出操作不会自动恢复。

命令行可使用同一组操作，每次执行一条。让出指令只发送一次，然后查询进程与显存状态。若查询超时或有其他客户端恢复了队列，命令会报错并保留当前状态。

```powershell
.\.venv\Scripts\python.exe client.py --pause
.\.venv\Scripts\python.exe client.py --release
.\.venv\Scripts\python.exe client.py --resume
```

## 进度和时间

- **已提交任务预计剩余** 覆盖服务已接受的工作，包括来自 Zotero 和 Agentero 的文档。尚未提交的本批文件不计入。暂停时隐藏估计，模型加载或样本不足时可能显示「待估算」。
- **本批进度** 只统计此窗口本次选择的文件。切换格式、载入大文档及显存压力都可能改变实际等待时间。
- 文档行的 **预计识别** 是该文件的识别时长预估，不含前面文件的等待时间。双击未完成行可查看完整状态，双击成功行可打开结果目录。

在 **调度设置** 可修改空闲卸载时间（30–3600 秒）、最大模型实例数（1 或 2）和预留显存（4096–16384 MiB）。最大实例数为上限，调度器根据资源和已验证模式选择实际并发。新版客户端向支持调度的服务最多同时预提交 4 份文档，旧服务仍逐份提交。
