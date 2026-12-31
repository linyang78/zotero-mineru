let historyDialog;

function showHistory(window, items = window.ZoteroPane.getSelectedItems()) {
  if (historyDialog?.open) return historyDialog;
  const dialog = historyDialog = window.MozXULElement.parseXULToFragment(`
    <dialog xmlns="http://www.w3.org/1999/xhtml" id="mineru-history" aria-labelledby="mh-title">
      <style>
        #mineru-history {
          color-scheme:light dark; --line:color-mix(in srgb,CanvasText 16%,transparent);
          width:min(1120px,94vw); max-height:92vh; overflow:auto; box-sizing:border-box;
          padding:20px; border:1px solid var(--line); border-radius:12px; box-shadow:0 18px 72px #06162955;
          font:menu; font-size:14px; line-height:1.5; color:CanvasText; background:Canvas;
        }
        #mineru-history::backdrop { background:#091c3366; }
        #mineru-history [hidden] { display:none !important; }
        #mineru-history :is(select,input,button) { font:inherit; color:inherit; box-sizing:border-box; padding:5px 9px; border-radius:6px; }
        #mineru-history select { padding-inline-end:24px; max-width:100%; }
        #mineru-history .mh-line { display:flex; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:10px; }
        #mineru-history p { margin:6px 0; overflow-wrap:anywhere; }
        #mineru-history .mh-grow { flex:1; min-width:0; }
        #mh-title { font-size:20px; margin:0; }
        #mineru-history button[aria-pressed="true"] { background:light-dark(#e7f1ff,#233d60); color:light-dark(#174f8f,#a7cfff); }
        #mineru-history .mh-primary { color:white; background:#1763b6; border:1px solid #1763b6; }
        #mineru-history button:disabled { opacity:.55; }
        #mh-pair { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; }
        #mh-pair section { display:flex; flex-direction:column; border:1px solid var(--line); border-radius:8px; overflow:hidden; }
        #mh-pair label { display:grid; gap:5px; padding:10px 12px 0; }
        #mh-pair p { font-size:13px; padding:0 12px; }
        #mh-pair pre { position:relative; overflow:auto; white-space:pre-wrap; overflow-wrap:anywhere; height:36vh; margin:auto 0 0; padding:12px; border-top:1px solid var(--line); font:14px/1.55 Consolas,monospace; }
        #mh-pair mark { color:inherit; background:color-mix(in srgb,#f08c48 30%,transparent); }
        #mh-right mark { background:color-mix(in srgb,#15ad76 30%,transparent); }
        #mineru-history [data-error="true"] { color:light-dark(#9d341d,#ffb2ac); }
        #mh-files { max-height:40vh; overflow:auto; margin-bottom:12px; }
        #mh-files label { display:flex; padding:10px; gap:8px; align-items:flex-start; overflow-wrap:anywhere; }
        #mh-files label:nth-child(odd) { background:color-mix(in srgb,CanvasText 5%,transparent); }
        #mh-files small { display:block; }
        #mh-files strong { max-width:40%; font-weight:500; }
      </style>
      <header class="mh-line">
        <h2 id="mh-title" class="mh-grow" data-en="MinerU Version History">MinerU 版本历史</h2>
        <button id="mh-compare" data-en="Compare and Restore">比较与恢复</button>
        <button id="mh-batch" data-en="Backup and Import">备份与导入</button>
        <button id="mh-close" data-en="Close">关闭</button>
      </header>
      <div id="mh-history">
        <div class="mh-line">
          <label for="mh-document" data-en="Document">文档</label>
          <select id="mh-document" class="mh-grow"></select>
          <button id="mh-refresh" data-en="Refresh">刷新</button>
        </div>
        <p id="mh-warning" data-error="true"></p>
        <div id="mh-pair">
          <section>
            <label><span data-en="Compare from">对比起点</span><select id="mh-before"></select></label>
            <p id="mh-left-meta"></p>
            <pre id="mh-left" tabindex="0" aria-label="左侧版本" data-en-label="Left version"></pre>
          </section>
          <section>
            <label><span data-en="Compare to · restore target">对比目标 · 可恢复此版本</span><select id="mh-after"></select></label>
            <p id="mh-right-meta"></p>
            <pre id="mh-right" tabindex="0" aria-label="右侧版本" data-en-label="Right version"></pre>
          </section>
        </div>
        <div class="mh-line">
          <p class="mh-grow" id="mh-delta"></p>
          <button id="mh-restore" class="mh-primary" data-en="Restore Right Version…">恢复右侧版本…</button>
        </div>
      </div>
      <div id="mh-transfer" hidden="hidden">
        <div class="mh-line">
          <label for="mh-action" data-en="Selected documents">所选文档</label>
          <select id="mh-action">
            <option value="backup" data-en="Back up versions">备份历史版本</option>
            <option value="import" data-en="Verify and import versions">校验并导入历史版本</option>
            <option value="cleanup" data-en="Remove incomplete backups">清理未完成的备份</option>
          </select>
          <input readonly="readonly" id="mh-folder" class="mh-grow" aria-label="备份目录" data-en-label="Backup folder"/>
          <button id="mh-browse" data-en="Browse…">选择目录…</button>
          <button id="mh-scan" data-en="Scan and Preview">扫描并预览</button>
        </div>
        <p id="mh-guide"></p>
        <div id="mh-files"></div>
        <div class="mh-line">
          <label><input type="checkbox" id="mh-all"/> <span data-en="Select eligible">全选可执行项</span></label>
          <span id="mh-count" class="mh-grow"></span>
          <button id="mh-apply" class="mh-primary" data-en="Confirm Selection…">确认执行所选项…</button>
        </div>
      </div>
      <p id="mh-status" role="status" aria-live="polite"></p>
    </dialog>`).firstElementChild;
  const get = name => dialog.querySelector('#mh-' + name);
  const element = (name, text = '') => {
    const node = window.document.createElementNS(dialog.namespaceURI, name);
    node.textContent = text;
    return node;
  };
  const documents = selection(items, true).filter(md => md.libraryID === Zotero.Libraries.userLibraryID);
  const document = get('document'), before = get('before'), after = get('after');
  const action = get('action'), folder = get('folder'), all = get('all');
  let doc, target, entries = [], plans = [], working = false, applying = false, stop = false;
  const operations = {
    original:tr('识别初稿','Original parse'), baseline:tr('现有内容基线','Existing content baseline'),
    legacy:tr('旧版撤销记录','Legacy undo'), restore:tr('恢复','Restored'), manual:tr('手工编辑','Manual edit'),
    formula:tr('公式校对','Equation review'), reparse:tr('重新识别','Reprocessed'), undo:tr('撤销','Undo'),
    external:tr('外部修改','External edit')
  };
  const guides = {
    backup:tr('预览会把当前外部修改记入本机历史。确认后才会备份所选文档的 Markdown 和图片，请选择私密目录。',
      'Preview records external edits in local history. Only confirmation writes backups of selected Markdown and images. Choose a private folder.'),
    import:tr('选择备份根目录或单份备份。只导入校验通过的版本，不改当前正文。实际占用取决于已有内容。请在“比较与恢复”中选择恢复。',
      'Choose the backup root or one backup. Import adds verified versions without changing the current text. Space used depends on existing data. Use Compare and Restore to restore a version.'),
    cleanup:tr('仅清理所选文档未完成的备份，删除后无法撤销。', 'Only incomplete backups of selected documents are removed. Deletion cannot be undone.')
  };
  function message(text, error = false) {
    get('status').textContent = text;
    get('status').dataset.error = String(error);
  }
  function controls() {
    dialog.setAttribute('aria-busy', String(working));
    for (const node of dialog.querySelectorAll('select,button,input')) node.disabled = working;
    if (applying) get('close').disabled = stop;
    if (working) return;
    get('restore').disabled = !target;
    get('scan').disabled = !folder.value || !documents.length;
    document.disabled = !documents.length;
    before.disabled = after.disabled = !entries.length;
    for (const plan of plans) plan.box.disabled = !plan.ready;
    count();
  }
  function command(fn, exclusive = false) {
    return async () => {
      if (working || !dialog.open) return;
      if (exclusive && busy) return message(tr('请先等待当前任务完成。','Wait for the active task to finish.'),true);
      message('');
      working = true;
      if (exclusive) busy = true;
      controls();
      try { await fn(); }
      catch (error) { message(error.message, true); }
      finally {
        if (exclusive) busy = false;
        working = false;
        controls();
      }
    };
  }
  function label(entry, index) {
    return ['V' + (entries.length-index), new Date(entry.time).toLocaleString(uiLanguage()),
      operations[entry.operation] || tr('历史记录','Saved version')].join(' · ');
  }
  function metadata(side, entry, snapshot) {
    const fields = [entry.provider === 'local' ? tr('本地','Local') : entry.provider === 'cloud' ? tr('官方云端','Cloud') : '',
      entry.model, entry.tier, entry.pages && tr('页 ','Pages ') + entry.pages.join('–'),
      entry.images + tr(' 幅图',' images')];
    if (entry.operation === 'baseline') fields.push(tr('旧文件基线，时间为纳入记录时间。','Baseline from an existing file. Time shown is when it was recorded.'));
    if (entry.operation === 'legacy') fields.push(tr('旧版撤销记录，时间为纳入记录时间，原始配图可能不可用。','Legacy undo. Time shown is when it was recorded. Original images may be unavailable.'));
    if (snapshot.missing.length) fields.push(tr('缺图 ','Missing images ') + snapshot.missing.length);
    if (entry.sourceHash !== doc.sourceHash) fields.push(tr('原件不匹配','Source mismatch'));
    const meta = get(side+'-meta');
    meta.textContent = fields.filter(Boolean).join(' · ');
    meta.dataset.error = String(snapshot.missing.length > 0 || entry.sourceHash !== doc.sourceHash);
  }
  function difference(a, b) {
    const left = get('left'), right = get('right');
    let first = 0, x = a.length, y = b.length;
    while (first < x && first < y && a[first] === b[first]) first++;
    while (x > first && y > first && a[x-1] === b[y-1]) { x--; y--; }
    if (first && /[\uD800-\uDBFF]/.test(a[first-1])) first--;
    if (x < a.length && /[\uDC00-\uDFFF]/.test(a[x])) { x++; y++; }
    const removed = a.slice(first,x), added = b.slice(first,y);
    let parts = [[-1,removed],[1,added]];
    // Bound character comparison for a complete rewrite of a long document.
    if (removed.length + added.length <= 8000 && window.require) {
      try { parts = window.require('diff')(removed,added); }
      catch { /* The surrounding unchanged text still provides a bounded comparison. */ }
    }
    left.append(a.slice(0,first));
    right.append(b.slice(0,first));
    for (const [change, text] of parts) {
      if (!text) continue;
      if (change <= 0) left.append(change ? element('mark',text) : text);
      if (change >= 0) right.append(change ? element('mark',text) : text);
    }
    left.append(a.slice(x));
    right.append(b.slice(y));
    for (const pane of [left,right]) pane.scrollTop = Math.max(0,(pane.querySelector('mark')?.offsetTop || 0)-50);
  }
  async function compare() {
    target = null;
    for (const id of ['left','right','left-meta','right-meta','delta']) get(id).replaceChildren();
    const a = entries[before.selectedIndex], b = entries[after.selectedIndex];
    if (!a || !b) return;
    const left = await readVersion(doc,a);
    const right = a === b ? left : await readVersion(doc,b);
    metadata('left',a,left);
    metadata('right',b,right);
    difference(left.text,right.text);
    const files = new Map(left.files.map(f => [f.name,f.digest]));
    let changes = 0;
    for (const file of right.files) {
      if (files.get(file.name) !== file.digest) changes++;
      files.delete(file.name);
    }
    const summary = [left.text === right.text ? tr('正文相同','Same text') : tr('高亮显示修改区段','Changed sections highlighted'),
      tr('配图变化 ','Image changes ') + (changes + files.size)];
    if (left.map !== right.map) summary.push(tr('页码映射有变化','Page map changed'));
    if (!doc.problem && !b.missing && !right.missing.length && b.sourceHash === doc.sourceHash) {
      if (await versionChanged(doc,b)) target = b;
      else summary.push(tr('右侧与当前内容相同','Right version matches current content'));
    }
    get('delta').textContent = summary.join(' · ');
  }
  async function load() {
    target = doc = null;
    entries = [];
    before.replaceChildren();
    after.replaceChildren();
    await compare();
    if (!documents.length) throw new Error(tr('请先选择个人文库中已识别的文档。','Select a parsed document in your personal library.'));
    doc = await reviewDocument([documents[document.selectedIndex]]);
    get('warning').textContent = doc.problem || '';
    entries = await listVersions(doc);
    if (!doc.problem && entries.length && await versionChanged(doc,entries[0])) {
      await recordVersion(doc,{operation:'external'});
      entries = await listVersions(doc);
    }
    for (const [i,entry] of entries.entries()) {
      const option = element('option',label(entry,i));
      option.value = entry.id;
      before.append(option);
      after.append(option.cloneNode(true));
    }
    before.selectedIndex = 0;
    after.selectedIndex = Math.min(1,entries.length-1);
    await compare();
  }
  function tab(batch) {
    get('compare').setAttribute('aria-pressed', String(!batch));
    get('batch').setAttribute('aria-pressed', String(batch));
    get('history').hidden = batch;
    get('transfer').hidden = !batch;
    resetPlan();
  }
  function resetPlan() {
    plans = [];
    get('files').replaceChildren();
    get('guide').textContent = guides[action.value];
    message('');
    if (!working) controls();
  }
  function count() {
    const eligible = plans.filter(p => p.ready);
    const chosen = eligible.filter(p => p.box.checked);
    const bytes = chosen.reduce((total,p) => total + p.row.bytes,0);
    const size = bytes < 1024 ? bytes+' B' : bytes < 1048576 ? (bytes/1024).toFixed(1)+' KiB' : (bytes/1048576).toFixed(2)+' MiB';
    all.checked = eligible.length > 0 && eligible.length === chosen.length;
    all.indeterminate = chosen.length > 0 && !all.checked;
    all.disabled = !eligible.length;
    get('apply').disabled = !chosen.length;
    get('count').textContent = tr('已选 ','Selected ') + chosen.length + ' / ' + eligible.length + ' · ' + size;
    return chosen;
  }
  localize(dialog);
  for (const md of documents) {
    const option = element('option',md.getField('title').replace(MARKER,'') + ' · ' + md.key);
    option.value = md.key;
    document.append(option);
  }
  before.onchange = after.onchange = command(compare);
  document.onchange = get('refresh').onclick = command(load,true);
  get('compare').onclick = command(async () => { tab(false); await load(); },true);
  get('batch').onclick = () => tab(true);
  get('restore').onclick = command(async () => {
    if (!target) return;
    const warning = doc.md.isStoredFileAttachment() ? tr('\n内部附件按 Zotero 设置参与同步。','\nStored attachments follow Zotero file sync settings.') : '';
    if (!window.confirm(document.selectedOptions[0].textContent + '\n' + after.selectedOptions[0].textContent +
      tr('\n用右侧版本替换当前 Markdown？恢复操作会留下新版本。','\nReplace the current Markdown with the right version? This creates a new version.') + warning)) return;
    const entry = target;
    target = null;
    await restoreVersion(doc,entry);
    await load();
    message(tr('已恢复，当前内容已记入历史。','Restored and recorded in history.'));
  },true);
  action.onchange = resetPlan;
  get('browse').onclick = command(async () => {
    const path = await chooseExportFolder(window,tr('选择本机备份目录','Choose a local backup folder'));
    if (!path) return;
    resetPlan();
    folder.value = componentRoot(path);
  });
  get('scan').onclick = command(async () => {
    resetPlan();
    if (!documents.length || !folder.value) return;
    const rows = await historyBackupPlan(items,{action:action.value,folder:folder.value});
    for (const row of rows) {
      const label = element('label'), box = element('input'), title = element('span',row.name);
      box.type = 'checkbox';
      box.onchange = count;
      title.className = 'mh-grow';
      const size = row.bytes < 1024 ? row.bytes+' B' : (row.bytes/1024).toFixed(1)+' KiB';
      title.append(element('small',[row.versions + tr(' 个版本',' versions'), row.images + tr(' 幅图',' images'),size].join(' · ')));
      if (row.path) title.append(element('small',action.value === 'backup' ? row.path : PathUtils.filename(row.path)));
      if (row.target) title.append(element('small','→ ' + row.target));
      const result = element('strong',row.issues.join(' · ') || (row.ready ? tr('可执行','Ready') : tr('已跳过','Skipped')));
      result.dataset.error = String(!!row.issues.length);
      label.append(box,title,result);
      get('files').append(label);
      plans.push({row,box,result,ready:row.ready});
    }
    message(rows.length ? '' : tr('无匹配版本。','No matching versions.'));
  },true);
  all.onchange = () => {
    for (const {box,ready} of plans) if (ready) box.checked = all.checked;
    count();
  };
  get('apply').onclick = command(async () => {
    const selected = plans.filter(p => p.ready && p.box.checked);
    if (!selected.length || !window.confirm(action.selectedOptions[0].textContent + '\n' + folder.value +
      '\n' + get('count').textContent + '\n' + guides[action.value])) return;
    applying = true;
    stop = false;
    get('close').disabled = false;
    get('close').textContent = tr('停止后续','Stop after current item');
    let changes = 0, failed = 0, done = 0;
    for (const {row,result} of selected) {
      if (!dialog.open || !menuID || stop) break;
      message(tr('正在处理 ','Processing ') + (done+1) + ' / ' + selected.length);
      try {
        changes += await applyHistoryBackup(row);
        result.textContent = tr('已完成','Done');
      }
      catch (error) {
        failed++;
        result.textContent = error.message;
        result.dataset.error = 'true';
      }
      done++;
    }
    for (const p of plans) p.ready = false;
    applying = false;
    get('close').textContent = tr('关闭','Close');
    message((action.value === 'cleanup' ? tr('清理文件 ','Files removed ') : tr('版本数 ','Versions ')) + changes +
      tr(' · 失败 ',' · Failed ') + failed + tr(' · 未执行 ',' · Skipped ') + (selected.length-done), failed > 0);
  },true);
  get('close').onclick = () => {
    if (!applying) return dialog.close();
    stop = true;
    get('close').disabled = true;
  };
  dialog.oncancel = event => { event.preventDefault(); get('close').click(); };
  dialog.onclose = () => {
    dialog.remove();
    if (historyDialog === dialog) historyDialog = null;
  };
  tab(documents.length > 1);
  window.document.documentElement.append(dialog);
  dialog.showModal();
  if (documents.length <= 1) command(load,true)();
  return dialog;
}
