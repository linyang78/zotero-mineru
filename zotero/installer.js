// The trusted XPI pins the exact installer bytes. Never execute a cached, unverified script.
let componentJob;

function installerHash(bytes) {
  const hash = Components.classes['@mozilla.org/security/hash;1'].createInstance(Components.interfaces.nsICryptoHash);
  hash.init(hash.SHA256);
  hash.update(bytes, bytes.length);
  return Array.from(hash.finish(false), ch => ch.charCodeAt(0).toString(16).padStart(2, '0')).join('');
}

async function componentArchive(job) {
  const cache = PathUtils.join(PathUtils.profileDir, 'zotero-mineru-windows.zip');
  const cached = await IOUtils.read(cache).catch(() => null);
  if (cached && installerHash(cached) === COMPONENT_SHA256) return cached;
  const response = await Zotero.HTTP.request('GET', COMPONENT_URL, {
    anon: true, responseType: 'arraybuffer', timeout: 90000, errorDelayMax: 0,
    requestObserver: xhr => { job.download = xhr; }
  }).catch(() => null);
  job.download = null;
  if (!response?.response) throw new Error(tr('未能获取安装器，请检查网络后重试。', 'Could not download the installer. Check your network and retry.'));
  const bytes = new Uint8Array(response.response);
  if (installerHash(bytes) !== COMPONENT_SHA256) {
    throw new Error(tr('安装包 SHA-256 不匹配，已阻止执行。', 'Installer SHA-256 mismatch. Execution blocked.'));
  }
  await IOUtils.write(cache, bytes, { tmpPath: cache + '.tmp' });
  return bytes;
}

async function extractInstaller(dir, bytes) {
  const archive = PathUtils.join(dir, 'setup.zip');
  await IOUtils.write(archive, bytes, { mode: 'create' });
  const zip = Components.classes['@mozilla.org/libjar/zip-reader;1'].createInstance(Components.interfaces.nsIZipReader);
  zip.open(Zotero.File.pathToFile(archive));
  try {
    const files = zip.findEntries(null);
    while (files.hasMore()) {
      const name = files.getNext();
      if (name === 'agentero/' || name === 'zotero/') continue;
      if (!/^(?:(?:agentero|zotero)\/)?[\w-]+\.[\w]+$/.test(name)) throw new Error('Invalid installer entry');
      const target = PathUtils.join(dir, ...name.split('/'));
      await IOUtils.makeDirectory(PathUtils.parent(target), { ignoreExisting: true });
      zip.extract(name, Zotero.File.pathToFile(target));
    }
  }
  finally { zip.close(); }
}

async function cancelComponentAction() {
  const job = componentJob;
  if (!job) return;
  job.cancelled = true;
  job.download?.abort();
  await IOUtils.writeUTF8(job.state + '.cancel', 'cancel');
}

async function hiddenProcess(command, args, workdir) {
  const { Subprocess } = ChromeUtils.importESModule('resource://gre/modules/Subprocess.sys.mjs');
  const child = await Subprocess.call({ command, arguments: args, workdir, stderr: 'stdout' });
  await child.stdin.close();
  // Drain tool diagnostics without exposing private paths or credentials.
  const drain = async () => { while ((await child.stdout.read()).byteLength) {} };
  return { finished: Promise.all([child.wait(), drain()]).then(([result]) => result.exitCode) };
}

