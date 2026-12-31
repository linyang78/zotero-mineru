// Appended only to the test XPI in the disposable profile.
async function waitFor(check, what) {
  for (let i = 0; i < 250; i++) {
    if (check()) return;
    await Zotero.Promise.delay(40);
  }
  throw new Error('Timeout waiting for ' + what);
}

async function testNotebook(window, command) {
  const books = [
    { id: '11111111-1111-4111-8111-111111111111', title: 'Other', source_count: 0 },
    { id: '22222222-2222-4222-8222-222222222222', title: '电机 诊断', source_count: 5 }
  ];
  const uploads = [];
  const find = id => window.document.querySelector('#mineru-notebook #nb-' + id);
  const checks = () => find('files').querySelectorAll('input[type=checkbox]');
  const change = (id, value, event = 'change') => {
    find(id).value = value;
    find(id).dispatchEvent(new window.Event(event, {bubbles: true}));
  };
  nlm = async args => {
    if (args[0] === 'notebook' && args[1] === 'list') return books;
    if (args[0] !== 'source' || args[1] !== 'add') throw new Error('Unexpected CLI operation');
    uploads.push(args);
    if (uploads.length === 1) throw Object.assign(new Error('Simulated single upload failure'), {retryable:true});
    return {source_id: '33333333-3333-4333-8333-333333333333'};
  };
  async function open() {
    await waitFor(() => find('list')?.querySelector('option[value="' + books[1].id + '"]'), 'notebook list');
    if (find('format').value !== 'md' || !find('upload').disabled || checks().length !== 2) {
      throw new Error('Expected two Markdown files and an unselected notebook');
    }
    change('search', '诊断', 'input');
    await waitFor(() => !find('list').querySelector('option[value="' + books[0].id + '"]'), 'filtered list');
    change('list', books[1].id);
    await waitFor(() => !find('upload').disabled, 'explicit notebook selection');
  }
  await command('上传到 Gemini Notebook…', async () => {
    await open();
    checks()[0].click();
    change('format', 'pdf');
    await waitFor(() => notebookDialog.dataset.preview === 'ready', 'PDF preview');
    await waitFor(() => checks().length === 1, 'PDF selection without CAJ');
    if (checks()[0].checked || !find('upload').disabled) throw new Error('Excluded paper selected again');
    change('format', 'md');
    await waitFor(() => notebookDialog.dataset.preview === 'ready', 'Markdown preview');
    if (checks()[0].checked || !checks()[1].checked) throw new Error('Lost file selection');
    find('all').click();
    if (![...checks()].every(c => c.checked)) throw new Error('Select all failed');
    find('cancel').click();
  });
  if (uploads.length) throw new Error('Cancel sent an upload');
  await command('上传到 Gemini Notebook…', async () => {
    await open();
    find('upload').click();
    await waitFor(() => find('cancel')?.textContent.trim() === '关闭', 'upload summary');
    if (!find('status').textContent.includes('成功 1，失败 1，未上传 0')) {
      throw new Error('Incorrect partial failure summary');
    }
    find('cancel').click();
  });
  const titles = uploads.map(args => args[args.indexOf('--title') + 1]);
  if (uploads.length !== 2 || new Set(titles).size !== 2 || !titles.every(t => t.endsWith('.md'))
      || !uploads.every(args => args[2] === books[1].id && args[3] === '--file' && args[4].endsWith('.md'))) {
    throw new Error('Upload target, format, deduplication or continuation failed');
  }
  async function send(mode, summary, stop = false) {
    await command('上传到 Gemini Notebook…', async () => {
      await open();
      change('format', mode);
      await waitFor(() => !find('upload').disabled && notebookDialog.dataset.preview === 'ready', 'upload preview');
      find('upload').click();
      if (stop) find('cancel').click();
      await waitFor(() => find('cancel')?.textContent === '关闭', 'batch completion');
      if (!find('status').textContent.includes(summary)) throw new Error('Incorrect status ' + find('status').textContent);
      find('cancel').click();
    });
  }
  await send('pdf', '成功 1，失败 0，未上传 0');
  if (uploads.length !== 3 || !uploads[2][4].endsWith('.pdf')) throw new Error('PDF upload failed');
  await send('md', '未上传 2', true);
  if (uploads.length !== 3) throw new Error('Upload started after stop');
  const candidates = uploadCandidates;
  uploadCandidates = async items => {
    const rows = await candidates(items);
    rows[0].markdown = null;
    return rows;
  };
  recognize = async () => { throw new ServiceError('MinerU offline'); };
  await send('md', '成功 1，失败 1，未上传 0');
  if (uploads.length !== 4 || uploads[3][4] !== uploads[1][4]) throw new Error('Offline MinerU blocked existing Markdown');
}

