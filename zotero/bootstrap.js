const SERVICE = 'http://127.0.0.1:18765';
const MARKER = /^MinerU Markdown \[([A-Z0-9]{8})\] /;
let menuID, toolsMenuID, cloudBatch, busy = false;
const PANE = 'mineru-local-settings';

async function startup({ id }) {
  if (setting('service')) request('/health').catch(() => {});
  function command(label, en, action) {
    return {
      menuType: 'menuitem',
      onShowing(_, { menuElem, setEnabled, items }) {
        menuElem.setAttribute('label', tr(label, en));
        setEnabled(!busy && items.length > 0);
      },
      onCommand(event, { items }) {
        if (action === 'formats') return showFormatExport(event.target.ownerGlobal,items);
        if (action === 'workspace') return showWorkspace(event.target.ownerGlobal, items);
        return run(event.target.ownerGlobal, items, action);
      }
    };
  }
  menuID = Zotero.MenuManager.registerMenu({
    menuID: 'mineru-local-actions', pluginID: id, target: 'main/library/item',
    menus: [command('MinerU 识别 PDF / CAJ（本地，跳过已有）', 'MinerU: Parse PDF / CAJ Locally (Skip Existing)', 'recognize'),
            command('MinerU 导出 Markdown 和图片…', 'MinerU: Export Markdown and Images…', 'export'),
            command('MinerU 上传到 Gemini Notebook…', 'MinerU: Upload to Gemini Notebook…', 'notebook'),
            command('MinerU 官方云端识别 PDF / CAJ…', 'MinerU: Parse PDF / CAJ in the Cloud…', 'cloud'),
            command('MinerU PDF 与 Markdown 对照…', 'MinerU: PDF and Markdown Workspace…', 'workspace'),
            command('MinerU 多格式导出…','MinerU: Export Documents…','formats')]
  });
  Zotero.MinerULocal = { initPreferences };
  await Zotero.PreferencePanes.register({
    id: PANE, pluginID: id, label: 'MinerU', src: 'preferences.xhtml',
    image: 'chrome://zotero/skin/20/universal/cog.svg'
  });
  toolsMenuID = Zotero.MenuManager.registerMenu({
    menuID: 'mineru-local-settings-menu', pluginID: id, target: 'main/menubar/tools',
    menus: [{
      menuType: 'menuitem',
      onShowing(_, { menuElem }) { menuElem.setAttribute('label', tr('MinerU PDF 与 Markdown 对照…', 'MinerU PDF and Markdown Workspace…')); },
      onCommand(event) { return showWorkspace(event.target.ownerGlobal); }
    }, {
      menuType: 'menuitem',
      onShowing(_, { menuElem }) { menuElem.setAttribute('label', tr('MinerU 与 Gemini Notebook 设置…', 'MinerU and Gemini Notebook Settings…')); },
      onCommand() { return Zotero.Utilities.Internal.openPreferences(PANE); }
    }, {
      menuType: 'menuitem',
      onShowing(_, { menuElem }) { menuElem.setAttribute('label', tr('MinerU 任务中心…', 'MinerU Task Center…')); },
      onCommand(event) { return showTaskCenter(event.target.ownerGlobal); }
    }, {
      menuType: 'menuitem',
      onShowing(_, {menuElem}) { menuElem.setAttribute('label', tr('MinerU 状态筛选…','MinerU Status Filter…')); },
      onCommand(event) { return showLibraryStatus(event.target.ownerGlobal); }
    }, {
      menuType: 'menuitem',
      onShowing(_, {menuElem}) { menuElem.setAttribute('label', tr('MinerU 本地论文知识库…','MinerU Local Research Library…')); },
      onCommand(event) { return showKnowledge(event.target.ownerGlobal); }
    }, {
      menuType: 'menuitem',
      onShowing(_, {menuElem}) { menuElem.setAttribute('label', tr('MinerU 分类规则…','MinerU Collection Rules…')); },
      onCommand(event) { return showCollectionRules(event.target.ownerGlobal); }
    }, {
      menuType: 'menuitem',
      onShowing(_, { menuElem }) { menuElem.setAttribute('label', tr('MinerU Markdown 存储…', 'MinerU Markdown Storage…')); },
      onCommand(event) { return showStorageDialog(event.target.ownerGlobal); }
    }, {
      menuType: 'menuitem',
      onShowing(_, {menuElem}) { menuElem.setAttribute('label', tr('MinerU 版本历史…', 'MinerU Version History…')); },
      onCommand(event) { return showHistory(event.target.ownerGlobal); }
    }, {
      menuType: 'menuitem',
      onShowing(_, { menuElem }) { menuElem.setAttribute('label', tr('MinerU 质量检查与局部识别…', 'MinerU Quality and Page Review…')); },
      onCommand(event) { return showReview(event.target.ownerGlobal); }
    }, {
      menuType: 'menuitem',
      onShowing(_, { menuElem, setEnabled }) {
        menuElem.setAttribute('label', tr('停止 MinerU 云端批次…', 'Stop MinerU Cloud Batch…'));
        setEnabled(!!cloudBatch && !cloudBatch.stop);
      },
      onCommand(event) {
        if (cloudBatch && event.target.ownerGlobal.confirm(tr('停止后续上传并取消本机等待？已上传的任务可能继续计费。',
          'Stop further uploads and cancel local waiting? Uploaded jobs may still incur charges.'))) cloudBatch.stop = true;
      }
    }]
  });
  await registerColumns(id);
  await registerReaderSidebar(id);
  await startCollectionRules();
}

