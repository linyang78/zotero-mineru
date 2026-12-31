let readerSection, readerObserver;
const readerPanels = new Map();
const readerRefresh = new WeakMap();

function writeReaderContent(html, text) {
  const transfer = Components.classes['@mozilla.org/widget/transferable;1'].createInstance(Components.interfaces.nsITransferable);
  transfer.init(null);
  for (const [type, data] of [['text/html',html], ['text/plain',text]]) {
    const value = Components.classes['@mozilla.org/supports-string;1'].createInstance(Components.interfaces.nsISupportsString);
    value.data = data;
    transfer.addDataFlavor(type);
    transfer.setTransferData(type, value);
  }
  Services.clipboard.setData(transfer, null, Components.interfaces.nsIClipboard.kGlobalClipboard);
}

// Copy only the article produced by renderMarkdown. Re-encode decoded local images without their file paths.
function readerContent(window, article) {
  const copy = article.cloneNode(true);
  for (const button of copy.querySelectorAll('button')) button.remove();
  const sources = article.querySelectorAll('img');
  const canvas = window.document.createElementNS('http://www.w3.org/1999/xhtml','canvas');
  let pixels = 0;
  for (const [index, img] of [...copy.querySelectorAll('img')].entries()) {
    const src = sources[index];
    pixels += src.naturalWidth * src.naturalHeight;
    if (!src.src.startsWith('blob:') || !src.naturalWidth || pixels > 16000000) {
      throw new Error(tr('图片不可用或过大，请改用导出。','Images unavailable or too large. Use Export instead.'));
    }
    canvas.width = src.naturalWidth;
    canvas.height = src.naturalHeight;
    canvas.getContext('2d').drawImage(src,0,0);
    const png = canvas.toDataURL('image/png');
    if (!png.startsWith('data:image/png;base64,')) throw new Error(tr('图片复制失败。','Could not copy the image.'));
    img.src = png;
  }
  return new window.XMLSerializer().serializeToString(copy);
}

function readerSource(body) {
  const tabID = body.closest('item-pane-custom-section')?.tabID;
  if (!tabID || !body.ownerGlobal.Zotero_Tabs) return null;
  const tab = body.ownerGlobal.Zotero_Tabs.getTabInfo(tabID);
  if (tab.subType !== 'pdf') return null;
  const item = Zotero.Items.get(tab.data.itemID);
  return item?.libraryID === Zotero.Libraries.userLibraryID && !item.deleted ? item : null;
}

function readerPage(panel, doc) {
  if (!doc.mapped || doc.problem) return null;
  const reader = Zotero.Reader.getByTabID(panel.tabID);
  if (reader?.itemID !== panel.source.id || reader.splitType) return null;
  // The last-page setting is shared across windows. Require this tab's own PDF view to agree.
  const index = panel.source.getAttachmentLastPageIndex();
  const stats = reader._state?.primaryViewStats;
  if (!Number.isInteger(index) || stats?.pageIndex !== index || stats.pagesCount !== doc.pages.length) return null;
  return doc.pages[index] || null;
}

function clearReaderPanel(body) {
  const panel = readerPanels.get(body);
  if (!panel) return;
  panel.window.clearTimeout(panel.timer);
  readerPanels.delete(body);
  body.replaceChildren();
}

function updateReaderPanel(body, reload = false) {
  const panel = readerPanels.get(body);
  if (!panel) return;
  const { window, source, tabID, section } = panel;
  if (reload) panel.doc = null;
  const revision = ++panel.revision;
  const current = () => readerPanels.get(body) === panel && panel.revision === revision && body.isConnected &&
    section.open && window.Zotero_Tabs.selectedID === tabID;
  window.clearTimeout(panel.timer);
  if (!current()) return;
  const get = id => body.querySelector('.mr-side-' + id);
  for (const id of ['copy','rich','open']) get(id).disabled = true;
  get('content').inert = true;
  get('result').textContent = '';
  get('status').textContent = tr('正在检查 Markdown…','Checking Markdown…');
  panel.timer = window.setTimeout(async () => {
    try {
      if (!current()) return;
      const md = linked(source);
      if (!md || source.deleted) throw new Error(tr('尚未关联 Markdown。请先识别此附件。','No Markdown linked yet. Parse this attachment first.'));
      const stamp = [await fileVersion(source.getFilePath()), await fileVersion(md.getFilePath())].join('/');
      let doc = panel.doc;
      if (!doc || doc.md !== md || stamp !== panel.stamp || doc.path !== md.getFilePath()
          || doc.sourcePath !== source.getFilePath()) doc = await reviewDocument([source]);
      if (doc.source.id !== source.id) throw reviewConflict();
      if (!current()) return;
      panel.doc = doc;
      panel.stamp = stamp;
      const page = readerPage(panel,doc);
      const selected = page || { start:0, end:doc.text.length, formulas:doc.pages.flatMap(p => p.formulas) };
      const text = doc.text.slice(selected.start,selected.end);
      const content = window.document.createElementNS('http://www.w3.org/1999/xhtml','div');
      content.className = 'mr-side-content';
      content.tabIndex = 0;
      await renderMarkdown(window,content,doc,selected,null);
      if (!current()) return;
      get('content').replaceWith(content);
      get('status').textContent = page ? tr('第 ' + page.number + ' / ' + doc.pages.length + ' 页','Page ' + page.number + ' / ' + doc.pages.length)
        : doc.problem || tr('无法确认页码映射，显示完整 Markdown。','Page mapping unavailable. Showing all Markdown.');
      panel.number = page?.number;
      for (const id of ['copy','rich','open']) {
        get(id).disabled = false;
        get(id).onclick = () => {
          if (!current() || source.deleted || linked(source) !== md || readerPage(panel,doc)?.number !== page?.number) {
            updateReaderPanel(body,true);
            return;
          }
          if (id === 'open') {
            showWorkspace(window,[source],page?.number || 1).addEventListener('close',() => updateReaderPanel(body,true),{once:true});
            return;
          }
          try {
            if (id === 'copy') Zotero.Utilities.Internal.copyTextToClipboard(text);
            else writeReaderContent(readerContent(window,content.querySelector('article')),text);
            get('result').textContent = tr('已复制','Copied');
          }
          catch (error) { get('result').textContent = error.message || tr('复制失败','Copy failed'); }
        };
      }
    }
    catch (error) {
      if (!current()) return;
      get('content').replaceChildren();
      get('status').textContent = error.message || tr('无法读取 Markdown。','Cannot read Markdown.');
    }
  },120);
}

