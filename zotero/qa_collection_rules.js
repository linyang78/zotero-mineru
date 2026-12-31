async function qaCollectionRules(window, root, check) {
  if (PathUtils.profileDir !== PathUtils.join(root, 'profile')) throw new Error('Wrong test profile');
  const original = { request, credentials, nlm, scheduleCollectionJobs, busy, alert:window.alert,
    confirm:window.confirm, selected:window.ZoteroPane.getSelectedCollection };
  const prefs = ['tier', 'storageMode', 'language', 'collectionRules'].map(k => [k, setting(k)]);
  const folder = PathUtils.join(root, 'collection-rules');
  await IOUtils.makeDirectory(folder);
  const addCollection = async name => {
    const collection = new Zotero.Collection();
    collection.name = name;
    await collection.saveTx();
    return collection;
  };
  const main = await addCollection('QA <b>测试</b>'), other = await addCollection('QA secondary');
  const parent = new Zotero.Item('journalArticle');
  parent.setField('title', 'Synthetic article');
  parent.setCollections([main.id]);
  await parent.saveTx();
  const add = async (name, options = { parentItemID:parent.id }) => {
    const file = PathUtils.join(folder, name);
    await IOUtils.writeUTF8(file, 'synthetic sample ' + name);
    return Zotero.Attachments.linkFromFile({ file, ...options, contentType:'application/octet-stream' });
  };
  const wait = async fn => {
    for (let i = 0; i < 300; i++) {
      if (fn()) return;
      await Zotero.Promise.delay(20);
    }
    throw new Error('Collection rules timeout');
  };
  const calls = [];
  let selected = main, consent = false, prompt, alerts = 0, external = 0;
  try {
    stopCollectionRules();
    window.alert = () => { alerts++; };
    window.confirm = text => { prompt = text; return consent; };
    window.ZoteroPane.getSelectedCollection = () => selected;
    Zotero.Prefs.set('mineruLocal.language', 'zh-CN');
    Zotero.Prefs.set('mineruLocal.collectionRules', '');
    Zotero.Prefs.set('mineruLocal.tier', 'advanced');
    Zotero.Prefs.set('mineruLocal.storageMode', 'internal');
    nlm = async () => { external++; throw new Error('Unexpected Notebook call'); };
    const auth = batch => {
      batch.scheduler = true;
      batch.edition = 'local';
      return 'synthetic';
    };
    credentials = auth;
    request = async (route, token, path, priority, provider, tier) => {
      if (route !== '/jobs' || provider || token !== 'synthetic') {
        external++;
        throw new Error('Unexpected service call');
      }
      calls.push({path, priority, tier});
      const markdown = PathUtils.join(folder, 'result-' + calls.length + '.md');
      await IOUtils.writeUTF8(markdown, 'Synthetic Markdown');
      return { id:'qa-local', status:'done', provider:'local', markdown };
    };
    await startCollectionRules();
    const older = await add('older.pdf');
    check(!collectionWatcher && !collectionRuleFor(older), 'CR01', '默认关闭，已有项目不入队');
    selected = {libraryID:-1};
    showCollectionRules(window);
    check(alerts === 1 && !window.document.getElementById('mineru-collection-rules'), 'CR02', '群组库不可设置自动识别');
    selected = main;
    const dialog = showCollectionRules(window);
    const field = name => dialog.querySelector('#mcr-' + name);
    check(dialog === showCollectionRules(window) && !field('auto').checked && !field('name').querySelector('b'),
      'CR03', '单窗口仅显示一个面板，分类名按文本显示');
    field('tier').value = 'standard';
    field('priority').value = 'normal';
    field('auto').checked = true;
    field('save').click();
    check(prompt.includes(main.name) && !collectionWatcher && !setting('collectionRules'),
      'CR04', '未确认不会保存或启用自动识别');
    consent = true;
    field('save').click();
    await wait(() => collectionWatcher?.id && !dialog.open);
    const watcher = collectionWatcher;
    await startCollectionRules();
    const local = collectionRuleFor(older);
    check(watcher === collectionWatcher && local.tier === 'standard' && local.priority === 'normal'
      && setting('tier') === 'advanced', 'CR05', '规则作用于父项所在分类，不覆盖全局精度或重复注册');
    watcher.notify('add','item',[older.id]);
    watcher.notify('modify','item',[older.id]);
    check(!watcher.pending.size && !calls.length, 'CR06', '重播旧添加事件、修改旧文献均不会触发识别');
    const fresh = await add('new.pdf');
    await wait(() => watcher.completed === 1);
    check(calls.length === 1 && calls[0].tier === 'standard' && calls[0].priority === 'normal'
      && linked(fresh)?.isLinkedFileAttachment() && !external, 'CR07', '新增附件稳定后只提交一次本地任务，自动附件保持链接');
    scheduleCollectionJobs = () => {};
    const step = () => runCollectionJobs(watcher);
    const later = await add('later.CAJ', {collections:[main.id]});
    await add('outside.pdf', {collections:[other.id]});
    await add('skip.txt');
    watcher.notify('add','item',[fresh.id]);
    await step();
    await IOUtils.writeUTF8(later.getFilePath(), 'file grew after a copy');
    await step();
    check(calls.length === 1 && watcher.pending.size === 1, 'CR08', '忽略其他分类和非论文附件，文件变化后重新等待');
    busy = true;
    await step();
    busy = false;
    await step();
    check(calls.length === 2 && calls.at(-1).path === later.getFilePath() && linked(later),
      'CR09', '手动批次结束后继续独立 CAJ 附件');
    const dropped = await add('removed.pdf');
    watcher.notify('trash', 'item', [dropped.id]);
    const blocked = await add('busy.pdf');
    busy = true;
    for (let i = 0; i < 12; i++) await step();
    busy = false;
    check(!watcher.pending.size && !linked(blocked) && calls.length === 2, 'CR10', '模拟回收站通知，移除项目和超过等待上限的任务均不识别');
    const offline = await add('cloud-only.pdf');
    credentials = batch => { auth(batch); batch.edition = 'cloud'; return 'synthetic'; };
    await step();
    await step();
    check(!linked(offline) && calls.length === 2 && !external, 'CR15', '轻量版不会自动改为云端解析');
    credentials = auth;
    await add('outdated.pdf');
    await step();
    credentials = batch => { stopCollectionRules(); return auth(batch); };
    await step();
    check(!collectionWatcher && calls.length === 2 && !external,
      'CR11', '连接期间关闭监听会使旧任务失效，绝不调用云端或笔记本');
    credentials = auth;
    await startCollectionRules();
    const replacement = collectionWatcher;
    const oldEvent = await add('before shutdown.pdf');
    stopCollectionRules();
    await startCollectionRules();
    replacement.notify('add','item',[oldEvent.id]);
    collectionWatcher.notify('add','item',[oldEvent.id]);
    check(!replacement.pending.size && !collectionWatcher.pending.size, 'CR12', '重启后旧监听器与旧事件均失效');
    const both = await add('both.pdf', {collections:[main.id, other.id]});
    const rules = collectionRules();
    rules[other.key] = {tier:'advanced', priority:'interactive', auto:false};
    Zotero.Prefs.set('mineruLocal.collectionRules', JSON.stringify(rules));
    check(collectionRuleFor(both, other).priority === 'interactive' && collectionRuleFor(both, main).priority === 'normal'
      && collectionRuleFor(both, null, true).key === main.key, 'CR13', '多分类手动识别优先当前分类，自动只选择获准分类');
    selected = other;
    const change = showCollectionRules(window);
    change.querySelector('#mcr-tier').value = 'standard';
    change.querySelector('#mcr-save').click();
    await wait(() => !change.open);
    check(collectionWatcher.pending.has(both.id), 'CR16', '编辑其他分类不清空已获准的等待任务');
    selected = main;
    Zotero.Prefs.set('mineruLocal.language', 'en');
    const disable = showCollectionRules(window);
    disable.querySelector('#mcr-auto').checked = false;
    disable.querySelector('#mcr-save').click();
    await wait(() => !disable.open);
    check(!collectionWatcher && disable.querySelector('#mcr-heading').textContent.includes('collection')
      && !external && calls.length === 2, 'CR14', '英文界面关闭最后一条自动规则，取消未执行任务');
    Zotero.Prefs.set('mineruLocal.storageMode', 'linked');
    await recognize(both, {collection:other, priority:'batch'});
    check(calls.length === 3 && calls.at(-1).tier === 'standard' && calls.at(-1).priority === 'interactive'
      && setting('tier') === 'advanced', 'CR17', '手动识别只为当前附件应用精度与排队优先级');
  }
  finally {
    stopCollectionRules();
    ({ request, credentials, nlm, scheduleCollectionJobs, busy } = original);
    window.alert = original.alert;
    window.confirm = original.confirm;
    window.ZoteroPane.getSelectedCollection = original.selected;
    for (const [key, value] of prefs) Zotero.Prefs.set('mineruLocal.' + key, value);
    await startCollectionRules();
  }
}
