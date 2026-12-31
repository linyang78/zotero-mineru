// Offline fixtures only. No read, login or write goes to a real notebook.
async function qaNotebookNotes(window,root,check) {
  if (PathUtils.profileDir !== PathUtils.join(root,'profile')) throw new Error('Wrong profile');
  const saved = {nlm,notebookImportPath};
  const book = 'aaabbbbb-1111-4111-8111-000000000001', other = 'aaabbbbb-1111-4111-8111-000000000002';
  const account = historyHash('a@example.invalid'), second = historyHash('b@example.invalid');
  const collection = new Zotero.Collection();
  collection.name='Synthetic import';
  await collection.saveTx();
  const alias = collection.libraryID+'_'+collection.key;
  const article = new Zotero.Item('journalArticle');
  article.setField('title','Synthetic note target');
  article.setCollections([collection.id]);
  await article.saveTx();
  const file=PathUtils.join(root,'note-input.pdf');
  await IOUtils.writeUTF8(file,'synthetic');
  const source=await Zotero.Attachments.linkFromFile({file,parentItemID:article.id,contentType:'application/pdf'});
  const standalone=await Zotero.Attachments.linkFromFile({file,collections:[collection.id],contentType:'application/pdf'});
  const note={id:'demo-note',title:'Title <img src="https://example.invalid">',text:'α & β\n<script>unsafe</script>\n$$x^2$$'};
  let email='a@example.invalid', responseBook=book;
  const reject = promise=>promise.then(()=>false,()=>true);
  const queue = async (target,data=note,accountID=account,bookID=book) =>
    (await previewNotebookNotes(target,bookID,accountID,[data]))[0];
  try {
    nlm = async (args,options) => {
      if (args.join(' ')==='login --check') {
        if (!email) throw new NotebookError('expired');
        return 'Profile: '+(options.profile || 'note-test')+'\nAccount: '+email+'\n';
      }
      if (!options.profile) throw new Error('Missing verified profile');
      if (args.join(' ')==='notebook list') return [{id:book,title:'Same'},{id:other,title:'Same'}];
      if (args.join(' ')==='note list '+book) return {notebook_id:responseBook, count:1,
        notes:[{id:note.id,title:note.title,content:note.text,preview:'preview'}]};
      throw new Error('No other CLI operations allowed');
    };
    const options = await verifiedNotebookOptions(account);
    check((await verifiedNotebook(book,options,'Same')).id===book &&
      await reject(verifiedNotebook(other,options,'Renamed')), 'NI01','同名笔记本按 ID 区分，重命名阻止提交');
    const [remote] = await notebookNotes(book,account);
    check(remote.text===note.text && remote.title===note.title, 'NI02','只读取模拟目标的完整正文，不使用截断预览');
    responseBook=other;
    check(await reject(notebookNotes(book,account)), 'NI03','列表返回目标不符时拒绝');
    responseBook=book;
    const initial = await queue(source);
    check(initial.state==='new' && !article.getNotes().length && !await IOUtils.exists(notebookImportPath()),
      'NI04','预览不创建笔记或导回记录');
    const attempts=await Promise.allSettled([importNotebookNote(source,book,account,initial),
      importNotebookNote(source,book,account,initial)]);
    const created=attempts.find(r=>r.status==='fulfilled')?.value;
    check(attempts.filter(r=>r.status==='fulfilled').length===1 && created?.parentID===article.id &&
      article.getNotes().length===1, 'NI05','多次并发确认只在父条目下创建一份笔记');
    const html=created.getNote();
    check(html.includes('α &amp; β') && html.includes('$$x^2$$') && html.includes('&lt;script&gt;') &&
      !/<(?:script|img|a)\b/i.test(html), 'NI06','笔记标题与正文均以纯文本转义，外部图片和脚本不执行');
    check((await queue(article)).state==='unchanged' && (await queue(standalone)).state==='elsewhere' &&
      (await queue(article,note,second)).state==='new' && (await queue(article,note,account,other)).state==='new',
      'NI07','同账号和笔记本跨选择去重，不同账号或目标隔离');
    const changed=await queue(article,{...note,text:'new version'});
    check(changed.state==='changed' && await reject(importNotebookNote(article,book,account,changed)),
      'NI08','远端改变不自动覆盖或直接导回');
    const copy=await importNotebookNote(article,book,account,{...changed,confirmChanged:true});
    check(copy.key!==created.key && article.getNotes().length===2 && created.getNote()===html &&
      (await queue(article)).state==='unchanged','NI09','明确确认后新建副本，旧稿和既有版本去重仍有效');
    const pending=await queue(article,{...note,text:'third version'});
    copy.setNote('<p>Manual revision</p>');
    await copy.saveTx();
    check(await reject(importNotebookNote(article,book,account,{...pending,confirmChanged:true})) &&
      (await queue(article,pending)).state==='conflict' && copy.getNote().includes('Manual revision'),
      'NI10','预览后的本地修改阻止导回，不覆盖用户笔记');
    const answer = {id:'query-'+'c'.repeat(64),title:'Question',text:'Synthetic answer\nReference 1, page 2.'};
    const target = await queue(standalone,answer);
    email='b@example.invalid';
    check(await reject(importNotebookNote(standalone,book,account,target)), 'NI11','保存前切换账号阻止写入');
    email='';
    check(await reject(importNotebookNote(standalone,book,account,target)), 'NI12','登录失效阻止写入');
    email='a@example.invalid';
    const db=await loadNotebookSync();
    await bindNotebook(db,account,alias,other);
    check(await reject(importNotebookNote(standalone,book,account,target)), 'NI13','预览后分类绑定变化必须重新确认');
    const fresh = await queue(standalone,answer);
    check(await reject(importNotebookNote(standalone,book,account,{...fresh,text:'tampered'})) &&
      await reject(importNotebookNote(standalone,other,account,fresh)), 'NI14','复核目标笔记本和确认过的正文');
    const linkedNote=await importNotebookNote(standalone,book,account,fresh);
    check(!linkedNote.parentID && linkedNote.relatedItems.includes(standalone.key) &&
      standalone.relatedItems.includes(linkedNote.key) && linkedNote.getCollections().includes(collection.id) &&
      linkedNote.getNote().includes('page 2.'),'NI15','独立附件使用同分类笔记与双向关联，保留回答出处');
    const receipt=notebookImportPath(), raw=await IOUtils.readUTF8(receipt);
    check(!raw.includes('@') && !raw.includes(note.id) && !raw.includes(answer.text) && !raw.includes('Title') &&
      !raw.includes(book), 'NI16','记录不含账号邮箱、原文、标题、远端笔记及笔记本标识');
    try {
      await IOUtils.writeUTF8(receipt,'{');
      check(await reject(queue(article)) && await IOUtils.readUTF8(receipt)==='{',
        'NI17','损坏记录不覆盖，不误认作首次导入');
    }
    finally {await IOUtils.writeUTF8(receipt,raw)}
    check(await reject(queue({id:1,libraryID:-1})) && await reject(queue(linkedNote)) &&
      await reject(previewNotebookNotes(article,book,account,[note,note])),
      'NI18','非个人文库、笔记目标和重复的远端 ID 拒绝导回');
    const absent = {id:'interruption',title:'Test',text:'No receipt'};
    const previous = await queue(article,absent);
    const count = () => Zotero.DB.valueQueryAsync('SELECT COUNT(*) FROM itemNotes WHERE parentItemID=?',[article.id]);
    const before=await count();
    notebookImportPath=()=>PathUtils.join(root,'blocked.json');
    await IOUtils.makeDirectory(notebookImportPath()+'.tmp');
    check(await reject(importNotebookNote(article,book,account,previous)) && await count()===before,
      'NI19','记录写入失败时真实数据库事务回滚，不遗留新笔记');
    check(article.getNotes().length === before, 'NI20', '写入失败后父条目不缓存未保存的子笔记');
    const related = standalone.relatedItems.join();
    const unsaved = await queue(standalone,absent);
    check(await reject(importNotebookNote(standalone,book,account,unsaved)) &&
      standalone.relatedItems.join()===related, 'NI21','写入失败后独立附件不引用已回滚的笔记');
    notebookImportPath=saved.notebookImportPath;
    await IOUtils.writeJSON(PathUtils.join(root,'import-reopen.json'),
      {book,account,answer,owner:standalone.key,key:linkedNote.key});
  }
  finally {
    nlm=saved.nlm;
    notebookImportPath=saved.notebookImportPath;
  }
}

async function qaNotebookNotesReopen(window,root,check) {
  const {book,account,answer,owner,key} = await IOUtils.readJSON(PathUtils.join(root,'import-reopen.json'));
  const item=await Zotero.Items.getByLibraryAndKeyAsync(Zotero.Libraries.userLibraryID,owner);
  const note=await Zotero.Items.getByLibraryAndKeyAsync(Zotero.Libraries.userLibraryID,key);
  const preview=async()=> (await previewNotebookNotes(item,book,account,[answer]))[0];
  check((await preview()).state==='unchanged' && item.relatedItems.includes(key) &&
    note.relatedItems.includes(owner),'NIR1','重启后按本地记录识别已导回内容并保留关联');
  note.deleted=true;
  await note.saveTx();
  check((await preview()).state==='conflict','NIR2','已删除的本地笔记不会自动重建');
}
