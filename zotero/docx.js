// Use the installed Office stylesheet, never a transform supplied with a document.
async function docxMathConverter(window) {
  const parser = new window.DOMParser();
  const folders = [Services.dirsvc.get('ProgF',Components.interfaces.nsIFile).path];
  const key = Components.classes['@mozilla.org/windows-registry-key;1'].createInstance(Components.interfaces.nsIWindowsRegKey);
  try {
    key.open(key.ROOT_KEY_LOCAL_MACHINE, 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion', key.ACCESS_READ);
    const base = key.readStringValue('ProgramFilesDir (x86)');
    if (base && !folders.includes(base)) folders.push(base);
  }
  catch { /* The 32-bit Office folder is optional. */ }
  finally { key.close(); }
  for (const base of folders) {
    for (const sub of [['Microsoft Office','root','Office16'],['Microsoft Office','Office16']]) {
      let path = base;
      for (const part of [...sub,'MML2OMML.XSL']) {
        path = PathUtils.join(path,part);
        storageLocal(path);
      }
      if (!await IOUtils.exists(path)) continue;
      const text = await IOUtils.readUTF8(path);
      if (/<!DOCTYPE|<!ENTITY|\bdocument\s*\(|<(?:\w+:)?(?:include|import|script)\b/i.test(text)) continue;
      const style = parser.parseFromString(text,'application/xml');
      if (style.documentElement.namespaceURI !== 'http://www.w3.org/1999/XSL/Transform') continue;
      const processor = new window.XSLTProcessor();
      processor.importStylesheet(style);
      return (latex, display) => {
        const math = wordFormulaData(window,markdownMath(window,latex,display));
        const holder = {};
        math.getTransferData('MathML',holder);
        const input = parser.parseFromString(holder.value.QueryInterface(Components.interfaces.nsISupportsString).data,'application/xml');
        const output = processor.transformToDocument(input).documentElement;
        if (output.namespaceURI !== 'http://schemas.openxmlformats.org/officeDocument/2006/math'
            || output.localName !== 'oMath' || !output.textContent.trim()) throw new Error('OMML');
        // Office 16 emits obsolete scrLvl properties. Let Word size these arguments natively.
        for (const level of [...output.getElementsByTagNameNS(output.namespaceURI,'scrLvl')]) {
          const props = level.parentNode;
          if (props.localName !== 'argPr' || props.childElementCount !== 1) throw new Error('OMML');
          props.remove();
        }
        return new window.XMLSerializer().serializeToString(output);
      };
    }
  }
  const error = new Error(tr('找不到可用的本机 Office 16 公式转换器 MML2OMML.XSL。请安装桌面版 Office 或改用 LaTeX。',
    'Office 16 MML2OMML.XSL unavailable. Install desktop Office or export LaTeX.'));
  error.code = 'NO_WORD_MATH';
  throw error;
}

async function exportDocx(window,folder,doc) {
  const target = PathUtils.join(folder,'document.docx');
  if (!storageLocal(folder).isDirectory() || await IOUtils.exists(target)) {
    throw new Error(tr('请选择新的本机目录，已有文件不会被覆盖。','Choose a new local folder. Existing files are never overwritten.'));
  }
  if (!/^zotero:\/\/select\/library\/items\/[A-Z0-9]{8}$/.test(doc.sourceURL)) {
    throw new Error(tr('Zotero 来源链接无效。','Invalid Zotero source link.'));
  }
  const warnings = [], images = [], body = [];
  const invalid = () => new Error(tr('Word 导出内容无效，请核对源文件或改用 Markdown。','Invalid Word export content. Check the source or export Markdown.'));
  const xml = value => {
    if (typeof value !== 'string' || /[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/.test(value)) throw invalid();
    return value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  };
  const run = (value, properties='') => {
    const text = xml(value).replace(/\r\n?|\n/g,'</w:t><w:br/><w:t xml:space="preserve">')
      .replaceAll('\t','</w:t><w:tab/><w:t xml:space="preserve">');
    return '<w:r>'+properties+'<w:t xml:space="preserve">'+text+'</w:t></w:r>';
  };
  const paragraph = (contents,props='') => '<w:p>'+(props ? '<w:pPr>'+props+'</w:pPr>' : '')+contents+'</w:p>';
  const style = name => '<w:pStyle w:val="'+name+'"/>';
  const center = '<w:jc w:val="center"/>';
  const office = 'http://schemas.openxmlformats.org/officeDocument/2006/';
  const drawing = 'http://schemas.openxmlformats.org/drawingml/2006/';
  const pkg = 'http://schemas.openxmlformats.org/package/2006/';
  const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const relation = (id,type,to,mode='') => '<Relationship Id="'+id+'" Type="'+office+'relationships/'+type+'" Target="'+xml(to)+'"'+mode+'/>';
  const relationships = [
    relation('styles','styles','styles.xml'),
    relation('source','hyperlink',doc.sourceURL,' TargetMode="External"')
  ];
  let convert, number = 0;
  async function runs(parts) {
    let out = '';
    for (const part of parts) {
      if (part.type === 'text') out += run(part.text);
      else if (part.type === 'formula' && typeof part.latex === 'string') {
        convert ??= await docxMathConverter(window);
        number++;
        try { out += convert(part.latex, !!part.display); }
        catch {
          const mark = part.display ? '$$' : '$';
          out += run(mark+part.latex+mark,'<w:rPr><w:color w:val="944200"/></w:rPr>');
          warnings.push(tr('第 '+number+' 条公式无法转换，已保留 LaTeX。','Equation '+number+' could not be converted. LaTeX was retained.'));
        }
      }
      else throw invalid();
    }
    return out;
  }
  function picture(block) {
    const { bytes, width, height } = block;
    if (block.mime !== 'image/png' || !ArrayBuffer.isView(bytes) || bytes.byteLength < 33 ||
        String.fromCharCode(...bytes.slice(0,8)) !== '\x89PNG\r\n\x1a\n' || !(width > 0 && height > 0)) throw invalid();
    const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    if (view.getUint32(16) !== width || view.getUint32(20) !== height) throw invalid();
    const scale = Math.min(9525,5660000/width,8100000/height);
    const size = 'cx="'+Math.max(1,Math.round(width*scale))+'" cy="'+Math.max(1,Math.round(height*scale))+'"';
    const id = images.push(bytes), name = 'figure'+id+'.png';
    relationships.push(relation('img'+id,'image','media/'+name));
    return paragraph('<w:r><w:drawing><wp:inline><wp:extent '+size+'/>'+
      '<wp:docPr id="'+id+'" name="'+name+'" descr="'+xml(block.alt || '')+'"/>'+
      '<a:graphic><a:graphicData uri="'+drawing+'picture"><pic:pic><pic:nvPicPr>'+
      '<pic:cNvPr id="'+id+'" name="'+name+'"/><pic:cNvPicPr/></pic:nvPicPr>'+
      '<pic:blipFill><a:blip r:embed="img'+id+'"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>'+
      '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext '+size+'/></a:xfrm>'+
      '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>'+
      '</wp:inline></w:drawing></w:r>',center);
  }
  async function table(rows) {
    const cols = Math.max(...rows.map(row => row.length));
    if (!(cols > 0 && cols <= 63)) throw invalid();
    const width = Math.floor(8900/cols);
    const lines = ['top','left','bottom','right','insideH','insideV'].map(side =>
      '<w:'+side+' w:val="single" w:sz="4" w:color="BECBD8"/>').join('');
    let text = '<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>'+lines+
      '</w:tblBorders></w:tblPr><w:tblGrid>'+('<w:gridCol w:w="'+width+'"/>').repeat(cols)+'</w:tblGrid>';
    for (const [i,row] of rows.entries()) {
      text += '<w:tr>'+(!i ? '<w:trPr><w:tblHeader/></w:trPr>' : '');
      for (let col=0; col<cols; col++) {
        text += '<w:tc><w:tcPr><w:tcW w:w="'+width+'" w:type="dxa"/>'+
          (!i ? '<w:shd w:val="clear" w:fill="E5EFF8"/>' : '')+'</w:tcPr>'+paragraph(await runs(row[col] || []))+'</w:tc>';
      }
      text += '</w:tr>';
    }
    return text+'</w:tbl>';
  }
  body.push(paragraph(run(doc.title),style('Title')));
  body.push(paragraph('<w:hyperlink r:id="source">'+run(tr('在 Zotero 中打开原始条目','Open source in Zotero'),
    '<w:rPr><w:color w:val="165DA0"/><w:u w:val="single"/></w:rPr>')+'</w:hyperlink>'));
  for (const [i,block] of doc.blocks.entries()) {
    if (i && i % 50 === 0) await Zotero.Promise.delay(0);
    if (block.type === 'paragraph') body.push(paragraph(await runs(block.runs)));
    else if (block.type === 'heading' && Number.isInteger(block.level) && block.level >= 1 && block.level <= 6) {
      body.push(paragraph(await runs(block.runs),style('Heading'+block.level)));
    }
    else if (block.type === 'formula') body.push(paragraph(await runs([{...block,display:true}]),center));
    else if (block.type === 'image') body.push(picture(block));
    else if (block.type === 'table') body.push(await table(block.rows));
    else throw invalid();
  }
  const styles = ['Title','Heading1','Heading2','Heading3','Heading4','Heading5','Heading6'].map((id,i) =>
    '<w:style w:type="paragraph" w:styleId="'+id+'"><w:name w:val="'+id.replace('Heading','heading ')+'"/>'+
    '<w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="220" w:after="120"/>'+
    (i ? '<w:outlineLvl w:val="'+(i-1)+'"/>' : '')+'</w:pPr><w:rPr><w:b/><w:color w:val="163C61"/>'+
    '<w:sz w:val="'+[38,32,28,26,24,22,22][i]+'"/></w:rPr></w:style>').join('');
  const rels = links => '<Relationships xmlns="'+pkg+'relationships">'+links.join('')+'</Relationships>';
  const content = {
    '[Content_Types].xml':'<Types xmlns="'+pkg+'content-types">'+
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'+
      '<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>'+
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'+
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>',
    '_rels/.rels':rels([relation('document','officeDocument','word/document.xml')]),
    'word/_rels/document.xml.rels':rels(relationships),
    'word/styles.xml':'<w:styles xmlns:w="'+word+'"><w:style w:type="paragraph" w:default="1" w:styleId="Normal">'+
      '<w:name w:val="Normal"/><w:pPr><w:spacing w:after="120" w:line="300" w:lineRule="auto"/></w:pPr>'+
      '<w:rPr><w:rFonts w:ascii="Cambria" w:hAnsi="Cambria" w:eastAsia="Microsoft YaHei"/><w:sz w:val="22"/></w:rPr>'+
      '</w:style>'+styles+'</w:styles>',
    'word/document.xml':'<w:document xmlns:w="'+word+'" xmlns:r="'+office+'relationships" xmlns:a="'+drawing+'main" '+
      'xmlns:wp="'+drawing+'wordprocessingDrawing" xmlns:pic="'+drawing+'picture"><w:body>'+body.join('')+
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" '+
      'w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>'
  };
  const tmp = target+'.'+Services.uuid.generateUUID().toString()+'.tmp';
  const zip = Components.classes['@mozilla.org/zipwriter;1'].createInstance(Components.interfaces.nsIZipWriter);
  const encoder = new window.TextEncoder();
  function add(name,data) {
    const stream = Components.classes['@mozilla.org/io/arraybuffer-input-stream;1'].createInstance(Components.interfaces.nsIArrayBufferInputStream);
    stream.setData(data.buffer,data.byteOffset,data.byteLength);
    zip.addEntryStream(name,Date.now()*1000,Components.interfaces.nsIZipWriter.COMPRESSION_DEFAULT,stream,false);
  }
  zip.open(Zotero.File.pathToFile(tmp),0x04|0x08|0x80);
  try {
    try {
      for (const [name,text] of Object.entries(content)) add(name,encoder.encode(text));
      images.forEach((data,i) => add('word/media/figure'+(i+1)+'.png',data));
    }
    finally { zip.close(); }
    await IOUtils.move(tmp,target,{noOverwrite:true});
  }
  catch (error) {
    await IOUtils.remove(tmp,{ignoreAbsent:true});
    throw error;
  }
  return warnings;
}
