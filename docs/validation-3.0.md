# Local research library · 本地论文知识库

[English guide](../README.md#local-research-library-in-30) · [中文指南](../README.zh-CN.md#30-本地论文知识库)

## Optional local model

Full text, LaTeX search, excerpt answers and comparison run inside Zotero. Only semantic ranking requires the local service. Install the 3.0.0 or newer service separately. Use the local plan for the tested NumPy, ONNX Runtime and tokenizers packages. A cloud-only environment may lack these dependencies. Model files are neither bundled nor fetched automatically.

1. Locate the active service directory containing `server.py`. Under it, create `models/semantic`. Managed installations may share the models folder across service versions.
2. From the [pinned multilingual E5 Small revision](https://huggingface.co/intfloat/multilingual-e5-small/tree/614241f622f53c4eeff9890bdc4f31cfecc418b3/onnx), copy both files below into that directory without renaming them. The service verifies the sizes and SHA-256 digests before loading. Weights are distributed by the upstream project under the MIT license.
3. In **Tools → MinerU Local Research Library**, explicitly choose **Local semantic search**. Missing, incompatible or damaged files leave the other search modes available. Do not put models or the index on a shared drive.

全文、公式、原文问答和比较都在 Zotero 内运行。仅可选的语义排序需单独安装 3.0.0 或更高版本服务。本地版安装方案提供实测所需的 NumPy、ONNX Runtime 和 tokenizers，轻量版可能缺少依赖。

找到当前服务的 `server.py`，在同目录下创建 `models/semantic`。从上方固定版本下载下列两个文件，保留原文件名，放入该目录。服务首次加载时校验文件大小与摘要。托管安装可能共用模型目录。插件不会自动下载模型。缺少模型或依赖时可改用全文和公式检索。

| File · 文件 | SHA-256 |
| --- | --- |
| [model_qint8_avx512_vnni.onnx](https://huggingface.co/intfloat/multilingual-e5-small/resolve/614241f622f53c4eeff9890bdc4f31cfecc418b3/onnx/model_qint8_avx512_vnni.onnx) | `dd476dd0c2514e9b9be83aeb3853fac0763e0bdf4a71645407587d77c48a2d88` |
| [tokenizer.json](https://huggingface.co/intfloat/multilingual-e5-small/resolve/614241f622f53c4eeff9890bdc4f31cfecc418b3/onnx/tokenizer.json) | `0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39` |

## Evidence and limits · 验证范围

| Test | Observed result | 实测范围 |
| --- | --- | --- |
| Temporary Zotero 10 profiles | A real workspace opened page 2 of the cited synthetic PDF. Restart preserved the index and note receipts. Changed, deleted and unlinked files were rechecked. | 临时库跨重启保留索引与笔记导回记录。账号切换与权限撤销采用模拟。 |
| Conflicting motor studies | Extracted 31.25%, 2.5 percentage points and 125 mN·m from separate sources. A final value alone, a loss reduction and a negated claim did not supply a ripple reduction. | 原文分别保留峰峰值、均方根等定义。未给出的降幅留空。只有明确的原文佐证才可用作结论。 |
| In-memory search | Four operations each returned 500 synthetic sources across 1,500 short pages. | 此项不包括磁盘核对、绘制或模型推理。索引为本机明文 JSON，大库检索前仍需校验原件与结果。 |
| CPU semantic search | With four synthetic articles, the two relevant articles ranked first and second for both Chinese and English PMSM queries. Removing one kept the remaining scores stable. | 使用真实 E5、临时回环服务和隔离 Zotero。未使用 GPU。验证了缺模型、错误令牌、超长问题和清空索引。未测试其他 CPU 架构。 |

The service scores excerpts independently because dynamic INT8 quantization can change ranks when unrelated passages share a batch. Queries and excerpts use their first 256 model tokens. Zotero splits pages into 320-character segments and sends up to 64 segments per local request. Long inputs may be truncated by the tokenizer. Ranking can return irrelevant material even with a high score. The model never supplies measurements to excerpt answers. Formula matching handles common formatting differences but does not prove mathematical equivalence.

动态量化在混批时可能改变相对排名，因此每段单独评分。每页按 320 个字符分段，本机每次请求最多 64 段。问题和各段仅使用前 256 个模型词元，长段可能被截断。相似度高也可能无关。问答仅摘录原文，不从语义分数生成实验数字。比较会漏掉复杂否定、跨表格单位和未覆盖的术语，公式检索不判断数学等价性。

## Reproduction · 复测

Use a development environment with Zotero 10 on Windows and synthetic documents only. The optional real-model unit test runs when both files are installed. `MINERU_TEST_E5` can point that test to another absolute local directory. The server always reads the fixed model directory. The repository workflow checks lockfile pins and rebuilds the packages with read-only permissions. It cannot publish a release.

在安装 Zotero 10 的 Windows 开发环境运行下列命令。重启测试只重开它自己创建的临时配置。真实模型测试可单独使用环境变量 `MINERU_TEST_E5` 指向本地绝对目录。该变量不影响正式服务。

```powershell
python -m unittest tests.test_zotero_release tests.test_semantic tests.test_lifecycle
python zotero/qa.py offline
python zotero/qa.py restart
python zotero/qa.py formulas
python zotero/qa.py transport
```
