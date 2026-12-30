const SERVICE = 'http://127.0.0.1:18765';
const MARKER = /^MinerU Markdown \[([A-Z0-9]{8})\] /;
let menuID, toolsMenuID, busy = false;
const PANE = 'mineru-local-settings';

async function startup({ id }) {
  function command(label, action) {
    return {
      menuType: 'menuitem',
      onShowing(_, { menuElem, setEnabled, items }) {
        menuElem.setAttribute('label', label);
        setEnabled(!busy && items.length > 0);
      },
      onCommand(event, { items }) {
        return run(event.target.ownerGlobal, items, action);
      }
    };
  }
  menuID = Zotero.MenuManager.registerMenu({
    menuID: 'mineru-local-actions', pluginID: id, target: 'main/library/item',
    menus: [command('MinerU 识别 PDF / CAJ（本地，跳过已有）', 'recognize'),
            command('MinerU 导出 Markdown 和图片…', 'export'),
            command('MinerU 上传到 Gemini Notebook…', 'notebook'),
            command('MinerU 官方云端识别 PDF / CAJ…', 'cloud')]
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
      onShowing(_, { menuElem }) { menuElem.setAttribute('label', 'MinerU 与 Gemini Notebook 设置…'); },
      onCommand() { return Zotero.Utilities.Internal.openPreferences(PANE); }
    }]
  });
}

function shutdown() {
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
  return item && item.isLinkedFileAttachment() && !item.deleted && /\.md$/i.test(item.attachmentFilename)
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

async function request(route, token, path, priority, provider) {
  const headers = token ? { Authorization: 'Bearer ' + token } : {};
  if (path) headers['Content-Type'] = 'application/json';
  const xhr = await Zotero.HTTP.request(path ? 'POST' : 'GET', SERVICE + route, {
    headers, body: path ? JSON.stringify({ path, priority, provider,
      tier: !provider && setting('tier') === 'standard' ? 'standard' : undefined }) : undefined, logBodyLength: 0,
    responseType: 'json', successCodes: false, anon: true, dontCache: true,
    followRedirects: false, timeout: 30000, errorDelayMax: 0
  }).catch(() => null);
  if (!xhr?.status) throw new ServiceError('连不上本地服务，请先运行项目中的 start.cmd。');
  if (xhr.status === 401 || xhr.status === 403) throw new ServiceError('本地令牌无效，请重启服务。');
  if (xhr.status === 503) throw new ServiceError(xhr.response?.detail || '本地服务暂不可用。');
  if (xhr.status < 200 || xhr.status >= 300) {
    throw new Error(xhr.response?.detail || 'HTTP ' + xhr.status);
  }
  if (!xhr.response) throw new ServiceError('本地服务没有返回有效的 JSON。');
  return xhr.response;
}

async function credentials(batch = {}) {
  const { status, scheduler, cloud } = await request('/health');
  if (status === 'stopping') throw new ServiceError('本地服务正在停止，稍后请重新运行 start.cmd。');
  if (status !== 'ok') throw new ServiceError('本地服务尚未就绪。');
  if (batch.cloud && cloud?.model !== 'vlm') throw new ServiceError('当前服务不支持官方云端，请启动新版服务。');
  batch.scheduler = !!scheduler;
  const home = Services.dirsvc.get('Home', Components.interfaces.nsIFile).path;
  const token = await IOUtils.readUTF8(PathUtils.join(home, '.mineru-local', 'token')).catch(() => '');
  if (!token.trim()) throw new ServiceError('未找到本地令牌，请先运行 start.cmd。');
  return token.trim();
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
    throw new Error('Zotero 仅允许在个人文库添加链接附件。');
  }
  const old = linked(source);
  const oldPath = old?.getFilePath();
  if (old && await fileVersion(await old.getFilePathAsync())) return false;
  const path = await source.getFilePathAsync();
  const version = await fileVersion(path);
  if (!version) throw new Error('源文件缺失或为空，请先下载。');
  batch.token ??= await credentials(batch);
  if (!menuID || source.deleted || source.getFilePath() !== path) throw new Error('插件已停用或源附件已更改，请重试。');
  if (batch.cloud) {
    const approved = batch.approved.get(source.id);
    if (!approved || approved.path !== path || approved.version !== version || await fileVersion(path) !== version) {
      throw new Error('确认后源文件已变化，已取消这份上传。');
    }
  }
  const job = await request('/jobs', batch.token, path, batch.scheduler ? batch.priority ?? 'interactive' : undefined,
    batch.cloud ? 'cloud' : undefined);
  if (!(typeof job.id === 'string' && job.id.trim()) && !Number.isSafeInteger(job.id)) {
    throw new ServiceError('没有收到有效的任务编号。');
  }
  return { source, path, version, old, oldPath, job };
}