function shutdown() {
  stopCollectionRules();
  unregisterReaderSidebar();
  unregisterColumns();
  libraryStatusDialog?.close();
  knowledgeDialog?.close();
  for (const dialog of formatDialogs) dialog.close();
  endBatchLease();
  taskDialog?.close();
  storageDialog?.close();
  historyDialog?.close();
  reviewDialog?.close();
  workspaceDialog?.close();
  notebookDialog?.close();
  if (toolsMenuID) Zotero.MenuManager.unregisterMenu(toolsMenuID);
  delete Zotero.MinerULocal;
  if (menuID) Zotero.MenuManager.unregisterMenu(menuID);
  menuID = null;
}

function install() {}
function uninstall() {}
function onMainWindowLoad() {}
function onMainWindowUnload() {}

function children(item) {
  return Zotero.Items.get(item.getAttachments());
}

function sourceKey(item) {
  return item && item.isFileAttachment() && !item.deleted && /\.md$/i.test(item.attachmentFilename)
    && (item.isLinkedFileAttachment() || item.attachmentLinkMode === Zotero.Attachments.LINK_MODE_IMPORTED_FILE)
    && item.getField('title').match(MARKER)?.[1];
}

function linked(source) {
  const candidates = source.parentID
    ? children(Zotero.Items.get(source.parentID))
    : source.relatedItems.map(key => Zotero.Items.getByLibraryAndKey(source.libraryID, key));
  return candidates.find(item => sourceKey(item) === source.key);
}

function selection(items, exporting) {
  const result = new Map();
  for (const item of items) {
    if (item.deleted) continue;
    for (const file of item.isRegularItem() ? children(item) : [item]) {
      if (file.deleted || !file.isFileAttachment()) continue;
      if (/\.(pdf|caj)$/i.test(file.attachmentFilename)) {
        if (!exporting) result.set(file.id, file);
        else if (!item.isRegularItem()) {
          const md = linked(file);
          if (md) result.set(md.id, md);
        }
      }
      else if (exporting && sourceKey(file)) result.set(file.id, file);
    }
  }
  return [...result.values()];
}

class ServiceError extends Error {}
class OfflineError extends ServiceError {}

async function request(route, token, path, priority, provider, tier) {
  const headers = token ? { Authorization: 'Bearer ' + token } : {};
  if (path) headers['Content-Type'] = 'application/json';
  const xhr = await Zotero.HTTP.request(path ? 'POST' : 'GET', SERVICE + route, {
    headers, body: path ? JSON.stringify({ path, priority, provider,
      tier: !provider && (tier || setting('tier')) === 'standard' ? 'standard' : undefined }) : undefined, logBodyLength: 0,
    responseType: 'json', successCodes: false, anon: true, dontCache: true,
    followRedirects: false, timeout: route === '/health' ? 3000 : 30000, errorDelayMax: 0
  }).catch(() => null);
  if (!xhr?.status) throw new OfflineError(tr('连不上本地服务，请检查组件或运行 start.cmd。', 'Cannot reach MinerU. Check Components or run start.cmd.'));
  if (xhr.status === 401 || xhr.status === 403) throw new ServiceError(tr('本地令牌无效，请重启服务。', 'Invalid local token. Restart the service.'));
  if (xhr.status === 503) throw new ServiceError(serviceText(xhr.response?.detail) || tr('本地服务暂不可用。', 'Local service unavailable.'));
  if (xhr.status < 200 || xhr.status >= 300) {
    throw new Error(serviceText(xhr.response?.detail) || 'HTTP ' + xhr.status);
  }
  if (!xhr.response) throw new ServiceError(tr('本地服务没有返回有效的 JSON。', 'The local service returned invalid JSON.'));
  return xhr.response;
}

