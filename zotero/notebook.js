// This file is bundled into bootstrap.js. Only an explicit upload click may call source add.
let notebookDialog;
const NOTEBOOK_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
class NotebookError extends Error {}

async function nlm(args, options = notebookOptions()) {
  const { Subprocess } = ChromeUtils.importESModule('resource://gre/modules/Subprocess.sys.mjs');
  const window = Zotero.getMainWindow();
  const login = args[0] === 'login';
  if (options.profile) args = [...args, '--profile', options.profile];
  let child;
  try {
    const command = await findCLI(options.path);
    child = await Subprocess.call({
      command, arguments: login ? args : [...args, '--json'], stderr: 'pipe', environmentAppend: true,
      environment: { PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
    });
  }
  catch {
    throw new NotebookError('无法运行 Gemini Notebook CLI。请前往「工具 → MinerU 与 Gemini Notebook 设置」检查 nlm.exe。');
  }

  async function read(pipe) {
    let text = '', chunk;
    while ((chunk = await pipe.readString())) text += chunk;
    return text;
  }

  const listing = args[0] === 'notebook';
  let timedOut = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    child.kill(0);
  }, listing ? 90000 : 660000);
  try {
    await child.stdin.close();
    const [out, err, { exitCode }] = await Promise.all([read(child.stdout), read(child.stderr), child.wait()]);
    if (timedOut) throw new NotebookError(listing ? '获取列表超时，请检查网络。' : '等待超时，请先核对云端来源再重试。');
    if (exitCode !== 0) {
      if (login) throw new NotebookError('登录未完成。请在本机运行 nlm login 后再检查连接。');
      // CLI diagnostics can contain private paths and account information.
      const message = out + err;
      if (/\b(?:timed?\s*out|timeout)\b/i.test(message)) {
        throw new NotebookError(listing ? '获取列表超时，请检查网络。' : '等待超时，请先核对云端来源再重试。');
      }
      if (/unauthenticated|authentication|not logged in|nlm login|expired|401\b/i.test(message)) {
        throw new NotebookError('Gemini Notebook 登录失效，请在 MinerU 设置中重新登录。');
      }
      if (/quota|rate.limit|too many requests|429\b|source limit/i.test(message)) {
        throw new NotebookError('Gemini Notebook 配额不足或请求过于频繁。');
      }
      throw new Error(listing ? '无法读取笔记本。请检查网络及 nlm notebook list。' : '未确认上传成功，请核对云端来源。');
    }
    if (login) return;
    try {
      return JSON.parse(out.trim());
    }
    catch {
      throw new NotebookError('nlm 返回了无法读取的数据，请检查 CLI 版本和登录状态。');
    }
  }
  finally {
    window.clearTimeout(timer);
  }
}

async function uploadCandidates(items) {
  const rows = new Map();
  for (const source of selection(items, false)) {
    rows.set(source.key, { source, name: source.attachmentFilename });
  }
  for (const md of selection(items, true)) {
    const key = sourceKey(md);
    const row = rows.get(key) || { name: md.getField('title').replace(MARKER, '') };
    row.md = md;
    rows.set(key, row);
  }
  for (const row of rows.values()) {
    row.path = await row.source?.getFilePathAsync();
    row.markdown = await row.md?.getFilePathAsync();
    row.sourceVersion = row.path && await fileVersion(row.path);
    row.mdVersion = row.markdown && await fileVersion(row.markdown);
    if (!row.sourceVersion) row.path = null;
    if (!row.mdVersion) row.markdown = null;
  }
  return [...rows.values()];
}