async function smoke() {
  const { root, path, data, live } = fixture;
  if (Zotero.DataDirectory.dir !== data || PathUtils.profileDir !== PathUtils.join(root, 'profile')) {
    throw new Error('Expected isolated test library and profile');
  }
  if (!menuID) throw new Error('Menu registration failed');
  Zotero.Prefs.set('mineruLocal.language', 'zh-CN');
  const realNlm = nlm;
  nlm = async () => { throw new Error('Only mock uploads are allowed'); };
  if (fixture.readNotebooks) {
    const list = await realNlm(['notebook', 'list']).catch(() => null);
    if (!Array.isArray(list) || !list.every(n => NOTEBOOK_ID.test(n?.id) && typeof n.title === 'string')) {
      throw new Error('Read-only Gemini Notebook listing failed');
    }
  }
  let posted = 0, polls = 0, simulateError = true;
  if (!live) {
    let kind;
    credentials = async batch => {
      batch.scheduler = true;
      return 'fixture';
    };
    request = async (route, token, path, priority) => {
      if (token !== 'fixture') throw new Error('Missing token');
      if (path) {
        if (priority !== (simulateError ? 'interactive' : 'normal')) throw new Error('Incorrect upload priority');
        kind = path.endsWith('.caj') ? 'caj' : 'pdf';
        const id = ++posted;
        if (simulateError) return {id};
        if (kind === 'caj') return {id, status:'done', cached:true, markdown:PathUtils.join(root, kind, 'paper.md')};
        return {id, status:'queued', position:2, wait_reason:'暂停调度'};
      }
      if (simulateError) return {status: 'error', error: 'test failure'};
      if (++polls === 1) return {status: 'running', position:0};
      return {status: 'done', markdown: PathUtils.join(root, kind, 'paper.md')};
    };
  }
  const parent = new Zotero.Item('journalArticle');
  parent.setField('title', 'MinerU Local smoke test');
  await parent.saveTx();
  const pdf = await Zotero.Attachments.linkFromFile({ file: path, parentItemID: parent.id });
  const selected = [parent, pdf];
  if (!live) {
    const caj = await Zotero.Attachments.linkFromFile({
      file: PathUtils.join(root, '补充.caj'), contentType: 'application/octet-stream'
    });
    selected.push(caj);
  }
  const files = selection(selected, false);
  if (files.length !== selected.length - 1) throw new Error('Selection or deduplication failed');
  if (!live) {
    const failure = await recognize(pdf, {}).catch(e => e.message);
    if (failure !== 'test failure' || linked(pdf)) throw new Error('Error handling failed');
    simulateError = false;
    posted = 0;
  }
  const window = Zotero.getMainWindow();
  const alerts = [];
  window.alert = text => alerts.push(text);
  notebookSources = async () => [];
  let account = 0;
  notebookAccount = async () => String(account).padStart(64, '0');
  async function command(label = '本地识别 PDF / CAJ（跳过已有）', interact) {
    // Each smoke case starts with a fresh mock account. Dedicated tests reuse receipts.
    account++;
    const popup = window.document.createXULElement('menupopup');
    Zotero.MenuManager.updateMenuPopup(popup, 'main/library/item', {
      skipGrouping: true, getContext: () => ({ items: selected })
    });
    popup.dispatchEvent(new window.Event('popupshowing'));
    const menu = popup.querySelector('menu[label="MinerU"]');
    if (!menu || menu.disabled || popup.querySelector('menuitem[label^="MinerU"]')) throw new Error('Expected one MinerU submenu');
    const sub = menu.querySelector('menupopup');
    sub.dispatchEvent(new window.Event('popupshowing'));
    const buttons = [...sub.querySelectorAll('menuitem')];
    const button = buttons.find(node => node.getAttribute('label') === label);
    if (buttons.length !== 6 || !button || button.disabled) throw new Error('Missing action ' + label);
    button.dispatchEvent(new window.Event('command'));
    if (interact) await interact();
    while (busy) await Zotero.Promise.delay(50);
    sub.dispatchEvent(new window.Event('popuphidden'));
    popup.dispatchEvent(new window.Event('popuphidden'));
  }
  if (!live) {
    const book = '11111111-1111-4111-8111-111111111111';
    const sent = [];
    nlm = async args => {
      if (args[0] === 'notebook') return [{ id: book, title: '测试', source_count: 0 }];
      if (posted !== sent.length + 1) throw new Error('Unexpected notebook pre-submission');
      sent.push(args[4]);
      return { source_id: 'mock' };
    };
    await command('上传到 Gemini Notebook…', async () => {
      const get = id => window.document.getElementById('nb-' + id);
      await waitFor(() => get('list')?.options.length, 'new source preview');
      if (posted || !get('files').textContent.includes('先识别再上传')) throw new Error('Unexpected early recognition');
      get('list').value = book;
      get('list').dispatchEvent(new window.Event('change'));
      await waitFor(() => !get('upload').disabled, 'recognition preview');
      get('upload').click();
      await waitFor(() => get('files').textContent.includes('排队中（第 2 位） · 暂停调度'), 'queue status');
      await waitFor(() => get('files').textContent.includes('识别中'), 'running job');
      await waitFor(() => get('cancel').textContent === '关闭', 'recognition before upload');
      if (polls !== 2 || !get('files').textContent.includes('已上传（复用缓存）')) {
        throw new Error('Unexpected polls or missing cache status');
      }
      get('cancel').click();
    });
    if (sent.length !== 2 || !sent.every(path => path.endsWith('.md'))) throw new Error('Expected generated Markdown only');
  }
  await command();
  if (alerts.length) throw new Error(alerts.join('\n'));
  await command();
  if (alerts.length) throw new Error(alerts.join('\n'));
  if (!live && posted !== files.length) throw new Error('Jobs repeated');
  const output = selection(selected, true);
  if (output.length !== files.length || !linked(pdf)) throw new Error('Attachment lookup failed');
  for (const md of output) {
    const folder = PathUtils.join(root, 'out');
    await exportMarkdown(md, folder);
    await exportMarkdown(md, folder);
  }
  if (!live) {
    selected.push(...output);
    await testNotebook(window, command);
    if (alerts.length) throw new Error('Unexpected Gemini Notebook alert');
  }
  return 'PASS Zotero ' + Zotero.version + ' with ' + files.length + ' sources, linked Markdown and duplicate-safe exports'
    + (live ? '' : ', mocked Gemini Notebook dialog and batch') + (fixture.readNotebooks ? ', read-only list' : '');
}

Zotero.uiReadyPromise.then(async () => {
  let report;
  try {
    await Zotero.Promise.delay(500);
    report = await smoke();
  }
  catch (e) {
    report = String(e) + '\n' + e.stack;
  }
  await IOUtils.writeUTF8(PathUtils.join(fixture.root, 'report.txt'), report);
  Zotero.Utilities.Internal.quit();
});
