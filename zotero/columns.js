// Only explicit scans populate this session's item IDs. Cell rendering never loads files or related items.
const columnRows = new Map(), columnGroups = new Map(), columnDirty = new Set();
let columnPlugin, columnObserver, columnLanguageObserver, columnKeys = [];
let columnHasSync = false;

function columnStatus(item) {
  if (!columnPlugin || item?.libraryID !== Zotero.Libraries.userLibraryID || item.deleted) return null;
  return columnRows.get(item.id) || null;
}

function aggregateColumn(parent) {
  const ids = columnGroups.get(parent);
  columnDirty.add(parent);
  if (!ids.size) {
    columnGroups.delete(parent);
    columnRows.delete(parent);
    return;
  }
  const order = ['parsed','missing','unavailable','broken','changed'];
  const summary = {state:'parsed', flags:0, sync:null, duplicate:false, account:lastNotebookAccount};
  for (const id of ids) {
    const row = columnRows.get(id);
    if (order.indexOf(row.state) > order.indexOf(summary.state)) summary.state = row.state;
    summary.flags = summary.flags === null || row.flags === null ? null : summary.flags + row.flags;
    summary.duplicate ||= row.duplicate;
    const sync = row.account === lastNotebookAccount ? row.sync : 'unknown';
    summary.sync = !summary.sync || summary.sync === sync ? sync : 'unknown';
  }
  columnRows.set(parent,summary);
}

function clearColumnStatus(itemOrID) {
  const id = typeof itemOrID === 'object' ? itemOrID.id : Number(itemOrID);
  if (columnGroups.has(id)) {
    for (const child of [...columnGroups.get(id)]) clearColumnStatus(child);
    return;
  }
  const row = columnRows.get(id);
  if (!row) return;
  for (const key of [row.sourceID, row.mdID]) {
    if (key && columnRows.delete(key)) columnDirty.add(key);
  }
  if (row.parent && columnGroups.get(row.parent)?.delete(row.sourceID)) aggregateColumn(row.parent);
}

function updateColumnStatus(source, {state,flags,sync,duplicate,md}) {
  if (!columnPlugin || source.libraryID !== Zotero.Libraries.userLibraryID || !source.id) return;
  clearColumnStatus(source);
  if (source.deleted) return;
  const mdID = md?.libraryID === source.libraryID && !md.deleted ? md.id : null;
  const row = {state, flags:Number.isSafeInteger(flags) && flags >= 0 ? flags : null,
    sync:lastNotebookAccount ? sync : 'unknown', account:lastNotebookAccount, duplicate:!!duplicate,
    sourceID:source.id, parent:source.parentID, mdID};
  columnHasSync ||= row.sync !== 'unknown';
  for (const id of [source.id,mdID]) {
    if (!id) continue;
    columnRows.set(id,row);
    columnDirty.add(id);
  }
  if (row.parent) {
    if (!columnGroups.has(row.parent)) columnGroups.set(row.parent, new Set());
    columnGroups.get(row.parent).add(source.id);
    aggregateColumn(row.parent);
  }
}

function clearColumnSync() {
  if (!columnHasSync) return;
  columnHasSync = false;
  for (const [id,row] of columnRows) {
    row.sync = 'unknown';
    row.account = null;
    columnDirty.add(id);
  }
  return refreshStatusColumns();
}

function refreshStatusColumns() {
  if (!columnPlugin || !columnDirty.size) return;
  const ids = [...columnDirty];
  columnDirty.clear();
  return Zotero.Notifier.trigger('refresh','item',ids).catch(() => Zotero.debug('MinerU column refresh skipped'));
}

function removeStatusColumns() {
  for (const key of columnKeys) Zotero.ItemTreeManager.unregisterColumn(key);
  columnKeys = [];
}

function installStatusColumns() {
  removeStatusColumns();
  const states = {parsed:tr('已识别','Parsed'), missing:tr('未识别','Unparsed'), changed:tr('原件变化','Source changed'),
    broken:tr('关联失效','Broken link'), unavailable:tr('原件不可用','Unavailable')};
  const notebook = {sent:tr('有记录','Recorded'), changed:tr('上传后变化','Changed'), none:tr('无记录','None'),
    unknown:tr('未知','Unknown')};
  const duplicate = tr(' · 重复',' · Duplicate');
  for (const [dataKey,label,render] of [
    ['parsing',tr('MinerU 识别','MinerU parsing'), row=>(states[row.state] || '') + (row.duplicate ? duplicate : '')],
    ['flags',tr('MinerU 复核','MinerU flags'), row=>row.flags === null ? '' : String(row.flags)],
    ['sync',tr('MinerU 同步记录','MinerU sync record'),
      row=>lastNotebookAccount && row.account === lastNotebookAccount ? notebook[row.sync] || notebook.unknown : notebook.unknown]
  ]) {
    const key = Zotero.ItemTreeManager.registerColumn({
      dataKey, label, pluginID:columnPlugin, enabledTreeIDs:['main'], hidden:true,
      showInColumnPicker:true, zoteroPersist:['width','hidden','sortDirection'],
      dataProvider(item) {
        const row = columnStatus(item);
        return row ? render(row) : '';
      }
    });
    if (!key) {
      removeStatusColumns();
      return;
    }
    columnKeys.push(key);
  }
}

function registerColumns(id) {
  if (columnPlugin === id) return;
  if (columnPlugin) unregisterColumns();
  columnPlugin = id;
  installStatusColumns();
  columnLanguageObserver = Zotero.Prefs.registerObserver('mineruLocal.language',installStatusColumns);
  columnObserver = Zotero.Notifier.registerObserver({
    notify(event,type,ids) {
      if (!['modify','trash','delete','remove'].includes(event)) return;
      for (const id of ids) {
        clearColumnStatus(id);
        if (event === 'delete') columnDirty.delete(Number(id));
      }
      if (columnDirty.size) Zotero.Promise.delay(0).then(refreshStatusColumns);
    }
  }, ['item'], 'mineru-columns');
}

function unregisterColumns() {
  if (!columnPlugin) return;
  columnPlugin = null;
  Zotero.Notifier.unregisterObserver(columnObserver);
  Zotero.Prefs.unregisterObserver(columnLanguageObserver);
  removeStatusColumns();
  columnRows.clear();
  columnGroups.clear();
  columnDirty.clear();
  columnHasSync = false;
}
