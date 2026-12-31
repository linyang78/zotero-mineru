// Only explicitly enrolled personal attachments are eligible. Never enumerate the library.
let knowledgeWrites = Promise.resolve();

function knowledgeScope() {
  const user = Zotero.Users.getCurrentUserID();
  const local = Zotero.Users.getLocalUserKey();
  if (!user && !local) throw reviewConflict();
  return historyHash(JSON.stringify([PathUtils.profileDir,Zotero.DataDirectory.dir,
    Zotero.Libraries.userLibraryID,user || null,local || null]));
}

function knowledgePath(scope) {
  if (!SYNC_HASH.test(scope)) throw reviewConflict();
  return storageLocal(PathUtils.join(PathUtils.profileDir,'zotero-mineru-knowledge-'+scope+'.json')).path;
}

function knowledgeAllowed(libraryID) {
  const library = Zotero.Libraries.get(libraryID);
  return libraryID === Zotero.Libraries.userLibraryID && library?.libraryType === 'user' &&
    library.editable && library.filesEditable && !library.archived;
}

function knowledgeOwner(source, md, libraryID) {
  if (!source || !md || source.deleted || md.deleted || source.libraryID !== libraryID || md.libraryID !== libraryID ||
      !source.isFileAttachment() || !/\.(pdf|caj)$/i.test(source.attachmentFilename) ||
      sourceKey(md) !== source.key || source.parentID !== md.parentID || linked(source) !== md) throw reviewConflict();
  if (!source.parentID) {
    if (!md.relatedItems.includes(source.key)) throw reviewConflict();
    return source;
  }
  const parent = Zotero.Items.get(source.parentID);
  if (!parent || parent.deleted || parent.libraryID !== libraryID || !parent.isRegularItem()) throw reviewConflict();
  return parent;
}

async function knowledgeDocuments(path, scope) {
  if (!await IOUtils.exists(path)) return [];
  const db = await IOUtils.readJSON(path).catch(()=>null);
  if (db?.version !== 1 || db.scope !== scope || !Array.isArray(db.items) ||
      !db.items.every(row=>typeof row?.key === 'string' && /^[A-Z0-9]{8}$/.test(row.key) &&
        Array.isArray(row.pages) && row.pages.length && row.pages.every((p,i)=>
          (p?.page===i+1 || p?.page===null && row.pages.length===1) && typeof p.text==='string' &&
          Array.isArray(p.formulas) && p.formulas.every(tex=>typeof tex==='string'))) ||
      db.digest !== historyHash(JSON.stringify(db.items))) {
    throw new Error(tr('索引记录损坏，请清空此索引后重新添加文献。',
      'Damaged index. Clear this index and add the documents again.'));
  }
  return db.items;
}

async function knowledgeDocument(libraryID, key, before, records, rebuild) {
  const source = await Zotero.Items.getByLibraryAndKeyAsync(libraryID,key);
  if (!source || source.deleted || !source.isFileAttachment()) throw reviewConflict();
  const md = linked(source);
  const owner = knowledgeOwner(source,md,libraryID);
  const title = owner.getField('title') || source.attachmentFilename;
  const path = storageLocal(md.getFilePath()).path;
  const original = storageLocal(source.getFilePath()).path;
  const maps = STORAGE_MAPS.map(name=>storageLocal(PathUtils.join(PathUtils.parent(path), name)).path);
  const versions = () => Promise.all([original,path,...maps].map(fileVersion));
  const initial = await versions();
  const verify = async () => {
    const latest = await versions();
    if (initial.some((version,i)=>version!==latest[i]) || knowledgeOwner(source,md,libraryID)!==owner ||
        (owner.getField('title') || source.attachmentFilename)!==title ||
        source.getFilePath()!==original || md.getFilePath()!==path) throw reviewConflict();
  };
  const sourceHash = await syncFileHash(original);
  const record = records[md.key];
  const expected = record?.original || /(?:advanced|standard)-(?:pdf|caj)-([a-f0-9]{64})\\/i.exec(path)?.[1] || before?.sourceHash;
  if ((record && record.source !== key) || (expected && sourceHash !== expected)) throw reviewConflict();
  const hash = await syncFileHash(path);
  const metadata = [];
  for (const file of maps) {
    metadata.push(await IOUtils.exists(file) ? await syncFileHash(file) : null);
  }
  const signature = historyHash(JSON.stringify([key,md.key,owner.key,title,original,path,sourceHash,hash,metadata]));
  if (!rebuild && before?.signature === signature && before.title === title && before.mdKey === md.key &&
      before.sourceHash === sourceHash && historyHash(before.pages.map(p=>p.text).join('')) === hash) {
    return {row:before,verify};
  }
  const doc = await reviewDocument([md]);
  if (doc.problem || doc.source !== source || doc.sourceHash !== sourceHash || doc.hash !== hash ||
      doc.path !== path || doc.sourcePath !== original || !doc.text.trim()) throw reviewConflict();
  const pages = doc.mapped ? doc.pages.map(p => ({
    page:p.number, text:doc.text.slice(p.start,p.end),
    formulas:p.formulas.filter(formula=>formula.end<=p.end).map(formula=>formula.latex)
  })) : [{page:null,text:doc.text,formulas:doc.pages.flatMap(p=>p.formulas.map(formula=>formula.latex))}];
  return {row:{key,mdKey:md.key,title,sourceHash,signature,pages},verify};
}

