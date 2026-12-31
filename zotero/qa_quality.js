async function qaQuality(window, root, check) {
  if (PathUtils.profileDir !== PathUtils.join(root, 'profile')) throw new Error('Wrong test profile');
  const folder = PathUtils.join(root, 'quality');
  const file = name => PathUtils.join(folder, name);
  const path = file('paper.md');
  const flags = page => page.issues.join(' ');
  const read = () => inspectMarkdown(path);
  const map = async starts => IOUtils.writeJSON(file('mineru_pages.json'),
    { version: 1, hash: await syncFileHash(path), starts });
  const block = (content, bbox) => ({ content, bbox, type: 'text' });
  const page = (page_idx, ...blocks) => ({ page_idx, blocks });
  const structured = pages => IOUtils.writeJSON(file('structured_content.json'), { pages });
  const language = setting('language');
  try {
    Zotero.Prefs.set('mineruLocal.language', 'zh-CN');
    await IOUtils.makeDirectory(file('images'), { createAncestors: true });
    await IOUtils.writeUTF8(PathUtils.join(file('images'), '图.png'), 'synthetic');
    const matrix = 'A = \\begin{bmatrix}1 & 2 \\\\ 3 & 4\\end{bmatrix} \\tag{1}';
    const opening = '## 转子 🌐\r\n\r\n$$\r\n' + matrix + '\r\n$$\r\n\r\n![](images/图.png)\r\n\r\n';
    const closing = '## Power Measurements\r\n\r\n| A | B |\r\n| --- | --- |\r\n| 2 | 24 |';
    await IOUtils.writeUTF8(path, opening + closing);
    let doc = await read();
    check(!doc.mapped && doc.pages.length === 1 && /页界/.test(flags(doc.pages[0])),
      'K01', '无页界的旧缓存仍可检查全文，禁止页替换');
    const first = page(0, block('转子 🌐'), { type: 'equation', content: matrix, bbox: [.2,.3,.8,.4] });
    const second = page(1, { type: 'paragraph_title', content: 'Power Measurements' });
    await structured([first, second]);
    doc = await read();
    const equation = doc.pages[0].formulas[0];
    check(doc.mapped && doc.pages[0].start === 0 && doc.pages[0].end === opening.length
      && doc.text.slice(doc.pages[1].start, doc.pages[1].end) === closing && !doc.pages.some(p => p.issues.length),
      'K02', '换行、双字节字符和矩阵公式保留精确偏移，正常样本无告警');
    check(equation.latex === matrix && equation.bbox?.[1] === .3
      && doc.text.slice(equation.start, equation.end) === '$$\r\n' + matrix + '\r\n$$',
      'K03', '公式文本、坐标和原始字符区间一致');
    await IOUtils.writeUTF8(path, opening + closing + '\n\n## Power Measurements');
    check(!(await read()).mapped, 'K04', '重复页首锚点不推断页界');
    await map([0, opening.length]);
    check((await read()).mapped, 'K05', '摘要匹配的侧文件可恢复页界');
    await IOUtils.writeUTF8(path, opening + closing + '\nmanual');
    doc = await read();
    check(doc.mapped && /失效/.test(flags(doc.pages[0])), 'K06', '过期页界提示并重新匹配原始版面');
    await IOUtils.remove(file('mineru_pages.json'));
    const damaged = '$$ (x + y] \\tag{1} $$\n\n$$ $$\n\n$$ z \\tag{3} $$\n\n![](images/missing.png)\n'
      + '| A | B |\n| -- | -- |\n| 1 |\n' + '异常重复检查abcdefghij1234567890\n'.repeat(2);
    await IOUtils.writeUTF8(path, damaged);
    await structured([page(0, block('a',[.1,.1,.4,.2]), block('b',[.6,.1,.9,.2]), block('c',[.1,.3,.4,.4]))]);
    doc = await read();
    check(doc.mapped && ['括号','空公式','缺号','图片缺失','表格','重复','跨栏'].every(s => flags(doc.pages[0]).includes(s)),
      'K07', '植入的括号、空公式、缺号、缺图、表格、重复和跨栏错序全部命中');
    await structured([first, page(2)]);
    doc = await read();
    check(!doc.mapped && doc.pages.length === 3 && /缺页/.test(flags(doc.pages[1])) && /空白页/.test(flags(doc.pages[2])),
      'K08', '区分缺少版面和空白页');
    await IOUtils.remove(file('structured_content.json'));
    await IOUtils.writeJSON(file('middle_json.json'), { pages: [first, page(1, block([{ type:'text', content:'第二页' }]))] });
    await IOUtils.writeUTF8(path, '首页\n\n第二页\n');
    check((await read()).mapped, 'K09', '兼容嵌套文本的 middle_json');
    await IOUtils.remove(file('middle_json.json'));
    await IOUtils.writeJSON(file('layout.json'), { pdf_info: [0,1].map(page_idx => ({
      page_idx, page_size:[600,800], para_blocks:[{ type:'text', bbox:[60,80,180,240],
        lines:[{ spans:[{ content: page_idx ? '第二页' : '首页' }] }] }]
    })) });
    doc = await read();
    check(doc.mapped && doc.pages[1].blocks[0].bbox[1] === .1, 'K10', '官方 layout 按页面尺寸归一化位置');
    await IOUtils.remove(file('layout.json'));
    await IOUtils.writeJSON(file('content_list.json'), [{ page_idx:0, type:'text', text:'首页' },{ page_idx:1, type:'text', text:'第二页' }]);
    check((await read()).mapped, 'K11', '官方 content_list 页首定位');
    const front = '首页\n\n$$x + ';
    await IOUtils.writeUTF8(path, front + 'y$$\n');
    await map([0, front.length]);
    doc = await read();
    check(doc.mapped && doc.pages.every(p => flags(p).includes('跨页')), 'K12', '跨页公式双页提示');
    Zotero.Prefs.set('mineruLocal.language', 'en');
    await IOUtils.writeUTF8(path, 'Code: \x60$$ $$\x60\n\n$$x\n\n![](https://example.invalid/pixel)');
    doc = await read();
    check(!doc.mapped && flags(doc.pages[0]).includes('Unclosed math') && flags(doc.pages[0]).includes('blocked')
      && !flags(doc.pages[0]).includes('Empty formula'), 'K13', '英文缺界和远端图片提示，跳过代码片段');
    const long = Array.from({ length: 200 }, (_, i) => 'Section ' + (i+1));
    await structured(long.map((title, i) => page(i, block(title))));
    await IOUtils.writeUTF8(path, long.join('\n\n'));
    doc = await read();
    check(doc.mapped && doc.pages.length === 200 && doc.pages.map(p => doc.text.slice(p.start,p.end)).join('') === doc.text,
      'K14', '长文各页区间无重叠无缺字');
    await structured([first, page(1, { type: 'image' }, block('Section 2'))]);
    check(!(await read()).mapped, 'K15', '首块无锚点时不使用后续段落猜测页界');
    await structured([first, page(1, {type:'header',content:'MOTOR DRIVE NOTES'},
      {type:'page_number',content:'2 / 2'}, block('Section 2'))]);
    check((await read()).pages[1].start === long.join('\n\n').indexOf('Section 2'), 'K20', '版面页眉页码被省略时定位到首个正文块');
    const nested = String.raw`\begin{bmatrix}\begin{pmatrix}1\\2\end{pmatrix}&x\\\text{a\&b}&y\\\end{bmatrix}`;
    check(!matrixIssue(nested) && !matrixIssue(String.raw`\begin{array}{ll}a&b\\c&d\end{array}`),
      'K16', '嵌套矩阵、转义分隔符、末尾换行和列声明不误报');
    await IOUtils.writeUTF8(path, '式（4）和 Eq. (9)。' + '\x60Eq. (8)\x60\n\n$$x\\tag{4}$$');
    await map([0]);
    const refs = flags((await read()).pages[0]);
    check(refs.includes('reference (9)') && !refs.includes('(8)') && !refs.includes('(4)'),
      'K17', '引用先于标签也能核对，跳过代码引用');
    check(formulaDifferences('\\psi_q', '\\Psi_{q}').join() === 'Greek letters'
      && !formulaDifferences('L_q', 'L _ {q}').length, 'K18', '对照区分大小写并忽略等价下标排版');
    const split = '$$x\\tag{8}$$\n\n$$P = A$$\n\n';
    await IOUtils.writeUTF8(path, split + '$$ = B\\tag{9}$$');
    await map([0, split.length]);
    check((await read()).pages.every(p => flags(p).includes('split equation')), 'K19', '等号续行但被分开排版的公式也提示复核');
  }
  finally { Zotero.Prefs.set('mineruLocal.language', language); }
}
