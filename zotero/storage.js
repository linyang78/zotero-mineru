// One journal per Zotero profile. Keep originals and edits outside the cleanup set.
let storageWrites = Promise.resolve();
const STORAGE_MAPS = ['middle_json.json', 'structured_content.json', 'layout.json', 'content_list.json', 'cloud.json', 'mineru_pages.json'];

function storageWrite(fn) {
  const result = storageWrites.then(fn);
  storageWrites = result.catch(() => {});
  return result;
}

function storageFile() {
  return PathUtils.join(PathUtils.profileDir, 'zotero-mineru-storage.json');
}

async function storageRecords() {
  const path = storageFile();
  if (!await IOUtils.exists(path)) return { version: 1, records: {}, staged: [] };
  const db = await IOUtils.readJSON(path).catch(() => null);
  if (db?.version !== 1 || !db.records || !Array.isArray(db.staged)) {
    throw new Error(tr('存储记录受损，请先恢复记录。', 'Storage records are damaged. Restore them first.'));
  }
  return db;
}

async function saveStorage(db) {
  const path = storageFile();
  await IOUtils.writeJSON(path, db, { tmpPath: path + '.tmp', flush: true });
}

function storageConflict() {
  return new Error(tr('附件或内容已变化，请重新预览。', 'Attachment or content changed. Preview again.'));
}

