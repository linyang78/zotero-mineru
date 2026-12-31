function showNotebookRead(window,items,{id,title},account) {
  const dialog=window.MozXULElement.parseXULToFragment(`
    <dialog xmlns="http://www.w3.org/1999/xhtml" id="mineru-read" aria-labelledby="nr-title">
      <style>
        #mineru-read {width:min(760px,88vw);max-height:85vh;color-scheme:light dark;color:CanvasText;
          background:Canvas;border:1px solid GrayText;border-radius:10px;padding:20px;font:menu;overflow:auto;}
        #mineru-read :is(button,textarea,select){font:inherit;padding:6px;max-width:100%;}
        #mineru-read header {display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:8px 0;}
        #mineru-read h2 {font-size:18px;margin:0;flex:1;}
        #mineru-read :is(#nr-text,#nr-sources){overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;max-height:24vh;}
        #nr-sources label {display:block;padding:4px;}
        #nr-text {line-height:1.6;user-select:text;padding:8px;}
        #nr-book,#nr-status {overflow-wrap:anywhere;}
        #nr-question {width:100%;box-sizing:border-box;}
        #nr-select,#nr-target,#nr-status {flex:1;min-width:0;}
      </style>
      <header><h2 id="nr-title" data-en="Gemini Notebook · Notes and questions">Gemini Notebook · 笔记与提问</h2>
        <button id="nr-close" data-en="Close">关闭</button></header>
      <div id="nr-book"></div>
      <header><label for="nr-target" data-en="Save notes under">导回目标</label><select id="nr-target"></select></header>
      <header><button id="nr-notes" data-en="Preview notes">预览笔记</button>
        <button id="nr-scope" data-en="Check sources for questions">核对提问来源</button></header>
      <div id="nr-chat" hidden="hidden">
        <p data-en="Only verified, previously uploaded sources from your selection are eligible. Sending a question contacts Google. No new files are uploaded.">仅列出所选文献中已上传且能核实的来源。提问会联系 Google，不上传新文件。</p>
        <div id="nr-sources"></div>
        <textarea id="nr-question" rows="3" maxlength="4000" aria-label="问题" data-en-label="Question"></textarea>
        <header><button id="nr-summary" data-en="Draft summary question">填入摘要问题</button>
          <button id="nr-equations" data-en="Draft equation question">填入关键公式问题</button>
          <button id="nr-ask" data-en="Review and ask…">核对并提问…</button></header>
      </div>
      <header><select id="nr-select" aria-label="笔记与回答" data-en-label="Notes and answers"></select></header>
      <div id="nr-text" tabindex="0"></div>
      <header><span id="nr-status" role="status"></span>
        <button id="nr-save" disabled="disabled" data-en="Import as Zotero note…">导回为 Zotero 笔记…</button></header>
    </dialog>`).firstElementChild;
  localize(dialog);
  const get=name=>dialog.querySelector('#nr-'+name);
  const targets=new Map();
  for (const item of items) {
    if (!item.deleted && item.libraryID===Zotero.Libraries.userLibraryID && (item.isRegularItem() || item.isFileAttachment())) {
      const owner=notebookImportOwner(item);
      targets.set(owner.key,owner);
    }
  }
  const option=(field,label,value)=>{
    const node=window.document.createElementNS(dialog.namespaceURI,'option');
    node.textContent=label;
    node.value=value;
    get(field).append(node);
  };
  if(!targets.size) throw new NotebookError(tr('请先选择个人文库的文献或附件。','Select a personal library item or attachment first.'));
  for(const [key,item] of targets) option('target',item.getField('title')+' · '+key,key);
  const target=()=>targets.get(get('target').value);
  const book=title+' · '+id;
  get('book').textContent=book;
  const info=s=>{get('status').textContent=s;};
  const states={new:tr('未导入','New'),changed:tr('远端有变化，仅另存副本','Changed · new copy only'),
    unchanged:tr('已导入','Already imported'),elsewhere:tr('已导入到其他条目','Imported elsewhere'),
    conflict:tr('本地笔记已更改或丢失，保留现状','Local change or missing note. Import blocked.')};
  let rows=[], sources=[], question=false;
  const current=()=>rows[get('select').selectedIndex];
  function display() {
    const row=current();
    get('text').textContent=row?.text || '';
    get('save').disabled=!['new','changed'].includes(row?.state);
    info(row ? states[row.state] : '');
  }
  function list(data,answer=false) {
    question=answer;
    rows=data;
    get('select').replaceChildren();
    for(const row of rows) option('select',row.title+' · '+states[row.state],row.id);
    display();
  }
  const open=()=>dialog.open && menuID;
  const verify=async()=>verifiedNotebook(id,await verifiedNotebookOptions(account),title);
  function action(name,fn) {
    get(name).onclick=async()=>{
      if(!open() || dialog.getAttribute('aria-busy')==='true') return;
      dialog.setAttribute('aria-busy','true');
      const controls=[...dialog.querySelectorAll('select,input,textarea,button')].filter(n=>n!==get('close') && n!==get('save'));
      controls.forEach(n=>{n.disabled=true;});
      get('save').disabled=true;
      info(tr('正在核对…','Checking…'));
      try { await fn(); }
      catch(error) {
        list([]);
        info(error.message || tr('无法确认结果。','Result unconfirmed.'));
      }
      finally {
        controls.forEach(n=>{n.disabled=false;});
        dialog.setAttribute('aria-busy','false');
      }
    };
  }
  get('target').onchange=()=>list([]);
  get('select').onchange=display;
  action('notes',async()=>{
    get('chat').hidden=true;
    list([]);
    await verify();
    if(!open()) return;
    list(await previewNotebookNotes(target(),id,account,await notebookNotes(id,account)));
    if(!rows.length) info(tr('没有可读取的笔记。','No notes available.'));
  });
  action('scope',async()=>{
    list([]);
    get('chat').hidden=true;
    sources=await notebookScope(items,id,account);
    if(sources.some(row=>row.bookTitle!==title)) throw notebookImportConflict();
    if(!sources.length) return info(tr('没有核实到已上传的所选来源。','No matching verified uploads for this selection.'));
    get('sources').replaceChildren();
    for(const row of sources) {
      const label=window.document.createElementNS(dialog.namespaceURI,'label');
      const box=window.document.createElementNS(dialog.namespaceURI,'input');
      box.type='checkbox';
      box.checked=true;
      label.append(box,row.title+' · '+row.id);
      get('sources').append(label);
    }
    get('chat').hidden=false;
    info('');
  });
  get('summary').onclick=()=>{get('question').value=tr('概述研究方法、工况与结论，逐项引用来源，未报告的内容请标明。',
    'Summarize methods, operating conditions and findings. Cite each claim and flag missing information.');};
  get('equations').onclick=()=>{get('question').value=tr('用 LaTeX 列出关键公式，说明变量、单位和条件，逐项引用来源。不要补写缺失内容。',
    'List key equations in LaTeX, variables, units and conditions. Cite each source and leave unreported details blank.');};
  action('ask',async()=>{
    const selected=sources.filter((_,i)=>get('sources').children[i].firstChild.checked);
    const prompt=get('question').value.trim();
    if(!prompt || !selected.length) return info(tr('请勾选来源并填写问题。','Select sources and enter a question.'));
    const scope=selected.map(r=>r.title+' · '+r.id).join('\n');
    if(!window.confirm(tr('向 Google 发送以下问题？','Send this question to Google?')+'\n\n'+book+'\n'+scope+'\n\n'+prompt)) return display();
    list([]);
    const answer=await askNotebook(selected,id,account,prompt,notebookOptions(),open);
    if(open()) list(await previewNotebookNotes(target(),id,account,[answer]),true);
  });
  action('save',async()=>{
    const row=current(), owner=target();
    if(!row || !['new','changed'].includes(row.state)) return;
    const warning=tr('新建笔记并保留已有内容。Zotero 可能同步此笔记。确认导回？',
      'Create a new note and keep existing content? Zotero may sync this note.');
    if(!window.confirm([warning,book,row.title,states[row.state],owner.getField('title')+' · '+owner.key].join('\n'))) return display();
    await verify();
    if(!open()) return;
    if(!question) {
      const fresh=(await notebookNotes(id,account)).find(n=>n.id===row.id);
      if(fresh?.title!==row.title || fresh.text!==row.text) throw notebookImportConflict();
    }
    if(!open()) return;
    await importNotebookNote(owner,id,account,{...row,confirmChanged:row.state==='changed'});
    row.state='unchanged';
    get('select').selectedOptions[0].textContent=row.title+' · '+states.unchanged;
    display();
  });
  get('close').onclick=()=>dialog.close();
  dialog.onclose=()=>dialog.remove();
  window.document.documentElement.append(dialog);
  dialog.showModal();
  return dialog;
}
