// Runs inside the disposable Zotero profile. No CLI, browser or MinerU request leaves this test.
async function qaNotebook(window, root, check) {
  const saved = { nlm, credentials, request, launch: Zotero.launchURL };
  const id = 'abcdef12-1234-4123-8123-000000000001';
  const other = id.slice(0, -1) + '2';
  const title = '合成 <b>Alpha</b> 论文';
  const books = [id, other].map(id => ({ id, title, source_count: 7 }));
  const calls = [], links = [];
  let list, respond, pending, error;
  const el = name => window.document.getElementById('nb-' + name);
  const change = (name, value) => {
    el(name).value = value;
    el(name).dispatchEvent(new window.Event(name === 'search' ? 'input' : 'change'));
  };
  async function until(fn) {
    for (let i = 0; i < 250; i++) {
      if (fn()) return;
      await Zotero.Promise.delay(20);
    }
    throw new Error('Notebook dialog timed out');
  }
  async function close() {
    notebookDialog?.close();
    await pending;
  }
  async function open(items, result = books) {
    await close();
    calls.length = 0;
    error = null;
    list = result;
    respond = () => ({ source_id: 'ok' });
    pending = showNotebook(window, items).catch(e => { error = e; });
    await until(() => error || el('status') && !/正在获取|Loading notebooks/.test(el('status').textContent));
  }
  const send = async () => {
    el('upload').click();
    await until(() => ['关闭', 'Close'].includes(el('cancel')?.textContent));
  };
  async function linkedFile(name) {
    const file = PathUtils.join(root, name);
    await IOUtils.writeUTF8(file, '%PDF-1.4\n% synthetic sample\n%%EOF');
    return Zotero.Attachments.linkFromFile({ file, contentType: 'application/pdf' });
  }
  try {
    credentials = request = async () => { throw new Error('Unexpected local API request'); };
    nlm = async args => {
      if (args[0] === 'notebook' && args[1] === 'list') return list;
      if (args[0] !== 'source' || args[1] !== 'add') throw new Error('Unexpected CLI operation');
      calls.push(args);
      return respond();
    };
    const launch = url => links.push(url);
    Zotero.launchURL = launch;
    if (Zotero.launchURL !== launch) throw new Error('URL interception failed');
    const a = await linkedFile('甲 & 乙.PDF'), b = await linkedFile('第二篇.pdf');
    const same = await Zotero.Attachments.linkFromFile({ file: a.getFilePath(), contentType: 'application/pdf' });
    await open([a], []);
    check(el('status').textContent.includes('尚无') && el('upload').disabled, 'N01', '空笔记本列表明确提示，禁止上传');
    await open([a], [{ id: 'bad', title: 'broken' }]);
    check(error && !notebookDialog && !calls.length, 'N02', '拒绝非法目标 ID，释放对话框');
    await open([a], [{ id: [id], title }]);
    check(error && !notebookDialog && !calls.length, 'N03', '拒绝数组冒充 UUID');
    await open([a, same, b]);
    const labels = [...el('list').options].map(o => o.textContent);
    check(labels.length === 2 && labels.every(t => t.includes(title) && t.includes('7 个来源')) &&
      !el('list').querySelector('b'), 'N04', '标题中的标记显示为纯文本，来源数正确');
    check(labels[0] !== labels[1], 'N05', '同名且 ID 前八位相同仍能区分');
    change('list', id);
    change('search', 'no match');
    check(!el('list').value && !el('list').options.length && el('upload').disabled, 'N06', '过滤到空结果清除已选目标并禁用上传');
    change('search', '  ALPHA ');
    check(!el('list').value && el('list').options.length === 2, 'N07', '忽略大小写和首尾空格，不自动选中');
    change('list', other);
    change('format', 'pdf');
    const inputs = el('files').querySelectorAll('input');
    check(inputs.length === 2 && el('upload').textContent.includes('2'), 'N08', '三个附件同路径合并为两份 PDF');
    inputs[1].click();
    await send();
    check(calls.length === 1 && calls[0][2] === other && calls[0][4] === a.getFilePath() &&
      calls[0][6] === a.attachmentFilename && calls[0].includes('--wait'), 'N09', '精确传递所选 UUID、原文件路径、特殊字符名称及等待参数');
    el('upload').click();
    check(links.length === 1 && links[0] === 'https://notebook.google.com/notebook/' + other && calls.length === 1,
      'N10', '打开笔记本指向原目标且不重复提交，实际浏览器已拦截');

    await open([a, b]);
    change('list', id);
    change('format', 'pdf');
    let release;
    respond = () => new Promise(resolve => { release = resolve; });
    el('upload').click();
    await until(() => release);
    check(el('upload').disabled && el('list').disabled && el('format').disabled && el('all').disabled,
      'N11', '提交中锁定目标、格式、勾选和发送按钮');
    el('cancel').click();
    release({ source_id: 'done' });
    await until(() => el('cancel')?.textContent === '关闭');
    check(calls.length === 1 && el('status').textContent.includes('成功 1，失败 0，未上传 1'),
      'N12', '停止后续时保留已发出的结果，未发出第二次请求');
    check(el('files').lastChild.textContent.includes('未上传'), 'N13', '停止后的剩余行不再显示待上传');

    await open([a, b]);
    change('list', other);
    change('format', 'pdf');
    respond = () => { throw new NotebookError('模拟配额不足'); };
    await send();
    check(calls.length === 1 && el('status').textContent.includes('失败 1，未上传 1') &&
      el('files').textContent.includes('模拟配额不足'), 'N14', '全局 CLI 错误中止批次并保留错误');
    await open([a, b]);
    change('list', id);
    change('format', 'pdf');
    respond = () => calls.length === 1 ? {} : { source_id: '   ' };
    await send();
    check(calls.length === 2 && el('status').textContent.includes('成功 0，失败 2'), 'N15', '缺失或空白来源 ID 都不算成功');
    await open([a]);
    change('list', id);
    change('format', 'pdf');
    await IOUtils.writeUTF8(a.getFilePath(), '%PDF-1.4\n% replacement with different content\n%%EOF');
    await send();
    check(!calls.length && el('status').textContent.includes('失败 1'), 'N16', '同一路径文件在确认前被替换时禁止提交');
    await open([b]);
    change('list', id);
    change('format', 'pdf');
    await IOUtils.move(b.getFilePath(), PathUtils.join(root, 'moved.pdf'));
    await send();
    check(!calls.length && el('status').textContent.includes('失败 1'), 'N17', '确认前文件消失时禁止提交');
    await open([b]);
    change('list', id);
    change('format', 'pdf');
    check(el('upload').disabled && el('all').disabled && el('files').textContent.includes('不可用'),
      'N18', '缺失本地附件无法全选或上传');
    await close();
    list = new Promise(resolve => { release = resolve; });
    pending = showNotebook(window, [a]);
    el('cancel').click();
    await until(() => !notebookDialog);
    release(books);
    await pending;
    check(!notebookDialog && !el('list') && !calls.length, 'N19', '列表加载中取消，迟到响应不重开弹窗');
    await open([a]);
    change('list', id);
    await IOUtils.writeUTF8(a.getFilePath(), '%PDF-1.4\n% new version\n%%EOF');
    await send();
    check(!calls.length && el('files').textContent.includes('源文件已变化'),
      'N20', '待识别 PDF 变更时阻止后续识别与上传');
    const empty = await linkedFile('空内容.pdf');
    await IOUtils.writeUTF8(empty.getFilePath(), '');
    await open([empty]);
    change('list', id);
    check(el('upload').disabled && el('all').disabled && !calls.length, 'N21', '空文件不进入上传队列');
    const late = await linkedFile('晚关联.pdf');
    await open([late]);
    change('list', id);
    const latePath = PathUtils.join(root, 'late.md');
    await IOUtils.writeUTF8(latePath, 'unexpected replacement');
    const lateMD = await Zotero.Attachments.linkFromFile({
      file: latePath, contentType: 'text/markdown', title: 'MinerU Markdown [' + late.key + '] 晚关联.pdf'
    });
    late.addRelatedItem(lateMD);
    await late.saveTx();
    await send();
    check(!calls.length && el('status').textContent.includes('失败 1'), 'N22', '预览后新挂接的 Markdown 未经确认不得上传');
    await open([lateMD]);
    change('list', id);
    await IOUtils.writeUTF8(latePath, 'replacement after confirmation preview');
    await send();
    check(!calls.length && el('status').textContent.includes('失败 1'), 'N23', '预览后同一路径的 Markdown 被替换时禁止提交');
    const many = Array.from({length:120}, (_, i) => ({
      id:'eeeeeeee-1111-4111-8111-' + String(i).padStart(12, '0'), title:'Notebook ' + i, source_count:i
    }));
    await open([lateMD], many);
    check(el('list').options.length === many.length, 'N24', '120 个合成笔记本完整显示');
    change('search', 'NOTEBOOK 119', 'input');
    change('list', many[119].id);
    await send();
    check(calls.length === 1 && calls[0][2] === many[119].id && calls[0][4] === latePath,
      'N25', '单选 Markdown 后搜索并上传到第 120 个合成目标');
    Zotero.Prefs.set('mineruLocal.language', 'en');
    await open([lateMD]);
    check(el('heading').textContent === 'Upload to Gemini Notebook' && el('search').placeholder === 'Search notebooks'
      && el('list').getAttribute('aria-label') === 'Destination notebook' && el('cancel').textContent === 'Cancel'
      && el('list').options[0].textContent.includes(title) && el('list').options[0].textContent.includes('7 sources')
      && el('upload').disabled && el('note').textContent.includes('Google'),
      'N26', '英文上传框和授权提示翻译，笔记本原始中文标题不变');
    change('list', other);
    check(el('upload').textContent === 'Upload 1 file' && !el('upload').disabled, 'N27', '英文上传数量与选择一致');
    await send();
    check(el('upload').textContent === 'Open Notebook' && el('status').textContent === 'Uploaded 1, failed 0, not uploaded 0'
      && calls.length === 1 && calls[0][2] === other, 'N28', '英文模拟上传摘要及目标校验');
  }
  finally {
    Zotero.Prefs.set('mineruLocal.language', 'zh-CN');
    await close();
    nlm = saved.nlm;
    credentials = saved.credentials;
    request = saved.request;
    Zotero.launchURL = saved.launch;
  }
}