function notebookPicker(window) {
  const fragment = window.MozXULElement.parseXULToFragment(`
    <dialog xmlns="http://www.w3.org/1999/xhtml" id="mineru-notebook" aria-labelledby="nb-heading">
      <style>
        #mineru-notebook {
          width: min(640px, 88vw); max-height: 88vh; box-sizing: border-box; overflow: auto;
          padding: 22px 24px; color-scheme: light dark; color: CanvasText; background: Canvas;
          border: 1px solid color-mix(in srgb, CanvasText 18%, transparent);
          border-radius: 14px; box-shadow: 0 18px 70px #0004; font: menu; font-size: 14px;
        }
        #mineru-notebook::backdrop { background: #09193259; }
        #mineru-notebook :is(input,select,button) { font: inherit; box-sizing: border-box; }
        #mineru-notebook :is(input[type="search"],select) { padding: 6px; border-radius: 5px; }
        #nb-heading { font-size: 20px; font-weight: 600; margin: 0 0 16px; }
        #mineru-notebook .nb-line { display: flex; align-items: center; gap: 10px; }
        #nb-search { flex: 1; min-width: 0; }
        #nb-list { width: 100%; margin: 8px 0 16px; }
        #nb-list option { padding: 4px; }
        #mineru-notebook #nb-format { padding-inline-end: 28px; }
        #nb-files { max-height: 24vh; overflow: auto; margin: 8px 0; }
        #nb-files label { display: flex; align-items: center; gap: 8px; padding: 7px 4px; }
        #nb-files label:nth-child(odd) { background: color-mix(in srgb, CanvasText 5%, transparent); }
        #nb-files span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
        #nb-files small { max-width: 48%; }
        #nb-files [data-failed] { color: light-dark(#a82015,#ffada3); }
        #nb-note { font-size: 13px; line-height: 1.55; margin: 10px 0; opacity: .82; }
        #nb-status { overflow-wrap: anywhere; font-weight: 500; margin: 10px 0; }
        #mineru-notebook footer { justify-content: flex-end; }
        #mineru-notebook button { padding: 7px 15px; border-radius: 6px; cursor: pointer; }
        #nb-upload { background: #1864ce; color: white; border: 1px solid #1864ce; }
        #nb-upload:disabled { opacity: .5; cursor: default; }
      </style>
      <h2 id="nb-heading">上传到 Gemini Notebook</h2>
      <div class="nb-line">
        <label for="nb-list">目标笔记本</label>
        <input id="nb-search" type="search" placeholder="搜索笔记本名称" aria-label="搜索笔记本名称"/>
      </div>
      <select id="nb-list" size="4" aria-label="目标笔记本"></select>
      <div class="nb-line">
        <label for="nb-format">上传内容</label>
        <select id="nb-format">
          <option value="md">MinerU Markdown</option>
          <option value="pdf">原始 PDF</option>
        </select>
        <label><input id="nb-all" type="checkbox"/> 全选</label>
      </div>
      <div id="nb-files"></div>
      <p id="nb-note"></p>
      <div id="nb-status" role="status" aria-live="polite">正在获取笔记本列表…</div>
      <footer class="nb-line">
        <button id="nb-cancel">取消</button>
        <button id="nb-upload" disabled="disabled">上传</button>
      </footer>
    </dialog>`);
  const dialog = fragment.firstElementChild;
  window.document.documentElement.append(dialog);
  dialog.showModal();
  return dialog;
}

