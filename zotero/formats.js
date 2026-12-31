// Walk the same sanitized article used in the workspace. No external resources or HTML are loaded.
async function exportBlocks(doc) {
  const window=Zotero.getMainWindow();
  const view=window.document.createElementNS('http://www.w3.org/1999/xhtml','div');
  if (/<table\b/i.test(doc.text)) {
    // Simple MinerU HTML tables only. Never attach untrusted HTML to the document.
    const text=doc.text.replace(/<table\b[^>]*>[\s\S]*?<\/table>/gi,table=>{
      const rows=Array.from(table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi),row=>
        Array.from(row[1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi),cell=>
          cell[1].trim().replace(/\s*\r?\n\s*/g,' ').replaceAll('|','\\|')));
      if(!rows.length || !rows[0].length || rows.some(r=>r.length!==rows[0].length) ||
        /(?:rowspan|colspan)\s*=\s*["']?(?!1(?:["'\s>]))|<(?!\/?(?:t(?:able|body|head|foot|r|h|d))\b)[a-z/]/i.test(table)) {
        throw new Error(tr('复杂表格请使用原始 Markdown 导出。','Use original Markdown for complex tables.'));
      }
      rows.splice(1,0,rows[0].map(()=> '---'));
      return '\n\n'+rows.map(row=>'| '+row.join(' | ')+' |').join('\n')+'\n\n';
    });
    const page={start:0,end:text.length,blocks:[],issues:[],formulas:[]};
    qualityFormulaScan(text.replace(/(\x60{3}|~~~)[\s\S]*?\1|\x60[^\x60\n]+\x60/g,
      code=>code.replace(/[^\r\n]/g,' ')),[page]);
    doc={...doc,text,pages:[page]};
  }
  await renderMarkdown(window,view,doc,{start:0,end:doc.text.length,formulas:doc.pages.flatMap(p=>p.formulas)},null);
  if(view.querySelector('.mineru-missing')) throw new Error(tr('图片缺失或受阻，导出已停止。','Missing or blocked image. Export stopped.'));
  const blocks=[];
  let pixels=0;
  async function picture(img) {
    const width=img.naturalWidth, height=img.naturalHeight;
    pixels+=width*height;
    if(!width || !height || pixels>64000000 || width*height>16000000) {
      throw new Error(tr('图片过大，请导出原始 Markdown。','Image limit exceeded. Export original Markdown instead.'));
    }
    const canvas=window.document.createElementNS(view.namespaceURI,'canvas');
    canvas.width=width;
    canvas.height=height;
    canvas.getContext('2d').drawImage(img,0,0);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    if(!blob) throw storageConflict();
    return {type:'image',alt:img.alt,width,height,mime:'image/png',bytes:new Uint8Array(await blob.arrayBuffer())};
  }
  function runs(node) {
    if(node.nodeType===3) return node.data ? [{type:'text',text:node.data}] : [];
    if(node.mineruEquation) return [node.mineruEquation];
    if(node.localName==='img') return [node];
    return Array.from(node.childNodes).flatMap(runs);
  }
  for(const node of view.querySelector('article').children) {
    if(node.localName==='table') {
      if(node.querySelector('img')) throw new Error(tr('表格内含图片，请导出原始 Markdown。','Table contains images. Export original Markdown.'));
      blocks.push({type:'table',rows:Array.from(node.rows,row=>Array.from(row.cells,runs))});
      continue;
    }
    const list=['ol','ul'].includes(node.localName);
    for(const [i,line] of (list ? [...node.children] : [node]).entries()) {
      const heading=/^h[1-6]$/.test(line.localName);
      const parts=runs(line);
      if(list) parts.unshift({type:'text',text:node.localName==='ol' ? (i+1)+'. ' : '• '});
      let buffer=[];
      const flush=()=>{
        if(buffer.length) blocks.push(heading ? {type:'heading',level:Number(line.localName[1]),runs:buffer}
          : {type:'paragraph',runs:buffer});
        buffer=[];
      };
      for(const part of parts) {
        if(part.localName==='img') { flush(); blocks.push(await picture(part)); }
        else if(part.type==='formula' && part.display) { flush(); blocks.push(part); }
        else buffer.push(part);
      }
      flush();
    }
  }
  return blocks;
}