async function knowledgeIndex(action = 'read', items = [], progress = () => true) {
  const scope = knowledgeScope(), libraryID = Zotero.Libraries.userLibraryID;
  const run = knowledgeWrites.then(async () => {
    if (!['read','add','remove','rebuild','clear'].includes(action) || !menuID || scope !== knowledgeScope()) throw reviewConflict();
    const path = knowledgePath(scope);
    const result = {pages:[],count:0,updated:0,removed:0,skipped:0};
    if (action === 'clear') {
      result.removed = (await knowledgeDocuments(path,scope).catch(()=>[])).length;
      if (scope !== knowledgeScope()) throw reviewConflict();
      await IOUtils.remove(path,{ignoreAbsent:true});
      return result;
    }
    if (!knowledgeAllowed(libraryID)) return result;
    const previous = new Map((await knowledgeDocuments(path,scope)).map(row=>[row.key,row]));
    const keys = new Set(previous.keys());
    if (action === 'add' || action === 'remove') {
      const chosen = items.filter(item=>item?.libraryID===libraryID && !item.deleted);
      result.skipped += items.length-chosen.length;
      const selected = new Set(selection(chosen,false).map(item=>item.key));
      for (const item of chosen) {
        const key = sourceKey(item);
        if (!key) continue;
        const source = Zotero.Items.getByLibraryAndKey(libraryID,key);
        if (action==='remove' || source && linked(source)===item) selected.add(key);
        else result.skipped++;
      }
      for (const key of selected) {
        if (action==='add') keys.add(key);
        else keys.delete(key);
      }
    }
    const records = keys.size ? (await storageRecords()).records : {};
    const next = [], checks = [];
    let done = 0;
    for (const key of keys) {
      if (!menuID || await progress(done++,keys.size) === false) return null;
      if (scope !== knowledgeScope() || !knowledgeAllowed(libraryID)) throw reviewConflict();
      const before = previous.get(key);
      try {
        const {row,verify} = await knowledgeDocument(libraryID,key,before,records,action==='rebuild');
        if (row !== before) result.updated++;
        next.push(row);
        checks.push(verify);
      }
      catch { result.skipped++; }
    }
    if (!menuID || await progress(done,keys.size) === false) return null;
    // A later file can take time to hash. Check earlier links again before publishing the whole batch.
    for (const verify of checks) await verify();
    if (scope !== knowledgeScope() || !knowledgeAllowed(libraryID)) throw reviewConflict();
    const retained = new Set(next.map(row=>row.key));
    for (const key of previous.keys()) if (!retained.has(key)) result.removed++;
    if (result.updated || result.removed) {
      const tmpPath = storageLocal(path+'.tmp').path;
      await IOUtils.writeJSON(path,{version:1,scope,items:next,digest:historyHash(JSON.stringify(next))},
        {tmpPath,flush:true});
    }
    if (scope !== knowledgeScope() || !knowledgeAllowed(libraryID)) throw reviewConflict();
    for (const {key,title,pages} of next) {
      for (const page of pages) result.pages.push({...page,key,title});
    }
    result.count = next.length;
    return result;
  });
  knowledgeWrites = run.then(()=>{},()=>{});
  return run;
}