async function showNotebook(window, items) {
  const options = notebookOptions();
  const dialog = notebookDialog = notebookPicker(window);
  const get = id => dialog.querySelector('#nb-' + id);
  const list = get('list'), search = get('search'), format = get('format');
  format.value = setting('format') === 'pdf' ? 'pdf' : 'md';
  const all = get('all'), files = get('files'), status = get('status');
  const upload = get('upload'), cancel = get('cancel');
  let rows = [], notebooks = [], choices = [], uploading = false, stop = false;
  const closed = new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));

  function update() {
    const available = choices.filter(c => !c.box.disabled);
    const count = available.filter(c => c.box.checked).length;
    all.disabled = !available.length;
    all.checked = count > 0 && count === available.length;
    all.indeterminate = count > 0 && !all.checked;
    upload.disabled = !count || !list.value;
    upload.textContent = '上传 ' + count + ' 份';
    if (!notebooks.length) return;
    status.textContent = !list.options.length ? '没有匹配的笔记本。'
      : !list.value ? '请选择目标笔记本。' : !count ? '请勾选可用的文件。' : '将上传到 ' + list.selectedOptions[0].textContent;
  }

  function filter() {
    list.replaceChildren();
    const query = search.value.trim().toLowerCase();
    const prefixes = Map.groupBy(notebooks, book => book.id.slice(0, 8));
    for (const book of notebooks) {
      const name = book.title || '未命名笔记本';
      if (!name.toLowerCase().includes(query) && !book.id.toLowerCase().includes(query)) continue;
      const option = window.document.createElementNS(dialog.namespaceURI, 'option');
      option.value = book.id;
      const prefix = book.id.slice(0, 8);
      option.textContent = name + '  ·  ' + book.source_count + ' 个来源  ·  ' +
        (prefixes.get(prefix).length > 1 ? book.id : prefix);
      option.title = name + ' · ' + book.id;
      list.append(option);
    }
    list.selectedIndex = -1;
    update();
  }

  function renderFiles() {
    const pdf = format.value === 'pdf';
    get('note').textContent = '勾选的文件将发送至 Google，笔记本共享成员也可能看到。' +
      (pdf ? '只上传本机 PDF，跳过 CAJ。' : '缺少 Markdown 时先在本机识别并关联。只上传 .md 文件，不附带图片或原文。');
    files.replaceChildren();
    const paths = new Set();
    choices = [];
    for (const row of rows) {
      if (pdf && !/\.pdf$/i.test(row.source?.attachmentFilename || '')) continue;
      const path = pdf ? row.path : row.markdown;
      const recognizeFirst = !pdf && !path && row.path && row.source.libraryID === Zotero.Libraries.userLibraryID;
      const key = (path || row.path || '').toLowerCase();
      if (key && paths.has(key)) continue;
      if (key) paths.add(key);
      const label = window.document.createElementNS(dialog.namespaceURI, 'label');
      const box = window.document.createElementNS(dialog.namespaceURI, 'input');
      const title = window.document.createElementNS(dialog.namespaceURI, 'span');
      const state = window.document.createElementNS(dialog.namespaceURI, 'small');
      box.type = 'checkbox';
      box.disabled = !path && !recognizeFirst;
      box.checked = !box.disabled && (row.selected ?? true);
      box.onchange = () => {
        row.selected = box.checked;
        update();
      };
      title.textContent = pdf ? row.name : row.name.replace(/\.(pdf|caj)$/i, '') + '.md';
      label.title = title.textContent + '\n' + (path || row.path || '');
      state.textContent = path ? '待上传' : recognizeFirst ? '先识别再上传' : '本机文件不可用';
      label.append(box, title, state);
      files.append(label);
      choices.push({ row, box, state, name: title.textContent, pdf });
    }
    if (!choices.length) files.textContent = '没有选中此格式的文件。';
    update();
  }

  cancel.onclick = () => {
    if (!uploading) return dialog.close();
    stop = true;
    cancel.disabled = true;
    status.textContent = '当前文件处理完后停止。';
  };
  dialog.oncancel = event => {
    if (uploading) {
      event.preventDefault();
      cancel.click();
    }
  };
  all.onchange = () => {
    for (const { row, box } of choices) if (!box.disabled) row.selected = box.checked = all.checked;
    update();
  };
  search.oninput = filter;
  list.onchange = update;
  format.onchange = renderFiles;

  upload.onclick = async () => {
    const id = list.value;
    const selected = choices.filter(c => c.box.checked && !c.box.disabled);
    if (uploading || !NOTEBOOK_ID.test(id) || !selected.length) return;
    uploading = true;
    for (const { box, state } of choices) {
      if (!box.disabled && !box.checked) state.textContent = '未勾选';
    }
    for (const control of dialog.querySelectorAll('select,input,button')) control.disabled = true;
    cancel.disabled = false;
    cancel.textContent = '停止后续';
    let ok = 0, failed = 0, started = 0, localError;
    const batch = { priority: priorityFor(selected.length) }, sent = new Set();
    for (const [index, { row, state, name, pdf }] of selected.entries()) {
      if (stop || !menuID || !dialog.open) break;
      started++;
      status.textContent = '正在处理 ' + (index + 1) + ' / ' + selected.length + '，已上传 ' + ok + ' 份';
      try {
        let file = pdf ? row.source : row.md;
        let path = pdf ? row.path : row.markdown;
        if (!path) {
          if (localError) throw localError;
          if (row.source.deleted || row.source.getFilePath() !== row.path ||
              await fileVersion(row.path) !== row.sourceVersion) throw new Error('源文件已变化');
          state.textContent = '识别中…';
          if (!await recognize(row.source, batch, text => { state.textContent = text; })) {
            throw new Error('预览后新增了 Markdown，请重新选择并确认。');
          }
          file = linked(row.source);
          path = await file?.getFilePathAsync();
        }
        const expected = pdf ? row.sourceVersion : row.mdVersion;
        const current = path && await fileVersion(path);
        if (!current || (expected && current !== expected) || file.deleted || file.getFilePath() !== path
            || !(pdf ? /\.pdf$/i : /\.md$/i).test(path)) throw new Error('文件已变化或丢失');
        if (stop || !menuID || !dialog.open) {
          state.textContent = '未上传';
          break;
        }
        const key = path.toLowerCase();
        if (sent.has(key)) {
          state.textContent = '同一文件已跳过';
          continue;
        }
        sent.add(key);
        state.textContent = '正在上传…';
        const result = await nlm(['source', 'add', id, '--file', path, '--title', name, '--wait'], options);
        if (typeof result?.source_id !== 'string' || !result.source_id.trim()) {
          throw new Error('未收到来源 ID，请先检查笔记本');
        }
        state.textContent = !pdf && !row.markdown && batch.cached ? '已上传（复用缓存）' : '已上传';
        ok++;
      }
      catch (error) {
        failed++;
        state.dataset.failed = 'true';
        state.textContent = error.message;
        if (error instanceof ServiceError) localError = error;
        if (error instanceof NotebookError) break;
      }
    }
    for (const { state } of selected.slice(started)) state.textContent = '未上传';
    uploading = false;
    status.textContent = '成功 ' + ok + '，失败 ' + failed + '，未上传 ' + (selected.length - ok - failed);
    cancel.textContent = '关闭';
    cancel.disabled = false;
    upload.textContent = '打开笔记本';
    upload.disabled = false;
    upload.onclick = () => Zotero.launchURL('https://notebook.google.com/notebook/' + id);
  };

  try {
    search.focus();
    const loaded = Promise.all([uploadCandidates(items), nlm(['notebook', 'list'], options)]);
    const data = await Promise.race([loaded, closed.then(() => null)]);
    if (!data || !dialog.open) return;
    [rows, notebooks] = data;
    if (!Array.isArray(notebooks) || notebooks.some(n =>
      typeof n?.id !== 'string' || !NOTEBOOK_ID.test(n.id) || typeof n.title !== 'string')) {
      throw new Error('笔记本列表格式异常，请检查 nlm 版本。');
    }
    if (!notebooks.length) status.textContent = '尚无笔记本。请先在 Gemini Notebook 中创建，再重新打开此窗口。';
    filter();
    renderFiles();
    await closed;
  }
  finally {
    dialog.remove();
    notebookDialog = null;
  }
}
