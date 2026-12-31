async function qaHistoryBackup(window, root, check) {
  if (PathUtils.profileDir !== PathUtils.join(root, 'profile')) throw new Error('Wrong test profile');
  const folder = PathUtils.join(root, 'history backups');
  await IOUtils.makeDirectory(folder);
  const parent = new Zotero.Item('journalArticle');
  parent.setField('title', 'Backup sample');
  await parent.saveTx();
  async function example(id) {
    const dir = PathUtils.join(root, '备份样本 ' + id), images = PathUtils.join(dir, 'images');
    await IOUtils.makeDirectory(images, { createAncestors:true });
    const pdf = PathUtils.join(dir, 'same.pdf'), path = PathUtils.join(dir, 'paper.md');
    await IOUtils.writeUTF8(pdf, 'synthetic-' + id);
    await IOUtils.writeUTF8(path, 'Initial ' + id + '\n![](images/fig.png)');
    await IOUtils.writeUTF8(PathUtils.join(images, 'fig.png'), 'synthetic image');
    const source = await Zotero.Attachments.linkFromFile({ file:pdf, parentItemID:parent.id, contentType:'application/pdf' });
    const md = await Zotero.Attachments.linkFromFile({ file:path, parentItemID:parent.id, contentType:'text/markdown',
      title:'MinerU Markdown [' + source.key + '] same.pdf' });
    const doc = await reviewDocument([md]);
    await listVersions(doc);
    return doc;
  }
  const a = await example(1), b = await example(2);
  const plan = (action, items = [a.md], target = folder) => historyBackupPlan(items, { action, folder:target });
  const rejects = promise => promise.then(() => false, () => true);
  check(!(await plan('backup', [])).length && !(await plan('backup', [{libraryID:-1}])).length,
    'HB01', '未选附件或非个人库不会扩大备份范围');
  const edited = a.text + '\nUser edit';
  await IOUtils.writeUTF8(a.path, edited);
  const rows = await plan('backup', [a.md, b.md, a.source]);
  check(rows.length === 2 && rows[0].versions === 2 && rows.every(r => r.ready && r.images === 1)
    && rows[0].target !== rows[1].target && !(await IOUtils.getChildren(folder)).length,
    'HB02', '同名不同附件分开，预览记录未保存的外部编辑，尚未创建备份');
  const first = rows[0];
  const counts = [];
  for (const row of rows) counts.push(await applyHistoryBackup(row));
  const files = await IOUtils.getChildren(first.target);
  const size = (await Promise.all(files.map(file => IOUtils.stat(file)))).reduce((n, info) => n + info.size, 0);
  check(counts.join() === '2,1' && files.length === 5 && size === first.bytes
    && !(await IOUtils.readUTF8(PathUtils.join(first.target, 'index.json'))).includes(root),
    'HB03', '批量备份，图片按摘要去重，空间统计与实际文件字节数一致');
  check(await rejects(applyHistoryBackup(first)) && !(await plan('import'))[0].ready,
    'HB04', '同名目录禁止覆盖，已存在的版本不重复导入');
  const doc = await reviewDocument([a.md]);
  await IOUtils.move(historyPath(doc), PathUtils.join(root, 'moved-private-history'), { noOverwrite:true });
  const [restore] = await plan('import', [a.md], first.target);
  const index = PathUtils.join(first.target, 'index.json');
  const original = await IOUtils.readUTF8(index), manifest = JSON.parse(original);
  const image = PathUtils.join(first.target, 'blob-' + manifest.items[0].files[0].digest);
  await IOUtils.writeUTF8(image, 'corrupt');
  check(restore.ready && restore.versions === 2 && await rejects(applyHistoryBackup(restore))
    && !(await plan('import'))[0].ready && !(await versionEntries(doc)).length,
    'HB05', '预览后图片损坏，执行与重新预览均拒绝且不写入历史');
  await IOUtils.writeUTF8(image, 'synthetic image');
  await IOUtils.writeUTF8(index, original + ' ');
  check(!(await plan('import'))[0].ready, 'HB06', '索引摘要不匹配不能恢复');
  manifest.items[0].files[0].digest = '../outside';
  const invalid = JSON.stringify(manifest);
  const seal = PathUtils.join(first.target, 'index.sha256');
  await IOUtils.writeUTF8(index, invalid);
  await IOUtils.writeUTF8(seal, historyHash(invalid));
  check(!(await plan('import'))[0].ready, 'HB07', '修改索引及摘要也不能使用越界路径');
  await IOUtils.writeUTF8(index, original);
  await IOUtils.writeUTF8(seal, historyHash(original));
  await IOUtils.writeUTF8(a.sourcePath, 'changed original');
  check(!(await plan('import'))[0].ready && await rejects(applyHistoryBackup(restore)),
    'HB08', '原始 PDF 已变化时阻止导入');
  await IOUtils.writeUTF8(a.sourcePath, 'synthetic-1');
  const newer = edited + '\nCurrent local version';
  await IOUtils.writeUTF8(a.path, newer);
  check(await rejects(applyHistoryBackup(restore)), 'HB09', '预览后外部编辑使旧导入计划失效');
  const current = await reviewDocument([a.md]);
  const local = await recordVersion(current, {operation:'manual'});
  const [merge] = await plan('import');
  const added = await applyHistoryBackup(merge);
  const merged = await versionEntries(current);
  check(added === 2 && merged.length === 3 && merged.some(e => e.id === local.id)
    && await IOUtils.readUTF8(a.path) === newer && !(await plan('import'))[0].ready,
    'HB10', '只合并缺少的历史，保留本机版本和当前正文');
  const fromBackup = merged.find(e => e.hash === historyHash(edited));
  const saved = await readVersion(current, fromBackup);
  check(saved.text === edited && saved.files.length === 1 && await IOUtils.readUTF8(saved.files[0].file) === 'synthetic image',
    'HB11', '恢复后的历史正文与图片可独立读取');
  const [pending] = await plan('backup');
  const originalCheck = checkBackup;
  try {
    checkBackup = async () => { throw new Error('interrupted'); };
    check(await rejects(applyHistoryBackup(pending)) && !await IOUtils.exists(pending.target),
      'HB12', '发布前中断不产生看似完整的备份');
  }
  finally { checkBackup = originalCheck; }
  const [temp] = await plan('cleanup');
  const changed = temp.files[0], bytes = await IOUtils.read(changed);
  await IOUtils.writeUTF8(changed, 'manual temporary edit');
  check(temp.ready && temp.bytes === pending.bytes && await rejects(applyHistoryBackup(temp)),
    'HB13', '清理空间与暂存大小一致，修改后拒绝清理');
  await IOUtils.write(changed, bytes);
  const attached = await Zotero.Attachments.linkFromFile({file:changed, contentType:'application/octet-stream'});
  check(!(await plan('cleanup'))[0].ready && await rejects(applyHistoryBackup(temp)),
    'HB14', '暂存副本被引用时阻止清理');
  const elsewhere = PathUtils.join(root, 'other-backup.bin');
  await IOUtils.writeUTF8(elsewhere, 'unrelated');
  await attached.relinkAttachmentFile(elsewhere);
  check(await applyHistoryBackup((await plan('cleanup'))[0]) === temp.files.length
    && !(await plan('cleanup')).length && await IOUtils.exists(first.target)
    && await IOUtils.readUTF8(a.path) === newer && (await versionEntries(current)).length === 3,
    'HB15', '只删除已核对、未关联且原历史仍完整的临时文件');
}
