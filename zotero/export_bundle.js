function bundleMarkdown(text, warnings) {
  let external = 0;
  const pattern = /(\x60{3}|~~~)[\s\S]*?\1|\x60[^\x60\n]+\x60|!\[[^\]\n]*\]\(\s*<?(?:https?:|data:|\/\/)[^)\n]*\)|!\[[^\]\n]*\]\[[^\]\n]*\]|!\[\[[^\n]*?\]\]|!\[[^\]\n]*\](?!\()|<img\b[^>]*>/gi;
  const result = text.replace(pattern, token => {
    if (token.startsWith('\x60') || token.startsWith('~~~')) return token;
    if (/^<img\b/i.test(token) && /\bsrc\s*=\s*["'](?:\.\/)?images\//i.test(token)
        && !/\b(?:srcset|style|on\w+)\s*=/i.test(token)) return token;
    external++;
    return tr('[外部或间接图片已省略]','[External or indirect image omitted]');
  });
  if (external) warnings.push(tr('已省略外部或间接图片，原文另存为 original-markdown.txt，数量 ',
    'External or indirect images omitted. Original saved as original-markdown.txt. Count ') + external);
  if (/<(?:script|iframe|embed|object|link|style|svg|video|audio|source|base|meta)\b|<[^>]*\b(?:style|on\w+)\s*=/i.test(result)) {
    throw new Error(tr('检测到未支持的活动 HTML，已停止导出。', 'Unsupported active HTML. Export stopped.'));
  }
  return result;
}

async function bundleLayout(folder) {
  const read = async name => {
    const file = PathUtils.join(folder,name);
    storageLocal(file);
    if (!await IOUtils.exists(file)) return null;
    if (storageLocal(file).fileSize > 128 * 1024**2) throw storageConflict();
    const digest = await syncFileHash(file);
    const data = await IOUtils.readJSON(file).catch(()=>null);
    return {name,file,digest,data};
  };
  const positive = n => Number.isFinite(n) && n > 0;
  if (!await IOUtils.exists(PathUtils.join(folder,'cloud.json'))) {
    const middle = await read('middle_json.json');
    const pages = middle?.data?.extensions?.docvortex_layout?.pages;
    if (Array.isArray(pages) && pages.length && pages.every(p=>positive(p?.width_pt) && positive(p?.height_pt))
        && Array.isArray(middle.data.pages)) return [middle];
  }
  const layout = await read('layout.json'), content = await read('content_list.json');
  const pages = layout?.data?.pdf_info;
  if (Array.isArray(pages) && pages.length && pages.every(p=>Array.isArray(p?.page_size)
      && p.page_size.length===2 && p.page_size.every(positive)) && Array.isArray(content?.data)) return [layout,content];
  return [];
}

async function exportBundle(folder, doc, format) {
  if (!['obsidian','agentero'].includes(format) || doc.problem || !storageLocal(folder).isDirectory()
      || (await IOUtils.getChildren(folder)).length) throw storageConflict();
  checkStorageDestination(doc.path,folder);
  await verifyReview(doc);
  const sourceURL = exportSourceLink(doc);
  const warnings = [], zipMode = format === 'agentero';
  const text = bundleMarkdown(doc.text,warnings);
  const {files,missing} = await historySnapshot(doc,text,null,{});
  const layout = await bundleLayout(PathUtils.parent(doc.path));
  if (!layout.length) warnings.push(tr('缺少兼容的版面数据，无法还原原页坐标。',
    'No compatible layout data. Source page coordinates are unavailable.'));
  for (const name of missing) warnings.push(tr('缺图 ','Missing image ') + name);
  let imageBytes = 0;
  const names = new Set();
  for (const asset of files) {
    const size = storageLocal(asset.file).fileSize;
    if (names.has(asset.name.toLowerCase())) throw storageConflict();
    names.add(asset.name.toLowerCase());
    imageBytes += size;
    if (zipMode && (size > 32 * 1024**2 || imageBytes > 128 * 1024**2)) {
      throw new Error(tr('图片超过 Agentero 的单图或总量限制。', 'Agentero image size limit exceeded.'));
    }
  }
  const main = zipMode ? 'markdown.md' : 'paper.md';
  const assets = [...files,...layout];
  if (text === doc.text) {
    assets.push({name:main,file:doc.path,digest:doc.hash});
    const map = await historyMap(doc);
    if (map && doc.mapped && JSON.parse(map).hash === doc.hash) assets.push({name:'mineru_pages.json',text:map});
  }
  else {
    assets.push({name:main,text},{name:'original-markdown.txt',file:doc.path,digest:doc.hash});
  }
  const source = {title:doc.title,sourceURL,sourceHash:doc.sourceHash,originalHash:doc.hash,
    markdown:main,markdownHash:text===doc.text ? doc.hash : historyHash(text),
    layout:layout.map(a=>a.name), images:files.map(({name,digest})=>({name,digest})), missing};
  assets.push({name:'source.json',text:JSON.stringify(source,null,2)});
  if (!zipMode) assets.push({name:'Zotero.md',text:'[Zotero]('+sourceURL+')\n\n[Markdown](paper.md)\n'});
  const target = PathUtils.join(folder,'agentero.zip');
  const tmp = target+'.'+Services.uuid.generateUUID().toString()+'.tmp';
  const zip = zipMode && Components.classes['@mozilla.org/zipwriter;1'].createInstance(Components.interfaces.nsIZipWriter);
  const encoder = new (Zotero.getMainWindow().TextEncoder)();
  if (zip) zip.open(storageLocal(tmp),0x04|0x08|0x80);
  try {
    try {
      for (const asset of assets) {
        if (asset.file) {
          if (zip && storageLocal(asset.file).fileSize > 128 * 1024**2) throw storageConflict();
          if (await syncFileHash(asset.file) !== asset.digest) throw storageConflict();
        }
        if (zip) {
          const bytes = asset.file ? await IOUtils.read(asset.file) : encoder.encode(asset.text);
          if (asset.file && installerHash(bytes) !== asset.digest) throw storageConflict();
          const stream = Components.classes['@mozilla.org/io/arraybuffer-input-stream;1']
            .createInstance(Components.interfaces.nsIArrayBufferInputStream);
          stream.setData(bytes.buffer,bytes.byteOffset,bytes.byteLength);
          zip.addEntryStream(asset.name,Date.now()*1000,Components.interfaces.nsIZipWriter.COMPRESSION_DEFAULT,stream,false);
        }
        else {
          let out = folder;
          for (const part of asset.name.split('/')) {
            out = PathUtils.join(out,part);
            storageLocal(out);
          }
          await IOUtils.makeDirectory(PathUtils.parent(out),{createAncestors:true,ignoreExisting:true});
          if (asset.file) await IOUtils.copy(asset.file,out,{noOverwrite:true});
          else await IOUtils.writeUTF8(out,asset.text,{mode:'create'});
          if (await syncFileHash(out) !== (asset.digest || historyHash(asset.text))) throw storageConflict();
        }
      }
    }
    finally { if (zip) zip.close(); }
    await verifyReview(doc);
    if (zip) {
      if (storageLocal(tmp).fileSize > 256 * 1024**2) throw storageConflict();
      await IOUtils.move(tmp,target,{noOverwrite:true});
    }
  }
  catch (error) {
    if (zip) await IOUtils.remove(tmp,{ignoreAbsent:true});
    throw error;
  }
  return warnings;
}
