// The review UI never opens a real reader, submits a real job or writes a document here.
async function qaReview(window, root, check) {
  const saved = { reviewDocument, reparsePages, savePageChange, undoPageChange, busy,
    open:Zotero.Reader.open, confirm:window.confirm };
  const get = name => window.document.getElementById('mr-' + name);
  const parts = ['Page one\n\n', 'Original <b>math</b> $x$\n\n', 'Page three\n'];
  const source = { id:777, attachmentFilename:'合成 <b>文档</b>.pdf' };
  const calls = [], readers = [], writes = [];
  let agree = false, question, mapped = true, problem = '', conflict = false, undo = false, caj = false;
  const idle = async () => {
    for (let i=0; i<200; i++) {
      if (!reviewDialog || reviewDialog.getAttribute('aria-busy') === 'false') return;
      await Zotero.Promise.delay(20);
    }
    throw new Error('Review dialog timeout');
  };
  const change = (name, value) => {
    get(name).value = value;
    get(name).dispatchEvent(new window.Event(name === 'after' ? 'input' : 'change'));
  };
  const click = async id => { get(id).click(); await idle(); };
  const open = async () => { showReview(window); await idle(); };
  const close = async () => {
    reviewDialog?.close();
    for (let n=0;reviewDialog && n<200;n++) await Zotero.Promise.delay(10);
  };
  try {
    window.confirm = text => { question = text; return agree; };
    Zotero.Reader.open = async (...args) => { readers.push(args); };
    if (Zotero.Reader.open === saved.open) throw new Error('Reader mock not installed');
    reviewDocument = async () => ({
      source, path:PathUtils.join(root, 'review.md'), sourcePath:PathUtils.join(root, caj ? 'test.caj' : 'test.pdf'),
      text:parts.join(''), mapped, problem, canUndo:undo,
      pages:parts.map((text, i) => ({
        number:i+1, start:parts.slice(0,i).join('').length, end:parts.slice(0,i+1).join('').length,
        blocks:[], formulas:[], issues:i === 1 ? ['<b>核对</b>', '空公式'] : []
      }))
    });
    reparsePages = async (_, start, end, provider, progress) => {
      calls.push([start,end,provider]);
      progress('synthetic');
      const segments = parts.slice(start-1,end);
      return { start, end, segments, before:segments.join(''), after:'Replacement <script>example</script>' };
    };
    savePageChange = async (_, candidate) => {
      if (conflict) throw new Error('模拟编辑冲突');
      writes.push(candidate);
      parts[candidate.start-1] = candidate.after;
      undo = true;
    };
    undoPageChange = async () => {
      const old = writes.at(-1);
      parts[old.start-1] = old.before;
      undo = false;
    };
    await open();
    check(get('page').value === '2' && get('issues').children.length === 2 &&
      get('before').value === parts[1] && !reviewDialog.querySelector('b') && get('run').disabled,
      'R01', '定位首个疑点，列表标题和原文作纯文本，默认未选识别方式');
    await click('open');
    check(readers.length === 1 && readers[0][0] === source.id && readers[0][1].pageIndex === 1, 'R02', '对应原文页码转换为阅读器零基索引');
    await click('next');
    check(get('next').disabled && get('start').value === '3' && get('end').value === '3', 'R03', '切页同步范围，末页不能越界');
    await click('prev');
    change('provider','local');
    change('end','1');
    await click('run');
    check(!calls.length && get('status').dataset.error === 'true', 'R04', '拒绝逆序页码');
    change('end','2');
    await click('run');
    check(calls[0].join() === '2,2,local' && !writes.length && !get('after').readOnly && get('diff').querySelector('ins')
      && !reviewDialog.querySelector('script') && get('page').disabled, 'R05', '本地单页仅预览且可编辑，不解释候选脚本');
    await click('discard');
    check(!writes.length && get('save').disabled && get('before').value === parts[1], 'R06', '放弃候选不写回');
    change('provider','cloud');
    change('end','3');
    await click('run');
    check(calls.length === 1 && question.includes('2–3') && question.includes('mineru.net') && question.includes('额度'),
      'R07', '云端逐次提示范围、目的地与额度，拒绝后零请求');
    agree = true;
    await click('run');
    check(calls[1].join() === '2,3,cloud' && get('after').readOnly && !writes.length, 'R08', '仅处理授权范围，多页边界只读');
    await click('discard');
    change('provider','local');
    await click('run');
    change('after','Manually corrected $y$\n\n');
    agree = false;
    await click('save');
    check(!writes.length && get('diff').textContent.includes('Manually'), 'R09', '修改后刷新差异，取消保存无写入');
    agree = true;
    conflict = true;
    await click('save');
    check(!writes.length && get('after').value.includes('Manually') && get('status').textContent.includes('冲突'),
      'R10', '并发编辑冲突保留候选内容');
    conflict = false;
    await click('save');
    check(writes.length === 1 && get('before').value.includes('Manually') && !get('undo').disabled && !busy,
      'R11', '确认后仅保存校对页并重新加载');
    await click('undo');
    check(get('before').value.includes('Original') && get('undo').disabled && !busy, 'R12', '撤销后显示原文');
    await close();
    mapped = false;
    await open();
    check(get('provider').disabled && get('save').disabled && get('run').disabled && get('warning').textContent.includes('页码')
      && get('before').value === parts.join(''), 'R13', '缺少可信映射时整篇只读');
    await close();
    problem = '原件已变化';
    await open();
    check(get('warning').textContent.includes(problem) && get('open').disabled && get('save').disabled,
      'R14', '原件变化时不提供错误定位或保存');
    await close();
    Zotero.Prefs.set('mineruLocal.language','en');
    mapped = true;
    caj = true;
    problem = '';
    await open();
    check(get('title').textContent === 'MinerU Quality Review' && get('open').disabled && get('warning').textContent.includes('CAJ')
      && get('close').textContent === 'Close', 'R15', '英文窗口与 CAJ 原阅读器提示');
  }
  finally {
    await close();
    ({ reviewDocument, reparsePages, savePageChange, undoPageChange, busy } = saved);
    Zotero.Reader.open = saved.open;
    window.confirm = saved.confirm;
    Zotero.Prefs.set('mineruLocal.language','zh-CN');
  }
}