function supportedService(info) {
  const version = info?.scheduler?.server_version;
  return (info?.engine === 'lmdeploy' || (info?.engine === 'cloud' && info.edition === 'cloud' && info.api_version === 1))
    && (info.api_version === undefined || info.api_version === 1)
    && typeof info.gpu === 'string' && !!info.gpu
    && (!version || (typeof version === 'string' && Services.vc.compare(version, '1.7.0') >= 0));
}

async function validateService(info) {
  if (!supportedService(info)) throw new ServiceError(tr('端口被占用或服务不兼容，请检查 18765 端口与组件版本。',
    'Port 18765 is busy or the service is incompatible. Check the port and component versions.'));
  if (setting('service')) {
    const file = PathUtils.join(setting('service'), '.local', 'installation-id');
    const expected = (await IOUtils.readUTF8(file).catch(() => '')).trim();
    if ((expected || info.api_version === 1) && (!expected || info.install_id !== expected)) throw new ServiceError(tr('运行中的服务来自其他目录，请核对安装位置。',
      'The running service belongs to another installation. Check the install folder.'));
  }
  return info;
}

let batchLease;
async function endBatchLease() {
  const lease = batchLease;
  if (!lease) return;
  batchLease = null;
  lease.window.clearInterval(lease.timer);
  await lease.send(false).catch(() => {});
}

async function beginBatchLease(token) {
  const window = Zotero.getMainWindow();
  const client_id = 'zotero-' + Zotero.Utilities.randomString(24);
  async function send(active) {
    const xhr = await Zotero.HTTP.request('POST', SERVICE + '/heartbeat', {
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({client_id, active}), anon: true, logBodyLength: 0,
      successCodes: false, followRedirects: false, timeout: 3000, errorDelayMax: 0
    }).catch(() => null);
    if (xhr?.status !== 200) throw new ServiceError(tr('服务连接或鉴权失败，请检查本机服务。', 'Cannot authenticate with the local service. Check the installation.'));
  }
  await send(true);
  const timer = window.setInterval(async () => {
    try { await validateService(await request('/health')); if (batchLease?.send === send) await send(true); }
    catch { window.clearInterval(timer); }
  }, 30000);
  batchLease = { window, timer, send };
}

async function credentials(batch = {}) {
  let info;
  try { info = await request('/health'); }
  catch (error) {
    if (!(error instanceof OfflineError) || !setting('service')) throw error;
    info = await startManagedService();
  }
  const { status, scheduler, cloud } = info;
  if (status === 'stopping') throw new ServiceError(tr('本地服务正在停止，稍后请重新运行 start.cmd。', 'The service is stopping. Run start.cmd again once it has stopped.'));
  if (status !== 'ok') throw new ServiceError(tr('本地服务尚未就绪。', 'The local service is not ready.'));
  if (batch.cloud && cloud?.model !== 'vlm') throw new ServiceError(tr('当前服务不支持官方云端，请启动新版服务。', 'The local service does not support MinerU Cloud. Start the latest version.'));
  await validateService(info);
  batch.edition = info.edition;
  batch.serviceVersion = scheduler?.server_version;
  batch.caj = info.caj;
  batch.scheduler = !!scheduler;
  const home = Services.dirsvc.get('Home', Components.interfaces.nsIFile).path;
  const token = await IOUtils.readUTF8(PathUtils.join(home, '.mineru-local', 'token')).catch(() => '');
  if (!token.trim()) throw new ServiceError(tr('未找到本地令牌，请先运行 start.cmd。', 'Local token missing. Run start.cmd first.'));
  if (busy && !batch.monitor && info.api_version === 1 && !batchLease) await beginBatchLease(token.trim());
  return token.trim();
}

