// Only exercise the settings workflow. The real installer uses separate transport checks.
async function qaComponents(get, w, check, waitFor) {
  const root = PathUtils.join(fixture.root, '组件 测试');
  const cli = PathUtils.join(root, 'Scripts', 'nlm.exe');
  const original = { request, nvidiaDriver, findCLI, runComponentAction, cancelComponentAction };
  const choose = (id, value) => {
    get(id).value = value;
    get(id).dispatchEvent(new w.Event('change'));
  };
  async function preview() {
    get('detect').click();
    await waitFor(() => !get('detect').disabled, 'preview');
    return get('preview').textContent;
  }
  let driver = '581.10', calls = 0, executed = 0, cancel;
  try {
    request = async () => null;
    findCLI = async () => '';
    nvidiaDriver = async () => { calls++; return driver; };
    runComponentAction = async (options, update) => {
      executed++;
      update({ step: 'notebook' });
      return new Promise(resolve => { cancel = () => resolve({ ok: false, step: 'cancelled' }); });
    };
    cancelComponentAction = async () => cancel();
    choose('root', root);
    choose('plan', 'full');
    const fresh = await preview();
    check(fresh.includes('21 GiB') && fresh.includes('Hugging Face') && fresh.includes(NLM_VERSION)
      && !get('confirm').disabled && !await IOUtils.exists(root) && !executed && !setting('root'),
      'P01', '合成全新环境预览包含完整计划，不下载、不写文件或偏好');
    driver = '571.10';
    choose('source', 'modelscope');
    check(get('confirm').disabled && (await preview()).includes('ModelScope') && get('confirm').disabled,
      'P02', '输入变化使旧计划失效，不兼容驱动禁止安装');
    driver = '';
    choose('plan', 'local');
    check((await preview()).includes('580') && get('confirm').disabled,
      'P03', '无显卡时提示要求并保留 CLI 选择');
    choose('plan', 'notebook');
    const only = await preview();
    check(only.includes('1 GiB') && !only.includes('PyTorch') && !get('confirm').disabled && calls === 3,
      'P04', 'CLI 方案跳过驱动检测、模型与 GPU 环境');
    get('confirm').click();
    await waitFor(() => cancel && !get('cancel').disabled, 'mock component install');
    get('cancel').click();
    await waitFor(() => get('progress').textContent.includes('已取消'), 'mock component cancellation');
    check(executed === 1 && !setting('root') && !setting('path') && get('confirm').disabled,
      'P05', '取消后不登记组件，不重复执行');
    await IOUtils.makeDirectory(PathUtils.parent(cli), { createAncestors: true });
    await IOUtils.writeUTF8(cli, 'synthetic, never execute');
    const dist = PathUtils.join(root, 'Lib', 'site-packages', 'notebooklm_mcp_cli-' + NLM_VERSION + '.dist-info');
    await IOUtils.makeDirectory(dist, { createAncestors: true });
    await IOUtils.writeUTF8(PathUtils.join(dist, 'METADATA'), 'Version: ' + NLM_VERSION + '\r\n');
    findCLI = async () => cli;
    const existing = await preview();
    get('confirm').click();
    check(existing.includes('复用 CLI') && setting('path') === cli && executed === 1,
      'P06', '只读外部 CLI 版本，复用时跳过下载与安装器');
    const both = componentPlan({ root, action: 'install', plan: 'full' }, {
      active: {}, serviceOK: true, serviceVersion: '1.8.0', cli, cliVersion: NLM_VERSION
    });
    check(both.reuseOnly && !both.blocked && both.text.includes('0 GiB') && !both.text.includes('PyTorch'),
      'P07', '已有兼容服务和 CLI 无需下载 GPU 包');
    choose('action', 'uninstall');
    await preview();
    check(get('confirm').disabled && await IOUtils.exists(cli), 'P08', '禁止卸载不受托管的程序');
    const options = { root, action: 'update', plan: 'local', source: 'huggingface' };
    const current = { active: { service: root, apiVersion: 1, modelVersion: MODEL_VERSION },
      driver: '581.10', models: true, switching: true, serviceVersion: COMPONENT_VERSION, serviceOK: true };
    const plan = health => componentPlan(options, { ...current, health });
    check(get('versions').textContent.includes('XPI ' + COMPONENT_VERSION) &&
      get('versions').textContent.includes(MODEL_VERSION) && get('versions').textContent.includes(NLM_VERSION)
      && plan({ api_version: 1, idle: true, clients: 0 }).text.includes('候选服务'),
      'P09', '分别显示插件、服务、模型、CLI 版本和更新确认信息');
    check(plan({ idle: true }).blocked && plan({ idle: true }).text.includes('stop.cmd')
      && plan({ api_version: 1, idle: false }).blocked && plan({ api_version: 1, idle: true, clients: 1 }).blocked,
      'P10', '旧服务须手动停止，有任务或活动客户端时不能切换服务');
    check(componentPlan({ ...options, action: 'install' }, { ...current, active: { apiVersion: 2, service: root } }).blocked,
      'P11', '不复用不兼容 API 的托管服务');
    choose('action', 'install');
    choose('plan', 'cloud');
    findCLI = async () => '';
    const lite = await preview();
    check(get('source').disabled && !get('cloud-options').hidden && !get('confirm').disabled && calls === 3
      && lite.includes('1 GiB') && !/PyTorch|caj2pdf|Notebook|Hugging Face/.test(lite) && lite.includes('不会自动上传'),
      'P12', '轻量版不检查显卡，不安装 GPU、CLI 或 CAJ，提示需逐批确认');
    get('withNotebook').click();
    get('withCaj').click();
    const extra = await preview();
    check(extra.includes('2 GiB') && extra.includes('caj2pdf') && extra.includes(NLM_VERSION) && calls === 3,
      'P13', '额外勾选 CAJ 与 CLI，不检测 GPU');
    const service = PathUtils.join(root, 'ZoteroMinerU', 's-1234abcd');
    for (const parts of [['.local','cloud-only'], ['server.py'], ['.venv','Scripts','python.exe']]) {
      const file = PathUtils.join(service, ...parts);
      await IOUtils.makeDirectory(PathUtils.parent(file), { createAncestors: true, ignoreExisting: true });
      await IOUtils.writeUTF8(file, 'synthetic');
    }
    await IOUtils.writeJSON(PathUtils.join(root, 'ZoteroMinerU', 'active.json'), {
      service, edition: 'cloud', caj: false, cli: '', apiVersion: 1, serviceVersion: COMPONENT_VERSION
    });
    get('withNotebook').click();
    check((await preview()).includes('caj2pdf') && !get('confirm').disabled && calls === 3,
      'P14', '可给已装轻量版增装 CAJ');
    get('withCaj').click();
    check((await preview()).includes('复用本机服务') && !get('confirm').disabled && calls === 3,
      'P15', '已装轻量版无需本地模型');
    driver = '581.10';
    choose('plan', 'local');
    const upgrade = await preview();
    check(upgrade.includes('增装本地版') && upgrade.includes('20 GiB') && !get('confirm').disabled && calls === 4,
      'P16', '从轻量版增装本地版保留输出并预检显卡');
    check(componentPlan({ ...options, action: 'install', plan: 'cloud' }, current).blocked,
      'P17', '不允许以轻量版覆盖托管本地版');
    if (COMPONENT_VERSION === '2.6.1') {
      const retired = { ...current, serviceVersion:'3.0.0', active:{ ...current.active, serviceVersion:'3.0.0' } };
      const preview = componentPlan(options, retired);
      check(!preview.blocked && !preview.reuseOnly && preview.text.includes('已撤回') && preview.text.includes('2.6.1')
        && preview.text.includes('可撤销'), 'P18', '明确预览已撤回托管服务的更新及撤销说明');
      check(componentPlan({ ...options, action:'repair' }, retired).blocked &&
        componentPlan({ ...options, action:'install' }, { ...retired, upgrade:true }).blocked,
        'P19', '修复和增装均不能降级服务');
      check(['3.0.1','2.6.2'].every(serviceVersion => componentPlan(options,
        { ...retired, serviceVersion, active:{ ...retired.active, serviceVersion } }).blocked),
        'P20', '不放行其他较高版本');
      check(componentPlan(options, { ...retired, active:{} }).blocked &&
        componentPlan(options, { ...retired, health:{api_version:1,idle:false} }).blocked &&
        componentPlan(options, { ...retired, health:{api_version:1,idle:true,clients:1} }).blocked,
        'P21', '托管更新仍然拒绝外部服务、忙碌服务和活动客户端');
    }
  }
  finally {
    ({ request, nvidiaDriver, findCLI, runComponentAction, cancelComponentAction } = original);
    choose('action', 'install');
    choose('plan', 'local');
    get('path').value = '';
    Zotero.Prefs.set('mineruLocal.path', '');
  }
}

