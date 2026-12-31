async function qaMarkdownView(window, root, check) {
  if (PathUtils.profileDir !== PathUtils.join(root, 'profile')) throw new Error('Wrong test profile');
  const folder = PathUtils.join(root, 'markdown-view');
  const path = PathUtils.join(folder, 'paper.md');
  const images = PathUtils.join(folder, 'images');
  await IOUtils.makeDirectory(images, { createAncestors: true });
  const pixel = window.atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMwDu0AAAHPARGJD395AAAAAElFTkSuQmCC');
  await IOUtils.write(PathUtils.join(images, '中文 图.png'), Uint8Array.from(pixel, c => c.charCodeAt(0)));
  await IOUtils.writeUTF8(PathUtils.join(images, 'fake.png'), '<svg onload="alert(1)"/>');
  const matrix = 'A=\\begin{bmatrix}1 & 2\\\\3 & 4\\end{bmatrix}\\tag{7}';
  const lines = [
    '# Synthetic Test', '', '**Bold** and *emphasis* with $\\frac{x}{y}$.', '',
    '- English', '- 中文', '', '1. One', '2. Two', '', '| Term | Value |', '| --- | --- |',
    '| Root | $\\sqrt{2}$ |', '', '$$', matrix, '$$', '', '![figure](images/中文%20图.png)',
    '![missing](images/missing.png)', '![spoof](images/fake.png)', '![](images/%2e%2e/secret.png)',
    '![](https://example.invalid/x.png)', '![](data:image/svg+xml,blocked)', '',
    '<script>window.mineruBad=1</script><img src="https://example.invalid/x" onerror="window.mineruBad=2"/>',
    '<iframe srcdoc="script"></iframe><style>body{background:red}</style>',
    '[label](javascript:alert(1))', '\x60<img>\x60',
    '\x60\x60\x60js', 'x = "$$y$$";', '\x60\x60\x60',
    '$\\href{https://example.invalid/}{test}$', '$\\includegraphics{https://example.invalid/x.png}$',
    '$\\htmlStyle{background:url(test)}{x}$', '$\\def\\loop{\\loop}\\loop$'
  ];
  await IOUtils.writeUTF8(path, lines.join('\n'));
  const doc = await inspectMarkdown(path);
  doc.path = path;
  doc.mapped = true;
  const page = doc.pages[0], box = window.document.createElementNS('http://www.w3.org/1999/xhtml', 'div');
  const get = s => box.querySelector(s);
  const all = s => [...box.querySelectorAll(s)];
  const original = Zotero.Utilities.Internal.copyTextToClipboard, originalWord = writeWordFormula;
  let located, copied, payload;
  const copy = text => { copied = text; };
  const word = transfer => { payload = transfer; };
  writeWordFormula = word;
  Zotero.Utilities.Internal.copyTextToClipboard = copy;
  box.style.cssText = 'position:fixed;top:0;left:0;width:650px;max-height:550px;overflow:auto;';
  window.document.documentElement.append(box);
  try {
    await renderMarkdown(window, box, doc, page, formula => { located = formula; });
    check(get('h1')?.textContent === 'Synthetic Test' && get('strong')?.textContent === 'Bold'
      && get('em')?.textContent === 'emphasis' && all('li').length === 4 && all('table td').length === 2,
      'V01', '安全构造标题、强调、列表与表格');
    check(get('code')?.textContent === '<img>' && get('pre')?.textContent === 'x = "$$y$$";',
      'V02', '行内代码和代码块原样显示');
    const math = get('.display math');
    check(math?.namespaceURI === 'http://www.w3.org/1998/Math/MathML'
      && math.querySelectorAll('mtable').length === 2 && math.textContent.includes('(7)')
      && math.getBoundingClientRect().height > 20 && !!get('mfrac') && !!get('table msqrt'),
      'V03', '真实 MathML 矩阵、编号、分式和根号产生布局');
    check(all('img').length === 1 && get('img')?.naturalWidth === 1 && get('img').src.startsWith('blob:')
      && all('.mineru-missing').length === 5, 'V04', '仅解码有效本机图片，拒绝缺图、伪装、越界和远程引用');
    check(!window.mineruBad && !get('article :is(script,style,iframe,svg,object,embed,a,link,annotation)')
      && !get('[src^="http"],[href],[onload],[onerror]') && box.textContent.includes('<script>'),
      'V05', '脚本、原始标记、危险公式与链接不产生可执行节点');
    check(all('.mineru-formula code').length === 4, 'V06', '不受信任的命令和递归宏保留为纯文本');
    get('.display .mineru-locate').click();
    if (Zotero.Utilities.Internal.copyTextToClipboard !== copy) throw new Error('Clipboard mock not active');
    get('.display .mineru-copy').click();
    check(located?.latex === matrix && copied === matrix && doc.text.slice(located.start, located.end).includes(matrix),
      'V07', '定位传递原始公式区间，拦截复制并核对 LaTeX');
    check(!!get('.display .mineru-word') && all('.mineru-word').filter(b => !b.disabled).length === 3,
      'V10', '仅成功排版的真实 MathML 提供 Word 公式复制');
    if (writeWordFormula !== word) throw new Error('Word clipboard mock not active');
    const transferText = flavor => {
      const out = {};
      payload.getTransferData(flavor, out);
      return out.value.QueryInterface(Components.interfaces.nsISupportsString).data;
    };
    get('.display .mineru-word').click();
    const xml = transferText('MathML');
    check(xml === transferText('MathML Presentation') && xml === transferText('text/plain') && copied === matrix,
      'V11', '真实 nsITransferable 提供两种 MathML 格式与 Unicode 纯文本，TeX 不受影响');
    const parsed = new window.DOMParser().parseFromString(xml, 'application/xml').documentElement;
    check(parsed.localName === 'math' && parsed.namespaceURI === math.namespaceURI && parsed.textContent.includes('(7)')
      && parsed.querySelectorAll('mtable').length === 1 && parsed.querySelectorAll('mfenced > mtable > mtr').length === 2
      && math.querySelectorAll('mtable').length === 2 && !parsed.querySelector('annotation,script,button,[href]'),
      'V12', 'Word 内容保留矩阵和编号，不包含按钮、脚本和 TeX 注解');
    get('.mineru-word').click();
    check(transferText('MathML').includes('<mfrac>'), 'V13', '行内分式复制为语义化 MathML');
    writeWordFormula = () => { throw new Error('simulated clipboard busy'); };
    get('.display .mineru-word').click();
    check(get('.display .mineru-word').textContent === tr('复制失败', 'Copy failed'), 'V14', '剪贴板忙时不显示成功');
    doc.mapped = false;
    await renderMarkdown(window, box, doc, page, () => {});
    check(all('article').length === 1 && get('.mineru-locate').disabled && !get('.mineru-copy').disabled,
      'V08', '无映射时保留排版和复制，禁止猜测位置');
    const long = '| A | B |\n| -- | -- |\n' + '| term | 3 |\n'.repeat(360);
    const old = renderMarkdown(window, box, { text:long }, { start:0, end:long.length });
    const text = 'Next page: item_key_01';
    await renderMarkdown(window, box, { text }, { start:0, end:text.length });
    await old;
    check(get('article').textContent === text && !get('table'), 'V09', '长表格翻页时旧渲染不覆盖新页，保留标识符下划线');
  }
  finally {
    Zotero.Utilities.Internal.copyTextToClipboard = original;
    writeWordFormula = originalWord;
    box.remove();
  }
}
