let knowledgeDialog;

// Send only the query and excerpts to the authenticated loopback service, in bounded batches.
async function semanticEvidence(pages,query,active=()=>true) {
  const results=[], batch=[];
  async function rank() {
    const {scores}=await taskRequest('/semantic',{query,passages:batch.map(row=>row.snippet)});
    if(!Array.isArray(scores) || scores.length!==batch.length ||
      !scores.every(n=>Number.isFinite(n) && Math.abs(n)<=1)) {
      throw new ServiceError(tr('本机语义检索结果无效。','Invalid local similarity scores.'));
    }
    batch.forEach((hit,i)=>results.push({...hit,score:scores[i]}));
    batch.length=0;
  }
  for(const {key,title,page,text} of pages) {
    for(const match of text.matchAll(/[\s\S]{1,320}/gu)) {
      if(!active()) return [];
      const snippet=match[0].trim();
      if(!snippet) continue;
      batch.push({key,title,page,snippet});
      if(batch.length===64) await rank();
    }
  }
  if(batch.length && active()) await rank();
  return results.sort((a,b)=>b.score-a.score);
}

function showKnowledge(window) {
  if(knowledgeDialog?.open) return knowledgeDialog;
  const scope=knowledgeScope();
  const dialog=knowledgeDialog=window.MozXULElement.parseXULToFragment(`
    <dialog xmlns="http://www.w3.org/1999/xhtml" id="mineru-knowledge" aria-labelledby="mk-heading">
      <style>
        #mineru-knowledge {color-scheme:light dark;--line:color-mix(in srgb,CanvasText 20%,transparent);
          color:CanvasText;background:Canvas;border:1px solid var(--line);border-radius:12px;
          padding:20px;font:menu;font-size:14px;width:min(1040px,92vw);max-height:88vh;overflow:auto;}
        #mineru-knowledge h2 {margin:0;flex:1;font-size:20px;}
        #mineru-knowledge :is(header,footer) {display:flex;gap:8px;flex-wrap:wrap;align-items:center;}
        #mineru-knowledge header {margin-bottom:12px;}
        #mineru-knowledge :is(button,select,input) {font:inherit;padding:6px;border-radius:5px;}
        #mineru-knowledge #mk-query {flex:1;min-width:180px;}
        #mineru-knowledge #mk-search {color:white;background:#185eab;padding-inline:20px;}
        #mineru-knowledge article {border-top:1px solid var(--line);padding:12px 4px;}
        #mineru-knowledge p {line-height:1.6;margin:8px 0;}
        #mk-hint,#mk-status {font-size:13px;}
        #mk-results {overflow:auto;max-height:50vh;user-select:text;overflow-wrap:anywhere;}
        #mk-results :is(td,th) {min-width:175px;max-width:340px;vertical-align:top;padding:8px;border:1px solid var(--line);}
        #mk-results th {background:Canvas;position:sticky;top:0;}
        #mk-results th:first-child {left:0;min-width:110px;}
        #mk-results table {border-collapse:collapse;}
        #mk-results p {white-space:pre-wrap;}
        #mk-results button {font-size:12px;padding:4px 8px;}
        #mk-more {margin-top:10px;}
      </style>
      <header><h2 id="mk-heading" data-en="MinerU · Local research library">MinerU · 本地论文知识库</h2>
        <button id="mk-close" data-en="Close">关闭</button></header>
      <header>
        <button id="mk-add" data-en="Index selected items">收录选中项</button>
        <button id="mk-remove" data-en="Remove selected items">移出选中项</button>
        <button id="mk-rebuild" data-en="Rebuild index">重建索引</button>
        <button id="mk-clear" data-en="Clear index…">清空索引…</button>
      </header>
      <p data-en="Only selected personal library results are indexed. This profile stores readable text and formulas. Removing an entry leaves its source and Markdown untouched.">仅收录所选个人文库中的识别结果。在本机配置目录保存明文与公式。移出或清空不会删除原件与 Markdown。</p>
      <header>
        <select id="mk-mode" aria-label="检索方式" data-en-label="Search mode">
          <option value="text" data-en="Full text">全文检索</option>
          <option value="formula" data-en="Formula">公式检索</option>
          <option value="answer" data-en="Answer with excerpts">原文问答</option>
          <option value="compare" data-en="Compare papers">跨篇比较</option>
          <option value="semantic" data-en="Local semantic search">本地语义检索</option>
        </select>
        <input type="search" id="mk-query" maxlength="1024" aria-label="查询" data-en-label="Query"/>
        <button id="mk-search" data-en="Search">检索</button>
      </header>
      <p id="mk-hint"></p>
      <p id="mk-status" role="status"></p>
      <div id="mk-results"></div>
      <button id="mk-more" hidden="hidden" data-en="More results">更多结果</button>
    </dialog>`).firstElementChild;
  const get=id=>dialog.querySelector('#mk-'+id);
  const make=(name,text='')=>{
    const node=window.document.createElementNS(dialog.namespaceURI,name);
    node.textContent=text;
    return node;
  };
  const active=()=>dialog.open && !!menuID && knowledgeScope()===scope && knowledgeAllowed(Zotero.Libraries.userLibraryID);
  const info=text=>{get('status').textContent=text;};
  const clear=()=>{
    get('results').replaceChildren();
    get('more').hidden=true;
    get('more').onclick=null;
    info('');
  };
  const hint=()=>{
    clear();
    const mode=get('mode').value;
    get('hint').textContent={
      text:tr('检索正文与标题。每页展示最相关的一处原文。','Search titles and text. The best matching excerpt on each page is shown.'),
      formula:tr('输入 LaTeX 片段。符号区分大小写。','Enter a LaTeX fragment. Symbol case matters.'),
      answer:tr('仅摘录匹配的原文。没有直接证据时不会推算数字。','Answers quote matching passages. Missing figures are never inferred.'),
      compare:tr('留空比较全部收录文献，或输入关键词筛选。每项展示首个匹配，空白表示未提取到。定义与单位可能不同。',
        'Leave blank to compare all indexed papers or filter by keywords. First match per field. Blanks mean no extraction. Check definitions and units.'),
      semantic:tr('仅向本机服务发送问题和片段。需要另装 E5 Small 模型。按相似度排序，非事实判断。',
        'Sends the query and excerpts only to the local service. Requires E5 Small. Similarity ranking does not verify facts.')
    }[mode];
    get('search').textContent=mode==='compare'?tr('比较','Compare'):tr('检索','Search');
    get('query').placeholder=mode==='formula'?'T_e':mode==='answer'?
      tr('转矩脉动降低了多少？','How much did torque ripple decrease?'):tr('永磁同步电机转矩脉动抑制','PMSM torque ripple suppression');
  };
  function locate(key,page,snippet) {
    const button=make('button',page ? tr('核对第 '+page+' 页','Check page '+page):tr('页码未知 · 查看全文','Page unknown · Open document'));
    button.onclick=async()=>{
      button.disabled=true;
      try {
        if(!active() || workspaceDialog?.open) throw reviewConflict();
        const source=Zotero.Items.getByLibraryAndKey(Zotero.Libraries.userLibraryID,key);
        const doc=await reviewDocument([source]);
        const area=page && doc.mapped ? doc.pages[page-1]:null;
        const text=area ? doc.text.slice(area.start,area.end):doc.text;
        if(doc.problem || page && !area || !text.includes(snippet) || !active() || source.parentItem?.deleted) throw reviewConflict();
        showWorkspace(window,[source],page || 1);
      }
      catch {info(tr('来源已变化或工作区已打开，请关闭工作区后重新检索。','Source changed or workspace already open. Close it and search again.'));}
      finally {button.disabled=false;}
    };
    return button;
  }
  function comparison(rows) {
    const table=make('table'), head=make('tr');
    head.append(make('th',tr('核对项','Field')));
    for(const paper of rows) head.append(make('th',paper.title+' · '+paper.key));
    table.append(head);
    for(const [index,{label}] of rows[0].fields.entries()) {
      const row=make('tr');
      row.append(make('th',label));
      for(const paper of rows) {
        const {value,snippet,page}=paper.fields[index];
        const cell=make('td');
        if(value) {
          if(value!==snippet) cell.append(make('strong',value));
          cell.append(make('p',snippet),locate(paper.key,page,snippet));
        }
        row.append(cell);
      }
      table.append(row);
    }
    get('results').append(table);
  }
  function results(hits,mode) {
    const step=mode==='compare'?8:25;
    let offset=0;
    const more=()=>{
      const slice=hits.slice(offset,offset+step);
      if(mode==='compare') comparison(slice);
      else for(const hit of slice) {
        const card=make('article');
        const score=mode==='semantic'?' · '+hit.score.toFixed(3):'';
        card.append(make('strong',hit.title+' · '+hit.key+score),make('p',hit.snippet),locate(hit.key,hit.page,hit.snippet));
        get('results').append(card);
      }
      offset+=slice.length;
      get('more').hidden=offset>=hits.length;
    };
    get('more').onclick=more;
    more();
  }
  async function runAction(action) {
    if(dialog.getAttribute('aria-busy')==='true') return;
    if(action==='clear' && !window.confirm(tr('只清空当前账号的本机索引，保留原件和笔记。继续？',
      'Clear the local index for this account? Originals and notes will be kept.'))) return;
    clear();
    const mode=get('mode').value, query=get('query').value.trim();
    if(action==='search' && !query && mode!=='compare') return info(tr('请输入查询。','Enter a query.'));
    const controls=dialog.querySelectorAll('input,select,button:not(#mk-close)');
    dialog.setAttribute('aria-busy','true');
    controls.forEach(n=>{n.disabled=true;});
    try {
      if(scope!==knowledgeScope()) throw reviewConflict();
      const data=await knowledgeIndex(action==='search'?'read':action,window.ZoteroPane.getSelectedItems(),(n,total)=>{
        info(tr('核对来源 ','Checking sources ')+n+' / '+total);
        return active();
      });
      if(!data || !active()) throw reviewConflict();
      let summary=tr('文献 ','Papers ')+data.count+tr(' · 更新 ',' · Updated ')+data.updated+
        tr(' · 移出 ',' · Removed ')+data.removed+tr(' · 跳过 ',' · Skipped ')+data.skipped;
      if(action==='search') {
        let hits;
        if(mode==='compare') {
          const keys=query && new Set(searchEvidence(data.pages,query).map(row=>row.key));
          hits=compareEvidence(keys ? data.pages.filter(row=>keys.has(row.key)):data.pages);
        }
        else if(mode==='semantic') {
          info(tr('正在本机计算相似度…','Ranking excerpts locally…'));
          hits=await semanticEvidence(data.pages,query,active);
          const current=active() && await knowledgeIndex('read',[],active);
          if(!current || current.updated || current.removed || current.count!==data.count) throw reviewConflict();
        }
        else hits=searchEvidence(data.pages,query,mode);
        if(!active()) throw reviewConflict();
        if(hits.length) results(hits,mode);
        summary+=hits.length ? tr(' · 结果 ',' · Results ')+hits.length:tr(' · 未找到可核对的原文',' · No matching evidence');
      }
      info(summary);
    }
    catch(error) {clear();info(error.message || tr('请重新核对文献。','Check the selected documents.'));}
    finally {
      controls.forEach(n=>{n.disabled=false;});
      dialog.setAttribute('aria-busy','false');
    }
  }
  localize(dialog);
  for(const action of ['add','remove','rebuild','clear','search']) get(action).onclick=()=>runAction(action);
  get('mode').onchange=hint;
  get('query').oninput=clear;
  get('query').onkeydown=e=>{if(e.key==='Enter' && !e.isComposing) runAction('search');};
  get('close').onclick=()=>dialog.close();
  dialog.onclose=()=>{dialog.remove();if(knowledgeDialog===dialog) knowledgeDialog=null;};
  window.document.documentElement.append(dialog);
  dialog.showModal();
  hint();
  get('query').focus();
  return dialog;
}
