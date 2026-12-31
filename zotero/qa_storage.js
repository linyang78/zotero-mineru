async function qaStorage(window, root, check) {
  if (PathUtils.profileDir !== PathUtils.join(root, 'profile')) throw new Error('Wrong test profile');
  const base = PathUtils.join(root, 'storage-fixture');
  const custom = PathUtils.join(base, '自定义 存储'), previous = PathUtils.join(base, 'original');
  const assets = PathUtils.join(previous, 'images', 'nested');
  const image = PathUtils.join(assets, '图 1.png');
  const pdf = PathUtils.join(previous, 'sample.pdf'), paper = PathUtils.join(previous, 'paper.md');
  const text = '# 合成文献\n![](images/nested/%E5%9B%BE%201.png)';
  await IOUtils.makeDirectory(assets, { createAncestors: true });
  await IOUtils.makeDirectory(custom);
  await IOUtils.writeUTF8(image, 'synthetic image');
  await IOUtils.writeUTF8(pdf, 'first');
  await IOUtils.writeUTF8(paper, text);
  for (const file of STORAGE_MAPS) await IOUtils.writeUTF8(PathUtils.join(previous, file), '{}');
  const parent = new Zotero.Item('journalArticle');
  parent.setField('title', 'Storage QA');
  await parent.saveTx();
  const source = await Zotero.Attachments.linkFromFile({ file: pdf, parentItemID: parent.id, contentType: 'application/pdf' });
  const md = await Zotero.Attachments.linkFromFile({ file: paper, parentItemID: parent.id, contentType: 'text/markdown',
    title: 'MinerU Markdown [' + source.key + '] sample.pdf' });
  const prefs = ['storageMode', 'storageFolder'].map(key => [key, setting(key)]);
  const plan = async (action, folder = '') => (await storagePlan([source], { action, folder }))[0];
  const rejects = promise => promise.then(() => false, () => true);
  try {
    Zotero.Prefs.set('mineruLocal.storageMode', 'linked');
    await registerStorage(source, md);
    const initial = await plan('inspect');
    check(initial.images === 1 && initial.bytes > text.length && !initial.issues.length
      && (await storagePlan([])).some(row => row.md === md), 'W01', '扫描个人文库，统计正文、图片及页码数据');
    check(!(await plan('custom', assets)).ready, 'W16', '目标位于自己的图片目录时拒绝递归复制');
    const stale = await plan('custom', custom);
    await IOUtils.writeUTF8(pdf, 'other');
    check(await rejects(applyStorage(stale)) && !(await plan('custom', custom)).ready
      && md.getFilePath() === paper, 'W02', '同大小原 PDF 被改写后拒绝迁移');
    await IOUtils.writeUTF8(pdf, 'first');
    const partial = await plan('custom', custom);
    const realHash = syncFileHash;
    try {
      syncFileHash = async path => {
        if (path.endsWith('\\1.part')) throw new Error('injected copy failure');
        return realHash(path);
      };
      check(await rejects(applyStorage(partial)) && md.getFilePath() === paper,
        'W03', '复制中途失败不会改写附件关联');
    }
    finally { syncFileHash = realHash; }
    const cleanup = () => storagePlan([], { action: 'cleanup' });
    const [temp] = await cleanup();
    const changed = temp.files[0], bytes = await IOUtils.read(changed);
    await IOUtils.writeUTF8(changed, 'user edit');
    check(await rejects(applyStorage(temp)) && !(await cleanup())[0].ready && await IOUtils.readUTF8(changed) === 'user edit',
      'W04', '清理前复核，保留临时文件中的人工修改');
    await IOUtils.write(changed, bytes);
    const link = await Zotero.Attachments.linkFromFile({ file: changed, contentType: 'application/octet-stream' });
    check(!(await cleanup())[0].ready && await rejects(applyStorage(temp)), 'W17', '已关联的临时文件不得清理');
    const elsewhere = PathUtils.join(base, 'elsewhere.part');
    await IOUtils.writeUTF8(elsewhere, 'unrelated');
    await link.relinkAttachmentFile(elsewhere);
    check(await applyStorage((await cleanup())[0]) === 2 && !(await cleanup()).length
      && await IOUtils.readUTF8(paper) === text, 'W05', '仅清理已登记、内容未变且未关联的临时副本');
    const move = await plan('custom', custom);
    await applyStorage(move);
    const maps = await Promise.all(STORAGE_MAPS.map(name => IOUtils.readUTF8(PathUtils.join(PathUtils.parent(move.target), name))));
    check(move.target !== partial.target && maps.every(x => x === '{}') && linked(source) === md
      && md.getFilePath() === move.target && await IOUtils.readUTF8(paper) === text,
      'W06', '同名目录不覆盖，复制并校验所有页码映射后更新原附件');
    const inside = await plan('internal');
    await applyStorage(inside);
    check(md.isStoredFileAttachment() && await IOUtils.readUTF8(PathUtils.join(PathUtils.parent(md.getFilePath()),
      'images', 'nested', '图 1.png')) === 'synthetic image', 'W07', '内部存储保留嵌套图片和转义链接');
    const internal = md.getFilePath();
    await IOUtils.writeUTF8(internal, text + '\nmanual');
    check(!(await plan('rollback')).ready && (await plan('inspect')).issues.length && md.getFilePath() === internal,
      'W08', '迁移后手工编辑受保护');
    await IOUtils.writeUTF8(internal, text);
    await applyStorage(await plan('rollback'));
    check(md.isLinkedFileAttachment() && md.getFilePath() === move.target && await IOUtils.readUTF8(internal) === text,
      'W09', '回退后内部和原文件均保留');
    await IOUtils.move(move.target, PathUtils.join(base, 'unavailable.md'), { noOverwrite: true });
    const repair = await plan('repair');
    await applyStorage(repair);
    check(md.getFilePath() === internal && linked(source) === md, 'W10', '断开链接后按已验证的旧副本修复');
    const out = PathUtils.join(base, 'export');
    await IOUtils.makeDirectory(out);
    await exportMarkdown(md, out);
    const [folder] = await IOUtils.getChildren(out);
    check(await IOUtils.readUTF8(PathUtils.join(folder, 'sample.md')) === text
      && await IOUtils.readUTF8(PathUtils.join(folder, 'images', 'nested', '图 1.png')) === 'synthetic image',
      'W11', '迁移修复后仍可导出全套图片');
    await attachmentSwitch(md, paper, false);
    Zotero.Prefs.set('mineruLocal.storageMode', 'custom');
    Zotero.Prefs.set('mineruLocal.storageFolder', custom);
    await registerStorage(source, md);
    const automatic = md.getFilePath();
    check(automatic.startsWith(custom + '\\') && automatic !== move.target, 'W12', '新增关联应用自定义目录偏好');
    await IOUtils.writeUTF8(automatic, text + '\n![](images/../outside.png)');
    check(!(await plan('custom', custom)).ready, 'W13', '拒绝越界图片引用');
    await IOUtils.writeUTF8(automatic, text);
    await IOUtils.move(automatic, PathUtils.join(base, 'moved-again.md'), { noOverwrite: true });
    await IOUtils.writeUTF8(paper, text + '\noriginal changed');
    check(!(await plan('repair', previous)).ready, 'W14', '原稿有变化时不强行重连');
    await IOUtils.writeUTF8(paper, text);
    await applyStorage(await plan('repair', previous));
    check(md.getFilePath() === paper && linked(source) === md, 'W15', '指定目录中仅重连摘要匹配的文件');
  }
  finally {
    for (const [key, value] of prefs) Zotero.Prefs.set('mineruLocal.' + key, value);
  }
}
