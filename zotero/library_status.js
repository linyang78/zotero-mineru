let libraryStatusDialog;

async function scanLibraryStatus(items, progress = () => true) {
  const personal = Zotero.Libraries.userLibraryID;
  const chosen = items.filter(item => item.libraryID === personal && !item.deleted);
  const files = new Map(selection(chosen, false).map(source => [source.id, source]));
  for (const item of chosen) {
    if (!sourceKey(item)) continue;
    const source = Zotero.Items.getByLibraryAndKey(personal, sourceKey(item));
    if (source && !source.deleted && linked(source) === item) files.set(source.id, source);
  }
  const {records} = await storageRecords();
  const account = lastNotebookAccount;
  const receipts = new Map(), seen = new Map(), rows = [];
  if (account) {
    for (const entry of (await loadNotebookSync()).records) {
      if (entry.account !== account) continue;
      if (!receipts.has(entry.key)) receipts.set(entry.key, []);
      receipts.get(entry.key).push(entry);
    }
  }
  for (const source of files.values()) {
    if (!menuID || !progress(rows.length, files.size)) return null;
    const md = linked(source);
    const row = {source, md, state:'missing', duplicate:false, flags:null, sync:account ? 'none' : 'unknown'};
    rows.push(row);
    try {
      const path = await source.getFilePathAsync();
      if (!path || !await fileVersion(path)) { row.state = 'unavailable'; continue; }
      storageLocal(path);
      const digest = await syncFileHash(path);
      if (seen.has(digest)) row.duplicate = seen.get(digest).duplicate = true;
      else seen.set(digest,row);
      const markdown = md && await md.getFilePathAsync();
      if (md) {
        const initial = records[md.key]?.original || /(?:advanced|standard)-(?:pdf|caj)-([a-f0-9]{64})\\/i.exec(md.getFilePath() || '')?.[1];
        if (initial && initial !== digest) row.state = 'changed';
        else if (!markdown || !await fileVersion(markdown)) row.state = 'broken';
        else {
          storageLocal(markdown);
          row.state = 'parsed';
          row.flags = (await inspectMarkdown(markdown)).pages.reduce((n,p) => n+p.issues.length, 0);
        }
      }
      const matches = receipts.get(personal + '_' + source.key);
      if (matches) {
        const mdHash = markdown && matches.some(r => r.format === 'md') ? await syncFileHash(markdown) : '';
        const done = matches.filter(r => r.status === 'done');
        if (matches.some(r => r.status === 'unknown')) row.sync = 'unknown';
        else if (done.length) row.sync = done.some(r => r.digest === (r.format === 'md' ? mdHash : digest))
          ? 'sent' : 'changed';
      }
    }
    catch { row.state = md ? 'broken' : 'unavailable'; row.sync = 'unknown'; }
    if (rows.length % 25 === 0) await Zotero.Promise.delay(0);
  }
  if (!progress(rows.length,files.size)) return null;
  for (const row of rows) {
    if (row.source.deleted) continue;
    if (account !== lastNotebookAccount) row.sync = 'unknown';
    const {source, ...data} = row;
    updateColumnStatus(source, data);
  }
  await refreshStatusColumns();
  return rows;
}

