// Offsets are half-open JS string ranges. Never derive positions from normalized text lengths.
function qualityContent(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(qualityContent).join(' ');
  return value ? qualityContent(value.content ?? value.text ?? value.latex ?? value.spans ?? value.lines ?? value.blocks) : '';
}

function qualityBlock(block, size) {
  const type = String(block.type || '');
  const caption = qualityContent(block.captions || block.table_caption);
  const content = qualityContent(block) || qualityContent(block.table_body);
  const image = block.image_source || block.img_path || block.image_path;
  let anchor = type === 'table' ? caption || content : content;
  if (/^(image|chart|figure)$/.test(type) && typeof image === 'string') anchor = image;
  let bbox;
  if (Array.isArray(block.bbox) && block.bbox.length === 4 && block.bbox.every(Number.isFinite)) {
    const scale = Math.max(...block.bbox) <= 1 ? [1, 1] : size || [1000, 1000];
    const box = block.bbox.map((v, i) => v / scale[i % 2]);
    if (box.every(v => v >= 0 && v <= 1) && box[0] < box[2] && box[1] < box[3]) bbox = box;
  }
  return { type, content, anchor, bbox };
}

async function qualityLayout(folder) {
  const read = name => IOUtils.readJSON(storageLocal(PathUtils.join(folder, name)).path).catch(() => null);
  const structured = await read('structured_content.json');
  const data = structured?.pages?.length ? structured : await read('middle_json.json');
  let pages = data?.pages;
  let count = data?.metadata?.document?.page_count;
  if (!Array.isArray(pages) || !pages.length) {
    const layout = await read('layout.json');
    const list = await read('content_list.json');
    count = (await read('cloud.json'))?.pages;
    pages = layout?.pdf_info || layout?.pages;
    if (Array.isArray(list) && list.length && list.every(b => Number.isInteger(b?.page_idx))) {
      const grouped = Map.groupBy(list, row => row.page_idx);
      if (Array.isArray(pages) && pages.length) {
        pages = pages.map(p => ({ ...p, blocks: grouped.get(p.page_idx) || p.para_blocks || [] }));
      }
      else pages = Array.from(grouped, ([page_idx, blocks]) => ({ page_idx, blocks }));
    }
  }
  const index = new Map();
  let valid = data?.is_full_document !== false;
  for (const page of Array.isArray(pages) ? pages : []) {
    const id = page?.page_idx;
    if (!Number.isInteger(id) || id < 0 || id >= 10000 || index.has(id)) {
      valid = false;
      continue;
    }
    const blocks = page.blocks || page.para_blocks || [];
    if (!Array.isArray(blocks)) { valid = false; continue; }
    index.set(id, blocks.filter(Boolean).map(block => qualityBlock(block, page.page_size)));
  }
  const last = Math.max(-1, ...index.keys()) + 1;
  if (count !== undefined && (!Number.isInteger(count) || count < last || count > 10000)) valid = false;
  return { index, count: valid && count ? count : last, valid };
}

