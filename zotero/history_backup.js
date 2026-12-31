// A flat, content-addressed folder keeps pointers from an imported index out of filesystem paths.
const BACKUP_FOLDER = /^(\.pending-)?mineru-history-([A-Z0-9]{8})-\d{13}-([a-f0-9]{32})$/;

function backupError() {
  return new Error(tr('备份不完整、已变化或与当前附件不匹配。', 'Backup incomplete, changed or for a different attachment.'));
}

function backupBytes(text) {
  return new (Zotero.getMainWindow().TextEncoder)().encode(text);
}

function backupFolder(folder, doc) {
  const dir = storageLocal(folder);
  const protectedDirs = [Zotero.getStorageDirectory(), Zotero.File.pathToFile(PathUtils.profileDir),
    Zotero.File.pathToFile(PathUtils.join(PathUtils.parent(doc.path), 'images'))];
  if (!dir.isDirectory() || protectedDirs.some(base => base.exists() && (base.equals(dir) || base.contains(dir)))) {
    throw new Error(tr('请选择文库、配置与图片目录以外的本机文件夹。', 'Choose a local folder outside storage, profile and images.'));
  }
}

function backupMarker(stage) {
  const match = BACKUP_FOLDER.exec(PathUtils.filename(stage));
  if (!match?.[1]) throw backupError();
  return PathUtils.join(PathUtils.profileDir, 'mineru-backup-' + match[3] + '.json');
}

function backupAsset(digest) {
  if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) throw backupError();
  return 'blob-' + digest;
}

async function collectBackup(doc) {
  const entries = await versionEntries(doc);
  if (!entries.length) throw backupError();
  const items = [], assets = new Map(), images = new Set();
  for (const entry of entries) {
    const item = await historyRead(doc, entry);
    if (entry.sourceHash !== doc.sourceHash) throw backupError();
    const name = backupAsset(entry.hash);
    if (!assets.has(name)) assets.set(name, { text: item.text, hash: entry.hash, bytes: backupBytes(item.text).length });
    for (const { digest, file } of item.files) {
      images.add(digest);
      assets.set(backupAsset(digest), { file, hash: digest, bytes: storageLocal(file).fileSize });
    }
    items.push({ entry, map: item.map, missing: item.missing, files: item.files.map(({ name, digest }) => ({ name, digest })) });
  }
  const index = JSON.stringify({ version: 1, key: doc.md.key, sourceHash: doc.sourceHash, items });
  const data = backupBytes(index), hash = installerHash(data);
  assets.set('index.json', { text: index, hash, bytes: data.length });
  assets.set('index.sha256', { text: hash, hash: installerHash(backupBytes(hash)), bytes: 64 });
  const bytes = [...assets.values()].reduce((n, a) => n + a.bytes, 0);
  return { entries, assets, hash, bytes, images: images.size };
}

async function checkBackup(doc, folder) {
  backupFolder(folder, doc);
  const index = PathUtils.join(folder, 'index.json'), seal = PathUtils.join(folder, 'index.sha256');
  if (storageLocal(seal).fileSize !== 64 || storageLocal(index).fileSize > 64 * 1024 * 1024) throw backupError();
  const raw = await IOUtils.readUTF8(index);
  const hash = historyHash(raw);
  if (hash !== await IOUtils.readUTF8(seal)) throw backupError();
  const data = JSON.parse(raw);
  if (data?.version !== 1 || data.key !== doc.md.key || data.sourceHash !== doc.sourceHash
      || !Array.isArray(data.items) || !data.items.length) throw backupError();
  const items = [], ids = new Set(), images = new Set(), checked = new Map(), texts = new Map();
  let bytes = storageLocal(index).fileSize + 64;
  async function asset(digest) {
    if (!checked.has(digest)) {
      const path = PathUtils.join(folder, backupAsset(digest));
      const file = storageLocal(path);
      if (!file.isFile() || await syncFileHash(path) !== digest) throw backupError();
      bytes += file.fileSize;
      checked.set(digest, path);
    }
    return checked.get(digest);
  }
  for (const { entry, map, missing, files } of data.items) {
    if (!entry || entry.sourceHash !== doc.sourceHash || ids.has(entry.id) || !Array.isArray(files)) throw backupError();
    ids.add(entry.id);
    if (!texts.has(entry.hash)) texts.set(entry.hash, await IOUtils.readUTF8(await asset(entry.hash)));
    const item = { entry, map, missing, text: texts.get(entry.hash), files: [] };
    for (const { name, digest } of files) {
      images.add(digest);
      item.files.push({ name, digest, file: await asset(digest) });
    }
    validateVersion(item);
    items.push(item);
  }
  return { items, hash, bytes, images: images.size };
}

async function backupCleanup(doc, stage) {
  const marker = backupMarker(stage);
  const own = await IOUtils.readJSON(storageLocal(marker).path);
  if (own.stage !== stage || own.key !== doc.md.key || !storageLocal(stage).isDirectory()) throw backupError();
  const snapshot = await collectBackup(doc);
  if (snapshot.hash !== own.hash) throw backupError();
  const files = (await IOUtils.getChildren(stage)).sort();
  let bytes = 0;
  for (const file of files) {
    const asset = snapshot.assets.get(PathUtils.filename(file));
    if (!asset || !storageLocal(file).isFile() || await syncFileHash(file) !== asset.hash) throw backupError();
    bytes += asset.bytes;
  }
  const prefix = stage.toLowerCase() + '\\';
  const items = await Zotero.Items.getAll(Zotero.Libraries.userLibraryID, false, true);
  if (items.some(item => item.isFileAttachment() && (item.getFilePath() || '').toLowerCase().startsWith(prefix))) {
    throw new Error(tr('临时副本已被附件引用。', 'An attachment references this temporary copy.'));
  }
  return { files, bytes, hash: own.hash };
}

