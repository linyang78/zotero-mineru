# Formula review · 公式校对与验证

## Try it / 操作步骤

In 2.6.2, right-click a parsed PDF in your personal library and choose **MinerU → PDF and Markdown Workspace…**. Use the location button beside a formula and choose **Review equation**. Draw a tighter box if necessary. **Reprocess box locally** sends the selected region to the local GPU job queue. It does not use cloud recognition. A missing page map, changed source or ambiguous result prevents automatic replacement. You can correct a single formula by hand. Compare the candidate with the original and confirm the change. A renumbering requires page editing.

使用 2.6.2 插件时，在个人文库中右键单击已识别的 PDF，选择 **MinerU → PDF 与 Markdown 对照…**。点击公式旁的定位按钮，选择 **校对公式**。检查已有定位框或在原页重新框选。只选一条公式，并尽量避开相邻文字。局部识别需要本地 GPU 服务 2.1.0 或更高版本。对比候选、确认保存后，原公式的分隔符、编号和邻近正文保留。核对结果有误时可以撤销。页界不完整、原文变更和识别出多个公式时，请人工复核。

## Reproduce / 复现

```powershell
.\.venv\Scripts\python.exe -B -X utf8 zotero/qa.py formulas
.\.venv\Scripts\python.exe -B -X utf8 zotero/qa.py offline
.\.venv\Scripts\python.exe -B -X utf8 -m unittest tests.test_review_pages
```

The first command generates a two-page synthetic motor paper, JSON labels, 17 region images and a report in a temporary folder. It tests text-based review and MathML conversion without invoking OCR. The 16 numbered equations include Clarke and Park transforms, complex conjugation, flux linkage, torque, and a power balance split across two pages. The numerical checks use peak currents and an amplitude-invariant Clarke transform. All inputs are synthetic.

第一条命令在临时目录生成双栏电机样本、答案、17 张裁图和检查记录。16 个编号公式中，式 (9) 跨页。按约定的电流峰值和变换方式，样本转矩为 2.772 N·m，输入功率 284.4 W，铜耗 7.20 W，机械功率 277.2 W。不同论文可能采用另一套坐标、符号或单位约定，不应据此自动改写。

| Text fixture / 文本样本 | Before / 改进前 | After / 改进后 |
| --- | --- | --- |
| Correct controls with an alert / 正常样本误报 | 0 of 3 | 0 of 3 |
| Structural errors detected / 结构错误命中 | 1 of 4 | 4 of 4 |
| Review cases with any standalone alert / 需复核样本中触发独立提示 | 3 of 8 | 4 of 8 |

The four structural cases cover mismatched matrix environments, uneven rows, unbalanced braces and a repeated tag. Reference checks resolve forward references. An order warning may also reflect a legitimate section numbering reset. Comparing a known reference with a candidate separately flagged all four changed-symbol cases involving a sign, conjugation, an index and a unit. These are differences, not decisions about physical correctness.

结构检查提示矩阵环境、缺列、括号或重复编号。编号倒序也可能来自分节重编。正负号、共轭、上下标和单位四种对照差异均能提示，前提是有另一份候选可比。上述数字衡量合成文本上的提示，不能推算论文 OCR 正确率。

## GPU and Word checks / 实卡与 Word 验证

On a warm RTX 5090, one two-page run took 3.69 s in Advanced and 1.52 s in Standard. Both retained tags 1–16, but the split equation yielded 17 display blocks. Both read a lowercase psi as an uppercase Psi in the flux expression. The isolated GPU service also processed individual selections around equations 2, 6 and 12 in 1.09 s, 0.77 s and 0.75 s. The first two placed the number outside the formula. Existing numbers are retained during correction. These are single observations, with cache hits excluded.

两档均保留了编号，也均出现了磁链符号大小写误差。请对照原图，尤其检查矩阵负号、共轭和标号。局部输入只包含选区像素，单页单图，不携带源 PDF 的其他页面、元数据或嵌入附件。测试覆盖坐标边界、缓存、异常和临时文件清理。

The end-to-end check identified two integration problems. The layout kept running headers that were absent from the Markdown. The PDF pane also lacked the symbol font registered in the embedded PDF viewer. The page mapper now skips omitted headers and page numbers while retaining strict checks for ambiguous content. PDF.js draws glyph paths. The test compares the host and workspace pixels and checks the minus sign inside the Clarke matrix.

在隔离 Zotero 10.0.12 中选中式 (6)，实际 GPU 框选识别用时 0.77 秒。若识别器把原编号单列为第二个公式块，只在该块与原编号匹配时合并。校正、确认、重开和撤销均保留相邻内容与原文位置。修复后原页希腊字母、根号和负号可读。以上验证限于合成样本。

The **Word** action provides MathML, MathML Presentation and a Unicode text fallback. The installed Office 16 conversion stylesheet produced nonempty Office Math objects from 27 synthetic inputs. The tests intercepted clipboard writes and did not run interactive Word. Other Office versions, complex macros and final paste layout require verification.

**Word** 按钮提供 MathML，在纯文本应用中可能看到 XML。27 个样本已用本机 Office 16 转换样式表离线验证。未启动交互式 Word 或改动系统剪贴板。没有启用未经对照验证的新模型。
