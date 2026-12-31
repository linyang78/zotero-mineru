async function qaWorkspace(window, root, check) {
  const saved = { reviewDocument, verifyReview, saveManualPage, undoPageChange, openPDFView,
    chooseExportFolder, exportMarkdown, showReview, busy, confirm:window.confirm, open:Zotero.Reader.open,
    copy:Zotero.Utilities.Internal.copyTextToClipboard };
  const get = id => window.document.getElementById('mw-' + id);
  const find = selector => get('markdown').querySelector(selector);
  const draws = [], writes = [], readers = [], exported = [];
  const input = { id:123, attachmentFilename:'Synthetic <b>paper</b>.pdf' };
  let parts = ['# First\n\n$$x^2$$\n\n', '# Second\n\n![missing](images/absent.png)\n<script>test</script>\n'];
  let copy, prior, mapped = true, conflict = false, problem, accept = false, released = 0, reviews = 0;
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
        const at = part.indexOf('$$x^2$$');
        return { number:i+1, start, end:pos, issues:[], formulas:at < 0 ? [] :
          [{ start:start+at, end:start+at+7, latex:'x^2', bbox:[.1,.2,.6,.3] }] };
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

    mapped = false;
    await open();
    await click('next');
    check(!get('warning').hidden && find('.mineru-locate').disabled && get('markdown').textContent.includes('First')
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
    check(reviews === 1 && released === 3, 'WS18', '切至同一篇同一页质量复核并释放 PDF 资源');
    problem = 'Original changed';
    await open();
    check(get('edit').disabled && get('undo').disabled && get('warning').textContent === problem,
      'WS19', '原件发生变化时禁止保存或恢复');
  }
  finally {
    await close();
    ({ reviewDocument, verifyReview, saveManualPage, undoPageChange, openPDFView, chooseExportFolder,
      exportMarkdown, showReview, busy } = saved);
    window.confirm = saved.confirm;
    Zotero.Reader.open = saved.open;
    Zotero.Utilities.Internal.copyTextToClipboard = saved.copy;
    Zotero.Prefs.set('mineruLocal.language','zh-CN');
  }
}
