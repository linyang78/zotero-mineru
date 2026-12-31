function uiLanguage() {
  const preference = setting('language');
  if (preference === 'en' || preference === 'zh-CN') return preference;
  const locale = Zotero.locale || Services.locale.appLocaleAsBCP47;
  return /^zh\b/i.test(locale) ? 'zh-CN' : 'en';
}

function tr(zh, en) {
  return uiLanguage() === 'zh-CN' ? zh : en;
}

// Only localize declared labels, never document names, CLI profiles or notebook titles.
function localize(root) {
  root.lang = uiLanguage();
  for (const el of root.querySelectorAll('[data-en]')) {
    el.dataset.zh ??= el.textContent;
    el.textContent = tr(el.dataset.zh, el.dataset.en);
  }
  for (const el of root.querySelectorAll('[data-en-placeholder]')) {
    el.dataset.zhPlaceholder ??= el.placeholder;
    el.placeholder = tr(el.dataset.zhPlaceholder, el.dataset.enPlaceholder);
  }
  for (const el of root.querySelectorAll('[data-en-label]')) {
    el.dataset.zhLabel ??= el.getAttribute('aria-label');
    el.setAttribute('aria-label', tr(el.dataset.zhLabel, el.dataset.enLabel));
  }
}

// Keep earlier wire messages distinct from the new external-compute capability.
const legacySchedulerMessages = {
  '检测到仿真显存占用，暂停调度': '旧版联动已暂停调度',
  '等待仿真显存稳定': '旧版联动正在等待显存稳定',
  '仿真让出': '旧版联动正在让出显存',
  '仿真优先时不保留预热模型。': '显存优先时不保留预热模型。',
  '仿真联动期间暂不支持校准。': '让出显存期间暂不支持校准。',
  '仿真优先，检测到外部显存需求增长': '显存优先，检测到外部显存需求增长'
};

