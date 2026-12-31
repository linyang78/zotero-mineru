# Upstream projects and attribution · 上游项目与致谢

## Gemini Notebook CLI & MCP Server

**[jacob-bd/gemini-notebook-mcp-cli](https://github.com/jacob-bd/gemini-notebook-mcp-cli)** · [Tested source v0.21.3](https://github.com/jacob-bd/gemini-notebook-mcp-cli/tree/v0.21.3) · [MIT license](https://github.com/jacob-bd/gemini-notebook-mcp-cli/blob/v0.21.3/LICENSE)

The Gemini Notebook features depend on the community CLI maintained by **Jacob Ben David (jacob-bd) and contributors**. Its `nlm` executable handles browser login, account profiles, notebook discovery, file submission and source naming. Zotero invokes it as a separate process. The project does not bundle the CLI, run an MCP server for uploads, or implement Google's authentication protocol. Refer to the upstream README for installation, security guidance and compatibility changes.

**Gemini Notebook 联动由 Jacob Ben David（jacob-bd）及贡献者维护的 CLI 提供。** 插件调用单独安装的 `nlm` 程序完成浏览器登录、配置选择、读取笔记本、添加来源及命名。插件不打包 CLI，不要求启动 MCP 服务器，也不保存 Google 密码或 Cookie。登录存储、兼容性变化和使用限制请以上游说明为准。

The extension verifies CLI profiles and notebook IDs before creating sources. Version 2.5 uses `nlm note list` and `nlm notebook query` with explicit source IDs and a fresh conversation. Tests used the installed 0.21.3 CLI with a simulated client. Live Google behavior remains unverified. 2.5 支持笔记导回与限定来源提问。使用 0.21.3 版 CLI 和模拟客户端验证，未实测真实账号。

## Processing and integrations · 文档处理与集成

Version history uses Zotero's local file APIs and the built-in difference viewer support. No third-party backup service receives the files. 版本历史和差异对比在本机完成，不把备份发送至第三方。

The Word copy command follows [Microsoft 365 MathML clipboard support](https://learn.microsoft.com/en-us/office/math/mathml#clipboard-support). It reuses the local KaTeX output. No Microsoft binaries, stylesheets or fonts are distributed. Word 复制使用本地生成的 MathML，未随包分发 Office 程序、转换样式表或字体。

Word export uses the local Office 16 MML2OMML.XSL stylesheet to create [Office Math](https://learn.microsoft.com/en-us/office/math/) in a DOCX. LaTeX output targets [XeTeX](https://ctan.org/pkg/xetex) with [ctex](https://ctan.org/pkg/ctex) and Fandol. These components are supplied by the user’s installations. Word 导出调用已安装的 Office 16 转换器。编译中文 LaTeX 需要本机 TeX 发行版，插件不分发这些组件。

The 2.0.1 recovery and diagnostic changes use the existing Windows PowerShell, Python SQLite and Zotero APIs. No new runtime dependency or license is required. 2.0.1 的恢复与诊断改动沿用原有依赖及许可。

The XPI includes the [KaTeX 0.19.6](https://www.npmjs.com/package/katex/v/0.19.6) JavaScript distribution for local MathML generation. The [MIT notice](zotero/vendor/KATEX-LICENSE.txt) is also embedded in the XPI. The PDF pane uses the copy of [PDF.js](https://github.com/mozilla/pdf.js) supplied by Zotero. 插件内置 KaTeX 0.19.6 的 JavaScript 与 MIT 许可，使用 Zotero 自带的 PDF.js 显示原页。排版不依赖外部网站或在线字体。

| Project / 项目 | Role / 用途 | Upstream terms / 上游许可 |
| --- | --- | --- |
| [OpenDataLab / MinerU](https://github.com/opendatalab/MinerU) | Local parsing via the official Python package 4.5.6 · 本地文档解析、公式及表格识别 | [Project license](https://github.com/opendatalab/MinerU/blob/master/LICENSE.md) |
| [MinerU Precision API](https://mineru.net/apiManage/docs) | Optional VLM service · 可选的官方云端识别 | Provider terms and quotas · 官方服务条款与额度 |
| [MinerU2.5-Pro-2605-1.2B](https://huggingface.co/opendatalab/MinerU2.5-Pro-2605-1.2B) and [Torch model bundle](https://huggingface.co/opendatalab/MinerU-4.5_models_torch) | Local model weights · 本地模型权重 | Each model card · 各自模型页面 |
| [Zotero](https://github.com/zotero/zotero) | Zotero 10 plugin host, menus, preferences and attachment APIs · 插件宿主、菜单、设置与附件接口 | [AGPL-3.0](https://github.com/zotero/zotero/blob/main/COPYING) |
| [Zotero plugin development](https://www.zotero.org/support/dev/client_coding/plugin_development) | Native item tree columns, item pane sections and notification events · 原生列表列、阅读器面板及事件监听 | Zotero documentation |
| [Zotero file storage](https://www.zotero.org/support/attaching_files) | Linked and stored attachments, file sync behavior · 链接与内部附件、文件同步说明 | Zotero documentation |
| [InternLM / LMDeploy](https://github.com/InternLM/lmdeploy) | TurboMind VLM inference · 视觉语言模型推理 | Apache-2.0 |
| [PyTorch](https://github.com/pytorch/pytorch) | CUDA tensor runtime · GPU 张量计算 | [BSD-style license](https://github.com/pytorch/pytorch/blob/main/LICENSE) |
| [rwv / caj2pdf-rust](https://github.com/rwv/caj2pdf-rust) | [Windows converter v0.8.1](https://github.com/rwv/caj2pdf-rust/releases/tag/v0.8.1) · 本地 CAJ 转换 | MIT, plus bundled font and component notices · 另见字体和组件许可 |
| [poco-ai / Agentero](https://github.com/poco-ai/Agentero) | Optional compatibility bridge for the self-hosted MinerU protocol · 可选的自建解析接口适配 | MIT |
| [astral-sh / uv](https://github.com/astral-sh/uv) | Python environment and package installation · 环境与依赖安装 | Apache-2.0 or MIT |
| [Uvicorn](https://github.com/encode/uvicorn) and [FastAPI](https://github.com/fastapi/fastapi) | Loopback service, including candidate health checks · 本地服务与候选版本验证 | BSD-3-Clause and MIT |
| [SQLite](https://www.sqlite.org/copyright.html) | Private job history through Python's sqlite3 module · 任务记录与恢复 | Public domain |
| [psutil](https://github.com/giampaolo/psutil) and [Windows PDH](https://learn.microsoft.com/en-us/windows/win32/perfctrs/performance-data-helper) | Optional local simulation process and VRAM monitoring · 可选仿真进程与显存监测 | BSD-3-Clause and Windows platform APIs |
| [pypdfium2](https://github.com/pypdfium2-team/pypdfium2) | Page import for local parsing and isolated page rendering for cloud requests · 本地选页及云端页图隔离 | [PDFium and binding licenses](https://github.com/pypdfium2-team/pypdfium2#licensing) |
| [ReportLab](https://pypi.org/project/reportlab/) and [Pillow](https://python-pillow.org/) | Synthetic calibration documents · 合成校准样本 | BSD and HPND |
| [Python standalone builds](https://github.com/astral-sh/python-build-standalone) | CPython for managed Windows environments via uv · uv 托管环境的 Python 运行时 | [Licensing](https://gregoryszorc.com/docs/python-build-standalone/main/running.html) |
| [ModelScope](https://www.modelscope.cn/) | Optional model download source · 可选的模型下载来源 | Model card and platform terms · 模型卡与平台条款 |

The Windows installer uses [GPU package hashes](gpu.lock), [cloud helper hashes](cloud.lock), [CLI package hashes](notebook.lock) and [model file hashes](models.sha256). The cloud helper uses [pypdfium2](https://github.com/pypdfium2-team/pypdfium2) for local PDF checks and [HTTPX](https://www.python-httpx.org/) for HTTP requests. Windows 安装器按清单核验 GPU、轻量版、CLI 依赖和模型，不在 XPI 或安装包中分发这些第三方文件。PDFium 与 Python 封装的许可见上游仓库，HTTPX 使用 BSD-3-Clause。

See [requirements.txt](requirements.txt) for the pinned inference stack. Packages and model weights are obtained separately during setup. Upstream licensing terms apply to the respective components. Mentioning a project does not imply affiliation or endorsement.

具体推理依赖版本见 [requirements.txt](requirements.txt)。安装脚本单独获取依赖与权重。上游项目的许可分别适用于各自组件。本项目为独立集成，不代表上述项目或 Google 官方。

## Optional multilingual search

[Multilingual E5 Small](https://huggingface.co/intfloat/multilingual-e5-small) by intfloat and contributors is available under MIT. Local ranking uses [ONNX Runtime](https://github.com/microsoft/onnxruntime) on the CPU and [Hugging Face Tokenizers](https://github.com/huggingface/tokenizers). See [model hashes, setup and validation](docs/validation-3.0.md). 可选语义检索使用本机模型。模型权重和分词器文件均由用户另行获取，安装包不分发。
