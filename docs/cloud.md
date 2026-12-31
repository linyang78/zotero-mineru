# MinerU 官方云端与本地共用结果 · 1.8.0

## 使用

在 [MinerU 精准解析 API 文档](https://mineru.net/apiManage/docs) 对应的 API 管理页申请 Token。在 Zotero 的 **编辑 → 设置 → MinerU** 里使用「保存 Token」，也可通过 [desktop.cmd](../desktop.cmd) 的 **云端 Token** 按钮输入，或在交互式 PowerShell 运行 `.\.venv\Scripts\python.exe client.py --set-cloud-token`。本地访问令牌与官方 Token 用途不同。官方密钥仅以 Windows DPAPI 密文保存在当前账户的 `.mineru-local/cloud.dpapi`，重新输入即可更新。状态页只能判断密钥文件是否存在，首次实际请求才能验证权限。

| 入口 | 本地 | 官方云端 |
| --- | --- | --- |
| Zotero 1.8.0 | 右键本地识别 | 右键官方云端识别，核对清单再确认 |
| 独立窗口 | 默认本地 Advanced，可选 Standard | 选择「官方云端 · VLM」，点开始识别并确认 |
| client.py | 直接传文件或目录 | 明确加 `--provider cloud` 即授权上传该批文档，不会再次询问 |
| 本机 HTTP | POST /jobs 省略 provider 或设置 local | 同一接口显式传 provider=cloud，须提供本机 Bearer 令牌 |

本机服务默认只接受本机路径。官方分支使用 v4 精准解析 API、vlm、公式和表格识别。提交文件名统一使用 paper.pdf，随机生成文档编号，不提交 Zotero 文库字段。文档自身可能包含敏感内容和内嵌元数据，请先确认有权上传。每份文档分别申请签名地址、上传和轮询；超时后应先查官网任务，防止重复计费。Token 只发送给官方 API，签名上传与下载请求不带此请求头。限制 HTTPS 存储地址来源，拒绝重定向和不安全的 ZIP 路径。若服务商更换存储域名，需核实后更新允许列表。

## 复用与边界

- 对同一份 PDF 或 CAJ，官方 VLM 和本地 Advanced 共用既有目录和 paper.md。没有额外的云端文件夹或附件。首次成功的结果供两端复用。保留图片相对路径，导出文件名不加来源后缀。原先专门用于本地精度对比的 Standard 缓存保持兼容。
- 现有有效 Markdown 会直接跳过。出现并发请求，同一模式按任务编号复用；另一模式提示等待后复用。模式切换不是强制重新识别。原文件替换为新内容时，仍须按 [插件维护说明](../zotero/README.md) 处理旧附件。
- 文件上传前先作本地预检。CAJ 转换、文档页数检查、缓存命中、图文导出均不需要运行 GPU 模型。云端和本地相互独立，不会在失败时切换处理方式。其他程序要求释放显存时，云端工作可以继续。
- Agentero 迁移仍通过本机入口。已有官方结果可复用，桥接会打包官方 layout.json 和 content_list.json；若官方缺少版面文件，Markdown 仍可用，版面桥接可能不能完成。不会自动把 Agentero 论文发到云端。Gemini Notebook 仍由独立菜单触发。

## 验证范围

在独立的 Zotero 10.0.12 配置中验证了中英文设置、命令、上传确认和导出。回归测试使用本地模拟 HTTP 响应。另用一份新生成的单页 PDF 走通官方精准解析 API，完成上传、轮询、下载、解压和正文、公式、表格、图像校验。此项不代表后续 Token 有效期、可用额度或所有文档的识别质量。真实 CAJ 只在本机处理。健康状态只读本机配置，不调用云端。
