async function qaSettings(window, check) {
  async function waitFor(test, label) {
    for (let n=0;n<220;n++) {
      if (test()) return;
      await Zotero.Promise.delay(50);
    }
    throw new Error('Settings timeout: ' + label);
  }
  check(Zotero.PreferencePanes.pluginPanes.some(p => p.id === PANE && p.rawLabel === 'MinerU'),
    'S01', 'Zotero 原生设置页已注册');
  const popup = window.document.createXULElement('menupopup');
  Zotero.MenuManager.updateMenuPopup(popup, 'main/menubar/tools', {skipGrouping:true, getContext:()=>({})});
  popup.dispatchEvent(new window.Event('popupshowing'));
  const button = popup.querySelector('menuitem[label="MinerU 与 Gemini Notebook 设置…"]');
  check(button && !button.disabled,'S02','工具菜单设置项可用');
  button.dispatchEvent(new window.Event('command'));
  popup.dispatchEvent(new window.Event('popuphidden'));
  const prefs = () => Services.wm.getMostRecentWindow('zotero:pref');
  const get = key => prefs()?.document.getElementById('mu-' + key);
  await waitFor(() => get('prefs')?.dataset.initialized, 'pane load');
  const w = prefs();
  try {
    await waitFor(() => get('health').textContent.includes('GPU Test'), 'health');
    check(!get('prefs').closest('[hidden]') && get('idle').value === '300' && get('reserve').value === '5120',
      'S03', '直接进入设置并从回环服务读取当前参数');
    get('tier').value = 'standard';
    get('tier').dispatchEvent(new w.Event('change'));
    const echo = await request('/echo','local-test','C:/synthetic.pdf');
    const cloudEcho = await request('/echo','local-test','C:/synthetic.pdf','normal','cloud');
    check(echo.tier === 'standard' && !cloudEcho.tier, 'S04', '默认精度仅作用于本地');
    get('idle').value = '4';
    get('apply').click();
    await waitFor(() => get('health').textContent.includes('3600'), 'invalid idle');
    get('idle').value = '60';
    get('apply').click();
    await waitFor(() => get('health').textContent.includes('已保存'), 'save control');
    check(true,'S05','调度参数校验和保存');
    get('token').value = 'synthetic-cloud-secret';
    get('save-token').click();
    await waitFor(() => get('cloud').textContent.includes('已加密保存'), 'write token');
    check(!get('token').value && get('token').type === 'password', 'S06', '令牌输入掩码，提交后清空');
    get('profile').value = 'synthetic-qa';
    get('format').value = 'pdf';
    get('check').click();
    await waitFor(() => get('result').textContent.includes('连接成功'), 'CLI test');
    check(setting('profile') === 'synthetic-qa' && setting('format') === 'pdf', 'S07', '保存 CLI 配置及格式，用本地替身检查连接');
    get('profile').value = '../bad';
    get('save').click();
    await waitFor(() => get('result').dataset.error === 'true', 'invalid profile');
    check(setting('profile') === 'synthetic-qa', 'S08', '拒绝非法配置名并保留原设置');
    const switchLanguage = async lang => {
      get('language').value = lang;
      get('language').dispatchEvent(new w.Event('change'));
      await waitFor(() => get('health').textContent.includes('GPU Test'), 'reload localized labels');
    };
    get('idle').value = '120';
    get('token').value = 'unsaved-test';
    await switchLanguage('en');
    const controls = [...get('prefs').querySelectorAll('[data-en]:not([role="status"])')];
    check(controls.length >= 20 && controls.every(el => el.textContent === el.dataset.en)
        && get('prefs').lang === 'en' && get('token').placeholder.includes('Enter')
        && get('token').getAttribute('aria-label') === 'MinerU API token'
        && get('health').textContent.startsWith('Connected') && get('cloud').textContent.includes('No API token'),
      'S09', '即时切换英文并翻译设置、状态、输入提示和无障碍标签');
    check(get('idle').value === '120' && get('token').value === 'unsaved-test'
        && get('profile').value === '../bad' && setting('tier') === 'standard' && setting('format') === 'pdf',
      'S10', '切换语言不会丢失未保存输入、上传偏好或识别精度');
    const english = window.document.createXULElement('menupopup');
    Zotero.MenuManager.updateMenuPopup(english, 'main/menubar/tools', {skipGrouping:true, getContext:()=>({})});
    english.dispatchEvent(new window.Event('popupshowing'));
    check(english.querySelector('menuitem[label="MinerU and Gemini Notebook Settings…"]'),
      'S11', '切换后重新打开工具菜单时使用英文');
    english.dispatchEvent(new window.Event('popuphidden'));
    get('save').click();
    await waitFor(() => get('result').dataset.error === 'true', 'localized validation');
    check(get('result').textContent.includes('profile names'), 'S12', '配置错误提示为英文');
    await switchLanguage('zh-CN');
    check(get('refresh').textContent === '检查服务' && get('token').value === 'unsaved-test' &&
      get('token').getAttribute('aria-label') === '官方 API Token', 'S13', '恢复中文并保留临时令牌输入');
    get('token').value = '';
    await switchLanguage('auto');
    check(setting('language') === 'auto' && get('prefs').lang === uiLanguage(),
      'S14', '切换回跟随 Zotero，立即恢复界面语言');
  }
  finally {
    w.close();
  }
}