async function taskRequest(route, body) {
  if (route === '/health' && !body) return validateService(await request(route));
  const session = {monitor:true};
  const token = await credentials(session);
  if (route === '/pages' && body?.region &&
      (session.edition === 'cloud' || !session.serviceVersion || Services.vc.compare(session.serviceVersion, '2.1.0') < 0)) {
    throw new ServiceError(tr('框选公式需要本地 GPU 服务 2.1.0 或更高版本。', 'Region parsing requires local GPU service 2.1.0 or later.'));
  }
  if (route === '/semantic' && (!session.serviceVersion || Services.vc.compare(session.serviceVersion, '3.0.0') < 0)) {
    throw new ServiceError(tr('语义检索需要 3.0.0 或更高版本的本机服务。','Semantic search requires local service 3.0.0 or later.'));
  }
  const xhr = await Zotero.HTTP.request(body ? 'POST' : 'GET', SERVICE + route, {
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body), logBodyLength: 0, responseType: 'json', successCodes: false,
    anon: true, dontCache: true, followRedirects: false, timeout: 60000, errorDelayMax: 0
  }).catch(() => null);
  if (route === '/semantic' && xhr?.status !== 200) throw new ServiceError(tr(
    '本机语义检索不可用。请检查服务、models/semantic 下的 E5 模型和 CPU 运行依赖。仍可使用全文和公式检索。',
    'Local semantic search unavailable. Check the service, E5 files in models/semantic and CPU dependencies. Text and formula search remain available.'));
  if (route === '/pages' && xhr?.status === 404) throw new ServiceError(tr('局部识别需要服务 1.15.0 或更高版本。', 'Page parsing requires service 1.15.0 or later.'));
  if (xhr?.status === 404) throw new ServiceError(tr('请检查任务是否存在，任务中心需要服务 1.12.0 或更高版本。',
    'Check that the job exists. Task Center requires service 1.12.0 or later.'));
  if (xhr?.status !== 200 || !xhr.response) throw new ServiceError(
    serviceText(xhr?.response?.detail) || tr('未确认操作结果，请刷新任务列表。', 'Result unconfirmed. Refresh the job list.'));
  return xhr.response;
}

async function fileVersion(path) {
  if (!path) return null;
  const stat = await IOUtils.stat(path).catch(() => null);
  return stat?.type === 'regular' && stat.size > 0 ? stat.size + ':' + stat.lastModified : null;
}

function priorityFor(count) {
  return count === 1 ? 'interactive' : count < 4 ? 'normal' : 'batch';
}

async function submitRecognition(source, batch) {
  if (source.libraryID !== Zotero.Libraries.userLibraryID) {
    throw new Error(tr('Zotero 仅允许在个人文库添加链接附件。', 'Linked attachments require your personal Zotero library.'));
  }
  const old = linked(source);
  if (batch.automatic && old) return false;
  const oldPath = old?.getFilePath();
  if (old && await fileVersion(await old.getFilePathAsync())) return false;
  if (old && (old.isStoredFileAttachment() || (await storageRecords()).records[old.key]?.previous)) {
    throw new Error(tr('迁移后的附件缺失，请先下载或在工具菜单的 Markdown 存储中预览修复。',
      'Migrated attachment missing. Download it or preview a repair in Tools → MinerU Markdown Storage.'));
  }
  const path = await source.getFilePathAsync();
  const version = await fileVersion(path);
  if (!version) throw new Error(tr('源文件缺失或为空，请先下载。', 'Source file missing or empty. Download it first.'));
  batch.token ??= await credentials(batch);
  if (batch.stop) return false;
  if (batch.edition === 'cloud' && !batch.cloud) {
    throw new ServiceError(tr('轻量版仅支持明确选择的官方云端识别。本次未上传。', 'Cloud-only installation. Choose MinerU Cloud explicitly. Nothing was uploaded.'));
  }
  if (batch.caj === false && /\.caj$/i.test(path)) throw new Error(serviceText('请先安装 CAJ 转换器。'));
  if (!menuID || source.deleted || source.getFilePath() !== path) throw new Error(tr('插件已停用或源附件已更改，请重试。', 'The plugin was disabled or the attachment changed. Try again.'));
  if (batch.cloud) {
    const approved = batch.approved.get(source.id);
    if (!approved || approved.path !== path || approved.version !== version || await fileVersion(path) !== version) {
      throw new Error(tr('确认后源文件已变化，已取消这份上传。', 'File changed after confirmation. Upload canceled.'));
    }
  }
  const rule = batch.cloud || batch.automatic ? null : collectionRuleFor(source, batch.collection);
  if (batch.automatic && (batch.cloud || await fileVersion(path) !== batch.expectedVersion ||
      !automaticRuleAllowed(source,batch))) return false;
  const priority = rule?.priority || batch.priority || 'interactive';
  const job = await request('/jobs', batch.token, path, batch.scheduler ? priority : undefined,
    batch.cloud ? 'cloud' : undefined, batch.tier || rule?.tier);
  if (!(typeof job.id === 'string' && job.id.trim()) && !Number.isSafeInteger(job.id)) {
    throw new ServiceError(tr('没有收到有效的任务编号。', 'The service returned an invalid task ID.'));
  }
  return { source, path, version, old, oldPath, job };
}

