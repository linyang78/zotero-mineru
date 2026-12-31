// Only bundled into a temporary test profile. Exercise Zotero records with synthetic files.
async function qaFiles(window, root, check) {
  const base = PathUtils.join(root, 'files');
  await IOUtils.makeDirectory(base, { ignoreExisting: false });
  const make = async name => {
    const path = PathUtils.join(base, name);
    await IOUtils.makeDirectory(path, { ignoreExisting: false });
    return path;
  };
  const write = async (dir, name, text) => {
    const path = PathUtils.join(dir, name);
    await IOUtils.writeUTF8(path, text, { mode: 'create' });
    return path;
  };
  const output = async (name, image = false) => {
    const dir = await make(name);
    if (image) {
      const assets = PathUtils.join(dir, 'images');
      await IOUtils.makeDirectory(assets);
      await write(assets, '图.webp', 'image-' + name);
    }
    return write(dir, 'paper.md', '# ' + name + (image ? '\n![](images/图.webp)' : ''));
  };
  const attach = async (filename, parentItemID, collections) => Zotero.Attachments.linkFromFile({
    file: await write(base, filename, 'synthetic ' + filename), contentType: 'application/octet-stream',
    parentItemID, collections
  });
  const parent = new Zotero.Item('journalArticle');
  parent.setField('title', '合成文献');
  await parent.saveTx();
  const pdf = await attach('中文 论文.PDF', parent.id);
  const caj = await attach('中文 论文.CaJ', parent.id);
  const other = await attach('other.md', parent.id);
  const note = new Zotero.Item('note');
  note.parentID = parent.id;
  note.setNote('synthetic note');
  await note.saveTx();
  const input = [pdf, parent, caj, pdf, note, other];
  const files = selection(input, false);
  check(files.length === 2 && files.includes(pdf) && files.includes(caj), 'F01', '父子混选去重，识别大写 PDF 和混合大小写 CAJ，排除笔记和普通 MD');
  check(selection(input, true).length === 0, 'F02', '未识别的文献不导出普通 MD');
  const original = { credentials, request, alert: window.alert, confirm: window.confirm, chooseExportFolder };
  const alerts = [];
  window.alert = message => alerts.push(message);
  const results = new Map([[pdf.getFilePath(), await output('A', true)], [caj.getFilePath(), await output('B')]]);
  let calls = 0, auth = 0, current, response;
  credentials = async () => { auth++; return 'fixture'; };
  request = async (route, token, path) => {
    if (token !== 'fixture') throw new Error('unexpected token');
    if (path) {
      current = path;
      calls++;
      return {id: 'a ?/b'};
    }
    if (route !== '/jobs/a%20%3F%2Fb') throw new Error('incorrect poll URL');
    if (response) return response();
    return {status: 'done', markdown: results.get(current)};
  };
  const error = promise => promise.then(() => '', e => e.message);
  try {
    await run(window, [other, note], 'recognize');
    await run(window, [pdf], 'export');
    check(alerts.length === 2 && !calls && !busy, 'F03', '无有效输入和无可导出结果时提示并释放忙碌状态');
    alerts.length = 0;
    let states = ['queued', 'running'];
    response = () => states.length ? {status: states.shift()} : {status:'done', markdown:results.get(current)};
    await run(window, input, 'recognize');
    response = null;
    const first = linked(pdf), second = linked(caj);
    check(!alerts.length && states.length === 0 && calls === 2 && auth === 1, 'F04', '排队、运行、完成轮询和批次凭据复用，任务 ID 包含特殊字符');
    check(first?.parentID === parent.id && second?.parentID === parent.id && first.id !== second.id
      && first.getFilePath() === results.get(pdf.getFilePath()) && second.getFilePath() === results.get(caj.getFilePath()),
      'F05', '同一父条目的 PDF 与 CAJ 分别关联到正确的 Markdown');
    check(selection([...input, first, second], true).length === 2 && selection([pdf], true)[0] === first
      && selection([second], true)[0] === second, 'F06', '父项、源附件和单个 MD 导出选择与去重');
    await run(window, input, 'recognize');
    check(auth === 1 && calls === 2 && children(parent).filter(sourceKey).length === 2, 'F07', '重跑已识别项不联系服务且不新增附件');
    const out = await make('exports');
    await exportMarkdown(first, out);
    const exported = (await IOUtils.getChildren(out))[0];
    const exportedMd = PathUtils.join(exported, '中文 论文.md');
    const originalText = await IOUtils.readUTF8(exportedMd);
    const originalImage = await IOUtils.readUTF8(PathUtils.join(exported, 'images', '图.webp'));
    check(originalText === '# A\n![](images/图.webp)' && originalImage === 'image-A', 'F08', '中文导出文件名、图片内容与相对引用');
    await IOUtils.writeUTF8(exportedMd, '手动修改');
    await exportMarkdown(first, out);
    await exportMarkdown(second, out);
    const dirs = await IOUtils.getChildren(out);
    const plain = dirs.find(dir => dir.includes(caj.key));
    check(dirs.length === 3 && await IOUtils.readUTF8(exportedMd) === '手动修改'
      && await IOUtils.readUTF8(PathUtils.join(plain, '中文 论文.md')) === '# B'
      && !await IOUtils.exists(PathUtils.join(plain, 'images')), 'F09', '重复与同名导出保留手工修改，无图文档独立导出');
    const collection = new Zotero.Collection();
    collection.name = '独立附件测试';
    await collection.saveTx();
    const standalone = await attach('独立文献.pdf', undefined, [collection.id]);
    results.set(standalone.getFilePath(), await output('standalone'));
    await recognize(standalone, {});
    const related = linked(standalone);
    check(related?.getCollections().includes(collection.id) && related.relatedItems.includes(standalone.key)
      && standalone.relatedItems.includes(related.key) && selection([standalone], true)[0] === related,
      'F10', '独立附件同分类双向关联并可按源附件选择导出');
    await IOUtils.move(first.getFilePath(), PathUtils.join(base, 'moved.md'), {noOverwrite:true});
    check((await error(exportMarkdown(first, out))).includes('丢失') && (await IOUtils.getChildren(out)).length === 3,
      'F11', '链接文件丢失时报错且不创建导出目录');
    results.set(pdf.getFilePath(), await output('repair'));
    await recognize(pdf, {});
    check(linked(pdf).id === first.id && first.getFilePath() === results.get(pdf.getFilePath())
      && children(parent).filter(sourceKey).length === 2, 'F12', '丢失的 Markdown 在原记录上重连，不产生重复附件');
    const before = calls;
    const missing = await attach('missing.pdf', parent.id);
    await IOUtils.move(missing.getFilePath(), PathUtils.join(base, 'moved.pdf'), {noOverwrite:true});
    check((await error(recognize(missing, {}))).includes('源文件') && calls === before, 'F13', '离线或缺失源文件不会提交');
    check((await error(recognize({ libraryID: -1 }, {}))).includes('个人文库') && calls === before,
      'F14', '模拟非个人文库 ID 拦截，不提交任务');
    const bad = await attach('error.pdf', parent.id);
    const good = await attach('next.pdf', parent.id);
    const goodMD = await output('next');
    response = () => current === bad.getFilePath() ? {status:'error', error:'fixture-error'} : {status:'done', markdown:goodMD};
    await run(window, [bad, good], 'recognize');
    check(alerts.some(a => a.includes('error.pdf') && a.includes('fixture-error')) && !linked(bad)
      && linked(good)?.getFilePath() === goodMD && !busy, 'F15', '单篇失败不挂空链接，后续成功，提示含错误文件名');
    const pending = await attach('later.pdf', parent.id);
    const count = calls;
    response = () => ({ status: 'unknown' });
    await run(window, [bad, pending], 'recognize');
    check(calls === count + 1 && !linked(pending) && alerts.some(a => a.includes('未知的任务状态')) && !busy,
      'F16', '未知任务状态中止批次并释放忙碌状态');
    response = () => ({status:'done',markdown:PathUtils.join(base,'absent.md')});
    check(!!await error(recognize(bad, {})) && !linked(bad), 'F17', '服务返回不存在的 Markdown 时拒绝挂接');
    response = () => ({status:'done',markdown:good.getFilePath()});
    check(!!await error(recognize(bad, {})) && !linked(bad), 'F18', '服务返回非 Markdown 文件时拒绝挂接');
    const removed = await attach('removed.pdf', parent.id);
    response = async () => {
      await IOUtils.move(removed.getFilePath(), PathUtils.join(base,'gone.pdf'), {noOverwrite:true});
      return {status:'done', markdown:goodMD};
    };
    check(!!await error(recognize(removed, {})) && !linked(removed), 'F19', '识别期间源文件从磁盘移走时拒绝挂接');
    const empty = await attach('empty.pdf', parent.id);
    const emptyMD = await write(base, 'empty.md', '');
    response = () => ({status:'done',markdown:emptyMD});
    check(!!await error(recognize(empty, {})) && !linked(empty), 'F20', '服务返回空 Markdown 时拒绝挂接');
    const folder = await attach('folder.pdf', parent.id);
    const fakeMD = await make('folder.md');
    response = () => ({status:'done',markdown:fakeMD});
    check(!!await error(recognize(folder, {})) && !linked(folder), 'F21', '服务返回同名 .md 目录时拒绝挂接');
    response = () => ({status:'done',markdown:goodMD});
    const longName = await attach('论文与长文件名'.repeat(12) + '.pdf', parent.id);
    await recognize(longName, {});
    const longOut = await make('long');
    await exportMarkdown(linked(longName), longOut);
    const longDir = (await IOUtils.getChildren(longOut))[0];
    const longFile = (await IOUtils.getChildren(longDir)).find(f => f.endsWith('.md'));
    check(longFile && Zotero.Utilities.Internal.byteLength(PathUtils.filename(longFile)) <= 83
      && await IOUtils.readUTF8(longFile) === '# next', 'F22', '超长中文名按字节缩短且内容完整');
    const changed = await attach('changed.pdf', parent.id);
    response = async () => {
      await changed.relinkAttachmentFile(await write(base, 'replacement.pdf', 'changed'));
      return {status:'done', markdown:goodMD};
    };
    check(!!await error(recognize(changed, {})) && !linked(changed), 'F23', '识别期间源链接变更时拒绝挂接');
    const same = await attach('same.pdf', parent.id);
    response = async () => {
      await IOUtils.writeUTF8(same.getFilePath(), 'different synthetic document');
      return {status:'done', markdown:goodMD};
    };
    check(!!await error(recognize(same, {})) && !linked(same), 'F24', '识别期间同路径源文件被替换时拒绝旧结果');
    const menuOut = await make('menu');
    let promptCount = 0;
    chooseExportFolder = async () => { promptCount++; return null; };
    await run(window, [related], 'export');
    check(promptCount === 1 && !busy && !(await IOUtils.getChildren(menuOut)).length, 'F25', '模拟取消导出选择框时停止并解锁');
    const posted = calls;
    chooseExportFolder = async () => menuOut;
    await run(window, [pdf, second, caj, first], 'export');
    check(!busy && (await IOUtils.getChildren(menuOut)).length === 2 && calls === posted,
      'F26', '只替换目录选择器返回值，完整导出批次在模拟离线下不联系服务');
    const changedMD = await attach('recover.pdf', parent.id);
    const broken = await output('broken');
    response = () => ({status:'done', markdown:broken});
    await recognize(changedMD, {});
    const prior = linked(changedMD);
    await IOUtils.writeUTF8(broken, '');
    check(!!await error(exportMarkdown(prior, menuOut)) && (await IOUtils.getChildren(menuOut)).length === 2,
      'F27', '空的 Markdown 链接不能导出');
    response = () => ({status:'done', markdown:goodMD});
    check(await recognize(changedMD, {}) && linked(changedMD).id === prior.id && prior.getFilePath() === goodMD,
      'F28', '已有链接目标为空时重连到有效结果');
    const orphan = await attach('stale.pdf', parent.id);
    const stale = await output('stale');
    response = () => ({status:'done', markdown:stale});
    await recognize(orphan, {});
    const previous = linked(orphan);
    await IOUtils.move(stale, PathUtils.join(base, 'was-stale.md'), {noOverwrite:true});
    const userFile = await write(base, 'new-link.md', 'user edit');
    response = async () => {
      await previous.relinkAttachmentFile(userFile);
      return {status:'done', markdown:goodMD};
    };
    check(!!await error(recognize(orphan, {})) && previous.getFilePath() === userFile
      && await IOUtils.readUTF8(userFile) === 'user edit', 'F29', '修复期间手动重连的链接保留用户选择');
    const concurrent = await attach('concurrent.pdf', parent.id);
    const marker = 'MinerU Markdown [' + concurrent.key + '] ';
    response = async () => {
      await Zotero.Attachments.linkFromFile({ file: userFile, parentItemID: parent.id,
        contentType: 'text/markdown', title: marker + 'concurrent.pdf' });
      return {status:'done', markdown:goodMD};
    };
    await error(recognize(concurrent, {}));
    check(children(parent).filter(item => sourceKey(item) === concurrent.key).length === 1
      && linked(concurrent).getFilePath() === userFile, 'F30', '处理时已有新关联则避免创建第二个链接');
    const stored = await Zotero.Attachments.importFromFile({
      file: await write(base, 'stored.caj', 'stored document'), parentItemID: parent.id,
      contentType: 'application/octet-stream'
    });
    response = () => ({status:'done', markdown:goodMD});
    check(stored.isStoredFileAttachment() && await recognize(stored, {}) && linked(stored)?.parentID === parent.id,
      'F31', 'Zotero 存储附件按原父条目关联');
    const trashed = await attach('trashed.pdf', parent.id);
    trashed.deleted = true;
    await trashed.saveTx();
    check(!selection([parent, trashed], false).includes(trashed), 'F32', '已移入回收站的附件不参与识别');
    const processing = await attach('processing.pdf', parent.id);
    response = async () => {
      processing.deleted = true;
      await processing.saveTx();
      return {status:'done', markdown:goodMD};
    };
    check(!!await error(recognize(processing, {})) && !linked(processing), 'F33', '处理中移入回收站不再挂接结果');
    const noID = await attach('noid.pdf', parent.id);
    request = async () => ({});
    check((await error(recognize(noID, {}))).includes('任务编号') && !linked(noID), 'F34', '无任务编号时未创建附件');
    const dangling = await attach('dangling.pdf');
    dangling.addRelation('dc:relation', Zotero.URI.getLibraryURI(dangling.libraryID) + '/items/ZZZZZZZZ');
    await dangling.saveTx();
    check(!await error(Promise.resolve().then(() => linked(dangling))), 'F35', '独立附件的失效关联不会中断查找');
    const previousCount = promptCount;
    chooseExportFolder = async () => {
      promptCount++;
      if (promptCount === previousCount + 1) await run(window, [related], 'export');
      return null;
    };
    await run(window, [related], 'export');
    check(promptCount === previousCount + 1 && !busy, 'F36', '导出过程中再次启动导出不会并发或重复提示');
    const invalidImages = await write(PathUtils.parent(second.getFilePath()), 'images', 'unrelated');
    const invalidOut = await make('bad-assets');
    check(!!await error(exportMarkdown(second, invalidOut)) && !(await IOUtils.getChildren(invalidOut)).length
      && await IOUtils.readUTF8(invalidImages) === 'unrelated',
      'F37', 'images 是普通文件时拒绝导出并保持源文件和目标目录不变');
    const missingID = await attach('active.pdf', parent.id);
    request = async (route, token, path) => path ? {id:1} : {status:'done',markdown:goodMD};
    const emptySource = await attach('zero.pdf', parent.id);
    await IOUtils.writeUTF8(emptySource.getFilePath(), '');
    check(!!await error(recognize(emptySource, {})) && !linked(emptySource), 'F38', '零字节源文件不会挂接识别结果');
    await run(window, [missingID], 'recognize');
    check(linked(missingID)?.getFilePath() === goodMD && !busy, 'F39', '多轮失败和取消后可再次正常识别');
    const imageDir = PathUtils.join(base, 'A', 'images');
    await first.relinkAttachmentFile(await write(PathUtils.join(base, 'A'), 'fresh.md', 'copy'));
    check((await error(exportMarkdown(first, imageDir))).includes('导出位置')
      && (await IOUtils.getChildren(imageDir)).length === 1, 'F40', '禁止把图片目录递归导出到自身');
    const wrongJob = await attach('job.pdf', parent.id);
    request = async (route, token, path) => path ? {id:'first'} : {id:'second',status:'done',markdown:goodMD};
    check(!!await error(recognize(wrongJob, {})) && !linked(wrongJob), 'F41', '轮询返回其他任务的结果时拒绝错挂');
    const old = await attach('reappeared.pdf', parent.id);
    const existing = await output('restored');
    const attached = await Zotero.Attachments.linkFromFile({
      file:existing, title:'MinerU Markdown [' + old.key + '] reappeared.pdf', parentItemID:parent.id
    });
    await IOUtils.writeUTF8(existing, '');
    request = async (route, token, path) => {
      if (path) return {id:'restore'};
      await IOUtils.writeUTF8(existing, 'Restored by user');
      return {id:'restore',status:'done',markdown:goodMD};
    };
    await error(recognize(old, {}));
    check(attached.getFilePath() === existing && await IOUtils.readUTF8(existing) === 'Restored by user',
      'F42', '等待识别时原链接文件被恢复，不改指向其他结果');
    let opened;
    const realOpen = Zotero.FileHandlers.open;
    const capture = async item => { opened = item.getFilePath(); };
    try {
      Zotero.FileHandlers.open = capture;
      if (Zotero.FileHandlers.open !== capture) throw new Error('Could not isolate file handler');
      await window.ZoteroPane.viewAttachment(related.id, null, true);
      check(opened === related.getFilePath(), 'F43', 'Zotero 打开关联附件时传入正确 MD 路径，已拦截外部编辑器');
    }
    finally {
      Zotero.FileHandlers.open = realOpen;
    }
    const group = new Zotero.Group({groupID: 123456789, name: 'Offline QA group', description: 'synthetic',
      version: 1, editable: true, filesEditable: true});
    await group.saveTx();
    const groupPDF = await Zotero.Attachments.importFromFile({
      file:await write(base, 'group.pdf', 'synthetic group attachment'), libraryID:group.libraryID,
      contentType:'application/octet-stream'
    });
    check(groupPDF.libraryID === group.libraryID && (await error(recognize(groupPDF, {}))).includes('个人文库'),
      'F44', '真实临时群组文库中的存储附件被拒绝识别，不创建链接');
    const cached = await attach('cached.pdf', parent.id);
    const batch = {}, stages = [];
    let polls = 0;
    request = async route => {
      if (route !== '/jobs') polls++;
      return {id:'cached', status:'done', cached:true, markdown:goodMD};
    };
    check(await recognize(cached, batch) && batch.cached && !polls && linked(cached)?.getFilePath() === goodMD,
      'F45', '提交时命中缓存直接关联，无额外轮询');
    const queued = await attach('queued.pdf', parent.id);
    request = async route => {
      if (route === '/jobs') return {id:'queued', status:'queued', position:3};
      if (++polls === 1) return {id:'queued', status:'running', position:0};
      return {id:'queued', status:'done', markdown:goodMD};
    };
    await recognize(queued, batch, message => stages.push(message));
    check(!batch.cached && polls === 2 && stages.join('/') === '排队中（第 3 位）/识别中'
      && linked(queued)?.getFilePath() === goodMD, 'F46', '显示排队位置和识别状态，后续任务不沿用缓存标记');
    const replaced = await attach('cache-changed.pdf', parent.id);
    request = async () => {
      await IOUtils.writeUTF8(replaced.getFilePath(), 'changed');
      return {id:'cached', status:'done', cached:true, markdown:goodMD};
    };
    check((await error(recognize(replaced, {}))).includes('源附件已更改') && !linked(replaced),
      'F47', '提交直接返回缓存时仍会检查源文件版本');
    request = async () => ({status:'stopping'});
    check((await error(original.credentials())).includes('正在停止'), 'F48', '服务正在停止时明确提示重启');

    const jobs = [], outputs = [], priorities = [], active = new Set(), events = [];
    for (let i = 0; i < 7; i++) {
      jobs.push(await attach('batch-' + i + '.pdf', parent.id));
      outputs.push(await output('batch-' + i));
    }
    let peak = 0, logins = 0;
    credentials = async session => {
      session.scheduler = true;
      logins++;
      return 'mock';
    };
    request = async (route, token, path, priority) => {
      if (path) {
        const id = jobs.findIndex(file => file.getFilePath() === path);
        priorities.push(priority);
        events.push('post-' + id);
        if (id === 2) return {id, status:'done', cached:true, markdown:outputs[id]};
        active.add(id);
        peak = Math.max(peak, active.size);
        return {id, status:'queued', position:active.size};
      }
      const id = Number(route.split('/').pop());
      if (!id && !events.includes('wait')) {
        events.push('wait');
        return {id, status:'running', wait_reason:'正在加载模型'};
      }
      active.delete(id);
      events.push('end-' + id);
      if (id === 1) return {id, status:'error', error:'single-error'};
      if (id === 5) await IOUtils.writeUTF8(jobs[5].getFilePath(), 'replacement');
      return {id, status:'done', markdown:outputs[id]};
    };
    alerts.length = 0;
    await run(window, [cached, ...jobs], 'recognize');
    check(logins === 1 && peak === 4 && !active.size && priorities.length === jobs.length &&
      priorities.every(p => p === 'batch'), 'F49', '批量识别最多四份在途，复用凭据并跳过已有文件');
    check(events.indexOf('end-1') < events.indexOf('post-5') && events.indexOf('post-5') < events.indexOf('end-0')
      && !events.includes('end-2'), 'F50', '慢任务未完成时单篇失败仍能补位，缓存命中免轮询');
    check(jobs.every((job, i) => i === 1 || i === 5 ? !linked(job) : linked(job)?.getFilePath() === outputs[i])
      && alerts.some(text => text.includes('single-error') && text.includes('batch-5.pdf')),
      'F51', '乱序完成不串篇，失败和处理中被替换的文件不挂接');
    const reasons = [];
    let stage = 0;
    request = async (route, token, path, priority) => {
      if (path) {
        priorities.push(priority);
        return {id:'solo', status:'queued', position:1, wait_reason:'显存不足'};
      }
      if (!stage++) return {id:'solo', status:'running', wait_reason:'正在加载模型'};
      return {id:'solo', status:'done', markdown:outputs[1]};
    };
    await recognize(jobs[1], {}, text => reasons.push(text));
    check(priorities.at(-1) === 'interactive' && reasons.join('/') === '排队中（第 1 位） · 显存不足/识别中 · 正在加载模型',
      'F52', '单篇交互优先级并显示显存等待、加载状态和位置');
    const extra = await attach('extra.pdf', parent.id);
    const last = await attach('last.pdf', parent.id);
    const regular = [jobs[5], extra, last];
    const normal = [];
    request = async (route, token, path, priority) => {
      normal.push(priority);
      if (normal.length === 1) return {id:'pending', status:'queued'};
      throw new ServiceError('batch-offline');
    };
    await run(window, regular, 'recognize');
    check(normal.join(',') === 'normal,normal' && !busy && alerts.some(a => a.includes('batch-offline')),
      'F53', '三篇为普通优先级，服务错误停止补位并解除忙碌状态');
    const legacy = [];
    credentials = async () => 'legacy';
    request = async (route, token, path, priority) => {
      legacy.push(path ? (priority || 'post') : 'get');
      return path ? {id:'legacy'} : {id:'legacy', status:'done', markdown:goodMD};
    };
    await run(window, regular, 'recognize');
    check(legacy.join(',') === 'post,get,post,get,post,get' && regular.every(file => linked(file)),
      'F54', '旧服务无调度能力时保持单篇提交、轮询顺序和原有字段');
    const measured = {job:{id:'cost', status:'queued', position:2, wait_reason:'显存不足',
      pages:15, document_type:'公式密集', estimate_seconds:24.08}};
    await checkRecognition(measured, {});
    check(measured.message === '排队中（第 2 位） · 显存不足 · 15 页 · 公式密集 · 预计识别 25 秒（不含排队和冷启）',
      'F55', '排队位置和等待原因与页数、类型、纯识别耗时同时呈现');
    measured.nextPoll = 1;
    request = async () => ({id:'cost', status:'running', pages:141, document_type:'长文档', estimate_seconds:181});
    await checkRecognition(measured, {});
    check(measured.message === '识别中 · 141 页 · 长文档 · 预计识别 3 分钟（不含排队和冷启）',
      'F56', '开始识别后刷新成本提示，较长估时显示分钟');
    measured.nextPoll = 1;
    request = async () => ({id:'cost', status:'queued', wait_reason:'队列已暂停', pages:-1,
      document_type:[], estimate_seconds:'24'});
    await checkRecognition(measured, {});
    check(measured.message === '排队中 · 队列已暂停', 'F57', '异常估时、无效页数和类型不会沿用先前信息');
    const sameContent = [];
    for (let i=0; i<4; i++) {
      const item = await attach('identical-' + i + '.pdf', parent.id);
      await IOUtils.writeUTF8(item.getFilePath(), 'same synthetic PDF');
      sameContent.push(item);
    }
    const incoming = [];
    let submitted = 0;
    credentials = async session => { session.scheduler = true; return 'mock'; };
    request = async (route, token, path, priority) => {
      if (path) {
        incoming.push(priority);
        return {id:'shared',status:'queued',position:1};
      }
      if (!submitted) submitted = incoming.length;
      return {id:'shared',status:'done',markdown:goodMD};
    };
    await run(window, sameContent, 'recognize');
    check(submitted === 4 && incoming.every(p => p === 'batch')
      && new Set(sameContent.map(item => linked(item)?.id)).size === 4
      && sameContent.every(item => linked(item)?.getFilePath() === goodMD),
      'F58', '四份同内容文档共享一个服务任务，仍按来源分别关联');
    const cloudDocs = [await attach('双端 A.pdf', parent.id), await attach('双端 B.caj', parent.id)];
    const localResult = await output('local-vlm');
    const cloudResult = await output('official-vlm', true);
    const providers = [];
    request = async (route, token, path, priority, provider) => {
      providers.push(provider || 'local');
      return { id:'job', status:'done', provider, markdown:provider === 'cloud' ? cloudResult : localResult };
    };
    await run(window, [cloudDocs[0]], 'recognize');
    check(providers.join() === 'local' && linked(cloudDocs[0]).getFilePath() === localResult,
      'F59', '现有命令仅提交本地，普通 Markdown 关联保持兼容');
    let consent = '';
    window.confirm = text => { consent = text; return false; };
    await run(window, cloudDocs, 'cloud');
    check(providers.length === 1 && consent.includes('mineru.net') && consent.includes('双端 B.caj'),
      'F60', '取消云端确认时不提交，提示文件及目的地');
    window.confirm = () => true;
    await run(window, cloudDocs, 'cloud');
    check(providers.join() === 'local,cloud' && linked(cloudDocs[1])?.getFilePath() === cloudResult
      && linked(cloudDocs[0]).getFilePath() === localResult && !consent.includes('双端 A.pdf'),
      'F61', '混合选择只上传未识别文档，确认清单排除已有本地结果');
    await run(window, cloudDocs, 'cloud');
    await run(window, cloudDocs, 'recognize');
    check(providers.length === 2 && selection(cloudDocs, true).length === 2,
      'F62', '交替使用本地和云端时每篇只有一个 Markdown，不重复提交');
    const both = await make('both');
    for (const md of selection(cloudDocs, true)) await exportMarkdown(md, both);
    const cloudDirs = await IOUtils.getChildren(both);
    check(cloudDirs.length === 2 && cloudDirs.every(d => !d.includes('(Cloud)')), 'F63', '按统一规则导出，不添加来源后缀');
    const changedSource = await attach('changed-cloud.pdf', parent.id);
    credentials = async () => {
      await IOUtils.writeUTF8(changedSource.getFilePath(), 'changed after preview');
      return 'mock';
    };
    await run(window, [changedSource], 'cloud');
    check(providers.length === 2 && !linked(changedSource), 'F64', '云端确认后源文件被替换时不发送');
    credentials = original.credentials;
    request = async () => ({status:'ok',scheduler:{}});
    check((await error(credentials({cloud:true}))).includes('不支持官方云端'), 'F65', '旧服务不可静默改用其他方式');
    let posts = 0;
    credentials = async batch => { batch.edition = 'cloud'; return 'synthetic'; };
    request = async () => { posts++; throw new Error('unexpected upload'); };
    await run(window, [changedSource], 'recognize');
    check(!posts && !linked(changedSource), 'F70', '轻量版选择本地识别不发云端任务');
    credentials = original.credentials;
    Zotero.Prefs.set('mineruLocal.language', 'en');
    const popup = window.document.createXULElement('menupopup');
    const selected = [changedSource, parent];
    function openMenu() {
      Zotero.MenuManager.updateMenuPopup(popup, 'main/library/item', {
        skipGrouping:true, getContext:() => ({items:selected})
      });
      popup.dispatchEvent(new window.Event('popupshowing'));
      return popup.querySelector('menu[label="MinerU"]');
    }
    const menu = openMenu();
    check(menu && !menu.disabled && popup.querySelectorAll('menu[label="MinerU"]').length === 1 &&
      !popup.querySelector('menuitem[label^="MinerU"]'), 'F71', '文库右键仅一个 MinerU 子菜单');
    const sub = menu.querySelector('menupopup');
    sub.dispatchEvent(new window.Event('popupshowing'));
    const labels = [...sub.children].map(node => node.localName === 'menuseparator' ? '|' : node.getAttribute('label'));
    check(labels.join() === ['Parse PDF / CAJ Locally (Skip Existing)', 'Parse PDF / CAJ in the Cloud…', '|',
      'PDF and Markdown Workspace…', 'Export Markdown and Images…', 'Export Documents…', '|',
      'Upload to Gemini Notebook…'].join(), 'F66', '英文子菜单按识别、工作区和导出、上传分组');
    const handlers = {run,showWorkspace,showFormatExport};
    const invocations = [];
    try {
      run = (owner, items, action) => invocations.push({owner,items,action});
      showWorkspace = (owner, items) => run(owner,items,'workspace');
      showFormatExport = (owner, items) => run(owner,items,'formats');
      for (const button of sub.querySelectorAll('menuitem')) button.dispatchEvent(new window.Event('command'));
      check(invocations.map(c=>c.action).join() === 'recognize,cloud,workspace,export,formats,notebook' &&
        invocations.every(c=>c.owner===window && c.items===selected), 'F72','六项各触发一次，原窗口与多选项完整传递');
    }
    finally { ({run,showWorkspace,showFormatExport}=handlers); }
    sub.dispatchEvent(new window.Event('popuphidden'));
    popup.dispatchEvent(new window.Event('popuphidden'));
    selected.length = 0;
    check(openMenu().disabled, 'F73', '无选中文献时禁用主入口');
    popup.dispatchEvent(new window.Event('popuphidden'));
    selected.push(changedSource);
    const priorBusy = busy;
    try {
      busy = true;
      check(openMenu().disabled, 'F74', '批次进行时禁用主入口');
      popup.dispatchEvent(new window.Event('popuphidden'));
    }
    finally { busy = priorBusy; }
    window.confirm = text => { consent = text; return false; };
    request = () => { throw new Error('unexpected submission'); };
    await run(window, [changedSource], 'cloud');
    check(consent.includes('changed-cloud.pdf') && consent.includes('mineru.net') && consent.includes('permission')
      && consent.includes('Cancel to send nothing.'), 'F67', '英文云端确认保留文件、目的地、授权和取消提示');
    const english = {job:{id:'en', status:'queued', position:2, wait_reason:'正在加载模型',
      pages:15, document_type:'公式密集', estimate_seconds:24.08}};
    await checkRecognition(english, {});
    check(english.message === 'Queued (#2) · Loading model · 15 pages · Formula-heavy · Est. 25 s (excluding queue and startup)',
      'F68', '英文识别进度翻译中文服务的队列、显存和文档成本信息');
    check((await error(checkRecognition({job:{id:'en',status:'error',error:'文件为空。'}}, {}))) === 'The file is empty.',
      'F69', '已知中文服务错误转换成英文');
  }
  finally {
    Zotero.Prefs.set('mineruLocal.language', 'zh-CN');
    credentials = original.credentials;
    request = original.request;
    window.alert = original.alert;
    window.confirm = original.confirm;
    chooseExportFolder = original.chooseExportFolder;
  }
}
