// This file is bundled into bootstrap.js. Only an explicit upload click may call source add.
let notebookDialog;
let lastNotebookAccount;
const NOTEBOOK_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
class NotebookError extends Error {}

async function nlm(args, options = notebookOptions()) {
  const { Subprocess } = ChromeUtils.importESModule('resource://gre/modules/Subprocess.sys.mjs');
  const window = Zotero.getMainWindow();
  const login = args[0] === 'login';
  const checking = login && args.includes('--check');
  const querying = args[0] === 'notebook' && args[1] === 'query';
  const creating = args[0] === 'notebook' && args[1] === 'create';
  if (options.profile) args = [...args, '--profile', options.profile];
  let child;
  try {
    const command = await findCLI(options.path);
    child = await Subprocess.call({
      command, arguments: login ? args : [...args, '--json'], stderr: 'pipe', environmentAppend: true,
      environment: { PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', NO_COLOR: '1', COLUMNS: '512' }
    });
  }
  catch {
    const error = new NotebookError(tr('无法运行 Gemini Notebook CLI。请前往「工具 → MinerU 与 Gemini Notebook 设置」检查 nlm.exe。', 'Cannot run Gemini Notebook CLI. Check nlm.exe in Tools → MinerU and Gemini Notebook Settings.'));
    error.retryable = true;
    throw error;
  }

  async function read(pipe) {
    let text = '', chunk;
    while ((chunk = await pipe.readString())) text += chunk;
    return text;
  }

  const listing = checking || args[0] === 'notebook' || args[1] === 'list';
  let timedOut = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    child.kill(0);
  }, listing ? 90000 : 660000);
  try {
    await child.stdin.close();
    const [out, err, { exitCode }] = await Promise.all([read(child.stdout), read(child.stderr), child.wait()]);
    if (querying && timedOut) throw new NotebookError(tr('提问超时，未自动重试。','Question timed out. No automatic retry.'));
    if (creating && (timedOut || exitCode !== 0)) throw new NotebookError(tr('未确认创建结果，请先刷新笔记本列表。', 'Creation unconfirmed. Refresh the notebook list before retrying.'));
    if (timedOut) throw new NotebookError(listing ? tr('获取列表超时，请检查网络。', 'Listing notebooks timed out. Check your connection.') : tr('等待超时，请先核对云端来源再重试。', 'Timed out. Check the notebook for new sources before trying again.'));
    if (exitCode !== 0) {
      if (login) throw new NotebookError(tr('登录未完成。请在本机运行 nlm login 后再检查连接。', 'Sign-in incomplete. Run nlm login and test the connection again.'));
      // CLI diagnostics can contain private paths and account information.
      const message = out + err;
      if (/\b(?:timed?\s*out|timeout)\b/i.test(message)) {
        throw new NotebookError(listing ? tr('获取列表超时，请检查网络。', 'Listing notebooks timed out. Check your connection.') : tr('等待超时，请先核对云端来源再重试。', 'Timed out. Check the notebook for new sources before trying again.'));
      }
      if (/unauthenticated|authentication|not logged in|nlm login|expired|401\b/i.test(message)) {
        throw new NotebookError(tr('Gemini Notebook 登录失效，请在 MinerU 设置中重新登录。', 'Your Gemini Notebook session expired. Sign in again in MinerU settings.'));
      }
      if (/quota|rate.limit|too many requests|429\b|source limit/i.test(message)) {
        throw new NotebookError(tr('Gemini Notebook 配额不足或请求过于频繁。', 'Gemini Notebook quota or rate limit reached.'));
      }
      if (querying) throw new NotebookError(tr('未收到回答，请核对笔记本后重试。','No answer received. Check the notebook before retrying.'));
      throw new Error(listing ? tr('无法读取笔记本。请检查网络及 nlm notebook list。', 'Cannot list notebooks. Check the connection and run nlm notebook list.') : tr('未确认上传成功，请核对云端来源。', 'Upload unconfirmed. Check your notebook sources.'));
    }
    if (checking) return out;
    if (login) return;
    try {
      return JSON.parse(out.trim());
    }
    catch {
      throw new NotebookError(tr('nlm 返回了无法读取的数据，请检查 CLI 版本和登录状态。', 'Invalid CLI response. Check your nlm version and sign-in status.'));
    }
  }
  finally {
    window.clearTimeout(timer);
  }
}