async function checkRecognition(task, batch) {
  const { source, path, version, old, oldPath, job } = task;
  let state = job;
  if (task.nextPoll || state.status === undefined) {
    const delay = (task.nextPoll ?? 0) - Date.now();
    if (delay > 0) await Zotero.Promise.delay(Math.min(delay, 1000));
    if (!menuID) throw new ServiceError(tr('插件已停用。', 'Plugin disabled.'));
    state = await request('/jobs/' + encodeURIComponent(job.id), batch.token);
    if (state.id !== undefined && state.id !== job.id) throw new ServiceError(tr('识别任务编号不匹配。', 'Task ID mismatch.'));
  }
  if ((state.provider ?? 'local') !== (batch.cloud ? 'cloud' : 'local')
      && !(state.status === 'done' && state.cached === true)) {
    throw new ServiceError(tr('识别方式与请求不匹配。', 'The returned processing mode does not match the request.'));
  }
  if (state.status === 'queued' || state.status === 'running') {
    const position = Number.isSafeInteger(state.position) && state.position > 0
      ? tr('（第 ' + state.position + ' 位）', ' (#' + state.position + ')') : '';
    task.running = state.status === 'running';
    const details = [task.running ? tr('识别中', 'Parsing') : tr('排队中', 'Queued') + position];
    if (typeof state.wait_reason === 'string') details.push(serviceText(state.wait_reason.trim()));
    if (Number.isSafeInteger(state.pages) && state.pages > 0) details.push(state.pages + tr(' 页', state.pages === 1 ? ' page' : ' pages'));
    if (typeof state.document_type === 'string') details.push(serviceText(state.document_type.trim().slice(0, 12)));
    const seconds = state.estimate_seconds;
    if (Number.isFinite(seconds) && seconds > 0) {
      const duration = seconds < 120 ? Math.ceil(seconds) + tr(' 秒', ' s') : Math.round(seconds / 60) + tr(' 分钟', ' min');
      details.push(tr('预计识别 ' + duration + '（不含排队和冷启）', 'Est. ' + duration + ' (excluding queue and startup)'));
    }
    task.message = details.filter(Boolean).join(' · ');
    task.nextPoll = Date.now() + 1000;
    return null;
  }
  if (state.status === 'error') throw new Error(serviceText(state.error) || tr('识别失败。', 'Parsing failed.'));
  if (state.status !== 'done') throw new ServiceError(tr('未知的任务状态。', 'Unknown task status.'));
  if (batch.automatic && !automaticRuleAllowed(source,batch)) throw new ServiceError(
    tr('自动识别条件已变化，保留本机结果。', 'Automatic rules changed. The local result is retained.'));

  const file = state.markdown;
  if (typeof file !== 'string' || !/^[a-z]:[\\/].+\.md$/i.test(file) || !await fileVersion(file)) {
    throw new Error(tr('找不到本地 Markdown。', 'Local Markdown file not found.'));
  }
  if (!menuID || source.deleted || source.getFilePath() !== path || await fileVersion(path) !== version) {
    throw new Error(tr('插件已停用或源附件已更改，请重试。', 'The plugin was disabled or the attachment changed. Try again.'));
  }
  if (linked(source) !== old || old?.getFilePath() !== oldPath
      || (oldPath && oldPath !== file && await fileVersion(oldPath))) {
    throw new Error(tr('识别期间 Markdown 关联已更改，已保留现有链接。', 'The Markdown attachment changed during parsing. Its current link was preserved.'));
  }
  if (old) {
    await old.relinkAttachmentFile(file);
    await registerStorage(source, old, state, batch.automatic);
    return state;
  }
  const md = await Zotero.Attachments.linkFromFile({
    file, contentType: 'text/markdown', charset: 'UTF-8',
    title: 'MinerU Markdown [' + source.key + '] ' + source.attachmentFilename,
    parentItemID: source.parentID || undefined,
    collections: source.parentID ? undefined : source.getCollections()
  });
  if (!source.parentID) {
    await Zotero.DB.executeTransaction(async () => {
      source.addRelatedItem(md);
      md.addRelatedItem(source);
      await source.save();
      await md.save();
    });
  }
  await registerStorage(source, md, state, batch.automatic);
  return state;
}

