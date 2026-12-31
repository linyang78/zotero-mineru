function reviewConflict() {
  return new Error(tr('原文件、附件或页码已变化，请重新打开复核。', 'The file, attachment or page map changed. Reopen the review.'));
}

function reviewUndoFile(md) {
  return PathUtils.join(PathUtils.profileDir, 'mineru-undo-' + md.key + '.json');
}

async function reviewUndo(doc) {
  const backup = reviewUndoFile(doc.md);
  for (const file of [backup, backup + '.pending']) {
    const data = await IOUtils.readJSON(file).catch(() => null);
    if (data?.savedHash === doc.hash && data.path === doc.path && data.sourceHash === doc.sourceHash
        && typeof data.text === 'string' && (data.map === null || typeof data.map === 'string')) {
      return {file, data};
    }
  }
}

function reviewMap(path) {
  return PathUtils.join(PathUtils.parent(path), 'mineru_pages.json');
}

async function reviewMapText(path) {
  const file = reviewMap(path);
  if (!await IOUtils.exists(file)) return null;
  storageLocal(file);
  return IOUtils.readUTF8(file);
}

async function reviewDocument(items) {
  const files = selection(items, true);
  if (files.length !== 1 || files[0].libraryID !== Zotero.Libraries.userLibraryID) {
    throw new Error(tr('请在个人文库选择一份已识别的 PDF、CAJ 或 Markdown。', 'Select one parsed PDF, CAJ or Markdown in your personal library.'));
  }
  const md = files[0];
  const source = Zotero.Items.getByLibraryAndKey(md.libraryID, sourceKey(md));
  if (!source || source.deleted || linked(source) !== md) throw reviewConflict();
  const path = await md.getFilePathAsync(), sourcePath = await source.getFilePathAsync();
  if (!path || !sourcePath) throw new Error(tr('原件或 Markdown 缺失，请先下载或修复链接。', 'Download or repair the missing document or Markdown first.'));
  storageLocal(path);
  storageLocal(sourcePath);
  const hash = await syncFileHash(path);
  const sourceHash = await syncFileHash(sourcePath);
  const record = (await storageRecords()).records[md.key];
  const original = record?.original || /(?:advanced|standard)-(?:pdf|caj)-([a-f0-9]{64})\\/i.exec(path)?.[1];
  const map = await reviewMapText(path);
  const doc = await inspectMarkdown(path);
  Object.assign(doc, {source, md, path, sourcePath, hash, sourceHash, map});
  doc.canUndo = !!await reviewUndo(doc);
  if ((original && original !== sourceHash) || (record && record.source !== source.key)) {
    doc.mapped = false;
    doc.problem = tr('原件已变化，页码可能失效。请重新识别后再合并。', 'The original changed. Parse it again before merging pages.');
  }
  await verifyReview(doc);
  return doc;
}

async function verifyReview(doc) {
  const {source, md, path, sourcePath, sourceHash, hash, map} = doc;
  if (!menuID || source.deleted || md.deleted || source.getFilePath() !== sourcePath || md.getFilePath() !== path
      || linked(source) !== md || await syncFileHash(path) !== hash || await syncFileHash(sourcePath) !== sourceHash
      || await reviewMapText(path) !== map) throw reviewConflict();
}

