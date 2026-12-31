# Agentero 接入本机 MinerU

适用于 Windows 桌面版 Agentero 0.22.0。Agentero 的正文解析和版面解析都可以调用本机服务。Zotero 和 Agentero 发送同一份 PDF、使用相同档位时共用缓存，第一次识别后可直接复用正文、图片和版面坐标。Agentero 会把图片归类、改写链接，并在自己的知识库中生成 `PAPER.md`。

## 切换解析器

启动本项目的 `start.cmd`，退出 Agentero。在项目根目录运行第一行检查，第二行才会写入设置。

```powershell
.\.venv\Scripts\python.exe agentero\configure.py
.\.venv\Scripts\python.exe agentero\configure.py --apply
```

如需恢复，请先退出 Agentero，再执行 ` .\.venv\Scripts\python.exe agentero\configure.py --restore`。命令先把当前设置备份到 `settings.pre-restore-*.json`，再还原最近的 `settings.pre-mineru-*.json`，包括备份时的其他偏好。恢复不需要连接识别服务。

脚本检查本机令牌和服务，在 Agentero 配置目录内备份 `settings.json`，再切换正文和版面引擎、关闭这两项云端故障转移、设解析请求并发数为 2。单卡推理由服务排队。配置和备份包含密钥，请勿分享。若需要回退，先退出 Agentero，保留最新配置副本，再将对应的 `settings.pre-mineru-*.json` 还原为 `settings.json`。这会回退备份后的其他设置。

重开 Agentero，在 **设置 → 版面解析** 确认「解析方式」「正文解析引擎」均为 MinerU。手动配置时，在 MinerU 卡片填写 Base URL `http://127.0.0.1:18765/agentero`，API Key 使用 `%USERPROFILE%\.mineru-local\token` 中的本机令牌，在「高级」内打开「自建 API」，保存并检查可用性。请勿将本机令牌填入云服务地址。

## 导入和更新

- **新论文**。在知识库菜单选「从 Zotero 迁移」，勾选「把 PDF 复制进知识库」，先迁移一篇。导入成功后，桌面端会将缺少正文的论文放进解析队列。等待任务完成，检查论文目录的 `PAPER.md`、图片和公式。已有 TeX 的论文优先使用源码。
- **已迁移论文**。「与 Zotero 同步」用于匹配已有记录、补全元数据与默认 PDF、同步笔记和批注。该命令不会调用正文引擎，也不会复制 Zotero 的 Markdown 链接附件。需要补进新 PDF 时重新选择迁移。已存在的 `PAPER.md` 通常会保留。若出现「论文补齐」提示，可只勾选缺正文的「解析正文」任务。
- **全库重新解析**。先备份当前知识库，确认本地服务可用，并检查是否有手改正文或原 PDF 缺失。进入「设置 → 版面解析 → 清除并重新解析」，只选「正文解析结果」。**此操作先删除当前知识库的所有 PAPER.md 再排队，影响全库，可能丢失手改内容。** 仅需更新少量论文时请避免全库清除。若还需重建版面，先检查自动翻译开关，防止触发联网翻译。

Agentero 0.22.0 的命令行 `paper analyze --provider mineru` 可验证版面接口。该版命令行的 `paper extract` 没有注册桌面端的 MinerU 正文引擎，请使用桌面端处理正文。若本地服务不可用或任务超时，Agentero 自身可能改用内置本地解析，检查任务信息再判断结果。联网元数据、翻译、同步等其他功能由 Agentero 设置独立控制。

## 接口与验证

仅提供 Agentero 调用的自建 MinerU 接口。沿用其支持的 multipart 传输协议，返回 MinerU 4.x 的 DocVortex 结果包。上传只接受单份 PDF（最多 512 MiB），使用本机服务的默认档位，忽略客户端的 OCR 语言和强制 OCR 选项。服务直接读取 multipart 文件流，避免在桥接层重复复制。缓存命中时无需创建任务快照。首次识别会在请求结束前保存一份独立快照，任务完成后清理。大型上传仍可能由 HTTP 框架暂存到磁盘。结果包只含 `markdown.md`、`middle_json.json` 和 `images/` 下的图片。Agentero 单任务等待上限约 10 分钟，结果 ZIP 上限 256 MiB，单图 32 MiB，图片总量 128 MiB。

运行 `.\.venv\Scripts\python.exe -m unittest agentero.test_bridge` 检查鉴权、上传、轮询、结果包和配置备份。若已安装 Agentero CLI，可选择用 Advanced 识别过、含独立公式和配图的论文进一步验证。

```powershell
.\.venv\Scripts\python.exe -m agentero.test_local "D:\papers\example.pdf"
```

测试在临时配置和临时知识库内运行，跳过联网元数据识别，校验 Agentero 写出的公式框，再逐字节核对本机服务返回的 Markdown、版面 JSON 和图片。该测试不操作桌面端的真实库。

本机用一篇 15 页双栏论文完成了该测试。Agentero CLI 0.22.0 写入的 94 个公式框，页码和归一化坐标均与 MinerU 结果一致（坐标保留 5 位小数）。ZIP 中的 Markdown、JSON 和 117 份 WebP 资源与本机缓存逐字节相同，资源包含公式截图。验证范围为传输和版面定位，未逐条校对公式，也未对真实知识库运行桌面迁移。

上游实现见 [迁移触发解析](https://github.com/poco-ai/Agentero/blob/a47ee4b49846d8115316c2e53e85d767ac596df2/src-tauri/src/features/paper/zotero/commands.rs)、[自建 MinerU 协议](https://github.com/poco-ai/Agentero/blob/a47ee4b49846d8115316c2e53e85d767ac596df2/crates/agentero-core/src/features/paper/analyze/layout/hosted/mineru.rs)、[桌面正文读取](https://github.com/poco-ai/Agentero/blob/a47ee4b49846d8115316c2e53e85d767ac596df2/crates/agentero-core/src/features/paper/analyze/body_engines/mineru.rs#L46) 和 [全库清理逻辑](https://github.com/poco-ai/Agentero/blob/a47ee4b49846d8115316c2e53e85d767ac596df2/src-tauri/src/features/paper/import/job_commands.rs)。
