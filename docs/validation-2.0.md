# Zotero MinerU 2.0.0 · Validation and limits / 验证范围

The test host ran Windows 11 x64, Zotero 10.0.12 and an RTX 5090. Tests used synthetic files, isolated profiles and a separate data directory. Synchronization and office extension installation were disabled. No live library or real paper was used.

测试使用 Windows 11 x64、Zotero 10.0.12 和 RTX 5090。所有文档均为合成样本。测试窗口运行在独立不可见环境，文库、配置和服务端口隔离。

## Reproduce the automated checks / 复测

From a prepared GPU environment on Windows, run the following commands. Transport checks require the upstream CLI in the uv tool directory. Its network client is replaced during testing.

```powershell
$python = '.\.venv\Scripts\python.exe'
& $python -B -X utf8 zotero/build.py --release
& $python -B -X utf8 -m unittest discover -s tests
& $python -B -X utf8 -m unittest agentero.test_bridge
& $python -B -X utf8 zotero/test.py
& $python -B -X utf8 zotero/qa.py offline
& $python -B -X utf8 zotero/qa.py transport
```

| Check / 项目 | Observed / 实测 |
| --- | --- |
| Python and Agentero | 135 project tests and 4 Agentero checks passed. 项目与适配层测试通过。 |
| Zotero | Smoke test, 271 offline checks and 82 transport checks passed. Includes UI tests and real CLI argument parsing with synthetic accounts. 基础、离线与本机回环传输通过。 |
| Windows installation | Full plan installed and verified under a new folder with Chinese characters and spaces, using cached packages, weights and converter. 复用本机缓存实测完整版安装和验证。 |
| Lightweight service | 11 tests in an environment without Torch. A live loopback service handled synthetic credentials, mock requests, extraction and cache reuse with GPU access blocked. 无 Torch，阻止 GPU 调用，官方云端使用模拟响应。 |
| PDF viewer | Rendered two distinct pages and jumped directly to page 120 of a generated PDF. Tested overlapping turns, zoom, close, invalid input and source hash mismatch. 实测原页、长文跳转、缩放、损坏输入与关闭。 |
| Markdown and math | KaTeX generated MathML for matrices, fractions, roots and numbered displays. Tests intercepted clipboard writes and checked LaTeX. Inline HTML, remote images, disguised SVG, traversal paths and unsafe math commands did not create active content. 验证排版、复制内容与不可信输入处理，未改用户剪贴板。 |
| Editing | Mixed line endings, changed page lengths, lost page metadata, an external edit, a replaced source, restoration and a simulated 500-page document. 逐页与整篇编辑、冲突保护、撤销和模拟 500 页跳转均通过。 |

## End-to-end run / 实际流程

A second private service used the newly installed environment. It started in 1.745 seconds. The first two-page PDF took 55.75 seconds including GPU loading. A synthetic CAJ took 1.11 seconds and a one-page matrix sample took 1.84 seconds. These are individual runs. A repeated PDF submission hit the cache and was excluded from timing.

测试在新安装环境中运行独立服务。通过 Zotero 菜单识别、关联并导出。局部识别第一页，校对后保存，第二页保持逐字不变。核验导出图片和撤销后的原文摘要。双栏合成样本的矩阵元素、两个编号和表格数值与原页相符。质量提示不能替代人工核对。

The workspace then opened those generated results in an isolated library. The original equation was highlighted. Page two and the matching Markdown table appeared together. A correction was saved after preview, exported with images and verified after reopening. Canceling a mock notebook preview sent zero files. Undo restored the text. Layout was inspected in English and Chinese, including a 1000 by 720 window.

## Limits / 限制

- No fresh Windows OS, physically GPU-free computer, cross-device Zotero file sync, paid MinerU request or live Google upload was tested. 未在全新系统或无显卡真机验证，未实测跨设备同步、付费 API 或真实 Google 上传。
- Page sync depends on defensible page boundaries. Formula highlighting also needs matching coordinates. The viewer supports PDF originals. CAJ requires its own reader. 页界或公式坐标缺失时只提示可验证的位置。
- The safe viewer supports common Markdown structures and local bitmap images up to 32 MiB each. Unsupported math falls back to source. Rendering is separate from the saved file. 预览不会执行嵌入代码或主动获取远程资源。
- On this host only shared-model concurrency cleared the measured calibration checks. The dual-worker test was skipped for insufficient free VRAM. 本机实测不支持据此为其他机器启用双实例。
