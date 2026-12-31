async function qaFormats(window,root,check) {
  const folder=PathUtils.join(root,'format-input');
  const destination=PathUtils.join(root,'format-output');
  await IOUtils.makeDirectory(PathUtils.join(folder,'images'),{createAncestors:true});
  await IOUtils.makeDirectory(destination);
  const path=PathUtils.join(folder,'paper.md'),file=PathUtils.join(folder,'paper.pdf');
  const text='# 电机 & Motor\n\nA $i_q$ axis [1].\n\n$$\\begin{bmatrix}1&2\\\\3&4\\end{bmatrix}\\tag{1}$$\n\n'+
    '![图一](images/a.png)\n\n图 1 · Rotor\n\n|量|数值|\n|---|---|\n|$T$|1.8 N·m|\n';
  await IOUtils.writeUTF8(path,text);
  await IOUtils.copy(fixture.pdf,file,{noOverwrite:true});
  const pixel=window.atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMwDu0AAAHPARGJD395AAAAAElFTkSuQmCC');
  const picture=PathUtils.join(folder,'images','a.png');
  await IOUtils.write(picture,Uint8Array.from(pixel,c=>c.charCodeAt(0)));
  const pdf=await Zotero.Attachments.linkFromFile({file,contentType:'application/pdf'});
  const md=await Zotero.Attachments.linkFromFile({file:path,contentType:'text/markdown',title:'MinerU Markdown ['+pdf.key+'] paper.pdf'});
  pdf.addRelatedItem(md);md.addRelatedItem(pdf);await pdf.saveTx();await md.saveTx();
  const doc=await reviewDocument([pdf]);
  const blocks=await exportBlocks(doc);
  check(blocks.map(b=>b.type).join()==='heading,paragraph,formula,image,paragraph,table' &&
    blocks[1].runs[1].latex==='i_q' && blocks[2].latex.endsWith('\\tag{1}') &&
    blocks[3].width===1 && blocks[5].rows[1][0][0].latex==='T','XF01','同一合成文档的标题、公式、图注和表格');
  const outputs=[];
  for(const [format,name] of [['latex','paper.tex'],['tables','tables.json'],['obsidian','paper.md'],
      ['agentero','agentero.zip'],['tables','tables.json']]) {
    const result=await exportFormat(window,md,destination,format);
    outputs.push(result.folder);
    check(await fileVersion(PathUtils.join(result.folder,name)),'XF0'+(1+outputs.length),'合成图文实际导出 '+format);
  }
  try {
    const word=await exportFormat(window,md,destination,'docx');
    check(!word.warnings.length && await fileVersion(PathUtils.join(word.folder,'document.docx')),
      'XF11','同一合成文档导出 Word，矩阵、编号和配图无需回退');
  }
  catch(error) {
    if(error.code!=='NO_WORD_MATH') throw error;
  }
  check(new Set(outputs).size===5 && await IOUtils.readUTF8(path)===text,'XF07','同名导出分别创建目录，原稿不变');
  await IOUtils.move(picture,PathUtils.join(folder,'images','away.png'));
  const rejects=p=>p.then(()=>false,()=>true);
  check(await rejects(exportFormat(window,md,destination,'latex')),'XF08','缺图阻止生成残缺的 LaTeX 文档');
  await IOUtils.writeUTF8(path,'![](https://example.invalid/figure.png)');
  check(await rejects(exportFormat(window,md,destination,'docx')),'XF09','远程图片不加载');
  await IOUtils.writeUTF8(path,text);
  await IOUtils.move(PathUtils.join(folder,'images','away.png'),picture);
  const table='<table><tr><th>量</th><th>单位</th></tr><tr><td>$T$</td><td>N·m</td></tr></table>';
  await IOUtils.writeUTF8(path,table);
  const html=await exportBlocks(await reviewDocument([md]));
  check(html[0].type==='table' && html[0].rows[1][0][0].latex==='T' && html[0].rows[1][1][0].text==='N·m',
    'XF12','解析 MinerU 的简单 HTML 数据表及行内公式');
  await IOUtils.writeUTF8(path,text);
  const saved=chooseExportFolder;
  try {
    chooseExportFolder=async()=>destination;
    const panel=showFormatExport(window,[pdf,md]);
    const get=id=>panel.querySelector('#mx-'+id);
    get('format').value='tables';
    get('export').click();
    for(let i=0;i<400 && get('export').disabled;i++) await Zotero.Promise.delay(20);
    check(get('status').textContent.includes('1 / 1'),'XF10','对话框合并选中的同一原件和 Markdown');
    panel.close();
  } finally { chooseExportFolder=saved; }
}
