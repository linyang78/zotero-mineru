function setting(key) {
  return Zotero.Prefs.get('mineruLocal.' + key) || '';
}

function notebookOptions(path = setting('path'), profile = setting('profile')) {
  if (profile && !/^[\w-][\w.-]{0,99}$/.test(profile)) {
    throw new Error(tr('配置名只能包含英文字母、数字、横线、点和下划线。', 'Use letters, digits, hyphens, dots and underscores for profile names.'));
  }
  if (path && !/^[a-z]:[\\/].*[\\/]nlm\.exe$/i.test(path)) throw new Error(tr('请选择本机安装的 nlm.exe。', 'Choose a local nlm.exe file.'));
  return { path, profile };
}

async function findCLI(path) {
  if (path) {
    if (!await IOUtils.exists(path)) throw new Error(tr('指定的 nlm.exe 不存在。', 'The selected nlm.exe does not exist.'));
    return path;
  }
  const { Subprocess } = ChromeUtils.importESModule('resource://gre/modules/Subprocess.sys.mjs');
  const home = Services.dirsvc.get('Home', Components.interfaces.nsIFile).path;
  const installed = PathUtils.join(home, '.local', 'bin', 'nlm.exe');
  if (await IOUtils.exists(installed)) return installed;
  const found = await Subprocess.pathSearch('nlm.exe').catch(() => null);
  if (!found) throw new Error(tr('未找到 nlm.exe，请查看 CLI 项目与安装说明。', 'nlm.exe not found. See the CLI project and installation guide.'));
  return found;
}

async function saveServiceSettings(route, body) {
  const token = await credentials();
  if (route === '/settings/cloud-token' && !(await validateService(await request('/health'))).cloud?.token_setup) {
    throw new Error(tr('保存 Token 需要本机服务 1.7.0 或更高版本。', 'Saving a token requires local service 1.7.0 or later.'));
  }
  const xhr = await Zotero.HTTP.request('POST', SERVICE + route, {
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': route === '/control' ? 'application/json' : 'text/plain' },
    body, logBodyLength: 0, responseType: 'json', successCodes: false,
    anon: true, followRedirects: false, timeout: 10000, errorDelayMax: 0
  }).catch(() => null);
  if (xhr?.status !== 200) throw new Error(tr('保存失败，请检查本机服务版本、访问令牌和输入内容。', 'Could not save. Check the local service version, token and input.'));
  return xhr.response;
}

function supportsGPUControls(s) {
  return typeof s?.server_version === 'string' && /^\d+\.\d+\.\d+$/.test(s.server_version)
    && Services.vc.compare(s.server_version, '2.2.0') >= 0 && typeof s.prewarm === 'string'
    && typeof s.simulation_link === 'boolean' && typeof s.adaptive_idle === 'boolean';
}