async function qaIdleExit(get, check, waitFor) {
  const original = { request, saveServiceSettings };
  const info = { status: 'ok', gpu: 'GPU Test', engine: 'lmdeploy', clients: 0,
    scheduler: { mode: 'idle', server_version: '1.9.0', idle_seconds: 300, reserve_mib: 5120 } };
  let sent;
  const press = async id => {
    get(id).click();
    await waitFor(() => !get(id).disabled, id);
  };
  try {
    request = async () => info;
    saveServiceSettings = async (_, data) => { sent = JSON.parse(data); };
    await press('refresh');
    const legacy = get('exit').disabled && get('health').textContent.includes('stop.cmd');
    await press('apply');
    check(legacy && sent && !('service_idle_seconds' in sent), 'S15', '旧服务不显示可用的退出开关，也不发送新字段');
    info.api_version = 1;
    info.service_idle_seconds = 0;
    info.scheduler.server_version = COMPONENT_VERSION;
    await press('refresh');
    check(!get('exit').disabled && get('exit').value === '0' && get('health').textContent.includes('API 1'),
      'S16', '新版服务默认保持运行');
    get('exit').value = '299';
    await press('apply');
    check(!('service_idle_seconds' in sent) && get('health').textContent.includes('86400'), 'S17', '拒绝过短闲置时间');
    get('exit').value = '300';
    await press('apply');
    check(sent.service_idle_seconds === 300 && sent.idle_seconds === 300 && sent.reserve_mib === 5120,
      'S18', '退出策略与原有调度选项共存');
    Object.assign(info, { engine: 'cloud', edition: 'cloud', gpu: 'Cloud only', caj: false });
    await press('refresh');
    check(get('tier').disabled && get('reserve').disabled && get('idle').disabled && get('agentero-apply').disabled
      && !get('exit').disabled && get('health').textContent.includes('仅 PDF'), 'S20', '轻量版禁用 GPU 和 Agentero 设置');
    get('exit').value = '600';
    await press('apply');
    check(sent.service_idle_seconds === 600 && Object.keys(sent).length === 2, 'S21', '轻量版仅下发服务退出策略');
    info.api_version = 2;
    await press('refresh');
    check(get('exit').disabled && get('apply').disabled && get('health').dataset.error === 'true',
      'S19', '不兼容服务不允许修改设置');
  }
  finally {
    ({ request, saveServiceSettings } = original);
    await press('refresh');
  }
}

