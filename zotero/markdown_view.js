const MATH_TAGS = new Set(('math semantics mrow mi mn mo mtext ms mspace mfrac msqrt mroot ' +
  'msub msup msubsup munder mover munderover mtable mtr mtd mstyle mpadded mphantom menclose ' +
  'mmultiscripts mprescripts none').split(' '));
const MATH_ATTRS = new Set(('display displaystyle scriptlevel mathvariant stretchy fence separator form ' +
  'accent accentunder movablelimits largeop columnalign columnspacing rowspacing rowalign ' +
  'width height depth lspace rspace linethickness symmetric notation').split(' '));

function markdownMath(window, latex, displayMode) {
  if (!latex || latex.length > 12000 || /\\(?:href|url|html\w+|includegraphics|input)\b/i.test(latex)) throw new Error();
  const markup = MineruKatex.renderToString(latex, {
    output: 'mathml', displayMode, trust: false, throwOnError: true, strict: 'error', maxExpand: 500, maxSize: 8
  });
  // Parse only generated MathML as XML. Never insert the source tree into the window.
  const xml = markup.match(/<math [\s\S]*?<\/math>/)?.[0];
  if (!xml || xml.length > 512000 || /<[!?]|<[^>]*\s(?:href|src|style|on\w+)=/i.test(xml)) throw new Error();
  const root = new window.DOMParser().parseFromString(xml, 'application/xml').documentElement;
  const namespace = 'http://www.w3.org/1998/Math/MathML';
  function copy(node) {
    if (node.nodeType === 3) return window.document.createTextNode(node.data);
    if (node.namespaceURI !== namespace || !MATH_TAGS.has(node.localName)) throw new Error();
    const math = window.document.createElementNS(namespace, node.localName);
    for (const { name, value } of node.attributes) {
      if (MATH_ATTRS.has(name) && /^[\w.% +\-]+$/.test(value)) math.setAttribute(name, value);
    }
    for (const child of node.childNodes) if (child.localName !== 'annotation') math.append(copy(child));
    return math;
  }
  return copy(root);
}

function wordFormulaData(window, rendered) {
  const math = rendered.cloneNode(true);
  const node = name => window.document.createElementNS(math.namespaceURI, name);
  // KaTeX lays out \tag in four cells. Office would import those as a second matrix.
  const table = math.querySelector('semantics > mtable[width="100%"]');
  const cells = table?.firstElementChild?.children;
  if (table?.childElementCount === 1 && cells?.length === 4
      && [0, 2].every(i => cells[i].getAttribute('width') === '50%' && !cells[i].hasChildNodes())) {
    const line = node('mrow'), space = node('mtext');
    space.textContent = '\u2003';
    line.append(...cells[1].childNodes, space, ...cells[3].childNodes);
    table.replaceWith(line);
  }
  // Office 16 imports explicit matrix fences as ordinary, non-stretching characters.
  for (const matrix of math.querySelectorAll('mrow > mtable')) {
    const row = matrix.parentNode;
    const [left, middle, right] = row.children;
    if (row.childElementCount !== 3 || middle !== matrix
        || ![left, right].every(m => m.localName === 'mo' && m.getAttribute('fence') === 'true')) continue;
    const fence = node('mfenced');
    fence.setAttribute('open', left.textContent);
    fence.setAttribute('close', right.textContent);
    fence.append(matrix);
    row.replaceWith(fence);
  }
  const transfer = Components.classes['@mozilla.org/widget/transferable;1']
    .createInstance(Components.interfaces.nsITransferable);
  transfer.init(null);
  const value = Components.classes['@mozilla.org/supports-string;1']
    .createInstance(Components.interfaces.nsISupportsString);
  value.data = new window.XMLSerializer().serializeToString(math);
  // Word checks the registered MathML formats first, then tries MathML in Unicode text.
  for (const flavor of ['MathML', 'MathML Presentation', 'text/plain']) {
    transfer.addDataFlavor(flavor);
    transfer.setTransferData(flavor, value);
  }
  return transfer;
}

function writeWordFormula(transfer) {
  Services.clipboard.setData(transfer, null, Components.interfaces.nsIClipboard.kGlobalClipboard);
}

