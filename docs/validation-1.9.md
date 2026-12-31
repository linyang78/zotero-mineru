# Windows component checks · 1.9.0 组件验证

Windows 11 x64, Windows PowerShell 5.1, Zotero 10.0.12 in headless disposable profiles, RTX 5090. No production library or live document upload was used.

| Check / 项目 | Evidence / 验证范围 |
| --- | --- |
| Installer and service / 安装与服务 | Installed in a new path containing spaces and Chinese characters. The GPU setup used a local copy of the model and converter caches. Verified CUDA and pinned model files. 在中文空格路径安装，复用已校验的模型与转换器。 |
| CLI only / 单独安装 | With only Windows tools on the test PATH and empty Python and uv caches, downloaded uv 0.13.1, Python 3.12.15 and CLI 0.21.3. Verified dependencies, login help, repeat installation, repair, update, deactivation and rollback. 未安装 GPU 包，未打开浏览器或授权 Google。 |
| Integrity / 完整性 | Zotero rejected a damaged ZIP before execution and ran the valid installer against a missing CLI. Tested interrupted transfers with simulated HTTP responses and resumed small configuration files from Hugging Face and ModelScope. 损坏文件未覆盖原件。 |
| Preview / 预览 | Simulated fresh, existing and incompatible driver states. Simulated insufficient disk and denied writes. Tested cancellation, invalid registrations, failed rollback and preservation of external files. 驱动、空间、权限异常为模拟。 |

The managed Python environment ran a separate loopback service with temporary credentials and outputs. Eight Zotero GPU checks passed. The two-page synthetic PDF retained the text anchors, equation and number, two table rows and referenced figure. A synthetic CAJ also passed. Exports matched the generated files. The idle service stopped after testing.

在托管环境使用独立端口、临时凭据和输出目录。服务冷启动 2.916 秒。双页合成 PDF 首次识别含加载模型 57.38 秒，合成 CAJ 1.08 秒。相同版面另生成未缓存输入，热启动 Advanced 1.86 秒，Standard 0.97 秒。释放显存后 Advanced 缓存命中约 2.8 毫秒，未重新加载模型。各为单次测量。

The host was an existing development machine. A fresh OS, a complete uncached model download, live sign-in and production upgrades remain untested. 本轮未在全新 Windows 上验证，也未在真实文库中操作。
