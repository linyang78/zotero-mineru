const NLM_VERSION = '0.21.3';
const MODEL_VERSION = '4.5.6+2605';

function componentRoot(input) {
  const path = input.trim().replaceAll('/', '\\').replace(/\\+$/, '');
  if (!/^[a-z]:\\[^<>:"|?*\x00-\x1f]+$/i.test(path) || path.split('\\').some(part => !part || /[. ]$/.test(part))) {
    throw new Error(tr('请选择本机磁盘上的子目录。', 'Choose a folder on a local drive.'));
  }
  return path;
}

// nlm --version performs a network check. Inspect the local distribution instead.
async function cliVersion(path) {
  let scripts = PathUtils.parent(path);
  if (!/\\Scripts$/i.test(scripts)) {
    scripts = PathUtils.join(Services.env.get('APPDATA'), 'uv', 'tools', 'notebooklm-mcp-cli', 'Scripts');
    const binary = PathUtils.join(scripts, 'nlm.exe');
    if (!await IOUtils.exists(binary) || (await IOUtils.stat(path)).size > 2 ** 20
        || (await IOUtils.stat(binary)).size !== (await IOUtils.stat(path)).size
        || installerHash(await IOUtils.read(path)) !== installerHash(await IOUtils.read(binary))) return '';
  }
  const lib = PathUtils.join(PathUtils.parent(scripts), 'Lib', 'site-packages');
  const names = await IOUtils.getChildren(lib).catch(() => []);
  const found = names.filter(name => /\\notebooklm_mcp_cli-[\d.]+\.dist-info$/i.test(name));
  if (found.length !== 1) return '';
  const metadata = await IOUtils.readUTF8(PathUtils.join(found[0], 'METADATA'));
  return /^Version: (\d+\.\d+\.\d+)\r?$/m.exec(metadata)?.[1] || '';
}

async function nvidiaDriver() {
  const { Subprocess } = ChromeUtils.importESModule('resource://gre/modules/Subprocess.sys.mjs');
  const command = PathUtils.join(Services.env.get('SystemRoot'), 'System32', 'nvidia-smi.exe');
  const child = await Subprocess.call({ command, arguments: ['--query-gpu=driver_version', '--format=csv,noheader'] });
  const window = Zotero.getMainWindow();
  const timer = window.setTimeout(() => child.kill(0), 8000);
  try {
    await child.stdin.close();
    const [output, result] = await Promise.all([child.stdout.readString(), child.wait()]);
    return result.exitCode === 0 ? /^\d+\.\d+/.exec(output.trim())?.[0] : '';
  }
  finally { window.clearTimeout(timer); }
}

async function componentRecord(root, name) {
  const folder = PathUtils.join(root, 'ZoteroMinerU');
  const path = PathUtils.join(folder, name + '.json');
  if (!await IOUtils.exists(path)) return null;
  const data = await IOUtils.readJSON(path).catch(() => null);
  const inside = (p, pattern) => !p || (typeof p === 'string' && p.toLowerCase().startsWith(folder.toLowerCase() + '\\')
      && pattern.test(p.slice(folder.length + 1)));
  if (typeof data?.service !== 'string' || typeof data.cli !== 'string'
      || !inside(data.service, /^s-[\da-f]{8}$/i) || !inside(data.cli, /^n-[\da-f]{8}\\Scripts\\nlm\.exe$/i)) {
    throw new Error(tr('安装记录损坏，请检查目录。', 'Invalid installation record. Check the selected folder.'));
  }
  return data;
}

function includesNotebook({ plan, withNotebook }) {
  return plan === 'notebook' || plan === 'full' || (plan === 'cloud' && withNotebook);
}

async function inspectComponents(options, preferredCLI) {
  const { root, plan, action, withCaj } = options;
  const active = await componentRecord(root, 'active') || {};
  const previous = action === 'rollback' && await componentRecord(root, 'previous');
  const info = { active, previous };
  info.upgrade = action === 'install' && active.edition === 'cloud' && plan !== 'notebook'
    && (plan !== 'cloud' || (withCaj && !active.caj));
  if ((action === 'rollback' && previous && active.service !== previous.service)
      || info.upgrade || (plan !== 'notebook' && active.service && ['update','repair','uninstall'].includes(action))) {
    info.switching = true;
    info.health = await request('/health').catch(() => null);
  }
  if (action === 'rollback') return info;
  if (plan !== 'notebook') {
    const folder = active.service || root;
    const path = (...parts) => PathUtils.join(folder, ...parts);
    const version = (await IOUtils.readJSON(path('zotero', 'manifest.json')).catch(() => null))?.version;
    const server = await fileVersion(path('server.py')) && await fileVersion(path('.venv', 'Scripts', 'python.exe'));
    const marker = await IOUtils.exists(path('.local', 'cloud-only'));
    info.lite = active.service ? active.edition === 'cloud' : marker;
    info.caj = !!await fileVersion(path('.local', 'caj2pdf', 'caj2pdf.exe'));
    if (!info.lite && plan !== 'cloud') {
      info.models = !!(await fileVersion(path('models', 'MinerU2.5-Pro-2605-1.2B', 'model.safetensors'))
        && await fileVersion(path('models', 'MinerU-4.5_models_torch', 'manifest.json')));
    }
    info.serviceOK = !!(server && (info.lite ? marker && (!active.caj || info.caj) : !marker && info.models && info.caj));
    info.serviceVersion = active.serviceVersion || (server && version);
    if (!active.service && !info.serviceOK && action === 'install') {
      const health = await request('/health').catch(() => null);
      if (health?.status === 'ok' && supportedService(health) && health.scheduler?.server_version) {
        info.serviceVersion = health.scheduler.server_version;
        info.api = health.api_version;
        info.lite = health.engine === 'cloud';
        info.caj = health.caj;
        info.running = info.serviceOK = true;
      }
    }
    if (plan !== 'cloud' && ['install','repair','update'].includes(action) && (info.upgrade || !(action === 'install' && info.serviceOK))) {
      info.driver = await nvidiaDriver().catch(() => '');
    }
  }
  if (includesNotebook(options)) {
    info.cli = active.cli || await findCLI(notebookOptions(preferredCLI, '').path).catch(() => '');
    info.cliVersion = info.cli && await fileVersion(info.cli) ? await cliVersion(info.cli).catch(() => '') : '';
  }
  return info;
}

function componentPlan(options, info) {
  const { root, plan, action, source } = options;
  const { active, previous } = info;
  const lines = [PathUtils.join(root, 'ZoteroMinerU')];
  const install = action === 'install';
  const replace = action === 'update' || action === 'repair';
  const service = plan !== 'notebook', notebook = includesNotebook(options), lite = plan === 'cloud';
  const reuseService = service && install && !active.service && !!info.serviceOK && (!!info.lite === lite);
  const cli = notebook && install && !active.cli && info.cliVersion === NLM_VERSION ? info.cli : '';
  let blocked = false;
  const block = message => { blocked = true; lines.push(message); };
  const origin = managed => managed ? tr('托管', 'Managed') : tr('外部', 'External');
  function status(version, target, ok) {
    if (!ok) return tr('需修复', 'Needs repair');
    if (version && Services.vc.compare(version, target) < 0) return tr('可更新', 'Update available');
    return tr('已安装', 'Installed');
  }
  let space = 0;
  if (action === 'rollback') {
    if (!previous) block(tr('此目录没有可回退的记录。', 'No previous installation in this folder.'));
    else lines.push(tr('恢复托管服务和 CLI（包括未勾选组件）', 'Restore both managed components, regardless of selection'),
      'MinerU · ' + (previous.service || tr('停用', 'Inactive')), 'CLI · ' + (previous.cli || tr('停用', 'Inactive')));
  }
  else {
    if (!install && !(service && active.service) && !(notebook && active.cli)) {
      block(tr('所选方案没有托管组件。外部安装请使用原安装工具维护。', 'No managed components selected. Maintain external installations with their original tools.'));
    }
    else if ((replace || action === 'verify') && service && notebook && !(active.service && active.cli)) {
      block(tr('请在组件方案中单选已托管的组件。', 'Select only the managed component in the Components menu.'));
    }
    if (service) {
      const exists = active.service || info.serviceVersion || info.serviceOK;
      const state = exists ? status(info.serviceVersion, COMPONENT_VERSION, info.serviceOK) : tr('缺失', 'Missing');
      lines.push('MinerU · ' + state + (exists ? ' · ' + origin(active.service) + ' · ' + (info.serviceVersion || '?') : ''));
      if (exists) {
        lines.push(active.service || (info.running ? SERVICE : root));
        const api = active.apiVersion ?? info.api;
        const compatible = (api === undefined || api === 1)
          && (!info.serviceVersion || Services.vc.compare(info.serviceVersion, '1.7.0') >= 0);
        if (api !== undefined) lines.push('API ' + api);
        if (compatible && info.serviceOK) lines.push(info.lite ? tr('轻量云端版', 'Cloud only') : tr('本地版', 'Local edition'));
        const replaceWithdrawn = action === 'update' && active.service && active.serviceVersion === '3.0.0'
          && info.serviceVersion === '3.0.0' && COMPONENT_VERSION === '2.6.1';
        if (!compatible || ((replace || info.upgrade) && active.service && !replaceWithdrawn
            && Services.vc.compare(info.serviceVersion, COMPONENT_VERSION) > 0)) {
          block(tr('版本不兼容，请核对插件和服务版本。', 'Incompatible versions. Check the plugin and service versions.'));
        }
        else if (replaceWithdrawn) {
          lines.push(tr('3.0.0 已撤回。确认更新将托管服务降至 2.6.1，保留原目录、输出与设置，可撤销此更改。',
            '3.0.0 was withdrawn. Confirm Update to downgrade the managed service to 2.6.1. The previous folder, outputs and settings are kept. You can undo this change.'));
        }
        if (info.lite) lines.push(info.caj ? tr('支持 CAJ', 'CAJ available') : tr('仅 PDF', 'PDF only'));
        else if (!info.running && !lite) lines.push(tr('模型 · ', 'Models · ') + (info.models
          ? active.modelVersion || tr('已找到，版本待验证', 'Detected, version unverified') : tr('缺失', 'Missing')));
      }
      if (active.service && lite !== !!info.lite && !info.upgrade) {
        block(lite ? tr('已有本地版，可直接选择官方云端识别。请用本地版方案维护。', 'Local already supports cloud parsing. Choose Local to maintain this service.')
          : tr('请选择轻量版维护，或选择“安装缺失组件”增装本地版。', 'Select Cloud only for maintenance or Install missing components to add local parsing.'));
      }
      if (info.upgrade && !lite) lines.push(tr('增装本地版，保留已有输出和设置。', 'Add local parsing and retain existing outputs and settings.'));
      if (install && !info.upgrade && (reuseService || active.service && info.serviceOK)) lines.push(tr('复用本机服务', 'Reuse local service'));
      if (install && active.service && !info.upgrade && !info.serviceOK) block(tr('请选择“修复”以恢复服务。', 'Choose Repair to restore the service.'));
      if (install && info.running && lite !== info.lite) block(tr('已有其他版本正在运行，请在空闲时停止并重新预览。', 'Another edition is running. Stop it when idle and preview again.'));
      const prepare = info.upgrade || (install && !active.service && !reuseService) || (replace && active.service);
      if (lite) {
        lines.push(tr('轻量版仅支持主动确认的官方云端识别，可能消耗额度。不会自动上传。', 'Cloud only requires confirmation for each batch and may use quota. No automatic uploads.'));
        if (prepare) {
          space += 1;
          lines.push(tr('轻量服务 ', 'Cloud service ') + COMPONENT_VERSION + ' · API 1 · Python 3.12.15');
          if (options.withCaj || active.caj) lines.push('caj2pdf 0.8.1 (GitHub)');
        }
        if (reuseService && options.withCaj && !info.caj) block(tr('请在原安装中添加 CAJ 转换器。', 'Add the CAJ converter to the original installation.'));
      }
      else if (prepare) {
        space += 20;
        lines.push(tr('服务 ', 'Service ') + COMPONENT_VERSION + ' · API 1 · Python 3.12.15 · MinerU 4.5.6 · PyTorch cu130 · caj2pdf 0.8.1 (GitHub)',
          tr('模型 ', 'Models ') + MODEL_VERSION + ' · ' + (source === 'huggingface' ? 'Hugging Face' : 'ModelScope'));
        if (replace) lines.push(tr('先校验共享模型，只补缺失或损坏的文件。', 'Verify shared models and download missing or damaged files only.'));
        if (parseFloat(info.driver) >= 580) lines.push('NVIDIA · ' + info.driver);
        else block(tr('需要 NVIDIA 显卡与兼容 CUDA 13 的驱动（580 或更高）。可选择轻量版或仅安装 CLI。',
          'Requires an NVIDIA GPU with a CUDA 13 driver (580 or newer). Cloud only and CLI-only setup remain available.'));
      }
    }
    if (notebook) {
      const state = info.cli ? status(info.cliVersion, NLM_VERSION, !!info.cliVersion) : tr('缺失', 'Missing');
      lines.push('Gemini Notebook CLI · ' + state + (info.cli ? ' · ' + origin(active.cli) + ' · ' + (info.cliVersion || '?') + '\n' + info.cli : ''));
      if (install && (cli || active.cli && info.cliVersion === NLM_VERSION)) lines.push(tr('复用 CLI', 'Reuse CLI'));
      if (install && active.cli && info.cliVersion !== NLM_VERSION) block(tr('请修复或更新托管 CLI。', 'Repair or update the managed CLI.'));
      if ((install && !active.cli && !cli) || (replace && active.cli)) {
        space += 1;
        lines.push('Gemini Notebook CLI ' + NLM_VERSION + ' · PyPI · Python 3.12.15');
        if (install && info.cli) lines.push(tr('未确认兼容性，改用独立安装。保留外部文件。', 'Compatibility unconfirmed. Switch to a separate install and keep external files.'));
      }
    }
    if (action === 'uninstall') lines.push(tr('仅停用所选托管组件。保留程序、文档与凭据，可回退。', 'Deactivate selected managed components. Programs, documents and credentials stay available for rollback.'));
  }
  if (info.switching) {
    const live = info.health;
    if (live && live.api_version !== 1) {
      block(tr('端口上有旧版或其他服务。请等待空闲后从原目录运行 stop.cmd，再重新预览。',
        'An older or different service is listening. When idle, run stop.cmd in its folder and preview again.'));
    }
    else if (live && (!live.idle || live.clients > 0)) {
      block(tr('还有任务或活动客户端。请在服务空闲后重新预览。', 'Jobs or clients are active. Preview again when the service is idle.'));
    }
    else if (action !== 'uninstall') {
      lines.push(tr('确认后验证候选服务，再于空闲时切换。检查失败保留原版本。', 'Confirm to check the candidate and switch when idle. Failed checks keep the previous version.'));
    }
  }
  const reuseOnly = install && (!service || reuseService) && (!notebook || !!cli);
  if (!reuseOnly) lines.push(tr('安装器', 'Installer') + ' · GitHub v' + COMPONENT_VERSION);
  if (space) lines.push('uv 0.13.1 · GitHub · PyPI');
  lines.push(tr('预计新增空间约 ', 'Estimated additional space ≈ ') + space + ' GiB');
  return { options: { ...options, cli, reuseService }, reuseOnly, blocked, text: lines.join('\n') };
}

function initComponents(root, field, bind, show, save) {
  const optional = ['withCaj','withNotebook'];
  const controls = ['plan','source','root','action','folder','detect','browse','auto','language','repair', ...optional];
  const prefs = ['root','plan','source'];
  field('root').value = setting('root') || Services.env.get('LOCALAPPDATA');
  for (const k of ['plan','source']) if ([...field(k).options].some(o => o.value === setting(k))) field(k).value = setting(k);
  for (const k of optional) field(k).checked = setting(k) === true;
  let preview;
  function updateControls() {
    const lite = field('plan').value === 'cloud';
    const maintenance = ['uninstall','rollback','verify'].includes(field('action').value);
    field('source').disabled = lite || field('plan').value === 'notebook' || maintenance;
    field('plan').disabled = field('action').value === 'rollback';
    field('cloud-options').hidden = !lite || field('plan').disabled;
    field('withCaj').disabled = maintenance;
    field('start').disabled = !setting('service');
    field('repair').disabled = !setting('serviceRoot');
  }
  function reset() {
    preview = null;
    field('confirm').disabled = true;
    updateControls();
    show('versions', 'XPI ' + COMPONENT_VERSION + ' · ' + tr('服务目标 ', 'Service target ') + COMPONENT_VERSION
      + ' (API 1)' + (field('plan').value === 'cloud' ? '' : tr(' · 模型 ', ' · Models ') + MODEL_VERSION) + ' · CLI ' + NLM_VERSION);
    show('preview', tr('未检测', 'Not checked yet'));
    show('progress', '');
  }
  for (const k of [...prefs,...optional,'action']) field(k).onchange = reset;
  field('root').oninput = reset;
  bind('repair', 'health', async () => {
    field('root').value = setting('serviceRoot');
    field('action').value = 'repair';
    const active = await componentRecord(setting('serviceRoot'), 'active');
    field('plan').value = active?.edition === 'cloud' ? 'cloud' : 'local';
    field('withNotebook').checked = false;
    field('withCaj').checked = !!active?.caj;
    reset();
    field('detect').focus();
    field('detect').click();
  });
  bind('folder', 'progress', async () => {
    const { FilePicker } = ChromeUtils.importESModule('chrome://zotero/content/modules/filePicker.mjs');
    const picker = new FilePicker();
    picker.init(root.ownerGlobal, tr('选择安装目录', 'Choose install folder'), picker.modeGetFolder);
    if (await picker.show() === picker.returnOK) {
      field('root').value = picker.file;
      reset();
    }
  });
  const choices = () => ({
    root: componentRoot(field('root').value), plan: field('plan').value,
    withCaj: !field('cloud-options').hidden && !field('withCaj').disabled && field('withCaj').checked,
    withNotebook: !field('cloud-options').hidden && field('withNotebook').checked,
    source: field('source').value, action: field('action').value
  });
  bind('detect', 'progress', async () => {
    reset();
    if (!Zotero.isWin) throw new Error(tr('组件管理仅支持 Windows。', 'Component management requires Windows.'));
    const options = choices();
    const preferred = field('path').value;
    show('preview', tr('正在检测…', 'Checking…'));
    const info = await inspectComponents(options, preferred);
    if (preferred !== field('path').value || JSON.stringify(options) !== JSON.stringify(choices())) return;
    preview = componentPlan(options, info);
    show('preview', field('action').selectedOptions[0].textContent + '\n' + preview.text, preview.blocked);
    field('confirm').disabled = preview.blocked;
  });
  field('cancel').onclick = async () => {
    field('cancel').disabled = true;
    show('progress', tr('正在取消…', 'Canceling…'));
    try { await cancelComponentAction(); }
    catch {
      show('progress', tr('取消请求失败，请重试。', 'Could not cancel. Try again.'), true);
      field('cancel').disabled = false;
    }
  };
  field('confirm').onclick = async () => {
    if (!preview || preview.blocked) return;
    const { options, reuseOnly } = preview;
    preview = null;
    for (const k of [...controls,'confirm','start']) field(k).disabled = true;
    field('cancel').disabled = false;
    try {
      const labels = {
        check: tr('检查安装条件', 'Checking requirements'), bootstrap: tr('准备 uv', 'Preparing uv'),
        python: tr('准备 Python', 'Preparing Python'), dependencies: tr('安装依赖', 'Installing dependencies'),
        cuda: tr('检查 CUDA', 'Checking CUDA'), caj: tr('安装 CAJ 转换器', 'Installing the CAJ converter'),
        models: tr('下载并验证模型', 'Downloading and verifying models'), notebook: tr('安装 CLI', 'Installing CLI'),
        verify: tr('验证安装', 'Verifying installation'), activate: tr('应用更改', 'Activating components'),
        space: tr('磁盘空间不足。', 'Insufficient disk space.'),
        permission: tr('请检查目录权限。', 'Check the folder permissions.'),
        checksum: tr('文件校验失败。', 'File verification failed.'),
        busy: tr('仍有任务、活动客户端或安装操作，请空闲后重试。', 'Jobs, clients or setup are active. Retry when idle.'),
        auth: tr('本机鉴权失败，请核对服务和访问令牌。', 'Authentication failed. Check the service and local access token.'),
        external: tr('当前端口不属于该托管服务。请等原服务空闲后自行停止再试。', 'This port belongs to a different service. Stop it when idle and retry.'),
        incompatible: tr('服务版本不兼容，请检查组件与插件版本。', 'Incompatible service. Check the components and plugin version.'),
        probe: tr('候选服务健康检查失败，已保留原版本。', 'Candidate health check failed. The previous version was retained.')
      };
      const result = reuseOnly ? { ok: true, cli: options.cli } : await runComponentAction(options, state => {
        if (!field('cancel').disabled) show('progress', labels[state.step] || state.message || state.step);
      });
      if (!result.ok) throw new Error(result.step === 'cancelled' ? tr('已取消。', 'Canceled.') :
        tr('操作失败。', 'Operation failed. ') + (labels[result.message] || ''));
      for (const k of prefs) save(k, options[k]);
      if (options.plan === 'cloud' && options.action === 'install') {
        for (const k of optional) save(k, options[k]);
      }
      const rollback = options.action === 'rollback';
      if (rollback || options.plan !== 'notebook') {
        if (result.service || options.root.toLowerCase() === setting('serviceRoot').toLowerCase()) {
          save('service', result.service || '');
          save('serviceRoot', result.service ? options.root : '');
        }
      }
      if (rollback || includesNotebook(options)) {
        if (result.cli || setting('path').toLowerCase().startsWith(PathUtils.join(options.root, 'ZoteroMinerU').toLowerCase() + '\\')) {
          field('path').value = result.cli || '';
          save('path', field('path').value);
        }
      }
      let msg = tr('操作完成。', 'Done.');
      if (result.service && options.plan !== 'notebook') msg += tr(' 识别时会自动启动托管服务。', ' Managed service starts on demand.');
      if (result.cli && includesNotebook(options)) msg += tr(' 登录请点击“登录 Google 账号”。', ' To sign in, click Sign in to Google.');
      show('progress', msg);
    }
    catch (error) { show('progress', error.message, true); }
    finally {
      for (const k of controls) field(k).disabled = false;
      field('cancel').disabled = true;
      updateControls();
    }
  };
  reset();
  return reset;
}
