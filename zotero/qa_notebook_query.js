async function qaNotebookQuery(window, root, check) {
  if (PathUtils.profileDir !== PathUtils.join(root, 'profile')) throw new Error('Wrong test profile');
  const original = { nlm, syncFile, language:setting('language'), pdf:Zotero.PDFWorker.getFullText };
  const book = '12345678-1111-4111-8111-000000000001';
  const other = book.slice(0, -1) + '2';
  const sid = '98765432-1111-4111-8111-000000000002', second = sid.slice(0, -1) + '3';
  const question = 'Which axis?', quote = 'The rotor uses the q axis.';
  const account = syncTitleHash('synthetic@example.invalid');
  const options = { path:'', profile:'qa' };
  const calls = [];
  const rejects = promise => promise.then(() => false, () => true);
  const folder = PathUtils.join(root, 'query-test');
  const path = PathUtils.join(folder, 'paper.md'), pdf = PathUtils.join(folder, 'paper.pdf');
  const first = 'First page\nRepeated motor data.\n\n';
  const text = first + 'Repeated motor data.\n' + quote + '\n';
  await IOUtils.makeDirectory(folder);
  await IOUtils.writeUTF8(path, text);
  await IOUtils.writeUTF8(pdf, 'synthetic PDF');
  await IOUtils.writeJSON(reviewMap(path), { version:1, hash:historyHash(text), starts:[0, first.length] });
  const parent = new Zotero.Item('journalArticle');
  parent.setField('title', 'Query test');
  await parent.saveTx();
  const source = await Zotero.Attachments.linkFromFile({file:pdf, contentType:'application/pdf', parentItemID:parent.id});
  const md = await Zotero.Attachments.linkFromFile({file:path, contentType:'text/markdown', parentItemID:parent.id,
    title:'MinerU Markdown [' + source.key + '] paper.pdf'});
  const originalSources = [{id:sid,title:'paper.md',status:2}, {id:second,title:'paper.pdf',status:2}];
  let sources = originalSources, name = 'Synthetic', email = 'synthetic@example.invalid', response;
  try {
    syncFile = () => PathUtils.join(PathUtils.profileDir, 'qa-query-sync.json');
    const db = await loadNotebookSync();
    for (const [i, format] of ['md','pdf'].entries()) {
      const entry = { account, book, key:source.libraryID + '_' + source.key, format,
        title:sources[i].title, digest:await syncFileHash(i ? pdf : path) };
      await recordNotebookSync(db, entry, 'unknown');
      await recordNotebookSync(db, entry, 'done', sources[i].id);
    }
    nlm = async (args, opts) => {
      if (args[0] === 'login' && args[1] === '--check') return 'Profile: qa\nAccount: ' + email;
      if (args[0] === 'notebook' && args[1] === 'list') return [{id:book,title:name},{id:other,title:name}];
      if (args[0] === 'source' && args[1] === 'list' && args[2] === book) return sources;
      if (args[0] !== 'notebook' || args[1] !== 'query' || args[2] !== book || opts.profile !== 'qa') {
        throw new Error('Unexpected CLI command');
      }
      calls.push(args);
      return response();
    };
    const scope = await notebookScope([parent, md, source], book, account, options);
    const onlyMD = await notebookScope([md], book, account, options);
    check(scope.length === 2 && onlyMD.length === 1 && onlyMD[0].id === sid && onlyMD[0].key === md.key
      && !(await notebookScope([md], other, account, options)).length && !calls.length,
      'NQ01', '按账号、目标和所选附件复核范围，重名笔记本不串用');
    check(await rejects(askNotebook(onlyMD,book,account,question,options,()=>false)) && !calls.some(a=>a[1]==='query'),
      'NQ15','核对期间关闭窗口取消尚未提交的问题');
    const ask = (selected = onlyMD, q = question) => askNotebook(selected, book, account, q, options);
    check(await rejects(ask([])) && await rejects(ask(onlyMD, '--source-ids'))
      && await rejects(ask([...onlyMD,...onlyMD])) && !calls.length, 'NQ02', '空范围、注入选项和重复 ID 不发送');
    const reply = id => ({ answer:'The answer [1].', question, conversation_id:'synthetic', sources_used:[id],
      citations:{'1':id}, references:[{source_id:id,citation_number:1,cited_text:quote,chunk_id:'opaque',page:99}] });
    response = () => reply(sid);
    const answer = await ask();
    check(!answer.missing && answer.citations[0].key === md.key && answer.citations[0].originalKey === source.key
      && answer.citations[0].page === 2 && answer.text.includes(quote), 'NQ03', '唯一引文定位到本机页界，不采用远端自报页码');
    check(calls.length === 1 && calls[0].join('|') === ['notebook','query',book,question,'--source-ids',sid,
      '--new-conversation','--timeout','60'].join('|'), 'NQ04', '新会话只带用户问题和核实后的来源 ID，无文件或路径');
    const mockPDF = async () => ({text:'First page\f' + quote, extractedPages:2, totalPages:2});
    Zotero.PDFWorker.getFullText = mockPDF;
    if (Zotero.PDFWorker.getFullText !== mockPDF) throw new Error('PDF worker mock unavailable');
    response = () => reply(second);
    const pdfAnswer = await ask(scope.filter(row => row.id === second));
    check(pdfAnswer.citations[0].page === 2 && pdfAnswer.citations[0].key === source.key,
      'NQ05', '模拟 Zotero PDF 分页文本，引用定位对应 PDF 附件');
    const unrelated = await ask();
    check(unrelated.missing === 1 && !unrelated.citations[0].key && !unrelated.text.includes(quote),
      'NQ06', '范围外的引用不绑定本地附件，也不引入未选择的引文');
    response = () => ({ ...reply(sid), answer:'[1] [2] [3]', citations:{1:sid, 2:sid}, references:[
      {source_id:sid,citation_number:1,cited_text:'Repeated motor data.'},
      {source_id:second,citation_number:2,cited_text:quote}] });
    const missing = await ask();
    check(missing.missing === 3 && missing.citations.every(c => !c.page) && !missing.citations[1].key,
      'NQ07', '跨页同文、矛盾来源和缺失元数据均不猜页码');
    const count = calls.length;
    email = 'other@example.invalid';
    check(await rejects(ask()) && calls.length === count, 'NQ08', '账号变化后拒绝发送');
    email = 'synthetic@example.invalid';
    name = 'Renamed';
    check(await rejects(ask()) && calls.length === count, 'NQ09', '笔记本改名后必须重新预览');
    name = 'Synthetic';
    sources = [{...originalSources[0],title:'renamed.md'}];
    check(await rejects(ask()) && calls.length === count, 'NQ10', '来源改名后不回退到全部来源');
    sources = originalSources;
    await IOUtils.writeUTF8(path, text.replace('rotor', 'motor'));
    check(await rejects(ask()) && calls.length === count, 'NQ11', '本地内容变化后必须重新同步');
    await IOUtils.writeUTF8(path, text);
    response = () => { sources = []; return reply(sid); };
    check(await rejects(ask()) && calls.length === count + 1, 'NQ12', '提问期间删除来源，结果不冒充已核实记录');
    sources = originalSources;
    response = () => { throw new NotebookError('timeout'); };
    check(await rejects(ask()) && calls.length === count + 2, 'NQ13', '超时不自动再次提问');
    Zotero.Prefs.set('mineruLocal.language', 'en');
    response = () => ({question,answer:'<script>test</script>',sources_used:[],citations:{},references:[]});
    const plain = await ask();
    check(plain.text.includes('Page unverified') && plain.missing === 1 && plain.answer === '<script>test</script>',
      'NQ14', '无引文回答以纯文本返回，英文明确标示页码缺失');
  }
  finally {
    nlm = original.nlm;
    syncFile = original.syncFile;
    Zotero.PDFWorker.getFullText = original.pdf;
    Zotero.Prefs.set('mineruLocal.language', original.language);
  }
}
