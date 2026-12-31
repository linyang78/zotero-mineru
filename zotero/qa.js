// Test code is only appended to the disposable copy of the extension.
Zotero.uiReadyPromise.then(async () => {
  const { mode, data, root } = fixture;
  if (Zotero.DataDirectory.dir !== data || PathUtils.profileDir !== PathUtils.join(root, 'profile')) {
    throw new Error('Wrong test profile');
  }
  const result = { mode, zotero: Zotero.version, checks: [], documents: [] };
  function check(ok, id, label) {
    if (result.checks.some(c => c.id === id)) throw new Error('Duplicate check ' + id);
    result.checks.push({ id, label, pass: !!ok });
  }
  try {
    if (mode !== 'transport') nlm = async () => { throw new Error('Real Gemini Notebook calls disabled'); };
    const window = Zotero.getMainWindow();
    await Zotero.Promise.delay(500);
    check(menuID && !Zotero.Prefs.get('sync.autoSync'), 'I01', '插件已注册，临时配置与临时数据库匹配，自动同步已关闭');
    result.reopened=mode==='restart' && await IOUtils.exists(PathUtils.join(root,'qa.json'));
    if (result.reopened) check(setting('language')==='zh-CN' && uiLanguage()==='zh-CN',
      'I03','重启后保留已选择的插件语言');
    else check(!setting('language') && uiLanguage() === (/^zh\b/i.test(Zotero.locale) ? 'zh-CN' : 'en'),
      'I02', '未配置语言时跟随 Zotero 当前语言');
    Zotero.Prefs.set('mineruLocal.language', 'zh-CN');
    if (mode === 'gpu') await qaGpu(window, root, check, result);
    if (mode === 'formulas') {
      await qaFormulas(window, root, check, result);
      await qaPDFSymbols(window, check);
    }
    if (mode === 'ui') await qaUI(window, root, check);
    if (mode === 'transport') {
      await qaTransport(window, root, check);
      await qaSettings(window, check);
    }
    if (mode === 'restart') {
      if(result.reopened) {
        await qaNotebookNotesReopen(window,root,check);
        await qaKnowledgeReopen(window,root,check);
      }
      else {
        await qaNotebookNotes(window,root,check);
        await qaKnowledgeIndex(window,root,check);
      }
    }
    if (mode === 'offline') {
      await qaFiles(window, root, check);
      await qaNotebook(window, root, check);
      await qaNotebookNotes(window, root, check);
      await qaNotebookQuery(window, root, check);
      await qaNotebookRead(window, root, check);
      await qaTasks(window, root, check);
      await qaSync(window, root, check);
      await qaAttachment(window, root, check);
      await qaStorage(window, root, check);
      await qaStorageDialog(window, root, check);
      await qaQuality(window, root, check);
      await qaPageChanges(window, root, check);
      await qaReview(window, root, check);
      await qaPDFView(window, root, check);
      await qaMarkdownView(window, root, check);
      await qaWorkspace(window, root, check);
      await qaHistory(window, root, check);
      await qaHistoryBackup(window, root, check);
      await qaHistoryDialog(window, root, check);
      await qaColumns(window, root, check);
      await qaLibraryStatus(window, root, check);
      await qaCollectionRules(window, root, check);
      await qaReaderSidebar(window, root, check);
      await qaDocx(window,root,check);
      await qaExportLatex(window,root,check);
      await qaExportBundle(window,root,check);
      await qaFormats(window,root,check);
      await qaKnowledgeIndex(window,root,check);
      await qaEvidence(window,root,check);
      await qaKnowledge(window,root,check);
    }
  }
  catch (e) {
    result.error = String(e) + '\n' + e.stack;
  }
  await IOUtils.writeUTF8(PathUtils.join(root, 'qa.json'), JSON.stringify(result, null, 2));
  Zotero.Utilities.Internal.quit();
});
