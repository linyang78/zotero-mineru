let reviewDialog;

function showReview(window, items = window.ZoteroPane.getSelectedItems(), index, candidate) {
  if (reviewDialog?.open) return reviewDialog;
  const dialog = reviewDialog = window.MozXULElement.parseXULToFragment(`
    <dialog xmlns="http://www.w3.org/1999/xhtml" id="mineru-review" aria-labelledby="mr-title">
      <style>
        #mineru-review {
          width:min(1060px,94vw); max-height:92vh; overflow:auto; padding:20px; box-sizing:border-box;
          font:menu; font-size:14px; color-scheme:light dark; color:CanvasText; background:Canvas;
          border:1px solid color-mix(in srgb,CanvasText 20%,transparent); border-radius:12px;
          box-shadow:0 18px 70px #0004;
        }
        #mineru-review::backdrop { background:#09193259; }
        #mineru-review .mr-row { display:flex; align-items:center; flex-wrap:wrap; gap:8px; margin:10px 0; }
        #mineru-review [hidden] { display:none !important; }
        #mr-title { font-size:20px; margin:0; }
        #mr-name { flex:1; overflow-wrap:anywhere; }
        #mineru-review :is(button,select,input) { font:inherit; border-radius:5px; padding:5px 9px; }
        #mineru-review select { padding-inline-end:24px; }
        #mineru-review input[type="number"] { width:72px; }
        #mineru-review :is(p,ul) { margin:6px 0; line-height:1.45; overflow-wrap:anywhere; }
        #mr-issues { max-height:11vh; overflow:auto; }
        #mr-panels { display:flex; gap:12px; flex-wrap:wrap; }
        #mr-panels label { flex:1; min-width:min(290px,100%); font-weight:600; }
        #mr-panels textarea {
          width:100%; height:27vh; display:block; margin-top:6px; padding:10px;
          font:14px/1.5 Consolas,monospace; border-radius:6px; box-sizing:border-box; resize:vertical;
        }
        #mr-diff { white-space:pre-wrap; overflow-wrap:anywhere; max-height:12vh; overflow:auto; }
        #mr-diff del, #mr-diff ins { display:block; text-decoration:none; padding:3px 6px; }
        #mr-diff del { background:color-mix(in srgb,#e55555 16%,transparent); }
        #mr-diff ins { background:color-mix(in srgb,#10ae65 16%,transparent); }
        #mr-original { white-space:pre-wrap; max-height:18vh; overflow:auto; }
        #mr-status { flex:1; }
        #mineru-review [data-error="true"] { color:light-dark(#9a321b,#ffb2ac); }
        #mr-save { background:#145eac; color:white; border:1px solid #145eac; }
        #mr-save:disabled { opacity:.55; }
      </style>
      <div class="mr-row">
        <h2 id="mr-title" data-en="MinerU Quality Review">MinerU 质量复核</h2>
        <span id="mr-name"></span>
        <button id="mr-close" data-en="Close">关闭</button>
      </div>
      <p id="mr-guide" data-en="Flags are suggestions for review. Check equations, numbering and column order against the source.">检查结果只提示疑点，不代表公式正确率。请对照原文核对公式、编号和分栏顺序。</p>
      <p id="mr-warning" data-error="true"></p>
      <div class="mr-row">
        <label for="mr-page" data-en="Page and flags">页码与疑点</label>
        <select id="mr-page"></select>
        <button id="mr-prev" data-en="Previous">上一页</button>
        <button id="mr-next" data-en="Next">下一页</button>
        <button id="mr-open" data-en="Open PDF in Reader">在阅读器打开原页</button>
        <span id="mr-count"></span>
      </div>
      <ul id="mr-issues" aria-live="polite"></ul>
      <div class="mr-row">
        <label for="mr-start" data-en="Reprocess pages">重新识别第</label>
        <input type="number" id="mr-start" min="1"/>
        <label for="mr-end" data-en="through">至</label>
        <input type="number" id="mr-end" min="1"/>
        <label for="mr-provider" data-en="Using">页 · 方式</label>
        <select id="mr-provider">
          <option value="" data-en="Choose…">请选择…</option>
          <option value="local" data-en="Local GPU">本地 GPU</option>
          <option value="cloud" data-en="MinerU Cloud">MinerU 官方云端</option>
        </select>
        <button id="mr-run" data-en="Reprocess and Preview…">重新识别并预览…</button>
      </div>
      <details id="mr-initial" hidden="hidden">
        <summary data-en="Current text differs from the initial parse. Show the full original.">当前内容与识别初稿不同，展开核对完整初稿</summary>
        <pre id="mr-original"></pre>
      </details>
      <div id="mr-panels">
        <label><span data-en="Current Markdown">当前 Markdown</span>
          <textarea id="mr-before" readonly="readonly" spellcheck="false"></textarea>
        </label>
        <label id="mr-candidate" hidden="hidden"><span id="mr-label"></span>
          <textarea id="mr-after" spellcheck="false"></textarea>
        </label>
      </div>
      <p id="mr-summary"></p>
      <pre id="mr-diff" hidden="hidden"></pre>
      <div class="mr-row">
        <p id="mr-status" role="status"></p>
        <button id="mr-undo" data-en="Undo Last Save…">撤销上次保存…</button>
        <button id="mr-discard" data-en="Discard Preview">放弃预览</button>
        <button id="mr-save" data-en="Save Reviewed Pages…">保存复核结果…</button>
      </div>
    </dialog>`).firstElementChild;
  const get = id => dialog.querySelector('#mr-' + id);
  const page = get('page'), start = get('start'), end = get('end'), provider = get('provider');
  const before = get('before'), after = get('after');
  const element = (tag, text) => {
    const node = window.document.createElementNS(dialog.namespaceURI, tag);
    node.textContent = text;
    return node;
  };
  let doc, preview, working = false, parsing = false;
  const pdf = () => /\.pdf$/i.test(doc?.sourcePath || '');
  const canWrite = () => doc?.mapped && !doc.problem;
  const range = () => start.value === end.value ? start.value : start.value + '–' + end.value;
  function message(text, error = false) {
    get('status').textContent = text;
    get('status').dataset.error = String(error);
  }
  function controls() {
    dialog.setAttribute('aria-busy', String(working));
    const locked = working || !doc || !!preview;
    page.disabled = locked;
    get('prev').disabled = locked || page.selectedIndex < 1;
    get('next').disabled = locked || page.selectedIndex >= page.options.length - 1;
    get('open').disabled = working || !pdf() || !!doc?.problem;
    start.disabled = end.disabled = provider.disabled = locked || !canWrite();
    get('run').disabled = provider.disabled || !provider.value;
    get('undo').disabled = locked || !canWrite() || !doc.canUndo;
    get('discard').disabled = working || !preview;
    get('save').disabled = working || !preview || !canWrite() || !after.value.trim();
    after.disabled = working;
    get('close').disabled = working && !parsing;
  }
  async function perform(action, exclusive = true) {
    if (working) return;
    if (exclusive && busy) return message(tr('请先等待本批任务完成。', 'Wait for the current batch to finish.'), true);
    working = true;
    if (exclusive) busy = true;
    controls();
    try { await action(); }
    catch (error) { message(error.message, true); }
    finally {
      if (exclusive) busy = false;
      working = false;
      controls();
    }
  }
  function selectPage(index) {
    page.selectedIndex = index;
    const selected = doc.pages[index];
    start.value = end.value = selected.number;
    const flags = selected.issues.length ? selected.issues : [tr('本页未检出疑点。', 'No flags on this page.')];
    get('issues').replaceChildren(...flags.map(text => element('li', text)));
    before.value = doc.mapped ? doc.text.slice(selected.start, selected.end) : doc.text;
    before.scrollTop = 0;
    message('');
    controls();
  }
  function clearPreview() {
    preview = null;
    get('initial').hidden = true;
    get('initial').open = false;
    get('original').textContent = '';
    after.value = get('summary').textContent = '';
    get('diff').replaceChildren();
    get('diff').hidden = get('candidate').hidden = true;
  }
  async function load(index) {
    clearPreview();
    doc = null;
    const next = await reviewDocument(items);
    if (!dialog.open) return;
    if (!next.pages?.length) throw new Error(tr('没有可复核的页面。', 'No pages available for review.'));
    doc = next;
    get('name').textContent = doc.source?.attachmentFilename || PathUtils.filename(doc.path);
    const warnings = [doc.problem];
    if (!doc.mapped) warnings.push(tr('页码映射不完整。仅显示完整 Markdown，不可按页保存。',
      'Page mapping is incomplete. Showing the entire Markdown without page editing.'));
    if (!pdf()) warnings.push(tr('请使用原阅读器核对 CAJ。', 'Check the CAJ file in its original reader.'));
    get('warning').textContent = warnings.filter(Boolean).join(' ');
    start.max = end.max = doc.pages.length;
    const flagged = doc.pages.filter(p => p.issues.length);
    get('count').textContent = tr('有疑点的页面 ', 'Flagged pages ') + flagged.length + ' / ' + doc.pages.length;
    page.replaceChildren(...doc.pages.map(p => {
      const option = element('option', tr('第 ' + p.number + ' 页', 'Page ' + p.number) + (p.issues.length ? ' · ' + p.issues.length + tr(' 项', ' flags') : ''));
      option.value = p.number;
      return option;
    }));
    selectPage(Math.min(index ?? Math.max(0, doc.pages.findIndex(p => p.issues.length)), doc.pages.length - 1));
  }
  function diff() {
    const oldLines = before.value.split('\n'), newLines = after.value.split('\n');
    let first = 0, a = oldLines.length, b = newLines.length;
    while (first < a && first < b && oldLines[first] === newLines[first]) first++;
    while (a > first && b > first && oldLines[a-1] === newLines[b-1]) { a--; b--; }
    const changed = a > first || b > first;
    get('summary').textContent = changed
      ? tr('首处差异在第 ' + (first+1) + ' 行。下方摘录变化区段。', 'First change at line ' + (first+1) + '. Changed section excerpt below.')
      : tr('文本相同。请另行核对图片。', 'Text is unchanged. Check images separately.');
    const excerpt = (lines, last) => lines.slice(first, Math.min(last, first+4)).join('\n').slice(0,600);
    get('diff').replaceChildren(element('del', '− ' + excerpt(oldLines, a)), element('ins', '+ ' + excerpt(newLines, b)));
    get('diff').hidden = !changed;
    controls();
  }
  page.onchange = () => selectPage(page.selectedIndex);
  get('prev').onclick = () => selectPage(page.selectedIndex-1);
  get('next').onclick = () => selectPage(page.selectedIndex+1);
  start.onchange = () => { if (start.validity.valid && start.value) selectPage(start.valueAsNumber-1); };
  provider.onchange = controls;
  get('open').onclick = () => perform(async () => {
    const location = doc.mapped || doc.pages.length > 1 ? { pageIndex: page.selectedIndex } : undefined;
    await Zotero.Reader.open(doc.source.id, location, { openInWindow:true });
  }, false);
  get('run').onclick = () => perform(async () => {
    const from = start.valueAsNumber, to = end.valueAsNumber, mode = provider.value;
    if (!canWrite() || !['local','cloud'].includes(mode)) return;
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > doc.pages.length) {
      throw new Error(tr('请填写有效的连续页码。', 'Enter a valid consecutive page range.'));
    }
    if (mode === 'cloud') {
      if (to-from+1 > 200) throw new Error(tr('官方云端最多 200 页。', 'MinerU Cloud accepts up to 200 pages.'));
      if (!window.confirm(get('name').textContent + '\n' + tr(
        '仅将第 ' + range() + ' 页以 PDF 发送至 mineru.net？上限 200 MB、200 页，可能消耗付费额度。请确认有权上传。',
        'Send only pages ' + range() + ' as a PDF to mineru.net? Limits are 200 MB and 200 pages. Charges may apply. Confirm permission to upload.'))) return;
    }
    message(tr('正在识别所选页…', 'Parsing selected pages…'));
    let result;
    parsing = true;
    controls();
    try {
      result = await reparsePages(doc, from, to, mode, text => {
        if (!dialog.open) throw new Error(tr('已停止等待。', 'Stopped waiting.'));
        message(text);
      });
    }
    finally { parsing = false; }
    if (!dialog.open || !menuID) return;
    displayPreview(result);
  });
  function displayPreview(result) {
    preview = result;
    get('initial').hidden = !result.conflict;
    get('original').textContent = result.initial || '';
    before.value = result.before;
    after.value = result.after;
    after.readOnly = result.end !== result.start || result.segments?.length > 1;
    get('label').textContent = after.readOnly ? tr('候选结果（逐页识别可编辑）', 'Candidate (reprocess one page to edit)')
      : tr('候选结果（可编辑）', 'Candidate (editable)');
    get('candidate').hidden = false;
    diff();
    message(tr('尚未保存。请核对原文、人工修改和图片。', 'Not saved. Check the source, edits and figures.'));
  }
  after.oninput = diff;
  get('discard').onclick = () => {
    clearPreview();
    selectPage(page.selectedIndex);
  };
  get('save').onclick = () => perform(async () => {
    if (!preview || !canWrite() || !after.value.trim()) return;
    if (!window.confirm((preview.conflict ? tr('当前稿与初稿不同，继续将替换选区内的修改。\n', 'This replaces edits in the selected range.\n') : '') + tr('用已复核的结果替换第 ' + range() + ' 页？请先保留所需的人工修改。可撤销上次保存。',
      'Replace pages ' + range() + ' with the reviewed result? Preserve any edits you need. The last save can be undone.'))) return;
    if (!after.readOnly) preview.after = after.value;
    await savePageChange(doc, preview);
    await load(start.valueAsNumber-1);
    message(tr('已保存复核结果。', 'Reviewed pages saved.'));
  });
  get('undo').onclick = () => perform(async () => {
    if (!canWrite() || !doc.canUndo || !window.confirm(tr('恢复上次保存前的 Markdown？', 'Restore the Markdown from before the last save?'))) return;
    await undoPageChange(doc);
    await load(page.selectedIndex);
    message(tr('已恢复。', 'Restored.'));
  });
  get('close').onclick = () => {
    if (parsing) {
      if (window.confirm(tr('停止等待且不保存？已提交的任务可能继续运行或计费。', 'Stop waiting without saving? A submitted job can still run or incur charges.'))) dialog.close();
    }
    else if (!working && (!preview || window.confirm(tr('放弃未保存的预览？', 'Discard the unsaved preview?')))) dialog.close();
  };
  dialog.oncancel = event => { event.preventDefault(); get('close').click(); };
  dialog.onclose = () => {
    dialog.remove();
    if (reviewDialog === dialog) reviewDialog = null;
  };
  localize(dialog);
  window.document.documentElement.append(dialog);
  dialog.showModal();
  message(tr('正在检查 Markdown…', 'Checking Markdown…'));
  perform(async () => {
    await load(index);
    if (!candidate || !dialog.open) return;
    if (!canWrite() || !candidate.id.endsWith('-' + doc.sourceHash)) throw reviewConflict();
    start.value = 1;
    end.value = doc.pages.length;
    displayPreview(await pageCandidate(doc, 1, doc.pages.length, {...candidate, markdown:candidate.candidate}));
  }, false);
  return dialog;
}
