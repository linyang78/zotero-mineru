let collectionWatcher;
const collectionDialogs = new Set();

function collectionRules() {
  const data = JSON.parse(setting('collectionRules') || '{}');
  if (!data || Array.isArray(data) || typeof data !== 'object' || !Object.entries(data).every(([key, rule]) =>
    /^[A-Z0-9]{8}$/.test(key) && ['', 'standard', 'advanced'].includes(rule?.tier)
    && ['', 'interactive', 'normal', 'batch'].includes(rule.priority) && typeof rule.auto === 'boolean')) {
    throw new Error(tr('分类设置损坏，已暂停自动识别。', 'Invalid collection settings. Automatic parsing paused.'));
  }
  return data;
}

function collectionRuleFor(source, preferred, automatic = false) {
  if (source.libraryID !== Zotero.Libraries.userLibraryID || source.deleted || !setting('collectionRules')) return null;
  try {
    const owner = source.parentID ? Zotero.Items.get(source.parentID) : source;
    if (!owner || owner.deleted) return null;
    const rules = collectionRules();
    const keys = owner.getCollections().map(id => Zotero.Collections.get(id))
      .filter(c => c && !c.deleted && c.libraryID === source.libraryID && rules[c.key]
        && (!automatic || rules[c.key].auto)).map(c => c.key).sort();
    const key = preferred?.libraryID === source.libraryID && keys.includes(preferred.key) ? preferred.key : keys[0];
    return key ? { key, ...rules[key] } : null;
  }
  catch { return null; }
}

function scheduleCollectionJobs(watcher) {
  if (watcher !== collectionWatcher || !watcher.pending.size || watcher.running || watcher.timer) return;
  watcher.timer = Components.classes['@mozilla.org/timer;1'].createInstance(Components.interfaces.nsITimer);
  watcher.timer.initWithCallback(() => {
    watcher.timer = null;
    runCollectionJobs(watcher);
  }, 1500, Components.interfaces.nsITimer.TYPE_ONE_SHOT);
}

function automaticRuleAllowed(source, batch) {
  return !!menuID && !!collectionWatcher?.id && batch.observer === collectionWatcher.id
    && batch.automatic === true && batch.cloud === false && source.id === batch.sourceID
    && !source.deleted && source.getFilePath() === batch.expectedPath && !linked(source)
    && collectionRuleFor(source, null, true)?.key === batch.ruleKey;
}

async function runCollectionJobs(watcher) {
  if (watcher !== collectionWatcher || watcher.running || !menuID) return;
  watcher.running = true;
  try {
    for (const [id, job] of [...watcher.pending]) {
      if (watcher !== collectionWatcher || !menuID) break;
      if (!watcher.pending.has(id)) continue;
      watcher.pending.delete(id);
      try {
        const source = Zotero.Items.get(id);
        if (!source || source.key !== job.key || linked(source)) continue;
        const rule = collectionRuleFor(source, null, true);
        if (!rule || rule.key !== job.collection) continue;
        const path = source.getFilePath();
        if (job.path && job.path !== path) continue;
        if (path) {
          if (!/^[a-z]:\\.+\.(pdf|caj)$/i.test(path)) continue;
          storageLocal(path);
        }
        const version = await fileVersion(path);
        if (watcher !== collectionWatcher || !menuID) return;
        if (busy || !version || path !== job.path || version !== job.version) {
          job.path = path;
          job.version = version;
          if (++job.attempts < 10) watcher.pending.set(id, job);
          else watcher.failed++;
          continue;
        }
        // Once submitted, never replay an ambiguous response or share a manual batch's lease.
        const batch = {
          automatic: true, monitor: true, cloud: false, expectedVersion: version,
          expectedPath: path, sourceID: id, observer: watcher.id, ruleKey: rule.key,
          tier: rule.tier || (setting('tier') === 'standard' ? 'standard' : 'advanced'),
          priority: rule.priority || 'batch'
        };
        if (automaticRuleAllowed(source, batch) && await recognize(source, batch)) watcher.completed++;
      }
      catch { watcher.failed++; }
    }
  }
  finally {
    watcher.running = false;
    scheduleCollectionJobs(watcher);
  }
}

