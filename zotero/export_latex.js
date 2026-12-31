function exportSourceLink(doc) {
  if (typeof doc.sourceURL !== 'string' || !/^zotero:\/\/select\/library\/items\/[A-Z0-9]{8}$/.test(doc.sourceURL)) {
    throw new Error(tr('Zotero 来源链接无效。', 'Invalid Zotero source link.'));
  }
  return doc.sourceURL;
}

function texPlain(value) {
  if (typeof value !== 'string' || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)) throw new Error('Invalid text');
  const escapes = {'\\':'\\textbackslash{}', '~':'\\textasciitilde{}', '^':'\\textasciicircum{}'};
  return value.replace(/[\t\r\n]+/g, ' ').replace(/[\\~^{}$&#%_]/g, c => escapes[c] || '\\' + c);
}

// KaTeX accepts macros that should never be passed through to an external TeX engine.
const TEX_COMMANDS = new Set((
  'alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa varkappa lambda mu nu xi ' +
  'pi varpi rho varrho sigma varsigma tau upsilon phi varphi chi psi omega Gamma Delta Theta Lambda Xi ' +
  'Pi Sigma Upsilon Phi Psi Omega frac dfrac tfrac sqrt binom dbinom tbinom mathbf mathit mathrm mathsf mathtt ' +
  'mathcal mathbb mathfrak boldsymbol bm text textrm textnormal textbf operatorname partial nabla sum prod int ' +
  'iint iiint oint lim limits nolimits min max sup inf exp log ln sin cos tan cot sec csc arcsin arccos arctan ' +
  'sinh cosh tanh det dim arg gcd Re Im mod bmod pmod pm mp cdot times div circ ast star bullet otimes oplus ' +
  'le ge leq geq neq ne ll gg sim simeq approx propto equiv in notin subset subseteq forall exists infty ' +
  'to mapsto rightarrow leftarrow leftrightarrow Rightarrow Leftarrow Leftrightarrow perp parallel angle ' +
  'langle rangle lbrace rbrace lvert rvert lVert rVert vert Vert left right big Big bigg Bigg ' +
  'bar overline underline vec hat widehat tilde widetilde dot ddot prime quad qquad ldots cdots vdots ' +
  'ddots dots displaystyle textstyle scriptstyle scriptscriptstyle'
).split(' '));

function texAllowed(latex, display) {
  if (!latex.trim() || latex.length > 12000 || latex.includes('^^') || /[^\x20-\x7e\t\r\n\u3400-\u9fff]/.test(latex)) return false;
  const stack = [];
  for (const match of latex.matchAll(/\\(begin|end)\{([A-Za-z]+)\}|\\([A-Za-z]+)|\\(.)|[\\$%#~&]/g)) {
    const [, boundary, environment, command, symbol] = match;
    if (boundary) {
      if (!/^(?:[pbBvV]?matrix|smallmatrix|aligned|cases|gathered)$/.test(environment)) return false;
      if (boundary === 'begin') stack.push(environment);
      else if (stack.pop() !== environment) return false;
    }
    else if (command) {
      if (!TEX_COMMANDS.has(command) && !(display && command === 'tag' && !stack.length)) return false;
    }
    else if (symbol) {
      if (symbol === '\\' ? !stack.length || /^\s*\[/.test(latex.slice(match.index + 2))
          : !'{}%#_&$|,;:! '.includes(symbol)) return false;
    }
    else if (match[0] !== '&' || !stack.length) return false;
  }
  if (stack.length) return false;
  try {
    MineruKatex.renderToString(latex, {
      output:'mathml', displayMode:display, trust:false, strict:'error', throwOnError:true, maxExpand:500, maxSize:8
    });
    return true;
  }
  catch { return false; }
}

async function exportLatex(folder, doc) {
  const source = exportSourceLink(doc);
  if (!storageLocal(folder).isDirectory() || (await IOUtils.getChildren(folder)).length) {
    throw new Error(tr('请选择新的本机空目录。', 'Choose a new empty local folder.'));
  }
  const warnings = [], images = [], unsupported = [];
  const body = [
    '% Compile with XeLaTeX, with shell escape disabled.',
    '\\documentclass[UTF8,fontset=fandol]{ctexart}',
    '\\usepackage{amsmath,amssymb,bm,graphicx,array,longtable,booktabs}',
    '\\usepackage[hidelinks]{hyperref}',
    '\\setlength{\\emergencystretch}{2em}',
    '\\begin{document}',
    '\\begin{center}{\\LARGE\\bfseries ' + texPlain(doc.title) + '}\\par',
    '\\href{' + source + '}{Zotero ' + source.slice(-8) + '}\\end{center}'
  ];
  let number = 0;
  function formula(run, display) {
    number++;
    if (typeof run.latex !== 'string') throw new Error('Invalid equation');
    const latex = run.latex.replace(/[\t\r\n]+/g, ' ');
    if (!texAllowed(latex, display)) {
      unsupported.push({ number, display, latex:run.latex });
      warnings.push(tr('公式 ' + number + ' 已转义为文本，源码见 unsupported-formulas.json。',
        'Equation ' + number + ' was escaped as text. See unsupported-formulas.json for its source.'));
      const parts = latex.replace(/[\x00-\x1f]/g, ' ').match(/.{1,24}/gu) || [];
      const escaped = '\\texttt{' + parts.map(texPlain).join('\\allowbreak{}') + '}';
      return display ? '\\par{\\raggedright\\noindent' + escaped + '\\par}' : escaped;
    }
    return display ? '\\begin{equation*}\n' + latex + '\n\\end{equation*}' : '\\(' + latex + '\\)';
  }
  const inline = runs => runs.map(run => run.type === 'formula' ? formula(run, false) : texPlain(run.text)).join('');
  for (const block of doc.blocks) {
    if (block.type === 'heading') {
      const level = ['section','subsection','subsubsection'][block.level - 1] || 'paragraph';
      body.push('\\' + level + '*{' + inline(block.runs) + '}');
    }
    else if (block.type === 'paragraph') body.push(inline(block.runs) + '\\par');
    else if (block.type === 'formula') body.push(formula(block, true));
    else if (block.type === 'image') {
      const ext = block.mime === 'image/png' ? '.png' : block.mime === 'image/jpeg' ? '.jpg' : '';
      const b = block.bytes;
      const prefix = b && String.fromCharCode(...b.slice(0, 8));
      if (!ext || !prefix || !(ext === '.png' ? prefix === '\x89PNG\r\n\x1a\n' : prefix.startsWith('\xff\xd8\xff'))) {
        throw new Error(tr('图片缺失或格式无效。', 'Image missing or invalid.'));
      }
      const name = 'figure-' + String(images.length + 1).padStart(3,'0') + ext;
      images.push({ name, bytes:b });
      body.push('\\begin{center}', '\\includegraphics[width=.92\\linewidth,height=.45\\textheight,keepaspectratio]{' + name + '}');
      if (block.alt) body.push('\\par{\\small ' + texPlain(block.alt) + '}');
      body.push('\\end{center}');
    }
    else if (block.type === 'table') {
      const cols = Math.max(...block.rows.map(row => row.length));
      if (!cols || !Number.isFinite(cols)) throw new Error(tr('表格为空。', 'Empty table.'));
      if (block.rows.some(row => row.length !== cols)) {
        warnings.push(tr('表格列数不一致，已在行尾补空单元格。', 'Uneven table rows padded with empty cells.'));
      }
      body.push('\\begingroup\\small', '\\setlength{\\tabcolsep}{' + (.04/cols).toFixed(6) + '\\linewidth}',
        '\\begin{longtable}{*{' + cols + '}{>{\\raggedright\\arraybackslash}p{' + (.91/cols).toFixed(6) + '\\linewidth}}}',
        '\\toprule');
      for (const [index, row] of block.rows.entries()) {
        const cells = row.map(inline);
        while (cells.length < cols) cells.push('');
        body.push(cells.join(' & ') + ' \\tabularnewline');
        if (index === 0 && block.rows.length > 1) body.push('\\midrule');
      }
      body.push('\\bottomrule', '\\end{longtable}', '\\endgroup');
    }
    else throw new Error(tr('无法导出未知内容块。', 'Unknown content block.'));
  }
  body.push('\\end{document}', '');
  for (const { name, bytes } of images) await IOUtils.write(PathUtils.join(folder,name), bytes, { mode:'create' });
  if (unsupported.length) {
    await IOUtils.writeJSON(PathUtils.join(folder,'unsupported-formulas.json'),
      {version:1,sourceURL:source,formulas:unsupported}, {mode:'create'});
  }
  await IOUtils.writeUTF8(PathUtils.join(folder,'paper.tex'), body.join('\n'), { mode:'create' });
  return warnings;
}

async function exportTables(folder, doc) {
  const sourceURL = exportSourceLink(doc);
  if (!storageLocal(folder).isDirectory() || (await IOUtils.getChildren(folder)).length) {
    throw new Error(tr('请选择新的本机空目录。', 'Choose a new empty local folder.'));
  }
  const tables = [], warnings = [];
  let escaped = 0;
  const quote = value => {
    if (/^[\s\u0000-\u001f\u200b]*[=+\-@＝＋－＠]|^[\t\r\n]/.test(value)
        && !/^[+-](?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) {
      value = "'" + value;
      escaped++;
    }
    return '"' + value.replaceAll('"','""') + '"';
  };
  for (const [i, block] of doc.blocks.entries()) {
    if (block.type !== 'table') continue;
    const csv = 'table-' + String(tables.length + 1).padStart(3,'0') + '.csv';
    const rows = block.rows.map(row => row.map(cell => cell.map(run => {
      if (run.type === 'formula' && typeof run.latex === 'string') return '$' + run.latex + '$';
      if (run.type === 'text' && typeof run.text === 'string') return run.text;
      throw new Error(tr('表格单元格格式异常。', 'Invalid table cell.'));
    }).join('')));
    tables.push({ block:i+1, csv, rows });
    const data = rows.map(row => row.map(quote).join(',')).join('\r\n');
    await IOUtils.writeUTF8(PathUtils.join(folder,csv), '\ufeff' + data + '\r\n', { mode:'create' });
  }
  if (!tables.length) warnings.push(tr('没有识别到结构化表格。', 'No structured tables found.'));
  if (escaped) warnings.push(tr('CSV 已为 ' + escaped + ' 个可能执行公式的单元格加上单引号，原值见 JSON。',
    'Prefixed ' + escaped + ' potentially executable CSV cells with an apostrophe. JSON retains the original values.'));
  const report = { version:1, title:doc.title, sourceURL, tables };
  await IOUtils.writeUTF8(PathUtils.join(folder,'tables.json'), JSON.stringify(report,null,2) + '\n', { mode:'create' });
  return warnings;
}
