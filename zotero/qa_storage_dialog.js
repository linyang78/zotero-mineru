// UI contract only. All file operations and prompts below use local test doubles.
async function qaStorageDialog(window, root, check) {
  const pane = window.ZoteroPane;
  const saved = { storagePlan, applyStorage, chooseExportFolder, busy, confirm:window.confirm, selection:pane.getSelectedItems };
  const previous = { storageFolder:setting('storageFolder'), storageMode:setting('storageMode') };
  const get = id => window.document.getElementById('ms-' + id);
  let accept = false, prompt, items = [], plans = [], actions = [];
  const change = (id, value) => {
    get(id).value = value;
    get(id).dispatchEvent(new window.Event('change'));
  };
  const wait = async test => {
    for (let n=0;n<200;n++) {
      if (test()) return;
      await Zotero.Promise.delay(20);
    }
    throw new Error('Storage dialog timeout');
  };
  const idle = () => wait(() => storageDialog?.getAttribute('aria-busy') !== 'true');
  const click = async id => { get(id).click(); await idle(); };
  const close = async () => { storageDialog?.close(); await wait(() => !storageDialog); };
  try {
    pane.getSelectedItems = () => items;
    chooseExportFolder = async () => root;
    window.confirm = message => { prompt = message; return accept; };
    const rows = [
      { name:'<i>合成文档</i>', path:'a.md', target:'b.md', bytes:2048, images:2, issues:[], ready:true },
      { name:'missing', path:'c.md', target:'', bytes:0, images:0, issues:['原文已变化','缺图'], ready:false },
      { name:'edited', path:'d.md', target:'e.md', bytes:1024, images:1, issues:['人工编辑'], ready:true }
    ];
    storagePlan = async (selection, options) => { plans.push({ selection, ...options }); return rows; };
    applyStorage = async row => {
      actions.push(row.name);
      if (row.name === 'edited') throw new Error('目标已变化');
      return true;
    };
    const dialog = showStorageDialog(window);
    check(dialog.open && dialog === showStorageDialog(window) && !plans.length && get('apply').disabled,
      'D01', '打开存储管理不扫描、不修改附件');
    await click('scan');
    check(!plans.length && get('status').dataset.error === 'true', 'D02', '未选条目不会扩大范围至全部文库');
    items = [{ id:1 }];
    await click('scan');
    check(plans.at(-1).selection.length === 1 && get('summary').textContent.includes('3.0 KiB')
      && get('summary').textContent.includes('3 幅图') && get('files').textContent.includes('原文已变化')
      && !get('files').querySelector('i') && get('all').disabled, 'D03', '只读检查显示空间、配图、异常，标题作纯文本显示');
    change('default','custom');
    await click('default-browse');
    await click('save');
    check(setting('storageMode') === previous.storageMode && !actions.length && prompt.includes(root), 'D04', '取消默认位置不改设置');
    accept = true;
    await click('save');
    check(setting('storageMode') === 'custom' && setting('storageFolder') === root && !actions.length, 'D05', '保存自定义目录不迁移现有文档');
    change('action','custom');
    await click('scan');
    get('all').click();
    check(plans.at(-1).folder === root && get('files').querySelectorAll('input:checked').length === 2,
      'D06', '全选只包括可执行条目');
    change('scope','library');
    check(!get('files').childElementCount && get('apply').disabled, 'D07', '修改范围使旧预览失效');
    await click('scan');
    get('all').click();
    accept = false;
    await click('apply');
    check(!plans.at(-1).selection.length && !actions.length && !get('apply').disabled, 'D08', '明确选择个人文库后可取消批量操作');
    accept = true;
    await click('apply');
    check(actions.length === 2 && !actions.includes('missing') && get('status').textContent.includes('失败 1')
      && get('files').textContent.includes('目标已变化') && get('apply').disabled && !busy, 'D09', '操作失败单列原因，禁止重复执行旧计划');
    change('default','internal');
    await click('save');
    check(prompt.includes('同步') && prompt.includes('个人文库') && setting('storageMode') === 'internal', 'D10', '启用内部存储前说明同步风险');
    change('action','internal');
    await click('scan');
    get('all').click();
    accept = false;
    await click('apply');
    check(prompt.includes('跨设备') && actions.length === 2, 'D11', '迁移前明确提示图片同步尚未验证，拒绝后保留原件');
    change('action','repair');
    await click('browse');
    await click('scan');
    check(plans.at(-1).action === 'repair' && plans.at(-1).folder === root && !actions.includes('missing'),
      'D12', '显式指定修复搜索目录');
    change('action','rollback');
    await click('scan');
    get('all').click();
    let release;
    applyStorage = async row => { actions.push(row.name); return new Promise(resolve => { release = resolve; }); };
    accept = true;
    get('apply').click();
    await wait(() => release);
    get('close').click();
    release(true);
    await idle();
    check(!busy && actions.length === 3 && get('status').textContent.includes('未执行 1'),
      'D13', '回退中停止后续任务，当前操作完成才释放锁');
    change('action','cleanup');
    await click('scan');
    get('files').querySelector('input').click();
    applyStorage = async row => { actions.push(row.name); return 2; };
    await click('apply');
    check(prompt.includes('无法撤销') && plans.at(-1).action === 'cleanup' && actions.length === 4 &&
      get('status').textContent.includes('删除文件 2'), 'D14', '仅清理预览后用户勾选并确认的临时项');
    await close();
    Zotero.Prefs.set('mineruLocal.language', 'en');
    showStorageDialog(window);
    change('action','internal');
    check(get('heading').textContent === 'MinerU Markdown Storage' && get('guide').textContent.includes('file sync') &&
      get('close').textContent === 'Close', 'D15', '英文说明与同步提示');
  }
  finally {
    await close();
    ({ storagePlan, applyStorage, chooseExportFolder, busy } = saved);
    pane.getSelectedItems = saved.selection;
    window.confirm = saved.confirm;
    for (const [name,value] of Object.entries(previous)) Zotero.Prefs.set('mineruLocal.' + name, value);
    Zotero.Prefs.set('mineruLocal.language', 'zh-CN');
  }
}