function storageLocal(path) {
  if (typeof path !== 'string' || !/^[a-z]:\\[^/:*?"<>|\x00-\x1f]+$/i.test(path)
      || path.split('\\').some(part => !part || /[. ]$/.test(part))) throw storageConflict();
  const file = Zotero.File.pathToFile(path);
  if (file.exists() && file.isSymlink() || file.parent?.exists() && file.parent.isSymlink()) throw storageConflict();
  return file;
}

function checkStorageDestination(path, dir) {
  const target = storageLocal(dir);
  const images = Zotero.File.pathToFile(PathUtils.join(PathUtils.parent(path), 'images'));
  if (images.exists() && (images.equals(target) || images.contains(target))) {
    throw new Error(tr('请选择原图片目录以外的位置。', 'Choose a location outside the original images folder.'));
  }
  if (Zotero.File.pathToFile(PathUtils.join(dir, 'images')).exists()) throw storageConflict();
}

async function storageBundle(path) {
  const dir = PathUtils.parent(path);
  const files = [];
  let bytes = 0, images = 0;
  async function add(file, name) {
    if (!storageLocal(file).isFile()) throw storageConflict();
    const hash = await syncFileHash(file);
    bytes += (await IOUtils.stat(file)).size;
    files.push({ file, name, hash });
  }
  async function assets(folder, prefix) {
    if (!storageLocal(folder).isDirectory()) throw storageConflict();
    for (const file of (await IOUtils.getChildren(folder)).sort()) {
      const name = prefix + '/' + PathUtils.filename(file);
      if (storageLocal(file).isDirectory()) await assets(file, name);
      else {
        await add(file, name);
        images++;
      }
    }
  }
  await add(path, '');
  const imageDir = PathUtils.join(dir, 'images');
  if (await IOUtils.exists(imageDir)) await assets(imageDir, 'images');
  const text = await IOUtils.readUTF8(path);
  const names = new Set(files.map(f => f.name.toLowerCase()));
  const refs = /!\[[^\]]*\]\(\s*<?([^)>]+)|<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi;
  for (const match of text.matchAll(refs)) {
    const ref = (match[1] || match[2]).replace(/\s+["'].*$/, '').trim();
    if (/^(?:https?:|data:)/i.test(ref)) continue;
    const name = decodeURIComponent(ref.split(/[?#]/)[0]).replaceAll('\\', '/').replace(/^\.\//, '');
    if (!name || !names.has(name.toLowerCase())) {
      throw new Error(tr('缺图或图片引用超出 images 目录。', 'Missing image or reference outside images.'));
    }
  }
  for (const name of STORAGE_MAPS) {
    const file = PathUtils.join(dir, name);
    if (await IOUtils.exists(file)) await add(file, name);
  }
  const hash = syncTitleHash(JSON.stringify(files.map(({ name, hash }) => [name, hash])));
  return { files, bytes, images, hash };
}

async function registerStorage(source, md, recognition, background = false) {
  const mode = background ? 'linked' : setting('storageMode');
  const automatic = mode === 'custom' || mode === 'internal';
  try {
    await storageWrite(async () => {
      const path = md.getFilePath();
      const db = await storageRecords();
      const original = await syncFileHash(source.getFilePath());
      if (recognition) {
        const doc = {source, md, path, sourcePath:source.getFilePath(), sourceHash:original,
          hash:await syncFileHash(path), text:await IOUtils.readUTF8(path), map:await reviewMapText(path)};
        await recordVersion(doc, {operation:recognition.cached ? 'baseline' : 'original',
          provider:recognition.provider, tier:recognition.tier, model:recognition.model});
      }
      const { hash } = await storageBundle(path);
      db.records[md.key] = { source: source.key, original, initial: hash,
        current: { path, hash, internal: md.isStoredFileAttachment() } };
      await saveStorage(db);
    });
    if (automatic) {
      const [row] = await storagePlan([md], { action: mode, folder: setting('storageFolder') });
      await applyStorage(row);
    }
  }
  catch (error) {
    if (automatic) throw new Error(tr('已保留原关联，自动迁移未完成。', 'Original link kept. Automatic migration failed. ') + error.message);
    if (recognition) throw new Error(tr('已保留附件，请核对存储和历史记录。', 'Attachment kept. Check storage and history. ') + error.message);
  }
}

async function repairCandidates(folder) {
  if (!storageLocal(folder).isDirectory()) throw storageConflict();
  const files = [];
  for (const path of await IOUtils.getChildren(folder)) {
    if (storageLocal(path).isDirectory()) files.push(...await IOUtils.getChildren(path));
    else files.push(path);
  }
  return files.filter(path => /\.md$/i.test(path));
}

async function storagePlan(items, { action = 'inspect', folder = '' } = {}) {
  const db = await storageRecords();
  if (action === 'cleanup') return Promise.all(db.staged.map(storageCleanupPlan));
  const personal = Zotero.Libraries.userLibraryID;
  const markdown = items.length ? selection(items, true) : (await Zotero.Items.getAll(personal)).filter(sourceKey);
  const candidates = action === 'repair' && folder ? await repairCandidates(folder) : [];
  const rows = [];
  for (const md of markdown) {
    const path = md.getFilePath();
    const row = { md, action, path, target: '', ready: false, bytes: 0, images: 0, issues: [],
      name: md.getField('title').replace(MARKER, '') };
    rows.push(row);
    try {
      if (md.libraryID !== personal) throw new Error(tr('仅支持个人文库。', 'Personal library only.'));
      const source = row.source = Zotero.Items.getByLibraryAndKey(personal, sourceKey(md));
      if (!source || source.deleted || linked(source) !== md) throw new Error(tr('原附件关联失效。', 'Missing source association.'));
      const record = row.record = db.records[md.key];
      const original = row.original = await syncFileHash(source.getFilePath());
      const origin = record?.original || /(?:advanced|standard)-(?:pdf|caj)-([a-f0-9]{64})\\/i.exec(path)?.[1];
      if ((record && record.source !== source.key) || (origin && original !== origin)) {
        row.issues.push(tr('原 PDF 或 CAJ 已变化。', 'Original PDF or CAJ changed.'));
      }
      if (!record) row.issues.push(tr('旧附件，缺少初始摘要。', 'Legacy attachment without an initial digest.'));
      const missing = !await fileVersion(path);
      if (missing) row.issues.push(tr('Markdown 链接失效。', 'Broken Markdown link.'));
      else {
        const bundle = row.bundle = await storageBundle(path);
        row.bytes = bundle.bytes;
        row.images = bundle.images;
        if (record && bundle.hash !== record.initial) row.issues.push(tr('内容有修改，将保留当前版本。', 'Edited content. The current copy will be kept.'));
      }
      if (action === 'inspect' || (origin && original !== origin) || record && record.source !== source.key) continue;
      if (action === 'repair') {
        if (!missing || !record || record.current.path !== path) continue;
        const previous = record.previous;
        for (const file of [previous?.path, ...candidates]) {
          if (!file || file === path) continue;
          try {
            const bundle = await storageBundle(file);
            if (bundle.hash !== record.current.hash) continue;
            row.target = file;
            row.internal = file === previous?.path && previous.internal;
            row.bytes = bundle.bytes;
            row.images = bundle.images;
            row.hash = bundle.hash;
            break;
          }
          catch {}
        }
        if (!row.target) throw new Error(tr('找不到摘要匹配的副本。', 'No copy matches the recorded digest.'));
      }
      else if (missing) continue;
      else if (action === 'rollback') {
        if (!record?.previous) throw new Error(tr('无可回退记录。', 'No previous location.'));
        if (record.current.path !== path || record.current.hash !== row.bundle.hash) throw storageConflict();
        const { path: target, hash, internal } = record.previous;
        if ((await storageBundle(target)).hash !== hash) throw storageConflict();
        Object.assign(row, { target, hash, internal });
      }
      else if (action === 'custom' || action === 'internal') {
        row.internal = action === 'internal';
        row.hash = row.bundle.hash;
        if (row.internal) {
          if (md.isStoredFileAttachment()) continue;
          row.target = internalStoragePath(md);
        }
        else {
          if (!storageLocal(folder).isDirectory()) throw storageConflict();
          const stem = Zotero.File.truncateFileName(Zotero.File.getValidFileName(row.name), 70) + ' [' + md.key + ']';
          let dir = PathUtils.join(folder, stem);
          for (let n = 2; await IOUtils.exists(dir); n++) dir = PathUtils.join(folder, stem + ' ' + n);
          row.target = PathUtils.join(dir, md.attachmentFilename);
        }
        if (row.target === path) continue;
        if (await IOUtils.exists(row.target)) {
          if ((await storageBundle(row.target)).hash !== row.hash) throw storageConflict();
        }
        else {
          checkStorageDestination(path, PathUtils.parent(row.target));
          row.copy = true;
        }
      }
      else throw storageConflict();
      row.ready = true;
    }
    catch (error) { row.issues.push(error.message); }
  }
  return rows;
}

async function storageCleanupPlan(stage) {
  const row = { stage, action: 'cleanup', path: stage.path, target: '', name: tr('临时副本', 'Temporary copy'),
    bytes: 0, images: 0, issues: [], ready: false, files: [] };
  try {
    if (!/^\.mineru-stage-[a-f0-9-]{36}$/i.test(PathUtils.filename(stage.path))
        || !storageLocal(stage.path).isDirectory()) throw storageConflict();
    const files = await IOUtils.getChildren(stage.path);
    for (const file of files) {
      const index = /^(\d+)\.part$/.exec(PathUtils.filename(file))?.[1];
      if (!storageLocal(file).isFile() || !stage.hashes[index] || await syncFileHash(file) !== stage.hashes[index]) {
        throw storageConflict();
      }
      row.files.push(file);
      row.bytes += (await IOUtils.stat(file)).size;
    }
    const prefix = stage.path.toLowerCase() + '\\';
    const items = await Zotero.Items.getAll(Zotero.Libraries.userLibraryID, false, true);
    if (items.some(item => item.isFileAttachment() && (item.getFilePath() || '').toLowerCase().startsWith(prefix))) {
      throw new Error(tr('临时文件已被关联。', 'Temporary file is linked.'));
    }
    row.ready = true;
  }
  catch (error) { row.issues.push(error.message); }
  return row;
}

async function copyStorage(row, db) {
  const dir = PathUtils.parent(row.target);
  const folder = storageLocal(dir);
  checkStorageDestination(row.path, dir);
  if (!row.internal && folder.exists()) throw storageConflict();
  if (!folder.exists()) folder.create(Components.interfaces.nsIFile.DIRECTORY_TYPE, 0o700);
  const uuid = Services.uuid.generateUUID().toString().slice(1, -1);
  const stage = { path: PathUtils.join(dir, '.mineru-stage-' + uuid), hashes: row.bundle.files.map(f => f.hash) };
  await IOUtils.makeDirectory(stage.path, { ignoreExisting: false });
  db.staged.push(stage);
  await saveStorage(db);
  const moves = [];
  for (const [index, file] of row.bundle.files.entries()) {
    const to = file.name ? PathUtils.join(dir, ...file.name.split('/')) : row.target;
    if (await IOUtils.exists(to)) throw storageConflict();
    const temp = PathUtils.join(stage.path, index + '.part');
    await IOUtils.copy(file.file, temp, { noOverwrite: true });
    if (await syncFileHash(temp) !== file.hash) throw storageConflict();
    moves.push({ temp, to });
  }
  // Publish Markdown last. No existing object is ever replaced.
  for (const { temp, to } of moves.reverse()) {
    storageLocal(PathUtils.parent(to));
    await IOUtils.makeDirectory(PathUtils.parent(to), { createAncestors: true, ignoreExisting: true });
    await IOUtils.move(temp, to, { noOverwrite: true });
  }
  await IOUtils.remove(stage.path);
  db.staged.pop();
  await saveStorage(db);
}

async function applyStorage(row) {
  if (!row?.ready) throw storageConflict();
  return storageWrite(async () => {
    const db = await storageRecords();
    if (row.action === 'cleanup') {
      const stage = db.staged.find(item => item.path === row.path);
      const current = stage && await storageCleanupPlan(stage);
      if (!current?.ready || current.files.length !== row.files.length) throw storageConflict();
      for (const file of current.files) await IOUtils.remove(file);
      await IOUtils.remove(stage.path);
      db.staged = db.staged.filter(item => item !== stage);
      await saveStorage(db);
      return current.files.length;
    }
    const { md, path, target, internal, source, original, record } = row;
    if (JSON.stringify(record) !== JSON.stringify(db.records[md.key])) throw storageConflict();
    const validate = async () => {
      if (md.deleted || source.deleted || linked(source) !== md || md.getFilePath() !== path
          || await syncFileHash(source.getFilePath()) !== original
          || (row.bundle ? (await storageBundle(path)).hash !== row.bundle.hash : await fileVersion(path))) {
        throw storageConflict();
      }
    };
    await validate();
    if (row.copy) await copyStorage(row, db);
    if ((await storageBundle(target)).hash !== row.hash) throw storageConflict();
    const previous = row.bundle && { path, internal: md.isStoredFileAttachment(), hash: row.bundle.hash };
    const current = { path: target, internal: !!internal, hash: row.hash };
    db.records[md.key] = { original, source: source.key, initial: record?.initial || row.hash, current, previous };
    await saveStorage(db);
    try {
      await attachmentSwitch(md, target, !!internal, path, async () => {
        await validate();
        if ((await storageBundle(target)).hash !== row.hash) throw storageConflict();
      });
    }
    catch (error) {
      db.records[md.key] = record;
      await saveStorage(db);
      throw error;
    }
    return true;
  });
}