// Import only referenced files, assigning content-based names to avoid page-local collisions.
async function reviewAssets(text, path) {
  const assets = new Map();
  const references = /!\[[^\]]*\]\(\s*<?([^)>]+)|<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi;
  const replacements = [];
  for (const match of text.matchAll(references)) {
    const target = match[1] || match[2];
    const raw = target.replace(/\s+["'].*$/, '').trim();
    const relative = decodeURIComponent(raw).replace(/^\.\//, '');
    if (!/^images\/[^\\/:*?"<>|]+\.(?:webp|png|jpe?g|gif|bmp)$/i.test(relative)) {
      throw new Error(tr('局部结果包含无法安全复制的图片。', 'The page contains an unsupported image reference.'));
    }
    const file = PathUtils.join(PathUtils.parent(path), ...relative.split('/'));
    storageLocal(file);
    const digest = await syncFileHash(file);
    const name = 'page-' + digest + relative.slice(relative.lastIndexOf('.')).toLowerCase();
    assets.set(name, {file, name, digest});
    const offset = match.index + match[0].lastIndexOf(target) + target.indexOf(raw);
    replacements.push({offset, raw, name});
  }
  for (const {offset, raw, name} of replacements.reverse()) {
    text = text.slice(0, offset) + 'images/' + name + text.slice(offset + raw.length);
  }
  return {text, files:[...assets.values()]};
}

async function parseSelection(doc, start, end, provider, progress, region) {
  if (!doc.mapped || !Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start
      || end > doc.pages.length || !['local','cloud'].includes(provider)) throw reviewConflict();
  await verifyReview(doc);
  let state = await taskRequest('/pages', {path:doc.sourcePath, source_hash:doc.sourceHash,
    start, end, provider, confirm_cloud:provider === 'cloud', region});
  const id = state.id;
  while (['queued','running'].includes(state.status)) {
    if (!menuID || !id) throw reviewConflict();
    progress?.(serviceText(state.wait_reason) || tr('正在识别选定页…', 'Parsing selected pages…'));
    await Zotero.Promise.delay(1000);
    state = await taskRequest('/jobs/' + encodeURIComponent(id));
    if (state.id !== id) throw reviewConflict();
  }
  if (state.status !== 'done') throw new Error(serviceText(state.error) || tr('识别失败。', 'Parsing failed.'));
  if (state.provider !== provider && !state.cached) throw reviewConflict();
  storageLocal(state.markdown);
  return state;
}

async function reparsePages(doc, start, end, provider, progress) {
  const state = await parseSelection(doc, start, end, provider, progress);
  return pageCandidate(doc, start, end, state);
}

async function pageCandidate(doc, start, end, state) {
  storageLocal(state.markdown);
  const result = await inspectMarkdown(state.markdown);
  if (end > start && (!result.mapped || result.pages.length !== end-start+1)
      || start === end && (result.pages.length > 1 || state.pages > 1)) {
    throw new Error(tr('新结果页码不明确，请逐页复核。', 'Cannot verify the new page boundaries. Review one page at a time.'));
  }
  const files = [], segments = [];
  for (let i = 0; i <= end-start; i++) {
    const page = result.pages[i];
    const text = start === end ? result.text : result.text.slice(page.start, page.end);
    const imported = await reviewAssets(text, state.markdown);
    files.push(...imported.files);
    if (!imported.text.trim()) throw new Error(tr('新结果含空白页，未替换。', 'Empty result page. No changes made.'));
    segments.push(imported.text.trimEnd() + (start + i < doc.pages.length ? '\n\n' : '\n'));
  }
  await verifyReview(doc);
  const before = doc.text.slice(doc.pages[start-1].start, doc.pages[end-1].end);
  const versions = await listVersions(doc);
  const first = versions.find(v => v.operation === 'original' && v.sourceHash === doc.sourceHash);
  const baseline = first ? await readVersion(doc,first) : null;
  const meta = {operation:'reparse', provider:state.provider, model:state.model, tier:state.tier, pages:[start,end]};
  return {start, end, before, after:segments.join(''), segments, files, hash:doc.hash, meta,
    initial:baseline?.text, conflict:!!baseline && baseline.text !== doc.text};
}

function selectedFormula(doc, n, formula) {
  const page = doc.pages[n-1];
  if (!doc.mapped || doc.problem || !Number.isInteger(n) || !page?.formulas.includes(formula)
      || formula.start < page.start || formula.end > page.end) throw reviewConflict();
  return page;
}

function normalizeFormulaEdit(formula, value, recognized = false) {
  const tag = /\\tag\*?\s*\{[^{}]*\}/g;
  const original = formula.latex.match(tag) || [];
  const updated = value.match(tag) || [];
  if (original.length > 1 || updated.length > 1 || (!recognized && updated.length && updated[0] !== original[0])) {
    throw new Error(tr('请保留原公式编号。如需改号，请使用页面编辑。', 'Keep the original equation number. Use page editing to renumber.'));
  }
  const body = value.replace(tag, '').trim();
  if (!body || /(?<!\\)\$|\\(?:tag\b|[\[\]()])|\0/.test(body)) {
    throw new Error(tr('请输入一条不含定界符的 LaTeX 公式。', 'Enter one LaTeX expression without math delimiters.'));
  }
  return original.length ? body + ' ' + original[0] : body;
}

async function reparseFormula(doc, n, formula, region, progress) {
  selectedFormula(doc, n, formula);
  if (!Array.isArray(region) || region.length !== 4 || !region.every(x => Number.isFinite(x) && x >= 0 && x <= 1)
      || region[0] >= region[2] || region[1] >= region[3]) throw reviewConflict();
  const job = await parseSelection(doc, n, n, 'local', progress, region);
  const {pages} = await inspectMarkdown(job.markdown);
  let candidates = pages[0].formulas;
  // Some crops put the original tag alone in a second display.
  const number = /\\tag\*?\s*\{\s*(\d+)\s*\}/.exec(formula.latex)?.[1];
  if (number && candidates.length === 2 && candidates[1].latex.replace(/\s/g, '') === '(' + number + ')') {
    candidates = candidates.slice(0,1);
  }
  if (pages.length !== 1 || candidates.length !== 1) {
    throw new Error(tr('未能确定唯一公式，请调整选区或手工校对。', 'No unique equation found. Adjust the region or correct the source manually.'));
  }
  await verifyReview(doc);
  return normalizeFormulaEdit(formula, candidates[0].latex, true);
}

async function saveFormulaChange(doc, n, formula, value, region = formula.bbox) {
  const page = selectedFormula(doc, n, formula);
  const latex = normalizeFormulaEdit(formula, value);
  const raw = doc.text.slice(formula.start, formula.end);
  const offset = raw.indexOf(formula.latex);
  if (!formula.latex || offset < 1) throw reviewConflict();
  const at = formula.start + offset;
  const parts = doc.pages.map(p => doc.text.slice(p.start, p.end));
  parts[n-1] = doc.text.slice(page.start, at) + latex + doc.text.slice(at + formula.latex.length, page.end);
  await commitReview(doc, parts, [], {formula, region, delta:latex.length - formula.latex.length},
    {operation:'formula', pages:[n,n]});
}

async function writeReview(path, text, map) {
  const write = (file, data) => IOUtils.writeUTF8(file, data, {
    tmpPath:file + '.' + Services.uuid.generateUUID().toString() + '.tmp', flush:true
  });
  // A stale map fails its digest check even if the process exits between the two replacements.
  if (map !== null) await write(reviewMap(path), map);
  else await IOUtils.remove(reviewMap(path), {ignoreAbsent:true});
  await write(path, text);
}

async function commitReview(doc, texts, files = [], correction = null, meta = {operation:'manual'}) {
  await verifyReview(doc);
  const text = texts.join('');
  if (!text.trim() || text === doc.text) throw new Error(tr('没有可保存的更改。', 'No changes to save.'));
  const savedHash = installerHash(new (Zotero.getMainWindow().TextEncoder)().encode(text));
  const starts = [];
  let offset = 0;
  for (const part of texts) { starts.push(offset); offset += part.length; }
  const boxes = {};
  for (const [index,page] of doc.pages.entries()) {
    if (!correction && texts[index] !== doc.text.slice(page.start, page.end)) continue;
    for (const f of page.formulas) {
      const box = correction?.formula === f ? correction.region : f.bbox;
      if (!box || f.end > page.end) continue;
      const shift = correction && correction.formula.start < f.start && correction.formula.start >= page.start
        ? correction.delta : 0;
      boxes[starts[index] + f.start - page.start + shift] = box;
    }
  }
  const map = doc.mapped ? JSON.stringify({version:1, hash:savedHash, starts, boxes}) : doc.map;
  await saveReviewVersion(doc, {text, map, files}, meta);
}

async function restoreVersion(doc, entry) {
  if (doc.problem) throw reviewConflict();
  const snapshot = await prepareVersion(doc,entry);
  await saveReviewVersion(doc, snapshot, {operation:'restore', provider:entry.provider, tier:entry.tier, model:entry.model});
}

async function saveReviewVersion(doc, {text, map, files}, meta) {
  await recordVersion(doc, {operation:'external'});
  const savedHash = historyHash(text);
  for (const {file, name, digest} of files) {
    const images = PathUtils.join(PathUtils.parent(doc.path), 'images');
    storageLocal(images);
    await IOUtils.makeDirectory(images, {ignoreExisting:true});
    const target = PathUtils.join(images, name);
    storageLocal(target);
    if (!await IOUtils.exists(target)) await IOUtils.copy(file, target, {noOverwrite:true});
    if (await syncFileHash(target) !== digest) throw reviewConflict();
  }
  const backup = reviewUndoFile(doc.md);
  const pending = backup + '.pending';
  await verifyReview(doc);
  // Keep the last good undo record until both document files have been written.
  if ((await reviewUndo(doc))?.file === pending) await IOUtils.move(pending, backup);
  await IOUtils.writeJSON(pending, {path:doc.path, text:doc.text, sourceHash:doc.sourceHash,
    map:doc.map, savedHash}, {tmpPath:pending + '.tmp', flush:true});
  await replaceReview(doc, text, map, meta);
  // If promotion is interrupted, reopening can still find the matching pending record.
  await IOUtils.move(pending, backup).catch(() => {});
}

async function replaceReview(doc, text, map, meta) {
  await verifyReview(doc);
  try {
    await writeReview(doc.path, text, map);
    if (await IOUtils.readUTF8(doc.path) !== text) throw reviewConflict();
    await recordVersion({...doc, text, map, hash:historyHash(text)}, meta);
    clearColumnStatus(doc.source);
    refreshStatusColumns();
  }
  catch (error) {
    const current = await IOUtils.readUTF8(doc.path);
    const actualMap = await reviewMapText(doc.path);
    if ((current === text || current === doc.text) && (actualMap === map || actualMap === doc.map)) {
      await writeReview(doc.path, doc.text, doc.map);
    }
    throw error;
  }
}

async function savePageChange(doc, preview) {
  const {start, end, before, after, segments, files} = preview;
  if (!doc.mapped || preview.hash !== doc.hash || !after.trim() ||
      doc.text.slice(doc.pages[start-1].start, doc.pages[end-1].end) !== before) throw reviewConflict();
  if (start !== end && after !== segments.join('')) throw reviewConflict();
  const texts = doc.pages.map(page => doc.text.slice(page.start, page.end));
  if (start === end) texts[start-1] = after.trimEnd() + (end < texts.length ? '\n\n' : '\n');
  else texts.splice(start-1, segments.length, ...segments);
  await commitReview(doc, texts, files, null, preview.meta);
}

async function saveManualPage(doc, pageNumber, text) {
  if (doc.problem || !Number.isInteger(pageNumber) || !text.trim() || text.includes('\0')) throw reviewConflict();
  if (!doc.mapped) {
    if (pageNumber !== 1) throw reviewConflict();
    return commitReview(doc, [text]);
  }
  const texts = doc.pages.map(page => doc.text.slice(page.start, page.end));
  if (pageNumber < 1 || pageNumber > texts.length) throw reviewConflict();
  const old = texts[pageNumber-1];
  const lineBreak = old.includes('\r\n') ? '\r\n' : '\n';
  let next = text.replace(/\r?\n/g, lineBreak);
  if (pageNumber < texts.length && !next.endsWith(lineBreak + lineBreak)) {
    next = next.replace(/(?:\r?\n)*$/, '') + lineBreak + lineBreak;
  }
  texts[pageNumber-1] = next;
  await commitReview(doc, texts, [], null, {operation:'manual', pages:[pageNumber,pageNumber]});
}

async function undoPageChange(doc) {
  const previous = await reviewUndo(doc);
  if (!doc.canUndo || !previous) throw reviewConflict();
  await recordVersion(doc,{operation:'external'});
  await replaceReview(doc, previous.data.text, previous.data.map, {operation:'undo'});
}