async function historyBackupPlan(items, { action, folder }) {
  if (!items.length) return [];
  if (!['backup', 'import', 'cleanup'].includes(action)) throw backupError();
  const personal = Zotero.Libraries.userLibraryID;
  const docs = selection(items.filter(item => item.libraryID === personal), true);
  const rows = [];
  if (!docs.length) return rows;
  if (!storageLocal(folder).isDirectory()) throw backupError();
  const candidates = action === 'backup' ? [] : BACKUP_FOLDER.test(PathUtils.filename(folder))
    ? [folder] : await IOUtils.getChildren(folder);
  for (const md of docs) {
    if (md.libraryID !== personal) continue;
    const paths = action === 'backup' ? [md.getFilePath()] : candidates.filter(path => {
      const match = BACKUP_FOLDER.exec(PathUtils.filename(path));
      return match?.[2] === md.key && !!match[1] === (action === 'cleanup');
    });
    for (const path of paths) {
      const row = { md, action, folder, name: md.getField('title').replace(MARKER, ''), path,
        target: '', versions: 0, images: 0, bytes: 0, ready: false, issues: [] };
      rows.push(row);
      try {
        const doc = row.doc = await reviewDocument([md]);
        if (doc.problem) throw new Error(doc.problem);
        backupFolder(folder, doc);
        if (action === 'cleanup') {
          Object.assign(row, await backupCleanup(doc, path));
          row.ready = true;
          continue;
        }
        let entries;
        if (action === 'backup') {
          const latest = (await versionEntries(doc))[0];
          const current = await recordVersion(doc, { operation: 'external' });
          if (latest && current.id !== latest.id) row.issues.push(tr('已记录当前外部修改。', 'Current external edits captured.'));
          const snapshot = await collectBackup(doc);
          const id = Services.uuid.generateUUID().toString().replace(/[{}-]/g, '');
          row.target = PathUtils.join(folder, 'mineru-history-' + md.key + '-' + Date.now() + '-' + id);
          entries = snapshot.entries;
          row.versions = entries.length;
          row.hash = snapshot.hash;
          row.bytes = snapshot.bytes;
          row.images = snapshot.images;
        }
        else {
          const incoming = await checkBackup(doc, path);
          const known = new Map((await versionEntries(doc)).map(e => [e.id, e]));
          entries = incoming.items.map(item => item.entry);
          for (const entry of entries) {
            const prior = known.get(entry.id);
            if (prior && JSON.stringify(prior) !== JSON.stringify(entry)) throw backupError();
            if (!prior) row.versions++;
          }
          row.bytes = incoming.bytes;
          row.hash = incoming.hash;
          row.images = incoming.images;
          if (!row.versions) row.issues.push(tr('这些版本已在历史中。', 'All versions already exist.'));
        }
        if (entries.some(e => e.missing)) row.issues.push(tr('历史中有已登记缺图。', 'History contains known missing images.'));
        await verifyReview(doc);
        row.ready = row.versions > 0;
      }
      catch (error) { row.issues.push(error.message); }
    }
  }
  return rows;
}

async function applyHistoryBackup(row) {
  if (!row?.ready) throw backupError();
  const { doc, action, path, target, folder } = row;
  await verifyReview(doc);
  backupFolder(folder, doc);
  if (action === 'import') {
    const incoming = await checkBackup(doc, path);
    if (incoming.hash !== row.hash) throw backupError();
    await verifyReview(doc);
    return importVersions(doc, incoming.items);
  }
  if (action === 'cleanup') {
    const current = await backupCleanup(doc, path);
    if (current.hash !== row.hash || JSON.stringify(current.files) !== JSON.stringify(row.files)) throw backupError();
    for (const file of current.files) await IOUtils.remove(file);
    await IOUtils.remove(path);
    await IOUtils.remove(backupMarker(path));
    return current.files.length;
  }
  if (action !== 'backup' || PathUtils.parent(target) !== folder || await IOUtils.exists(target)) throw backupError();
  const snapshot = await collectBackup(doc);
  if (snapshot.hash !== row.hash || await versionChanged(doc, snapshot.entries[0])) throw backupError();
  const stage = PathUtils.join(folder, '.pending-' + PathUtils.filename(target));
  const marker = backupMarker(stage);
  await IOUtils.makeDirectory(stage, { ignoreExisting: false });
  await IOUtils.writeJSON(marker, { stage, key: doc.md.key, hash: row.hash }, { mode: 'create', flush: true });
  for (const [name, asset] of snapshot.assets) {
    const file = PathUtils.join(stage, name);
    if (asset.file) await IOUtils.copy(asset.file, file, { noOverwrite: true });
    else await IOUtils.writeUTF8(file, asset.text, { mode: 'create', flush: true });
  }
  if ((await checkBackup(doc, stage)).hash !== row.hash) throw backupError();
  await verifyReview(doc);
  await IOUtils.move(stage, target, { noOverwrite: true });
  await IOUtils.remove(marker);
  return snapshot.entries.length;
}