function detachCollectionWatcher() {
  const watcher = collectionWatcher;
  collectionWatcher = null;
  if (!watcher) return;
  watcher.timer?.cancel();
  watcher.pending.clear();
  if (watcher.id) Zotero.Notifier.unregisterObserver(watcher.id);
}

async function startCollectionRules() {
  if (collectionWatcher) return;
  const watcher = { pending: new Map(), seen: new Set(), completed: 0, failed: 0 };
  try {
    if (!Object.values(collectionRules()).some(rule => rule.auto)) return;
    collectionWatcher = watcher;
    // Zotero allocates increasing item IDs. Ignore old items even if an add event is replayed.
    const last = await Zotero.DB.valueQueryAsync('SELECT COALESCE(MAX(itemID), 0) FROM items');
    if (watcher !== collectionWatcher) return;
    if (!Number.isSafeInteger(last)) throw new Error();
    watcher.notify = (event, type, ids) => {
      if (watcher !== collectionWatcher || type !== 'item') return;
      for (const value of ids) {
        const id = Number(value);
        if (event === 'trash' || event === 'delete') watcher.pending.delete(id);
        if (event !== 'add' || !Number.isSafeInteger(id) || id <= last || watcher.seen.has(id)) continue;
        try {
          const source = Zotero.Items.get(id);
          if (!source?.isFileAttachment() || !/\.(pdf|caj)$/i.test(source.attachmentFilename)) continue;
          const rule = collectionRuleFor(source, null, true);
          if (!rule) continue;
          watcher.seen.add(id);
          watcher.pending.set(id, { key: source.key, collection: rule.key, path: source.getFilePath(), attempts: 0 });
        }
        catch { watcher.failed++; }
      }
      scheduleCollectionJobs(watcher);
    };
    watcher.id = Zotero.Notifier.registerObserver(watcher, ['item'], 'mineru-local-auto');
  }
  catch {
    if (watcher === collectionWatcher) detachCollectionWatcher();
    Zotero.debug('MinerU automatic parsing disabled: collection rules unavailable.');
  }
}

function stopCollectionRules() {
  detachCollectionWatcher();
  for (const dialog of collectionDialogs) dialog.close();
  collectionDialogs.clear();
}

