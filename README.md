# Zotero MinerU

**English** · [简体中文](README.zh-CN.md) · [Download the Zotero extension](https://github.com/linyang78/zotero-mineru/releases/latest/download/mineru-local.xpi) · [Upstream projects](REFERENCES.md)

Turn papers from a Zotero 10 personal library into Markdown with LaTeX, tables, and figures. Select a single attachment or a collection, process it on a local NVIDIA GPU or explicitly choose the MinerU cloud API, then export the results or send selected sources to **Gemini Notebook**.

The Zotero extension uses the local Windows service in this repository for recognition. Gemini Notebook integration uses [Gemini Notebook CLI & MCP Server](https://github.com/jacob-bd/gemini-notebook-mcp-cli) through its `nlm` command. This is an independent integration. The XPI contains no models, account credentials, or third-party CLI binaries.

## Where to find settings

In Zotero for Windows, open **Edit → Settings → MinerU**. The shortcut **Tools → MinerU 与 Gemini Notebook 设置…** opens the same pane. The extension UI is currently in Simplified Chinese.

| Section | What to set |
| --- | --- |
| MinerU 本地识别 | Check the service, select Advanced or Standard, set GPU idle timeout and VRAM reserve. Local quality changes take effect immediately. Click 应用调度 to apply resource limits. |
| MinerU 官方云端 | Enter a MinerU Precision API token and click 保存 Token. The running service saves it through Windows DPAPI under your current account. The panel never retrieves the saved value. |
| Gemini Notebook | Detect or choose `nlm.exe`, enter an optional CLI profile, select Markdown or PDF, then click 保存设置. 登录 Google 账号 opens the CLI login flow. 测试连接 lists notebooks and displays the count without submitting documents. |

If the pane is missing, check that **MinerU Local 1.7.0** or later is enabled in the plugin manager. If the service is offline, run `start.cmd`. A token is only needed for cloud recognition.

## Install

The tested configuration uses Windows 11 x64, Zotero 10.0.11, Python 3.12, a CUDA 13 compatible NVIDIA driver, and an RTX 5090. The installer targets Windows NVIDIA hardware. It requires [uv](https://docs.astral.sh/uv/getting-started/installation/). Allow disk space for PyTorch, the model weights, and parsed papers.

1. Download and extract the [source archive](https://github.com/linyang78/zotero-mineru/archive/refs/heads/main.zip), or clone the repository. Use a stable directory because Zotero links to the files stored there.
2. In PowerShell in that directory, run the following. Setup creates a private Python environment, checks CUDA, verifies the CAJ converter, builds the extension, and obtains model weights directly from Hugging Face.

```powershell
.\setup.ps1
.\start.cmd
```

3. Check [local service status](http://127.0.0.1:18765/health). Keep the server running while using recognition. It does not register a startup service.
4. In **Tools → Plugins → gear → Install Plugin From File**, choose the [release XPI](https://github.com/linyang78/zotero-mineru/releases/latest/download/mineru-local.xpi) or the freshly built `dist/mineru-local.xpi`. Install future releases manually.

### Optional Gemini Notebook integration

Install the [Gemini Notebook CLI & MCP Server](https://github.com/jacob-bd/gemini-notebook-mcp-cli) by **jacob-bd**. The following example uses the [tested v0.21.3 tag](https://github.com/jacob-bd/gemini-notebook-mcp-cli/tree/v0.21.3). Installing from Git requires Git.

```powershell
uv tool install git+https://github.com/jacob-bd/gemini-notebook-mcp-cli.git@v0.21.3
nlm login
nlm notebook list --json
```

Complete Google authentication in your own browser. Existing users can keep their current CLI installation and profile. The extension searches the user-local bin directory and then PATH. You can also select the executable in the settings pane. The CLI is community-maintained and its behavior may change as Google updates its services.

## Use the context menu

| Command in Zotero | Behavior |
| --- | --- |
| MinerU 识别 PDF / CAJ（本地，跳过已有） | Parse local files with GPU inference. The default is Advanced. The extension supports parent items, individual attachments, multi-selection, and Ctrl+A. |
| MinerU 官方云端识别 PDF / CAJ… | Review the upload list. On confirmation, send uncached PDFs to [MinerU's official VLM API](https://mineru.net/apiManage/docs). CAJ is first converted to PDF locally. The provider limits each input to 200 MB and 200 pages. |
| MinerU 导出 Markdown 和图片… | Copy the Markdown and its images to a directory per paper. Repeated exports use unique names. The service can be offline. |
| MinerU 上传到 Gemini Notebook… | Search and choose one destination, verify the selected files and format, then click 上传. You can stop pending uploads. Missing Markdown can be generated locally after confirmation. |

Each source gets a linked Markdown attachment. Standalone sources use related items. Local Advanced and cloud VLM reuse the same output. Switching modes does not reprocess an already linked paper. The local Standard tier retains a separate service cache for comparison. Group libraries do not support Zotero linked-file attachments.

**Keep the outputs directory.** Linked file contents do not sync through Zotero. Export before moving the service folder. Uploading Markdown alone does not transfer the local images directory. Choose PDF for the original figures and page layout. Review important equations against the original document.

## GPU management and CLI

Use `desktop.cmd` for standalone batches and `status.cmd` for a read-only check. The server loads weights on demand and unloads idle workers after five minutes by default. The optional second instance expires after 30 seconds. New deployments start conservatively. Use `benchmark_gpu.py` to compare serial, shared-model and dual-process execution. Review the measured report before saving it as `.local/gpu-profile.json` and restarting an idle server. Automatic concurrency requires matching hardware and runtime fingerprints, consistent results, and measured gains.

```powershell
.\.venv\Scripts\python.exe client.py 'D:\papers\sample.pdf'
.\.venv\Scripts\python.exe client.py --tier standard 'D:\papers\folder'
.\.venv\Scripts\python.exe client.py --release
.\.venv\Scripts\python.exe client.py --resume
```

Release pauses the local queue and waits for the GPU workers to exit. Interrupted documents restart from their snapshots on resume. For a large simulation, confirm sufficient free memory before starting. There is a delay between a change in VRAM use and automatic release. Use `stop.cmd` to shut down an idle service. The queue does not survive service shutdown.

## Privacy and testing

The service binds to `127.0.0.1:18765`. Keep the local access token, cloud credentials, CLI profiles, Agentero backups, PDFs and outputs private. Recognition never switches to cloud automatically. Uploads to Google and the MinerU cloud are separate actions. Cloud requests may use paid quota. Agentero uses the local bridge and its existing sync command does not regenerate a paper's body.

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests
.\.venv\Scripts\python.exe -m unittest agentero.test_bridge
.\.venv\Scripts\python.exe zotero/qa.py offline
.\.venv\Scripts\python.exe zotero/qa.py transport
```

The Zotero tests use isolated profiles. Transport tests require the tested CLI installed under uv's Windows tool directory. They use a loopback HTTP fixture and a local replacement for the cloud client. No live Google login or external document upload is required. Additional Chinese guides cover [Zotero](zotero/README.md), [cloud processing](docs/cloud.md), [the desktop app](docs/desktop.md), [GPU calibration](docs/scheduler-1.5.md), [CAJ conversion](docs/caj.md) and [Agentero](agentero/README.md).

## Credits

This project depends on [MinerU](https://github.com/opendatalab/MinerU) by OpenDataLab, [Zotero](https://github.com/zotero/zotero), [Gemini Notebook CLI & MCP Server](https://github.com/jacob-bd/gemini-notebook-mcp-cli) by jacob-bd, [LMDeploy](https://github.com/InternLM/lmdeploy), [PyTorch](https://github.com/pytorch/pytorch) and [caj2pdf-rust](https://github.com/rwv/caj2pdf-rust). The optional [Agentero](https://github.com/poco-ai/Agentero) bridge uses its self-hosted MinerU interface. See [references and licenses](REFERENCES.md) for component roles and attribution.
