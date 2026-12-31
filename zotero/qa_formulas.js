// Deterministic text mutations measure review warnings separately from parser accuracy.
async function qaFormulas(window, root, check, result) {
  const reference = await IOUtils.readJSON(fixture.labels);
  check(reference.sha256 === await syncFileHash(fixture.pdf), 'EQ01', '输入与标注的 PDF 摘要匹配');
  const directory = PathUtils.join(root, 'cases');
  await IOUtils.makeDirectory(directory);
  const path = PathUtils.join(directory, 'paper.md');
  const examples = reference.equations.flatMap(eq => eq.accepted);
  check(examples.every(tex => markdownMath(window, tex, true).localName === 'math'),
    'EQ02', '所有参照公式均可生成安全 MathML');
  const metrics = result.formulas = { rendered: examples.length, cases: [] };
  const expected = {
    'matrix-delimiter':'矩阵环境', 'matrix-columns':'矩阵行列', brace:'括号',
    'duplicate-tag':'编号重复', 'missing-tag':'疑似缺号', reference:'正文引用',
    'reading-order':'编号倒序', 'cross-page':'公式跨页'
  };
  for (const sample of reference.cases) {
    await IOUtils.writeUTF8(path, sample.markdown);
    await IOUtils.writeJSON(reviewMap(path), {
      version: 1, hash: await syncFileHash(path), starts: sample.page_starts || [0]
    });
    const doc = await inspectMarkdown(path);
    const warnings = doc.pages.flatMap(page => page.issues.map(reason => ({ page: page.number, reason })));
    metrics.cases.push({ id:sample.id, expected:sample.verdict, category:sample.category, warnings });
    check(doc.mapped && doc.text === sample.markdown && doc.pages.some(p => p.formulas.length),
      'EQ-' + sample.id, '检查过程保留原文与页界 · ' + sample.id);
    if (sample.verdict === 'clean') check(!warnings.length, 'EQ-clean-' + sample.id, '正常样本没有误报');
    else if (expected[sample.category]) {
      check(warnings.some(w => w.reason.includes(expected[sample.category])),
        'EQ-flag-' + sample.id, '命中对应的公式复核原因 · ' + sample.id);
    }
    else {
      const label = {sign:'正负号', conjugation:'共轭标记', subscript:'上下标', unit:'单位或正体符号'}[sample.category];
      const differences = formulaDifferences(sample.reference, sample.markdown);
      metrics.cases.at(-1).comparison = differences;
      check(differences.includes(label), 'EQ-diff-' + sample.id, '仅在有对照时提示符号变化 · ' + sample.id);
    }
  }
  for (const verdict of ['clean', 'error', 'review']) {
    const rows = metrics.cases.filter(row => row.expected === verdict);
    metrics[verdict] = { total: rows.length, flagged: rows.filter(row => row.warnings.length).length };
  }
}