async function exportFormat(window,md,destination,format) {
  const doc=await reviewDocument([md]);
  if(doc.problem) throw reviewConflict();
  doc.title=md.getField('title').replace(MARKER,'').replace(/\.(pdf|caj)$/i,'');
  doc.sourceURL='zotero://select/library/items/'+doc.source.key;
  const stem=Zotero.File.truncateFileName(Zotero.File.getValidFileName(doc.title),70);
  if(!['docx','latex','tables','agentero','obsidian'].includes(format)) throw storageConflict();
  const base=PathUtils.join(destination,stem+' ['+doc.source.key+'] '+format);
  const staging=storageLocal(PathUtils.join(destination,'.mineru-export-'+Services.uuid.generateUUID()));
  checkStorageDestination(doc.path,staging.path);
  if(!['agentero','obsidian'].includes(format)) doc.blocks=await exportBlocks(doc);
  await verifyReview(doc);
  staging.create(Components.interfaces.nsIFile.DIRECTORY_TYPE,0o700);
  try {
    const warnings = format==='docx' ? await exportDocx(window,staging.path,doc)
      : format==='latex' ? await exportLatex(staging.path,doc)
      : format==='tables' ? await exportTables(staging.path,doc)
      : await exportBundle(staging.path,doc,format);
    await verifyReview(doc);
    let folder=base;
    for(let n=2;await IOUtils.exists(folder);n++) folder=base+' ('+n+')';
    await IOUtils.move(staging.path,folder,{noOverwrite:true});
    return {folder,warnings};
  }
  catch(error) {
    if(staging.parent.path===storageLocal(destination).path && staging.leafName.startsWith('.mineru-export-')
        && staging.exists() && !staging.isSymlink()) {
      await IOUtils.remove(staging.path,{recursive:true}).catch(()=>{});
    }
    throw error;
  }
}

const formatDialogs=new Set();

function showFormatExport(window,items) {
  const files=selection(items,true).filter(md=>md.libraryID===Zotero.Libraries.userLibraryID);
  if(!files.length) return window.alert(tr('请先选择个人文库中已识别的文献。','Select parsed items in your personal library first.'));
  const dialog=window.MozXULElement.parseXULToFragment(`
    <dialog xmlns="http://www.w3.org/1999/xhtml" id="mineru-formats" aria-labelledby="mx-heading">
      <style>
        #mineru-formats {font:menu;color-scheme:light dark;background:Canvas;color:CanvasText;border:1px solid GrayText;
          border-radius:10px;padding:20px;width:min(560px,85vw);max-height:80vh;overflow:auto;}
        #mineru-formats h2 {font-size:18px;margin-top:0;}
        #mineru-formats :is(select,button) {font:inherit;padding:6px;}
        #mineru-formats p {line-height:1.6;}
        #mx-status,#mx-files {max-height:22vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;}
      </style>
      <h2 id="mx-heading" data-en="MinerU · Export documents">MinerU · 多格式导出</h2>
      <div id="mx-files"></div>
      <p data-en="Each result uses a new folder. Bundles can contain original layout text, figures and local source keys. Choose a private destination.">每份结果使用新目录。文档包可能包含原始版面正文、配图和本机来源键，请选用可信目录。</p>
      <label for="mx-format" data-en="Format">格式</label>
      <select id="mx-format">
        <option value="docx">Word (.docx)</option>
        <option value="latex">LaTeX (XeLaTeX)</option>
        <option value="obsidian">Obsidian</option>
        <option value="agentero">Agentero (.zip)</option>
        <option value="tables" data-en="Tables (JSON + CSV)">表格 (JSON + CSV)</option>
      </select>
      <p data-en="Editable Word equations require Office 16. Review any fallback LaTeX and warnings before sharing.">Word 可编辑公式需要本机 Office 16。分享前请检查保留的 LaTeX 原文和导出警告。</p>
      <button id="mx-export" data-en="Choose folder and export…">选择目录并导出…</button>
      <button id="mx-close" data-en="Close">关闭</button>
      <p id="mx-status" role="status"></p>
    </dialog>`).firstElementChild;
  const get=id=>dialog.querySelector('#mx-'+id);
  localize(dialog);
  get('files').textContent=files.map(md=>md.getField('title')).join('\n');
  get('close').onclick=()=>dialog.close();
  get('export').onclick=async()=>{
    get('format').disabled=get('export').disabled=true;
    const messages=[];
    let done=0;
    try {
      const folder=await chooseExportFolder(window,tr('选择导出目录','Choose export folder'));
      if(!folder) return;
      for(const md of files) {
        if(!dialog.open || !menuID) break;
        try {
          const result=await exportFormat(window,md,folder,get('format').value);
          done++;
          messages.push(result.folder,...result.warnings);
        }
        catch(error) { messages.push(md.getField('title')+' · '+error.message); }
        get('status').textContent=tr('已导出 ','Exported ')+done+' / '+files.length+'\n'+messages.join('\n');
      }
    }
    catch(error) {get('status').textContent=error.message;}
    finally {get('format').disabled=get('export').disabled=false;}
  };
  formatDialogs.add(dialog);
  dialog.onclose=()=>{formatDialogs.delete(dialog);dialog.remove();};
  window.document.documentElement.append(dialog);
  dialog.showModal();
  return dialog;
}
