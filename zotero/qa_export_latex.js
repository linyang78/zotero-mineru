async function qaExportLatex(window, root, check) {
  if (PathUtils.profileDir !== PathUtils.join(root,'profile')) throw new Error('Wrong test profile');
  const folder = PathUtils.join(root,'latex'), tables = PathUtils.join(root,'tables');
  await IOUtils.makeDirectory(folder);
  await IOUtils.makeDirectory(tables);
  const text = value => ({type:'text',text:value});
  const formula = (latex, display=false) => ({type:'formula',latex,display});
  const matrix = 'A=\\begin{bmatrix}1 & 2\\\\3 & 4\\end{bmatrix}\\tag{7}';
  const png = window.atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMwDu0AAAHPARGJD395AAAAAElFTkSuQmCC');
  const image = {type:'image', name:'../unsafe.png', alt:'图 1. Rotor & stator', width:1,height:1,mime:'image/png',
    bytes:Uint8Array.from(png,c=>c.charCodeAt(0))};
  const doc = {title:'合成 Motor #5 & 50%', sourceURL:'zotero://select/library/items/SAMPLE01', blocks:[
    {type:'heading',level:1,runs:[text('实验记录')]},
    {type:'paragraph',runs:[text('电流 #1_%{}$ ~ ^ \\input{nonsense} '),formula('\\sqrt{\\frac{x_1}{y^2}}+\\alpha')]},
    formula(matrix,true),
    {type:'table',rows:[[[text('电流 (A)')],[text('Torque')]], [[text('-7.20')],[formula('T_e')]],
      [[text('+1.2e-4')],[text('a, "b"\nc')]]]},
    image, formula('\\unsupported{1&2}',true), formula('\\input{unknown}\r\n' + 'x'.repeat(96),true),
    {type:'table',rows:[[[text('=4+3')],[text(' +SUM(A1)')],[text('@x')]],
      [[text('-2+3')],[text('\t=1')],[text('＝abc')]]]}
  ]};
  const rejects = p => p.then(() => false, () => true);
  check(await rejects(exportLatex(folder,{...doc,sourceURL:'javascript:bad'}))
    && await rejects(exportTables(tables,{...doc,sourceURL:'https://example.invalid'})),
    'TX01','只允许本机 Zotero 条目来源链接');
  check(await rejects(exportLatex(folder,{...doc,blocks:[image,{...image,bytes:null}]}))
    && !(await IOUtils.getChildren(folder)).length, 'TX02','缺图在写入前阻断');
  const warnings = await exportLatex(folder,doc);
  const paper = PathUtils.join(folder,'paper.tex'), tex = await IOUtils.readUTF8(paper);
  check(tex.includes('合成 Motor \\#5 \\& 50\\%') && tex.includes('实验记录') && tex.includes(doc.sourceURL)
    && tex.includes('图 1. Rotor \\& stator') && tex.includes('\\begin{longtable}'),
    'TX03','中英文标题、表格、图注和源条目链接');
  check(tex.includes(matrix) && tex.includes('\\(\\sqrt{\\frac{x_1}{y^2}}+\\alpha\\)')
    && tex.includes('\\(T_e\\)') && warnings.length === 2,
    'TX04','矩阵、公式编号、根号、上下标和表格公式');
  check(!tex.includes('\\input{') && tex.includes('\\textbackslash{}unsupported\\{1\\&2\\}')
    && tex.includes('\\textbackslash{}input\\{unknown\\}') && !tex.includes('unsafe.png')
    && await syncFileHash(PathUtils.join(folder,'figure-001.png')) === installerHash(image.bytes),
    'TX05','危险公式转义、固定图名与真实图像字节');
  const blocked = ['\\input{file}','\\begin{document}x\\end{document}','\\write18{bad}',
    '\\def\\x{1}\\x','\\href{file:x}{a}','^^5cinput','a% comment','\\csname input\\endcsname'];
  check(blocked.every(s => !texAllowed(s,true)), 'TX06','阻断文件读取、命令执行、宏改写和隐式控制符');
  const raw = await IOUtils.readJSON(PathUtils.join(folder,'unsupported-formulas.json'));
  check(raw.formulas.length === 2 && raw.formulas[1].latex === doc.blocks[6].latex && tex.includes('\\allowbreak{}'),
    'TX12','不支持的公式源码按原始换行逐字保留，转义文本允许换行');
  const hash = await syncFileHash(paper);
  check(await rejects(exportLatex(folder,doc)) && await syncFileHash(paper) === hash,
    'TX07','重复导出不覆盖既有源码');
  const notes = await exportTables(tables,doc);
  const report = await IOUtils.readJSON(PathUtils.join(tables,'tables.json'));
  check(report.tables.length === 2 && report.sourceURL === doc.sourceURL
    && report.tables[0].rows[1].join() === '-7.20,$T_e$' && report.tables[1].rows[0][0] === '=4+3',
    'TX08','结构化数据保留符号、精度、公式、出处和原始单元格');
  const csv = PathUtils.join(tables,'table-001.csv');
  const bytes = await IOUtils.read(csv), data = await IOUtils.readUTF8(csv);
  check(bytes.slice(0,3).join() === '239,187,191' && data.includes('"-7.20","$T_e$"\r\n')
    && data.includes('"+1.2e-4","a, ""b""\nc"'), 'TX09','CSV 保留科学计数、引号与多行文本');
  const dangerous = await IOUtils.readUTF8(PathUtils.join(tables,'table-002.csv'));
  check(notes.length === 1 && report.tables[1].rows.flat().every(cell => dangerous.includes('"\'' + cell + '"')),
    'TX10','CSV 防公式注入，含前导空白和全角等号');
  check(await rejects(exportTables(tables,doc)) && await IOUtils.readUTF8(csv) === data,
    'TX11','再次导出不覆盖既有 CSV');
}