// Only fixed labels, validated version numbers and bounded counts can reach the clipboard.
function serviceSummary(info, offline = false) {
  const version = value => typeof value === 'string' && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(value) ? value : '';
  const versions = 'Zotero ' + (version(Zotero.version) || '—') + ' · XPI ' + (version(COMPONENT_VERSION) || '—');
  if (!info) {
    const state = offline ? tr('服务离线', 'Service offline') : tr('服务未通过检查', 'Service not verified');
    return {
      capabilities: state + tr(' · 识别需要兼容的本机服务（1.7.0 起）。', ' · Parsing requires a compatible service (1.7.0 or later).'),
      upgrade: offline ? (setting('service')
        ? tr('请启动托管服务后再次检查。', 'Start the managed service and check again.')
        : tr('源码部署请在原目录运行 start.cmd 后再次检查。', 'For a source install, run start.cmd in its folder and check again.'))
        : tr('请核对端口、安装位置和服务版本。', 'Check the port, installation and service version.'),
      diagnostics: versions + '\n' + state
    };
  }
  const scheduler = info.scheduler;
  const current = version(scheduler?.server_version);
  const managed = !!setting('serviceRoot') && !!setting('service') && info.api_version === 1;
  const deployment = managed ? tr('托管服务', 'Managed service') :
    current === '1.9.0' ? tr('旧版服务，归属未验证', 'Legacy service, ownership unverified') :
    tr('外部服务（含源码部署）', 'External service (including source installs)');
  const supported = min => current && Services.vc.compare(current, min) >= 0;
  const available = [], missing = [];
  if (info.engine === 'lmdeploy') available.push(tr('本地识别', 'Local parsing'));
  if (info.cloud?.model === 'vlm') available.push(tr('官方云端识别', 'MinerU Cloud'));
  if (info.caj === true) available.push('CAJ');
  for (const [label, min, present] of [
    [tr('闲置退出', 'Idle exit'), '1.10.0', Number.isInteger(info.service_idle_seconds)],
    [tr('任务中心', 'Task Center'), '1.12.0', true],
    [tr('局部识别', 'Page parsing'), '1.15.0', true]
  ]) {
    if (supported(min) && info.api_version === 1 && present) available.push(label);
    else missing.push(label + ' ≥ ' + min);
  }
  if (info.engine === 'lmdeploy') {
    const label = tr('公式框选', 'Equation regions');
    if (supported('2.1.0') && info.api_version === 1) available.push(label);
    else missing.push(label + ' ≥ 2.1.0');
    const gpu = tr('GPU 预热与自适应保温', 'GPU prewarm and adaptive idle');
    if (supportsGPUControls(scheduler) && info.api_version === 1) available.push(gpu);
    else missing.push(gpu + ' ≥ 2.2.0');
    const yieldVRAM = tr('为其他本地模型让出显存', 'Yield VRAM to other local models');
    if (supportsGPUControls(scheduler) && info.api_version === 1 && scheduler.external_compute === true) available.push(yieldVRAM);
    else missing.push(yieldVRAM + tr('（需 2.6.1 的外部计算监测能力）', ' (requires external compute monitoring in 2.6.1)'));
  }
  const capabilities = tr('服务支持 · ', 'Service supports · ') + (available.join(' · ') || '—') +
    (missing.length ? '\n' + tr('尚不可用，最低服务版本 · ', 'Unavailable, minimum service versions · ') + missing.join(' · ') : '');
  let upgrade = '';
  if (missing.length) {
    if (managed) {
      upgrade = tr('托管版请在服务空闲后选择原组件目录和对应方案，依次点击“更新”“检测并预览”“确认执行”。',
        'Managed install. When idle, select its original folder and plan, then Update → Check and Preview → Confirm Plan.');
    }
    else if (!current || info.engine === 'cloud' || current === '1.9.0') {
      upgrade = tr('请先核对安装方式。托管版在原组件目录预览更新，外部安装通过原渠道更新。',
        'Check how the service was installed. Preview managed updates in the original component folder. Update external installations through their original channel.');
    }
    else {
      upgrade = tr('源码部署请等服务空闲后运行 stop.cmd，备份并保留输出和设置，更新原目录的源码，再运行 setup.ps1 和 start.cmd。其他外部安装按原渠道更新。',
        'For a source install, run stop.cmd when idle. Back up and retain outputs and settings, update the source in place, then run setup.ps1 and start.cmd. Use the original channel for other external installs.');
    }
  }
  const count = n => Number.isSafeInteger(n) && n >= 0 && n <= 9999999 ? n : '—';
  const diagnostics = [versions, tr('服务在线 ', 'Service online ') + (current || '—') +
    (info.api_version === 1 ? ' · API 1' : ''), capabilities];
  if (typeof scheduler?.paused === 'boolean') diagnostics.push(scheduler.paused
    ? tr('调度已暂停', 'Scheduler paused') : tr('调度未暂停', 'Scheduler active'));
  const queue = info.queue;
  if (queue) diagnostics.push(tr('准备 / 排队 / 运行 ', 'Preparing / queued / running ') +
    [queue.preparing, queue.queued, queue.running].map(count).join(' / '));
  return { capabilities: deployment + ' · ' + capabilities, upgrade, diagnostics: diagnostics.join('\n') };
}

