async function qaLibraryStatus(window, root, check) {
  const pane = window.ZoteroPane;
  const old = {account:lastNotebookAccount, get:pane.getSelectedItems, select:pane.selectItems,
    collection:pane.getSelectedCollection, request, nlm};
  const folder = PathUtils.join(root,'status-checks');
  const file = name => PathUtils.join(folder,name);
  const write = async (name,text) => { await IOUtils.writeUTF8(file(name),text);return file(name); };
  const pdf = async (name,contents) => Zotero.Attachments.linkFromFile({
    file:await write(name,contents),contentType:'application/pdf'
  });
  await IOUtils.makeDirectory(folder);
  let calls=0, selected=[];
  const get = id => window.document.getElementById('mf-'+id);
  try {
    nlm = request = async () => {calls++;throw new Error('Unexpected connection');};
    const a=await pdf('alpha.pdf','same'), b=await pdf('beta.pdf','same'), c=await pdf('other.pdf','other');
    const path=await write('paper.md','$$x^2$$');
    await IOUtils.writeJSON(reviewMap(path),{version:1,hash:await syncFileHash(path),starts:[0]});
    const md=await Zotero.Attachments.linkFromFile({file:path,title:'MinerU Markdown ['+a.key+'] alpha.pdf',contentType:'text/markdown'});
    a.addRelatedItem(md);md.addRelatedItem(a);await a.saveTx();await md.saveTx();
    await registerStorage(a,md);
    const parent=new Zotero.Item('journalArticle');
    parent.setField('title','No files');
    await parent.saveTx();
    const items=[a,b,c,md,a,parent];
    lastNotebookAccount=null;
    const rows=await scanLibraryStatus(items);
    check(rows.length===3 && rows.filter(r=>r.duplicate).length===2 && columnStatus(a).state==='parsed'
      && columnStatus(md).flags===0 && columnStatus(b).state==='missing' && columnStatus(c).sync==='unknown',
      'FS01','选中项去重，重复内容标注，未知账号不推断状态');
    check(await scanLibraryStatus(items,()=>false)===null && !calls,'FS02','扫描可取消，不读取服务或远程笔记本');
    const account=lastNotebookAccount='e'.repeat(64);
    const db=await loadNotebookSync();
    const entry={account,book:'aaaaaaaa-1111-4111-8111-000000000001',format:'md',key:a.libraryID+'_'+a.key,
      title:'alpha.md',digest:await syncFileHash(path)};
    await recordNotebookSync(db,entry,'unknown');
    await recordNotebookSync(db,entry,'done','local-qa');
    await scanLibraryStatus([md]);
    check(columnStatus(a).sync==='sent','FS03','按已验证账号和正文摘要匹配本机记录');
    await write('paper.md','$$x^3$$');
    await scanLibraryStatus(items);
    check(columnStatus(a).sync==='changed' && columnStatus(a).flags>0,'FS04','上传后编辑和页界警告可见');
    await IOUtils.move(path,file('away.md'));
    await scanLibraryStatus(items);
    check(columnStatus(a).state==='broken','FS05','失效链接标记');
    await IOUtils.move(file('away.md'),path);
    await write('alpha.pdf','replaced');
    await IOUtils.move(c.getFilePath(),file('moved.pdf'));
    await scanLibraryStatus(items);
    check(columnStatus(a).state==='changed' && !columnStatus(b).duplicate && columnStatus(c).state==='unavailable',
      'FS06','检测原文件变化和离线源文件');
    pane.getSelectedItems=()=>items;
    pane.getSelectedCollection=()=>false;
    pane.selectItems=async ids=>{selected=ids;};
    showLibraryStatus(window);
    get('scope').value='collection';
    get('scan').click();
    for(let i=0; i<200 && get('scan').disabled;i++) await Zotero.Promise.delay(20);
    check(get('note').textContent.includes('0 / 0') && get('select').disabled,
      'FS08','没有选中分类时为空，不扩大到整个文库');
    get('scope').value='selected';
    get('scan').click();
    for(let i=0; i<200 && get('scan').disabled;i++) await Zotero.Promise.delay(20);
    get('state').value='changed';
    get('state').dispatchEvent(new window.Event('change'));
    get('all').click();
    get('select').click();
    await Zotero.Promise.delay(40);
    check(!calls && selected.join()===String(a.id),'FS07','筛选后只定位用户勾选的原件');
  }
  finally {
    libraryStatusDialog?.close();
    lastNotebookAccount=old.account;
    await clearColumnSync();
    pane.getSelectedItems=old.get;
    pane.getSelectedCollection=old.collection;
    pane.selectItems=old.select;
    ({request,nlm}=old);
  }
}
