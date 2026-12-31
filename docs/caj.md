# CAJ 本地转换

直接选择 `.caj` 文件。Windows 服务会先调用 [caj2pdf-rust v0.8.1](https://github.com/rwv/caj2pdf-rust/releases/tag/v0.8.1) 生成临时 PDF，再交给 MinerU。转换时无需联网，原文件保留。工具使用 MIT 许可，随附的字体和第三方组件许可见 `.local/caj2pdf/`。

首次安装或修复转换器时，在项目根目录运行以下 PowerShell 命令。脚本校验 Windows x64 发布包及可执行文件的 SHA-256。安装后可用第二条命令运行测试。

```powershell
.\install-caj.ps1
.\.venv\Scripts\python.exe -m unittest discover -s tests -p test_caj.py -v
```

标准 CAJ 可转换。部分后缀为 `.caj` 的文件实际采用 HN 或 C8 格式，上游对这两类仍为实验性支持。遇到损坏页面、特殊字符被替换或不支持的格式，建议从有权限的原阅读器导出 PDF，核对公式和页数后再识别。单份 CAJ 转换限时 5 分钟，后续 MinerU 识别另计。

本机测试用合成 CAJ 验证了单页矢量内容、中文路径、同名文件保护和损坏文件处理。缺字警告通过模拟转换器验证。另有两份真实 CAJ 样本通过本地转换、全文识别和 Zotero 缓存关联及导出验证。两份样本并不能覆盖所有格式，HN、C8 的排版还原仍需结合原页检查。