function qualityLine(line) {
  return line.trim().replace(/^#{1,6}\s+/, '').replace(/^!\[[^\]]*\]\(([^)]+)\)$/, '$1')
    .replace(/^\$\$|\$\$$/g, '').replace(/\s+/g, '');
}

function qualityAnchors(text, layout) {
  const { count, index } = layout;
  if (!layout.valid || !count || index.size !== count) return null;
  if (count === 1) return [0];
  if (!index.get(0)?.length) return null;
  const lines = new Map();
  for (const line of text.matchAll(/[^\r\n]+/g)) {
    const key = qualityLine(line[0]);
    if (key) lines.set(key, lines.has(key) ? -1 : line.index);
  }
  const starts = [0];
  for (let n = 1; n < count; n++) {
    // MinerU can omit running headers and page numbers when writing Markdown.
    const head = index.get(n)?.find(b =>
      !['header', 'page_number'].includes(b.type) || lines.has(qualityLine(b.anchor)));
    if (!head?.anchor.trim()) return null;
    const key = qualityLine(head.anchor.trim().split(/\r?\n/)[0]);
    let at = lines.get(key);
    if (at === undefined || at < 0) return null;
    const before = text.slice(Math.max(0, at - 80), at);
    const delimiter = before.match(/\$\$[ \t]*\r?\n$/);
    if (delimiter && /equation|formula/.test(head.type)) at -= delimiter[0].length;
    if (at <= starts.at(-1) || !/\r?\n[ \t]*\r?\n$/.test(text.slice(Math.max(0, at - 80), at))) return null;
    starts.push(at);
  }
  return starts;
}

function qualityColumns(blocks) {
  let right = false, left = false;
  for (const { type, bbox } of blocks) {
    if (!bbox || !/text|paragraph/.test(type)) continue;
    if (bbox[2] <= .54) {
      if (right && left) return true;
      left = true;
    }
    else if (bbox[0] >= .46) right = left;
    else right = left = false;
  }
  return false;
}

function qualityBrackets(latex) {
  const stack = [];
  const pairs = { ')': '(', ']': '[', '}': '{' };
  for (const c of latex.replace(/\\[()[\]{}]/g, '')) {
    if ('([{'.includes(c)) stack.push(c);
    else if (pairs[c] && stack.pop() !== pairs[c]) return false;
  }
  return !stack.length;
}

function matrixIssue(latex) {
  if (!/\\(?:begin|end)\s*\{(?:[bpBvV]?matrix|smallmatrix|array)\*?\}/.test(latex)) return '';
  const mismatch = tr('矩阵环境未闭合或不匹配', 'Unclosed or mismatched matrix environment');
  const stack = [];
  let depth = 0;
  for (const token of latex.matchAll(/\\(begin|end)\s*\{([a-zA-Z]+\*?)\}|\\(?:\\|&|[{}])|[&{}]/g)) {
    const [value, action, name] = token;
    const group = stack.at(-1);
    if (action === 'begin') {
      stack.push({name, depth, columns:1, widths:[], start:token.index + value.length});
    }
    else if (action === 'end') {
      if (stack.pop()?.name !== name) return mismatch;
      if (!/^(?:[bpBvV]?matrix|smallmatrix|array)\*?$/.test(name)) continue;
      if (latex.slice(group.start,token.index).trim()) group.widths.push(group.columns);
      if (group.widths.some(width => width !== group.widths[0]) && !latex.includes('\\multicolumn')) {
        return tr('矩阵行列数不一致，请核对单元格', 'Matrix rows have different widths. Check for missing cells.');
      }
    }
    else if (value === '{') depth++;
    else if (value === '}') depth--;
    else if (group && depth === group.depth) {
      if (value === '&') group.columns++;
      if (value === '\\\\') {
        group.widths.push(group.columns);
        group.columns = 1;
        group.start = token.index + 2;
      }
    }
  }
  return stack.length ? mismatch : '';
}

// Compare visible notation, without inferring that either version is physically correct.
function formulaDifferences(previous, candidate) {
  const fields = [
    [/[+−-]|\\(?:pm|mp)\b/g, tr('正负号', 'signs')],
    [/\^\s*\{?\s*(?:\*|\\(?:ast|star))|\\(?:bar|overline)\b/g, tr('共轭标记', 'conjugation')],
    [/[_^]\s*(?:\{[^{}]*\}|\\[A-Za-z]+|[A-Za-z0-9])/g, tr('上下标', 'indices')],
    [/\\(?:underline|vec|mathbf|boldsymbol|overrightarrow)\b/g, tr('矢量标记', 'vector marks')],
    [/\\(?:alpha|beta|gamma|delta|epsilon|zeta|eta|theta|iota|kappa|lambda|mu|nu|xi|omicron|pi|rho|sigma|tau|upsilon|phi|chi|psi|omega)(?![a-z])/gi, tr('希腊字母', 'Greek letters')],
    [/\\(?:mathrm|text)\s*\{[^{}]+\}/g, tr('单位或正体符号', 'units or upright symbols')]
  ];
  const signature = (latex, pattern) => (latex.match(pattern) || [])
    .map(part => part.replace(/[\s{}]/g, '')).join('|');
  return fields.filter(([re]) => signature(previous, re) !== signature(candidate, re)).map(([,label]) => label);
}

function qualityFormulaScan(text, pages) {
  let number = 0, unnumbered, pageIndex = 0;
  const numbers = new Map();
  const pattern = /(?<!\\)(\$\$|\$|\\\[|\\\()/g;
  for (let open; (open = pattern.exec(text));) {
    while (pageIndex + 1 < pages.length && open.index >= pages[pageIndex].end) pageIndex++;
    const page = pages[pageIndex];
    const start = open.index;
    const closing = open[0] === '\\[' ? '\\]' : open[0] === '\\(' ? '\\)' : open[0];
    let close = text.indexOf(closing, pattern.lastIndex);
    while (close > 0 && text[close - 1] === '\\') close = text.indexOf(closing, close + 1);
    if (close < 0 || (closing === '$' && (text[close + 1] === '$' || text.slice(pattern.lastIndex, close).includes('\n')))) {
      page.issues.push(tr('公式定界符未闭合', 'Unclosed math delimiter'));
      continue;
    }
    const latex = text.slice(pattern.lastIndex, close).trim();
    const end = pattern.lastIndex = close + closing.length;
    const matches = page.blocks.filter(b => /equation|formula/.test(b.type)
      && qualityLine(b.content) === qualityLine(latex));
    page.formulas.push({ start, end, latex, bbox: matches.length === 1 ? matches[0].bbox : undefined });
    if (end > page.end) {
      const warning = tr('公式跨页，请同时核对相邻页', 'Equation crosses a page boundary. Check both pages.');
      page.issues.push(warning);
      pages[pageIndex + 1]?.issues.push(warning);
    }
    if (!latex) page.issues.push(tr('空公式', 'Empty formula'));
    else if (!qualityBrackets(latex)) page.issues.push(tr('公式括号不匹配', 'Unbalanced formula brackets'));
    const matrix = matrixIssue(latex);
    if (matrix) page.issues.push(matrix);
    if (closing === '$' || closing === '\\)') continue;
    if (unnumbered === pages[pageIndex-1] && unnumbered && /^=/.test(latex)) {
      const warning = tr('疑似分拆的跨页公式，请核对等号两侧', 'Possible split equation across pages. Check both sides of the equality.');
      unnumbered.issues.push(warning);
      page.issues.push(warning);
    }
    const tag = /\\tag\*?\s*\{\s*\(?(\d+)\)?\s*\}/.exec(latex);
    if (!tag) { if (number) unnumbered = page; continue; }
    const next = Number(tag[1]);
    if (numbers.has(next)) {
      const issue = tr('公式编号重复', 'Repeated equation number') + ' (' + next + ')';
      numbers.get(next).issues.push(issue);
      page.issues.push(issue);
    }
    else if (number && next < number) {
      page.issues.push(tr('公式编号倒序，请核对跨栏顺序或分节编号', 'Equation numbers decrease. Check column order or section numbering.'));
    }
    numbers.set(next, page);
    if (number && next > number + 1) {
      (unnumbered || page).issues.push(tr('公式编号疑似缺号', 'Possible gap in equation numbering'));
    }
    unnumbered = null;
    number = next;
  }
  // Resolve forward references only after the last display has been scanned.
  if (!numbers.size) return;
  for (const page of pages) {
    const body = text.slice(page.start, page.end);
    for (const ref of body.matchAll(/(?:\bEq(?:uation)?\.?|(?:公式|式))\s*[(（]\s*(\d{1,8})\s*[)）]/gi)) {
      if (!numbers.has(Number(ref[1]))) {
        page.issues.push(tr('正文引用未找到对应公式', 'No matching equation for reference') + ' (' + ref[1] + ')');
      }
    }
  }
}

async function qualityPage(page, body, folder) {
  const warn = (zh, en) => page.issues.push(tr(zh, en));
  if (qualityColumns(page.blocks)) warn('疑似跨栏错序', 'Possible column-order error');
  const seen = new Set();
  let table = [];
  for (const line of [...body.split(/\r?\n/), '']) {
    const normalized = line.replace(/\s+/g, '');
    if (normalized.length >= 20 && !/^\|/.test(normalized)) {
      if (seen.has(normalized)) warn('疑似异常重复段落', 'Possible repeated paragraph');
      seen.add(normalized);
    }
    if (/^\s*\|.*\|\s*$/.test(line)) table.push(line.trim());
    else if (table.length) {
      const cells = row => row.slice(1, -1).split(/(?<!\\)\|/);
      if (table.length < 2 || !cells(table[1]).every(cell => /^\s*:?-+:?\s*$/.test(cell))
          || table.some(row => cells(row).length !== cells(table[0]).length)) {
        warn('表格列数或分隔行异常', 'Irregular table columns or separator');
      }
      table = [];
    }
  }
  if ((body.match(/<table\b/gi) || []).length !== (body.match(/<\/table>/gi) || []).length
      || (body.match(/<tr\b/gi) || []).length !== (body.match(/<\/tr>/gi) || []).length) {
    warn('表格标签未闭合', 'Unclosed table markup');
  }
  const refs = /!\[[^\]]*\]\(\s*<?([^)>]+)|<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi;
  for (const ref of body.matchAll(refs)) {
    try {
      const name = decodeURIComponent((ref[1] || ref[2]).replace(/\s+["'].*$/, '').trim().split(/[?#]/)[0]);
      const parts = name.replaceAll('\\', '/').replace(/^\.\//, '').split('/');
      if (parts[0] !== 'images' || parts.length < 2 || parts.some(p => !p || /[:*?"<>|]|[. ]$/.test(p))) {
        warn('图片引用非本地 images 路径，未加载', 'Non-local image reference blocked');
        continue;
      }
      const file = PathUtils.join(folder, ...parts);
      storageLocal(file);
      if (await fileVersion(file)) continue;
    }
    catch {}
    warn('图片缺失或不可用', 'Missing or unavailable image');
  }
}

async function inspectMarkdown(path) {
  const folder = PathUtils.parent(path);
  const text = await IOUtils.readUTF8(path);
  const layout = await qualityLayout(folder);
  const sidecar = PathUtils.join(folder, 'mineru_pages.json');
  const saved = await IOUtils.exists(sidecar);
  let starts, boxes;
  if (saved) {
    const map = await IOUtils.readJSON(storageLocal(sidecar).path).catch(() => null);
    if (map?.version === 1 && Array.isArray(map.starts) && map.starts[0] === 0
        && map.starts.length <= 10000 && (!layout.count || map.starts.length === layout.count)
        && map.starts.every((at, i) => Number.isSafeInteger(at) && at <= text.length
          && (!i || at > map.starts[i - 1]) && !/[\uDC00-\uDFFF]/.test(text[at] || ''))
        && map.hash === await syncFileHash(path)) {
      starts = map.starts;
      boxes = map.boxes;
    }
  }
  const stale = saved && !starts;
  starts ||= qualityAnchors(text, layout);
  const count = starts?.length || layout.count || 1;
  const pages = Array.from({ length: count }, (_, i) => ({
    number: i + 1, start: starts?.[i] ?? (i ? text.length : 0), end: starts?.[i + 1] ?? text.length,
    blocks: layout.index.get(i) || [], issues: [], formulas: []
  }));
  if (stale) pages[0].issues.push(tr('已保存的页界失效，已重新检查版面锚点。', 'Saved page boundaries expired. Layout anchors were rechecked.'));
  if (!starts) pages[0].issues.push(tr('页界无法确认，按整篇检查，禁止局部写回。', 'Page boundaries unknown. Reviewing the entire text. Page replacement disabled.'));
  const scan = text.replace(/(\x60{3}|~~~)[\s\S]*?\1|\x60[^\x60\n]+\x60/g, code => code.replace(/[^\r\n]/g, ' '));
  qualityFormulaScan(scan, pages);
  for (const [i, page] of pages.entries()) {
    for (const formula of page.formulas) {
      const box = boxes?.[formula.start];
      if (Array.isArray(box) && box.length === 4 && box.every(x => Number.isFinite(x) && x >= 0 && x <= 1)
          && box[2] > box[0] && box[3] > box[1]) formula.bbox = box;
    }
    if (layout.count && !layout.index.has(i)) page.issues.push(tr('版面缺页', 'Page missing from layout'));
    else if (!starts && layout.index.has(i) && !page.blocks.length) page.issues.push(tr('空白页', 'Blank page'));
    if (starts || i === 0) {
      if (!text.slice(page.start, page.end).trim()) page.issues.push(tr('空白页', 'Blank page'));
      await qualityPage(page, scan.slice(page.start, page.end), folder);
    }
    page.issues = [...new Set(page.issues)];
  }
  return { text, pages, mapped: !!starts };
}
