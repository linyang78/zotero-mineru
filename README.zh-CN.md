# Zotero MinerU

[English](README.md) · **简体中文** · [下载 Zotero 插件](https://github.com/linyang78/zotero-mineru/releases/latest/download/zotero-mineru.xpi) · [上游项目及许可](REFERENCES.md)

Windows 论文识别服务，带 Zotero 10 插件、独立界面和 Agentero 接口。默认用 [MinerU](https://github.com/opendatalab/MinerU) 在本机以 Advanced 档识别 PDF 和 CAJ。也可逐批选择 MinerU 官方云端 VLM。插件另提供独立的 Google Gemini Notebook 上传操作。

## 2.6.1 更新与 3.0.0 撤回说明

3.0.0 已撤回。2.6.1 保留识别、复核、Gemini Notebook 和多格式导出，移除本地论文知识库和语义检索服务。已有本机索引文件保留，插件不再读取它们。

- **正在使用 2.6.0 或更早版本**，在 Zotero 插件管理器检查更新。1.8.0 起的正式插件支持从 GitHub 自动更新。
- **已安装 3.0.0**，Zotero 不会自动降级。下载 [2.6.1 插件](https://github.com/linyang78/zotero-mineru/releases/download/v2.6.1/zotero-mineru.xpi)，在 **工具 → 插件 → 齿轮 → 从文件安装插件** 选择该 XPI，确认覆盖安装。请保留现有配置和链接输出目录。
- **本机服务需单独更新**。托管安装请等服务空闲，选择原组件目录与原方案，依次点击 **更新 → 检测并预览 → 确认执行**，核对目标是 2.6.1。只有显式选择更新时允许将托管的 3.0.0 换回 2.6.1。源码安装请使用全新的 [2.6.1 源码目录](https://github.com/linyang78/zotero-mineru/archive/refs/tags/v2.6.1.zip)，保留原输出目录。

使用 2.6.1 服务时，可在任务中心开启 **为其他本地模型让出显存**。详见[任务中心与 GPU 策略](#任务中心与-gpu-策略)。

## 2.6 多格式导出

在个人文库中选中已识别的文献，右键选择 **MinerU 多格式导出**。选好格式，再选可信的本机目录。每份文献单独创建目录，重名时自动编号。原有 **导出 Markdown 和图片** 命令仍可使用。无需启动识别服务。

| 格式 | 交付文件与使用方式 |
| --- | --- |
| Word | 打开 `document.docx`。可编辑公式依赖本机 Office 16 的公式转换器。缺少转换器时可选 LaTeX。个别不能转换的公式保留源码并提示。 |
| LaTeX | 使用装有 ctex 和 Fandol 的 XeLaTeX，关闭 shell escape 编译 `paper.tex`。不支持的公式会转义显示，源码另存为 `unsupported-formulas.json`。 |
| 表格 | `tables.json` 保留单元格内容、单位、公式源码和 Zotero 链接。每表另有 UTF-8 CSV。可能触发电子表格公式的单元格会加单引号，请从 JSON 获取原值。 |
| Obsidian | 将整个目录放入可信仓库，打开 `Zotero.md` 跳转至原条目或 `paper.md`。 |
| Agentero | 将 `agentero.zip` 交给兼容的 MinerU 结果读取器。原页坐标依赖有效版面数据。导出不会修改知识库。 |

分享前请查看导出提示。文档包可能包含手改前的原始版面正文、本机来源键和配图。常见外部嵌入会从可渲染 Markdown 中移除，原稿另存为文本。仅打开可信资料。Word 与 LaTeX 需要可读取的本机配图，不复刻双栏分页。表格支持 Markdown 和简单 HTML 网格，合并单元格、复杂图形和手改内容请与原文核对。

## 2.5 笔记导回与提问

在个人文库中选择文献，右键打开 **MinerU 上传到 Gemini Notebook**，选定笔记本，再点 **笔记与提问**。打开预览不会上传文件。**填入分类名** 只填写新建名称。同名时请根据 ID 选择已有目标，或修改名称再创建。

- 先选导回目标，再点 **预览笔记**。选中一条，核对正文后确认 **导回为 Zotero 笔记**。远端变化可另存副本。本地已编辑、删除或已导入其他条目的笔记会阻止重复创建。请保留配置目录内的 `zotero-mineru-imported-notes.json`。新笔记可能随 Zotero 同步。
- **核对提问来源** 会匹配当前文件、本机上传记录和笔记本中已就绪的来源。勾选范围，手写问题或填入摘要、关键公式问题。核对目标、来源和问题后确认发送给 Google。问题通过 CLI 命令参数传递，请勿输入机密。回答需另行确认才写入文库。
- 引文只在可靠页界或 PDF 实际页中唯一匹配时标页码。缺少证据会标明，回答内容仍需自行核对。若远端正文变化但 ID、标题与状态均未变化，插件可能无法发现。

已使用 0.21.3 版 CLI 和模拟响应测试，未连接真实 Google 账号。账号、目标或来源有变化时，请重新打开并预览。

## 2.4 文库筛选与阅读器

打开 **工具 → MinerU 状态筛选**，选择选中条目、当前分类或个人文库，点 **本机扫描**。可筛选未识别、原件变化、关联失效、有复核疑点、重复内容和上传后有变化的附件，再勾选定位到文库。列表的列选择器可开启 **MinerU 识别、MinerU 复核、MinerU 同步记录**。数据缓存在本次会话，外部修改后请重新扫描。

同步列只核对本次会话最后验证账号的本机记录，不联网查询，不能据此判断远端状态。复核数表示疑点条数，不能代表识别准确率。

选中个人文库分类后，打开 **工具 → MinerU 分类规则**，可按分类设置本地精度和排队优先级。仅适用于直接所属分类。多分类时手动识别优先当前分类，再按分类键顺序选择适用规则。全局 GPU 策略不变。自动识别默认关闭。明确启用后仅处理新增、已落盘的 PDF 或 CAJ，跳过旧附件及移动分类的旧文献。自动生成的 Markdown 始终链接本机文件，不会调用云端或上传笔记本。

在 PDF 阅读器右侧条目面板展开 **MinerU Markdown**。页码可靠时跟页显示，否则提示并展示整篇。支持复制 Markdown、含本机图片的图文和单个公式。点击 **对照工作区** 继续编辑。

## 2.3 版本历史与批量备份

选中已识别文献，打开 **工具 → MinerU 版本历史** 或工作区内的历史入口。左右分别选择一个版本，核对正文差异、图片变化和页界。**恢复右侧版本** 会保留当前稿，并把恢复结果记为新版本。缺图或原件摘要不符时会阻止恢复。

新识别时保留初稿。旧附件从现有内容和匹配的旧撤销记录开始，不虚构初稿。打开历史时会记录外部编辑。历史跟随 Markdown 附件键，不随目录迁移丢失。Zotero 配置目录中的 `zotero-mineru-history` 含正文和引用的本地图片，请妥善保管。

多选后在 **备份与导入** 中选择私密目录，预览并确认。导入先校验来源摘要和原 Markdown 附件键，仅合并历史，不替换正文。需要恢复时再单独选择目标版本。摘要可检测损坏，不能证明来源可信。清理仅限已验证的未完成备份。

服务 2.3.0 起，在任务中心重新识别会先生成独立候选。完成后选择对应文档，点 **对比候选**，核对当前稿、候选和可用的初稿。放弃预览会保留现有编辑。旧服务仍会备份并替换缓存目录，建议先更新服务。

## 2.1 公式校对

在 PDF 与 Markdown 对照工作区，点击公式旁的定位按钮，再点 **校对公式**。左侧对照原页，右侧查看原始公式和 LaTeX。可以使用定位框，也可点 **在原页框选** 后拖框选中一条公式。**本地识别选区** 需要 2.1.0 及以上的本地 GPU 服务。只处理选中区域，不向云端上传，也不会自动改为整页识别。

候选可手工修改。保存前先对比，重点核对正负号、上下标、共轭、矢量标记、希腊字母和单位变化。确认保存只替换所选公式，保留原编号和相邻正文，可撤销上一次保存。页界不明或公式跨页时请使用页面复核。

**TeX** 复制 LaTeX 源码。**Word** 将已排版公式复制为 MathML，在兼容的 Word 版本中粘贴后请检查格式。粘贴到纯文本编辑器会看到 XML。详见[公式基准与验证边界](docs/validation-2.1.md)。

## 对照工作区

选中一份已识别的条目、PDF 或 Markdown，右键点 **MinerU PDF 与 Markdown 对照…**，也可从 **工具** 打开。查看、编辑和导出已有结果无需启动识别服务。

| 操作 | 用法 |
| --- | --- |
| 逐页对照 | 左侧原 PDF，右侧 Markdown。用 **PgUp / PgDn** 或输入页码同步翻页。**Ctrl +** 和 **Ctrl -** 缩放，**Ctrl 0** 恢复适合宽度。 |
| 核对公式 | 点公式旁的定位按钮高亮原文。没有可靠坐标时会提示。**TeX** 复制 LaTeX，不支持的公式保留原文。 |
| 修改与恢复 | 选 **编辑** 或按 **Ctrl E**。修改后先对比，再确认保存。**Ctrl S** 先展示差异，再按一次提示保存。可撤销一次。 |
| 重识别与导出 | **质量复核** 打开同一篇文档的疑点和局部识别。**导出** 复制已保存的 Markdown 和图片。上传笔记本单独确认。 |

工作区不会执行文档里的脚本或加载远程图片。仅显示 `images/` 下每张不超过 32 MiB 的 PNG、WebP、JPEG、GIF、BMP。旧缓存缺少页界时可编辑整篇，不猜测定位。原文变更或页数冲突时禁止覆盖。CAJ 原件仍需用原阅读器查看。详见 [2.0 验证范围](docs/validation-2.0.md)。

## 2.0.1 兼容性检查与排错

在 **设置 → MinerU** 点击 **检查服务**。页面按当前服务版本列出能用的功能和缺少的接口。例如，1.8.0 可以识别文档。闲置退出需要 1.10.0，任务中心需要 1.12.0，按页识别需要 1.15.0。源码部署的服务需单独更新。

展开 **最近一次服务检查的脱敏诊断**，先查看内容，再点 **复制脱敏诊断**。摘要仅包含版本号、功能、调度状态和队列计数。不会复制文件名、路径、账号、令牌或原始错误，也不会自动发送。

回退记录不完整时，安装器保留当前登记。遇到文件占用，请关闭其他安装操作再重试。原 Python 启动器损坏时，可选 **修复** 或回退到可用版本。两项操作均核对服务归属和空闲状态。中途中止可能在磁盘上留下未激活的候选副本。

单条任务记录损坏时，服务保留原记录并继续恢复正常任务。对应的完整缓存仍能读取，没有完整缓存时会阻止重复提交。请先核对原任务和云端状态。SQLite 文件整体损坏需要另行恢复。

Markdown 保存失败后，重新打开文档检查上一次成功的保存及撤销记录。恢复完成前请保留本机配置目录里的 `mineru-undo-*.json.pending` 文件。

## 首次使用与设置

在 Windows x64 上用 **工具 → 插件 → 齿轮 → 从文件安装插件** 安装[最新版 XPI](https://github.com/linyang78/zotero-mineru/releases/latest/download/zotero-mineru.xpi)。从 1.9.0 起可直接在 Zotero 中部署，也可以[从源码部署](#从源码部署)。

在 Zotero 中打开 **编辑 → 设置 → MinerU**，也可以点击 **工具 → MinerU 与 Gemini Notebook 设置…** 直接进入同一页。

**没有 NVIDIA 显卡**，可从 1.11.0 起选择轻量云端版，约需 1 GiB。它仅安装本机辅助服务，不需要 Torch、CUDA 或模型。CAJ 转换器和 Gemini Notebook CLI 可另选。保存自己的官方 Token 后，明确选择右键的官方云端识别并确认清单。本地任务和 Agentero 不会转为云端。日后可在同一目录增装本地版，原有结果和链接保留。

1. 在 **Windows 组件管理** 选择长期保留的本机目录。NVIDIA 显卡用户可选本地版（含 CAJ）或完整版（另含 Gemini Notebook CLI）。只上传已有 Markdown 或 PDF 可单装 CLI，无需显卡。本地版预计需 20 GiB，CLI 约 1 GiB，另请为下载、结果和旧版留出空间。
2. 点 **检测并预览**，查看版本、来源、目标和已有程序。检测不下载。点 **确认执行** 后，插件按内置 SHA-256 校验对应版本的 Windows 安装包，再运行 PowerShell 安装器。无需预装 Git、Python 或 uv。
3. 模型默认从 Hugging Face 直连下载，可手动选择 ModelScope 重试。取消可能要等当前下载步骤结束。重新执行计划会复用校验通过的文件，未完成的模型可续传。
4. 新部署后点 **启动托管服务**，再点 **检查服务**。CLI 需要自行点击 **登录 Google 账号**。Agentero 可单独选择，需先退出应用。切换前会备份，恢复时会一并还原备份中的其他偏好。

托管组件可验证、修复和更新。**卸载（保留文件）** 仅停用所选组件，保留程序、模型、结果与凭据。**回退该目录上次变更** 会同时恢复服务和 CLI 的上一次登记。外部安装仍用原工具管理。插件自动更新不会触发组件操作。

从 1.8.0 起，在页面顶部的 **语言** 中选择跟随 Zotero、简体中文或 English。独立桌面窗口可在右上角单独切换语言。扩展内部 ID 保持不变，直接安装新版可保留旧配置和已有附件。

| 设置区域 | 可用操作 |
| --- | --- |
| MinerU 本地识别 | 检查服务、切换默认精度、调整空闲卸载秒数与预留显存。精度选择自动保存，调度参数点「应用调度」生效。 |
| MinerU 官方云端 | 申请或更新官方 API Token。点「保存 Token」后由本机服务使用 Windows DPAPI 加密。仅云端识别需要此项。 |
| Gemini Notebook | 自动查找或选择 nlm.exe、填写可选配置名、选择默认上传格式。可点「登录 Google 账号」后在浏览器中自行登录，再点「测试连接」查看可用笔记本数量。 |

找不到入口时，先检查插件管理器中的 Zotero MinerU 版本。服务未启动时，可在项目目录双击 `start.cmd`。新安装的 CLI 若尚未出现在 Zotero 的 PATH 中，可用「选择程序…」手动指定。

## 日常使用

1. 从 1.10.0 起，Zotero 启动只检查托管服务，首次识别按需启动，首个本地任务才加载模型。源码安装仍可双击 [start.cmd](start.cmd)。[status.cmd](status.cmd) 只读检查[服务状态](http://127.0.0.1:18765/health)。若端口占用或目录不符，请先核对正在运行的服务。本项目不注册开机自启。
2. 在 Zotero 的**个人文库**里选中论文或本地 PDF、CAJ 附件，可以多选或按 Ctrl+A。右键选择 **MinerU 识别 PDF / CAJ（本地，跳过已有）**，或 **MinerU 官方云端识别 PDF / CAJ…**。如果菜单被折叠，在插件子菜单里找。
3. 在原条目下打开 **MinerU Markdown [附件键]**。需要移走或分享时，右键选择 **MinerU 导出 Markdown 和图片…**。导出不要求服务在线。每篇生成独立目录，重名自动避让。
4. 独立处理可双击 [desktop.cmd](desktop.cmd)，添加文件或文件夹，选择精度后开始。处理文件夹时包含子目录。服务不在线时，客户端会尝试启动它。完成后双击列表行打开结果目录。
5. 默认空闲 5 分钟自动卸载 GPU 模型，服务仍在线。加载其他模型前可在桌面点 **立即让出 GPU**，确认释放后再加载模型。点 **继续识别** 恢复被暂停的本地任务。双击 [stop.cmd](stop.cmd) 关闭整个空闲服务。运行中的云端任务也会阻止关闭。[调度说明](docs/desktop.md)

**不要直接清理 outputs。** Zotero 保存的是本地链接附件，文件内容不会随 Zotero 同步。移动本项目或在其他电脑使用前，先导出 Markdown 和图片。已识别的同一附件如果手工替换了 PDF 内容，需要移除旧 Markdown 链接后再识别。详情见 [插件说明](zotero/README.md)。

### Markdown 存储与修复

打开 **工具 → MinerU Markdown 存储**。新附件默认链接服务输出，也可以复制到长期保留的自定义目录，或存入 Zotero 个人文库。内部附件会按 Zotero 的文件同步设置参与上传。相对图片只在本机验证过，未验证跨设备同步。需要文件仅留本机时，请选择链接模式并使用本机目录。

已有附件请先选择范围和操作，再点 **扫描并预览**。核对占用、原文变化、失效链接和手工修改，仅确认需要处理的行。迁移先复制并校验 Markdown、图片与已有版面数据，再切换同一个附件的关联，保留原件。服务缓存与迁移后的副本可能分别发生变化。

**修复失效链接** 只接受摘要匹配的副本。**恢复上次关联** 需要两处副本均未再修改。清理只处理已核实的迁移临时文件。请保留配置目录中记录路径和摘要的私有 `zotero-mineru-storage.json`。旧附件没有初始记录时，请人工核对。

### 质量检查与局部识别

选中一份已识别的文档，打开 **工具 → MinerU 质量检查与局部识别**。按页查看公式括号、空公式、疑似缺号、图片、表格、空白或缺页、重复与跨栏错序提示。请对照原件复核，提示不能代表识别正确率。无法确认页界或原件已变时禁止局部写回。

服务 1.15.0 及以上支持单页或连续范围。明确选择本地或云端。本地提取所选 PDF 页。云端仅上传所选页渲染成的新 PDF，不含原 PDF 的文字层、批注、表单或嵌入文件。先确认范围、权限和额度。CAJ 先在本机转换。

保存前先看差异。单页可校对候选文字，多页候选只读。请保留选区内需要的人工修改，未选页维持原文。文件冲突会阻止覆盖。撤销只恢复当前配置下的上一次保存。请妥善保管含原文的私有 `mineru-undo-*.json` 和 Markdown 同目录的 `mineru_pages.json` 页界记录。修改后可再次导出。

### 任务中心与 GPU 策略

从本地 GPU 服务 2.2.0 起，可以在 **工具 → MinerU 任务中心** 或独立客户端调度设置中操作。设置对连接到该服务的客户端生效。

- **预热 GPU** 需要本地队列空闲且未暂停，使用临时生成的一页合成文档提前加载模型，不会上传文件。预热需要显存和时间。立即让出会取消预热并暂停本地队列，之后需手动继续。
- **自适应保温** 根据任务间隔和显存余量缩短空闲卸载时间，不延长用户设定的上限。显存优先仍会在空闲时立即卸载。
- **为其他本地模型让出显存** 需要 2.6.1 本机服务。监测首张 NVIDIA 显卡上其他计算进程的专用显存，排除当前服务及工作进程。合计占用达到 1,024 MiB，或达到 256 MiB 且显存压力上升时，暂停派发新任务。持续 2 秒后释放 MinerU 自身的工作进程，未完成文档重新排队。稳定 30 秒后再恢复，手动暂停始终保留。

新安装默认关闭两项开关，已有监测偏好会沿用。其他计算进程也可能包含非模型任务。同时持有图形上下文的模型可能漏计。读数不可用时仍保留整卡余量保护。加载大型本地模型前建议主动释放并核实显存。任务中心区分排队、估时、实际每页耗时和本次服务的显存采样峰值。详见 [性能实测](docs/validation-2.2.md)。

服务和插件升到 1.12.0 后，打开 **工具 → MinerU 任务中心**。可扫描选中条目下未关联 Markdown 的文件，查看活动任务和最近 200 条结果，置顶、取消、重试、重新识别。若重试后原条目没有附件，再执行原识别命令即可关联缓存。

支持智能均衡、极速识别、低占用和显存优先。极速仍受实测与显存余量约束。低占用使用单路并缩短空闲时间。显存优先增加显存预留并尽快卸载空闲模型。可在任务中心自愿校准，先等任务结束并释放显存，至少留出 16 GiB。只用合成样本，按速度、显存与输出一致性启用通过的并发方式。更换显卡、驱动或运行环境后请重新校准。

### 官方云端

1. 在 [MinerU 官网](https://mineru.net/apiManage/docs) 的 API 管理页面申请精准解析 Token。在 Zotero 的 **编辑 → 设置 → MinerU → MinerU 官方云端** 输入，或在 [desktop.cmd](desktop.cmd) 点 **云端 Token**。密钥由当前 Windows 账户使用 DPAPI 加密保存在用户主目录 `.mineru-local/cloud.dpapi`。保存后无需重启。不要把密钥发到聊天中或放进 Git。
2. 从 Zotero 的官方云端菜单或桌面端的 **官方云端 · VLM** 发起。先核对文件和上传权限。只有确认云端操作后，未命中缓存的文件才会发送至 MinerU，可能消耗额度。CAJ 在本机转为 PDF 后发送。官网限每个文件 200 MB、200 页。不得外传的文档请用本地。
3. 本地 Advanced 和官方 VLM 共用一份结果、图片和 Zotero 链接。已有结果时切换模式会直接复用，保留人工修改。两种模式都不自动向另一端重试。原有本地 Standard 对比档的独立缓存保留。Agentero 和 Gemini Notebook 补识别默认只请求本地，可直接使用同一份已有结果。

云端同样经过本机服务，使用独立的两路网络队列，不需要加载 GPU。暂停队列和让出 GPU 仅控制本地推理，不能撤回已发出的请求。详情见 [官方云端说明](docs/cloud.md)。

可用 **工具 → 停止 MinerU 云端批次** 停止后续上传，并请求取消本机等待。已发送的文档仍可能在云端处理和计费，重试前请先查官网任务。

### 更新与只读检查

**托管服务更新**。先等到批次结束，关闭独立客户端。1.9.0 旧版需用原目录的 `stop.cmd` 手动停止空闲服务。在组件管理选择原安装目录和组件，选「更新」并预览确认。安装器在单独端口验证候选服务，保留调度配置、原结果和旧程序。服务繁忙、身份无法确认或验证失败时不切换。空闲后可重试或回退。下次识别会启动所选版本。

**闲置退出**。在插件设置或独立客户端调度设置中填 0（默认常驻），或填 300 至 86400 秒。仅在没有活动客户端、准备中、排队中或运行中的本地与云端任务时退出。该设置与显存卸载相互独立。

发布页的插件包为 [zotero-mineru.xpi](https://github.com/linyang78/zotero-mineru/releases/latest/download/zotero-mineru.xpi)。在 Zotero 插件管理器中选择该文件即可更新。从源码构建时使用 `python zotero/build.py` 新生成的 `dist/zotero-mineru.xpi`。1.7.0 及更早版本没有 GitHub 更新地址，需要手动安装这一次。

从 1.8.0 开始，插件使用 Zotero 原生更新机制，读取 [GitHub 版本清单](https://raw.githubusercontent.com/linyang78/zotero-mineru/main/updates.json)，从对应的 GitHub Release 下载 XPI 并核验 SHA-256。请在 **工具 → 插件 → 齿轮** 打开「自动更新插件」，也可点击「检查更新」。自动更新只替换 Zotero 插件，不修改后台服务、GPU 设置、模型和 Gemini Notebook CLI。见 [GPU 调度实测](docs/scheduler-1.5.md)。

新版状态窗口显示准备中的提交数、排队数、正在识别的任务数、启动时间和服务代码指纹。准备中的请求可能是同一文档，不能把这三个数相加当作论文总数。队列位置从 1 开始，正在识别的文档单独计数。Zotero 和独立客户端均显示排队位置。

更新服务代码后，若显示版本不同，先等各客户端批次结束，再运行 `stop.cmd`。确认服务已退出后运行 `start.cmd`，用 `status.cmd` 检查代码是否一致。旧版服务无法报告队列时，状态工具会明确提示无法确认。不要据此判定空闲。服务指纹只覆盖服务源码，不核对依赖、模型、客户端或正式安装的插件。

### 命令行

在项目根目录用 PowerShell 运行，可以混合传入多个文件或目录。

```powershell
.\.venv\Scripts\python.exe client.py 'D:\papers\paper.pdf' 'D:\papers\专题'
.\.venv\Scripts\python.exe client.py --tier standard 'D:\papers\sample.caj'
.\.venv\Scripts\python.exe client.py --set-cloud-token
.\.venv\Scripts\python.exe client.py --provider cloud 'D:\papers\paper.pdf'
```

## Agentero

桌面端的正文和版面解析都能使用同一个服务。同内容 PDF 在 Advanced 档只需识别一次。Agentero 使用本机令牌和专用地址 `http://127.0.0.1:18765/agentero`。切换配置后重开 Agentero，选择**从 Zotero 迁移**并勾选复制 PDF。普通的**与 Zotero 同步**只更新现有文献相关资料，不会重写已有正文。

[配置、还原和验证步骤](agentero/README.md)说明了如何切换解析器、关闭云端解析故障转移、处理缺失正文和恢复配置。请避免直接执行全库清除，尤其是手动改过 PAPER.md 时。

## Gemini Notebook

这个功能由 **jacob-bd** 维护的 [Gemini Notebook CLI & MCP Server](https://github.com/jacob-bd/gemini-notebook-mcp-cli) 提供。插件通过 `nlm` 调用登录、笔记本列表和添加来源命令。CLI 由社区维护，项目测试版本为 [v0.21.3](https://github.com/jacob-bd/gemini-notebook-mcp-cli/tree/v0.21.3)。已有安装和登录配置可以直接使用。若未安装且已具备 Git 与 uv，可在 PowerShell 运行以下命令。

```powershell
uv tool install git+https://github.com/jacob-bd/gemini-notebook-mcp-cli.git@v0.21.3
nlm login
nlm notebook list --json
```

在 Zotero 选择一篇或多篇论文，右键点 **MinerU 上传到 Gemini Notebook…**。搜索、打开或新建笔记本。**绑定当前分类** 只为当前分类和账号记住目标，不会自动发送文件。选择 Markdown 或原始 PDF，核对新增、变化、重复和无法确认的来源后点击 **上传**。变化内容另增来源，保留远端旧版。同一账号、目标和格式下，跨分类的相同内容只传一次。

插件核对当前 CLI 配置和账号，将账号邮箱摘要、文件摘要、分类绑定和来源 ID 保存在 Zotero 配置目录的私有 `zotero-mineru-sync.json` 中。旧版或其他配置的上传没有对应记录。CLI 无法验证同一 ID 和标题下的远端正文是否被改过。来源缺失、改名、处理中或上传超时，请先打开笔记本核对，无法确认的项会阻止重传。明确失败时可点 **重试此项**。停止后续上传不会撤回已提交文件。

插件直接调用本机已登录的 `nlm`，读取列表和上传已有文件无需启动 MinerU 服务。选择 Markdown 时，标为「先识别再上传」的文件会先在本机识别并关联附件，需要服务在线。详见[选择笔记本和批量上传](zotero/README.md#gemini-notebook)。

[Google 官方支持列表](https://support.google.com/notebooklm/answer/16215270)包含 PDF 和 Markdown。普通阅读和问答建议直接用原始 PDF，原图与版面保留在同一文件。需要复用 LaTeX、纠正符号、精简内容，或者原 PDF 提取效果不好时，再用校对后的 Markdown。单独上传 Markdown 不会带上本地 images 文件夹，两个版本同时导入也可能产生重复来源。

也可直接使用 CLI。第二行会将文件发送到 Google，仅在有权上传且确定目标时使用。普通识别和导出不会触发上传。

```powershell
nlm notebook list
nlm source add '<笔记本 ID>' --file 'D:\导出\论文\论文.md' --wait
```

## 本机实测

Windows 11、Core Ultra 9 285K、128 GB 内存、RTX 5090 32 GB。GPU 日志确认 Torch 使用 CUDA，VLM 使用 LMDeploy TurboMind。以下是同一服务内的单次热启动实测，计时含解析和结果落盘，排队、传输和缓存命中不计入。

| 样本 | Advanced | Standard | 观察 |
| --- | ---: | ---: | --- |
| 12 页英文论文 | 13.66 秒 | 8.45 秒 | 两档都保留了 1–24 号公式 |
| 15 页双栏公式密集论文 | 24.08 秒 | 33.47 秒 | Advanced 保留 1–43 号。Standard 重复了 39 号，41 号出现大量重复间距指令 |

默认选 Advanced。另两篇 9 页、12 页论文分别为服务重启后的首次解析，耗时 42.88 秒、56.72 秒。不同文档的表格、图中文字和公式复杂度差别很大，不能用单一页速推算整库。测试覆盖 4 篇完整论文共 48 页，另抽取中文学位论文第 28–30 页并测试一份合成 CAJ。1.8.0 的真实 CAJ、官方 API 和调度检查详见[验证记录](docs/validation-1.8.md)，HN、C8 等格式能力详见 [CAJ 说明](docs/caj.md)。

- 对照了 15 页样本第 4 页的矩阵、分式、角度符号和横线。矩阵的主对角项和相位正负号正确，正文中有一个下标被写成普通字母。公式编号齐全不代表符号全对，科研引用请对照原文。
- 两轮 Advanced 的公式分块数为 94、88，差异集中在第 7 页。两次编号均完整。Agentero 隔离库均验证了坐标和 ZIP 资源，未对真实库执行清除或迁移。
- Zotero 10.0.11 临时文库通过右键菜单、实际 GPU 识别、重复跳过和两次图文导出。测试指定了导出目录，未自动操作系统目录选择框。
- 首次 TurboMind 调优时，可能出现 8320 token 预热请求超长的日志。它来自引擎自身的探测。实测文档任务完成，后续按显卡和引擎版本复用调优文件，重启复测未再出现。若实际任务失败，请检查服务窗口中的错误。

## 从源码部署

需要 Windows x64、兼容 CUDA 13 的 NVIDIA 驱动、[uv](https://docs.astral.sh/uv/) 和足够的磁盘空间。先下载并解压 [源码](https://github.com/linyang78/zotero-mineru/archive/refs/heads/main.zip)，或用 Git 克隆仓库。在项目目录执行以下命令。已有部署无需每次重装。

```powershell
.\setup.ps1
.\start.cmd
```

- 脚本创建 Python 3.12 独立环境，安装 MinerU 4.5.6、PyTorch 2.12.1+cu130 和 LMDeploy 0.18.0。TurboMind 的 Windows 二进制还需要 CUDA 12 运行库，已在项目环境内单独加载。不会切换系统 CUDA。
- 模型下载进程直连 Hugging Face 的 [VLM 原始权重](https://huggingface.co/opendatalab/MinerU2.5-Pro-2605-1.2B) 和 [Torch 小模型](https://huggingface.co/opendatalab/MinerU-4.5_models_torch)，校验各文件摘要后调用官方校验。Standard 和 Advanced 共用权重。中断后可运行 `.\.venv\Scripts\python.exe download.py` 补齐。参见[上游档位说明](https://opendatalab.github.io/MinerU/zh/usage/tiers/)。
- 在 Zotero 的 **工具 → 插件 → 齿轮 → 从文件安装插件** 中选 `dist/zotero-mineru.xpi`。如只需打包，运行 `python zotero/build.py`。
- 服务只绑定 127.0.0.1。除健康检查外需要用户主目录下的 `.mineru-local/token`。不要上传令牌、Agentero 配置备份、.work、.local、模型及识别结果。使用的上游依赖与模型各自遵循原许可。

## 存储和检查

本机路径接口接受不超过 512 MiB 的绝对路径 PDF 或 CAJ，云端另有上述限制。GPU 队列根据实测和资源选择并发度。结果按档位、类型和内容摘要存入 `outputs/`。每份含 paper.md 和相应图片。本地版面为 middle_json.json、structured_content.json，官方结果保留所返回的 layout.json 和 content_list.json。缓存命中时无需创建新的识别快照。首次识别大于 8 MiB 的文档会再读一遍，写入快照时核对内容。

请保留输出目录旁的私有数据库 `.outputs-jobs.sqlite3`，其中含源文件路径、摘要和任务状态。未完成的 Agentero 请求可能在 `outputs/.queued` 中保留输入副本。服务重启后核对源文件摘要再恢复本地任务。云端只按已记录的编号查询，状态不明时请先到官网核对，勿删除记录强行重传。

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests
.\.venv\Scripts\python.exe -m unittest agentero.test_bridge
.\.venv\Scripts\python.exe zotero/test.py
.\.venv\Scripts\python.exe zotero/test.py 'D:\papers\example.pdf'
.\.venv\Scripts\python.exe -m agentero.test_local 'D:\papers\example.pdf'
```

最后两步需要运行中的服务，Agentero 测试还需要其 CLI 和含公式、图片的 Advanced 缓存。使用临时文库，原始 PDF 只读。只提交 Git 跟踪的源码与文档，避免把工作区整体打包公开。


## 1.8.0 调度回归

已修复大任务退出后历史峰值阻碍冷启动、显存压力下未优先回收空闲主实例，以及共享并发转双实例时误派第三篇任务的问题。20 轮受控压力测试共提交 10,240 次请求，600 项检查通过。另用真实 RTX 5090 跑了两轮各 22 页的合成批次，资源较紧时保持单文档，余量充足时开启共享并发。详细条件和验证范围见 [1.8.0 测试报告](docs/validation-1.8.md)。

## 项目引用

感谢 [MinerU](https://github.com/opendatalab/MinerU)、[Zotero](https://github.com/zotero/zotero)、[Gemini Notebook CLI & MCP Server](https://github.com/jacob-bd/gemini-notebook-mcp-cli)、[LMDeploy](https://github.com/InternLM/lmdeploy)、[PyTorch](https://github.com/pytorch/pytorch)、[caj2pdf-rust](https://github.com/rwv/caj2pdf-rust) 和 [Agentero](https://github.com/poco-ai/Agentero)。各组件的用途、测试版本及许可请见[引用与致谢](REFERENCES.md)。本项目为独立开发的集成工具。