async function markdownImage(window, img, markdown, target) {
  const parts = decodeURIComponent(target.replace(/\s+["'].*$/, '').trim().replace(/^<|>$/g, ''))
    .replaceAll('\\', '/').replace(/^\.\//, '').split('/');
  if (parts.shift() !== 'images' || !parts.length || parts.some(p => !p || /[:*?"<>|\x00-\x1f]|[. ]$/.test(p))) {
    throw new Error();
  }
  let path = PathUtils.join(PathUtils.parent(markdown), 'images');
  for (const part of parts) {
    if (!storageLocal(path).isDirectory()) throw new Error();
    path = PathUtils.join(path, part);
  }
  const file = storageLocal(path);
  const limit = 32 * 1024 * 1024;
  if (!file.isFile() || file.fileSize > limit || !/\.(?:png|webp|jpe?g|gif|bmp)$/i.test(path)) throw new Error();
  const bytes = await IOUtils.read(path, { maxBytes: limit });
  const head = String.fromCharCode(...bytes.slice(0, 12));
  const type = head.startsWith('\x89PNG\r\n\x1a\n') ? 'png' : head.startsWith('\xff\xd8\xff') ? 'jpeg'
    : /^RIFF[\s\S]{4}WEBP/.test(head) ? 'webp' : /^GIF8[79]a/.test(head) ? 'gif' : head.startsWith('BM') ? 'bmp' : '';
  if (!type) throw new Error();
  const url = window.URL.createObjectURL(new window.Blob([bytes], { type: 'image/' + type }));
  try {
    img.src = url;
    await img.decode();
  }
  finally { window.URL.revokeObjectURL(url); }
}

async function renderMarkdown(window, container, doc, page, onLocate) {
  const el = (name, text = '') => {
    const node = window.document.createElementNS('http://www.w3.org/1999/xhtml', name);
    node.textContent = text;
    return node;
  };
  const body = el('article');
  container.classList.add('mineru-markdown');
  container.replaceChildren(el('style', `
    .mineru-markdown article { font:15px/1.65 "Segoe UI",sans-serif; overflow-wrap:anywhere; }
    .mineru-markdown article :is(h1,h2,h3,h4,h5,h6) { line-height:1.28; font-weight:650; margin:1.05em 0 .5em; }
    .mineru-markdown article h1 { font-size:1.5em; }
    .mineru-markdown article h2 { font-size:1.28em; }
    .mineru-markdown article h3 { font-size:1.13em; }
    .mineru-markdown article :is(p,ul,ol) { margin:.8em 0; }
    .mineru-markdown article :is(ul,ol) { padding-inline-start:1.5em; }
    .mineru-markdown article strong { font-weight:650; }
    .mineru-markdown article em { font-style:italic; }
    .mineru-markdown article > :first-child { margin-top:0; }
    .mineru-markdown .mineru-image { display:block; max-width:100%; height:auto; margin:10px auto; }
    .mineru-markdown .mineru-missing { color:light-dark(#92380e,#ffba97); }
    .mineru-markdown article table { border-collapse:collapse; width:100%; }
    .mineru-markdown article :is(td,th) { padding:5px 9px; border:1px solid color-mix(in srgb,CanvasText 22%,transparent); }
    .mineru-markdown article :is(th,pre,code) { background:color-mix(in srgb,CanvasText 7%,transparent); }
    .mineru-markdown article pre { padding:10px; overflow:auto; }
    .mineru-markdown .mineru-formula { display:inline-flex; align-items:center; max-width:100%; vertical-align:middle; gap:3px; }
    .mineru-markdown .mineru-formula.display { display:flex; margin:12px 0; gap:6px; }
    .mineru-markdown .mineru-math { overflow:auto; padding:3px; }
    .mineru-markdown .display .mineru-math { flex:1; font-size:18px; }
    .mineru-markdown article .mineru-formula button { font-size:12px; padding:1px 4px; }
  `), body);
  function math(formula) {
    const display = /^(?:\$\$|\\\[)/.test(doc.text.slice(formula.start, formula.start + 2));
    const wrap = el('span'), content = el('span');
    wrap.mineruEquation = {type:'formula',latex:formula.latex,display};
    wrap.className = 'mineru-formula' + (display ? ' display' : '');
    content.className = 'mineru-math';
    let rendered;
    try {
      rendered = markdownMath(window, formula.latex, display);
      content.append(rendered);
    }
    catch {
      content.append(el('code', formula.latex || tr('空公式', 'Empty formula')));
      content.title = tr('无法排版，显示 LaTeX 原文。', 'Cannot typeset this expression. Showing the LaTeX source.');
    }
    const locate = el('button', '⌖'), copy = el('button', 'TeX'), word = el('button', 'Word');
    locate.type = copy.type = word.type = 'button';
    locate.className = 'mineru-locate';
    copy.className = 'mineru-copy';
    word.className = 'mineru-word';
    locate.title = tr('定位到原文', 'Locate in original');
    copy.title = tr('复制 LaTeX', 'Copy LaTeX');
    word.disabled = !rendered;
    word.title = rendered ? tr('复制 MathML，粘贴到支持公式的 Word 版本', 'Copy MathML for compatible versions of Word')
      : tr('无法排版，请复制 TeX 源码。', 'Cannot typeset this formula. Copy the TeX source instead.');
    for (const button of [locate, copy, word]) button.setAttribute('aria-label', button.title);
    locate.disabled = !doc.mapped || !onLocate;
    locate.onclick = () => onLocate(formula);
    for (const button of [copy, word]) {
      const label = button.textContent;
      button.onclick = () => {
        try {
          if (button === word) writeWordFormula(wordFormulaData(window, rendered));
          else Zotero.Utilities.Internal.copyTextToClipboard(formula.latex);
          button.textContent = tr('已复制', 'Copied');
        }
        catch { button.textContent = tr('复制失败', 'Copy failed'); }
        window.setTimeout(() => { button.textContent = label; }, 1200);
      };
    }
    wrap.append(content, locate, copy, word);
    return wrap;
  }

  // Protect math (including table separators and newlines) from Markdown tokenization.
  const formulas = page.formulas || [];
  const plain = (from, to) => doc.text.slice(from, to).replaceAll('\x00', '\ufffd');
  let source = '', cursor = page.start;
  for (const [index, f] of formulas.entries()) {
    if (f.start < cursor || f.end > page.end) continue;
    source += plain(cursor, f.start) + '\x00' + index + '\x00';
    cursor = f.end;
  }
  source += plain(cursor, page.end);
  async function inline(node, line) {
    const token = /\x00(\d+)\x00|\x60([^\x60]+)\x60|!\[([^\]]{0,512})\]\(([^)]{1,2048})\)|\*\*([^*]+)\*\*|\*([^*]+)\*|(?<!\w)_([^_]+)_(?!\w)/g;
    let last = 0;
    for (const match of line.matchAll(token)) {
      node.append(line.slice(last, match.index));
      if (match[1]) node.append(math(formulas[Number(match[1])]));
      else if (match[2]) node.append(el('code', match[2]));
      else if (match[4]) {
        const img = el('img');
        img.className = 'mineru-image';
        img.alt = match[3] || tr('论文配图', 'Paper figure');
        try {
          await markdownImage(window, img, doc.path, match[4]);
          node.append(img);
        }
        catch {
          const fallback = el('span', tr('图片缺失或已阻止', 'Image missing or blocked'));
          fallback.className = 'mineru-missing';
          node.append(fallback);
        }
      }
      else {
        const part = el(match[5] ? 'strong' : 'em');
        await inline(part, match[5] || match[6] || match[7]);
        node.append(part);
      }
      last = match.index + match[0].length;
    }
    node.append(line.slice(last));
  }

  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const cells = line => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(s => s.trim().replaceAll('\\|', '|'));
  let list;
  for (let i = 0; i < lines.length; i++) {
    if (i > 0 && i % 80 === 0) await Zotero.Promise.delay(0);
    if (body.parentNode !== container) return;
    const line = lines[i];
    const item = /^\s*([-+*]|\d+\.)\s+(.+)/.exec(line);
    if (item) {
      const type = /^\d/.test(item[1]) ? 'ol' : 'ul';
      if (list?.localName !== type) body.append(list = el(type));
      const li = el('li');
      await inline(li, item[2]);
      list.append(li);
      continue;
    }
    list = null;
    if (!line.trim() || /^<\/?details>$/i.test(line)) continue;
    const summary = /^<summary>([^<>]+)<\/summary>$/i.exec(line);
    if (summary) {
      body.append(el('strong', summary[1]));
      continue;
    }
    const fence = /^(\x60{3}|~~~)/.exec(line);
    if (fence) {
      const code = [];
      while (++i < lines.length && !lines[i].startsWith(fence[1])) code.push(lines[i]);
      body.append(el('pre', code.join('\n')));
      continue;
    }
    if (line.includes('|') && lines[i + 1]?.includes('|') && cells(lines[i + 1]).every(s => /^:?-+:?$/.test(s))) {
      const table = el('table');
      const rows = [line];
      i++;
      while (lines[i + 1]?.includes('|')) rows.push(lines[++i]);
      for (const [index, value] of rows.entries()) {
        if (index && index % 80 === 0) await Zotero.Promise.delay(0);
        if (body.parentNode !== container) return;
        const row = el('tr');
        for (const cell of cells(value)) {
          const td = el(index ? 'td' : 'th');
          await inline(td, cell);
          row.append(td);
        }
        table.append(row);
      }
      body.append(table);
      continue;
    }
    const heading = /^(#{1,6})\s+(.+)/.exec(line);
    const node = el(heading ? 'h' + heading[1].length : 'p');
    await inline(node, heading ? heading[2] : line);
    body.append(node);
  }
}
