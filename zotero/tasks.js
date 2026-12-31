let taskDialog;

function showTaskCenter(window) {
  if (taskDialog?.open) {
    taskDialog.querySelector('#mt-refresh').focus();
    return taskDialog;
  }
  const dialog = taskDialog = window.MozXULElement.parseXULToFragment(`
    <dialog xmlns="http://www.w3.org/1999/xhtml" id="mineru-tasks" aria-labelledby="mt-title">
      <style>
        #mineru-tasks {
          position: fixed; z-index: 10000; inset: 6vh 0 auto; margin: auto;
          width: min(1040px, 92vw); max-height: 88vh; overflow: auto; box-sizing: border-box;
          padding: 20px; font: menu; font-size: 14px; color: CanvasText; background: Canvas;
          color-scheme: light dark; border-radius: 12px; box-shadow: 0 18px 70px #0004;
          border: 1px solid color-mix(in srgb, CanvasText 20%, transparent);
        }
        #mineru-tasks .mt-row { display:flex; align-items:center; flex-wrap:wrap; gap:8px; margin: 0 0 10px; }
        #mineru-tasks [hidden] { display:none !important; }
        #mt-title { font-size: 20px; margin: 0; }
        #mt-version { flex:1; opacity:.8; }
        #mineru-tasks :is(button,select) { padding:5px 9px; border-radius:5px; font:inherit; }
        #mineru-tasks select { padding-inline-end:26px; }
        #mineru-tasks p { margin:8px 0; line-height:1.5; overflow-wrap:anywhere; }
        #mt-stats { display:flex; flex-wrap:wrap; gap:6px 18px; padding:10px 12px; background:color-mix(in srgb,CanvasText 5%,transparent); border-radius:6px; font-variant-numeric:tabular-nums; }
        #mt-stats span:first-child { font-weight:600; }
        #mt-readiness, #mt-calibration, #mt-timing, #mt-tuning details { font-size:13px; }
        #mt-tuning summary { cursor:pointer; }
        #mt-tuning label { display:flex; gap:5px; align-items:center; }
        #mt-history, #mt-files { max-height:44vh; overflow:auto; }
        #mt-files { max-height:14vh; margin-bottom:8px; }
        #mt-files label { display:block; padding:4px; overflow-wrap:anywhere; }
        #mt-history table { width:100%; border-spacing:0; font:inherit; text-align:start; }
        #mt-history th { position:sticky; top:0; background:Canvas; white-space:nowrap; }
        #mt-history :is(th,td) { padding:8px; border-bottom:1px solid color-mix(in srgb, CanvasText 14%, transparent); text-align:start; }
        #mt-history td { vertical-align:top; overflow-wrap:anywhere; line-height:1.45; }
        #mt-history td:first-child { width:23%; }
        #mt-history td:nth-child(2) { width:20%; }
        #mt-history td:nth-child(n+3):nth-child(-n+7) { white-space:nowrap; font-variant-numeric:tabular-nums; }
        #mt-history td:last-child { min-width:100px; text-align:end; }
        #mt-history button { margin:2px; }
        #mt-history small { display:block; opacity:.8; }
        #mt-status, #mt-scan-status { color:light-dark(#145b87,#94caff); }
        #mineru-tasks [data-error="true"] { color:light-dark(#a82015,#ffada3); }
      </style>
      <div class="mt-row">
        <h2 id="mt-title" data-en="MinerU Task Center">MinerU 任务中心</h2>
        <span id="mt-version"></span>
        <button id="mt-scan" data-en="Scan selected items">扫描所选条目</button>
        <button id="mt-refresh" data-en="Refresh">刷新</button>
        <button id="mt-close" data-en="Close">关闭</button>
      </div>
      <p id="mt-scan-status" role="status"></p>
      <div id="mt-pending" hidden="hidden">
        <div id="mt-files"></div>
        <div class="mt-row">
          <button id="mt-local" data-en="Parse checked files locally">本地识别勾选文件</button>
          <button id="mt-cloud" data-en="Review for MinerU Cloud…">确认官方云端识别…</button>
        </div>
      </div>
      <p id="mt-stats"></p>
      <div id="mt-gpu" hidden="hidden">
        <div class="mt-row">
          <label for="mt-strategy" data-en="GPU policy">GPU 策略</label>
          <select id="mt-strategy">
            <option value="balanced" data-en="Balanced">智能均衡</option>
            <option value="fast" data-en="Fast">极速识别</option>
            <option value="low" data-en="Low usage">低占用</option>
            <option value="simulation" data-en="VRAM first">显存优先</option>
          </select>
          <button id="mt-pause" data-en="Pause local queue">暂停本地队列</button>
          <button id="mt-resume" data-en="Resume">继续</button>
          <button id="mt-release" data-en="Release GPU and pause">释放 GPU 并暂停</button>
          <button id="mt-calibrate" data-en="Calibrate GPU…">校准 GPU…</button>
          <button id="mt-cancel_calibration" data-en="Cancel calibration">取消校准</button>
        </div>
        <div id="mt-tuning" hidden="hidden">
          <div class="mt-row">
            <button id="mt-prewarm" data-en="Warm up GPU…">预热 GPU…</button>
            <label><input id="mt-adaptive" type="checkbox"/><span data-en="Adaptive idle timeout">自适应保温</span></label>
            <label id="mt-yield" hidden="hidden"><input id="mt-simulation" type="checkbox" disabled="disabled"/><span data-en="Yield VRAM to other local models">为其他本地模型让出显存</span></label>
            <button id="mt-legacy-off" hidden="hidden" data-en="Turn off legacy monitoring">关闭旧版联动</button>
          </div>
          <p id="mt-readiness"></p>
          <details>
            <summary data-en="Warm-up, idle timeout and VRAM usage">预热、保温与显存说明</summary>
            <p data-en="Warm up with an empty, unpaused local queue. VRAM first runs one job at a time, increases the reserve and unloads idle models immediately. Adaptive timeout can shorten the configured idle limit.">仅在本地队列空闲且未暂停时预热。“显存优先”采用单并发，增加显存预留，并立即卸载空闲模型。自适应保温可缩短已设置的空闲时限。</p>
            <p id="mt-yield-help" data-en="Yielding uses total VRAM occupied by GPU compute processes outside MinerU. This can include non-model workloads. Sustained demand releases MinerU workers. Manual pauses remain in effect. Other processes are never stopped.">让出显存依据 MinerU 以外的 GPU 计算进程显存占用总量，可能包含非模型任务。压力持续时会释放 MinerU 工作进程，保留手动暂停状态，不会停止其他进程。</p>
          </details>
        </div>
        <p id="mt-calibration"></p>
      </div>
      <p id="mt-status" role="status" data-en="Loading tasks…">正在读取任务…</p>
      <div id="mt-history">
        <table>
          <thead><tr>
            <th scope="col" data-en="Document / updated">文档与更新时间</th>
            <th scope="col" data-en="Status / queue">状态与排队位置</th>
            <th scope="col" data-en="Pages">页数</th>
            <th scope="col" data-en="Wait">等待</th>
            <th scope="col" data-en="Estimate">预估</th>
            <th scope="col" data-en="Actual">实耗</th>
            <th scope="col" data-en="Speed">实测速度</th>
            <th scope="col" data-en="Actions">操作</th>
          </tr></thead>
          <tbody id="mt-jobs"></tbody>
        </table>
      </div>
      <p id="mt-timing" data-en="Estimates exclude waiting and model loading. Cold runs include loading. Cloud time includes transfer. Cached results have no processing speed.">预估不含排队和模型加载。冷启动实耗包含加载，云端实耗包含传输。缓存命中不计识别速度。</p>
      <p data-en="Showing active jobs and up to 200 recent results across clients. To link a finished result, select the original Zotero item and run the same parsing command. The service reuses cached results.">显示所有客户端的进行中任务和最近 200 条结果。若已完成的结果尚未关联，请选中 Zotero 原条目再次执行同一识别命令，服务会复用缓存。</p>
    </dialog>`).firstElementChild;
  const get = id => dialog.querySelector('#mt-' + id);
  const element = (tag, text = '') => {
    const node = window.document.createElementNS(dialog.namespaceURI, tag);
    node.textContent = text;
    return node;
  };
  const duration = seconds => Number.isFinite(seconds) && seconds >= 0
    ? (seconds > 0 && seconds < .01 ? '<0.01' : Number(seconds.toFixed(2))) + tr(' 秒', ' s') : '—';
  const states = {
    queued: tr('排队中', 'Queued'), running: tr('识别中', 'Parsing'),
    done: tr('已完成', 'Done'), error: tr('失败', 'Failed')
  };
  let pending = [], timer, lite = false, staging = false, updating = false;
  function status(message, error = false) {
    get('status').textContent = message;
    get('status').dataset.error = String(error);
  }

  function showJob(job) {
    const row = element('tr');
    const name = job.page_range ? tr('局部识别 · 页 ', 'Review · pp. ') + job.page_range.join('–')
      : job.path?.split(/[\\/]/).pop() || 'Agentero';
    const file = element('td', name);
    file.title = job.path || name;
    const cloud = job.provider === 'cloud';
    const origin = cloud ? tr('官方云端', 'Cloud') : job.tier === 'standard' ? 'Standard' : 'Advanced';
    const updated = job.updated_at ? new Date(job.updated_at * 1000).toLocaleString(uiLanguage()) : '';
    file.append(element('small', [origin, updated].filter(Boolean).join(' · ')));
    const state = element('td', job.cancelled ? tr('已取消', 'Canceled') : states[job.status] || '—');
    if (job.position > 0) state.append(' #' + job.position);
    if (job.cached) state.append(tr(' · 复用缓存', ' · Cached'));
    if (job.wait_reason || job.error) state.append(element('small', serviceText(job.error || job.wait_reason)));
    if (job.review_required) state.append(element('small', tr('云端结果不明，请先在官网核对。', 'Unconfirmed. Check the provider before retrying.')));
    if (job.error || job.review_required) state.dataset.error = 'true';
    if (!job.cached && !cloud && typeof job.cold === 'boolean') {
      state.append(element('small', job.cold ? tr('冷启动', 'Cold start') : tr('热识别', 'Warm run')));
    }
    const timing = seconds => element('td', job.cached ? '—' : duration(seconds));
    const speed = element('td', '—');
    if (!job.cached && job.status === 'done' && Number.isFinite(job.seconds) && job.seconds > 0 && Number.isInteger(job.pages) && job.pages > 0) {
      speed.textContent = (job.seconds / job.pages).toFixed(2) + tr(' 秒/页', ' s/page');
      if (Number.isFinite(job.speed)) speed.append(element('small', job.speed.toFixed(2) + tr(' 页/秒', ' pages/s')));
    }
    const actions = element('td');
    row.append(file, state, element('td', job.pages || '—'), timing(job.wait_seconds),
      timing(job.estimate_seconds), timing(job.seconds), speed, actions);
    const supported = typeof job.id === 'string' && /^[\w-]+$/.test(job.id)
      && ['local','cloud'].includes(job.provider) && !(lite && !cloud);
    if (!supported) return row;
    function add(action, label) {
      const button = element('button', label);
      button.setAttribute('aria-label', label + ' · ' + name);
      button.dataset.action = action;
      button.dataset.job = job.id;
      actions.append(button);
      button.onclick = () => {
        if (updating) return;
        const body = {};
        if (action === 'cancel' && cloud && !window.confirm(tr('停止等待此任务？已上传的任务可能继续计费。', 'Stop waiting for this job? Submitted work may still incur charges.'))) return;
        if (action === 'retry' || action === 'reprocess') {
          let prompt = label + '\n' + job.path;
          if (action === 'reprocess') {
            if (staging) body.candidate_only = true;
            prompt += '\n\n' + (staging
              ? tr('仅生成候选。完成后选择对应文档并点击“对比候选”，确认前不会替换正文。',
                'Generate a candidate only. Select the matching document and choose Compare candidate when ready. The current text stays unchanged until confirmed.')
              : tr('旧版服务会备份并替换当前结果。要先对比候选，请更新至 2.3.0。',
                'The older service backs up and replaces current results. Upgrade to 2.3.0 for candidate preview.'));
          }
          if (cloud) {
            prompt += '\n\n' + (job.poll_only && action === 'retry'
              ? tr('仅查询已有云端任务，不重新上传。', 'Check the existing cloud job without uploading again.')
              : tr('将向 mineru.net 发送此文件，CAJ 先转为 PDF。可能再次消耗付费额度，请确认有权上传。', 'This file will be sent to mineru.net. CAJ is converted to PDF first. Charges may apply again. Confirm your permission to upload.'));
            body.confirm_cloud = true;
            body.path = job.path;
            body.poll_only = !!job.poll_only;
          }
          if ((cloud || action === 'reprocess') && !window.confirm(prompt)) return;
        }
        refresh('/jobs/' + encodeURIComponent(job.id) + '/' + action, body);
      };
    }
    if (job.status === 'queued' && !cloud && !job.cancel_requested) add('promote', tr('置顶', 'Prioritize'));
    if (['queued','running'].includes(job.status) && !job.cancel_requested) add('cancel', tr('取消', 'Cancel'));
    if (!job.path || job.review_required) return row;
    if (job.can_retry) add('retry', job.poll_only ? tr('查询云端', 'Check cloud job') : tr('重试', 'Retry'));
    if (job.can_force) add('reprocess', tr('重新识别', 'Reprocess'));
    if (job.status === 'done' && job.candidate) {
      const compare = element('button', tr('对比候选', 'Compare candidate'));
      compare.dataset.action = 'compare';
      compare.dataset.job = job.id;
      compare.onclick = () => {
        const files = selection(window.ZoteroPane.getSelectedItems(), true);
        if (busy || files.length !== 1) return status(tr('请先在文库中选择一份对应的已识别文档。', 'Select one matching parsed document in the library first.'),true);
        dialog.close();
        showReview(window, files, 0, job);
      };
      actions.append(compare);
    }
    return row;
  }

  function tuning(health, jobs) {
    const s = health.scheduler;
    const available = !lite && supportsGPUControls(s);
    get('tuning').hidden = !available;
    if (!available) return;
    const warm = {
      idle:tr('未预热', 'Idle'), queued:tr('等待预热', 'Queued'), running:tr('预热中', 'Warming up'),
      ready:tr('已就绪', 'Ready'), failed:tr('预热失败', 'Failed'), cancelled:tr('已取消', 'Canceled')
    };
    const localActive = jobs.some(job => job.provider !== 'cloud' && ['queued','running'].includes(job.status));
    get('prewarm').disabled = localActive || health.queue?.preparing > 0 || s.paused || s.simulation_active || s.strategy === 'simulation'
      || s.calibration === 'running' || ['queued','running','ready'].includes(s.prewarm) || s.mode === '释放中';
    const external = s.external_compute === true;
    get('yield').hidden = get('yield-help').hidden = !external;
    get('legacy-off').hidden = external || !s.simulation_link;
    get('legacy-off').disabled = get('adaptive').disabled = s.calibration === 'running';
    get('simulation').disabled = !external || s.calibration === 'running';
    get('simulation').checked = external && s.simulation_link;
    get('adaptive').checked = s.adaptive_idle;
    const details = [tr('手动预热 · ', 'Manual warm-up · ') + (warm[s.prewarm] || '—')];
    for (const worker of s.workers || []) details.push(tr('实例 ', 'Worker ') + worker.slot + ' · ' + serviceText(worker.state));
    if (Number.isFinite(s.effective_idle_seconds)) {
      details.push(tr('当前卸载时限 ', 'Effective timeout ') + duration(s.effective_idle_seconds));
    }
    if (!external) {
      details.push(tr('监测其他 GPU 计算进程需要更新本机服务（2.6.1）。',
        'Update the local service for external GPU compute monitoring (2.6.1).'));
    }
    else if (s.simulation_link) {
      if (s.simulation_active) details.push(tr('正在让出显存', 'Yielding VRAM'));
      const usage = s.memory?.compute_mib;
      details.push(Number.isFinite(usage) && usage >= 0 ? tr('其他 GPU 计算进程 ', 'Other GPU compute processes ') + usage + ' MiB'
        : tr('其他 GPU 计算进程显存读数不可用', 'Other GPU compute processes · VRAM unavailable'));
    }
    get('readiness').textContent = details.join(' · ');
  }

  function paint(health, jobs) {
    const s = health.scheduler, mem = s.memory;
    lite = health.engine === 'cloud';
    staging = !!s.server_version && Services.vc.compare(s.server_version,'2.3.0') >= 0;
    get('version').textContent = 'XPI ' + COMPONENT_VERSION + tr(' · 服务 ', ' · Service ') + s.server_version;
    get('gpu').hidden = lite;
    tuning(health, jobs);
    scanButtons();
    const stats = [serviceText(s.mode)];
    const queue = health.queue;
    if (queue) stats.push(tr('准备 / 排队 / 运行 ', 'Preparing / queued / running ') +
      [queue.preparing,queue.queued,queue.running].join(' / '));
    if (!lite) {
      stats.push(tr('本地队列剩余约 ', 'Local time left ≈ ') + duration(s.remaining_seconds));
      if (Number.isFinite(mem?.free_mib)) stats.push(tr('空闲显存 ', 'Free VRAM ') + mem.free_mib +
        (Number.isFinite(mem.total_mib) ? ' / ' + mem.total_mib : '') + ' MiB');
      if (Number.isFinite(mem?.worker_mib)) stats.push(tr('推理占用 ', 'Worker ') + mem.worker_mib + ' MiB');
      if (Number.isFinite(mem?.peak_worker_mib)) stats.push(tr('本次服务推理峰值 ', 'Session worker peak ') + mem.peak_worker_mib + ' MiB');
      if (Number.isFinite(mem?.min_free_mib)) stats.push(tr('本次最低空闲 ', 'Session minimum free ') + mem.min_free_mib + ' MiB');
      if (s.reason) stats.push(serviceText(s.reason));
      get('strategy').value = s.strategy;
      get('pause').disabled = s.paused;
      get('resume').disabled = !s.paused;
      const calibrating = s.calibration === 'running';
      get('calibrate').hidden = calibrating;
      get('calibrate').disabled = !!s.simulation_active || ['queued','running'].includes(s.prewarm);
      get('cancel_calibration').hidden = !calibrating;
      const calibration = {
        running: tr('校准中', 'Calibrating'), complete: tr('校准完成', 'Calibration complete'),
        cancelled: tr('校准已取消', 'Calibration canceled'), failed: tr('校准失败', 'Calibration failed')
      };
      const modes = s.verified_modes?.join(', ') || tr('仅串行', 'Serial only');
      get('calibration').textContent = [calibration[s.calibration], tr('已验证并发模式 ', 'Verified modes ') + modes].filter(Boolean).join(' · ');
    }
    get('stats').replaceChildren(...stats.filter(Boolean).map(value => element('span',value)));
    const focused = window.document.activeElement?.dataset;
    get('jobs').replaceChildren(...jobs.map(showJob));
    if (focused?.job) [...get('jobs').querySelectorAll('button')].find(b =>
      b.dataset.job === focused.job && b.dataset.action === focused.action)?.focus({ preventScroll: true });
  }

  async function refresh(route, body) {
    if (updating || !dialog.open) return;
    updating = true;
    window.clearTimeout(timer);
    dialog.setAttribute('aria-busy', 'true');
    try {
      if (body?.simulation_link === true && (await taskRequest('/health')).scheduler?.external_compute !== true) {
        throw new ServiceError(tr('服务能力已变化，请更新本机服务。', 'Service capabilities changed. Update the local service.'));
      }
      if (route) await taskRequest(route, body);
      const { jobs } = await taskRequest('/jobs');
      const health = await taskRequest('/health');
      if (!dialog.open) return;
      paint(health, jobs);
      status(route ? tr('已提交操作。', 'Action submitted.') : jobs.length ? '' : tr('暂无任务。', 'No tasks yet.'));
      const scheduler = health.scheduler;
      if (busy || jobs.some(j => ['queued','running'].includes(j.status)) || scheduler.calibration === 'running' ||
          (!lite && (scheduler.simulation_active || scheduler.workers?.length || ['queued','running'].includes(scheduler.prewarm)))) {
        timer = window.setTimeout(() => refresh(), 2500);
      }
    }
    catch (error) {
      get('jobs').replaceChildren();
      get('gpu').hidden = true;
      get('stats').textContent = '';
      status((error.message || tr('操作失败。', 'Operation failed.')) + tr(' 请检查服务版本并刷新。', ' Check the service version and refresh.'), true);
    }
    finally {
      dialog.setAttribute('aria-busy', 'false');
      updating = false;
    }
  }
  function scanButtons() {
    const disabled = busy || !pending.some(row => row.box.checked);
    get('local').disabled = disabled || lite;
    get('cloud').disabled = disabled;
  }
  get('files').onchange = scanButtons;
  get('scan').onclick = async () => {
    const scan = get('scan-status');
    get('scan').disabled = true;
    get('files').replaceChildren();
    get('pending').hidden = true;
    pending = [];
    scan.textContent = tr('检查所选附件…', 'Checking selected attachments…');
    try {
      const sources = selection(window.ZoteroPane.getSelectedItems(), false);
      for (const source of sources) {
        if (!dialog.open) return;
        if (source.libraryID !== Zotero.Libraries.userLibraryID || !await fileVersion(await source.getFilePathAsync())) continue;
        const md = linked(source);
        if (md && await fileVersion(await md.getFilePathAsync())) continue;
        const box = element('input'), label = element('label');
        box.type = 'checkbox';
        box.checked = true;
        label.append(box, source.attachmentFilename);
        get('files').append(label);
        pending.push({ box, source });
      }
      scan.textContent = tr('可识别且尚未关联的文件 ', 'Available files without Markdown ') + pending.length + ' / ' + sources.length;
      get('pending').hidden = !pending.length;
      scanButtons();
    }
    catch (error) { scan.textContent = error.message; }
    finally { get('scan').disabled = false; }
  };
  for (const mode of ['local','cloud']) {
    get(mode).onclick = () => {
      const sources = pending.filter(row => row.box.checked).map(row => row.source);
      if (!sources.length || busy || (lite && mode === 'local')) return;
      get('pending').hidden = true;
      get('scan-status').textContent = '';
      run(window, sources, mode === 'cloud' ? 'cloud' : 'recognize').finally(() => refresh());
      refresh();
    };
  }
  for (const action of ['pause','resume','release','calibrate','cancel_calibration']) {
    get(action).onclick = () => {
      if (action === 'calibrate' && !window.confirm(tr(
        '使用合成 PDF 比较串行、共享模型和双实例并保存验证结果？请先释放 GPU 再继续队列，等待服务空闲并预留至少 16 GiB 显存。校准会占用显存。',
        'Compare serial, shared and dual workers on synthetic PDFs and save verified results? Release the GPU, resume, and wait until idle with at least 16 GiB free. Calibration uses VRAM.'))) return;
      refresh('/control', { action });
    };
  }
  get('strategy').onchange = () => refresh('/control', { action:'configure', strategy:get('strategy').value });
  get('legacy-off').onclick = () => {
    if (!get('tuning').hidden && !get('legacy-off').hidden) refresh('/control', { action:'configure', simulation_link:false });
  };
  get('prewarm').onclick = () => {
    if (updating || get('tuning').hidden || !window.confirm(tr(
      '在本机用合成页预热模型？预热会占用显存。点击“释放 GPU 并暂停”可中止。',
      'Warm up locally with a synthetic page? This uses VRAM. Release GPU and pause to stop.'))) return;
    refresh('/control', { action:'prewarm' });
  };
  for (const [id, key] of [['simulation','simulation_link'],['adaptive','adaptive_idle']]) {
    const input = get(id);
    input.onchange = () => {
      if (updating || input.disabled || get('tuning').hidden) { input.checked = !input.checked; return; }
      refresh('/control', { action:'configure', [key]:input.checked });
    };
  }
  get('refresh').onclick = () => refresh();
  get('close').onclick = () => dialog.close();
  dialog.onkeydown = event => { if (event.key === 'Escape') dialog.close(); };
  dialog.onclose = () => {
    window.clearTimeout(timer);
    dialog.remove();
    if (taskDialog === dialog) taskDialog = null;
  };
  localize(dialog);
  window.document.documentElement.append(dialog);
  dialog.show();
  refresh();
  return dialog;
}
