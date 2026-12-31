async function qaKnowledge(window,root,check) {
  const prefix='电机试验报告\n\n';
  const result='8极48槽永磁同步电机采用六次谐波电流注入法。转矩脉动降低了 31.25%。\n\n$$T_e = K_t i_q$$';
  const folder=PathUtils.join(root,'local-library');
  await IOUtils.makeDirectory(folder);
  const pdf=PathUtils.join(folder,'evidence.pdf'), path=PathUtils.join(folder,'paper.md');
  await IOUtils.copy(fixture.pdf,pdf,{noOverwrite:true});
  await IOUtils.writeUTF8(path,prefix+result);
  await IOUtils.writeJSON(reviewMap(path),{version:1,hash:await syncFileHash(path),starts:[0,prefix.length]});
  const source=await Zotero.Attachments.linkFromFile({file:pdf,contentType:'application/pdf'});
  const md=await Zotero.Attachments.linkFromFile({file:path,contentType:'text/markdown',
    title:'MinerU Markdown ['+source.key+'] evidence.pdf'});
  source.addRelatedItem(md);md.addRelatedItem(source);
  await source.saveTx();await md.saveTx();
  const pane=window.ZoteroPane;
  const saved={taskRequest,confirm:window.confirm,selected:pane.getSelectedItems};
  let calls=0, allow=true, panel;
  const get=id=>panel.querySelector('#mk-'+id);
  async function click(id) {
    get(id).click();
    for(let i=0;i<500 && panel.getAttribute('aria-busy')==='true';i++) await Zotero.Promise.delay(15);
    if(panel.getAttribute('aria-busy')==='true') throw new Error('Local library test timed out');
  }
  const search=async(mode,query)=>{
    get('mode').value=mode;
    get('query').value=query;
    await click('search');
    return get('results').textContent;
  };
  try {
    taskRequest=async(route,body)=>{
      if(route!=='/semantic' || Object.keys(body).sort().join()!=='passages,query') throw new Error('Unexpected route');
      calls++;
      return {scores:body.passages.map(s=>s.includes('31.25%') ? 0.91 : 0.51)};
    };
    pane.getSelectedItems=()=>[source];
    window.confirm=()=>allow;
    panel=showKnowledge(window);
    await click('add');
    const text=await search('text','转矩脉动');
    check(text.includes(source.key) && text.includes('31.25%') && !calls,'KUI01','工具窗口从明确选择的附件建立索引并离线检索');
    get('results').querySelector('button').click();
    for(let i=0;i<500 && workspaceDialog?.getAttribute('aria-busy')!=='false';i++) await Zotero.Promise.delay(25);
    check(workspaceDialog?.querySelector('#mw-page').value==='2' &&
      workspaceDialog.querySelector('#mw-markdown').textContent.includes('31.25%'),'KUI02','真实对照工作区定位到原附件第二页');
    workspaceDialog?.close();
    panel.close();
    await Zotero.Promise.delay(50);
    panel=showKnowledge(window);
    check((await search('formula','i_q')).includes('T_e = K_t i_q'),'KUI03','按公式片段核对 LaTeX');
    check((await search('answer','永磁同步电机的转矩脉动降低了多少？')).includes('31.25%') &&
      !(await search('answer','unknown-wattage')).includes('31.25%'),'KUI04','原文回答，无匹配清空旧结果');
    check((await search('compare','')).includes('31.25%') && !calls,'KUI05','比较栏显示凭据，缺失值不补写');
    check((await search('semantic','torque ripple')).includes('31.25%') && calls===1,
      'KUI06','仅主动语义检索向本机提交候选片段');
    const validScores=taskRequest;
    taskRequest=async(...args)=>{
      const response=await validScores(...args);
      await IOUtils.writeUTF8(path,'Changed while scoring');
      return response;
    };
    check(!(await search('semantic','torque ripple')).includes('31.25%'),'KUI12','排分期间修改的旧证据不再显示');
    await IOUtils.writeUTF8(path,prefix+result);
    taskRequest=async()=>({scores:[NaN]});
    await search('semantic','torque ripple');
    check(!get('results').textContent.includes('31.25%') && get('status').textContent,'KUI07','异常分数不复用旧答案');
    allow=false;
    await click('clear');
    check((await knowledgeIndex()).count===1,'KUI08','取消清空保留索引');
    allow=true;
    await click('remove');
    check(!(await search('text','转矩脉动')).includes(source.key) && await IOUtils.readUTF8(path)===prefix+result,
      'KUI09','移出后不可查，原件和手稿保留');
    await click('add');
    await click('clear');
    check(!await IOUtils.exists(knowledgePath(knowledgeScope())),'KUI10','确认清空只删除当前账号索引');
    taskRequest=validScores;
    const scores=await semanticEvidence([{key:'TEST0001',page:1,title:'A',text:'a'.repeat(30000)}],'text');
    check(scores.length>64,'KUI11','长文档跨批次检索');
  }
  finally {
    panel?.close();
    workspaceDialog?.close();
    taskRequest=saved.taskRequest;
    window.confirm=saved.confirm;
    pane.getSelectedItems=saved.selected;
  }
}
