// A source name alone never grants access. Check the original upload receipt and live attachment bytes.
async function notebookScope(items, bookID, account, options = notebookOptions()) {
  if (!NOTEBOOK_ID.test(bookID) || !SYNC_HASH.test(account)) throw queryScopeError();
  const personal = Zotero.Libraries.userLibraryID;
  const selected = await uploadCandidates(items.filter(item => item?.libraryID === personal));
  const db = await loadNotebookSync();
  const receipts = db.records.filter(r => r.account === account && r.book === bookID && r.status === 'done');
  if (!selected.length || !receipts.length) return [];
  const local = [];
  for (const row of selected) {
    const original = row.source || Zotero.Items.getByLibraryAndKey(personal, sourceKey(row.md));
    if (!original || original.deleted || original.parentItem?.deleted) continue;
    for (const [format, attachment] of [['md', row.md], ['pdf', row.source]]) {
      if (!attachment || attachment.libraryID !== personal || attachment.deleted) continue;
      if (format === 'md' ? linked(original) !== attachment : !/\.pdf$/i.test(attachment.attachmentFilename)) continue;
      const saved = receipts.filter(r => r.key === row.key && r.format === format);
      if (!saved.length) continue;
      const path = attachment.getFilePath();
      if (!path || !storageLocal(path).isFile()) continue;
      const digest = await syncFileHash(path);
      const matches = saved.filter(r => r.digest === digest);
      if (matches.length !== 1) continue;
      const receipt = matches[0];
      if (receipt.source.startsWith('-') || receipts.filter(r => r.source === receipt.source).length !== 1) continue;
      local.push({ id: receipt.source, key: attachment.key, originalKey: original.key, attachmentID: attachment.id,
        account, book: bookID, format, digest, titleHash: receipt.titleHash });
    }
  }
  if (!local.length) return [];
  const pinned = await verifiedNotebookOptions(account, options);
  const book = await verifiedNotebook(bookID, pinned);
  const sources = Map.groupBy(await notebookSources(bookID, pinned), source => source.id);
  return local.flatMap(item => {
    const rows = sources.get(item.id);
    if (rows?.length !== 1 || syncTitleHash(rows[0].title) !== item.titleHash) return [];
    return [{...item, bookTitle: book.title, title: rows[0].title}];
  });
}

function queryScopeError() {
  return new NotebookError(tr('无法确认账号、目标或来源范围，请重新预览。',
    'Cannot confirm the account, notebook or sources. Preview them again.'));
}

async function verifyQuestionScope(scope, bookID, account, options) {
  if (!Array.isArray(scope) || !scope.length || new Set(scope.map(row => row.id)).size !== scope.length
      || !scope.every(row => Number.isSafeInteger(row.attachmentID) && row.book === bookID && row.account === account)) {
    throw queryScopeError();
  }
  const selected = scope.map(row => Zotero.Items.get(row.attachmentID));
  const available = await notebookScope(selected, bookID, account, options);
  const current = new Map(available.map(row => [row.id, row]));
  const keys = ['id','key','originalKey','attachmentID','format','digest','title','bookTitle'];
  if (!scope.every(row => keys.every(key => current.get(row.id)?.[key] === row[key]))) throw queryScopeError();
  return scope.map(row => current.get(row.id));
}

async function queryPageText(row) {
  const attachment = Zotero.Items.get(row.attachmentID);
  if (row.format === 'md') {
    const doc = await reviewDocument([attachment]);
    if (doc.hash !== row.digest || !doc.mapped || doc.problem) return [];
    return doc.pages.map(p => doc.text.slice(p.start, p.end));
  }
  // Zotero's PDF worker separates physical pages with form feeds. Blank edges can be trimmed.
  const data = await Zotero.PDFWorker.getFullText(row.attachmentID);
  const pages = data.text.split('\f');
  if (pages.length !== data.totalPages || pages.length !== data.extractedPages
      || await syncFileHash(attachment.getFilePath()) !== row.digest) return [];
  return pages;
}

