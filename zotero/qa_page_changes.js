async function qaPageChanges(window, root, check) {
  const saved = taskRequest;
  const fail = promise => promise.then(() => false, () => true);
  const dir = PathUtils.join(root, 'page-review');
  const candidate = PathUtils.join(root, 'page-result');
  const pdf = PathUtils.join(dir, 'proof.pdf'), path = PathUtils.join(dir, 'paper.md');
  const markdown = PathUtils.join(candidate, 'paper.md');
  for (const folder of [dir, candidate]) {
    await IOUtils.makeDirectory(PathUtils.join(folder, 'images'), {createAncestors:true});
    await IOUtils.writeUTF8(PathUtils.join(folder, 'images', 'fig.png'), folder === dir ? 'original' : 'new');
  }
  const texts = ['My edit 😃\r\n![](images/fig.png)\r\n\r\n', '$$x^2\\tag{2}$$\n\n', 'Untouched last page.'];
  await IOUtils.writeUTF8(pdf, '%PDF-1.4 synthetic');
  await IOUtils.writeUTF8(path, texts.join(''));
  await IOUtils.writeJSON(reviewMap(path), {version:1,hash:await syncFileHash(path),
    starts:[0,texts[0].length,texts[0].length+texts[1].length]});
  await IOUtils.writeUTF8(markdown, 'Fixed $$x^3\\tag{2}$$\n![](images/fig.png)');
  const parent = new Zotero.Item('journalArticle');
  parent.setField('title', 'Synthetic page edits');
  await parent.saveTx();
  const source = await Zotero.Attachments.linkFromFile({file:pdf, parentItemID:parent.id});
  const md = await Zotero.Attachments.linkFromFile({file:path, parentItemID:parent.id, contentType:'text/markdown',
    title:'MinerU Markdown [' + source.key + '] proof.pdf'});
  await registerStorage(source, md, {provider:'local',tier:'advanced',model:'test-model'});
  try {
    const requests = [];
    taskRequest = async (route, body) => {
      requests.push({route,body});
      return {id:'page', status:'done', provider:body.provider, markdown, pages:1};
    };
    const doc = await reviewDocument([source]);
    const initial = (await listVersions(doc))[0];
    check(initial.operation === 'original' && initial.model === 'test-model' && initial.images === 1,
      'MV01','首次识别登记来源模型和引用图片');
    const titled = await reviewAssets('![](images/fig.png "images/fig.png")',markdown);
    check(titled.text === '![](images/' + titled.files[0].name + ' "images/fig.png")',
      'MV04','相同路径作为标题时只替换真实引用');
    const equation = doc.pages[1].formulas[0];
    const region = [.15,.2,.73,.38];
    check(await fail(reparseFormula(doc, 2, equation, [-1,0,1,1]))
      && await fail(reparseFormula(doc, 1, equation, region)) && !requests.length,
      'ME01', '越界和错误页不提交公式');
    await IOUtils.writeUTF8(markdown, '$$x^3\\tag{88}$$');
    const candidate = await reparseFormula(doc, 2, equation, region);
    const crop = requests.pop().body;
    check(crop.provider === 'local' && !crop.confirm_cloud && crop.start === crop.end && crop.start === 2
      && crop.region.join() === region.join() && crop.source_hash === doc.sourceHash
      && candidate === 'x^3 \\tag{2}', 'ME02', '框选仅请求本机且忽略识别器的错误编号');
    await IOUtils.writeUTF8(markdown, '$$ x^3 $$\n$$ (2) $$');
    check(await reparseFormula(doc,2,equation,region) === candidate, 'ME07', '原编号独立为公式块时按原号合并');
    await IOUtils.writeUTF8(markdown, '$$ x^3 $$\n$$ (7) $$');
    check(await fail(reparseFormula(doc,2,equation,region)), 'ME08', '第二块编号不符时禁止猜测');
    await IOUtils.writeUTF8(markdown, '$$ x $$\n$$ y $$');
    check(await fail(reparseFormula(doc,2,equation,region)) && await fail(saveFormulaChange(doc,2,equation,'x\\tag{5}'))
      && await IOUtils.readUTF8(path) === texts.join(''), 'ME03', '模糊候选与改号操作保留原件');
    requests.length = 0;
    await saveFormulaChange(doc, 2, equation, candidate, region);
    const equationSave = await reviewDocument([md]);
    check(equationSave.pages[1].formulas[0].bbox?.join() === region.join(), 'ME06', '重开校正过的公式仍保留手动定位框');
    check(equationSave.text === texts[0]+'$$'+candidate+'$$\n\n'+texts[2] && equationSave.canUndo,
      'ME04', '保留公式以外的换行、配图和正文');
    await undoPageChange(equationSave);
    check(await syncFileHash(path) === doc.hash, 'ME05', '按公式保存后撤销逐字节一致');
    await IOUtils.writeUTF8(markdown, 'Fixed $$x^3\\tag{2}$$\n![](images/fig.png)');
    const preview = await reparsePages(doc,2,2,'cloud');
    check(doc.mapped && preview.before === texts[1] && requests[0].route === '/pages'
      && requests[0].body.confirm_cloud && requests[0].body.start === 2 && requests[0].body.end === 2,
      'M01','局部请求携带源文件摘要、授权模式与闭区间');
    check(await IOUtils.readUTF8(path) === texts.join('') && (await IOUtils.getChildren(PathUtils.join(dir,'images'))).length === 1,
      'M02','未确认的差异不影响现有正文和图片');
    await savePageChange(doc, preview);
    const updated = await reviewDocument([md]);
    const tagged = await listVersions(updated);
    check(tagged[0].operation === 'reparse' && tagged[0].pages.join() === '2,2' &&
      tagged.some(e => e.operation === 'formula'), 'MV02','公式和局部重识别进入同一附件历史');
    const second = await pageCandidate(updated,2,2,{markdown,provider:'local'});
    check(second.conflict && second.initial === doc.text && second.before !== preview.before,
      'MV03','识别初稿、当前稿与新候选可分别核对');
    check(updated.canUndo && updated.mapped && updated.text.startsWith(texts[0]) && updated.text.endsWith(texts[2])
      && updated.text.includes('x^3\\tag{2}') && updated.text.includes('images/page-')
      && await IOUtils.readUTF8(PathUtils.join(dir,'images','fig.png')) === 'original'
      && await IOUtils.readUTF8(PathUtils.join(dir,'images',preview.files[0].name)) === 'new',
      'M03','合并保留未选页、公式引用与旧图，同名新图不覆盖');
    check(await fail(savePageChange(doc,preview)), 'M04','阻止过期预览写回');
    await undoPageChange(updated);
    check(await IOUtils.readUTF8(path) === texts.join('') && (await reviewDocument([source])).mapped,
      'M05','撤销恢复原文和页界');
    const retry = await reviewDocument([source]);
    await IOUtils.writeUTF8(markdown, '![bad](../outside.png)');
    check(await fail(reparsePages(retry,2,2,'local')) && !requests.at(-1).body.confirm_cloud,
      'M06','越界图片拒绝导入，未静默改用云端');
    await IOUtils.writeUTF8(markdown, 'First\n\nSecond');
    await IOUtils.writeJSON(reviewMap(markdown), {version:1,hash:await syncFileHash(markdown),starts:[0,7]});
    const range = await reparsePages(retry,1,2,'local');
    await savePageChange(retry, range);
    const merged = await reviewDocument([md]);
    check(merged.pages.length === 3 && merged.mapped && merged.text === 'First\n\nSecond\n\n' + texts[2],
      'M07','连续两页按新页界合并，末页不变');
    await saveManualPage(merged, 2, 'Manual edit');
    const edited = await reviewDocument([md]);
    check(edited.mapped && edited.text === 'First\n\nManual edit\n\n' + texts[2] && edited.canUndo,
      'M10', '手工保存只修改选定页，重开仍可撤销');
    const write = writeReview;
    try {
      writeReview = async () => { throw new Error('Simulated disk failure'); };
      check(await fail(saveManualPage(edited, 2, 'Second edit')), 'M15', '磁盘写入失败会报告错误');
    }
    finally { writeReview = write; }
    const reopened = await reviewDocument([md]);
    check(reopened.text === edited.text && reopened.canUndo, 'M16', '再次保存失败后仍能撤销上一次成功保存');
    await undoPageChange(edited);
    check((await reviewDocument([md])).text === merged.text, 'M11', '恢复手工修改前的页界与内容');
    await IOUtils.writeUTF8(path, 'manual conflict');
    check(await fail(undoPageChange(merged)) && await IOUtils.readUTF8(path) === 'manual conflict',
      'M08','拒绝撤销覆盖后续人工编辑');
    await IOUtils.remove(reviewMap(path));
    const legacy = await reviewDocument([source]);
    check(!legacy.mapped && await fail(saveManualPage(legacy, 2, 'guess')), 'M12', '旧缓存不猜测页界');
    await saveManualPage(legacy, 1, 'legacy edited');
    const changed = await reviewDocument([source]);
    check(!changed.mapped && changed.text === 'legacy edited' && changed.canUndo && !await IOUtils.exists(reviewMap(path)),
      'M13','整篇编辑不生成虚构页界');
    await IOUtils.move(reviewUndoFile(md), reviewUndoFile(md) + '.pending');
    const recovered = await reviewDocument([source]);
    check(recovered.canUndo, 'M17', '文件已写回但撤销记录尚未改名，重开后可恢复');
    await undoPageChange(recovered);
    check(await IOUtils.readUTF8(path) === 'manual conflict', 'M14', '旧缓存可撤销');
    await IOUtils.writeUTF8(pdf,'source replaced');
    check(!(await reviewDocument([source])).mapped && await fail(reparsePages(merged,1,1,'local')),
      'M09','源 PDF 替换后禁止按旧映射提交');
  }
  finally { taskRequest = saved; }
}
