// No notebook calls. The user profile is never used for these failure injections.
async function qaSync(window, root, check) {
  if (PathUtils.profileDir !== PathUtils.join(root, 'profile')) throw new Error('Unexpected profile');
  const originalFile = syncFile;
  syncFile = () => PathUtils.join(PathUtils.profileDir, 'qa-sync.json');
  const rejects = async promise => {
    try { await promise; }
    catch { return true; }
    return false;
  };
  try {
    const path = PathUtils.join(root, '同步 测试.md');
    await IOUtils.writeUTF8(path, 'abc');
    const digest = await syncFileHash(path);
    check(digest === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      'Y01', '中文空格路径校验 SHA-256');
    const bytes = new Uint8Array(4 * 1024 * 1024 + 7);
    bytes[bytes.length - 1] = 57;
    await IOUtils.write(path, bytes);
    const updated = await syncFileHash(path);
    check(updated === installerHash(bytes) && updated !== digest, 'Y02', '分块摘要包含末尾字节');
    const account = 'a'.repeat(64), other = 'b'.repeat(64);
    const book = 'aaabbbbb-1111-4111-8111-000000000001', second = book.slice(0, -1) + '2';
    const title = '私有 合成.md', key = '1_ABCD1234', collection = '1_EFGH1234';
    const entry = { account, book, key, title, digest, format: 'md', path, secret: 'do-not-store' };
    const remote = [{ id: 'remote1', title, status: 2 }];
    let db = await loadNotebookSync();
    await Promise.all([bindNotebook(db, account, collection, book), bindNotebook(db, other, collection, second)]);
    db = await loadNotebookSync();
    check(syncBinding(db, account, collection) === book && syncBinding(db, other, collection) === second
      && !syncBinding(db, account, '2_EFGH1234'), 'Y03', '分类绑定按账号与文库隔离，并发保存不丢记录');
    await bindNotebook(db, other, collection, '');
    check(!syncBinding(db, other, collection) && syncBinding(db, account, collection) === book,
      'Y04', '解绑不影响其他账号');
    check(syncPreview(db, entry, []) === 'new' && syncPreview(db, entry, null) === 'unknown',
      'Y05', '区分无来源和列表查询失败');
    await recordNotebookSync(db, entry, 'unknown');
    db = await loadNotebookSync();
    check(syncPreview(db, entry, remote) === 'unknown' && await rejects(recordNotebookSync(db, entry, 'unknown')),
      'Y06', '中断后仍保留未决状态并阻止重复提交');
    await recordNotebookSync(db, entry, 'failed');
    check(syncPreview(db, entry, []) === 'failed', 'Y07', '确认失败的来源可以单独重试');
    await recordNotebookSync(db, entry, 'unknown');
    check(await rejects(recordNotebookSync(db, entry, 'done', '   ')), 'Y08', '缺少有效来源 ID 不能判定成功');
    await recordNotebookSync(db, entry, 'done', 'remote1');
    db = await loadNotebookSync();
    const preview = (diff, sources = remote) => syncPreview(db, { ...entry, ...diff }, sources);
    check(preview({}) === 'duplicate' && preview({ key: '2_ABCD1234' }) === 'duplicate'
      && await rejects(recordNotebookSync(db, entry, 'unknown')), 'Y09', '同一内容跨文库或分类仅上传一次');
    check(preview({ account: other }) === 'new' && preview({ book: second }) === 'new'
      && preview({ format: 'pdf' }) === 'new', 'Y10', '账号、目标、格式独立去重');
    check(preview({ digest: updated }) === 'changed' && preview({ digest: updated, key: '1_WXYZ5678' }) === 'new',
      'Y11', '区分原附件编辑和重名的新附件');
    check(preview({}, []) === 'unknown' && preview({}, [{ ...remote[0], title: 'renamed' }]) === 'unknown'
      && preview({}, [{ ...remote[0], status: 5 }]) === 'unknown'
      && preview({ digest: updated }, []) === 'unknown', 'Y12', '远端缺失、改名或仍在处理时无法确认');
    check(syncTargets(db, account, key).join() === book && !syncTargets(db, other, key).length,
      'Y13', '既有目标仅向当前账号展示');
    const saved = await IOUtils.readUTF8(syncFile());
    check(!saved.includes(title) && !saved.includes('同步 测试') && !saved.includes('do-not-store')
      && !await IOUtils.exists(syncFile() + '.tmp'), 'Y14', '原子记录无标题、路径或额外字段');
    check(await rejects(bindNotebook(db, 'synthetic@example.invalid', collection, book)),
      'Y15', '拒绝写入明文账号');
    await IOUtils.writeUTF8(syncFile(), '{');
    check(await rejects(loadNotebookSync()) && await rejects(bindNotebook(db, account, collection, second))
      && await IOUtils.readUTF8(syncFile()) === '{', 'Y16', '损坏记录不会被静默清空或覆盖');
  }
  finally { syncFile = originalFile; }
}
