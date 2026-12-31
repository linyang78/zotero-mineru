async function qaColumns(window,root,check) {
  const manager = Zotero.ItemTreeManager;
  const owner = columnPlugin;
  const columns = () => manager.getCustomColumns('main',{pluginID:owner});
  const read = item => columnKeys.map(k => manager.getCustomCellData(item,k));
  const account = lastNotebookAccount;
  const known = {state:'parsed',flags:2,sync:'sent',duplicate:false};
  const parent = new Zotero.Item('journalArticle');
  parent.setField('title','Columns QA');
  await parent.saveTx();
  const link = async (name,type,title) => {
    const file = PathUtils.join(root,name);
    await IOUtils.writeUTF8(file,'synthetic');
    return Zotero.Attachments.linkFromFile({file,parentItemID:parent.id,contentType:type,title});
  };
  const first = await link('column-A.pdf','application/pdf');
  const second = await link('column-B.pdf','application/pdf');
  const md = await link('column.md','text/markdown','MinerU Markdown ['+first.key+'] column-A.pdf');
  try {
    await registerColumns(owner);
    check(columns().length===3 && columns().every(c=>c.hidden && c.showInColumnPicker &&
      c.enabledTreeIDs.join()==='main') && columns()[2].label==='MinerU 同步记录',
      'COL01', '原生主列表注册三个可选列，默认隐藏且重复注册不增加列');
    check(read(first).join('')==='', 'COL02','未扫描时单元格不触发识别或检查');
    lastNotebookAccount = null;
    updateColumnStatus(first,{...known,md});
    check(read(first).join()==='已识别,2,未知' && read(md).join()===read(first).join(),
      'COL03','源文件与 Markdown 共享状态，未核对账号不推断同步');
    lastNotebookAccount = 'a'.repeat(64);
    updateColumnStatus(first,{...known,md});
    updateColumnStatus(second,{...known,state:'changed',flags:4,duplicate:true});
    await refreshStatusColumns();
    check(read(parent).join()==='原件变化 · 重复,6,有记录' && read(first).join()==='已识别,2,有记录',
      'COL04','个人文库父条目汇总子项，单项保留自身状态');
    check(read({id:first.id,libraryID:-1}).join('')==='' &&
      read({id:first.id,libraryID:first.libraryID,deleted:true}).join('')==='',
      'COL05','排除其他文库和回收站条目');
    const plain = {id:first.id,libraryID:first.libraryID,deleted:false};
    check(read(plain).join()==='已识别,2,有记录', 'COL06','单元格只需条目 ID、文库 ID 和删除标志');
    lastNotebookAccount = 'b'.repeat(64);
    check(read(first)[2]==='未知', 'COL07','切换账号不泄露上一账号的上传记录');
    await clearColumnSync();
    updateColumnStatus(second,{state:'broken',sync:'changed',flags:null});
    check(read(second).join()==='关联失效,,上传后变化' && read(parent)[1]==='',
      'COL08','失效与上传后变动分开显示，未知复核数不显示为零');
    second.deleted = true;
    await second.saveTx();
    check(!columnRows.has(second.id) && !read(parent)[0].includes('失效'),
      'COL09','真实删除通知使源行和父级汇总失效');
    updateColumnStatus(first,{...known,md});
    md.setField('title','Edited');
    await md.saveTx();
    check(!columnStatus(first) && !columnStatus(md), 'COL10','关联附件修改后同步清除源文件缓存');
    updateColumnStatus(first,{state:'unavailable',flags:0,sync:'none'});
    Zotero.Prefs.set('mineruLocal.language','en');
    await Zotero.Promise.delay(100);
    check(columns()[0].label==='MinerU parsing' && read(first).join()==='Unavailable,0,None',
      'COL11','切换语言后刷新标题与现有值');
    const old = [...columnKeys];
    unregisterColumns();
    unregisterColumns();
    updateColumnStatus(first,known);
    check(!columnRows.size && !columnGroups.size && old.every(key=>!manager.isCustomColumn(key)),
      'COL12','插件禁用移除列并丢弃延迟扫描结果');
    await registerColumns(owner);
    check(columns().length===3 && !columnStatus(first), 'COL13','重新启用后使用空白缓存');
  }
  finally {
    lastNotebookAccount = account;
    Zotero.Prefs.set('mineruLocal.language','zh-CN');
    if (!columnPlugin) await registerColumns(owner);
  }
}
