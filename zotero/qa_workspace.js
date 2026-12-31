async function qaWorkspace(window, root, check) {
  const saved = { reviewDocument, verifyReview, saveManualPage, undoPageChange, openPDFView, reparseFormula, saveFormulaChange,
    chooseExportFolder, exportMarkdown, showReview, busy, confirm:window.confirm, open:Zotero.Reader.open,
    copy:Zotero.Utilities.Internal.copyTextToClipboard };
  const get = id => window.document.getElementById('mw-' + id);
  const find = selector => get('markdown').querySelector(selector);
  const draws = [], writes = [], readers = [], exported = [];
  const input = { id:123, attachmentFilename:'Synthetic <b>paper</b>.pdf' };
  let parts = ['# First\n\n$$x^2$$\n\n', '# Second\n\n![missing](images/absent.png)\n<script>test</script>\n'];
  let copy, prior, mapped = true, conflict = false, problem, accept = false, released = 0, reviews = 0;
  let bbox = [.1,.2,.6,.3];
  const wait = async test => {
    for (let i=0; i<250; i++) {
      if (test()) return;
      await Zotero.Promise.delay(20);
    }
    throw new Error('Workspace timeout');
  };
  const ready = () => wait(() => workspaceDialog?.getAttribute('aria-busy') === 'false');
  const click = async id => { get(id).click(); await ready(); };
  const inputText = text => {
    get('editor').value = text;
    get('editor').dispatchEvent(new window.Event('input'));
  };
  const key = async (key, ctrlKey=false) => {
    workspaceDialog.dispatchEvent(new window.KeyboardEvent('keydown', { key, ctrlKey }));
    await ready();
  };
  const open = async () => { showWorkspace(window,[input]); await ready(); };
  const close = async () => { workspaceDialog?.close(); await wait(() => !workspaceDialog); };
  try {
    window.confirm = () => accept;
    Zotero.Reader.open = async (...args) => { readers.push(args); };
    const mockCopy = text => { copy = text; };
    Zotero.Utilities.Internal.copyTextToClipboard = mockCopy;
    if (Zotero.Utilities.Internal.copyTextToClipboard !== mockCopy || Zotero.Reader.open === saved.open) {
      throw new Error('Workspace mocks unavailable');
    }
    reviewDocument = async items => {
      if (items[0] !== input) throw new Error('Selection changed');
      const text = parts.join('');
      let pos = 0;
      const pages = parts.map((part, i) => {
        const start = pos;
        pos += part.length;
        const match = /\$\$(.+?)\$\$/.exec(part);
        return { number:i+1, start, end:pos, issues:[], formulas:match ?
          [{ start:start+match.index, end:start+match.index+match[0].length, latex:match[1], bbox }] : [] };
      });
      return { source:input, md:input, path:PathUtils.join(root,'synthetic.md'), sourcePath:PathUtils.join(root,'synthetic.pdf'),
        mapped, problem, canUndo:!!prior, text, pages };
    };
    verifyReview = async () => {};
    openPDFView = async () => ({
      count:parts.length,
      close:() => { released++; },
      render:async (canvas, n, zoom, width) => {
        draws.push({ n,zoom,width });
        canvas.style.width = width*zoom+'px';
        canvas.style.height = width*zoom*1.4+'px';
      }
    });
    saveManualPage = async (_, n, text) => {
      if (conflict) throw new Error('Synthetic edit conflict');
      writes.push({ n,text });
      prior = parts.slice();
      if (mapped) parts[n-1] = text;
      else parts = [text];
    };
    undoPageChange = async () => { parts = prior; prior = null; };
    const regions = [];
    reparseFormula = async (doc, n, f, region) => {
      if (n !== 1 || doc.pages[n-1].formulas[0] !== f) throw new Error('Wrong equation selected');
      regions.push(region);
      return 'x^3\\tag{4}';
    };
    saveFormulaChange = async (doc, n, f, latex) => {
      if (conflict) throw new Error('Synthetic formula conflict');
      if (n !== 1 || doc.pages[n-1].formulas[0] !== f) throw new Error('Wrong equation saved');
      prior = parts.slice();
      parts[0] = parts[0].slice(0,f.start+2) + latex + parts[0].slice(f.end-2);
    };
    chooseExportFolder = async () => root;
    exportMarkdown = async (md, folder) => { exported.push({ md,folder }); };
    showReview = (_, selected, index) => { if (selected[0] === input && index === 499) reviews++; };

    await open();
    check(get('name').textContent === input.attachmentFilename && !get('name').querySelector('b') &&
      get('page').value === '1' && draws.at(-1).n === 1 && find('h1').textContent === 'First',
      'WS01', '接收右键目标，同步显示首屏并安全处理标题');
    find('.mineru-locate').click();
    find('.mineru-copy').click();
    check(!get('marker').hidden && get('marker').style.left === '10%' && get('marker').style.top === '20%' &&
      copy === 'x^2', 'WS02', '点击公式定位到原页归一化区域，拦截剪贴板并核对 LaTeX');
    await click('in');
    check(draws.at(-1).zoom === 1.25 && !get('marker').hidden && get('fit').textContent === '125%',
      'WS03', '缩放保持高亮');
    await click('fit');
    await key('PageDown');
    check(draws.at(-1).n === 2 && find('h1').textContent === 'Second' && get('next').disabled && get('marker').hidden &&
      !find('script') && find('.mineru-missing'), 'WS04', '键盘翻页同步，清理上页高亮，不加载缺图和脚本');
    await click('open');
    check(readers[0][0] === input.id && readers[0][1].pageIndex === 1, 'WS05', '阅读器精确打开当前页');
    await key('e', true);
    inputText('# Revised\n<iframe>plain</iframe>');
    check(!get('editor').hidden && get('save').disabled && get('page').disabled && get('export').disabled,
      'WS06', '编辑时锁定翻页和导出，保存前必须对比');
    await key('s', true);
    check(!get('diff').hidden && get('old').textContent.includes('Second') && get('new').textContent.includes('Revised')
      && !get('new').querySelector('iframe') && !get('save').disabled, 'WS07', '对比按纯文本展示改动区域');
    await click('close');
    await click('discard');
    check(workspaceDialog.open && get('editor').value.includes('Revised') && !writes.length, 'WS08', '拒绝丢弃时保留未保存修改');
    inputText('# Revised again\n');
    check(get('save').disabled && get('diff').hidden, 'WS09', '继续编辑使上次预览失效');
    await click('preview');
    await click('save');
    check(!writes.length && !get('editor').hidden, 'WS10', '取消保存不写入');
    accept = conflict = true;
    await click('save');
    check(!writes.length && get('status').textContent.includes('conflict') && get('editor').value.includes('again') && !busy,
      'WS11', '编辑冲突不丢草稿');
    conflict = false;
    await click('save');
    check(writes[0].n === 2 && parts[0].includes('First') && find('h1').textContent === 'Revised again' && !get('undo').disabled,
      'WS12', '保存单页并重载，不影响其它页面');
    await click('export');
    check(exported.length === 1 && exported[0].md === input && exported[0].folder === root, 'WS13', '导出当前关联的 Markdown');
    await click('undo');
    check(find('h1').textContent === 'Second' && get('undo').disabled, 'WS14', '恢复上次保存前的版本');
    await close();

    parts[0] = 'Before $$x^2\\tag{4}$$ After\n\n';
    await open();
    find('.mineru-locate').click();
    await click('formula');
    check(get('formula-original').textContent.includes('x^2') && !get('recognize').disabled &&
      get('page').disabled && !regions.length, 'WF01', '选中公式显示原稿和版面选区，不自动提交');
    await click('recognize');
    check(regions.length === 1 && regions[0].every((v,i) => v === bbox[i]) && !prior &&
      get('editor').value.includes('x^3'), 'WF02', '仅对指定框请求识别，返回候选不写回');
    inputText('x^4\\tag{9}');
    await click('preview');
    check(get('status').dataset.error === 'true' && get('save').disabled, 'WF03', '改动原公式编号会阻止提交');
    inputText('x^4');
    await click('preview');
    check(get('new').textContent.includes('\\tag{4}') && !get('save').disabled, 'WF04', '校正候选后差异预览显示保留的编号');
    accept = false;
    await click('save');
    check(!prior && parts[0].includes('x^2'), 'WF05', '拒绝确认时不替换公式');
    accept = conflict = true;
    await click('save');
    check(!prior && get('editor').value.includes('x^4') && !busy, 'WF06', '写入冲突保留候选');
    conflict = false;
    await click('save');
    check(parts[0].startsWith('Before $$x^4') && parts[0].endsWith('\\tag{4}$$ After\n\n')
      && !get('undo').disabled, 'WF07', '单项保存保留分隔符与相邻正文');
    bbox = undefined;
    await click('undo');
    check(parts[0].includes('x^2') && !prior, 'WF08', '单公式保存可撤销');
    find('.mineru-locate').click();
    await click('formula');
    check(get('recognize').disabled && get('auto').disabled, 'WF10', '缺少定位时必须手工框选才能提交');
    await click('region');
    const rect = get('canvas').getBoundingClientRect();
    for (const [event,x,y] of [['pointerdown',.8,.5],['pointermove',.4,.4],['pointerup',.2,.3]]) {
      get('canvas').dispatchEvent(new window.PointerEvent(event, { pointerId:1, clientX:rect.left + rect.width*x,
        clientY:rect.top + rect.height*y, button:0, bubbles:true }));
    }
    await click('recognize');
    check(regions.length === 2 && regions[1].every((v,i) => Math.abs(v-[.2,.3,.8,.5][i]) < .01),
      'WF09', '反向拖框坐标按原页归一化，未提交其它区域');
    await click('discard');
    await close();
    parts[0] = '# First\n\n$$x^2$$\n\n';
    mapped = false;
    await open();
    await click('next');
    check(!get('warning').hidden && find('.mineru-locate').disabled && get('formula').hidden && get('markdown').textContent.includes('First')
      && get('markdown').textContent.includes('Second'), 'WS15', '缺失映射时 PDF 独立翻页，整篇显示且禁定位');
    await click('edit');
    inputText('# Edited entire document\n');
    await click('preview');
    await click('save');
    check(writes.at(-1).n === 1 && writes.at(-1).text.includes('entire'), 'WS16', '未映射文档按整篇保存');
    await close();
    parts = Array.from({length:500}, (_,i) => '# Long ' + (i+1) + '\n\n');
    prior = null;
    mapped = true;
    Zotero.Prefs.set('mineruLocal.language','en');
    await open();
    get('page').value = '500';
    get('page').dispatchEvent(new window.Event('change'));
    await ready();
    check(draws.at(-1).n === 500 && find('h1').textContent === 'Long 500' && !find('h1:nth-of-type(2)')
      && get('next').disabled && get('edit').textContent === 'Edit', 'WS17', '英文界面准确跳转长文末页，仅渲染对应页');
    await click('review');
    await wait(() => !workspaceDialog);
    check(reviews === 1 && released === 4, 'WS18', '切至同一篇同一页质量复核并释放 PDF 资源');
    problem = 'Original changed';
    await open();
    check(get('edit').disabled && get('undo').disabled && get('warning').textContent === problem,
      'WS19', '原件发生变化时禁止保存或恢复');
  }
  finally {
    await close();
    ({ reviewDocument, verifyReview, saveManualPage, undoPageChange, openPDFView, reparseFormula, saveFormulaChange, chooseExportFolder,
      exportMarkdown, showReview, busy } = saved);
    window.confirm = saved.confirm;
    Zotero.Reader.open = saved.open;
    Zotero.Utilities.Internal.copyTextToClipboard = saved.copy;
    Zotero.Prefs.set('mineruLocal.language','zh-CN');
  }
}