async function queryCitations(reply, scope) {
  const normalize = text => text.normalize('NFC').replace(/\s+/g, ' ').trim();
  const refs = Array.isArray(reply.references) ? reply.references : [];
  const lookup = reply.citations || {};
  const numbers = new Set([...Object.keys(lookup).map(Number), ...refs.map(r => r?.citation_number),
    ...Array.from(reply.answer.matchAll(/\[(\d+)\]/g), m => Number(m[1]))].filter(n => Number.isSafeInteger(n) && n > 0));
  const pages = new Map(), citations = [];
  for (const number of [...numbers].sort((a, b) => a - b)) {
    const matches = refs.filter(r => r?.citation_number === number);
    const sourceID = lookup[number];
    const row = scope.find(s => s.id === sourceID);
    const item = { number, sourceID:null, key:null, page:null, quote:'', title:'', verified:false };
    citations.push(item);
    if (!row || matches.length > 1 || matches.some(r => r.source_id !== sourceID)
        || !Array.isArray(reply.sources_used) || !reply.sources_used.includes(sourceID)) continue;
    Object.assign(item, { sourceID, key:row.key, originalKey:row.originalKey, title:row.title });
    const raw = matches[0]?.cited_text;
    if (typeof raw !== 'string') continue;
    const quote = normalize(raw);
    if (quote.replace(/\s/g, '').length < 8) continue;
    if (!pages.has(sourceID)) {
      const text = await queryPageText(row).catch(() => []);
      pages.set(sourceID, text.map(normalize));
    }
    const found = pages.get(sourceID).flatMap((text, i) => text.includes(quote) ? [i+1] : []);
    if (found.length === 1) Object.assign(item, { page:found[0], quote, verified:true });
  }
  if (!citations.length) citations.push({number:null, sourceID:null, key:null, page:null, quote:'', title:'', verified:false});
  return citations;
}

async function askNotebook(scope, bookID, account, question, options = notebookOptions(), active = () => true) {
  question = typeof question === 'string' ? question.trim() : '';
  if (!question || question.length > 4000 || /^-|[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(question)) {
    throw new NotebookError(tr('请填写 1–4000 字的问题，且勿以横线开头。', 'Use a question of 1–4,000 characters without a leading hyphen.'));
  }
  if (!scope?.length) throw queryScopeError();
  const pinned = await verifiedNotebookOptions(account, options);
  const checked = await verifyQuestionScope(scope, bookID, account, pinned);
  const ids = checked.map(row => row.id).join(',');
  if (!ids || ids.length > 20000) throw queryScopeError();
  await verifiedNotebookOptions(account, pinned);
  if (!menuID || !active()) throw queryScopeError();
  const reply = await nlm(['notebook','query',bookID,question,'--source-ids',ids,'--new-conversation','--timeout','60'], pinned);
  if (reply?.question !== question || typeof reply.answer !== 'string' || !reply.answer.trim()) {
    throw new NotebookError(tr('未收到对应问题的完整回答。', 'No complete answer for this question was returned.'));
  }
  const current = await verifyQuestionScope(checked, bookID, account, pinned);
  const citations = await queryCitations(reply, current);
  const missing = citations.filter(ref => !ref.verified).length;
  const lines = citations.map(ref => {
    const info = ref.key ? ref.title + ' · ' + ref.sourceID + ' · ' + ref.key : tr('来源未核实', 'Unverified source');
    const location = ref.verified ? tr('第 ' + ref.page + ' 页', 'Page ' + ref.page) + '\n' + ref.quote
      : tr('页码未核实', 'Page unverified');
    return '[' + (ref.number ?? '?') + '] ' + info + ' · ' + location;
  });
  const answer = reply.answer;
  const text = [tr('问题', 'Question'), question, '', tr('回答', 'Answer'), answer, '',
    tr('引用核对', 'Citation checks'), ...lines].join('\n');
  const id = 'query-' + historyHash(JSON.stringify([account, bookID, ids, question, answer, citations]));
  return { id, title:question.slice(0, 120), text, answer, question, citations, missing };
}
