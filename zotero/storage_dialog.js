let storageDialog;

function showStorageDialog(window) {
  if (storageDialog?.open) return storageDialog;
  const dialog = storageDialog = window.MozXULElement.parseXULToFragment(`
    <dialog xmlns="http://www.w3.org/1999/xhtml" id="mineru-storage" aria-labelledby="ms-heading">
      <style>
        #mineru-storage {
          width:min(900px,92vw); max-height:88vh; overflow:auto; padding:22px; box-sizing:border-box;
          font:menu; font-size:14px; color-scheme:light dark; color:CanvasText; background:Canvas;
          border:1px solid color-mix(in srgb,CanvasText 20%,transparent); border-radius:12px;
          box-shadow:0 18px 70px #0004;
        }
        #mineru-storage::backdrop { background:#09193259; }
        #ms-heading { font-size:20px; margin:0 0 12px; }
        #mineru-storage p { line-height:1.5; margin:8px 0; overflow-wrap:anywhere; }
        #mineru-storage .line { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin:10px 0; }
        #mineru-storage [hidden] { display:none !important; }
        #mineru-storage :is(button,select,input) { font:inherit; border-radius:5px; padding:5px 9px; }
        #mineru-storage select { padding-inline-end:24px; }
        #mineru-storage input[readonly] { min-width:140px; flex:1; }
        #mineru-storage details { border-block:1px solid color-mix(in srgb,CanvasText 16%,transparent); padding-block:10px; }
        #mineru-storage summary { cursor:pointer; }
        #ms-files { overflow:auto; max-height:36vh; }
        #ms-files label { display:flex; align-items:flex-start; gap:8px; padding:10px; overflow-wrap:anywhere; }
        #ms-files label:nth-child(odd) { background:color-mix(in srgb,CanvasText 5%,transparent); }
        #ms-files span { flex:1; }
        #ms-files small { display:block; line-height:1.5; }
        #ms-files strong { max-width:35%; font-weight:500; }
        #mineru-storage [data-error="true"] { color:light-dark(#9a321b,#ffb2ac); }
        #ms-count { flex:1; }
        #ms-apply { background:#145eac; color:white; border:1px solid #145eac; }
        #ms-apply:disabled { opacity:.55; }
      </style>
      <h2 id="ms-heading" data-en="MinerU Markdown Storage">MinerU Markdown 存储</h2>
      <details>
        <summary data-en="Default for new Markdown attachments">新建 Markdown 附件的默认位置</summary>
        <div class="line">
          <label for="ms-default" data-en="Storage">保存方式</label>
          <select id="ms-default">
            <option value="linked" data-en="Link service output">链接服务输出</option>
            <option value="custom" data-en="Link a custom folder">链接自定义目录</option>
            <option value="internal" data-en="Store in Zotero">存入 Zotero</option>
          </select>
          <input readonly="readonly" id="ms-default-folder" aria-label="默认目录" data-en-label="Default folder"/>
          <button id="ms-default-browse" data-en="Browse…">选择目录…</button>
          <button id="ms-save" data-en="Save Default">保存默认设置</button>
        </div>
        <p data-en="New attachments only. Personal libraries only. Linked files stay outside Zotero file sync. Stored attachments follow your Zotero file sync settings. Cross-device image sync has not been verified.">仅影响个人文库的新建附件。链接文件不随 Zotero 同步。内部附件按 Zotero 设置参与文件同步，配图跨设备同步尚未验证。</p>
      </details>
      <div class="line">
        <label for="ms-scope" data-en="Scope">范围</label>
        <select id="ms-scope">
          <option value="selected" data-en="Selected items">选中条目</option>
          <option value="library" data-en="Personal library">整个个人文库</option>
        </select>
        <label for="ms-action" data-en="Action">操作</label>
        <select id="ms-action">
          <option value="inspect" data-en="Check attachments">检查附件</option>
          <option value="custom" data-en="Copy to a custom folder">复制到自定义目录</option>
          <option value="internal" data-en="Copy into Zotero">复制到 Zotero 内部</option>
          <option value="repair" data-en="Repair broken links">修复失效链接</option>
          <option value="rollback" data-en="Restore previous links">恢复上次关联</option>
          <option value="cleanup" data-en="Clean temporary files">清理临时文件</option>
        </select>
        <button id="ms-scan" data-en="Scan and Preview">扫描并预览</button>
      </div>
      <div class="line" id="ms-destination" hidden="hidden">
        <label for="ms-folder" id="ms-folder-label"></label>
        <input readonly="readonly" id="ms-folder"/>
        <button id="ms-browse" data-en="Browse…">选择目录…</button>
        <button id="ms-clear" data-en="Clear">清空</button>
      </div>
      <p id="ms-guide"></p>
      <p id="ms-summary"></p>
      <div id="ms-files"></div>
      <p id="ms-status" role="status" aria-live="polite"></p>
      <div class="line">
        <label><input type="checkbox" id="ms-all"/> <span data-en="Select eligible">全选可执行项</span></label>
        <span id="ms-count"></span>
        <button id="ms-close" data-en="Close">关闭</button>
        <button id="ms-apply" disabled="disabled" data-en="Confirm Selection…">确认执行所选项…</button>
      </div>
    </dialog>`).firstElementChild;
  const get = id => dialog.querySelector('#ms-' + id);
  const mode = get('default'), action = get('action'), scope = get('scope'), folder = get('folder');
  const apply = get('apply'), all = get('all'), files = get('files'), close = get('close');
  let choices = [], working = false, applying = false, stop = false;
  const guides = {
    inspect: tr('检查链接、原文变更、人工编辑和图片引用。预览不会更改附件。',
      'Check links, source changes, edits and image references. Preview leaves attachments unchanged.'),
    custom: tr('复制并校验 Markdown 和配图后再更新链接。保留原件和旧目录。',
      'Copy and verify Markdown and images before relinking. Keep the originals and the previous folder.'),
    internal: tr('仅支持个人文库。保留原件。内部附件将按 Zotero 设置参与文件同步，配图跨设备同步尚未验证。',
      'Personal libraries only. Originals are retained. Stored attachments follow your Zotero file sync settings. Cross-device image sync has not been verified.'),
    repair: tr('默认查找历史位置。也可选择目录，按文件摘要查找当前目录和一级子目录。',
      'Search previous locations or choose a folder. Files in it and its immediate subfolders are matched by hash.'),
    rollback: tr('恢复上次关联，保留迁移后的文件和旧目录。', 'Restore the previous link. Keep both copies.'),
    cleanup: tr('仅检查本工具登记的临时文件，不清理原件、历史副本或服务输出。',
      'Check registered temporary files only. Originals, previous copies and service outputs are kept.')
  };
  const size = n => n < 1024 ? n + ' B' : n < 1048576 ? (n/1024).toFixed(1) + ' KiB' : (n/1048576).toFixed(2) + ' MiB';
  function message(text, error = false) {
    get('status').textContent = text;
    get('status').dataset.error = String(error);
  }
  function count() {
    const ready = choices.filter(c => !c.box.disabled);
    const selected = ready.filter(c => c.box.checked);
    all.disabled = !ready.length;
    all.checked = ready.length > 0 && selected.length === ready.length;
    all.indeterminate = selected.length > 0 && !all.checked;
    apply.disabled = selected.length === 0;
    get('count').textContent = ready.length ? tr('已选 ', 'Selected ') + selected.length + ' / ' + ready.length : '';
    return selected;
  }
  function reset() {
    choices = [];
    files.replaceChildren();
    message('');
    get('summary').textContent = '';
    get('guide').textContent = guides[action.value];
    get('destination').hidden = !['custom','repair'].includes(action.value);
    get('folder-label').textContent = action.value === 'repair' ? tr('搜索目录（可选）', 'Search folder (optional)') : tr('目标目录', 'Destination');
    scope.disabled = working || action.value === 'cleanup';
    count();
  }
  function defaults() {
    get('default-folder').hidden = get('default-browse').hidden = mode.value !== 'custom';
  }
  async function checkedFolder(path) {
    const local = componentRoot(path);
    const selected = storageLocal(local);
    const storage = Zotero.getStorageDirectory();
    if (!selected.exists() || !selected.isDirectory() || storage.equals(selected) || storage.contains(selected)) {
      throw new Error(tr('请选择 Zotero 内部存储以外的本机目录。', 'Choose a local folder outside Zotero storage.'));
    }
    return local;
  }
  function lock(on) {
    working = on;
    dialog.setAttribute('aria-busy', String(on));
    for (const control of dialog.querySelectorAll('select, button, input')) control.disabled = on;
    close.disabled = false;
    if (!on) {
      scope.disabled = action.value === 'cleanup';
      for (const { box, eligible } of choices) box.disabled = !eligible;
      count();
    }
  }
  function command(id, fn) {
    get(id).onclick = async () => {
      if (working) return;
      lock(true);
      try { await fn(); }
      catch (error) { message(error.message, true); }
      finally { lock(false); }
    };
  }
  function render(row) {
    const tag = name => window.document.createElementNS(dialog.namespaceURI, name);
    const label = tag('label'), box = tag('input'), title = tag('span'), result = tag('strong');
    box.type = 'checkbox';
    box.onchange = count;
    title.textContent = row.name;
    for (const text of [row.path, row.target && '→ ' + row.target, size(row.bytes) + ' · ' + row.images + tr(' 幅图', ' images')]) {
      if (!text) continue;
      const line = tag('small');
      line.textContent = text;
      title.append(line);
    }
    result.textContent = row.issues.join(' · ') || (row.ready ? tr('可执行', 'Ready') : tr('已检查', 'Checked'));
    result.dataset.error = String(!!row.issues.length);
    label.append(box, title, result);
    files.append(label);
    choices.push({ row, box, result, eligible:row.ready && action.value !== 'inspect' });
  }
  localize(dialog);
  mode.value = ['custom','internal'].includes(setting('storageMode')) ? setting('storageMode') : 'linked';
  get('default-folder').value = setting('storageFolder');
  mode.onchange = defaults;
  scope.onchange = reset;
  action.onchange = () => {
    folder.value = action.value === 'custom' ? setting('storageFolder') : '';
    reset();
  };
  command('default-browse', async () => {
    const path = await chooseExportFolder(window, tr('选择新附件默认目录', 'Choose a default folder for new attachments'));
    if (path) get('default-folder').value = await checkedFolder(path);
  });
  command('save', async () => {
    if (busy) throw new Error(tr('请先等待本批处理完成。', 'Wait for the current batch to finish.'));
    const path = mode.value === 'custom' && await checkedFolder(get('default-folder').value);
    if (!dialog.open || !window.confirm(tr('只更改新建附件的默认位置？', 'Set the default for new attachments only?') +
        '\n' + mode.selectedOptions[0].textContent + (path ? '\n' + path : '') +
        (mode.value === 'internal' ? '\n' + guides.internal : ''))) return;
    if (path) Zotero.Prefs.set('mineruLocal.storageFolder', path);
    Zotero.Prefs.set('mineruLocal.storageMode', mode.value);
    message(tr('已保存，已有附件未变。', 'Saved. Existing attachments are unchanged.'));
  });
  command('browse', async () => {
    const path = await chooseExportFolder(window, get('folder-label').textContent);
    if (path) {
      reset();
      folder.value = await checkedFolder(path);
    }
  });
  get('clear').onclick = () => { folder.value = ''; reset(); };
  command('scan', async () => {
    reset();
    const items = scope.value === 'selected' && action.value !== 'cleanup' ? window.ZoteroPane.getSelectedItems() : [];
    if (scope.value === 'selected' && action.value !== 'cleanup' && !items.length) {
      throw new Error(tr('请先选择条目，或明确选择整个个人文库。', 'Select items first or explicitly choose the personal library.'));
    }
    if (action.value === 'custom' || folder.value) await checkedFolder(folder.value);
    message(tr('正在核对文件与关联…', 'Checking files and links…'));
    const rows = await storagePlan(items, { action:action.value, folder:folder.value });
    if (!dialog.open) return;
    let bytes = 0, images = 0, warnings = 0;
    for (const row of rows) {
      bytes += row.bytes;
      images += row.images;
      if (row.issues.length) warnings++;
      render(row);
    }
    get('summary').textContent = [
      rows.length + tr(' 项', ' items'), size(bytes), images + tr(' 幅图', ' images'), tr('需复核 ', 'Review ') + warnings
    ].join(' · ');
    message(rows.length ? '' : tr('没有匹配项。', 'No matching items.'));
  });
  all.onchange = () => {
    for (const { box } of choices) if (!box.disabled) box.checked = all.checked;
    count();
  };
  apply.onclick = async () => {
    if (working) return;
    const selected = count();
    if (!selected.length || action.value === 'inspect') return;
    if (busy) return message(tr('请先等待本批处理完成。', 'Wait for the current batch to finish.'), true);
    const cleanup = action.value === 'cleanup';
    if (!window.confirm(action.selectedOptions[0].textContent + ' · ' + selected.length + '\n' + guides[action.value]
        + (action.value !== 'internal' && selected.some(c => c.row.internal) ? '\n' + guides.internal : '')
        + (folder.value ? '\n' + folder.value : '') + (cleanup ? tr('\n删除后无法撤销。', '\nDeletion cannot be undone.') : ''))) return;
    applying = busy = true;
    lock(true);
    stop = false;
    close.textContent = tr('停止后续', 'Stop after current item');
    let ok = 0, failed = 0, removed = 0;
    try {
      for (const { row, result } of selected) {
        if (!dialog.open || !menuID || stop) break;
        message(tr('正在处理 ', 'Processing ') + (ok + failed + 1) + ' / ' + selected.length);
        try {
          const outcome = await applyStorage(row);
          if (cleanup) removed += outcome;
          result.textContent = tr('已完成', 'Done');
          result.dataset.error = 'false';
          ok++;
        }
        catch (error) {
          result.textContent = error.message;
          result.dataset.error = 'true';
          failed++;
        }
      }
      message(tr('完成 ', 'Done ') + ok + tr(' · 失败 ', ' · Failed ') + failed + tr(' · 未执行 ', ' · Skipped ') +
        (selected.length-ok-failed) + (cleanup ? tr(' · 删除文件 ', ' · Files removed ') + removed : ''), failed > 0);
    }
    finally {
      applying = busy = false;
      for (const choice of choices) choice.eligible = false;
      lock(false);
      close.textContent = tr('关闭', 'Close');
    }
  };
  close.onclick = () => {
    if (!applying) return dialog.close();
    stop = true;
    close.disabled = true;
  };
  dialog.oncancel = event => { event.preventDefault(); close.click(); };
  dialog.onclose = () => {
    dialog.remove();
    if (storageDialog === dialog) storageDialog = null;
  };
  reset();
  defaults();
  window.document.documentElement.append(dialog);
  dialog.showModal();
  return dialog;
}
