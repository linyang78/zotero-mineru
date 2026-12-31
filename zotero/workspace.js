let workspaceDialog;

function showWorkspace(window, items = window.ZoteroPane.getSelectedItems(), initialPage = 1) {
  if (workspaceDialog?.open) return workspaceDialog;
  const dialog = workspaceDialog = window.MozXULElement.parseXULToFragment(`
    <dialog xmlns="http://www.w3.org/1999/xhtml" id="mineru-workspace" aria-labelledby="mw-heading" aria-busy="true">
      <style>
        #mineru-workspace {
          color-scheme:light dark; --ink:light-dark(#172538,#edf1f8); --muted:light-dark(#516379,#b1bfd0);
          --accent:light-dark(#165fae,#8dc3ff); --tint:light-dark(#e8f2ff,#213e60);
          --line:light-dark(#d9e1ea,#424953); --surface:light-dark(#fff,#22272f);
          --base:light-dark(#eff3f7,#171b21); --paper:light-dark(#e4eaf1,#101317);
          width:min(1620px,96vw); height:94vh; max-width:96vw; max-height:94vh; margin:auto; padding:0;
          box-sizing:border-box; color:var(--ink); background:var(--base); border:1px solid var(--line);
          border-radius:14px; box-shadow:0 18px 72px #06162955; overflow:hidden;
          font:menu; font-size:14px; line-height:1.45;
        }
        #mineru-workspace[open] { display:flex; flex-direction:column; }
        #mineru-workspace::backdrop { background:#091c3366; }
        #mineru-workspace [hidden] { display:none !important; }
        #mineru-workspace :is(button,input,textarea) { font:inherit; color:inherit; box-sizing:border-box; }
        #mineru-workspace .mw-tools button {
          padding:5px 10px; border:1px solid var(--line); min-height:30px; font-size:13px; font-weight:500;
          border-radius:6px; background:var(--surface); white-space:nowrap; cursor:pointer;
        }
        #mineru-workspace .mw-tools .mw-icon { width:30px; padding:0; display:grid; place-items:center; }
        #mineru-workspace .mw-tools button:hover:enabled { color:var(--accent); background:var(--tint); border-color:var(--accent); }
        #mineru-workspace .mw-tools .mw-primary { background:#1763b6; border-color:#1763b6; color:white; }
        #mineru-workspace .mw-tools .mw-primary:hover:enabled { background:#104f97; color:white; }
        #mineru-workspace .mw-tools button:disabled { opacity:.5; cursor:default; }
        #mineru-workspace :focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
        #mineru-workspace :is(.mw-tools,.mw-flex) { display:flex; align-items:center; gap:6px; }
        #mineru-workspace .mw-tools svg { display:block; flex:none; width:17px; height:17px; stroke:currentColor; stroke-width:1.8; fill:none; stroke-linecap:round; stroke-linejoin:round; }
        #mw-header { display:grid; grid-template-columns:minmax(0,1fr) auto minmax(0,1fr); gap:16px; padding:13px 18px; align-items:center; background:var(--surface); border-bottom:1px solid var(--line); }
        #mw-heading { min-width:0; margin:0; font-size:15px; line-height:1.4; }
        #mw-heading small { display:block; font-size:11px; letter-spacing:.05em; color:var(--accent); }
        #mw-name { display:block; white-space:nowrap; text-overflow:ellipsis; overflow:hidden; }
        #mw-actions { justify-content:flex-end; }
        #mw-page { text-align:center; width:56px; padding:4px 0; border:1px solid var(--line); border-radius:5px; background:var(--base); appearance:textfield; }
        #mw-total, #mw-mode, #mw-metrics, #mw-shortcuts { color:var(--muted); font-size:12px; }
        #mw-warning { color:light-dark(#7b4315,#ffce94); padding:7px 18px 0; font-size:13px; }
        #mw-body { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; padding:12px 12px 0; flex:1; min-height:0; }
        #mw-body .mw-pane { min-width:0; display:flex; flex-direction:column; overflow:hidden; background:var(--surface); border:1px solid var(--line); border-radius:9px; }
        #mw-body .mw-bar { padding:9px 12px; border-bottom:1px solid var(--line); flex-wrap:wrap; }
        #mw-body .mw-bar strong { margin-inline-end:auto; font-size:14px; }
        #mw-body .mw-bar #mw-mode { margin-inline-end:auto; }
        #mw-fit { min-width:62px; font-variant-numeric:tabular-nums; }
        #mw-paper,#mw-markdown { flex:1; min-height:0; overflow:auto; scrollbar-gutter:stable; overscroll-behavior:contain; }
        #mw-paper { padding:12px; background:var(--paper); }
        #mw-sheet { position:relative; width:max-content; margin:auto; background:white; box-shadow:0 1px 6px #0b1e3433; }
        #mw-canvas { display:block; }
        #mw-canvas[data-selecting="true"] { cursor:crosshair; touch-action:none; }
        #mw-marker { position:absolute; pointer-events:none; box-sizing:border-box; background:#ffcb325e; outline:2px solid #cf7800; outline-offset:2px; border-radius:2px; }
        #mw-placeholder { padding:32px 20px; color:var(--muted); text-align:center; }
        #mw-markdown { padding:18px 22px 30px; font-size:15px; line-height:1.7; overflow-wrap:anywhere; }
        #mineru-workspace #mw-editor { flex:1; min-height:0; width:100%; resize:none; padding:18px; border:none; color:var(--ink); background:var(--surface); font:14px/1.6 Consolas,monospace; tab-size:4; }
        #mineru-workspace #mw-editor:focus-visible { outline-offset:-2px; }
        #mw-diff { max-height:42%; padding:10px 14px; border-top:1px solid var(--line); overflow:auto; }
        #mw-diff pre { white-space:pre-wrap; overflow-wrap:anywhere; margin:4px 0 8px; padding:6px; font:13px/1.5 Consolas,monospace; }
        #mw-formula-panel { padding:12px 16px; max-height:40%; overflow:auto; background:var(--base); border-bottom:1px solid var(--line); }
        #mw-formula-panel .mw-tools { flex-wrap:wrap; margin:8px 0; }
        #mw-formula-original { white-space:pre-wrap; overflow-wrap:anywhere; margin:6px 0; font:14px/1.5 Consolas,monospace; }
        #mw-formula-math, #mw-candidate-math { overflow:auto; font-size:18px; padding:4px 0; }
        #mw-region[aria-pressed="true"] { background:var(--tint); color:var(--accent); border-color:var(--accent); }
        #mw-old { background:color-mix(in srgb,#e55555 13%,transparent); }
        #mw-new { background:color-mix(in srgb,#10ae65 13%,transparent); }
        #mw-footer { padding:9px 18px 11px; font-size:13px; }
        #mw-status { flex:1; overflow-wrap:anywhere; }
        #mw-status[data-error="true"] { color:light-dark(#a92d25,#ffb3ae); }
        @media (max-width:930px) { #mw-shortcuts,#mw-mode { display:none; } #mw-header { gap:8px; padding:10px; } }
        @media (max-width:740px) { #mw-header { grid-template-columns:1fr auto; } #mw-heading { grid-column:1/-1; } #mw-body { gap:6px; padding:6px 6px 0; } }
      </style>
      <header id="mw-header">
        <h2 id="mw-heading"><small data-en="MinerU · Document workspace">MinerU · 对照工作区</small><span id="mw-name"></span></h2>
        <nav class="mw-tools" aria-label="翻页" data-en-label="Page navigation">
          <button id="mw-prev" class="mw-icon" aria-label="上一页" data-en-label="Previous page" aria-keyshortcuts="PageUp">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" aria-hidden="true"><path d="m15 6-6 6 6 6"/></svg>
          </button>
          <input id="mw-page" type="number" min="1" value="1" aria-label="页码" data-en-label="Page number"/>
          <span id="mw-total"></span>
          <button id="mw-next" class="mw-icon" aria-label="下一页" data-en-label="Next page" aria-keyshortcuts="PageDown">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>
          </button>
        </nav>
        <div id="mw-actions" class="mw-tools">
          <button id="mw-history" data-en="History">版本历史</button>
          <button id="mw-review" data-en="Review">质量复核</button>
          <button id="mw-export" data-en="Export…">导出…</button>
          <button id="mw-close" class="mw-icon" aria-label="关闭" data-en-label="Close" aria-keyshortcuts="Escape">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
          </button>
        </div>
      </header>
      <div id="mw-warning" hidden="hidden"></div>
      <div id="mw-body">
        <section class="mw-pane" aria-labelledby="mw-source">
          <div class="mw-tools mw-bar">
            <strong id="mw-source">PDF</strong>
            <button id="mw-out" class="mw-icon" aria-label="缩小" data-en-label="Zoom out">−</button>
            <button id="mw-fit" aria-label="适应宽度" data-en-label="Fit width">100%</button>
            <button id="mw-in" class="mw-icon" aria-label="放大" data-en-label="Zoom in">+</button>
            <button id="mw-open" data-en="Open in Reader">原文阅读器</button>
          </div>
          <div id="mw-paper" tabindex="0" aria-labelledby="mw-source">
            <div id="mw-placeholder" data-en="Opening source…">正在打开原文…</div>
            <div id="mw-sheet" hidden="hidden">
              <canvas id="mw-canvas" aria-label="原文页面" data-en-label="Original page"></canvas>
              <div id="mw-marker" hidden="hidden"></div>
            </div>
          </div>
        </section>
        <section class="mw-pane" aria-labelledby="mw-heading-md">
          <div class="mw-tools mw-bar">
            <strong id="mw-heading-md">Markdown</strong>
            <span id="mw-mode"></span>
            <button id="mw-formula" hidden="hidden" data-en="Review equation">校对公式</button>
            <button id="mw-undo" data-en="Undo Save…">撤销保存…</button>
            <button id="mw-edit" class="mw-primary" data-en="Edit" aria-keyshortcuts="Control+e">编辑</button>
            <button id="mw-discard" hidden="hidden" data-en="Cancel">取消</button>
            <button id="mw-preview" hidden="hidden" data-en="Compare">对比修改</button>
            <button id="mw-save" class="mw-primary" hidden="hidden" data-en="Save…" aria-keyshortcuts="Control+s">保存…</button>
          </div>
          <div id="mw-markdown" tabindex="0" aria-labelledby="mw-heading-md"></div>
          <section id="mw-formula-panel" hidden="hidden">
            <strong id="mw-formula-title"></strong>
            <div id="mw-formula-math"></div>
            <pre id="mw-formula-original"></pre>
            <div class="mw-tools">
              <button id="mw-auto" data-en="Use detected box">使用定位框</button>
              <button id="mw-region" aria-pressed="false" data-en="Draw on PDF">在原页框选</button>
              <button id="mw-recognize" data-en="Reprocess box locally">本地识别选区</button>
            </div>
            <label for="mw-editor" data-en="Edit LaTeX below, without delimiters. The original number is retained.">在下方校对 LaTeX，不含定界符。保存时保留原公式编号。</label>
          </section>
          <textarea id="mw-editor" hidden="hidden" spellcheck="false" aria-label="编辑 Markdown" data-en-label="Edit Markdown"></textarea>
          <section id="mw-diff" hidden="hidden">
            <strong id="mw-diff-label"></strong>
            <div data-en="− Original">− 原文</div><pre id="mw-old"></pre>
            <div data-en="+ Edited">+ 修改后</div><pre id="mw-new"></pre>
            <div id="mw-candidate-math" hidden="hidden"></div>
          </section>
        </section>
      </div>
      <footer id="mw-footer" class="mw-flex">
        <span id="mw-status" role="status" data-en="Opening document…">正在打开文档…</span>
        <span id="mw-metrics"></span>
        <span id="mw-shortcuts" data-en=" · PgUp / PgDn to turn pages"> · PgUp / PgDn 翻页</span>
      </footer>
    </dialog>`).firstElementChild;

  const get = id => dialog.querySelector('#mw-' + id);
  const paper = get('paper'), canvas = get('canvas'), marker = get('marker');
  const markdown = get('markdown'), editor = get('editor'), page = get('page');
  let doc, viewer, number = 1, zoom = 1, working = false, editing = false;
  let initial = '', compared = null, pdfWidth = 0, resizeTimer;
  let equation, region, drawing = false, anchor;
  const pdf = () => /\.pdf$/i.test(doc?.sourcePath || '');
  const mismatch = () => doc?.mapped && viewer && viewer.count !== doc.pages.length;
  const mapped = () => doc?.mapped && !doc.problem && !mismatch();
  const total = () => viewer?.count || doc?.pages.length || 1;
  const dirty = () => editing && editor.value !== initial;
  function message(text, error = false) {
    get('status').textContent = text;
    get('status').dataset.error = String(error);
  }
  function controls() {
    dialog.setAttribute('aria-busy', String(working));
    const locked = working || !doc || editing;
    page.disabled = get('history').disabled = get('review').disabled = get('export').disabled = locked;
    get('prev').disabled = locked || number <= 1;
    get('next').disabled = locked || number >= total();
    get('open').disabled = working || !pdf() || !!doc?.problem;
    get('out').disabled = working || !viewer || zoom <= .5;
    get('in').disabled = working || !viewer || zoom >= 3;
    get('fit').disabled = working || !viewer;
    get('fit').textContent = Math.round(zoom*100) + '%';
    get('edit').hidden = get('undo').hidden = markdown.hidden = editing;
    get('formula').hidden = !equation || editing;
    get('formula').disabled = working || !validEquation();
    get('formula-panel').hidden = !(editing && equation);
    get('region').disabled = working || get('sheet').hidden;
    get('region').setAttribute('aria-pressed', String(drawing));
    canvas.dataset.selecting = String(drawing);
    get('auto').disabled = working || !validBox(equation?.bbox);
    get('recognize').disabled = working || drawing || !region || !validEquation();
    get('edit').disabled = locked || !!doc?.problem || !!mismatch();
    get('undo').disabled = get('edit').disabled || !doc?.canUndo;
    get('discard').hidden = get('preview').hidden = get('save').hidden = editor.hidden = !editing;
    get('discard').disabled = editor.readOnly = working;
    get('preview').disabled = working || drawing || !dirty() || !editor.value.trim() || (!!equation && !validEquation());
    get('save').disabled = get('preview').disabled || compared !== editor.value;
    get('close').disabled = working;
    get('mode').textContent = equation ? '' : editing ? tr('编辑中', 'Editing') : !doc ? '' :
      mapped() ? tr('同步翻页', 'Page sync') : tr('整篇', 'Full text');
  }
  async function perform(fn, exclusive = false) {
    if (working || !dialog.open) return;
    if (exclusive && busy) return message(tr('请等待当前批次结束。', 'Wait for the current batch to finish.'), true);
    working = true;
    if (exclusive) busy = true;
    controls();
    try { await fn(); }
    catch (error) { message(error.message || tr('操作失败。', 'Operation failed.'), true); }
    finally {
      if (exclusive) busy = false;
      working = false;
      controls();
    }
  }
  function currentPage() {
    return mapped() ? doc.pages[number-1] : {
      number:1, start:0, end:doc.text.length,
      formulas:doc.pages.flatMap(p => p.formulas), issues:doc.pages.flatMap(p => p.issues)
    };
  }
  function validEquation() {
    if (!equation || !mapped() || !viewer || get('sheet').hidden) return false;
    const p = currentPage();
    return p.formulas.includes(equation) && equation.start >= p.start && equation.end <= p.end;
  }
  function validBox(box) {
    return Array.isArray(box) && box.length === 4 && box.every(n => Number.isFinite(n) && n >= 0 && n <= 1)
      && box[2] > box[0] && box[3] > box[1];
  }
  function mark(box) {
    marker.hidden = !validBox(box);
    if (marker.hidden) return;
    const [x,y,x2,y2] = box;
    Object.assign(marker.style, { left:x*100+'%', top:y*100+'%', width:(x2-x)*100+'%', height:(y2-y)*100+'%' });
  }
  function locate(formula) {
    if (working || editing) return;
    equation = formula;
    if (!validEquation()) equation = null;
    region = validBox(equation?.bbox) ? equation.bbox : null;
    mark(region);
    controls();
    if (!equation) return message(tr('页面或公式边界不可靠，无法单独校对。', 'Page or equation boundaries are unreliable. Single-equation review is unavailable.'));
    if (!region) return message(tr('未找到精确坐标。点击“校对公式”后可手动框选。', 'No exact location. Choose Review equation to draw a box manually.'));
    marker.scrollIntoView({ block:'center', inline:'center' });
    message(tr('已标出第 ' + number + ' 页的原公式。', 'Original equation highlighted on page ' + number + '.'));
  }
  function drawMode(enabled) {
    drawing = enabled;
    anchor = null;
    mark(region);
    controls();
    message(enabled ? tr('在左侧 PDF 拖框，仅框住一条公式。', 'Drag on the PDF to select a single equation.') : '');
  }
  function point(event) {
    const rect = canvas.getBoundingClientRect();
    return [(event.clientX-rect.left)/rect.width, (event.clientY-rect.top)/rect.height]
      .map(v => Math.min(1,Math.max(0,v)));
  }
  canvas.addEventListener('pointerdown', event => {
    if (!drawing || working || event.button !== 0 || anchor) return;
    event.preventDefault();
    // Gecko can deliver a trusted pointer event without a capturable pointer.
    try { canvas.setPointerCapture(event.pointerId); }
    catch (error) { if (error.name !== 'NotFoundError') throw error; }
    anchor = { id:event.pointerId, point:point(event) };
    marker.hidden = true;
  });
  function drag(event) {
    if (!anchor || anchor.id !== event.pointerId) return;
    const [x,y] = anchor.point, [u,v] = point(event);
    const box = [Math.min(x,u), Math.min(y,v), Math.max(x,u), Math.max(y,v)];
    if (event.type === 'pointermove') return mark(box);
    anchor = null;
    if (!validBox(box) || Math.abs(x-u)*canvas.clientWidth < 5 || Math.abs(y-v)*canvas.clientHeight < 5) {
      mark(region);
      return message(tr('选区过小，请重新框选。', 'Selection too small. Draw a larger box.'), true);
    }
    region = box;
    drawMode(false);
    message(tr('已选定手动区域，尚未识别。', 'Manual region selected. Nothing submitted.'));
  }
  canvas.addEventListener('pointermove', drag);
  canvas.addEventListener('pointerup', drag);
  canvas.addEventListener('pointerleave', event => {
    if (anchor && !canvas.hasPointerCapture(event.pointerId)) drawMode(false);
  });
  canvas.addEventListener('pointercancel', () => drawMode(false));
  async function drawPDF() {
    if (!viewer) return;
    pdfWidth = paper.clientWidth;
    try {
      await viewer.render(canvas, number, zoom, Math.max(1,pdfWidth-24));
      get('sheet').hidden = false;
      get('placeholder').hidden = true;
      canvas.setAttribute('aria-label', tr('原文第 ' + number + ' 页', 'Original page ' + number));
    }
    catch {
      marker.hidden = get('sheet').hidden = true;
      get('placeholder').hidden = false;
      get('placeholder').textContent = tr('无法显示此页，请在原文阅读器中查看。', 'Page unavailable. Open it in Reader.');
    }
  }
  async function paint(n, refresh = false) {
    if (!Number.isInteger(n) || n < 1 || n > total()) {
      page.value = number;
      throw new Error(tr('请输入有效的页码。', 'Enter a valid page number.'));
    }
    const change = refresh || number !== n;
    number = n;
    page.value = n;
    page.max = total();
    get('total').textContent = '/ ' + total();
    if (!change) return;
    equation = region = null;
    marker.hidden = true;
    paper.scrollTop = paper.scrollLeft = 0;
    const warning = doc.problem || (mismatch() ? tr('页数不一致，定位与写入已停用。', 'Page counts differ. Location and writing are disabled.')
      : !doc.mapped ? tr('缺少可靠页码映射，右侧显示整篇。仅可整篇编辑，无法精确定位。', 'No reliable page map. The full Markdown is shown and edited as one document. Location is unavailable.') : '');
    get('warning').textContent = warning;
    get('warning').hidden = !warning;
    message('');
    async function drawText() {
      if (!refresh && !mapped()) return;
      const p = currentPage();
      if (p.formulas.length && mapped() && viewer) message(tr('点击公式旁的 ⌖ 定位或校对。', 'Use ⌖ beside an equation to locate or review it.'));
      get('metrics').textContent = tr('公式 ', 'Equations ') + p.formulas.length + tr(' · 疑点 ', ' · Flags ') + p.issues.length;
      markdown.scrollTop = markdown.scrollLeft = 0;
      try { await renderMarkdown(window, markdown, mapped() ? doc : { ...doc, mapped:false }, p, locate); }
      catch {
        markdown.textContent = doc.text.slice(p.start,p.end);
        message(tr('渲染失败，显示 Markdown 源文。', 'Rendering failed. Showing Markdown source.'), true);
      }
    }
    await Promise.all([drawPDF(), drawText()]);
  }
  async function load() {
    if (busy) throw new Error(tr('请等待当前批次结束后再打开工作区。', 'Open the workspace after the current batch finishes.'));
    doc = await reviewDocument(items);
    get('name').textContent = get('name').title = doc.source.attachmentFilename;
    get('source').textContent = pdf() ? 'PDF' : 'CAJ';
    if (pdf()) {
      try { viewer = await openPDFView(window, doc); }
      catch { get('placeholder').textContent = tr('无法预览 PDF，请在原文阅读器中打开。', 'PDF preview unavailable. Open in Reader.'); }
    }
    else get('placeholder').textContent = tr('请使用原阅读器查看 CAJ。', 'Use the original reader to view CAJ files.');
    if (!dialog.open) { await viewer?.close(); return; }
    await paint(Math.min(initialPage, total()), true);
  }
  function navigate(n) {
    if (!editing) perform(() => paint(n));
  }
  get('prev').onclick = () => navigate(number-1);
  get('next').onclick = () => navigate(number+1);
  page.onchange = () => navigate(page.valueAsNumber);
  function scale(value) {
    perform(async () => {
      zoom = value;
      await drawPDF();
      if (!marker.hidden) marker.scrollIntoView({ block:'center', inline:'center' });
    });
  }
  get('out').onclick = () => scale(zoom-.25);
  get('in').onclick = () => scale(zoom+.25);
  get('fit').onclick = () => scale(1);
  get('open').onclick = () => perform(() =>
    Zotero.Reader.open(doc.source.id, { pageIndex:number-1 }, { openInWindow:true }));
  function resetDiff() {
    compared = null;
    get('diff').hidden = true;
    get('old').textContent = get('new').textContent = '';
    get('candidate-math').replaceChildren();
    get('candidate-math').hidden = true;
    controls();
  }
  function typeset(node, latex) {
    try { node.replaceChildren(markdownMath(window, latex, true)); }
    catch { node.textContent = tr('无法排版，请核对 LaTeX 源文。', 'Cannot typeset. Review the LaTeX source.'); }
  }
  function enterEditor(text) {
    editing = true;
    editor.setAttribute('aria-label', equation ? tr('校对 LaTeX', 'Review LaTeX') : tr('编辑 Markdown', 'Edit Markdown'));
    editor.value = text;
    initial = editor.value;
    resetDiff();
    editor.focus();
    editor.setSelectionRange(0,0);
    editor.scrollTop = 0;
    message(tr('修改后请先对比，再保存。', 'Compare changes before saving.'));
  }
  get('edit').onclick = () => {
    equation = region = null;
    marker.hidden = true;
    const p = currentPage();
    enterEditor(doc.text.slice(p.start,p.end));
  };
  get('formula').onclick = () => {
    if (!validEquation()) return;
    get('formula-title').textContent = tr('原公式 · 第 ' + number + ' 页', 'Original equation · Page ' + number);
    get('formula-original').textContent = equation.latex;
    typeset(get('formula-math'), equation.latex);
    enterEditor(equation.latex);
    message(region ? tr('已选用版面定位框，可重新框选。', 'Using the detected box. Draw a new one if needed.')
      : tr('请手工框选原公式，或直接修改 LaTeX。', 'Draw a box around the original equation or edit its LaTeX directly.'));
  };
  get('region').onclick = () => drawMode(!drawing);
  get('auto').onclick = () => {
    region = equation.bbox;
    drawMode(false);
    marker.scrollIntoView({ block:'center', inline:'center' });
    message(tr('已恢复版面定位框。', 'Detected box restored.'));
  };
  get('recognize').onclick = () => perform(async () => {
    if (!editing || !validEquation() || !region || drawing) return;
    if (dirty() && !window.confirm(tr('用新候选替换当前草稿？', 'Replace the current draft with a new candidate?'))) return;
    message(tr('正在本地识别所选公式…', 'Reprocessing the selected equation locally…'));
    const candidate = await reparseFormula(doc, number, equation, region, message);
    if (!dialog.open || !menuID) return;
    editor.value = candidate;
    resetDiff();
    if (dirty()) compare();
    else message(tr('候选与原公式一致。', 'The candidate matches the original equation.'));
  }, true);
  editor.oninput = resetDiff;
  function compare() {
    if (equation) {
      try { editor.value = normalizeFormulaEdit(equation, editor.value); }
      catch (error) {
        resetDiff();
        return message(error.message, true);
      }
      get('candidate-math').hidden = false;
      typeset(get('candidate-math'), editor.value);
    }
    const a = initial.split('\n'), b = editor.value.split('\n');
    let start = 0, x = a.length, y = b.length;
    while (start < x && start < y && a[start] === b[start]) start++;
    while (x > start && y > start && a[x-1] === b[y-1]) { x--; y--; }
    const changes = equation ? formulaDifferences(initial, editor.value) : [];
    get('diff-label').textContent = changes.length ? tr('请核对变化的', 'Check changes to ') + changes.join(tr('、', ', '))
      : equation ? tr('公式差异', 'Equation changes') :
      tr('从第 ' + (start+1) + ' 行开始的修改区段', 'Changed section from line ' + (start+1));
    get('old').textContent = x === start ? tr('（无）', '(none)') : a.slice(start,x).join('\n');
    get('new').textContent = y === start ? tr('（无）', '(none)') : b.slice(start,y).join('\n');
    compared = editor.value;
    get('diff').hidden = false;
    get('diff').scrollTop = 0;
    controls();
    message(tr('请核对差异，保存后可撤销一次。', 'Review the changes. You can undo the last save.'));
  }
  get('preview').onclick = compare;
  function mayDiscard() {
    return !dirty() || window.confirm(tr('放弃未保存的修改？', 'Discard unsaved changes?'));
  }
  function leaveEditor() {
    drawing = editing = false;
    anchor = equation = region = null;
    marker.hidden = true;
    editor.value = initial = '';
    resetDiff();
    message('');
  }
  get('discard').onclick = () => { if (mayDiscard()) leaveEditor(); };
  async function finishChange(label) {
    leaveEditor();
    doc = null;
    doc = await reviewDocument(items);
    await paint(Math.min(number,total()), true);
    message(label);
  }
  get('save').onclick = () => perform(async () => {
    if (!editing || compared !== editor.value || !dirty() || doc.problem || mismatch()) return;
    if (equation && !validEquation()) throw reviewConflict();
    const question = equation ? tr('仅替换第 ' + number + ' 页所选公式，保留原编号和其余正文？',
      'Replace just the selected equation on page ' + number + '? Its number and surrounding text will be preserved.')
      : mapped() ? tr('保存第 ' + number + ' 页的修改？', 'Save changes to page ' + number + '?')
      : tr('保存整篇 Markdown 的修改？', 'Save changes to the entire Markdown document?');
    if (!window.confirm(question)) return;
    if (equation) await saveFormulaChange(doc, number, equation, compared, region);
    else await saveManualPage(doc, mapped() ? number : 1, compared);
    await finishChange(tr('已保存。', 'Saved.'));
  }, true);
  get('undo').onclick = () => perform(async () => {
    if (!window.confirm(tr('恢复整篇 Markdown 到上次保存前的状态？', 'Restore the entire Markdown document to its state before the last save?'))) return;
    await undoPageChange(doc);
    await finishChange(tr('已恢复上次保存前的内容。', 'Restored the previous version.'));
  }, true);
  get('export').onclick = () => perform(async () => {
    const folder = await chooseExportFolder(window);
    if (!folder) return;
    await verifyReview(doc);
    await exportMarkdown(doc.md, folder);
    message(tr('已导出 Markdown 和配图。', 'Exported Markdown and images.'));
  }, true);
  get('history').onclick = () => {
    dialog.close();
    showHistory(window, items);
  };
  get('review').onclick = () => {
    dialog.close();
    showReview(window, items, mapped() ? number-1 : undefined);
  };
  get('close').onclick = () => { if (mayDiscard()) dialog.close(); };
  dialog.oncancel = event => {
    event.preventDefault();
    if (drawing) drawMode(false);
    else get('close').click();
  };
  dialog.onkeydown = event => {
    if (event.isComposing || event.altKey || event.metaKey) return;
    let action;
    if (event.ctrlKey) {
      const key = event.key.toLowerCase();
      if (key === 's' && editing) action = compared === editor.value ? 'save' : 'preview';
      else if (key === 'e' && !editing) action = 'edit';
      else if (['+','='].includes(key)) action = 'in';
      else if (key === '-') action = 'out';
      else if (key === '0') action = 'fit';
    }
    else if (event.target === page && event.key === 'Enter') { event.preventDefault(); page.onchange(); return; }
    else if (!editing && ['PageUp','PageDown'].includes(event.key)) action = event.key === 'PageUp' ? 'prev' : 'next';
    if (action) { event.preventDefault(); get(action).click(); }
  };
  const onResize = () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      if (!dialog.open || !viewer || paper.clientWidth === pdfWidth) return;
      if (working) return onResize();
      scale(zoom);
    }, 180);
  };
  dialog.onclose = () => {
    window.removeEventListener('resize', onResize);
    window.clearTimeout(resizeTimer);
    viewer?.close();
    dialog.remove();
    if (workspaceDialog === dialog) workspaceDialog = null;
  };
  localize(dialog);
  for (const button of dialog.querySelectorAll('button[aria-label]')) button.title = button.getAttribute('aria-label');
  window.document.documentElement.append(dialog);
  dialog.showModal();
  window.addEventListener('resize', onResize);
  perform(load);
  return dialog;
}
