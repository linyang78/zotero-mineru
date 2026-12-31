const NLM_VERSION = '0.21.3';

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

async function inspectComponents({ root, plan, action }, preferredCLI) {
  const active = await componentRecord(root, 'active') || {};
  const previous = action === 'rollback' && await componentRecord(root, 'previous');
  const info = { active, previous };
  if (action === 'rollback') return info;
  if (plan !== 'notebook') {
    const folder = active.service || root;
    const path = (...parts) => PathUtils.join(folder, ...parts);
    const version = (await IOUtils.readJSON(path('zotero', 'manifest.json')).catch(() => null))?.version;
    const server = await fileVersion(path('server.py')) && await fileVersion(path('.venv', 'Scripts', 'python.exe'));
    const models = await fileVersion(path('models', 'MinerU2.5-Pro-2605-1.2B', 'model.safetensors'))
      && await fileVersion(path('models', 'MinerU-4.5_models_torch', 'manifest.json'));
    const caj = await fileVersion(path('.local', 'caj2pdf', 'caj2pdf.exe'));
    info.serviceOK = !!(server && models && caj);
    info.serviceVersion = active.serviceVersion || (server && version);
    if (!active.service && !info.serviceOK && action === 'install') {
      const health = await request('/health').catch(() => null);
      if (health?.status === 'ok' && health.engine === 'lmdeploy' && health.scheduler?.server_version) {
        info.serviceVersion = health.scheduler.server_version;
        info.running = info.serviceOK = true;
      }
    }
    if (['install','repair','update'].includes(action) && !(action === 'install' && info.serviceOK)) {
      info.driver = await nvidiaDriver().catch(() => '');
    }
  }
  if (plan !== 'local') {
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
  const local = plan !== 'notebook', notebook = plan !== 'local';
  const reuseService = local && install && !active.service && !!info.serviceOK;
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
    if (!install && !(local && active.service) && !(notebook && active.cli)) {
      block(tr('所选方案没有托管组件。外部安装请使用原安装工具维护。', 'No managed components selected. Maintain external installations with their original tools.'));
    }
    else if ((replace || action === 'verify') && plan === 'full' && !(active.service && active.cli)) {
      block(tr('请在组件方案中单选已托管的组件。', 'Select only the managed component in the Components menu.'));
    }
    if (local) {
      const exists = active.service || info.serviceVersion || info.serviceOK;
      const state = exists ? status(info.serviceVersion, COMPONENT_VERSION, info.serviceOK) : tr('缺失', 'Missing');
      lines.push('MinerU · ' + state + (exists ? ' · ' + origin(active.service) + ' · ' + (info.serviceVersion || '?') : ''));
      if (exists) lines.push(active.service || (info.running ? SERVICE : root));
      if (install && info.serviceOK) lines.push(tr('复用本机服务', 'Reuse local service'));
      if (install && active.service && !info.serviceOK) block(tr('请选择“修复”以恢复服务。', 'Choose Repair to restore the service.'));
      if ((install && !active.service && !reuseService) || (replace && active.service)) {
        space += 20;
        lines.push(tr('服务 ', 'Service ') + COMPONENT_VERSION + ' · Python 3.12.15 · MinerU 4.5.6 · PyTorch cu130 · caj2pdf 0.8.1 (GitHub)',
          'MinerU 4.5 + 2.5 Pro VLM · ' + (source === 'huggingface' ? 'Hugging Face' : 'ModelScope'));
        if (parseFloat(info.driver) >= 580) lines.push('NVIDIA · ' + info.driver);
        else block(tr('需要 NVIDIA 显卡与兼容 CUDA 13 的驱动（580 或更高）。仍可单装 CLI。',
          'Requires an NVIDIA GPU with a CUDA 13 driver (580 or newer). CLI-only setup remains available.'));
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
  const reuseOnly = install && (!local || reuseService) && (!notebook || !!cli);
  if (!reuseOnly) lines.push(tr('安装器', 'Installer') + ' · GitHub v' + COMPONENT_VERSION);
  if (space) lines.push('uv 0.13.1 · GitHub · PyPI');
  lines.push(tr('预计新增空间约 ', 'Estimated additional space ≈ ') + space + ' GiB');
  return { options: { ...options, cli, reuseService }, reuseOnly, blocked, text: lines.join('\n') };
}

function initComponents(root, field, bind, show, save) {
  const controls = ['plan','source','root','action','folder','detect','browse','auto','language'];
  const prefs = ['root','plan','source'];
  field('root').value = setting('root') || Services.env.get('LOCALAPPDATA');
  for (const k of ['plan','source']) if ([...field(k).options].some(o => o.value === setting(k))) field(k).value = setting(k);
  let preview;
  function updateControls() {
    field('source').disabled = field('plan').value === 'notebook' || ['uninstall','rollback','verify'].includes(field('action').value);
    field('plan').disabled = field('action').value === 'rollback';
    field('start').disabled = !setting('service');
  }
  function reset() {
    preview = null;
    field('confirm').disabled = true;
    updateControls();
    show('preview', tr('未检测', 'Not checked yet'));
    show('progress', '');
  }
  for (const k of [...prefs,'action']) field(k).onchange = reset;
  field('root').oninput = reset;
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
        busy: tr('组件正在使用，请稍后重试。', 'Component in use. Try again later.')
      };
      const result = reuseOnly ? { ok: true, cli: options.cli } : await runComponentAction(options, state => {
        if (!field('cancel').disabled) show('progress', labels[state.step] || state.message || state.step);
      });
      if (!result.ok) throw new Error(result.step === 'cancelled' ? tr('已取消。', 'Canceled.') :
        tr('操作失败。', 'Operation failed. ') + (labels[result.message] || ''));
      for (const k of prefs) save(k, options[k]);
      const rollback = options.action === 'rollback';
      if (rollback || options.plan !== 'notebook') {
        if (result.service || options.root.toLowerCase() === setting('serviceRoot').toLowerCase()) {
          save('service', result.service || '');
          save('serviceRoot', result.service ? options.root : '');
        }
      }
      if (rollback || options.plan !== 'local') {
        if (result.cli || setting('path').toLowerCase().startsWith(PathUtils.join(options.root, 'ZoteroMinerU').toLowerCase() + '\\')) {
          field('path').value = result.cli || '';
          save('path', field('path').value);
        }
      }
      let msg = tr('操作完成。', 'Done.');
      if (result.service && options.plan !== 'notebook') msg += tr(' 可点击“启动托管服务”。', ' Use Start Managed Service when needed.');
      if (result.cli && options.plan !== 'local') msg += tr(' 登录请点击“登录 Google 账号”。', ' To sign in, click Sign in to Google.');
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
