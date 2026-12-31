// Real Zotero XHR and Gecko Subprocess. The peers are private local test fixtures.
async function qaTransport(window, root, check) {
  const error = task => task.catch(e => e);
  const tokenFile = PathUtils.join(root, 'token');
  check((await error(credentials())) instanceof ServiceError, 'H01', '找不到临时令牌时拒绝请求');
  await IOUtils.writeUTF8(tokenFile, '   ');
  check((await error(credentials())) instanceof ServiceError, 'H02', '拒绝空白令牌');
  await IOUtils.writeUTF8(tokenFile, ' local-test\n');
  const batch = {};
  const token = await credentials(batch);
  const path = PathUtils.join(root, '论文 A & B #1.pdf');
  const echo = await request('/echo', token, path);
  check(echo.auth && echo.path === path, 'H03', '真实 XHR POST 往返，中文特殊字符和 Bearer 头匹配');
  check(!('priority' in echo), 'H07', '旧版 POST 只发送文件路径');
  const priority = await request('/echo', token, path, 'interactive');
  check(batch.scheduler && priority.priority === 'interactive' && priority.path === path,
    'H08', '从回环服务探测调度能力并按约定发送优先级');
  const cloudEcho = await request('/echo', token, path, 'normal', 'cloud');
  check(!('provider' in priority) && cloudEcho.provider === 'cloud' && cloudEcho.auth,
    'H09', '仅显式云端请求携带 provider=cloud，仍用回环鉴权');
  for (const status of [401,403]) {
    const e = await error(request('/' + status, token));
    check(e instanceof ServiceError && e.message.includes('令牌'), 'H' + status, 'HTTP ' + status + ' 中止并提示鉴权');
  }
  for (const status of [400,404,500]) {
    const e = await error(request('/' + status, token));
    check(e.message === 'synthetic error', 'H' + status, 'HTTP ' + status + ' 展示服务详情');
  }
  check((await error(request('/invalid'))) instanceof ServiceError, 'H04', '响应不是 JSON 时安全报错');
  check((await error(request('/disconnect'))) instanceof ServiceError, 'H05', '服务断开时提示不可用');
  check((await error(request('/302', token))) instanceof Error, 'H06', '不跟随重定向，回环服务器核对未收到第二次访问');
  const book = '12345678-1111-4111-8111-000000000001';
  const books = await nlm(['notebook','list']);
  check(books[0]?.id === book && books[0].title === '合成测试', 'C01', '实际 CLI 解析模拟客户端笔记本列表和中文输出');
  for (const ext of ['md','pdf']) {
    const name = '合成 论文 & 中文 (1) – #1.' + ext;
    const local = PathUtils.join(root, 'test.' + ext);
    await IOUtils.writeUTF8(local, 'synthetic');
    const r = await nlm(['source','add', book, '--file', local, '--title', name, '--wait']);
    check(r.title === name && r.source_id === '98765432-1111-4111-8111-000000000002', 'C-' + ext,
      ext + ' 参数、路径、等待及来源改名经已安装 CLI，云端客户端为本地替身');
  }
  for (const [args, id, match] of [
    [['missing'], 'C02', '无法运行'],
    [['bad-json'], 'C03', '无法读取'],
    [['error', 'authentication expired'], 'C04', '登录'],
    [['error', 'source limit'], 'C05', '配额'],
    [['sleep'], 'C06', '超时'],
    [['error','Source processing timed out'], 'C07', '超时']
  ]) {
    const e = await error(nlm(args));
    check(e instanceof NotebookError && e.message.includes(match) && !e.message.includes('SYNTHETIC_PRIVATE'),
      id, 'CLI ' + args.join(' ') + ' 提示且不泄露原始诊断');
  }
  const generic = await error(nlm(['error','bad document']));
  check(generic instanceof Error && !(generic instanceof NotebookError) && !generic.message.includes('SYNTHETIC_PRIVATE'),
    'C08', '普通文件错误可继续，隐藏 CLI 诊断');
  const large = await nlm(['large']);
  check(large[0] === '电机'.repeat(50000), 'C09', '并行读取大体积标准输出与错误流，UTF-8 无截断');
  const plan = { root: PathUtils.join(root, '测试 组件'), plan: 'notebook', action: 'verify', source: 'huggingface' };
  const verify = () => runComponentAction(plan, () => {});
  const corrupt = await error(verify());
  check(corrupt.message.includes('SHA-256') && !await IOUtils.exists(plan.root),
    'W01', '损坏的安装包在执行前拦截');
  const result = await verify();
  check(result.done && !result.ok, 'W02', '验证通过的安装程序在隔离目录执行并报告 CLI 缺失');
  const original = { request, managedPython };
  const health = await request('/health');
  check(supportedService({ ...health, edition: 'cloud', engine: 'cloud', api_version: 1 })
    && !supportedService({ ...health, engine: 'cloud' }), 'L06', '轻量版仅接受显式声明的兼容接口');
  let starts = 0;
  try {
    const off = async () => { throw new OfflineError('offline'); };
    Zotero.Prefs.set('mineruLocal.service', PathUtils.join(root, 'synthetic-service'));
    managedPython = async () => { starts++; return { finished: Promise.resolve(1) }; };
    request = async () => starts ? health : off();
    const pair = await Promise.all([credentials(), credentials()]);
    check(starts === 1 && pair.every(t => t === token), 'L01', '首次请求自动启动，并发请求只启动一次');
    starts = 0;
    for (const info of [{ ...health, engine: 'other' }, { ...health, api_version: 9 },
      { ...health, api_version: 1, install_id: 'different' }]) {
      request = async () => info;
      if (!(await error(credentials()) instanceof ServiceError)) throw new Error('Accepted foreign service');
    }
    check(!starts, 'L02', '端口被占、接口不兼容、安装身份异常不重启或发送凭据');
    request = off;
    check((await error(credentials())) instanceof ServiceError && starts === 2,
      'L03', '进程提前退出最多尝试两次');
    await beginBatchLease(token);
    check(batchLease, 'L04', '开始任务后建立客户端心跳');
    await endBatchLease();
    check(!batchLease, 'L05', '批次完成释放租约');
  }
  finally {
    ({ request, managedPython } = original);
    Zotero.Prefs.set('mineruLocal.service', '');
    await endBatchLease();
  }
}
