async function qaExportBundle(window,root,check) {
  const make = async name => {
    const dir = PathUtils.join(root,name);
    await IOUtils.makeDirectory(dir,{ignoreExisting:false});
    return dir;
  };
  const folder = await make('bundle-input');
  const images = PathUtils.join(folder,'images','图表');
  await IOUtils.makeDirectory(images,{createAncestors:true});
  const path = PathUtils.join(folder,'paper.md'), pdf = PathUtils.join(folder,'input.pdf');
  const text = '# 电机 & torque\r\n\r\n$$T_e=K_t i_q\\tag{1}$$\r\n\r\n![](images/图表/图.png)\r\n';
  const image = PathUtils.join(images,'图.png');
  const png = window.atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMwDu0AAAHPARGJD395AAAAAElFTkSuQmCC');
  await IOUtils.write(image,Uint8Array.from(png,c=>c.charCodeAt(0)));
  await IOUtils.writeUTF8(PathUtils.join(images,'unrelated.png'),'unrelated');
  await IOUtils.writeUTF8(pdf,'synthetic');
  await IOUtils.writeUTF8(path,text);
  await IOUtils.writeJSON(reviewMap(path),{version:1,hash:await syncFileHash(path),starts:[0]});
  const middle=PathUtils.join(folder,'middle_json.json');
  await IOUtils.writeJSON(middle,{extensions:{docvortex_layout:{pages:[{page_idx:0,width_pt:612,height_pt:792}]}},
    pages:[{page_idx:0,blocks:[{type:'equation',content:'T_e=K_t i_q',bbox:[.1,.2,.8,.3]}]}]});
  const parent = new Zotero.Item('journalArticle');
  parent.setField('title','Synthetic Motor');
  await parent.saveTx();
  const source = await Zotero.Attachments.linkFromFile({file:pdf,parentItemID:parent.id});
  const md = await Zotero.Attachments.linkFromFile({file:path,parentItemID:parent.id,contentType:'text/markdown',
    title:'MinerU Markdown ['+source.key+'] input.pdf'});
  const load = async () => ({...await reviewDocument([md]),title:parent.getField('title'),
    sourceURL:'zotero://select/library/items/'+source.key});
  const doc=await load();
  const rejected = promise=>promise.then(()=>false,()=>true);
  const obs = await make('bundle-obsidian');
  const warnings = await exportBundle(obs,doc,'obsidian');
  const link = await IOUtils.readJSON(PathUtils.join(obs,'source.json'));
  check(!warnings.length && await syncFileHash(PathUtils.join(obs,'paper.md'))===doc.hash &&
    await syncFileHash(PathUtils.join(obs,'images','图表','图.png'))===await syncFileHash(image) &&
    !await IOUtils.exists(PathUtils.join(obs,'images','图表','unrelated.png')),
    'EB01','Obsidian 保留原始换行、公式、相对配图，不复制无关图片');
  check(link.sourceURL===doc.sourceURL && link.sourceHash===doc.sourceHash && link.markdownHash===doc.hash &&
    !JSON.stringify(link).includes(root) && (await IOUtils.readUTF8(PathUtils.join(obs,'Zotero.md'))).includes(doc.sourceURL) &&
    (await IOUtils.readJSON(PathUtils.join(obs,'mineru_pages.json'))).hash===doc.hash,
    'EB02','来源可回到 Zotero，本机路径不写入来源清单，保留页界');
  const local=await make('bundle-agentero');
  const readZip=async (dir,verify)=>{
    const zip=Components.classes['@mozilla.org/libjar/zip-reader;1'].createInstance(Components.interfaces.nsIZipReader);
    zip.open(Zotero.File.pathToFile(PathUtils.join(dir,'agentero.zip')));
    try {
      zip.test(null);
      const read=name=>Zotero.File.getContentsAsync(zip.getInputStream(name),'UTF-8');
      await verify(zip,read);
    }
    finally {zip.close()}
  };
  check(!(await exportBundle(local,doc,'agentero')).length,'EB03','Agentero 本地格式打包成功');
  await readZip(local,async(zip,read)=>{
    const asset=PathUtils.join(root,'bundle-image.png');
    zip.extract('images/图表/图.png',Zotero.File.pathToFile(asset));
    const native=JSON.parse(await read('middle_json.json'));
    check(await read('markdown.md')===text && await syncFileHash(asset)===await syncFileHash(image) &&
      native.pages[0].blocks[0].bbox[1]===.2 && native.extensions.docvortex_layout.pages[0].width_pt===612 &&
      JSON.parse(await read('source.json')).sourceURL===doc.sourceURL && !zip.hasEntry('input.pdf') &&
      !zip.hasEntry('images/图表/unrelated.png'), 'EB04','ZIP 回读原文、版面公式框、中文配图和来源，排除原 PDF');
  });
  const existing=await syncFileHash(PathUtils.join(local,'agentero.zip'));
  check(await rejected(exportBundle(local,doc,'agentero')) && await rejected(exportBundle(obs,doc,'obsidian')) &&
    await syncFileHash(PathUtils.join(local,'agentero.zip'))===existing,
    'EB05','已有文件和目录拒绝覆盖');
  await IOUtils.writeJSON(PathUtils.join(folder,'cloud.json'),{pages:1});
  await IOUtils.writeJSON(PathUtils.join(folder,'layout.json'),{pdf_info:[{page_idx:0,page_size:[612,792]}]});
  await IOUtils.writeJSON(PathUtils.join(folder,'content_list.json'),[{page_idx:0,type:'equation',bbox:[100,200,800,300]}]);
  const remote=await make('bundle-remote');
  await exportBundle(remote,doc,'agentero');
  await readZip(remote,async(zip,read)=>{
    check(!zip.hasEntry('middle_json.json') && !zip.hasEntry('cloud.json') &&
      JSON.parse(await read('layout.json')).pdf_info[0].page_size[1]===792 &&
      JSON.parse(await read('content_list.json'))[0].bbox[0]===100,
      'EB06','云端缓存沿用 layout 和 content_list 格式，排除本机设置');
  });
  await IOUtils.writeUTF8(path,'![](images/absent.png)\n![](https://example.invalid/private)\n<img src="//example.invalid/private">');
  const ext=await load();
  const dir=await make('bundle-external');
  const issues=await exportBundle(dir,ext,'obsidian');
  check(issues.length>=2 && !issues.join().includes('example.invalid') &&
    !(await IOUtils.readUTF8(PathUtils.join(dir,'paper.md'))).includes('example.invalid') &&
    await syncFileHash(PathUtils.join(dir,'original-markdown.txt'))===ext.hash,
    'EB07','缺图和外部图片显式报告，活跃文档移除远程图片，保留原文文本');
  const notices=[];
  const sanitized=bundleMarkdown('![[external]] ![indirect] ![keep](images/a.png)',notices);
  check(!sanitized.includes('external') && !sanitized.includes('indirect') && sanitized.includes('images/a.png') && notices.length,
    'EB10','排除知识库嵌入与隐式图片引用，保留本地配图');
  const blocked=await make('bundle-unsafe');
  await IOUtils.writeUTF8(path,'![](images/%2e%2e/private.png)');
  check(await rejected(exportBundle(blocked,await load(),'agentero')) && await rejected(exportBundle(blocked,doc,'obsidian')) &&
    !(await IOUtils.getChildren(blocked)).length, 'EB08','拦截路径越界和预览后源文件变动，拒绝打包');
  await IOUtils.writeUTF8(path,text);
  await IOUtils.writeUTF8(PathUtils.join(folder,'layout.json'),'{');
  check(await rejected(exportBundle(blocked,{...doc,sourceURL:'https://example.invalid'},'obsidian')) &&
    (await exportBundle(blocked,doc,'agentero')).length>0,'EB09','来源限定 Zotero 链接，版面损坏必须警告');
}
