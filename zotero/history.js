// One append-only history per personal attachment key. Moving the Markdown does not move its history.
let historyWrites = Promise.resolve();

function historyWrite(fn) {
  const result = historyWrites.then(fn);
  historyWrites = result.catch(() => {});
  return result;
}

function historyError() {
  return new Error(tr('版本记录或图片校验失败，已保留原文件。',
    'History or image verification failed. The original files were kept.'));
}

function historyHash(text) {
  return installerHash(new (Zotero.getMainWindow().TextEncoder)().encode(text));
}

function historyPath(doc, ...parts) {
  if (doc.md.libraryID !== Zotero.Libraries.userLibraryID || !/^[A-Z0-9]{8}$/.test(doc.md.key)) throw historyError();
  let path = PathUtils.profileDir;
  for (const part of ['zotero-mineru-history', doc.md.key, ...parts]) {
    path = PathUtils.join(path, part);
    storageLocal(path);
  }
  return path;
}

function historyReferences(text) {
  const refs = [];
  // An example inside a code block does not authorize copying a local image.
  const scan = text.replace(/(\x60{3}|~~~)[\s\S]*?\1|\x60[^\x60\n]+\x60/g, code => code.replace(/[^\r\n]/g, ' '));
  const pattern = /!\[[^\]]*\]\(\s*<?([^)>]+)|<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi;
  for (const match of scan.matchAll(pattern)) {
    const target = match[1] || match[2];
    const raw = target.replace(/\s+["'].*$/, '').trim().split(/[?#]/)[0];
    if (/^(?:https?:|data:)/i.test(raw)) continue;
    const name = decodeURIComponent(raw).replace(/^\.\//, '');
    const parts = name.split('/');
    if (parts.shift() !== 'images' || !/\.(?:png|webp|jpe?g|gif|bmp)$/i.test(name)
        || parts.some(p => !p || /[\\:*?"<>|\x00-\x1f]|[. ]$/.test(p)
          || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(p))) throw historyError();
    refs.push({name, raw, at:match.index + match[0].lastIndexOf(target) + target.indexOf(raw)});
  }
  return refs;
}

function historyContent({text, map, files, missing}) {
  return {text, map, files:files.map(({name, digest}) => ({name,digest})), missing};
}

function validVersionEntry(e) {
  return e && typeof e.id === 'string' && /^[a-f0-9]{32}$/.test(e.id) && Number.isSafeInteger(e.time) && e.time > 0
    && [e.hash,e.digest,e.sourceHash].every(h => typeof h === 'string' && SYNC_HASH.test(h))
    && [e.operation,e.provider,e.model,e.tier].every(s => typeof s === 'string' && !/[\x00-\x1f]/.test(s) && s.length <= 128)
    && !!e.operation && [e.images,e.missing].every(n => Number.isSafeInteger(n) && n >= 0)
    && (e.pages === null || Array.isArray(e.pages) && e.pages.length === 2
      && e.pages.every(Number.isSafeInteger) && e.pages[0] >= 1 && e.pages[1] >= e.pages[0]);
}

function validateVersion(item) {
  const {entry, text, map, files, missing} = item;
  if (!validVersionEntry(entry) || typeof text !== 'string' || !text.trim() || text.includes('\0')
      || !(map === null || typeof map === 'string') || !Array.isArray(files) || !Array.isArray(missing)
      || entry.images !== files.length || entry.missing !== missing.length
      || entry.hash !== historyHash(text) || entry.digest !== historyHash(JSON.stringify(historyContent(item)))) throw historyError();
  const names = new Set(historyReferences(text).map(ref => ref.name));
  for (const file of files) {
    if (!names.delete(file.name) || typeof file.digest !== 'string' || !SYNC_HASH.test(file.digest)) throw historyError();
  }
  for (const name of missing) if (!names.delete(name)) throw historyError();
  if (names.size) throw historyError();
  return true;
}

async function versionEntries(doc) {
  const file = historyPath(doc,'index.json');
  if (!await IOUtils.exists(file)) return [];
  const index = await IOUtils.readJSON(file).catch(() => null);
  if (index?.version !== 1 || index.key !== doc.md.key || !Array.isArray(index.entries)
      || !index.entries.every(validVersionEntry) || new Set(index.entries.map(e => e.id)).size !== index.entries.length
      || historyHash(JSON.stringify(index.entries)) !== index.digest) throw historyError();
  return index.entries;
}

async function historySnapshot(doc, text, map, meta) {
  if (doc.problem) throw reviewConflict();
  const files = [], missing = [];
  for (const name of new Set(historyReferences(text).map(ref => ref.name))) {
    let file = PathUtils.parent(doc.path);
    for (const part of name.split('/')) {
      file = PathUtils.join(file, part);
      storageLocal(file);
    }
    if (!await IOUtils.exists(file)) missing.push(name);
    else files.push({name, file, digest:await syncFileHash(file)});
  }
  const digest = historyHash(JSON.stringify(historyContent({text,map,files,missing})));
  const entry = {
    id:Services.uuid.generateUUID().toString().replace(/[{}-]/g,''), time:Date.now(),
    operation:meta.operation || 'baseline', provider:meta.provider || '', model:meta.model || '',
    tier:meta.tier || '', pages:meta.pages ?? null, sourceHash:doc.sourceHash, hash:historyHash(text),
    digest, images:files.length, missing:missing.length
  };
  return {entry, text, map, files, missing};
}

async function historyRead(doc, entry) {
  if (!validVersionEntry(entry)) throw historyError();
  const file = historyPath(doc,'snapshots',entry.digest+'.json');
  const content = await IOUtils.readJSON(file).catch(() => null);
  const item = {...content, entry};
  validateVersion(item);
  for (const asset of item.files) {
    asset.file = historyPath(doc,'blobs',asset.digest);
    if (await syncFileHash(asset.file) !== asset.digest) throw historyError();
  }
  return item;
}

async function readVersion(doc, entry) {
  const saved = (await versionEntries(doc)).find(e => e.id === entry.id);
  if (!saved || saved.digest !== entry.digest) throw historyError();
  return historyRead(doc, saved);
}

async function historySave(doc, previous, items) {
  if (doc.problem || previous.some(entry => entry.sourceHash !== doc.sourceHash)) throw reviewConflict();
  const entries = [...previous];
  for (const item of items) {
    validateVersion(item);
    const {entry,files} = item;
    if (entry.sourceHash !== doc.sourceHash) throw reviewConflict();
    const known = entries.find(e => e.id === entry.id);
    if (known && JSON.stringify(known) !== JSON.stringify(entry)) throw historyError();
    for (const asset of files) {
      storageLocal(asset.file);
      if (await syncFileHash(asset.file) !== asset.digest) throw historyError();
    }
    const file = historyPath(doc,'snapshots',entry.digest+'.json');
    if (known || entries.some(e => e.digest === entry.digest) || await IOUtils.exists(file)) {
      await historyRead(doc,entry);
    }
    else {
      await IOUtils.makeDirectory(historyPath(doc,'blobs'), {createAncestors:true, ignoreExisting:true});
      for (const asset of files) {
        const target = historyPath(doc,'blobs',asset.digest);
        if (!await IOUtils.exists(target)) {
          const pending = target + '.' + entry.id + '.tmp';
          await IOUtils.copy(asset.file,pending,{noOverwrite:true});
          if (await syncFileHash(pending) !== asset.digest) throw historyError();
          await IOUtils.move(pending,target,{noOverwrite:true});
        }
        if (await syncFileHash(target) !== asset.digest) throw historyError();
      }
      await IOUtils.makeDirectory(PathUtils.parent(file),{ignoreExisting:true});
      await IOUtils.writeJSON(file,historyContent(item),{tmpPath:file+'.tmp',flush:true,mode:'create'});
    }
    if (!known) entries.unshift(entry);
  }
  const added = entries.length-previous.length;
  if (!added) return 0;
  entries.sort((a,b)=>b.time-a.time);
  await verifyReview(doc);
  if (JSON.stringify(await versionEntries(doc)) !== JSON.stringify(previous)) throw historyError();
  await writeHistoryIndex(doc,entries);
  return added;
}

async function writeHistoryIndex(doc,entries) {
  const index = historyPath(doc,'index.json');
  const digest = historyHash(JSON.stringify(entries));
  await IOUtils.writeJSON(index,{version:1,key:doc.md.key,digest,entries},
    {tmpPath:index+'.'+Services.uuid.generateUUID().toString()+'.tmp',flush:true});
}

function importVersions(doc, items) {
  return historyWrite(async () => historySave(doc, await versionEntries(doc), [...items].reverse()));
}

async function historyMap(doc) {
  if (doc.map !== null) return doc.map;
  // After undo, doc.pages can still describe the text that was just replaced.
  const current = await inspectMarkdown(doc.path);
  if (!current.mapped) return null;
  if (current.text !== doc.text) throw reviewConflict();
  const boxes = {};
  for (const page of current.pages) {
    for (const formula of page.formulas) if (formula.bbox) boxes[formula.start] = formula.bbox;
  }
  return JSON.stringify({version:1,hash:historyHash(doc.text),starts:current.pages.map(page=>page.start),boxes});
}

function recordVersion(doc, meta = {}) {
  return historyWrite(async () => {
    await verifyReview(doc);
    if (doc.problem || await IOUtils.readUTF8(doc.path) !== doc.text) throw reviewConflict();
    const previous = await versionEntries(doc);
    const items = [];
    if (!previous.length && meta.operation !== 'original') {
      if (meta.operation === 'external') meta = {...meta,operation:'baseline'};
      let old = await reviewUndo(doc);
      if (!old) {
        const moved = (await storageRecords()).records[doc.md.key];
        if (moved?.source === doc.source.key && moved.original === doc.sourceHash &&
            moved.current?.path === doc.path && moved.previous?.path) {
          old = await reviewUndo({...doc,path:moved.previous.path});
        }
      }
      if (old) items.push(await historySnapshot(doc,old.data.text,old.data.map,{operation:'legacy'}));
    }
    const current = await historySnapshot(doc,doc.text,await historyMap(doc),meta);
    const latest = previous[0];
    if (latest?.digest === current.entry.digest && latest.sourceHash === doc.sourceHash &&
        !['restore','undo'].includes(meta.operation)) {
      await historyRead(doc,latest);
      return latest;
    }
    items.push(current);
    await historySave(doc, previous, items);
    return current.entry;
  });
}

async function listVersions(doc) {
  const entries = await versionEntries(doc);
  if (entries.length) return entries;
  await recordVersion(doc);
  return versionEntries(doc);
}

async function versionChanged(doc, entry) {
  if (!entry || entry.sourceHash !== doc.sourceHash) return true;
  await verifyReview(doc);
  return (await historySnapshot(doc,doc.text,await historyMap(doc),{})).entry.digest !== entry.digest;
}

async function prepareVersion(doc, entry) {
  await verifyReview(doc);
  const item = await readVersion(doc,entry);
  if (item.entry.sourceHash !== doc.sourceHash || doc.problem) throw reviewConflict();
  if (item.missing.length) throw new Error(tr('该版本记录了缺失图片，不能完整恢复。', 'This version has missing images and cannot be fully restored.'));
  const replacements = new Map(), files = [];
  const images = PathUtils.join(PathUtils.parent(doc.path),'images');
  storageLocal(images);
  for (const asset of item.files) {
    let name = asset.name.slice('images/'.length);
    if (name.includes('/') || await IOUtils.exists(PathUtils.join(images,name)) &&
        await syncFileHash(storageLocal(PathUtils.join(images,name)).path) !== asset.digest) {
      name = 'version-' + asset.digest + name.slice(name.lastIndexOf('.')).toLowerCase();
      replacements.set(asset.name, 'images/'+name);
    }
    const target = PathUtils.join(images,name);
    storageLocal(target);
    if (await IOUtils.exists(target) && await syncFileHash(target) !== asset.digest) throw historyError();
    files.push({...asset, name});
  }
  let {text, map} = item;
  if (replacements.size) {
    const changes = historyReferences(text).filter(r => replacements.has(r.name));
    const move = offset => changes.reduce((n,r) => n+(r.at < offset ? replacements.get(r.name).length-r.raw.length : 0), offset);
    for (const r of [...changes].reverse()) {
      text = text.slice(0,r.at) + replacements.get(r.name) + text.slice(r.at+r.raw.length);
    }
    if (map !== null) {
      const data = JSON.parse(map);
      if (data.version !== 1 || data.hash !== item.entry.hash || !Array.isArray(data.starts)) throw historyError();
      data.hash = historyHash(text);
      data.starts = data.starts.map(move);
      if (data.boxes) data.boxes = Object.fromEntries(Object.entries(data.boxes).map(([k,v])=>[move(Number(k)),v]));
      map = JSON.stringify(data);
    }
  }
  await verifyReview(doc);
  return {text,map,files};
}