async function qaDiagnostics(get, check, waitFor) {
  const original = { request, copy:Zotero.Utilities.Internal.copyTextToClipboard, language:setting('language'),
    service:setting('service'), serviceRoot:setting('serviceRoot') };
  const secret = 'DIAGNOSTIC_PRIVATE';
  const info = {
    status:'ok', engine:'lmdeploy', gpu:secret, install_id:secret, error:secret, path:'C:\\' + secret,
    title:secret, token:secret, queue:{ preparing:1, queued:2, running:3, title:secret },
    scheduler:{ server_version:'1.8.0', paused:false, mode:secret, reason:secret, reserve_mib:5120, idle_seconds:300 },
    cloud:{ model:'vlm', configured:true, token_setup:true, token:secret }
  };
  let copied = '', calls = 0;
  const copy = text => { copied = text; };
  async function refresh() {
    get('refresh').click();
    await waitFor(() => !get('refresh').disabled && !get('copy-diagnostics').disabled, 'diagnostics');
  }
  try {
    request = async (route,...args) => {
      if (route !== '/health' || args.length) throw new Error('Unexpected diagnostic request');
      calls++;
      return info;
    };
    Zotero.Utilities.Internal.copyTextToClipboard = copy;
    if (Zotero.Utilities.Internal.copyTextToClipboard !== copy) throw new Error('Clipboard mock inactive');
    await refresh();
    const features = get('capabilities').textContent;
    const upgrade = get('upgrade').textContent;
    check(['本地识别','官方云端识别','1.10.0','1.12.0','1.15.0'].every(v => features.includes(v))
      && ['stop.cmd','setup.ps1','start.cmd'].every(v => upgrade.includes(v)) && !upgrade.includes('托管'),
      'DX01', '1.8.0 显示可用功能和新接口门槛，外部源码使用原渠道更新');
    const safe = get('diagnostics').textContent;
    get('diagnostics').textContent = secret;
    get('token').value = get('profile').value = secret;
    get('copy-diagnostics').click();
    check(copied === safe && !copied.includes(secret) && !copied.includes('C:\\') && copied.includes('1 / 2 / 3')
      && copied.includes('1.8.0') && copied.includes(COMPONENT_VERSION) && calls === 1,
      'DX02', '只复制最近检查的白名单值，排除敏感响应、界面字段和篡改后的 DOM');
    Zotero.Prefs.set('mineruLocal.language','en');
    await refresh();
    get('copy-diagnostics').click();
    check(copied.includes('Service online 1.8.0') && copied.includes('Local parsing') &&
      copied.includes('Task Center ≥ 1.12.0') && copied.includes('Page parsing ≥ 1.15.0') &&
      get('upgrade').textContent.includes('source install') && !copied.includes(secret),
      'DX03', '英文兼容性指引与脱敏摘要');
    Object.assign(info, { api_version:1, service_idle_seconds:0, clients:0 });
    info.scheduler.server_version = '1.12.0';
    const service = PathUtils.join(fixture.root,'diagnostic-service');
    await IOUtils.makeDirectory(PathUtils.join(service,'.local'), { createAncestors:true });
    await IOUtils.writeUTF8(PathUtils.join(service,'.local','installation-id'), info.install_id);
    Zotero.Prefs.set('mineruLocal.service',service);
    Zotero.Prefs.set('mineruLocal.serviceRoot',fixture.root);
    await refresh();
    get('copy-diagnostics').click();
    check(copied.includes('Task Center') && !copied.includes('Task Center ≥') && copied.includes('Page parsing ≥')
      && !copied.includes(secret) && get('upgrade').textContent.includes('Managed install'),
      'DX04', '提示旧托管服务需更新才能局部识别');
    check(copied.includes('GPU prewarm and adaptive idle ≥ 2.2.0'), 'DX09', '旧版本列明 GPU 预热与保温版本门槛');
    Object.assign(info.scheduler, { server_version:'2.2.0', prewarm:'idle', simulation_link:false, adaptive_idle:false });
    await refresh();
    get('copy-diagnostics').click();
    check(copied.includes('GPU prewarm and adaptive idle') && copied.includes('2.6.1') && get('upgrade').textContent,
      'DX10', '支持预热的旧服务仍须更新才能按其他计算进程占用让出显存');
    info.scheduler.server_version = '3.0.0';
    check(serviceSummary(info).upgrade, 'DX11', '不能仅凭更高版本号推断支持其他计算进程监测');
    Object.assign(info.scheduler, { server_version:'2.6.1', external_compute:true });
    const current = serviceSummary(info);
    check(current.diagnostics.includes('Yield VRAM to other local models') && !current.upgrade,
      'DX12', '只在服务明确声明能力时报告可用');
    info.scheduler.server_version = '1.15.0';
    Object.assign(info, { engine:'cloud', edition:'cloud', caj:true });
    await refresh();
    get('copy-diagnostics').click();
    check(!copied.includes('Local parsing') && copied.includes('CAJ') && copied.includes('Page parsing') &&
      !get('upgrade').textContent, 'DX05', '兼容轻量版无多余升级提示');
    const bad = serviceSummary({ ...info, scheduler:{ server_version:'1.8.0\n' + secret, paused:secret },
      queue:{ preparing:-1, queued:secret, running:1.5 } }).diagnostics;
    check(!bad.includes(secret) && !bad.includes('1.8.0') && bad.includes('— / — / —'),
      'DX06', '不转发未知版本后缀和非法队列值');
    info.api_version = 99;
    await refresh();
    get('copy-diagnostics').click();
    check(copied.includes('not verified') && !copied.includes('1.15.0'), 'DX07', '服务校验失败不沿用先前的诊断数据');
    request = async () => { throw new OfflineError(secret); };
    await refresh();
    get('copy-diagnostics').click();
    check(copied.includes('offline') && !copied.includes(secret) && !copied.includes('1.15.0'), 'DX08', '服务离线可诊断且不复制异常详情');
  }
  finally {
    request = original.request;
    Zotero.Utilities.Internal.copyTextToClipboard = original.copy;
    for (const key of ['language','service','serviceRoot']) Zotero.Prefs.set('mineruLocal.' + key, original[key]);
    get('token').value = get('profile').value = '';
    await refresh();
  }
}

