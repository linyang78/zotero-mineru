// Runs inside the disposable Zotero profile. No CLI, browser or MinerU request leaves this test.
async function qaNotebook(window, root, check) {
  const pane = window.ZoteroPane;
  const saved = { nlm, credentials, request, notebookAccount, notebookSources, createNotebook,
    launch: Zotero.launchURL, collection: pane.getSelectedCollection };
  const id = 'abcdef12-1234-4123-8123-000000000001';
  const other = id.slice(0, -1) + '2';
  const title = '合成 <b>Alpha</b> 论文';
  const books = [id, other].map(id => ({ id, title, source_count: 7 }));
  const calls = [], links = [];
  let list, respond, pending, error, account, collection, serial = 0;
  const remote = new Map();
  const sources = id => {
    const key = account + id;
    if (!remote.has(key)) remote.set(key, []);
    return remote.get(key);
  };
  const el = name => window.document.getElementById('nb-' + name);
  const change = async (name, value) => {
    el(name).value = value;
    el(name).dispatchEvent(new window.Event(['search','name'].includes(name) ? 'input' : 'change'));
    await until(() => notebookDialog.dataset.preview !== 'loading');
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
  async function open(items, result = books, identity = (++serial).toString(16).padStart(64,'0')) {
    await close();
    calls.length = 0;
    error = null;
    list = result;
    account = identity;
    respond = () => ({ source_id: 'test-' + (++serial) });
    pending = showNotebook(window, items).catch(e => { error = e; });
    await until(() => error || notebookDialog?.dataset.preview && notebookDialog.dataset.preview !== 'loading');
  }
  const send = async () => {
    el('upload').click();
    await until(() => ['关闭', 'Close'].includes(el('cancel')?.textContent));
  };
  async function linkedFile(name) {
    const file = PathUtils.join(root, name);
    await IOUtils.writeUTF8(file, '%PDF-1.4\n% synthetic sample ' + name + '\n%%EOF');
    return Zotero.Attachments.linkFromFile({ file, contentType: 'application/pdf' });
  }
  try {
    credentials = request = async () => { throw new Error('Unexpected local API request'); };
    pane.getSelectedCollection = () => collection;
    notebookAccount = async () => account;
    notebookSources = async id => sources(id);
    createNotebook = async title => {
      const book = { id:'cccccccc-1111-4111-8111-000000000003', title, source_count:0 };
      list = [...list, book];
      return book;
    };
    nlm = async args => {
      if (args[0] === 'notebook' && args[1] === 'list') return list;
      if (args[0] !== 'source' || args[1] !== 'add') throw new Error('Unexpected CLI operation');
      calls.push(args);
      const result = await respond();
      if (result?.source_id?.trim()) sources(args[2]).push({id:result.source_id, title:args[6], status:2});
      return result;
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
    await change('list', id);
    await change('search', 'no match');
    check(!el('list').value && !el('list').options.length && el('upload').disabled, 'N06', '过滤到空结果清除已选目标并禁用上传');
    await change('search', '  ALPHA ');
    check(!el('list').value && el('list').options.length === 2, 'N07', '忽略大小写和首尾空格，不自动选中');
    await change('list', other);
    await change('format', 'pdf');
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
    await change('list', id);
    await change('format', 'pdf');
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
    await change('list', other);
    await change('format', 'pdf');
    respond = () => { throw new NotebookError('模拟配额不足'); };
    await send();
    check(calls.length === 1 && el('status').textContent.includes('失败 1，未上传 1') &&
      el('files').textContent.includes('模拟配额不足'), 'N14', '全局 CLI 错误中止批次并保留错误');
    await open([a, b]);
    await change('list', id);
    await change('format', 'pdf');
    respond = () => calls.length === 1 ? {} : { source_id: '   ' };
    await send();
    check(calls.length === 2 && el('status').textContent.includes('成功 0，失败 2'), 'N15', '缺失或空白来源 ID 都不算成功');
    await open([a]);
    await change('list', id);
    await change('format', 'pdf');
    await IOUtils.writeUTF8(a.getFilePath(), '%PDF-1.4\n% replacement with different content\n%%EOF');
    await send();
    check(!calls.length && el('status').textContent.includes('失败 1'), 'N16', '同一路径文件在确认前被替换时禁止提交');
    await open([b]);
    await change('list', id);
    await change('format', 'pdf');
    await IOUtils.move(b.getFilePath(), PathUtils.join(root, 'moved.pdf'));
    await send();
    check(!calls.length && el('status').textContent.includes('失败 1'), 'N17', '确认前文件消失时禁止提交');
    await open([b]);
    await change('list', id);
    await change('format', 'pdf');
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
    await change('list', id);
    await IOUtils.writeUTF8(a.getFilePath(), '%PDF-1.4\n% new version\n%%EOF');
    await send();
    check(!calls.length && el('files').textContent.includes('源文件已变化'),
      'N20', '待识别 PDF 变更时阻止后续识别与上传');
    const empty = await linkedFile('空内容.pdf');
    await IOUtils.writeUTF8(empty.getFilePath(), '');
    await open([empty]);
    await change('list', id);
    check(el('upload').disabled && el('all').disabled && !calls.length, 'N21', '空文件不进入上传队列');
    const late = await linkedFile('晚关联.pdf');
    await open([late]);
    await change('list', id);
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
    await change('list', id);
    await IOUtils.writeUTF8(latePath, 'replacement after confirmation preview');
    await send();
    check(!calls.length && el('status').textContent.includes('失败 1'), 'N23', '预览后同一路径的 Markdown 被替换时禁止提交');
    const many = Array.from({length:120}, (_, i) => ({
      id:'eeeeeeee-1111-4111-8111-' + String(i).padStart(12, '0'), title:'Notebook ' + i, source_count:i
    }));
    await open([lateMD], many);
    check(el('list').options.length === many.length, 'N24', '120 个合成笔记本完整显示');
    await change('search', 'NOTEBOOK 119', 'input');
    await change('list', many[119].id);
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
    await change('list', other);
    check(el('upload').textContent === 'Upload 1 file' && !el('upload').disabled, 'N27', '英文上传数量与选择一致');
    await send();
    check(el('upload').textContent === 'Open Notebook' && el('status').textContent === 'Uploaded 1, failed 0, not uploaded 0'
      && calls.length === 1 && calls[0][2] === other, 'N28', '英文模拟上传摘要及目标校验');

    Zotero.Prefs.set('mineruLocal.language', 'zh-CN');
    const user = 'a'.repeat(64), user2 = 'b'.repeat(64);
    collection = { key:'TESTCOL1', libraryID:1, name:'合成分类' };
    await open([lateMD], [], user);
    el('use-name').click();
    check(el('name').value===collection.name && !list.length,'N46','仅填入分类名，未创建或上传');
    await change('name','新建测试');
    el('create').click();
    await until(() => el('list').value && notebookDialog.dataset.preview === 'ready');
    el('open').click();
    check(links.at(-1).endsWith(el('list').value) && el('list').textContent.includes('新建测试') && !calls.length,
      'N29', '新建并打开目标不会上传文档');
    await open([lateMD], books, user);
    await change('list', id);
    await change('name',title);
    el('create').click();
    await until(()=>!el('create').disabled);
    check(el('status').textContent.includes(id) && el('status').textContent.includes(other) &&
      list.length===2 && !el('read').disabled,'N47','重名时只展示目标 ID，不自动创建或选择');
    el('bind').click();
    await until(() => el('bind').textContent === '解除绑定');
    check(!calls.length && el('collection').textContent.includes('合成分类'), 'N30', '绑定当前分类，无隐式上传');
    await send();
    await open([lateMD], books, user);
    check(el('list').value === id && el('files').textContent.includes('重复') && el('files').textContent.includes('已上传至')
      && el('upload').disabled && !calls.length, 'N31', '重新打开已绑定分类，重复内容上传数为零');
    collection = { ...collection, key:'TESTCOL2' };
    await open([lateMD], books, user);
    check(!el('list').value && !calls.length, 'N32', '另一个分类不继承绑定');
    await change('list', id);
    check(el('upload').disabled && el('files').textContent.includes('重复'), 'N33', '同一论文跨分类去重');
    await open([lateMD], books, user2);
    await change('list', id);
    check(!el('upload').disabled && el('files').textContent.includes('新增') && !el('files').textContent.includes('已上传至'),
      'N34', '账号切换隔离来源与历史');
    account = user;
    await send();
    check(!calls.length && el('files').textContent.includes('账号已变化'), 'N35', '预览后账号变化，上传中止');
    await IOUtils.writeUTF8(latePath, 'edited after successful upload');
    await open([lateMD], books, user);
    await change('list', id);
    check(!el('upload').disabled && el('files').textContent.includes('内容变化'), 'N36', '人工修改后预览为新增来源');
    await send();
    check(calls.length === 1 && sources(id).length === 2, 'N37', '上传新版本且不覆盖原来源');
    sources(id).at(-1).title = 'remote edit';
    await open([lateMD], books, user);
    await change('list', id);
    check(el('upload').disabled && el('files').textContent.includes('无法确认'), 'N38', '远端改名需核对');
    sources(id).pop();
    await open([lateMD], books, user);
    await change('list', id);
    check(el('upload').disabled && !calls.length, 'N39', '缺失远端来源不自动补传');
    await open([lateMD], books, user2);
    await change('list', id);
    respond = () => { throw new NotebookError('模拟上传超时'); };
    await send();
    await open([lateMD], books, user2);
    await change('list', id);
    check(el('upload').disabled && el('files').textContent.includes('无法确认') && !calls.length, 'N40', '不明结果在重开后仍阻止重传');
    await open([lateMD]);
    await change('list', id);
    respond = () => { throw Object.assign(new Error('CLI unavailable'), {retryable:true}); };
    await send();
    respond = () => ({ source_id:'recovered' });
    el('files').querySelector('.nb-retry').click();
    await until(() => el('cancel').textContent === '关闭');
    check(calls.length === 2 && el('status').textContent.includes('成功 1'), 'N41', '明确失败可单项手动重试');
    await open([lateMD]);
    await change('list', id);
    list = [books[1]];
    await send();
    check(!calls.length && el('files').textContent.includes('笔记本已变化'), 'N42', '提交前目标消失则不上传');
    const copy = await linkedFile('同名输入.pdf');
    await IOUtils.writeUTF8(copy.getFilePath(), await IOUtils.readUTF8(a.getFilePath()));
    await open([a, copy]);
    await change('list', id);
    await change('format','pdf');
    check(el('files').querySelectorAll('input:enabled').length === 1 && el('files').textContent.includes('重复'),
      'N43', '同批不同路径内容相同只允许提交一次');
    createNotebook = async () => { throw new NotebookError('新建失败，请核对'); };
    await change('name','故障测试');
    el('create').click();
    await until(() => !el('create').disabled);
    check(el('status').textContent.includes('新建失败') && !calls.length, 'N44', '创建结果异常保留提示，不发送论文');
    notebookSources = async () => { throw new NotebookError('模拟登录失效'); };
    await change('list', other);
    check(el('status').textContent.includes('登录失效') && el('upload').disabled && !calls.length,
      'N45', '预览无法读取远端来源时禁止上传');
  }
  finally {
    Zotero.Prefs.set('mineruLocal.language', 'zh-CN');
    await close();
    nlm = saved.nlm;
    credentials = saved.credentials;
    request = saved.request;
    ({ notebookAccount, notebookSources, createNotebook } = saved);
    pane.getSelectedCollection = saved.collection;
    Zotero.launchURL = saved.launch;
  }
}
