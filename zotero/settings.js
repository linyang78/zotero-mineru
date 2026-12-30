function setting(key) {
  return Zotero.Prefs.get('mineruLocal.' + key) || '';
}

function notebookOptions(path = setting('path'), profile = setting('profile')) {
  if (profile && !/^[\w-][\w.-]{0,99}$/.test(profile)) {
    throw new Error('配置名只能包含英文字母、数字、横线、点和下划线。');
  }
  if (path && !/^[a-z]:[\\/].*[\\/]nlm\.exe$/i.test(path)) throw new Error('请选择本机安装的 nlm.exe。');
  return { path, profile };
}

async function findCLI(path) {
  if (path) {
    if (!await IOUtils.exists(path)) throw new Error('指定的 nlm.exe 不存在。');
    return path;
  }
  const { Subprocess } = ChromeUtils.importESModule('resource://gre/modules/Subprocess.sys.mjs');
  const home = Services.dirsvc.get('Home', Components.interfaces.nsIFile).path;
  const installed = PathUtils.join(home, '.local', 'bin', 'nlm.exe');
  if (await IOUtils.exists(installed)) return installed;
  const found = await Subprocess.pathSearch('nlm.exe').catch(() => null);
  if (!found) throw new Error('未找到 nlm.exe，请查看 CLI 项目与安装说明。');
  return found;
}

async function saveServiceSettings(route, body) {
  const token = await credentials();
  const xhr = await Zotero.HTTP.request('POST', SERVICE + route, {
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': route === '/control' ? 'application/json' : 'text/plain' },
    body, logBodyLength: 0, responseType: 'json', successCodes: false,
    anon: true, followRedirects: false, timeout: 10000, errorDelayMax: 0
  }).catch(() => null);
  if (xhr?.status !== 200) throw new Error('保存失败，请检查本机服务版本、访问令牌和输入内容。');
  return xhr.response;
}

async function initPreferences(root) {
  if (root.dataset.initialized) return;
  root.dataset.initialized = 'true';
  const field = id => root.querySelector('#mu-' + id);
  const save = (key, value) => Zotero.Prefs.set('mineruLocal.' + key, value);
  const show = (id, text, error = false) => {
    field(id).textContent = text;
    field(id).dataset.error = String(error);
  };
  function bind(button, target, action) {
    const node = field(button);
    node.onclick = async () => {
      node.disabled = true;
      try { await action(); }
      catch (e) { show(target, e.message || '操作失败，请重试。', true); }
      finally { node.disabled = false; }
    };
  }

  field('tier').value = setting('tier') === 'standard' ? 'standard' : 'advanced';
  field('tier').onchange = () => save('tier', field('tier').value);
  async function refresh() {
    for (const key of ['idle','reserve','apply']) field(key).disabled = true;
    const info = await request('/health');
    const s = info.scheduler;
    if (info.status !== 'ok') throw new Error('服务暂不可用，请检查 start.cmd。');
    show('health', '已连接 · ' + info.gpu + (s ? ' · v' + s.server_version + ' · ' + s.mode : ''));
    if (s) {
      field('idle').value = s.idle_seconds;
      field('reserve').value = s.reserve_mib;
      for (const key of ['idle','reserve','apply']) field(key).disabled = false;
    }
    show('cloud', !info.cloud?.token_setup ? '保存 Token 需要本机服务 1.7.0 或更高版本。'
      : info.cloud.configured ? 'Token 已配置，首次请求时验证有效性。' : '尚未配置 Token。');
  }
  bind('refresh', 'health', refresh);
  bind('apply', 'health', async () => {
    const idle = field('idle').valueAsNumber, reserve = field('reserve').valueAsNumber;
    if (!Number.isInteger(idle) || idle < 30 || idle > 3600 || !Number.isInteger(reserve)
        || reserve < 4096 || reserve > 16384) throw new Error('请设置 30–3600 秒和 4096–16384 MiB 的整数。');
    await saveServiceSettings('/control', JSON.stringify({ action:'configure', idle_seconds:idle, reserve_mib:reserve }));
    show('health', '本机调度设置已保存。');
  });
  bind('save-token', 'cloud', async () => {
    const value = field('token').value.trim();
    field('token').value = '';
    if (!value) throw new Error('请输入 Token。');
    if (!(await request('/health')).cloud?.token_setup) throw new Error('请先启动 1.7.0 或更高版本的本机服务。');
    const result = await saveServiceSettings('/settings/cloud-token', value);
    if (!result?.configured) throw new Error('未确认保存，请检查服务。');
    show('cloud', 'Token 已加密保存，未上传文件。');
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
    save('path', conf.path);
    save('profile', conf.profile);
    save('format', field('format').value);
    return conf;
  }
  bind('browse', 'result', async () => {
    const { FilePicker } = ChromeUtils.importESModule('chrome://zotero/content/modules/filePicker.mjs');
    const picker = new FilePicker();
    picker.init(root.ownerGlobal, '选择 Gemini Notebook CLI 的 nlm.exe', picker.modeOpen);
    picker.appendFilter('Gemini Notebook CLI', 'nlm.exe');
    if (await picker.show() === picker.returnOK) {
      field('path').value = notebookOptions(picker.file, '').path;
      show('result', '已选择程序，请保存设置。');
    }
  });
  bind('auto', 'result', async () => {
    field('path').value = '';
    field('path').placeholder = await findCLI('');
    show('result', '已检测到 CLI，请保存设置。');
  });
  bind('save', 'result', async () => {
    await saveOptions();
    show('result', 'Gemini Notebook 设置已保存。');
  });
  async function connect(login) {
    const conf = await saveOptions();
    if (login) {
      show('result', '请在浏览器中完成 Google 登录。');
      await nlm(['login', '--storage', 'protected'], conf);
    }
    show('result', '正在读取笔记本列表…');
    const books = await nlm(['notebook', 'list'], conf);
    if (!Array.isArray(books)) throw new Error('无法读取笔记本列表。');
    show('result', '连接成功，可访问 ' + books.length + ' 个笔记本。');
  }
  bind('login', 'result', () => connect(true));
  bind('check', 'result', () => connect(false));
  if (!field('path').value) findCLI('').then(path => { field('path').placeholder = path; }).catch(() => {});
  try { await refresh(); }
  catch (e) { show('health', e.message, true); }
}