async function runComponentAction(options, onProgress) {
  if (componentJob) throw new Error(tr('组件操作正在进行。', 'A component operation is running.'));
  const temp = Zotero.File.pathToFile(PathUtils.join(PathUtils.tempDir, 'zotero-mineru'));
  temp.createUnique(Components.interfaces.nsIFile.DIRECTORY_TYPE, 0o700);
  const dir = temp.path;
  const job = componentJob = { state: PathUtils.join(dir, 'status.json') };
  try {
    onProgress({ step: 'installer', message: tr('正在校验安装器…', 'Verifying installer…') });
    const bytes = await componentArchive(job);
    if (!job.cancelled) await extractInstaller(dir, bytes);
    if (job.cancelled) throw new Error(tr('已取消。', 'Canceled.'));
    const ps = PathUtils.join(Services.env.get('SystemRoot'), 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const args = ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass',
      '-File', PathUtils.join(dir, 'components.ps1'), '-Root', options.root, '-Plan', options.plan,
      '-Action', options.action, '-Source', options.source, '-State', job.state];
    if (options.cli) args.push('-Cli', options.cli);
    if (options.plan === 'cloud' && options.withNotebook) args.push('-WithNotebook');
    if (options.plan === 'cloud' && options.withCaj) args.push('-WithCaj');
    if (options.reuseService) args.push('-ReuseService');
    const { finished } = await hiddenProcess(ps, args, dir);
    const read = () => IOUtils.readJSON(job.state).catch(() => null);
    let running = true;
    finished.then(() => { running = false; }, () => { running = false; });
    while (running) {
      await Zotero.Promise.delay(500);
      const status = await read();
      if (status && !status.done) onProgress(status);
    }
    const code = await finished;
    const result = await read();
    if (!result?.done || (code !== 0 && result.ok)) throw new Error(tr('安装器异常退出，未确认完成。', 'The installer exited without confirming completion.'));
    return result;
  }
  finally {
    componentJob = null;
    await IOUtils.remove(dir, { recursive: true }).catch(() => {});
  }
}

async function managedPython(args) {
  const dir = setting('service');
  const error = new Error(tr('请先验证托管服务，源码部署请从项目目录运行。', 'Verify the managed service first. Source installs should use the project folder.'));
  if (!/^[a-z]:\\.+\\ZoteroMinerU\\s-[0-9a-f]{8}$/i.test(dir)) throw error;
  const record = await IOUtils.readJSON(PathUtils.join(PathUtils.parent(dir), 'active.json')).catch(() => null);
  if (record?.service !== dir) throw error;
  return hiddenProcess(PathUtils.join(dir, '.venv', 'Scripts', 'python.exe'), ['-B', '-X', 'utf8', ...args], dir);
}

let serviceStartup;

function startManagedService() {
  return serviceStartup ??= waitForService().finally(() => { serviceStartup = null; });
}

async function waitForService() {
  const deadline = Date.now() + 60000;
  let launches = 0, exited = true;
  while (Date.now() < deadline) {
    try {
      const info = await validateService(await request('/health'));
      if (info.status !== 'ok') throw new ServiceError(tr('请等服务停止后再试。', 'Wait for service shutdown and try again.'));
      return info;
    }
    catch (error) {
      if (!(error instanceof OfflineError)) throw error;
    }
    if (exited) {
      if (launches >= 2) throw new ServiceError(tr('服务启动失败，请先验证或修复托管组件。',
        'Service startup failed. Verify or repair the managed installation.'));
      launches++;
      exited = false;
      const { finished } = await managedPython(['server.py']);
      finished.then(() => { exited = true; }, () => { exited = true; });
    }
    await Zotero.Promise.delay(600);
  }
  throw new ServiceError(tr('服务启动超时，请检查服务和端口。', 'Service start timed out. Check the service and port.'));
}

function initAgentero(root, field, bind, show) {
  for (const action of ['apply', 'restore']) {
    bind('agentero-' + action, 'agentero', async () => {
      if (action === 'apply' && setting('service') &&
          await IOUtils.exists(PathUtils.join(setting('service'), '.local', 'cloud-only'))) {
        throw new Error(tr('Agentero 需要本地版。', 'Agentero requires the local edition.'));
      }
      const question = action === 'apply'
        ? tr('请退出 Agentero。备份设置，切换到本机解析并关闭云端故障转移？', 'Quit Agentero. Back up settings, use local parsing and disable cloud failover?')
        : tr('请退出 Agentero。备份当前设置并恢复上次切换前的全部配置？', 'Quit Agentero. Back up current settings and restore all settings from before the last switch?');
      if (!root.ownerGlobal.confirm(question)) return;
      const { finished } = await managedPython(['agentero/configure.py', '--' + action]);
      if (await finished !== 0) throw new Error(tr('请检查 Agentero 是否已退出、配置、备份和服务状态。', 'Check that Agentero is closed and verify settings, backups and service status.'));
      show('agentero', tr('设置已确认，请重开 Agentero。', 'Settings confirmed. Reopen Agentero.'));
    });
  }
}
