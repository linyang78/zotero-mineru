// Synthetic data only. Read the completed package back without launching Word.
async function qaDocx(window, root, check) {
  const folder = PathUtils.join(root, 'docx');
  await IOUtils.makeDirectory(folder, {ignoreExisting:false});
  const text = value => ({type:'text',text:value});
  const equation = (latex,display=false) => ({type:'formula',latex,display});
  const png = window.atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMwDu0AAAHPARGJD395AAAAAElFTkSuQmCC');
  const image = {type:'image', name:'合成.png', mime:'image/png', width:1, height:1, alt:'Figure <A>',
    bytes:Uint8Array.from(png,c=>c.charCodeAt(0))};
  const doc = {title:'合成 Motor & <loss>',sourceURL:'zotero://select/library/items/SAMPLE01',blocks:[
    {type:'heading',level:2,runs:[text('电机测量')]},
    {type:'paragraph',runs:[text('电流 = '),equation('\\sqrt{\\frac{x_{\\alpha}}{y^2}}+\\omega'),text('  A') ]},
    equation('A=\\begin{bmatrix}1 & 2\\\\\\frac{3}{5} & 4\\end{bmatrix}\\tag{7}',true),
    {type:'table',rows:[[[text('转矩')],[text('Power')]],[[equation('T_e')],[text('36 W')]]]},
    image, {type:'paragraph',runs:[text('图 1. Synthetic figure.')]},
    equation('\\unknownCommand{a & b}',true)
  ]};
  const output = PathUtils.join(folder,'document.docx');
  const refused = async task => { try { await task(); return false; } catch { return true; } };
  const converter = docxMathConverter;
  try {
    docxMathConverter = async () => { throw new Error('Unavailable'); };
    check(await refused(() => exportDocx(window,folder,doc)) && !await IOUtils.exists(output),
      'WD01','无 Office 数学转换器时不产生残缺文件');
  }
  finally { docxMathConverter = converter; }
  check(await refused(() => exportDocx(window,folder,{...doc,blocks:[{...image,bytes:null}]})) && !await IOUtils.exists(output),
    'WD02','缺图中止，不留下半成品');
  check(await refused(() => exportDocx(window,folder,{...doc,sourceURL:'https://example.invalid',blocks:[image]})),
    'WD03','仅允许 Zotero 本机来源链接');
  let warnings;
  try { warnings = await exportDocx(window,folder,doc); }
  catch (error) {
    if (error.code !== 'NO_WORD_MATH') throw error;
    check(!await IOUtils.exists(output), 'WD04','此机无 Office 转换器，跳过公式回读');
    return;
  }
  const zip = Components.classes['@mozilla.org/libjar/zip-reader;1'].createInstance(Components.interfaces.nsIZipReader);
  zip.open(Zotero.File.pathToFile(output));
  try {
    zip.test(null);
    const xml = async name => new window.DOMParser().parseFromString(
      await Zotero.File.getContentsAsync(zip.getInputStream(name),'UTF-8'), 'application/xml');
    const main = await xml('word/document.xml');
    const count = name => main.getElementsByTagNameNS('*',name).length;
    const body = main.documentElement.textContent;
    check(count('oMath') === 3 && count('m') === 1 && count('mr') === 2 && count('d') === 1 &&
      body.includes('(7)') && count('f') === 2 && !count('scrLvl') && count('rad') && count('sSub') && count('sSup'),
      'WD05','原生 OMML 矩阵、编号、分式、根号和上下标');
    check(body.includes(doc.title) && body.includes('电机测量') && body.includes('36 W') &&
      count('tbl') === 1 && count('tc') === 4 && count('drawing') === 1 && body.includes('图 1.'),
      'WD06','中英文标题、表格、配图及图注');
    check(warnings.length === 1 && body.includes('\\unknownCommand{a & b}'),
      'WD07','不支持的公式保留完整源码并单列警告');
    const rels = await xml('word/_rels/document.xml.rels');
    const links = [...rels.documentElement.children];
    const media = links.find(link => link.getAttribute('Type').endsWith('/image'));
    check(links.filter(link => link.getAttribute('TargetMode') === 'External').length === 1 &&
      links.some(link => link.getAttribute('Target') === doc.sourceURL) && zip.hasEntry('word/'+media.getAttribute('Target')),
      'WD08','来源链接与嵌入图片关系完整');
  }
  finally { zip.close(); }
  const hash = await syncFileHash(output);
  check(await refused(() => exportDocx(window,folder,doc)) && await syncFileHash(output) === hash &&
    (await IOUtils.getChildren(folder)).length === 1, 'WD09','同名导出拒绝覆盖，已生成文件不变');
}
