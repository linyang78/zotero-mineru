async function qaKnowledgeIndex(window, root, check) {
  if (PathUtils.profileDir !== PathUtils.join(root,'profile') || Zotero.DataDirectory.dir !== PathUtils.join(root,'data')) {
    throw new Error('Isolated profile required');
  }
  const saved = {nlm,request,knowledgeScope,knowledgeAllowed,reviewDocument};
  const rejects = promise => promise.then(()=>false,()=>true);
  let calls=0, reviews=0;
  async function make(name,parts,standalone=false) {
    const dir = PathUtils.join(root,'knowledge-'+name);
    await IOUtils.makeDirectory(dir);
    const pdf = PathUtils.join(dir,'paper.pdf'), path=PathUtils.join(dir,'paper.md');
    await IOUtils.writeUTF8(pdf,'Synthetic '+name);
    await IOUtils.writeUTF8(path,parts.join(''));
    if (parts.length===2) await IOUtils.writeJSON(reviewMap(path),{
      version:1,hash:await syncFileHash(path),starts:[0,parts[0].length]
    });
    let parent;
    if (!standalone) {
      parent = new Zotero.Item('journalArticle');
      parent.setField('title','Torque study');
      await parent.saveTx();
    }
    const source = await Zotero.Attachments.linkFromFile({file:pdf,parentItemID:parent?.id,contentType:'application/pdf'});
    const md = await Zotero.Attachments.linkFromFile({file:path,parentItemID:parent?.id,contentType:'text/markdown',
      title:'MinerU Markdown ['+source.key+'] paper.pdf'});
    if (standalone) {
      source.addRelatedItem(md);
      md.addRelatedItem(source);
      await source.saveTx();
      await md.saveTx();
    }
    await registerStorage(source,md);
    return {source,md,parent,pdf,path};
  }
  try {
    request=nlm=async()=>{calls++;throw new Error('Offline only')};
    reviewDocument=async items=>{reviews++;return saved.reviewDocument(items)};
    const first='8极48槽永磁同步电机采用六次谐波电流注入。\n\n';
    const second='转矩脉动降低了 31.25%。\n$$T_e=K_t i_q$$';
    const a=await make('a',[first,second]), b=await make('b',['PMSM torque ripple. $$y=x^2$$'],true);
    const c=await make('c',['Unselected result']);
    const file=knowledgePath(knowledgeScope());
    check(!(await knowledgeIndex()).pages.length && !await IOUtils.exists(file),'KI01','未明确加入前不枚举或写入个人文库');
    const state=await knowledgeIndex('add',[a.parent,a.md,a.source,b.md]);
    check(state.count===2 && state.updated===2 && state.pages.length===3 && !state.pages.some(p=>p.key===c.source.key),
      'KI02','父项、原件和 Markdown 去重，未选资料不收录');
    const hit=state.pages.find(p=>p.page===2);
    check(hit?.key===a.source.key && hit.text===second && hit.title==='Torque study' &&
      hit.formulas.join()==='T_e=K_t i_q' && state.pages.find(p=>p.key===b.source.key)?.page===null,
      'KI03','可信页界给出原件键、页码、公式与原文，旧缓存不编造页码');
    const savedCount=reviews;
    check((await knowledgeIndex()).updated===0 && reviews===savedCount && !(await IOUtils.readUTF8(file)).includes('knowledge-a'),
      'KI04','未变更资料只验摘要，索引不持久化本机文件路径');
    const previous=await syncFileHash(file);
    check(await knowledgeIndex('add',[c.source],n=>n<1)===null && await syncFileHash(file)===previous,
      'KI05','取消时保留整个先前索引');
    try {
      check(await rejects(knowledgeIndex('read',[],async (done,total)=>{
        if (done===total) { a.parent.deleted=true; await a.parent.saveTx(); }
        return true;
      })) && await syncFileHash(file)===previous,'KI19','读取期间父项被移入回收站时不发布过期结果');
    }
    finally { a.parent.deleted=false; await a.parent.saveTx(); }
    const group=new Zotero.Group({groupID:64530897,name:'Knowledge fixture',description:'test',
      version:1,editable:true,filesEditable:true});
    await group.saveTx();
    const foreign=await Zotero.Attachments.importFromFile({file:c.pdf,libraryID:group.libraryID,contentType:'application/pdf'});
    const isolated=await knowledgeIndex('add',[foreign]);
    check(isolated.count===2 && isolated.skipped===1,'KI06','隔离的真实群组条目不会进入个人索引');
    knowledgeScope=()=>historyHash('simulated-other-account');
    check(!(await knowledgeIndex()).count && await syncFileHash(file)===previous,
      'KI07','模拟切换账号，不能读取另一个账号的本地内容');
    knowledgeScope=saved.knowledgeScope;
    knowledgeAllowed=()=>false;
    check(!(await knowledgeIndex()).pages.length,'KI08','模拟撤销文库权限后不返回任何原文');
    knowledgeAllowed=saved.knowledgeAllowed;
    const updated='转矩脉动降低了 32.75%。\n$$T_e=K_t i_q$$';
    await IOUtils.writeUTF8(a.path,first+updated);
    const editor=await knowledgeIndex();
    check(editor.updated===1 && !editor.pages.some(p=>p.text.includes('31.25%')) &&
      editor.pages.find(p=>p.key===a.source.key)?.page===null,'KI09','等长外部编辑移除旧命中，过期页界不再可信');
    await IOUtils.writeJSON(reviewMap(a.path),{version:1,hash:await syncFileHash(a.path),starts:[0,first.length]});
    const remapped=await knowledgeIndex();
    check(remapped.updated===1 && remapped.pages.some(p=>p.page===2&&p.text===updated),'KI10','只改页界也会更新定位');
    const moved=PathUtils.join(root,'moved-paper.md');
    await IOUtils.copy(b.path,moved,{noOverwrite:true});
    await attachmentSwitch(b.md,moved,false,b.path);
    check((await knowledgeIndex()).updated===1,'KI11','迁移后键不变，重验新链接');
    check((await knowledgeIndex('rebuild')).updated===2 && (await knowledgeIndex()).count===2,
      'KI12','重建仅处理已收录文档');
    await IOUtils.writeUTF8(a.pdf,'Synthetic z');
    const changed=await knowledgeIndex();
    check(changed.removed===1 && !changed.pages.some(p=>p.key===a.source.key),'KI13','原文件替换后排除旧识别结果');
    await IOUtils.move(moved,PathUtils.join(root,'offline-paper.md'));
    check((await knowledgeIndex()).count===0,'KI14','断开的 Markdown 不保留可搜索正文');
    await knowledgeIndex('add',[c.source]);
    c.parent.deleted=true;
    await c.parent.saveTx();
    check((await knowledgeIndex()).removed===1 && !(await knowledgeIndex('add',[c.source])).count,
      'KI15','父项在回收站时不可通过子附件重新收录');
    c.parent.deleted=false;
    await c.parent.saveTx();
    await IOUtils.writeUTF8(a.pdf,'Synthetic a');
    await Promise.all([knowledgeIndex('add',[a.source]),knowledgeIndex('add',[c.source])]);
    const after=await knowledgeIndex('remove',[c.md]);
    check(after.count===1 && after.removed===1 && after.pages.every(p=>p.key===a.source.key),
      'KI16','并发添加串行提交，只移除选中的 Markdown 对应原件');
    const index=await IOUtils.readUTF8(file);
    await IOUtils.writeUTF8(file,'{');
    check(await rejects(knowledgeIndex()) && await IOUtils.readUTF8(file)==='{','KI17','损坏索引不猜测修复或展示旧正文');
    await IOUtils.writeUTF8(file,index);
    check((await knowledgeIndex('clear')).removed===1 && !await IOUtils.exists(file) &&
      await IOUtils.readUTF8(a.path)===first+updated && !calls,'KI18','清空仅删除当前索引，原稿保留，全程不调用服务或 CLI');
    if (fixture.knowledgeRestart) {
      await knowledgeIndex('add',[a.source]);
      await IOUtils.writeJSON(PathUtils.join(root,'knowledge-reopen.json'),{key:a.source.key});
    }
  }
  finally {({nlm,request,knowledgeScope,knowledgeAllowed,reviewDocument}=saved)}
}

async function qaKnowledgeReopen(window,root,check) {
  const {key}=await IOUtils.readJSON(PathUtils.join(root,'knowledge-reopen.json'));
  const read=await knowledgeIndex();
  check(read.updated===0 && read.pages.some(p=>p.key===key&&p.page===2&&p.text.includes('32.75%')),
    'KIR1','重开同一配置仍有准确出处，未变更文献不重建');
  const source=await Zotero.Items.getByLibraryAndKeyAsync(Zotero.Libraries.userLibraryID,key);
  const md=linked(source);
  await IOUtils.writeUTF8(md.getFilePath(),'Changed after restart');
  const changed=await knowledgeIndex();
  check(changed.updated===1 && changed.pages.length===1 && changed.pages[0].text==='Changed after restart',
    'KIR2','重启后外部改稿可增量更新');
  md.deleted=true;
  await md.saveTx();
  const removed=await knowledgeIndex();
  check(removed.removed===1 && !removed.pages.length,'KIR3','删除附件后已无可检索内容');
  await knowledgeIndex('clear');
}
