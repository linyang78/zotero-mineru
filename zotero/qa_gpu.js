async function qaGpu(window, root, check, result) {
  const [pdf, caj] = fixture.documents;
  const alerts = [], states = [], finished = [];
  window.alert = message => alerts.push(message);
  const health = await request('/health');
  result.device = health;
  check(health.status === 'ok' && health.engine === 'lmdeploy' && /NVIDIA/.test(health.gpu),
    'G01', 'Zotero 通过本机 HTTP 检查 GPU 服务状态');
  const error = await request('/jobs/qa', 'not-a-real-token').catch(e => e);
  check(error instanceof ServiceError && error.message.includes('令牌'), 'G02', '真实服务拒绝错误令牌，插件显示鉴权提示');
  const parent = new Zotero.Item('journalArticle');
  parent.setField('title', 'Synthetic motor experiment');
  await parent.saveTx();
  const input = await Zotero.Attachments.linkFromFile({file: pdf, parentItemID: parent.id});
  const other = await Zotero.Attachments.linkFromFile({file: caj, contentType:'application/octet-stream'});
  const original = request;
  request = async (...args) => {
    const response = await original(...args);
    if (response.id) states.push(response.status);
    if (response.status === 'done') {
      const { pages, seconds, cached } = response;
      finished.push({pages, seconds, cached});
    }
    return response;
  };
  const items = [parent, input, other];
  const popup = window.document.createXULElement('menupopup');
  Zotero.MenuManager.updateMenuPopup(popup, 'main/library/item', {skipGrouping:true,getContext:()=>({items})});
  popup.dispatchEvent(new window.Event('popupshowing'));
  const sub = popup.querySelector('menu[label="MinerU"] > menupopup');
  sub.dispatchEvent(new window.Event('popupshowing'));
  const action = sub.querySelector('menuitem[label^="本地识别"]');
  action.dispatchEvent(new window.Event('command'));
  while (busy) await Zotero.Promise.delay(100);
  sub.dispatchEvent(new window.Event('popuphidden'));
  popup.dispatchEvent(new window.Event('popuphidden'));
  result.states = [...new Set(states)];
  result.finished = finished;
  if (alerts.length) throw new Error('GPU batch error: ' + alerts.join(', '));
  const md = linked(input), attachment = linked(other);
  check(md && md.parentID === parent.id && await md.getFilePathAsync(), 'G03', '合成双页 PDF 通过真实菜单、服务并挂接到父条目');
  check(attachment && !attachment.parentID && attachment.relatedItems.includes(other.key),
    'G04', '合成 CAJ 转换并识别，独立附件建立反向关联');
  const previous = states.length;
  await run(window, items, 'recognize');
  check(previous === states.length && !alerts.length && selection(items, true).length === 2,
    'G05', '重复识别不向服务提交新任务且未重复关联');
  for (const file of [md, attachment]) {
    await exportMarkdown(file, PathUtils.join(root, 'exports'));
  }
  const cached = await request('/jobs', await credentials(), pdf);
  check(cached.cached === true && cached.markdown === md.getFilePath(), 'G06', '再次提交同一合成 PDF，服务复用同一份结果');
}
