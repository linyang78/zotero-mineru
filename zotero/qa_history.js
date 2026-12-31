async function qaHistory(window, root, check) {
  const base = PathUtils.join(root,'version-fixture');
  const images = PathUtils.join(base,'images');
  await IOUtils.makeDirectory(images,{createAncestors:true});
  const original = PathUtils.join(base,'source.pdf'), path = PathUtils.join(base,'history.md');
  const image = PathUtils.join(images,'图.png');
  await IOUtils.writeUTF8(original,'synthetic input');
  await IOUtils.writeUTF8(image,'image one');
  await IOUtils.writeUTF8(PathUtils.join(images,'unrelated.png'),'private non-reference');
  const first = 'Page 1\r\n![](images/图.png "images/图.png")\r\n\x60![](images/unrelated.png)\x60\r\n\r\n';
  const text = first+'$$y=x$$\n';
  const map = JSON.stringify({version:1,hash:historyHash(text),starts:[0,first.length],boxes:{[first.length]:[.1,.2,.4,.3]}});
  await IOUtils.writeUTF8(path,text);
  await IOUtils.writeUTF8(reviewMap(path),map);
  const parent = new Zotero.Item('journalArticle');
  parent.setField('title','Version history');
  await parent.saveTx();
  const source = await Zotero.Attachments.linkFromFile({file:original,parentItemID:parent.id});
  const md = await Zotero.Attachments.linkFromFile({file:path,parentItemID:parent.id,contentType:'text/markdown',
    title:'MinerU Markdown ['+source.key+'] source.pdf'});
  const reopen = () => reviewDocument([md]);
  const rejected = promise => promise.then(()=>false,()=>true);
  const doc = await reopen();
  const undo = reviewUndoFile(md)+'.pending';
  await IOUtils.writeJSON(undo,{path,sourceHash:doc.sourceHash,savedHash:doc.hash,text:'Earlier text',map:null});
  check(!(await versionEntries(doc)).length && !await IOUtils.exists(historyPath(doc,'index.json')),
    'VH01','只读预览不创建历史');
  await recordVersion(doc,{operation:'external'});
  const [baseline,legacy] = await listVersions(doc);
  check(baseline.operation==='baseline' && legacy.operation==='legacy' &&
    (await readVersion(doc,legacy)).text==='Earlier text' && await IOUtils.exists(undo),
    'VH02','首次读取保留旧撤销与当前基线，不虚构初稿');
  const saved = await readVersion(doc,baseline);
  check(saved.text===text && saved.map===map && saved.files.length===1 &&
    saved.files[0].name==='images/图.png' && await IOUtils.readUTF8(saved.files[0].file)==='image one',
    'VH03','逐字保留换行、页界及引用配图，不备份无关图片');
  const duplicate = await Promise.all([recordVersion(doc),recordVersion(doc)]);
  check(duplicate.every(e=>e.id===baseline.id) && (await listVersions(doc)).length===2,
    'VH04','相同内容并发记录不会产生重复条目');
  await IOUtils.writeUTF8(image,'image two');
  check(await versionChanged(doc,baseline), 'VH05','正文相同时仍可检测图片变动');
  const next = await recordVersion(doc,{operation:'external'});
  const candidate = await prepareVersion(doc,baseline);
  const restoredMap = JSON.parse(candidate.map);
  const newStart = candidate.text.indexOf('$$y=x$$');
  check(next.digest!==baseline.digest && candidate.files[0].name.startsWith('version-') &&
    candidate.text.includes('![](images/'+candidate.files[0].name+' "images/图.png")') && restoredMap.starts[1]===newStart &&
    restoredMap.boxes[newStart]?.[0]===.1 && restoredMap.hash===historyHash(candidate.text) &&
    await IOUtils.readUTF8(image)==='image two', 'VH06','同名图片变动时只生成新文件名并调整页界和公式坐标');
  await IOUtils.writeUTF8(image,'image one');
  const restored = await recordVersion(doc,{operation:'restore'});
  check(restored.id!==baseline.id && restored.digest===baseline.digest &&
    (await IOUtils.getChildren(historyPath(doc,'snapshots'))).length===3,
    'VH07','恢复保留新事件并复用相同的快照');
  const index = historyPath(doc,'index.json');
  const before = await IOUtils.readUTF8(index);
  await IOUtils.writeUTF8(path,'external change');
  check(await rejected(recordVersion(doc,{operation:'manual'})) && await IOUtils.readUTF8(index)===before,
    'VH08','磁盘正文与预览不符时不追加历史');
  await IOUtils.writeUTF8(path,'![](images/%2E%2E/outside.png)');
  check(await rejected(recordVersion(await reopen())) && await IOUtils.readUTF8(index)===before,
    'VH09','拒绝编码的越界图片路径');
  await IOUtils.writeUTF8(path,'![](images/missing.png)');
  const missingDoc = await reopen();
  const missing = await recordVersion(missingDoc,{operation:'external'});
  check(missing.missing===1 && await rejected(prepareVersion(missingDoc,missing)),
    'VH10','缺图版本保留可读文字但不承诺完整恢复');
  await IOUtils.writeUTF8(path,text);
  const movedDir = PathUtils.join(base,'new');
  await IOUtils.makeDirectory(movedDir);
  const moved = PathUtils.join(movedDir,'history.md');
  await IOUtils.copy(path,moved,{noOverwrite:true});
  await IOUtils.copy(images,PathUtils.join(movedDir,'images'),{recursive:true,noOverwrite:true});
  await attachmentSwitch(md,moved,false,path);
  const movedDoc = await reopen();
  check((await listVersions(movedDoc)).length===5 && (await readVersion(movedDoc,baseline)).text===text,
    'VH11','迁移后仍按附件键找到原版本');
  await IOUtils.writeUTF8(saved.files[0].file,'altered blob');
  check(await rejected(readVersion(movedDoc,baseline)) && await rejected(prepareVersion(movedDoc,baseline)),
    'VH12','已记录图片损坏时禁止恢复');
  await IOUtils.writeUTF8(saved.files[0].file,'image one');
  check(await importVersions(movedDoc,[saved])===0 &&
    await rejected(importVersions(movedDoc,[{...saved,entry:{...saved.entry,operation:'modified'}}])),
    'VH13','重复导入按事件去重，冲突不能覆盖原历史');
  const healthy = await IOUtils.readUTF8(index);
  try {
    await IOUtils.writeUTF8(index,'{');
    check(await rejected(listVersions(movedDoc)) && await rejected(recordVersion(movedDoc))
      && await IOUtils.readUTF8(index)==='{','VH14','损坏的索引保留原样，不猜测重建');
  }
  finally { await IOUtils.writeUTF8(index,healthy); }
  const persist = writeHistoryIndex;
  try {
    writeHistoryIndex = async () => { throw new Error('Simulated index write failure'); };
    check(await rejected(recordVersion(movedDoc,{operation:'external'})) && await IOUtils.readUTF8(index)===healthy,
      'VH15','快照完成后索引写入失败，上一份可用历史仍完整');
  }
  finally { writeHistoryIndex = persist; }
  const retry = await recordVersion(movedDoc,{operation:'external'});
  const undoEntry = await recordVersion(movedDoc,{operation:'undo'});
  check(retry.digest===undoEntry.digest && retry.id!==undoEntry.id && undoEntry.operation==='undo' &&
    (await readVersion(movedDoc,retry)).text===text, 'VH16','写入失败后重试能复用完整快照，撤销单独留痕');
  check(await rejected(recordVersion({...movedDoc,problem:'source changed'})) &&
    await rejected(prepareVersion({...movedDoc,problem:'source changed'},baseline)),
    'VH17','原件发生变化时禁止新增记录或恢复旧版本');
  const invalid = {...saved,files:[...saved.files,{...saved.files[0],name:'images/unrelated.png'}]};
  invalid.entry = {...saved.entry,images:2,digest:historyHash(JSON.stringify(historyContent(invalid)))};
  check(await rejected(Promise.resolve().then(()=>validateVersion(invalid))), 'VH18','重算摘要也不能引入未被正文引用的文件');
}