async function recognize(source, batch, report) {
  const task = await submitRecognition(source, batch);
  if (!task) return false;
  let state;
  do {
    state = await checkRecognition(task, batch);
    if (!state) report?.(task.message);
  } while (!state);
  batch.cached = state.cached === true;
  return true;
}

async function exportMarkdown(md, folder) {
  const path = await md.getFilePathAsync();
  if (!await fileVersion(path)) throw new Error(tr('Markdown 已丢失或为空，请重新识别。', 'Markdown missing or empty. Parse the source again.'));
  const name = md.getField('title').replace(MARKER, '').replace(/\.(pdf|caj)$/i, '');
  const stem = Zotero.File.truncateFileName(Zotero.File.getValidFileName(name), 80);
  const dir = Zotero.File.pathToFile(PathUtils.join(folder, stem + ' [' + sourceKey(md) + ']'));
  const images = PathUtils.join(PathUtils.parent(path), 'images');
  const hasImages = await IOUtils.exists(images);
  if (hasImages) {
    const assets = Zotero.File.pathToFile(images);
    if (!assets.isDirectory() || assets.isSymlink()) throw new Error(tr('images 不是本地图片目录。', 'The images path is not a local folder.'));
    if (assets.contains(dir)) throw new Error(tr('请选择原图片目录以外的导出位置。', 'Choose a destination outside the original images folder.'));
  }
  dir.createUnique(Components.interfaces.nsIFile.DIRECTORY_TYPE, 0o755);
  if (hasImages) {
    await IOUtils.copy(images, PathUtils.join(dir.path, 'images'), { recursive: true, noOverwrite: true });
  }
  await IOUtils.copy(path, PathUtils.join(dir.path, stem + '.md'), { noOverwrite: true });
  return true;
}

async function chooseExportFolder(window, title = tr('选择 Markdown 导出目录', 'Choose a Markdown export folder')) {
  const { FilePicker } = ChromeUtils.importESModule('chrome://zotero/content/modules/filePicker.mjs');
  const fp = new FilePicker();
  fp.init(window, title, fp.modeGetFolder);
  return await fp.show() === fp.returnOK ? fp.file : null;
}