function showLibraryStatus(window) {
  if (libraryStatusDialog?.open) return libraryStatusDialog;
  const dialog = libraryStatusDialog = window.MozXULElement.parseXULToFragment(`
    <dialog xmlns="http://www.w3.org/1999/xhtml" id="mineru-filter" aria-labelledby="mf-heading">
      <style>
        #mineru-filter { color-scheme:light dark; color:CanvasText; background:Canvas; font:menu;
          width:min(860px,90vw); max-height:85vh; padding:20px; border:1px solid GrayText; border-radius:12px; }
        #mineru-filter header,#mineru-filter footer {display:flex; align-items:center; gap:10px; flex-wrap:wrap;}
        #mineru-filter h2 {margin:0; font-size:18px; flex:1;}
        #mineru-filter p {line-height:1.55;}
        #mineru-filter :is(button,select) {padding:6px 10px; font:inherit;}
        #mf-rows {max-height:45vh; overflow:auto; margin:12px 0;}
        #mf-rows label {display:flex; align-items:center; padding:9px; gap:8px;}
        #mf-rows label:nth-child(odd) {background:color-mix(in srgb,CanvasText 5%,transparent);}
        #mf-rows span {flex:1; overflow-wrap:anywhere;}
        #mf-note {flex:1;}
        #mf-select {background:#185eab; color:white; border-radius:5px;}
      </style>
      <header>
        <h2 id="mf-heading" data-en="MinerU Status Filter">MinerU 状态筛选</h2>
        <button id="mf-close" data-en="Close">关闭</button>
      </header>
      <p data-en="Scan reads local files only. Duplicates are checked within the scan. Notebook status uses local records for the last verified account in this session. Rerun to refresh the optional columns.">扫描仅在本机读取文件，在本次范围内按内容查重。笔记本状态来自本次会话最后核实账号的本机记录。重新扫描可刷新可选列。</p>
      <header>
        <select id="mf-scope" aria-label="范围" data-en-label="Scope">
          <option value="selected" data-en="Selected items">选中条目</option>
          <option value="collection" data-en="Current collection">当前分类</option>
          <option value="library" data-en="Personal library">个人文库</option>
        </select>
        <button id="mf-scan" data-en="Scan locally">本机扫描</button>
        <select id="mf-state" aria-label="筛选条件" data-en-label="Filter">
          <option value="all" data-en="All files">全部文件</option>
          <option value="missing" data-en="Unparsed">未识别</option>
          <option value="parsed" data-en="Parsed">已识别</option>
          <option value="changed" data-en="Source changed">原件变化</option>
          <option value="broken" data-en="Broken Markdown">关联失效</option>
          <option value="unavailable" data-en="Source unavailable">原件不可用</option>
          <option value="flags" data-en="Needs review">有复核疑点</option>
          <option value="duplicate" data-en="Duplicate content">重复内容</option>
          <option value="sent" data-en="Upload recorded">有上传记录</option>
          <option value="updates" data-en="Changed after upload">上传后有变化</option>
        </select>
        <label><input type="checkbox" id="mf-all"/><span data-en="Select matches">全选匹配项</span></label>
      </header>
      <div id="mf-rows"></div>
      <footer>
        <span id="mf-note" role="status"></span>
        <button id="mf-select" disabled="disabled" data-en="Select in Zotero">在文库中选中</button>
      </footer>
    </dialog>`).firstElementChild;
  const get = id => dialog.querySelector('#mf-'+id);
  let rows=[], choices=[], running=false;
  const note = text => { get('note').textContent = text; };
  function count() {
    const n = choices.filter(c => c.input.checked).length;
    get('all').checked = !!n && n === choices.length;
    get('all').indeterminate = !!n && n < choices.length;
    get('select').disabled = !n;
    note(tr('匹配 ', 'Matches ') + choices.length + ' / ' + rows.length + tr(' · 已选 ', ' · Selected ') + n);
  }
  function draw() {
    get('rows').replaceChildren();
    const filter = get('state').value;
    choices = [];
    for (const row of rows) {
      if (row.source.deleted || !(filter==='all' || row.state===filter || (filter==='flags' && row.flags)
          || (filter==='duplicate' && row.duplicate) || (filter==='sent' && row.sync==='sent')
          || (filter==='updates' && row.sync==='changed'))) continue;
      const elem = tag => window.document.createElementNS(dialog.namespaceURI,tag);
      const label=elem('label'), input=elem('input'), title=elem('span');
      input.type='checkbox';
      input.onchange=count;
      title.textContent=row.source.attachmentFilename + ' · ' + row.source.key;
      const details=[get('state').querySelector('option[value="'+row.state+'"]').textContent];
      if (row.duplicate) details.push(tr('重复','Duplicate'));
      if (row.flags) details.push(tr('疑点 ','Flags ')+row.flags);
      if (row.sync!=='none') details.push({sent:tr('有上传记录','Upload recorded'),
        changed:tr('上传后有变化','Changed after upload'), unknown:tr('同步未核实','Sync unknown')}[row.sync]);
      label.append(input,title,details.join(' · '));
      choices.push({input,source:row.source});
      get('rows').append(label);
    }
    count();
  }
  get('state').onchange=draw;
  get('scope').onchange=()=>{rows=[];draw();};
  get('all').onchange=()=>{for(const c of choices)c.input.checked=get('all').checked;count();};
  get('scan').onclick=async()=>{
    if (running) return;
    running=true;
    rows=[];
    draw();
    const controls=['scope','state','scan','all'].map(get);
    controls.forEach(node=>{node.disabled=true;});
    try {
      const pane=window.ZoteroPane;
      const group=pane.getSelectedCollection();
      const items=get('scope').value==='library' ? await Zotero.Items.getAll(Zotero.Libraries.userLibraryID)
        : get('scope').value==='collection' ? (group && group.getChildItems()) || [] : pane.getSelectedItems();
      rows=await scanLibraryStatus(items,(n,total)=>{
        note(tr('已检查 ', 'Checked ')+n+' / '+total);
        return dialog.open;
      }) || [];
      if (dialog.open) draw();
    }
    catch(e) { note(e.message); }
    finally { running=false;controls.forEach(node=>{node.disabled=false;}); }
  };
  get('select').onclick=async()=>{
    const ids = choices.filter(c=>c.input.checked && !c.source.deleted).map(c=>c.source.id);
    if (!ids.length) return;
    try { await window.ZoteroPane.selectItems(ids); dialog.close(); }
    catch { note(tr('请重新扫描后再选择。','Scan again before selecting.')); }
  };
  dialog.onclose=()=>{dialog.remove();if(libraryStatusDialog===dialog)libraryStatusDialog=null;};
  get('close').onclick=()=>dialog.close();
  localize(dialog);
  window.document.documentElement.append(dialog);
  dialog.showModal();
  return dialog;
}