async function notebookAccount(options) {
  const info = await nlm(['login', '--check'], options);
  const profiles = [...info.matchAll(/^[ \t]*Profile: +([\w-][\w.-]{0,99})[ \t]*\r?$/gm)];
  const accounts = [...info.matchAll(/^[ \t]*Account: +([^\s@]+@[^\s@]+)[ \t]*\r?$/gm)];
  if (profiles.length !== 1 || accounts.length !== 1 || (options.profile && options.profile !== profiles[0][1])) {
    throw new NotebookError(tr('无法确认 CLI 账号，请检查当前配置并重新登录。', 'Cannot verify the CLI account. Check the profile and sign in again.'));
  }
  options.profile = profiles[0][1];
  const encoder = new (Zotero.getMainWindow().TextEncoder)();
  return installerHash(encoder.encode(accounts[0][1].toLowerCase()));
}

async function notebookSources(id, options) {
  if (!NOTEBOOK_ID.test(id)) throw new NotebookError(tr('笔记本 ID 无效。', 'Invalid notebook ID.'));
  const sources = await nlm(['source', 'list', id], options);
  if (!Array.isArray(sources) || sources.some(row => !row || typeof row.id !== 'string' || !row.id || typeof row.title !== 'string')) {
    throw new NotebookError(tr('无法确认笔记本来源。', 'Cannot verify notebook sources.'));
  }
  return sources.filter(row => row.status === 2);
}

async function createNotebook(title, options) {
  title = title.trim();
  if (!title || title.length > 200 || /^-|[\x00-\x1f]/.test(title)) {
    throw new Error(tr('名称请使用 1–200 个字符，且不要以横线开头。', 'Use 1–200 characters and no leading hyphen.'));
  }
  const result = await nlm(['notebook', 'create', title], options);
  if (!NOTEBOOK_ID.test(result?.notebook_id) || typeof result.title !== 'string') {
    throw new NotebookError(tr('未确认新笔记本，请刷新列表后核对。', 'New notebook unconfirmed. Refresh the list and check.'));
  }
  return { id: result.notebook_id, title: result.title, source_count: 0 };
}

