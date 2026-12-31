// Real PDF reader tabs in a disposable profile. All clipboard writes are intercepted.
async function qaReaderSidebar(window, root, check) {
  const plugin = 'mineru-local@local.zotero', tabs = window.Zotero_Tabs;
  const context = window.document.querySelector('context-pane');
  const saved = { copy:Zotero.Utilities.Internal.copyTextToClipboard, writeReaderContent, showWorkspace,
    language:setting('language'), collapsed:context.collapsed, mode:context.mode, tab:tabs.selectedID };
  const readers = [];
  const wait = async (test, label) => {
    for (let i=0;i<280;i++) {
      if (test()) return;
      await Zotero.Promise.delay(35);
    }
    throw new Error('Reader sidebar timeout: ' + label);
  };
  const details = () => window.document.getElementById(tabs.selectedID + '-context');
  const section = () => details()?.getEnabledPane(readerSection);
  const get = name => section()?.querySelector('.mr-side-' + name);
  const text = () => get('content')?.querySelector('article')?.textContent || '';
  async function expose() {
    context.collapsed = false;
    context.mode = 'item';
    await wait(section,'custom section');
    section().open = true;
    await details().scrollToPane(readerSection,'instant');
  }
  async function open(file) {
    const reader = await Zotero.Reader.open(file.id,{pageIndex:0});
    readers.push(reader);
    await expose();
    return reader;
  }
  const parent = new Zotero.Item('journalArticle');
  parent.setField('title','Synthetic reader cases');
  await parent.saveTx();
  const first = '# Test A\n\n$$x^2$$\n\n![pixel](images/pixel.png)\n\n';
  const second = '# Test B\n\n<script>plain</script>\n![](https://example.invalid/not-loaded)\n';
  async function document(name, mapped) {
    const folder = PathUtils.join(root,name);
    await IOUtils.makeDirectory(PathUtils.join(folder,'images'),{createAncestors:true});
    const file = PathUtils.join(folder,name+'.pdf'), md = PathUtils.join(folder,name+'.md');
    await IOUtils.copy(fixture.pdf,file,{noOverwrite:true});
    await IOUtils.writeUTF8(md,mapped ? first+second : '# Legacy document\n\nNo page anchors.');
    if (mapped) {
      await IOUtils.writeJSON(PathUtils.join(folder,'mineru_pages.json'),{
        version:1,hash:await syncFileHash(md),starts:[0,first.length]
      });
      const pixel = window.atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMwDu0AAAHPARGJD395AAAAAElFTkSuQmCC');
      await IOUtils.write(PathUtils.join(folder,'images','pixel.png'),Uint8Array.from(pixel,c=>c.charCodeAt(0)));
    }
    const source = await Zotero.Attachments.linkFromFile({file,parentItemID:parent.id,contentType:'application/pdf'});
    await Zotero.Attachments.linkFromFile({file:md,parentItemID:parent.id,contentType:'text/markdown',
      title:'MinerU Markdown ['+source.key+'] '+name+'.pdf'});
    return source;
  }
  let copied, rich, workspace;
  try {
    const copy = value => { copied = value; };
    Zotero.Utilities.Internal.copyTextToClipboard = copy;
    writeReaderContent = (html,plain) => { rich = {html,plain}; };
    showWorkspace = (_,items,page) => {
      workspace = {id:items[0].id,page};
      return window.document.createElementNS('http://www.w3.org/1999/xhtml','div');
    };
    if (Zotero.Utilities.Internal.copyTextToClipboard !== copy || writeReaderContent === saved.writeReaderContent) {
      throw new Error('Reader clipboard mocks unavailable');
    }
    Zotero.Prefs.set('mineruLocal.language','zh-CN');
    const a = await document('reader-mapped',true), b = await document('reader-legacy',false);
    check(readerSection && readerObserver && registerReaderSidebar(plugin) === readerSection,
      'RS01','阅读器原生侧栏注册幂等');
    const reader = await open(a);
    await wait(() => text().includes('Test A') && !text().includes('Test B') && !get('copy').disabled,'first page');
    check(section().querySelector('collapsible-section').label === 'MinerU Markdown' && get('copy').textContent.includes('复制')
      && get('content').querySelector('math'), 'RS02','中文环境原生标题和首屏公式可读');
    get('content').querySelector('.mineru-copy').click();
    check(copied === 'x^2', 'RS03','复制 LaTeX，真实剪贴板已拦截');
    get('copy').click();
    get('rich').click();
    check(copied === first && rich?.plain === first && rich.html.includes('data:image/png;base64,') &&
      !/blob:|file:|<button/.test(rich.html),'RS04','复制当前页 Markdown 和内嵌本机图片的图文，不含按钮或文件位置');
    await reader.navigate({pageIndex:1});
    await wait(() => text().includes('Test B') && !text().includes('Test A') && !get('copy').disabled,'page change');
    get('rich').click();
    check(!get('content').querySelector('script,img') && !/<script>|<img|https:\/\/example/.test(rich.html)
      && rich.plain === second,'RS05','翻到第二页后拦截远程图片，脚本仅作文本');
    get('open').click();
    check(workspace?.id === a.id && workspace.page === 2,'RS06','工作区接收当前 PDF 和准确页码');
    await open(b);
    await wait(() => text().includes('Legacy document'),'legacy');
    check(get('status').textContent.includes('完整') && !text().includes('Test B'),
      'RS07','同一父条目的另一附件缺映射时只显示自身整篇');
    tabs.select(reader.tabID);
    await wait(() => tabs.selectedID === reader.tabID && text().includes('Test B') && !get('copy').disabled,'switch back');
    check(!text().includes('Legacy document'),'RS08','切回原阅读器恢复原文档与页码');
    const localeLinks = () => window.document.querySelectorAll('link[rel="localization"][href="zotero-mineru.ftl"]');
    check(localeLinks().length === 1, 'RS12', '多个阅读器共用一份菜单翻译资源');
    unregisterReaderSidebar();
    await wait(() => !details()?.querySelector('.mineru-reader-panel'),'unregister');
    check(!localeLinks().length, 'RS13', '停用后移除翻译资源，文库右键菜单可继续构建');
    check(!readerPanels.size && !readerSection && !readerObserver,'RS09','禁用移除侧栏和监听器');
    Zotero.Prefs.set('mineruLocal.language','en');
    registerReaderSidebar(plugin);
    await expose();
    await wait(() => text().includes('Test B'),'re-enable');
    check(localeLinks().length === 1 && get('open').textContent === 'Workspace' && details().querySelectorAll('.mineru-reader-panel').length === 1,
      'RS10','英文环境重新启用只有一个侧栏');
    for (const reader of readers.splice(0)) tabs.close(reader.tabID);
    await wait(() => !readerPanels.size,'close tabs');
    check(true,'RS11','关闭阅读器标签释放侧栏状态');
  }
  finally {
    for (const reader of readers) if (reader?.tabID) tabs.close(reader.tabID);
    tabs.select(saved.tab);
    context.mode = saved.mode;
    context.collapsed = saved.collapsed;
    Zotero.Prefs.set('mineruLocal.language',saved.language);
    Zotero.Utilities.Internal.copyTextToClipboard = saved.copy;
    ({ writeReaderContent, showWorkspace } = saved);
    if (!readerSection) registerReaderSidebar(plugin);
  }
}