async function run(window, items, action) {
  if (busy) return;
  busy = true;
  let progress;
  try {
    if (action === 'notebook') return await showNotebook(window, items);
    const exporting = action === 'export';
    const files = selection(items, exporting);
    if (!files.length) {
      window.alert(exporting ? tr('请先用 MinerU 识别所选论文。', 'Parse the selected papers with MinerU first.') : tr('没有选中含 PDF 或 CAJ 的条目。', 'Select items with a PDF or CAJ attachment.'));
      return;
    }
    const batch = { priority: priorityFor(files.length), cloud: action === 'cloud',
      collection:window.ZoteroPane?.getSelectedCollection?.() };
    if (batch.cloud) {
      batch.approved = new Map();
      const names = [];
      for (const source of files) {
        if (source.libraryID !== Zotero.Libraries.userLibraryID) continue;
        const existing = linked(source);
        if (existing && await fileVersion(await existing.getFilePathAsync())) continue;
        const path = await source.getFilePathAsync();
        const version = await fileVersion(path);
        if (version) {
          batch.approved.set(source.id, { path, version });
          names.push(source.attachmentFilename);
        }
      }
      if (!names.length) return window.alert(tr('没有需要上传的本机文件。已有结果会跳过，仅支持个人文库。', 'No local files need uploading. Existing results are skipped. Only personal libraries are supported.'));
      if (!window.confirm(tr('使用 MinerU 官方云端 VLM 识别这 ' + names.length + ' 份文件？',
        'Use MinerU Cloud VLM to parse the selected files (' + names.length + ')?') + '\n\n' +
        names.join('\n') + '\n\n' + tr('未命中缓存的文件将上传至 mineru.net，可能消耗额度。限 200 页、200 MB。CAJ 先在本机转为 PDF。可在工具菜单停止后续上传。请确认有权上传。取消不会发送文件。',
          'Uncached files will be uploaded to mineru.net and may use your quota. Limit per PDF is 200 pages and 200 MB. CAJ is converted locally first. Stop pending uploads from Tools. Confirm that you have permission to upload. Cancel to send nothing.'))) return;
      cloudBatch = batch;
    }
    const folder = exporting && await chooseExportFolder(window);
    if (exporting && !folder) return;
    progress = new Zotero.ProgressWindow({ window, closeOnClick: false });
    progress.show();
    const line = new progress.ItemProgress('attachment', tr('准备中…', 'Preparing…'));
    const label = exporting ? tr('导出', 'Export') : batch.cloud ? tr('官方云端识别', 'Cloud parsing') : tr('本地识别', 'Local parsing');
    const waiting = [];
    let ok = 0, skipped = 0, cached = 0, next = 0;
    const failures = [];
    // Keep GPU work in flight while linking each result serially in Zotero.
    while (next < files.length || waiting.length) {
      if (!menuID) return;
      if (batch.stop) {
        await Promise.allSettled(waiting.map(task => Zotero.HTTP.request('POST',
          SERVICE + '/jobs/' + encodeURIComponent(task.job.id) + '/cancel', {
            headers: { Authorization: 'Bearer ' + batch.token }, anon: true, followRedirects: false,
            timeout: 3000, errorDelayMax: 0
          })));
        failures.push(serviceText('已取消本地等待。已上传的云端任务可能继续计费，请在官网核对。'));
        break;
      }
      const poll = waiting.length && (next === files.length || waiting.length >= (batch.cloud ? 2 : batch.scheduler ? 4 : 1)
        || waiting[0].nextPoll <= Date.now());
      const active = waiting.find(t => t.running) || waiting[0];
      let task = poll ? waiting.shift() : null;
      const file = task ? task.source : files[next++];
      const completed = ok + skipped + failures.length;
      progress.changeHeadline('MinerU ' + label + tr(' · 已处理 ', ' · Processed ') + completed + '/' + files.length);
      if (active) line.setText(active.message + ' · ' + active.source.attachmentFilename);
      else line.setText(exporting ? file.getField('title') : file.attachmentFilename);
      line.setProgress(100 * completed / files.length);
      try {
        if (exporting) {
          await exportMarkdown(file, folder);
          ok++;
          continue;
        }
        task ??= await submitRecognition(file, batch);
        if (!task) {
          skipped++;
          continue;
        }
        const state = await checkRecognition(task, batch);
        if (!state) waiting.push(task);
        else {
          ok++;
          if (state.cached) cached++;
        }
      }
      catch (err) {
        failures.push(file.attachmentFilename + ' — ' + err.message);
        if (err instanceof ServiceError) break;
      }
    }
    line.setProgress(100);
    const reuse = cached ? tr('（复用缓存 ' + cached + '）', ' (' + cached + ' cached)') : '';
    line.setText(tr('成功 ', 'Completed ') + ok + reuse + tr('，已有 ', ', skipped ') + skipped + tr('，未完成 ', ', incomplete ') + (files.length - ok - skipped));
    progress.changeHeadline('MinerU ' + label + tr('结束', ' complete'));
    if (failures.length && menuID) window.alert(failures.slice(0, 8).join('\n') + (failures.length > 8 ? '\n…' : ''));
  }
  catch (err) {
    if (menuID) window.alert('MinerU — ' + err.message);
  }
  finally {
    progress?.startCloseTimer(6000);
    cloudBatch = null;
    await endBatchLease();
    busy = false;
  }
}
