async function qaNotebookRead(window,root,check) {
  const saved={nlm,askNotebook,notebookScope,confirm:window.confirm};
  const book={id:'bcd12345-1111-4111-8111-000000000001',title:'Research'};
  const source={id:'sample',title:'Synthetic.md',bookTitle:book.title};
  const raw={id:'note-1',title:'Synthetic <b>Title</b>',content:'A <script>plain</script> note'};
  const parent=new Zotero.Item('journalArticle');
  parent.setField('title','Synthetic target');
  await parent.saveTx();
  let allow=false, calls=0, confirmed='', panel;
  const get=id=>panel.querySelector('#nr-'+id);
  async function click(id) {
    get(id).click();
    for(let i=0;i<500 && panel.getAttribute('aria-busy')==='true';i++) await Zotero.Promise.delay(10);
    if(panel.getAttribute('aria-busy')==='true') throw new Error('Notebook reader timeout');
  }
  try {
    window.confirm = value=>{confirmed=value;return allow;};
    nlm = async args=>{
      if(args[0]==='login') return 'Profile: qa\nAccount: test@example.invalid';
      if(args[0]==='notebook' && args[1]==='list') return [book];
      if(args[0]==='note' && args[1]==='list') return {notebook_id:book.id,count:1,notes:[raw]};
      throw new Error('Unexpected operation');
    };
    notebookScope=async()=>[source];
    askNotebook=async (scope,id,account,question)=>{
      if(scope.length!==1||scope[0]!==source||id!==book.id||!question)throw new Error('Invalid scope');
      calls++;
      return {id:'query-test',title:'Summary',text:'Evidence [1] · missing page'};
    };
    const account=await notebookAccount({});
    panel=showNotebookRead(window,[parent],book,account);
    await click('notes');
    check(get('text').textContent===raw.content && !get('text').querySelector('script') &&
      !parent.getNotes().length && !calls,'NR01','纯文本预览不写入笔记、不提问');
    await click('save');
    check(!parent.getNotes().length && confirmed.includes(parent.key),'NR02','拒绝确认后不导回');
    allow=true;
    raw.content='Changed';
    await click('save');
    check(!parent.getNotes().length && get('status').textContent.includes('变化'),'NR03','远程内容变化阻止写入');
    await click('notes');
    await click('save');
    check(parent.getNotes().length===1 && get('save').disabled,'NR04','用户确认后创建一条，禁止重复导回');
    await click('scope');
    await click('summary');
    allow=false;
    await click('ask');
    check(!calls && confirmed.includes(book.id) && confirmed.includes(source.title) &&
      confirmed.includes(get('question').value),'NR05','提问前指明笔记本、范围和问题，取消后无发送');
    allow=true;
    await click('equations');
    await click('ask');
    check(calls===1 && get('text').textContent.includes('missing page') && parent.getNotes().length===1,
      'NR06','关键公式提问先预览答案与缺页提示');
    await click('save');
    check(parent.getNotes().length===2 && calls===1,'NR07','按确认导回回答，不重复提问');
    book.title='Renamed';
    await click('notes');
    check(get('status').textContent.includes('变化') && get('save').disabled,'NR08','改名后阻止继续读取过期目标');
  }
  finally {
    panel?.close();
    ({nlm,askNotebook,notebookScope}=saved);
    window.confirm=saved.confirm;
  }
}