// The local service returns Chinese status strings. Preserve unknown provider diagnostics.
const serviceEnglish = {
  '等待预热': 'Waiting for warm-up',
  '正在预热': 'Warming up',
  '检测到其他计算任务占用显存，暂停调度': 'Other compute workloads are using VRAM. Scheduling paused.',
  '等待其他计算任务的显存占用稳定': 'Waiting for VRAM use by other compute workloads to stabilize',
  '旧版联动已暂停调度': 'Legacy monitoring paused scheduling',
  '旧版联动正在等待显存稳定': 'Legacy monitoring is waiting for VRAM usage to stabilize',
  '旧版联动正在让出显存': 'Legacy monitoring is yielding VRAM',
  '预热需要本地 GPU 服务 2.2.0 或以上版本。': 'Warm-up requires GPU service 2.2.0 or later.',
  '请在本地队列空闲且未暂停时预热。': 'Warm up when the local queue is empty and not paused.',
  '显存优先时不保留预热模型。': 'VRAM first does not keep a warm model.',
  '让出显存期间暂不支持校准。': 'Calibration is unavailable while yielding VRAM.',
  '显存优先，检测到外部显存需求增长': 'VRAM first. External VRAM demand is increasing.',
  '显存正在释放，请等工作进程退出。': 'Releasing VRAM. Wait for workers to exit.',
  '空闲': 'Idle',
  '识别中': 'Parsing',
  '加载中': 'Loading',
  '公式区域仅支持单页本地 GPU 识别。': 'Select a region on one page for local GPU parsing.',
  '请选择有效的公式区域。': 'Select a valid equation region.',
  '公式区域过小，请扩大选区。': 'The region is too small. Select a larger area.',
  '此任务的记录损坏，已阻止重复提交。请先核对任务记录。': 'This job record is damaged. Check the job history before submitting again.',
  '请明确确认云端页码范围。': 'Confirm the cloud page range explicitly.',
  '无法读取选定页面。': 'Cannot read the selected pages.',
  '请选择本机 PDF 或 CAJ。': 'Choose a local PDF or CAJ.',
  '请选择有效的起止页码。': 'Choose a valid page range.',
  '页面尺寸异常，无法安全渲染。': 'Invalid page size. Rendering blocked.',
  '页面像素格式异常。': 'Unexpected page pixel format.',
  '选中页渲染后超过 200 MB，请缩小范围。': 'Rendered pages exceed 200 MB. Select fewer pages.',
  '源文件为空或超过 512 MiB。': 'The source is empty or larger than 512 MiB.',
  '源文件已变化，请重新确认页码。': 'The source changed. Review the page range again.',
  'CAJ 转换失败，请检查转换器和源文件。': 'CAJ conversion failed. Check the converter and the source file.',
  '页码超出原文范围。': 'Page number outside the document.',
  '截取页数不匹配。': 'Extracted page count mismatch.',
  '无法读取或截取选中页。': 'Could not extract the selected pages.',
  '解析方式或源文件摘要无效。': 'Invalid provider or document digest.',
  '官方云端每次最多选择 200 页。': 'Select at most 200 pages for MinerU Cloud.',
  '正在校准': 'Calibrating',
  '正在校准 GPU': 'Calibrating the GPU',
  '正在校准 GPU，请完成或取消校准后再操作。': 'Finish or cancel calibration first.',
  '请等待 GPU 校准结束。': 'Wait for GPU calibration to finish.',
  '请先完成任务并释放 GPU。': 'Finish pending work and release the GPU first.',
  '空闲显存不足，暂时无法校准。': 'Insufficient free VRAM for calibration.',
  '只能置顶等待中的任务。': 'Only queued tasks can be prioritized.',
  '只能取消未完成的本地任务。': 'Only unfinished local tasks can be canceled.',
  '已取消本地识别。': 'Local processing canceled.',
  '云端任务状态不明，已阻止重复上传，请在官网核对。': 'Cloud status unknown. Check the provider before resubmitting. Duplicate upload blocked.',
  '源文件已变化，请核对后作为新文件提交。': 'Source changed. Review and submit it as a new file.',
  '原文件不可用，请检查源文件。': 'Source file unavailable.',
  '无法确认上次上传是否完成，请在官网核对。': 'Upload unconfirmed. Check your MinerU account.',
  '此任务无法重试或重新识别。': 'This job cannot be retried or reprocessed.',
  '无法保存任务记录，请检查本机磁盘。': 'Cannot save job history. Check the disk.',
  '请重新核对云端任务和源文件。': 'Review the cloud job and source file again.',
  '轻量云端': 'Cloud only',
  '查询云端进度': 'Checking cloud progress',
  '轻量版不支持 GPU 调度。': 'GPU controls require the local edition.',
  '官方 API 请求超时，请先核对云端记录，避免重复提交。': 'Cloud request timed out. Check the remote task before retrying.',
  '正在取消': 'Canceling',
  '请先安装 CAJ 转换器。': 'Install the CAJ converter first.',
  '轻量版不支持本地识别，请安装本地版或明确选择官方云端。': 'Install the GPU service or select MinerU Cloud explicitly.',
  '已取消本地等待。已上传的云端任务可能继续计费，请在官网核对。': 'Stopped waiting locally. Check MinerU for uploaded jobs that may still be billed.',
  '休眠': 'Sleeping',
  '暂停': 'Paused',
  '释放中': 'Releasing VRAM',
  '等待资源': 'Waiting for GPU resources',
  '单实例': 'Single worker',
  '双实例': 'Two workers',
  '共享并发': 'Shared model',
  '普通': 'Text',
  '图文': 'Illustrated',
  '扫描': 'Scanned',
  '长文档': 'Long document',
  '公式密集': 'Formula-heavy',
  '队列已暂停': 'Queue paused',
  '调度异常，已暂停': 'Queue paused after a scheduling error',
  '正在加载模型': 'Loading model',
  '文档预处理': 'Preparing document',
  '复杂文档独占': 'Processing a complex document exclusively',
  '等待显存': 'Waiting for VRAM',
  '显存不足': 'Insufficient VRAM',
  '无法获取显存，等待恢复': 'Waiting for VRAM monitoring to recover',
  '显存紧张，优先其他程序': 'Low VRAM. Other applications take priority',
  '外部显存需求增长，释放空闲实例': 'Releasing idle workers for other applications',
  '等待 GPU 资源充足': 'Waiting for GPU resources',
  '等待显存持续稳定': 'Waiting for VRAM usage to stabilize',
  '外部显存需求增长，限制并发': 'Reducing concurrency for other applications',
  '等待云端提交': 'Waiting to submit to MinerU Cloud',
  '本地预检 PDF': 'Checking PDF locally',
  '申请官方上传地址': 'Requesting an upload URL',
  '上传 PDF 至 MinerU 官方云端': 'Uploading PDF to MinerU Cloud',
  '云端排队': 'Queued in MinerU Cloud',
  '云端解析中': 'Parsing in MinerU Cloud',
  '下载并校验云端结果': 'Downloading and checking cloud results',
  '任务不存在，服务重启后请重新提交。': 'Task not found. Resubmit after the service restarts.',
  '服务正在停止，暂不接受新任务。': 'Service is stopping. Try again after restarting it.',
  '同一文档已在另一模式处理中，请完成后直接复用。': 'This paper is already processing in another mode. Wait for it to finish.',
  '云端 VLM 不接受本地 Standard 档位。': 'The Standard tier is available for local parsing only.',
  '需要本机 PDF 或 CAJ 文件的绝对路径，大小不能超过 512 MiB。': 'Select a local PDF or CAJ file up to 512 MiB.',
  '文件为空或超过 512 MiB。': 'The file is empty or exceeds 512 MiB.',
  '文件为空。': 'The file is empty.',
  '文件超过 512 MiB。': 'The file exceeds 512 MiB.',
  '文件在读取期间发生变化，请重新提交。': 'The file changed while being read. Resubmit it.',
  'PDF 没有可识别的页面。': 'No PDF pages could be parsed.',
  '未识别到正文，请检查文档和页码。': 'No text was recognized. Check the document and page range.',
  '请在项目目录运行 install-caj.ps1 安装 CAJ 转换器。': 'Run install-caj.ps1 in the project folder to install the CAJ converter.',
  'CUDA 不可用，已停止。请检查 NVIDIA 驱动和 GPU 版 PyTorch。': 'CUDA is unavailable. Check the NVIDIA driver and GPU version of PyTorch.',
  '请关闭远端 VLM 和大模型辅助处理。': 'Disable remote VLM and LLM-assisted processing.',
  'GPU 工作进程意外退出': 'The GPU worker exited unexpectedly.',
  '提交到 GPU 失败': 'Could not submit the job to the GPU.',
  '识别失败': 'Parsing failed',
  '请先在 desktop.cmd 中设置 MinerU 官方 API Token。': 'Save your official API token in MinerU settings.',
  '未配置或无法读取官方 Token，请在 desktop.cmd 中设置。': 'The cloud token is missing or unreadable. Set it in MinerU settings.',
  '官方 Token 无效、已过期或没有权限，请重新配置。': 'The cloud token is invalid, expired or lacks permission. Update it in MinerU settings.',
  '官方 Token 无效': 'Invalid cloud token',
  '官方 Token 已过期': 'Cloud token expired',
  '今日云端解析额度已用完': 'Daily cloud quota exhausted',
  '云端队列已满': 'Cloud queue is full',
  '文件超过云端大小限制': 'The file exceeds the cloud size limit.',
  '文件超过云端页数限制': 'The file exceeds the cloud page limit.',
  '官方云端限 200 页、200 MB，请改用本地识别或拆分 PDF。': 'Cloud limits are 200 pages and 200 MB. Parse locally or split the PDF.',
  '官方 API 限流，请稍后重试。': 'MinerU Cloud rate limit reached. Try again later.',
  '官方 API 请求失败，请检查额度、令牌和文件。': 'Cloud request failed. Check the quota, token and file.',
  '官方存储地址无效。': 'Invalid cloud storage URL.',
  '拒绝非官方存储地址，请核对 MinerU API 文档。': 'Unrecognized storage URL. Check the MinerU API documentation.',
  '官方 API 未返回有效的 JSON。': 'MinerU Cloud returned invalid JSON.',
  '官方 API 响应格式异常。': 'Unexpected cloud response format.',
  '官方 API 缺少任务数据。': 'The cloud response lacks task data.',
  '官方 API 返回的批次或上传链接无效。': 'Invalid cloud batch or upload URL.',
  '云端 PDF 上传失败，请检查网络。': 'PDF upload failed. Check your connection.',
  '云端结果批次不匹配。': 'Cloud batch mismatch.',
  '云端结果与提交的文档不匹配。': 'Cloud document mismatch.',
  '官方结果缺少对应文档编号。': 'Missing document ID in the cloud response.',
  '官方云端解析失败或返回未知状态，请核对官方任务记录。': 'Cloud parsing failed or returned an unknown status. Check your cloud task history.',
  '等待云端超时，请先在官网核对任务，避免重复提交。': 'Cloud request timed out. Check the task history before submitting again.',
  '官方 API 网络请求失败，请先核对云端记录，避免重复提交。': 'Network error. Check the cloud task history before submitting again.',
  '云端处理失败，请核对文件、网络及官方任务记录。': 'Cloud parsing failed. Check the file, connection and cloud task history.',
  '云端结果下载失败。': 'Cloud download failed.',
  '云端结果包过大。': 'Cloud archive too large.',
  '云端压缩包展开后过大。': 'The unpacked cloud response exceeds the size limit.',
  '拒绝压缩包中的不安全路径或链接。': 'The archive contains an unsafe path or link.',
  '云端结果中未找到唯一的 Markdown。': 'Expected one Markdown file in the result archive.',
  '云端结果目录异常。': 'Unexpected cloud output directory.',
  '云端返回空白 Markdown。': 'The cloud response contained empty Markdown.',
  '无法校验或保存云端结果包。': 'Could not validate or save cloud results.'
};

function serviceText(text) {
  if (typeof text !== 'string') return text;
  if (Object.hasOwn(legacySchedulerMessages, text)) text = legacySchedulerMessages[text];
  if (uiLanguage() === 'zh-CN') return text;
  if (Object.hasOwn(serviceEnglish, text)) return serviceEnglish[text];
  return text.replace(/^官方 API 返回 HTTP (\d+)。$/, 'MinerU Cloud returned HTTP $1.')
    .replace(/^CAJ 转换失败或有字符缺失，请从原阅读器导出 PDF。/, 'CAJ conversion failed or lost characters. Export to PDF using the original reader. ')
    .replace(/^TurboMind CUDA 加载失败，请运行 setup.ps1。/, 'TurboMind failed to load. Run setup.ps1. ');
}
