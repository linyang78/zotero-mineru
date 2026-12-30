// Interactive only. Open the real item menu in this disposable window and cancel the
// first folder picker. On a second invocation choose the printed empty 'exports' folder.
async function qaUI(window, root, check) {
  const pane = window.ZoteroPane;
  const out = PathUtils.join(root, 'exports');
  await IOUtils.makeDirectory(out);
  window.resizeTo(1150, 820);
  const parents = [];
  const collection = new Zotero.Collection();
  collection.name = 'MinerU QA';
  await collection.saveTx();
  for (const name of ['Rotor A', 'Sensor B']) {
    const parent = new Zotero.Item('journalArticle');
    parent.setField('title', name);
    parent.setCollections([collection.id]);
    await parent.saveTx();
    parents.push(parent);
    const path = PathUtils.join(root, name + '.pdf');
    await IOUtils.writeUTF8(path, 'Synthetic input ' + name, {mode:'create'});
    const file = await Zotero.Attachments.linkFromFile({file:path, parentItemID:parent.id});
    const md = PathUtils.join(root, name + '.md');
    await IOUtils.writeUTF8(md, '# ' + name, {mode:'create'});
    await Zotero.Attachments.linkFromFile({file:md, contentType:'text/markdown', parentItemID:parent.id,
      title:'MinerU Markdown [' + file.key + '] ' + name + '.pdf'});
  }
  request = async () => { throw new Error('No local requests in native UI test'); };
  const original = chooseExportFolder;
  let canceled = false, submitted = false;
  chooseExportFolder = async w => {
    const value = await original(w);
    if (!value) {
      if (!canceled) check(!(await IOUtils.getChildren(out)).length, 'U02', '系统目录框取消后没有导出');
      canceled = true;
      return null;
    }
    if (!canceled || value.toLowerCase() !== out.toLowerCase()) return null;
    submitted = true;
    return value;
  };
  await pane.collectionsView.selectCollection(collection.id);
  await pane.selectItem(parents[0].id);
  window.document.title = 'MinerU QA • ' + PathUtils.filename(root);
  for (let i = 0; i < 2100; i++) {
    if (parents.every(item => pane.getSelectedItems(true).includes(item.id))) {
      check(true, 'U01', '隔离分类内全选两篇合成论文');
      break;
    }
    await Zotero.Promise.delay(100);
  }
  for (let i = 0; i < 6500; i++) {
    if (submitted && !busy) break;
    await Zotero.Promise.delay(100);
  }
  const dirs = await IOUtils.getChildren(out);
  const text = [];
  for (const dir of dirs) {
    for (const md of await IOUtils.getChildren(dir)) text.push(await IOUtils.readUTF8(md));
  }
  check(canceled && submitted && dirs.length === 2 && text.sort().join('|') === '# Rotor A|# Sensor B',
    'U03', '真实右键菜单和系统目录框导出两份不同的 Markdown，正文无串篇');
}