async function checkRecognition(task, batch) {
  const { source, path, version, old, oldPath, job } = task;
  let state = job;
  if (task.nextPoll || state.status === undefined) {
    const delay = (task.nextPoll ?? 0) - Date.now();
    if (delay > 0) await Zotero.Promise.delay(Math.min(delay, 1000));
    if (!menuID) throw new ServiceError('插件已停用。');
    state = await request('/jobs/' + encodeURIComponent(job.id), batch.token);
    if (state.id !== undefined && state.id !== job.id) throw new ServiceError('识别任务编号不匹配。');
  }
  if ((state.provider ?? 'local') !== (batch.cloud ? 'cloud' : 'local')
      && !(state.status === 'done' && state.cached === true)) {
    throw new ServiceError('识别方式与请求不匹配。');
  }
  if (state.status === 'queued' || state.status === 'running') {
    const position = Number.isSafeInteger(state.position) && state.position > 0
      ? '（第 ' + state.position + ' 位）' : '';
    task.running = state.status === 'running';
    const details = [task.running ? '识别中' : '排队中' + position];
    if (typeof state.wait_reason === 'string') details.push(state.wait_reason.trim());
    if (Number.isSafeInteger(state.pages) && state.pages > 0) details.push(state.pages + ' 页');
    if (typeof state.document_type === 'string') details.push(state.document_type.trim().slice(0, 12));
    const seconds = state.estimate_seconds;
    if (Number.isFinite(seconds) && seconds > 0) {
      const duration = seconds < 120 ? Math.ceil(seconds) + ' 秒' : Math.round(seconds / 60) + ' 分钟';
      details.push('预计识别 ' + duration + '（不含排队和冷启）');
    }
    task.message = details.filter(Boolean).join(' · ');
    task.nextPoll = Date.now() + 1000;
    return null;
  }
  if (state.status === 'error') throw new Error(state.error || '识别失败。');
  if (state.status !== 'done') throw new ServiceError('未知的任务状态。');

  const file = state.markdown;
  if (typeof file !== 'string' || !/^[a-z]:[\\/].+\.md$/i.test(file) || !await fileVersion(file)) {
    throw new Error('找不到本地 Markdown。');
  }
  if (!menuID || source.deleted || source.getFilePath() !== path || await fileVersion(path) !== version) {
    throw new Error('插件已停用或源附件已更改，请重试。');
  }
  if (linked(source) !== old || old?.getFilePath() !== oldPath
      || (oldPath && oldPath !== file && await fileVersion(oldPath))) {
    throw new Error('识别期间 Markdown 关联已更改，已保留现有链接。');
  }
  if (old) {
    await old.relinkAttachmentFile(file);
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
  if (!await fileVersion(path)) throw new Error('Markdown 已丢失或为空，请重新识别。');
  const name = md.getField('title').replace(MARKER, '').replace(/\.(pdf|caj)$/i, '');
  const stem = Zotero.File.truncateFileName(Zotero.File.getValidFileName(name), 80);
  const dir = Zotero.File.pathToFile(PathUtils.join(folder, stem + ' [' + sourceKey(md) + ']'));
  const images = PathUtils.join(PathUtils.parent(path), 'images');
  const hasImages = await IOUtils.exists(images);
  if (hasImages) {
    const assets = Zotero.File.pathToFile(images);
    if (!assets.isDirectory() || assets.isSymlink()) throw new Error('images 不是本地图片目录。');
    if (assets.contains(dir)) throw new Error('请选择原图片目录以外的导出位置。');
  }
  dir.createUnique(Components.interfaces.nsIFile.DIRECTORY_TYPE, 0o755);
  if (hasImages) {
    await IOUtils.copy(images, PathUtils.join(dir.path, 'images'), { recursive: true, noOverwrite: true });
  }
  await IOUtils.copy(path, PathUtils.join(dir.path, stem + '.md'), { noOverwrite: true });
  return true;
}

async function chooseExportFolder(window) {
  const { FilePicker } = ChromeUtils.importESModule('chrome://zotero/content/modules/filePicker.mjs');
  const fp = new FilePicker();
  fp.init(window, '选择 Markdown 导出目录', fp.modeGetFolder);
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
      window.alert(exporting ? '请先用 MinerU 识别所选论文。' : '没有选中含 PDF 或 CAJ 的条目。');
      return;
    }
    const batch = { priority: priorityFor(files.length), cloud: action === 'cloud' };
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
      if (!names.length) return window.alert('没有需要上传的本机文件。已有结果会跳过，仅支持个人文库。');
      if (!window.confirm('使用 MinerU 官方云端 VLM 识别这 ' + names.length + ' 份文件？\n\n' +
        names.join('\n') + '\n\n未命中缓存的文件将上传至 mineru.net，可能消耗额度。CAJ 会先在本机转为 PDF。' +
        '请确认有权上传。取消不会发送文件。')) return;
    }
    const folder = exporting && await chooseExportFolder(window);
    if (exporting && !folder) return;
    progress = new Zotero.ProgressWindow({ window, closeOnClick: false });
    progress.show();
    const line = new progress.ItemProgress('attachment', '准备中…');
    const label = exporting ? '导出' : batch.cloud ? '官方云端识别' : '本地识别';
    const waiting = [];
    let ok = 0, skipped = 0, cached = 0, next = 0;
    const failures = [];
    // Keep GPU work in flight while linking each result serially in Zotero.
    while (next < files.length || waiting.length) {
      if (!menuID) return;
      const poll = waiting.length && (next === files.length || waiting.length >= (batch.cloud ? 2 : batch.scheduler ? 4 : 1)
        || waiting[0].nextPoll <= Date.now());
      const active = waiting.find(t => t.running) || waiting[0];
      let task = poll ? waiting.shift() : null;
      const file = task ? task.source : files[next++];
      const completed = ok + skipped + failures.length;
      progress.changeHeadline('MinerU ' + label + ' · 已处理 ' + completed + '/' + files.length);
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
    const reuse = cached ? '（复用缓存 ' + cached + '）' : '';
    line.setText('成功 ' + ok + reuse + '，已有 ' + skipped + '，未完成 ' + (files.length - ok - skipped));
    progress.changeHeadline('MinerU ' + label + '结束');
    if (failures.length && menuID) window.alert(failures.slice(0, 8).join('\n') + (failures.length > 8 ? '\n…' : ''));
  }
  catch (err) {
    if (menuID) window.alert('MinerU — ' + err.message);
  }
  finally {
    progress?.startCloseTimer(6000);
    busy = false;
  }
}
