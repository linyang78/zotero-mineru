function notebookImportConflict() {
  return new NotebookError(tr('账号、目标或笔记已变化，请重新预览。',
    'The account, destination or note changed. Preview again.'));
}

async function verifiedNotebookOptions(account, options = notebookOptions()) {
  if (typeof account !== 'string' || !SYNC_HASH.test(account) || await notebookAccount(options) !== account) {
    throw notebookImportConflict();
  }
  return options;
}

async function verifiedNotebook(bookID, options, expectedTitle) {
  if (typeof bookID !== 'string' || !NOTEBOOK_ID.test(bookID)) throw notebookImportConflict();
  const books = await nlm(['notebook','list'], options);
  const matches = Array.isArray(books) && books.filter(b => b?.id === bookID);
  if (!matches || matches.length !== 1 || typeof matches[0].title !== 'string' ||
      expectedTitle !== undefined && matches[0].title !== expectedTitle) throw notebookImportConflict();
  return matches[0];
}

function checkNotebookNotes(notes) {
  const seen = new Set();
  if (!Array.isArray(notes)) throw notebookImportConflict();
  for (const note of notes) {
    if (typeof note?.id !== 'string' || !SYNC_SOURCE.test(note.id) || seen.has(note.id) ||
        typeof note.title !== 'string' || typeof note.text !== 'string' || !(note.title+note.text).trim() ||
        /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(note.title+note.text)) throw notebookImportConflict();
    seen.add(note.id);
  }
  return notes;
}

async function notebookNotes(bookID, account) {
  if (typeof bookID !== 'string' || !NOTEBOOK_ID.test(bookID)) throw notebookImportConflict();
  const options = await verifiedNotebookOptions(account);
  const result = await nlm(['note','list',bookID],options);
  if (result?.notebook_id !== bookID || !Array.isArray(result.notes) ||
      result.count !== result.notes.length) throw notebookImportConflict();
  return checkNotebookNotes(result.notes.map(n => ({id:n?.id,title:n?.title,text:n?.content})));
}

function notebookImportPath() {
  return PathUtils.join(PathUtils.profileDir,'zotero-mineru-imported-notes.json');
}

async function notebookImportRecords() {
  const path = notebookImportPath();
  if (!await IOUtils.exists(path)) return [];
  const data = await IOUtils.readJSON(storageLocal(path).path).catch(()=>null);
  if (data?.version !== 1 || !Array.isArray(data.records) ||
      data.digest !== historyHash(JSON.stringify(data.records)) ||
      !data.records.every(r => [r?.owner,r?.key].every(k=>/^[A-Z0-9]{8}$/.test(k)) &&
        [r.id,r.digest,r.local].every(value=>typeof value==='string' && SYNC_HASH.test(value)))) {
    throw new NotebookError(tr('导回记录受损，请检查本地笔记。', 'Import records are damaged. Check the local notes.'));
  }
  return data.records;
}

function notebookImportOwner(item) {
  if (!menuID || !item?.id || item.libraryID !== Zotero.Libraries.userLibraryID || item.deleted ||
      !(item.isRegularItem() || item.isFileAttachment())) throw notebookImportConflict();
  const owner = item.parentID ? Zotero.Items.get(item.parentID) : item;
  if (!owner || owner.deleted || owner.libraryID !== item.libraryID || owner.hasChanged() ||
      item.hasChanged() || item.parentID && !owner.isRegularItem()) throw notebookImportConflict();
  return owner;
}

async function notebookImportPlan(item, bookID, account, notes, records) {
  const owner = notebookImportOwner(item);
  if (!syncTargetValid({account,book:bookID,key:owner.key})) throw notebookImportConflict();
  const db = await loadNotebookSync();
  const collections = owner.getCollections().map(id => Zotero.Collections.get(id));
  const scope = collections.map(c => c.libraryID+'_'+c.key).sort().map(k => [k,syncBinding(db,account,k)]);
  const target = [item.key,owner.key,owner.getField('title'),item.attachmentPath,scope];
  const rows = [];
  for (const note of checkNotebookNotes(notes)) {
    const {id,title,text} = note;
    const identity = historyHash(JSON.stringify([account,bookID,id]));
    const digest = historyHash(JSON.stringify([title,text]));
    const prior = records.find(r => r.id === identity && r.digest === digest) ||
      records.findLast(r => r.id === identity);
    let state = 'new';
    if (prior) {
      if (prior.owner !== owner.key) state = 'elsewhere';
      else {
        const local = await Zotero.Items.getByLibraryAndKeyAsync(owner.libraryID,prior.key);
        const valid = local?.isNote() && !local.deleted && !local.hasChanged() &&
          (owner.isRegularItem() ? local.parentID === owner.id :
            !local.parentID && owner.relatedItems.includes(local.key) && local.relatedItems.includes(owner.key));
        if (valid) await local.loadDataType('note');
        state = !valid || historyHash(local.getNote()) !== prior.local ? 'conflict' :
          prior.digest === digest ? 'unchanged' : 'changed';
      }
    }
    const guard = historyHash(JSON.stringify([target,identity,digest,prior,state]));
    rows.push({id,title,text,state,digest,identity,guard});
  }
  return rows;
}

async function previewNotebookNotes(item, bookID, account, notes) {
  return notebookImportPlan(item,bookID,account,notes,await notebookImportRecords());
}

function notebookNoteHTML(title, text) {
  const escape = value => value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
    .replace(/\r\n?|\n/g,'<br/>');
  return (title ? '<p><strong>'+escape(title)+'</strong></p>' : '') + '<p>'+escape(text)+'</p>';
}

function importNotebookNote(item, bookID, account, row) {
  // Serialize with collection bindings. Recheck each receipt inside the transaction.
  const write = syncWrites.then(async () => {
    if (row?.state !== 'new' && !(row?.state === 'changed' && row.confirmChanged === true)) throw notebookImportConflict();
    await verifiedNotebookOptions(account);
    let touched;
    return Zotero.DB.executeTransaction(async () => {
      const records = await notebookImportRecords();
      const [current] = await notebookImportPlan(item,bookID,account,[row],records);
      if (current.guard !== row.guard || current.state !== row.state) throw notebookImportConflict();
      const owner = notebookImportOwner(item);
      const note = new Zotero.Item('note');
      note.libraryID = owner.libraryID;
      note.setNote(notebookNoteHTML(current.title,current.text));
      if (owner.isRegularItem()) note.parentID = owner.id;
      else note.setCollections(owner.getCollections());
      touched = owner;
      await note.save();
      if (!owner.isRegularItem()) {
        if (notebookImportOwner(item) !== owner) throw notebookImportConflict();
        note.addRelatedItem(owner);
        owner.addRelatedItem(note);
        await note.save();
        await owner.save();
      }
      records.push({id:current.identity, digest:current.digest, owner:owner.key,
        key:note.key, local:historyHash(note.getNote())});
      const path = notebookImportPath();
      // A failed receipt write aborts the note. A missing note after a crash is a conflict.
      await IOUtils.writeJSON(path,{version:1,records,digest:historyHash(JSON.stringify(records))},
        {tmpPath:path+'.tmp',flush:true});
      return note;
    }).catch(async error => {
      // Zotero refreshes its in-memory child list before the outer transaction commits.
      if (touched) await touched.reload([touched.isRegularItem() ? 'childItems' : 'relations'],true);
      throw error;
    });
  });
  syncWrites = write.catch(()=>{});
  return write;
}
