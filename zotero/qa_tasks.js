// Disposable Zotero profile, synthetic attachments, and an in-memory service.
async function qaTasks(window, root, check) {
  const pane = window.ZoteroPane;
  const saved = { taskRequest, run, busy, confirm: window.confirm, selection: pane.getSelectedItems };
  const get = name => window.document.getElementById('mt-' + name);
  const button = (id, action) => get('jobs').querySelector('[data-job="' + id + '"][data-action="' + action + '"]');
  const s = {
    server_version: '1.12.0', mode: '单实例', strategy: 'balanced', remaining_seconds: 32, calibration: 'idle',
    memory: { total_mib: 32000, free_mib: 25000, worker_mib: 2222 }, verified_modes: ['shared']
  };
  const health = { engine: 'lmdeploy', scheduler: s };
  const path = PathUtils.join(root, '待处理 1.pdf');
  const jobs = [
    { id:'a', path, provider:'local', status:'queued', position:3, estimate_seconds:7, pages:4 },
    { id:'b', path, provider:'local', status:'done', seconds:2, pages:4, speed:2, can_force:true },
    { id:'c', path, provider:'cloud', status:'error', error:'<b>failed</b>', can_retry:true },
    { id:'d', path, provider:'cloud', status:'error', review_required:true, can_retry:true },
    { id:'e', path, provider:'cloud', status:'error', poll_only:true, can_retry:true },
    { id:'f', path, provider:'local', status:'error', can_retry:true }
  ];
  const posts = [], batches = [];
  let agree = false, prompt, error = false;
  const wait = async test => {
    for (let n=0; n<150; n++) {
      if (test()) return;
      await Zotero.Promise.delay(20);
    }
    throw new Error('Task Center timeout');
  };
  const idle = () => wait(() => taskDialog?.getAttribute('aria-busy') === 'false');
  const click = async node => { node.click(); await idle(); };
  const close = async () => {
    taskDialog?.close();
    await wait(() => !taskDialog);
  };
  try {
    busy = true;
    window.confirm = text => { prompt = text; return agree; };
    run = async (_, files, action) => { batches.push({ files, action }); };
    taskRequest = async (route, body) => {
      if (error) throw new Error('synthetic outage');
      if (!body) {
        if (route === '/jobs') return { jobs };
        if (route === '/health') return health;
        throw new Error('Unexpected task endpoint');
      }
      posts.push({ route, ...body });
      if (body.action === 'configure') {
        for (const key of ['strategy','adaptive_idle','simulation_link']) if (key in body) s[key] = body[key];
      }
      if (['pause','release','resume'].includes(body.action)) s.paused = body.action !== 'resume';
      if (body.action === 'prewarm') s.prewarm = 'running';
      if (body.action === 'release' && s.prewarm === 'running') s.prewarm = 'cancelled';
      if (body.action === 'calibrate') s.calibration = 'running';
      if (body.action === 'cancel_calibration') s.calibration = 'cancelled';
    };
    const dialog = showTaskCenter(window);
    await idle();
    check(dialog === showTaskCenter(window) && dialog.open && get('jobs').children.length === 6
      && get('stats').textContent.includes('25000') && get('stats').textContent.includes('32 秒')
      && get('jobs').textContent.includes('#3') && get('jobs').textContent.includes('2.00 页/秒'),
      'T01', '批处理中可查看任务、页数、速度、排队和显存，同一窗口只创建一次');
    check(!get('jobs').querySelector('b') && get('jobs').textContent.includes('<b>failed</b>')
      && !button('d','retry') && get('jobs').textContent.includes('核对'), 'T02', '纯文本显示失败原因，云端未知结果不允许重传');
    await click(button('a','promote'));
    await click(button('a','cancel'));
    await click(button('f','retry'));
    check(posts.map(p => p.route).join() === '/jobs/a/promote,/jobs/a/cancel,/jobs/f/retry', 'T03', '置顶、取消、失败重试准确对应任务');
    await click(button('b','reprocess'));
    await click(button('c','retry'));
    check(posts.length === 3 && prompt.includes(path) && prompt.includes('额度'), 'T04', '拒绝覆盖或云端重试后不提交');
    agree = true;
    await click(button('b','reprocess'));
    await click(button('c','retry'));
    check(posts.at(-2).route === '/jobs/b/reprocess' && posts.at(-1).route === '/jobs/c/retry'
      && posts.at(-1).confirm_cloud && posts.at(-1).path === path && posts.at(-1).poll_only === false, 'T05', '重新识别需确认，云端操作绑定具体路径');
    await click(button('e','retry'));
    check(prompt.includes('不重新上传') && posts.at(-1).route === '/jobs/e/retry' && posts.at(-1).poll_only === true,
      'T06', '有云端回执时明确提示并只授权查询');
    for (const id of ['pause','resume','release','resume']) await click(get(id));
    get('strategy').value = 'simulation';
    get('strategy').dispatchEvent(new window.Event('change'));
    await idle();
    check(posts.slice(-5).map(p => p.action).join() === 'pause,resume,release,resume,configure'
      && s.strategy === 'simulation', 'T07', '本地队列控制、释放与策略切换');
    agree = false;
    await click(get('calibrate'));
    check(prompt.includes('合成 PDF') && s.calibration === 'idle', 'T08', '未确认时不校准');
    agree = true;
    await click(get('calibrate'));
    await click(get('cancel_calibration'));
    check(s.calibration === 'cancelled' && get('calibration').textContent.includes('shared'), 'T09', '校准可取消，显示验证通过的并发模式');
    busy = false;
    check(get('tuning').hidden, 'T15', '旧服务隐藏新增 GPU 控制');
    Object.assign(s, { server_version:'2.6.1', prewarm:'idle', strategy:'balanced', external_compute:true, simulation_link:false,
      adaptive_idle:false, effective_idle_seconds:300, workers:[], simulation_active:false });
    Object.assign(s.memory, { peak_worker_mib:9600, min_free_mib:12055 });
    Object.assign(jobs[1], { cold:true, wait_seconds:1.25, estimate_seconds:3 });
    jobs.push({ id:'g', provider:'local', status:'done', cached:true, seconds:77, pages:4, speed:88, wait_seconds:2 });
    await click(get('refresh'));
    check(!get('tuning').hidden && !get('simulation').checked && !get('adaptive').checked &&
      get('stats').textContent.includes('9600') && get('stats').textContent.includes('12055'),
      'T16', '本地版新增开关默认关闭，分列本次会话显存峰值和最低可用显存');
    const times = get('jobs').children[1].cells;
    check(times[1].textContent.includes('冷启动') && times[3].textContent === '1.25 秒' &&
      times[4].textContent === '3 秒' && times[5].textContent === '2 秒' && times[6].textContent.includes('0.50 秒/页'),
      'T17', '冷启动、等待、预估、实耗和单页用时分别展示');
    check([...get('jobs').lastElementChild.cells].slice(3,7).every(cell => cell.textContent === '—'),
      'T18', '缓存命中不沿用历史耗时和速度');
    await click(get('simulation'));
    await click(get('adaptive'));
    check(posts.at(-2).simulation_link === true && posts.at(-1).adaptive_idle === true &&
      !('simulation_link' in posts.at(-1)) && s.strategy === 'balanced', 'T19', '两个开关仅提交改动字段，不覆盖当前策略');
    check(get('prewarm').disabled, 'T20', '已有本地任务时不允许额外预热');
    jobs[0].status = 'done';
    await click(get('refresh'));
    agree = false;
    const before = posts.length;
    await click(get('prewarm'));
    check(posts.length === before && prompt.includes('合成') && prompt.includes('显存'), 'T21', '拒绝预热时不提交请求');
    agree = true;
    await click(get('prewarm'));
    check(posts.at(-1).action === 'prewarm' && get('prewarm').disabled && get('readiness').textContent.includes('预热中'),
      'T22', '显式预热并跟踪预热阶段，禁止重复提交');
    await click(get('release'));
    check(s.paused && get('prewarm').disabled && get('readiness').textContent.includes('已取消'),
      'T23', '释放 GPU 会取消预热并保留暂停');
    s.simulation_active = true;
    s.memory.compute_mib = 6200;
    s.reason = '检测到其他计算任务占用显存，暂停调度';
    await click(get('refresh'));
    check(get('readiness').textContent.includes('6200') && get('prewarm').disabled && s.paused &&
      get('simulation').parentNode.textContent.includes('为其他本地模型让出显存') &&
      get('strategy').options[3].textContent === '显存优先',
      'T24', '其他计算进程压力期间仅显示汇总，保留手动暂停');
    s.reason = '';
    s.simulation_active = false;
    s.effective_idle_seconds = 450;
    await click(get('refresh'));
    check(s.paused && get('readiness').textContent.includes('450') && posts.at(-1).action === 'release',
      'T25', '稳定后展示当前生效的保温时间，不自动继续手动暂停');
    await click(get('resume'));
    await IOUtils.writeUTF8(path, '%PDF-1.4 synthetic');
    const file = await Zotero.Attachments.linkFromFile({ file:path, contentType:'application/pdf' });
    pane.getSelectedItems = () => [file, file];
    get('scan').click();
    await wait(() => !get('scan').disabled);
    check(get('files').children.length === 1 && batches.length === 0, 'T10', '按所选附件扫描去重，不自动提交');
    await click(get('local'));
    check(batches.length === 1 && batches[0].action === 'recognize' && batches[0].files[0].id === file.id,
      'T11', '仅把勾选的本机文件交给已有本地识别流程');
    health.engine = 'cloud';
    await click(get('refresh'));
    check(get('gpu').hidden && get('tuning').hidden && get('local').disabled && !get('cloud').disabled,
      'T12', '轻量版不显示 GPU 控制，不自动切换上传');
    const count = posts.length;
    error = true;
    await click(get('refresh'));
    check(get('status').dataset.error === 'true' && posts.length === count && !get('jobs').childElementCount,
      'T13', '断线禁用旧操作，不自动重试');
    error = false;
    await close();
    Zotero.Prefs.set('mineruLocal.language', 'en');
    showTaskCenter(window);
    await idle();
    check(get('title').textContent === 'MinerU Task Center' && get('jobs').textContent.includes('Check cloud job')
      && get('close').textContent === 'Close', 'T14', '任务历史与操作支持英文');
    health.engine = 'lmdeploy';
    s.prewarm = 'ready';
    s.workers = [{ state:'空闲', slot:1 }];
    s.reason = '等待其他计算任务的显存占用稳定';
    s.memory.compute_mib = null;
    await click(get('refresh'));
    check(get('readiness').textContent.includes('Ready') && get('jobs').textContent.includes('0.50 s/page') &&
      get('stats').textContent.includes('stabilize') && !/[\u4e00-\u9fff]/.test(get('readiness').textContent),
      'T26', '英文显示模型就绪、等待原因和实测速度');
    check(get('readiness').textContent.includes('unavailable') && get('strategy').options[3].textContent==='VRAM first'
      && get('simulation').parentNode.textContent.includes('Yield VRAM to other local models'), 'T28',
      '无法归属的计算显存不显示为零或其他应用占用');
    s.server_version = '3.0.0';
    delete s.external_compute;
    s.memory.simulation_mib = 9999;
    await click(get('refresh'));
    check(get('simulation').disabled && !get('legacy-off').hidden && get('readiness').textContent.includes('2.6.1')
      && !get('readiness').textContent.includes('9999'), 'T29', '旧服务不能误用新开关或旧进程读数');
    await click(get('legacy-off'));
    const afterDisable = posts.length;
    await click(get('simulation'));
    check(posts.length === afterDisable && posts.at(-1).simulation_link === false && get('legacy-off').hidden &&
      get('simulation').disabled, 'T30', '只能显式关闭旧版联动，不能再次开启');
    s.server_version = '2.3.0';
    jobs[1].candidate = 'test.md';
    await click(get('refresh'));
    agree = true;
    await click(button('b','reprocess'));
    check(posts.at(-1).candidate_only === true && !!button('b','compare') &&
      prompt.includes('candidate only'), 'T27', '新版服务单独暂存候选，确认前不覆盖正文');
  }
  finally {
    ({ taskRequest, run, busy } = saved);
    pane.getSelectedItems = saved.selection;
    window.confirm = saved.confirm;
    Zotero.Prefs.set('mineruLocal.language', 'zh-CN');
    await close();
  }
}