function registerReaderSidebar(id) {
  if (readerSection) return readerSection;
  readerSection = Zotero.ItemPaneManager.registerSection({
    paneID:'mineru-markdown', pluginID:id,
    header:{ l10nID:'zotero-mineru-reader-header', icon:'chrome://zotero/skin/itempane/16/abstract.svg' },
    sidenav:{ l10nID:'zotero-mineru-reader-button', icon:'chrome://zotero/skin/itempane/20/abstract.svg' },
    onInit({doc, body, refresh}) {
      doc.defaultView.MozXULElement.insertFTLIfNeeded('zotero-mineru.ftl');
      readerRefresh.set(body, refresh);
    },
    onItemChange({body,tabType,setEnabled}) {
      const source = tabType === 'reader' && readerSource(body);
      if (readerPanels.get(body)?.source !== source) clearReaderPanel(body);
      setEnabled(!!source);
      // A reader tab can finish loading before its context pane is expanded.
      if (source) Zotero.Promise.delay(50).then(() => {
        const section = body.closest('item-pane-custom-section');
        if (readerSection && body.isConnected && section?.open && !readerPanels.has(body)
            && body.ownerGlobal.Zotero_Tabs.selectedID === section.tabID) return readerRefresh.get(body)?.();
      });
    },
    onRender({body,tabType}) {
      if (tabType !== 'reader') return;
      const source = readerSource(body);
      if (!source) return;
      const window = body.ownerGlobal, section = body.closest('item-pane-custom-section');
      clearReaderPanel(body);
      const fragment = window.MozXULElement.parseXULToFragment(`
        <div xmlns="http://www.w3.org/1999/xhtml" class="mineru-reader-panel">
          <style>
            .mineru-reader-panel { min-width:0; padding:6px; overflow-wrap:anywhere; }
            .mineru-reader-panel .mr-side-tools { display:flex; flex-wrap:wrap; gap:4px; margin:6px 0; }
            .mineru-reader-panel button { font:inherit; border-radius:5px; padding:3px 6px; }
            .mineru-reader-panel .mr-side-content { max-height:56vh; overflow:auto; padding:6px 4px; }
            .mineru-reader-panel .mr-side-content article { font-size:14px; }
            .mineru-reader-panel .mineru-locate { display:none; }
          </style>
          <div class="mr-side-status" role="status"></div>
          <div class="mr-side-tools">
            <button class="mr-side-open" disabled="disabled" data-en="Workspace">对照工作区</button>
            <button class="mr-side-copy" disabled="disabled" data-en="Copy Markdown">复制 Markdown</button>
            <button class="mr-side-rich" disabled="disabled" data-en="Copy text and images">复制图文</button>
            <button class="mr-side-refresh" data-en="Refresh">刷新</button>
          </div>
          <div class="mr-side-result" role="status"></div>
          <div class="mr-side-content"></div>
        </div>`);
      localize(fragment.firstElementChild);
      body.replaceChildren(fragment);
      readerPanels.set(body,{ window, source, section, tabID:section.tabID, revision:0 });
      body.querySelector('.mr-side-refresh').onclick = () => updateReaderPanel(body,true);
    },
    onAsyncRender({body}) { updateReaderPanel(body); },
    onToggle({body}) { updateReaderPanel(body); },
    onDestroy({body}) { readerRefresh.delete(body); clearReaderPanel(body); }
  });
  if (!readerSection) return false;
  readerObserver = Zotero.Notifier.registerObserver({
    notify(action,type,ids) {
      for (const [body,panel] of readerPanels) {
        if (type === 'file' && action === 'pageChange' && ids.includes(panel.source.id)
            || type === 'tab' && ['select','load'].includes(action) && ids.includes(panel.tabID)) {
          updateReaderPanel(body);
        }
        if (type === 'item' && ids.some(i => i === panel.source.id || i === panel.doc?.md.id)) updateReaderPanel(body,true);
      }
    }
  }, ['file','tab','item'], 'mineru-reader');
  return readerSection;
}

function unregisterReaderSidebar() {
  if (readerObserver) Zotero.Notifier.unregisterObserver(readerObserver);
  readerObserver = null;
  for (const body of readerPanels.keys()) clearReaderPanel(body);
  if (readerSection) Zotero.ItemPaneManager.unregisterSection(readerSection);
  readerSection = null;
  // A dangling Fluent resource stops Zotero from translating the library context menu.
  for (const win of [...Zotero.getMainWindows(), ...Services.wm.getEnumerator('zotero:reader')]) {
    win.document.querySelector('link[rel="localization"][href="zotero-mineru.ftl"]')?.remove();
  }
}
