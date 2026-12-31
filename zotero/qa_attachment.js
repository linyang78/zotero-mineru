async function qaAttachment(window, root, check) {
  const base = PathUtils.join(root, 'attachment');
  await IOUtils.makeDirectory(base, {ignoreExisting:false});
  const parent = new Zotero.Item('journalArticle');
  parent.setField('title', 'Synthetic storage test');
  await parent.saveTx();
  const collection = new Zotero.Collection();
  collection.name = 'Storage test';
  await collection.saveTx();
  for (const standalone of [false, true]) {
    const id = standalone ? 'AR' : 'AP';
    const dir = PathUtils.join(base, id);
    const images = PathUtils.join(dir, 'images');
    const path = PathUtils.join(dir, '原稿.md');
    const pdf = PathUtils.join(dir, '测试.pdf');
    const mdText = '# 手工修订\n![](images/图.png)';
    await IOUtils.makeDirectory(images, {createAncestors:true});
    await IOUtils.writeUTF8(path, mdText);
    await IOUtils.writeUTF8(pdf, 'synthetic');
    await IOUtils.writeUTF8(PathUtils.join(images, '图.png'), 'synthetic image');
    const owner = standalone ? {collections:[collection.id]} : {parentItemID:parent.id};
    const source = await Zotero.Attachments.linkFromFile({...owner, file:pdf, contentType:'application/pdf'});
    const md = await Zotero.Attachments.linkFromFile({...owner, file:path, contentType:'text/markdown',
      title:'MinerU Markdown [' + source.key + '] 测试.pdf'});
    if (standalone) {
      await Zotero.DB.executeTransaction(async () => {
        md.addRelatedItem(source);
        source.addRelatedItem(md);
        await md.save();
        await source.save();
      });
    }
    const key = md.key, itemID = md.id, internal = internalStoragePath(md);
    const storage = PathUtils.parent(internal);
    const related = () => md.key === key && md.id === itemID && linked(source) === md &&
      (standalone ? md.getCollections().includes(collection.id) && source.relatedItems.includes(md.key) &&
        md.relatedItems.includes(source.key) : md.parentID === parent.id);
    await IOUtils.makeDirectory(storage, {ignoreExisting:true});
    await IOUtils.copy(path, internal, {noOverwrite:true});
    await IOUtils.copy(images, PathUtils.join(storage, 'images'), {recursive:true, noOverwrite:true});
    const reject = promise => promise.then(() => false, () => true);
    check(await reject(attachmentSwitch(md, internal, true, path, async () => false))
      && await reject(attachmentSwitch(md, internal, true, 'changed'))
      && await reject(attachmentSwitch(md, path, true)) && md.getFilePath() === path && related(),
      id+'1', '拒绝未通过校验、旧链接不一致、非内部目标的迁移');
    const save = md.save;
    let written = false;
    md.save = async function () {
      await save.call(this);
      written = true;
      throw new Error('Simulated failure after DB write');
    };
    try {
      check(await reject(attachmentSwitch(md, internal, true, path)) && written && related() &&
        md.isLinkedFileAttachment() && md.getFilePath() === path, id+'2', '写入后异常回滚，内存仍指向旧链接');
    }
    finally {
      delete md.save;
    }
    await attachmentSwitch(md, internal, true, path, async () => md.getFilePath() === path);
    await md.reload(['primaryData'], true);
    check(related() && md.isStoredFileAttachment() && md.attachmentPath === 'storage:原稿.md' &&
      (await md.getFilePathAsync()) === internal && selection([source], true)[0] === md,
      id+'3', '内部附件重载后关联、附件键与原条目不变');
    const exported = PathUtils.join(dir, 'export');
    await IOUtils.makeDirectory(exported);
    await exportMarkdown(md, exported);
    const [folder] = await IOUtils.getChildren(exported);
    check(await IOUtils.readUTF8(PathUtils.join(folder, '测试.md')) === mdText &&
      await IOUtils.readUTF8(PathUtils.join(folder, 'images', '图.png')) === 'synthetic image',
      id+'4', '从内部存储导出 Markdown 与相对图片引用');
    await IOUtils.writeUTF8(internal, mdText + '\nmanual');
    await attachmentSwitch(md, path, false, internal);
    await md.reload(['primaryData'], true);
    check(related() && md.isLinkedFileAttachment() && await md.getFilePathAsync() === path &&
      await IOUtils.readUTF8(path) === mdText && await IOUtils.readUTF8(internal) === mdText+'\nmanual' &&
      await IOUtils.readUTF8(PathUtils.join(storage, 'images', '图.png')) === 'synthetic image',
      id+'5', '恢复原链接，内部独立编辑与配图仍保留');
  }
}
