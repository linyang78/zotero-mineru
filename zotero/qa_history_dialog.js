async function qaHistoryDialog(window, root, check) {
  const saved = { selection, reviewDocument, listVersions, recordVersion, versionChanged, readVersion,
    restoreVersion, historyBackupPlan, applyHistoryBackup, chooseExportFolder, busy, confirm:window.confirm };
  const get = id => window.document.getElementById('mh-' + id);
  const idle = async () => {
    for (let i=0; i<200; i++) {
      if (!historyDialog || historyDialog.getAttribute('aria-busy') === 'false') return;
      await Zotero.Promise.delay(20);
    }
    throw new Error('History dialog timeout');
  };
  const click = async id => { get(id).click(); await idle(); };
  const select = async (id, value) => {
    get(id).value = value;
    get(id).dispatchEvent(new window.Event('change'));
    await idle();
  };
  const close = async () => {
    historyDialog?.close();
    for (let i=0;historyDialog && i<200;i++) await Zotero.Promise.delay(10);
  };
  const md = { key:'SAMPLE01', libraryID:Zotero.Libraries.userLibraryID,
    getField:()=> 'MinerU Markdown [SAMPLE02] Test <em>.pdf', isStoredFileAttachment:()=>false };
  const versions = ['manual','formula','baseline','legacy'].map((operation,i) => ({
    operation, id:String(i+1).repeat(32), time:Date.now()-1000*i, hash:String(i+1).repeat(64),
    digest:String(i+1).repeat(64), sourceHash:'a'.repeat(64), tier:'advanced', provider:'local',
    model:'synthetic', pages:i===1?[2,2]:null, images:0, missing:i===3?1:0
  }));
  const rows = [
    { name:'Test <script>', path:PathUtils.join(root,'one'), target:'target1', versions:3, bytes:1024, images:2, issues:[], ready:true },
    { name:'Rejected', path:PathUtils.join(root,'two'), target:'target2', versions:1, bytes:256, images:0, issues:['bad hash'], ready:false }
  ];
  let current = versions[0], accepted = false, conflict = false, problem, ask;
  const restores = [], scans = [], applied = [];
  try {
    window.confirm = message => { ask = message; return accepted; };
    selection = items => items;
    reviewDocument = async ([item]) => ({ md:item, sourceHash:'a'.repeat(64), hash:current.hash, problem });
    listVersions = async () => versions;
    versionChanged = async (_, entry) => current.digest !== entry.digest;
    recordVersion = async () => current;
    readVersion = async (_, entry) => ({
      text:'<script>plain</script>\nMath ' + entry.operation + '\nend', entry, map:null,
      files:[], missing:entry.missing ? ['images/lost.png'] : []
    });
    restoreVersion = async (_, entry) => {
      if (conflict) throw new Error('Synthetic conflict');
      restores.push(entry);
      current = { ...entry, operation:'restore', id:'b'.repeat(32), time:Date.now() };
      versions.unshift(current);
    };
    chooseExportFolder = async () => root;
    historyBackupPlan = async (items, options) => { scans.push({items, ...options}); return rows; };
    applyHistoryBackup = async row => { applied.push(row); return 3; };
    const dialog = showHistory(window,[md]);
    await idle();
    check(dialog.open && get('before').value === versions[0].id && get('after').value === versions[1].id &&
      get('left').textContent.includes('manual') && get('right').textContent.includes('formula') &&
      !dialog.querySelector('script,em') && dialog.querySelector('mark'), 'HD01', '默认对比最新版与上一版，内容按纯文本显示');
    await select('before', versions[1].id);
    await select('after', versions[2].id);
    check(get('right').textContent.includes('baseline') && get('left').textContent.includes('formula') &&
      get('right-meta').textContent.includes('基线'), 'HD02', '可任选两个版本并明确旧稿基线');
    await select('after', versions[3].id);
    check(get('restore').disabled && get('right-meta').textContent.includes('缺图'), 'HD03', '旧撤销版本缺图时禁止恢复');
    const target = versions[2];
    await select('after', target.id);
    await click('restore');
    check(!restores.length && ask.includes('Test <em>.pdf'), 'HD04', '恢复确认包含目标文档，拒绝后不写回');
    accepted = conflict = true;
    await click('restore');
    check(!restores.length && get('status').textContent.includes('conflict') && !busy, 'HD05', '并发编辑产生冲突时不覆盖');
    conflict = false;
    await select('after', target.id);
    await click('restore');
    check(restores[0] === target && get('before').value === current.id && !busy,
      'HD06', '恢复右侧指定版本，成功后重新载入新版本');
    await click('batch');
    await click('browse');
    await click('scan');
    check(scans[0].action === 'backup' && scans[0].folder === root && scans[0].items[0] === md &&
      !applied.length && !get('files').querySelector('script'), 'HD07', '备份只预览当前选择，不解释文件名中的标记');
    await click('all');
    check(get('files').querySelectorAll('input:checked').length === 1 && get('count').textContent.includes('KiB'),
      'HD08', '显示选中数据量，不选择校验失败的行');
    accepted = false;
    await click('apply');
    check(!applied.length, 'HD09', '取消备份确认不写文件');
    accepted = true;
    await click('apply');
    check(applied.length === 1 && applied[0] === rows[0] && get('apply').disabled, 'HD10', '只处理确认项，旧预览不能重复执行');
    for (const action of ['import','cleanup']) {
      await select('action',action);
      await click('browse');
      await click('scan');
      await click('all');
      await click('apply');
      check(scans.at(-1).action === action && ask.includes(action === 'import' ? '正文' : '无法撤销') && restores.length === 1,
        action === 'import' ? 'HD11':'HD12', '导入与清理均需独立确认，均不替换正文');
    }
    await close();
    problem = 'Changed original';
    Zotero.Prefs.set('mineruLocal.language','en');
    showHistory(window,[md]);
    await idle();
    check(get('restore').disabled && get('title').textContent.includes('Version History') &&
      get('batch').textContent.includes('Backup'), 'HD13', '英文历史界面在原件变化时阻止恢复');
  }
  finally {
    await close();
    ({ selection, reviewDocument, listVersions, recordVersion, versionChanged, readVersion,
      restoreVersion, historyBackupPlan, applyHistoryBackup, chooseExportFolder, busy } = saved);
    window.confirm = saved.confirm;
    Zotero.Prefs.set('mineruLocal.language','zh-CN');
  }
}
