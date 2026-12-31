// The profile stores source IDs and hashes. Titles, filenames and CLI settings stay out.
const SYNC_KEY = /^(?:\d+_)?[A-Z0-9]{8}$/;
const SYNC_HASH = /^[0-9a-f]{64}$/;
const SYNC_SOURCE = /^[A-Za-z0-9_-]{1,128}$/;
let syncWrites = Promise.resolve();

async function syncFileHash(path) {
  const stream = Components.classes['@mozilla.org/network/file-input-stream;1']
    .createInstance(Components.interfaces.nsIFileInputStream);
  const hash = Components.classes['@mozilla.org/security/hash;1'].createInstance(Components.interfaces.nsICryptoHash);
  hash.init(hash.SHA256);
  try {
    const before = await fileVersion(path);
    if (!before) throw new Error();
    stream.init(Zotero.File.pathToFile(path), -1, -1, 0);
    for (let left = Number(before.split(':')[0]); left > 0;) {
      const length = Math.min(left, 4 * 1024 * 1024);
      hash.updateFromStream(stream, length);
      left -= length;
      if (left) await Zotero.Promise.delay(0);
    }
    if (await fileVersion(path) !== before) throw new Error();
    return Array.from(hash.finish(false), ch => ch.charCodeAt(0).toString(16).padStart(2, '0')).join('');
  }
  catch {
    throw new Error(tr('读取时文件已变化或不可用。', 'File changed or unavailable while reading.'));
  }
  finally { stream.close(); }
}

function syncTitleHash(title) {
  const { TextEncoder } = Zotero.getMainWindow();
  return installerHash(new TextEncoder().encode(title.trim().normalize('NFC')));
}

function syncIdentityValid(account, key) {
  return typeof account === 'string' && SYNC_HASH.test(account) && typeof key === 'string' && SYNC_KEY.test(key);
}

function syncTargetValid({ account, book, key }) {
  return syncIdentityValid(account, key) && typeof book === 'string' && NOTEBOOK_ID.test(book);
}

function syncEntryValid(entry) {
  return syncTargetValid(entry) && ['md', 'pdf'].includes(entry.format)
    && typeof entry.digest === 'string' && SYNC_HASH.test(entry.digest);
}

function syncFile() {
  return PathUtils.join(PathUtils.profileDir, 'zotero-mineru-sync.json');
}

async function loadNotebookSync() {
  try {
    const path = syncFile();
    if (!await IOUtils.exists(path)) return { version: 1, bindings: [], records: [] };
    const db = await IOUtils.readJSON(path);
    if (db.version === 1 && Array.isArray(db.bindings) && db.bindings.every(syncTargetValid)
        && Array.isArray(db.records) && db.records.every(row => syncEntryValid(row)
          && ['unknown', 'failed', 'done'].includes(row.status)
          && typeof row.titleHash === 'string' && SYNC_HASH.test(row.titleHash)
          && (row.status !== 'done' || typeof row.source === 'string' && SYNC_SOURCE.test(row.source)))) return db;
  }
  catch {}
  throw new NotebookError(tr('无法读取本机同步记录，已阻止上传。', 'Cannot read local sync records. Upload blocked.'));
}

function saveNotebookSync(db, edit) {
  // Re-read inside the queue so simultaneous binding and upload clicks cannot lose a receipt.
  const write = syncWrites.then(async () => {
    const next = await loadNotebookSync();
    edit(next);
    const path = syncFile();
    await IOUtils.writeJSON(path, next, { tmpPath: path + '.tmp', flush: true }).catch(() => {
      throw new NotebookError(tr('无法保存同步记录，请检查本机磁盘并核对远端来源。',
        'Cannot save sync records. Check local storage and verify the remote sources.'));
    });
    Object.assign(db, next);
  });
  syncWrites = write.catch(() => {});
  return write;
}

function syncBinding(db, account, key) {
  return db.bindings.find(row => row.account === account && row.key === key)?.book || '';
}

function bindNotebook(db, account, key, book) {
  return saveNotebookSync(db, next => {
    if (!syncIdentityValid(account, key) || typeof book !== 'string' || book && !NOTEBOOK_ID.test(book)) {
      throw new NotebookError(tr('无法确认账号、分类或目标。', 'Cannot verify account, collection or destination.'));
    }
    next.bindings = next.bindings.filter(row => row.account !== account || row.key !== key);
    if (book) next.bindings.push({ account, key, book });
  });
}

function syncTargets(db, account, key, digest, format) {
  return [...new Set(db.records.filter(row => row.account === account && row.status === 'done'
    && (row.key === key || row.digest === digest && row.format === format)).map(row => row.book))];
}

function syncScope(row, entry) {
  return row.account === entry.account && row.book === entry.book && row.format === entry.format;
}

function syncPreview(db, entry, sources) {
  if (!syncEntryValid(entry) || !Array.isArray(sources)) return 'unknown';
  const history = db.records.filter(row => syncScope(row, entry));
  const same = history.find(row => row.digest === entry.digest);
  const previous = history.findLast(row => row.key === entry.key && row.status === 'done');
  const receipt = same?.status === 'done' ? same : previous;
  if (receipt) {
    const remote = sources.find(source => source?.id === receipt.source);
    if (typeof remote?.title !== 'string' || syncTitleHash(remote.title) !== receipt.titleHash
        || remote.status !== undefined && remote.status !== 2) return 'unknown';
  }
  if (same?.status === 'done') return 'duplicate';
  if (same?.status === 'unknown' || history.some(r => r.key === entry.key && r.status === 'unknown')) return 'unknown';
  return same ? 'failed' : previous ? 'changed' : 'new';
}

function recordNotebookSync(db, entry, status, source) {
  return saveNotebookSync(db, next => {
    const { account, book, key, digest, format, title } = entry;
    const prior = next.records.find(row => syncScope(row, entry) && row.digest === digest);
    if (!syncEntryValid(entry) || typeof title !== 'string' || !['unknown', 'failed', 'done'].includes(status)
        || status === 'done' && (typeof source !== 'string' || !SYNC_SOURCE.test(source))
        || (status === 'unknown' ? prior && prior.status !== 'failed' : prior?.status !== 'unknown' || prior.key !== key)) {
      throw new NotebookError(tr('同步状态不明，请核对笔记本后重新预览。', 'Unconfirmed sync state. Check the notebook and preview again.'));
    }
    next.records = next.records.filter(row => row !== prior);
    next.records.push({ account, book, key, digest, format, titleHash: syncTitleHash(title), status,
      source: status === 'done' ? source : '' });
  });
}