async function uploadCandidates(items) {
  const rows = new Map();
  for (const source of selection(items, false)) {
    const key = source.libraryID + '_' + source.key;
    rows.set(key, { key, source, name: source.attachmentFilename });
  }
  for (const md of selection(items, true)) {
    const key = md.libraryID + '_' + sourceKey(md);
    const row = rows.get(key) || { key, name: md.getField('title').replace(MARKER, '') };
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
        #nb-search, #nb-name, #nb-collection { flex: 1; min-width: 0; overflow-wrap:anywhere; }
        #nb-name { padding:6px; }
        #mineru-notebook .nb-controls { margin-bottom:10px; }
        #nb-list { width: 100%; margin: 8px 0 16px; }
        #nb-list option { padding: 4px; }
        #mineru-notebook #nb-format { padding-inline-end: 28px; }
        #nb-files { max-height: 24vh; overflow: auto; margin: 8px 0; }
        #nb-files label { display: flex; align-items: center; gap: 8px; padding: 7px 4px; }
        #nb-files label:nth-child(odd) { background: color-mix(in srgb, CanvasText 5%, transparent); }
        #nb-files span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
        #nb-files small { max-width: 48%; overflow-wrap:anywhere; }
        #nb-files [data-failed] { color: light-dark(#a82015,#ffada3); }
        #nb-note { font-size: 13px; line-height: 1.55; margin: 10px 0; opacity: .82; }
        #nb-status { overflow-wrap: anywhere; font-weight: 500; margin: 10px 0; }
        #mineru-notebook footer { justify-content: flex-end; }
        #mineru-notebook button { padding: 7px 15px; border-radius: 6px; cursor: pointer; }
        #nb-upload { background: #1864ce; color: white; border: 1px solid #1864ce; }
        #nb-upload:disabled { opacity: .5; cursor: default; }
      </style>
      <h2 id="nb-heading" data-en="Upload to Gemini Notebook">上传到 Gemini Notebook</h2>
      <div class="nb-line">
        <label for="nb-list" data-en="Destination notebook">目标笔记本</label>
        <input id="nb-search" type="search" placeholder="搜索笔记本名称" data-en-placeholder="Search notebooks" aria-label="搜索笔记本名称" data-en-label="Search notebooks"/>
      </div>
      <select id="nb-list" size="4" aria-label="目标笔记本" data-en-label="Destination notebook"></select>
      <div class="nb-line nb-controls">
        <input id="nb-name" maxlength="200" placeholder="新笔记本名称" data-en-placeholder="New notebook name" aria-label="新笔记本名称" data-en-label="New notebook name"/>
        <button id="nb-create" disabled="disabled" data-en="Create Notebook">新建笔记本</button>
        <button id="nb-open" disabled="disabled" data-en="Open Notebook">打开笔记本</button>
      </div>
      <div class="nb-line nb-controls">
        <span id="nb-collection"></span>
        <button id="nb-use-name" disabled="disabled" data-en="Use collection name">填入分类名</button>
        <button id="nb-bind" disabled="disabled" data-en="Bind Collection">绑定当前分类</button>
      </div>
      <div class="nb-line">
        <label for="nb-format" data-en="Upload format">上传内容</label>
        <select id="nb-format">
          <option value="md">MinerU Markdown</option>
          <option value="pdf" data-en="Original PDF">原始 PDF</option>
        </select>
        <label><input id="nb-all" type="checkbox" disabled="disabled"/> <span data-en="Select all">全选</span></label>
        <button id="nb-refresh" disabled="disabled" data-en="Refresh Preview">刷新预览</button>
      </div>
      <div id="nb-files"></div>
      <p id="nb-note"></p>
      <div id="nb-status" role="status" aria-live="polite" data-en="Loading notebooks…">正在获取笔记本列表…</div>
      <footer class="nb-line">
        <button id="nb-read" disabled="disabled" data-en="Notes and questions…">笔记与提问…</button>
        <button id="nb-cancel" data-en="Cancel">取消</button>
        <button id="nb-upload" disabled="disabled" data-en="Upload">上传</button>
      </footer>
    </dialog>`);
  const dialog = fragment.firstElementChild;
  localize(dialog);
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
  const collection = window.ZoteroPane.getSelectedCollection();
  const collectionKey = collection && collection.libraryID + '_' + collection.key;
  const closed = new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
  const element = tag => window.document.createElementNS(dialog.namespaceURI, tag);
  let db, account, rows = [], notebooks = [], choices = [], revision = 0, uploading = false, stop = false;
  const labels = {
    new: tr('新增', 'New'), changed: tr('内容变化，新增来源', 'Changed · add a copy'),
    duplicate: tr('重复，跳过', 'Duplicate · skipped'), unknown: tr('无法确认，请核对', 'Unconfirmed · verify'),
    failed: tr('上次失败，可重试', 'Failed · retry available')
  };
  function valid(book) {
    return typeof book?.id === 'string' && NOTEBOOK_ID.test(book.id) && typeof book.title === 'string';
  }
  function bookLabel(id) {
    const book = notebooks.find(n => n.id === id);
    return book ? (book.title || tr('未命名笔记本', 'Untitled notebook')) + ' · ' + id.slice(-8) : id;
  }
  async function verifyAccount() {
    if (await notebookAccount(options) !== account) {
      throw new NotebookError(tr('账号已变化，请关闭并重新选择。', 'Account changed. Close and reopen to select again.'));
    }
  }
  function update() {
    const available = choices.filter(c => !c.box.disabled);
    const count = available.filter(c => c.box.checked).length;
    all.disabled = !available.length;
    all.checked = count > 0 && count === available.length;
    all.indeterminate = count > 0 && !all.checked;
    upload.disabled = !count || !list.value || dialog.dataset.preview !== 'ready' || name.disabled;
    upload.textContent = tr('上传 ' + count + ' 份', 'Upload ' + count + (count === 1 ? ' file' : ' files'));
    const bound = collectionKey && syncBinding(db, account, collectionKey);
    get('collection').textContent = collectionKey
      ? collection.name + (bound ? ' → ' + bookLabel(bound) : '') : tr('未选择 Zotero 分类', 'No Zotero collection selected');
    get('bind').textContent = bound ? tr('解除绑定', 'Unbind Collection') : tr('绑定当前分类', 'Bind Collection');
    get('bind').disabled = !collectionKey || (!bound && !list.value);
    get('use-name').disabled = !collectionKey || name.disabled;
    get('read').disabled = get('open').disabled = get('refresh').disabled = !list.value;
    if (!notebooks.length || dialog.dataset.preview === 'loading' || dialog.dataset.preview === 'error') return;
    status.textContent = !list.options.length ? tr('没有匹配的笔记本。', 'No matching notebooks.')
      : !list.value ? tr('请选择目标笔记本。', 'Select a destination notebook.') : !count ? tr('没有勾选待上传的来源。', 'No uploads selected.')
      : tr('将上传到 ', 'Upload to ') + list.selectedOptions[0].textContent;
  }
  function filter(selected = '') {
    if (!db) return;
    list.replaceChildren();
    const query = search.value.trim().toLowerCase();
    const prefixes = Map.groupBy(notebooks, book => book.id.slice(0, 8));
    for (const book of notebooks) {
      const name = book.title || tr('未命名笔记本', 'Untitled notebook');
      if (!name.toLowerCase().includes(query) && !book.id.toLowerCase().includes(query)) continue;
      const option = element('option');
      option.value = book.id;
      const prefix = book.id.slice(0, 8);
      option.textContent = name + '  ·  ' + book.source_count + tr(' 个来源', book.source_count === 1 ? ' source' : ' sources') + '  ·  ' +
        (prefixes.get(prefix).length > 1 ? book.id : prefix);
      option.title = name + ' · ' + book.id;
      list.append(option);
    }
    list.value = selected;
    renderFiles();
  }

  function targets(choice) {
    const ids = syncTargets(db, account, choice.row.key, choice.entry.digest, choice.entry.format);
    const text = ids.length ? tr('已上传至 ', 'Uploaded to ') + ids.map(bookLabel).join(', ') : '';
    choice.title.textContent = choice.name + (text ? ' · ' + text : '');
    choice.title.title = choice.title.textContent;
  }
  async function preview(id, rev) {
    status.textContent = tr('正在核对来源与文件摘要…', 'Checking sources and file contents…');
    const sources = await notebookSources(id, options);
    await verifyAccount();
    if (!Array.isArray(sources)) throw new NotebookError(tr('无法读取笔记本来源。', 'Cannot read notebook sources.'));
    const seen = new Set();
    for (const choice of choices) {
      if (revision !== rev || !dialog.open) return;
      if (choice.box.disabled) continue;
      const { box, state, row, entry, path } = choice;
      const digest = await syncFileHash(path || row.path).catch(() => '');
      if (revision !== rev || !dialog.open) return;
      if (!digest) {
        box.checked = false;
        box.disabled = true;
        state.textContent = tr('文件已变更或无法读取', 'File changed or unreadable');
        continue;
      }
      choice.digest = digest;
      if (!path) continue;
      entry.digest = digest;
      const kind = seen.has(digest) ? 'duplicate' : syncPreview(db, entry, sources);
      seen.add(digest);
      state.textContent = labels[kind];
      if (kind === 'duplicate' || kind === 'unknown') {
        box.checked = false;
        box.disabled = true;
      }
      targets(choice);
    }
    if (revision !== rev || !dialog.open) return;
    dialog.dataset.preview = 'ready';
    update();
  }
  function renderFiles() {
    if (!db) return;
    const rev = ++revision;
    const id = list.value, pdf = format.value === 'pdf';
    dialog.dataset.preview = id ? 'loading' : 'empty';
    get('note').textContent = tr('勾选的文件将发送至 Google，笔记本共享成员也可能看到。变化的内容仅新增，不覆盖原来源。',
      'Selected files go to Google and may be visible to notebook members. Changes are added as new sources. ') +
      (pdf ? tr('只上传本机 PDF，跳过 CAJ。', 'Only local PDFs are uploaded. CAJ files are skipped.')
        : tr('缺少 Markdown 时先在本机识别并关联。仅上传 .md 文件，需要原图请选择 PDF。', 'Missing Markdown is parsed locally first. Only .md files are uploaded. Choose PDF for original figures.'));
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
      const label = element('label'), box = element('input'), title = element('span'), state = element('small');
      box.type = 'checkbox';
      box.disabled = !path && !recognizeFirst;
      box.checked = !box.disabled && (row.selected ?? true);
      box.onchange = () => { row.selected = box.checked; update(); };
      const name = pdf ? row.name : row.name.replace(/\.(pdf|caj)$/i, '') + '.md';
      label.title = name + '\n' + (path || row.path || '');
      state.textContent = path ? tr('待核对', 'Pending') : recognizeFirst ? tr('先识别再上传', 'Parse before upload') : tr('本机文件不可用', 'Unavailable locally');
      label.append(box, title, state);
      files.append(label);
      const entry = { account, book:id, format:format.value, key:row.key, title:name };
      const choice = { row, box, state, name, pdf, path, entry, title };
      choices.push(choice);
      targets(choice);
    }
    if (!choices.length) files.textContent = tr('没有选中此格式的文件。', 'No selected files in this format.');
    update();
    if (id) preview(id, rev).catch(error => {
      if (!dialog.open || revision !== rev) return;
      dialog.dataset.preview = 'error';
      status.textContent = error.message || labels.unknown;
      for (const { box, state } of choices) {
        if (!box.disabled) state.textContent = labels.unknown;
        box.disabled = true;
      }
      update();
    });
  }

  cancel.onclick = () => {
    if (!uploading) return dialog.close();
    stop = true;
    cancel.disabled = true;
    status.textContent = tr('当前文件处理完后停止。', 'Stopping after the current file.');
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
  search.oninput = () => filter();
  list.onchange = format.onchange = get('refresh').onclick = renderFiles;
  get('open').onclick = () => {
    if (NOTEBOOK_ID.test(list.value)) Zotero.launchURL('https://notebook.google.com/notebook/' + list.value);
  };
  const name = get('name');
  get('read').onclick = () => {
    try {
      const book = notebooks.find(b => b.id === list.value);
      if (book && !uploading) showNotebookRead(window,items,book,account);
    }
    catch (error) { status.textContent=error.message; }
  };
  get('use-name').onclick = () => {
    if (!collectionKey || name.disabled) return;
    name.value=collection.name;
    name.oninput();
    name.focus();
  };
  name.oninput = () => { get('create').disabled = !db || !name.value.trim(); };
  get('create').onclick = async () => {
    const title = name.value.trim();
    if (!title || title.length > 200 || uploading) return;
    name.disabled = get('create').disabled = true;
    upload.disabled = true;
    let failure;
    try {
      await verifyAccount();
      if (!dialog.open) return;
      const before = await nlm(['notebook','list'],options);
      if (!dialog.open) return;
      if (!Array.isArray(before) || !before.every(valid)) throw notebookImportConflict();
      const same = before.filter(b=>b.title.trim().normalize('NFC').toLowerCase()===title.normalize('NFC').toLowerCase());
      if (same.length) throw new NotebookError(tr('已有同名笔记本，请核对 ID 后选择或改名。','Name already used. Check IDs before selecting or use another name.')+' '+same.map(b=>b.id).join(', '));
      const book = await createNotebook(title, options);
      if (!dialog.open) return;
      if (book.title!==title || before.some(b=>b.id===book.id)) throw notebookImportConflict();
      await verifyAccount();
      await verifiedNotebook(book.id,options,title);
      if (!dialog.open) return;
      if (!valid(book)) throw new NotebookError(tr('未确认新笔记本，请先检查列表。', 'Creation unconfirmed. Check the notebook list.'));
      notebooks.unshift({ source_count:0, ...book });
      name.value = search.value = '';
      filter(book.id);
    }
    catch (error) { failure = error; }
    finally {
      name.disabled = false;
      name.oninput();
      update();
      if (failure) status.textContent = failure.message;
    }
  };
  get('bind').onclick = async () => {
    const id = syncBinding(db, account, collectionKey) ? '' : list.value;
    get('bind').disabled = true;
    try {
      await verifyAccount();
      if (!dialog.open || uploading) return;
      await bindNotebook(db, account, collectionKey, id);
      if (!uploading) update();
    }
    catch (error) { get('bind').disabled = false; status.textContent = error.message; }
  };

  async function send(selected) {
    const id = list.value;
    if (uploading || dialog.dataset.preview !== 'ready' || !NOTEBOOK_ID.test(id) || !selected.length) return;
    uploading = true;
    stop = false;
    for (const { box, state } of choices) {
      if (!box.disabled && !box.checked) state.textContent = tr('未勾选', 'Not selected');
    }
    for (const control of dialog.querySelectorAll('select,input,button')) control.disabled = true;
    cancel.disabled = false;
    cancel.textContent = tr('停止后续', 'Stop after current file');
    let ok = 0, failed = 0, started = 0, localError;
    const batch = { priority: priorityFor(selected.length) }, sent = new Set();
    for (const [index, choice] of selected.entries()) {
      if (stop || !menuID || !dialog.open) break;
      const { row, state, name, pdf, entry } = choice;
      delete state.dataset.failed;
      started++;
      status.textContent = tr('正在处理 ', 'Processing ') + (index + 1) + ' / ' + selected.length +
        tr('，已上传 ' + ok + ' 份', ' · Uploaded ' + ok);
      let submitting = false;
      try {
        let file = pdf ? row.source : row.md;
        let path = choice.path;
        if (!path) {
          if (localError) throw localError;
          if (row.source.deleted || row.source.getFilePath() !== row.path || await fileVersion(row.path) !== row.sourceVersion
              || await syncFileHash(row.path) !== choice.digest) throw new Error(tr('源文件已变化', 'Source changed'));
          state.textContent = tr('识别中…', 'Parsing…');
          if (!await recognize(row.source, batch, text => { state.textContent = text; })) {
            throw new Error(tr('预览后新增了 Markdown，请重新选择并确认。', 'A Markdown file was attached after preview. Select and confirm the files again.'));
          }
          file = linked(row.source);
          path = await file?.getFilePathAsync();
          entry.digest = await syncFileHash(path);
          choice.path = path;
          row.md = file;
          row.mdVersion = await fileVersion(path);
        }
        if (stop || !menuID || !dialog.open) { started--; break; }
        const destination = notebooks.find(book => book.id === id);
        const current = await nlm(['notebook', 'list'], options);
        if (!Array.isArray(current) || !current.some(book => book.id === id && book.title === destination?.title)) {
          throw new NotebookError(tr('目标笔记本已变化，请重新选择。', 'Destination changed. Select the notebook again.'));
        }
        const sources = await notebookSources(id, options);
        await verifyAccount();
        const expected = pdf ? row.sourceVersion : row.mdVersion;
        const version = path && await fileVersion(path);
        if (!version || (expected && version !== expected) || file.deleted || file.getFilePath() !== path
            || !(pdf ? /\.pdf$/i : /\.md$/i).test(path) || await syncFileHash(path) !== entry.digest) {
          throw new Error(tr('文件已变化或丢失', 'File changed or missing'));
        }
        const kind = syncPreview(db, entry, sources);
        if (kind === 'unknown') throw new Error(labels.unknown);
        if (kind === 'duplicate' || sent.has(entry.digest)) { state.textContent = labels.duplicate; continue; }
        if (stop || !menuID || !dialog.open) { started--; break; }
        await recordNotebookSync(db, entry, 'unknown');
        if (file.deleted || file.getFilePath() !== path || await fileVersion(path) !== version) {
          await recordNotebookSync(db, entry, 'failed');
          throw new Error(tr('文件已变化或丢失', 'File changed or missing'));
        }
        if (stop || !menuID || !dialog.open) {
          await recordNotebookSync(db, entry, 'failed');
          started--;
          break;
        }
        sent.add(entry.digest);
        state.textContent = tr('上传中…', 'Uploading…');
        submitting = true;
        const result = await nlm(['source', 'add', id, '--file', path, '--title', name, '--wait'], options);
        if (typeof result?.source_id !== 'string' || !result.source_id.trim()) {
          throw new Error(tr('未收到来源 ID，请先检查笔记本', 'Source ID missing. Check the notebook first.'));
        }
        await recordNotebookSync(db, entry, 'done', result.source_id);
        clearColumnSync();
        targets(choice);
        state.textContent = !pdf && !row.markdown && batch.cached ? tr('已上传（复用缓存）', 'Uploaded from cache') : tr('已上传', 'Uploaded');
        ok++;
      }
      catch (error) {
        failed++;
        state.dataset.failed = 'true';
        state.textContent = error.message;
        if (error.retryable) {
          if (submitting) {
            try { await recordNotebookSync(db, entry, 'failed'); }
            catch (failure) { state.textContent = failure.message; break; }
          }
          const retry = element('button');
          retry.textContent = tr('重试此项', 'Retry file');
          retry.className = 'nb-retry';
          retry.onclick = event => { event.preventDefault(); send([choice]); };
          state.append(retry);
        }
        else if (submitting) state.append(' · ' + labels.unknown);
        if (error instanceof ServiceError) localError = error;
        if (error instanceof NotebookError) break;
      }
    }
    for (const { state } of selected.slice(started)) state.textContent = tr('未上传', 'Not uploaded');
    uploading = false;
    status.textContent = tr('成功 ', 'Uploaded ') + ok + tr('，失败 ', ', failed ') + failed +
      tr('，未上传 ', ', not uploaded ') + (selected.length - ok - failed);
    cancel.textContent = tr('关闭', 'Close');
    cancel.disabled = false;
    for (const retry of dialog.querySelectorAll('.nb-retry')) retry.disabled = false;
    upload.textContent = tr('打开笔记本', 'Open Notebook');
    upload.disabled = false;
    upload.onclick = get('open').onclick;
  }
  upload.onclick = () => send(choices.filter(c => c.box.checked && !c.box.disabled));

  try {
    search.focus();
    const loaded = (async () => {
      lastNotebookAccount = null;
      clearColumnSync();
      account = await notebookAccount(options);
      lastNotebookAccount = account;
      if (!dialog.open) return null;
      return Promise.all([uploadCandidates(items), nlm(['notebook', 'list'], options), loadNotebookSync()]);
    })();
    const data = await Promise.race([loaded, closed.then(() => null)]);
    if (!data || !dialog.open) return;
    [rows, notebooks, db] = data;
    if (!Array.isArray(notebooks) || notebooks.some(n => !valid(n))) {
      throw new Error(tr('笔记本列表格式异常，请检查 nlm 版本。', 'Unexpected notebook list format. Check your nlm version.'));
    }
    notebooks = notebooks.slice();
    if (!notebooks.length) status.textContent = tr('尚无笔记本。可在此新建。', 'No notebooks found. Create one here.');
    name.oninput();
    filter(collectionKey && syncBinding(db, account, collectionKey) || '');
    await closed;
  }
  finally {
    window.document.getElementById('mineru-read')?.close();
    dialog.remove();
    notebookDialog = null;
  }
}