function showCollectionRules(window) {
  const existing = window.document.getElementById('mineru-collection-rules');
  if (existing?.open) return existing;
  const collection = window.ZoteroPane.getSelectedCollection();
  if (!collection || collection.libraryID !== Zotero.Libraries.userLibraryID || collection.deleted) {
    window.alert(tr('请先在个人文库中选择一个分类。', 'Select a collection in your personal library first.'));
    return;
  }
  let rules;
  try { rules = collectionRules(); }
  catch {
    window.alert(tr('分类设置损坏，无法保存。', 'Invalid collection settings. Cannot save changes.'));
    return;
  }
  const key = collection.key;
  const dialog = window.MozXULElement.parseXULToFragment(
    '<dialog xmlns="http://www.w3.org/1999/xhtml" id="mineru-collection-rules" aria-labelledby="mcr-heading">' +
    '<style>' +
    '#mineru-collection-rules { max-width:min(480px,88vw); padding:20px; border:1px solid GrayText; border-radius:10px;' +
    'color:CanvasText; background:Canvas; font:menu; font-size:14px; overflow-wrap:anywhere; }' +
    '#mineru-collection-rules h2 { margin:0 0 12px; font-size:18px; }' +
    '#mineru-collection-rules p { line-height:1.55; }' +
    '#mineru-collection-rules select { padding-inline-end:26px; }' +
    '#mineru-collection-rules label { display:block; margin:10px 0; }' +
    '#mineru-collection-rules footer { display:flex; justify-content:end; gap:10px; }' +
    '</style>' +
    '<h2 id="mcr-heading" data-en="MinerU collection rules">MinerU 分类规则</h2>' +
    '<strong id="mcr-name"></strong>' +
    '<label><span data-en="Local quality">本地精度</span> <select id="mcr-tier">' +
    '<option value="" data-en="Use global setting">跟随全局</option><option value="advanced">Advanced</option>' +
    '<option value="standard">Standard</option></select></label>' +
    '<label><span data-en="Queue priority">排队优先级</span> <select id="mcr-priority">' +
    '<option value="" data-en="Default">默认</option><option value="interactive" data-en="High">高</option>' +
    '<option value="normal" data-en="Normal">普通</option><option value="batch" data-en="Background">后台</option>' +
    '</select></label>' +
    '<label><input id="mcr-auto" type="checkbox"/> <span data-en="Parse new PDF and CAJ attachments locally">新增 PDF 和 CAJ 附件时自动本地识别</span></label>' +
    '<p data-en="Only direct members qualify. Manual parsing prefers the selected collection. Otherwise the first applicable collection key wins. Global GPU settings stay unchanged.">仅适用于直接所属分类。手动识别优先当前分类，其他情况按分类键顺序取首条适用规则。全局 GPU 设置保持不变。</p>' +
    '<p id="mcr-status" role="status"></p>' +
    '<footer><button id="mcr-cancel" data-en="Cancel">取消</button><button id="mcr-save" data-en="Save">保存</button></footer>' +
    '</dialog>').firstElementChild;
  const field = name => dialog.querySelector('#mcr-' + name);
  const before = setting('collectionRules');
  const rule = rules[key];
  localize(dialog);
  field('name').textContent = collection.name;
  field('tier').value = rule?.tier || '';
  field('priority').value = rule?.priority || '';
  field('auto').checked = !!rule?.auto;
  if (collectionWatcher) {
    const { completed, failed } = collectionWatcher;
    field('status').textContent = tr('本次自动识别完成 ', 'Auto-parsed this session ') + completed
      + tr('，未完成 ', ', incomplete ') + failed;
  }
  field('cancel').onclick = () => dialog.close();
  field('save').onclick = async () => {
    const next = { tier: field('tier').value, priority: field('priority').value, auto: field('auto').checked };
    const valid = () => !collection.deleted && window.ZoteroPane.getSelectedCollection()?.id === collection.id
      && before === setting('collectionRules');
    if (next.auto && !window.confirm(collection.name + '\n\n' + tr(
      '只在本机 GPU 识别此分类今后新增的本地 PDF 和 CAJ。不会扫描旧文献，不调用云端或上传。关闭后已提交的任务仍可能完成。确认启用？',
      'Use the local GPU for new local PDF and CAJ attachments in this collection? Existing items are skipped. No cloud parsing or uploads. Submitted jobs may finish after you turn this off.'))) return;
    if (!valid()) {
      field('status').textContent = tr('分类或设置已变化，请重新打开。', 'Collection or settings changed. Reopen this dialog.');
      return;
    }
    if (!next.tier && !next.priority && !next.auto) delete rules[key];
    else rules[key] = next;
    const previous = collectionWatcher;
    const waiting = [...(previous?.pending || [])];
    Zotero.Prefs.set('mineruLocal.collectionRules', JSON.stringify(rules));
    detachCollectionWatcher();
    await startCollectionRules();
    if (!menuID) return;
    const failed = Object.values(rules).some(r => r.auto) && !collectionWatcher?.id;
    if (failed) {
      Zotero.Prefs.set('mineruLocal.collectionRules', before);
      await startCollectionRules();
    }
    if (previous && collectionWatcher) {
      collectionWatcher.completed = previous.completed;
      collectionWatcher.failed = previous.failed;
      for (const [id, job] of waiting) {
        if (failed || job.collection !== key || next.auto) collectionWatcher.pending.set(id, job);
      }
      scheduleCollectionJobs(collectionWatcher);
    }
    if (failed) {
      field('status').textContent = tr('无法启动监听，已恢复原设置。', 'Could not observe new items. Previous settings restored.');
      return;
    }
    dialog.close();
  };
  dialog.onclose = () => { collectionDialogs.delete(dialog); dialog.remove(); };
  collectionDialogs.add(dialog);
  window.document.documentElement.append(dialog);
  dialog.showModal();
  return dialog;
}