async function qaSettings(window, check) {
  async function waitFor(test, label) {
    for (let n=0;n<220;n++) {
      if (test()) return;
      await Zotero.Promise.delay(50);
    }
    throw new Error('Settings timeout: ' + label);
  }
  check(Zotero.PreferencePanes.pluginPanes.some(p => p.id === PANE && p.rawLabel === 'MinerU'),
    'S01', 'Zotero 原生设置页已注册');
  const popup = window.document.createXULElement('menupopup');
  Zotero.MenuManager.updateMenuPopup(popup, 'main/menubar/tools', {skipGrouping:true, getContext:()=>({})});
  popup.dispatchEvent(new window.Event('popupshowing'));
  const button = popup.querySelector('menuitem[label="MinerU 与 Gemini Notebook 设置…"]');
  check(button && !button.disabled,'S02','工具菜单设置项可用');
  button.dispatchEvent(new window.Event('command'));
  popup.dispatchEvent(new window.Event('popuphidden'));
  const prefs = () => Services.wm.getMostRecentWindow('zotero:pref');
  const get = key => prefs()?.document.getElementById('mu-' + key);
  await waitFor(() => get('prefs')?.dataset.initialized, 'pane load');
  const w = prefs();
  try {
    await waitFor(() => get('health').textContent.includes('GPU Test'), 'health');
    check(!get('prefs').closest('[hidden]') && get('idle').value === '300' && get('reserve').value === '5120',
      'S03', '直接进入设置并从回环服务读取当前参数');
    await qaComponents(get, w, check, waitFor);
    await qaIdleExit(get, check, waitFor);
    await qaDiagnostics(get, check, waitFor);
    get('tier').value = 'standard';
    get('tier').dispatchEvent(new w.Event('change'));
    const echo = await request('/echo','local-test','C:/synthetic.pdf');
    const cloudEcho = await request('/echo','local-test','C:/synthetic.pdf','normal','cloud');
    check(echo.tier === 'standard' && !cloudEcho.tier, 'S04', '默认精度仅作用于本地');
    get('idle').value = '4';
    get('apply').click();
    await waitFor(() => get('health').textContent.includes('3600'), 'invalid idle');
    get('idle').value = '60';
    get('apply').click();
    await waitFor(() => get('health').textContent.includes('已保存'), 'save control');
    check(true,'S05','调度参数校验和保存');
    const service = PathUtils.join(fixture.root, 'cloud-test');
    const original = { request, startManagedService };
    let starts = 0;
    try {
      const info = { ...await request('/health'), engine: 'cloud', edition: 'cloud', gpu: 'Cloud only',
        api_version: 1, install_id: 'test' };
      await IOUtils.makeDirectory(PathUtils.join(service, '.local'), { createAncestors: true });
      await IOUtils.writeUTF8(PathUtils.join(service, '.local', 'installation-id'), info.install_id);
      Zotero.Prefs.set('mineruLocal.service', service);
      request = async () => { if (starts) return info; throw new OfflineError('offline'); };
      startManagedService = async () => { starts++; return info; };
      get('token').value = 'synthetic-cloud-secret';
      get('save-token').click();
      await waitFor(() => get('cloud').textContent.includes('已加密保存'), 'write token');
      check(starts === 1, 'S22', '首次保存 Token 时按需启动轻量服务，连接本机替身');
    }
    finally {
      ({ request, startManagedService } = original);
      Zotero.Prefs.set('mineruLocal.service', '');
    }
    check(!get('token').value && get('token').type === 'password', 'S06', '令牌输入掩码，提交后清空');
    get('profile').value = 'synthetic-qa';
    get('format').value = 'pdf';
    get('check').click();
    await waitFor(() => get('result').textContent.includes('连接成功'), 'CLI test');
    check(setting('profile') === 'synthetic-qa' && setting('format') === 'pdf', 'S07', '保存 CLI 配置及格式，用本地替身检查连接');
    get('profile').value = '../bad';
    get('save').click();
    await waitFor(() => get('result').dataset.error === 'true', 'invalid profile');
    check(setting('profile') === 'synthetic-qa', 'S08', '拒绝非法配置名并保留原设置');
    const switchLanguage = async lang => {
      get('language').value = lang;
      get('language').dispatchEvent(new w.Event('change'));
      await waitFor(() => get('health').textContent.includes('GPU Test'), 'reload localized labels');
    };
    get('idle').value = '120';
    get('token').value = 'unsaved-test';
    await switchLanguage('en');
    const controls = [...get('prefs').querySelectorAll('[data-en]:not([role="status"])')];
    check(controls.length >= 20 && controls.every(el => el.textContent === el.dataset.en)
        && get('prefs').lang === 'en' && get('token').placeholder.includes('Enter')
        && get('token').getAttribute('aria-label') === 'MinerU API token'
        && get('health').textContent.startsWith('Connected') && get('cloud').textContent.includes('No API token'),
      'S09', '即时切换英文并翻译设置、状态、输入提示和无障碍标签');
    check(get('idle').value === '120' && get('token').value === 'unsaved-test'
        && get('profile').value === '../bad' && setting('tier') === 'standard' && setting('format') === 'pdf',
      'S10', '切换语言不会丢失未保存输入、上传偏好或识别精度');
    const english = window.document.createXULElement('menupopup');
    Zotero.MenuManager.updateMenuPopup(english, 'main/menubar/tools', {skipGrouping:true, getContext:()=>({})});
    english.dispatchEvent(new window.Event('popupshowing'));
    check(english.querySelector('menuitem[label="MinerU and Gemini Notebook Settings…"]'),
      'S11', '切换后重新打开工具菜单时使用英文');
    english.dispatchEvent(new window.Event('popuphidden'));
    get('save').click();
    await waitFor(() => get('result').dataset.error === 'true', 'localized validation');
    check(get('result').textContent.includes('profile names'), 'S12', '配置错误提示为英文');
    await switchLanguage('zh-CN');
    check(get('refresh').textContent === '检查服务' && get('token').value === 'unsaved-test' &&
      get('token').getAttribute('aria-label') === '官方 API Token', 'S13', '恢复中文并保留临时令牌输入');
    get('token').value = '';
    await switchLanguage('auto');
    check(setting('language') === 'auto' && get('prefs').lang === uiLanguage(),
      'S14', '切换回跟随 Zotero，立即恢复界面语言');
  }
  finally {
    // Let Gecko unload the preference window and finish its native cleanup before quitting.
    let unloaded = w.closed;
    if (!unloaded) {
      w.addEventListener('unload', () => { unloaded = true; }, { once:true });
      w.close();
    }
    await waitFor(() => unloaded && !prefs(), 'preference window unload');
    await Zotero.Promise.delay(500);
  }
}