async function initPreferences(root) {
  if (root.dataset.initialized) return;
  root.dataset.initialized = 'true';
  const field = id => root.querySelector('#mu-' + id);
  const save = (key, value) => Zotero.Prefs.set('mineruLocal.' + key, value);
  const language = field('language');
  language.value = setting('language') || 'auto';
  localize(root);
  language.onchange = () => {
    save('language', language.value);
    const autoPath = field('path').placeholder;
    localize(root);
    resetComponents();
    if (autoPath.toLowerCase().endsWith('nlm.exe')) field('path').placeholder = autoPath;
    show('result', field('result').textContent);
    show('cloud', '');
    refresh(true).catch(e => show('health', e.message, true));
  };
  const show = (id, text, error = false) => {
    field(id).textContent = text;
    field(id).dataset.error = String(error);
  };
  function bind(button, target, action) {
    const node = field(button);
    node.onclick = async () => {
      node.disabled = true;
      try { await action(); }
      catch (e) { show(target, e.message || tr('操作失败，请重试。', 'Operation failed. Try again.'), true); }
      finally { node.disabled = false; }
    };
  }

  field('tier').value = setting('tier') === 'standard' ? 'standard' : 'advanced';
  field('tier').onchange = () => save('tier', field('tier').value);
  let diagnostics = '';
  function describe(info, offline) {
    const summary = serviceSummary(info, offline);
    diagnostics = summary.diagnostics;
    for (const key of ['capabilities','upgrade','diagnostics']) show(key, summary[key]);
    field('copy-diagnostics').disabled = false;
  }
  field('copy-diagnostics').onclick = () => {
    try {
      Zotero.Utilities.Internal.copyTextToClipboard(diagnostics);
      show('copy-status', tr('已复制。未发送任何数据。', 'Copied. No data sent.'));
    }
    catch { show('copy-status', tr('复制失败，请手动选择摘要。', 'Copy failed. Select the summary manually.'), true); }
  };
  async function refresh(keepInputs = false) {
    for (const key of ['idle','reserve','apply','exit','copy-diagnostics']) field(key).disabled = true;
    show('copy-status', '');
    let info;
    try {
      info = await validateService(await request('/health'));
      if (info.status !== 'ok') throw new Error(tr('服务暂不可用，请检查 start.cmd。', 'Service unavailable. Check start.cmd.'));
    }
    catch (error) {
      describe(null, error instanceof OfflineError);
      show('cloud', '');
      throw error;
    }
    describe(info);
    const s = info.scheduler;
    const lite = info.engine === 'cloud';
    const status = [tr('已连接', 'Connected'), s?.server_version && 'v' + s.server_version];
    field('tier').disabled = field('agentero-apply').disabled = lite;
    if (lite) {
      status.push(tr('轻量云端版', 'Cloud only'), info.caj ? tr('支持 CAJ', 'CAJ available') : tr('仅 PDF', 'PDF only'));
    }
    else status.push(info.gpu, serviceText(s?.mode));
    if (info.api_version === 1) {
      status.push('API 1');
      if (Number.isInteger(info.clients)) status.push(tr('活动客户端 ', 'Active clients ') + info.clients);
      if (Number.isInteger(info.service_idle_seconds)) {
        field('exit').disabled = false;
        if (!keepInputs || !field('exit').value) field('exit').value = info.service_idle_seconds;
      }
    }
    else {
      field('exit').value = '';
      status.push(tr('旧版服务不支持闲置退出。升级前请等到空闲，再运行原目录的 stop.cmd。',
        'Idle exit is unavailable on this older service. Once idle, run stop.cmd in its folder before upgrading.'));
    }
    show('health', status.filter(Boolean).join(' · '));
    if (lite) field('apply').disabled = field('exit').disabled;
    else if (s) {
      if (!keepInputs || !field('idle').value) field('idle').value = s.idle_seconds;
      if (!keepInputs || !field('reserve').value) field('reserve').value = s.reserve_mib;
      for (const key of ['idle','reserve','apply']) field(key).disabled = false;
    }
    show('cloud', !info.cloud?.token_setup ? tr('保存 Token 需要本机服务 1.7.0 或更高版本。', 'Saving a token requires local service 1.7.0 or later.')
      : info.cloud.configured ? tr('Token 已配置，首次请求时验证有效性。', 'Token configured. The first API request will verify it.') : tr('尚未配置 Token。', 'No API token configured.'));
  }
  bind('refresh', 'health', refresh);
  bind('start', 'health', async () => {
    show('health', tr('正在启动托管服务…', 'Starting managed service…'));
    await startManagedService();
    await refresh();
  });
  bind('apply', 'health', async () => {
    const options = { action:'configure' };
    if (!field('idle').disabled) {
      const idle = field('idle').valueAsNumber, reserve = field('reserve').valueAsNumber;
      if (!Number.isInteger(idle) || idle < 30 || idle > 3600 || !Number.isInteger(reserve)
          || reserve < 4096 || reserve > 16384) throw new Error(tr('请设置 30–3600 秒和 4096–16384 MiB 的整数。', 'Use whole numbers from 30 to 3600 seconds and 4096 to 16384 MiB.'));
      options.idle_seconds = idle;
      options.reserve_mib = reserve;
    }
    if (!field('exit').disabled) {
      const seconds = field('exit').valueAsNumber;
      if (seconds !== 0 && (!Number.isInteger(seconds) || seconds < 300 || seconds > 86400)) {
        throw new Error(tr('闲置退出请填 0 或 300–86400 的整数。', 'Use 0 or a whole number from 300 to 86400 for idle exit.'));
      }
      options.service_idle_seconds = seconds;
    }
    await saveServiceSettings('/control', JSON.stringify(options));
    show('health', tr('本机调度设置已保存。', 'Scheduling settings saved.'));
  });
  bind('save-token', 'cloud', async () => {
    const value = field('token').value.trim();
    field('token').value = '';
    if (!value) throw new Error(tr('请输入 Token。', 'Enter a token.'));
    const result = await saveServiceSettings('/settings/cloud-token', value);
    if (!result?.configured) throw new Error(tr('未确认保存，请检查服务。', 'Save unconfirmed. Check the local service.'));
    show('cloud', tr('Token 已加密保存，未上传文件。', 'Token encrypted and saved. No files uploaded.'));
  });
  field('api').onclick = () => Zotero.launchURL('https://mineru.net/apiManage/docs');
  field('help').onclick = () => Zotero.launchURL('https://github.com/jacob-bd/gemini-notebook-mcp-cli');
  field('format').value = setting('format') === 'pdf' ? 'pdf' : 'md';
  field('profile').value = setting('profile');
  field('path').value = setting('path');
  const options = () => notebookOptions(field('path').value, field('profile').value.trim());
  async function saveOptions() {
    const conf = options();
    if (conf.path) await findCLI(conf.path);
    if (setting('path') !== conf.path || setting('profile') !== conf.profile) {
      lastNotebookAccount = null;
      clearColumnSync();
    }
    save('path', conf.path);
    save('profile', conf.profile);
    save('format', field('format').value);
    return conf;
  }
  bind('browse', 'result', async () => {
    const { FilePicker } = ChromeUtils.importESModule('chrome://zotero/content/modules/filePicker.mjs');
    const picker = new FilePicker();
    picker.init(root.ownerGlobal, tr('选择 Gemini Notebook CLI 的 nlm.exe', 'Choose nlm.exe for Gemini Notebook CLI'), picker.modeOpen);
    picker.appendFilter('Gemini Notebook CLI', 'nlm.exe');
    if (await picker.show() === picker.returnOK) {
      field('path').value = notebookOptions(picker.file, '').path;
      resetComponents();
      show('result', tr('已选择程序，请保存设置。', 'Executable selected. Save your settings.'));
    }
  });
  bind('auto', 'result', async () => {
    field('path').value = '';
    resetComponents();
    field('path').placeholder = await findCLI('');
    show('result', tr('已检测到 CLI，请保存设置。', 'CLI detected. Save your settings.'));
  });
  bind('save', 'result', async () => {
    await saveOptions();
    show('result', tr('Gemini Notebook 设置已保存。', 'Gemini Notebook settings saved.'));
  });
  async function connect(login) {
    const conf = await saveOptions();
    if (login) {
      lastNotebookAccount = null;
      clearColumnSync();
      show('result', tr('请在浏览器中完成 Google 登录。', 'Complete Google sign-in in your browser.'));
      await nlm(['login', '--storage', 'protected'], conf);
    }
    show('result', tr('正在读取笔记本列表…', 'Loading notebooks…'));
    const books = await nlm(['notebook', 'list'], conf);
    if (!Array.isArray(books)) throw new Error(tr('无法读取笔记本列表。', 'Cannot list notebooks.'));
    show('result', tr('连接成功，可访问 ' + books.length + ' 个笔记本。',
      'Connected to ' + books.length + (books.length === 1 ? ' notebook.' : ' notebooks.')));
  }
  bind('login', 'result', () => connect(true));
  bind('check', 'result', () => connect(false));
  const resetComponents = initComponents(root, field, bind, show, save);
  initAgentero(root, field, bind, show);
  if (!field('path').value) findCLI('').then(path => { field('path').placeholder = path; }).catch(() => {});
  try { await refresh(); }
  catch (e) { show('health', e.message, true); }
}
