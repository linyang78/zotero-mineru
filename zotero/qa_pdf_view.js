async function qaPDFSymbols(window, check) {
  const viewer = await openPDFView(window, {sourcePath:fixture.pdf});
  try {
    const host = window.document.querySelector('.mineru-pdf-host').contentWindow;
    const matrix = async owner => {
      const canvas = owner.document.createElementNS('http://www.w3.org/1999/xhtml', 'canvas');
      await viewer.render(canvas, 1, 1, 1224 / window.devicePixelRatio);
      return canvas.getContext('2d').getImageData(80, 444, 500, 140).data;
    };
    const main = await matrix(window), frame = await matrix(host);
    check(main.every((value,i) => value === frame[i]), 'PVS1', '主窗口和 PDF.js 宿主绘制相同的 Clarke 矩阵');
    // At two pixels per point the first minus is a short stroke, not a tall missing-glyph box.
    const rows = [];
    for (let y=34; y<59; y++) {
      for (let x=218; x<232; x++) {
        if (main[(y*500+x)*4] < 160) { rows.push(y); break; }
      }
    }
    check(rows.length > 0 && rows.at(-1)-rows[0] < 5, 'PVS2', '合成公式首个负号为单条水平笔画');
  }
  finally { await viewer.close(); }
}

async function qaPDFView(window, root, check) {
  const element = tag => window.document.createElementNS('http://www.w3.org/1999/xhtml', tag);
  const canvas = element('canvas'), dialog = element('dialog');
  const pixels = () => canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
  const reject = async promise => promise.then(() => false, () => true);
  const hosts = () => window.document.querySelectorAll('.mineru-pdf-host').length;
  const before = hosts();
  let viewer;
  try {
    dialog.append(canvas);
    window.document.documentElement.append(dialog);
    dialog.showModal();
    const doc = {sourcePath: fixture.pdf, sourceHash: await syncFileHash(fixture.pdf)};
    viewer = await openPDFView(window, doc);
    check(viewer.count === 2 && hosts() === before+1, 'PV1', '模态工作区打开两页合成 PDF');
    await viewer.render(canvas,1,1,440);
    const blue = (v,i,data) => i%4 === 0 && Math.abs(v-32) < 8 && Math.abs(data[i+1]-93) < 8 && Math.abs(data[i+2]-165) < 8;
    const ink = (v,i) => i%4 === 0 && v < 100;
    check(pixels().some(blue), 'PV2', '真实画布可读到第一页的蓝色图表');
    await viewer.render(canvas,2,1,440);
    const second = pixels();
    check(second.some(ink) && !second.some(blue), 'PV3', '第二页有表格或文字且没有上一页的图表');
    await viewer.render(canvas,2,1.5,440);
    check(Math.abs(parseFloat(canvas.style.width)-660) < 1 &&
      Math.abs(canvas.width-660*window.devicePixelRatio) <= 1, 'PV4', '缩放和高分屏像素比例一致');
    const turns = await Promise.all([viewer.render(canvas,2,1,440),viewer.render(canvas,1,1,440)]);
    check(!turns[0] && turns[1] && pixels().some(blue), 'PV5', '并发翻页仅绘制最后选择的页面');
    check(await reject(viewer.render(canvas,0)) && await reject(viewer.render(canvas,3)), 'PV6', '拒绝越界页码');
    await viewer.close();
    check(hosts() === before && await reject(viewer.render(canvas,1)), 'PV7', '释放查看器后不再显示文档');
    viewer = await openPDFView(window, { sourcePath:fixture.longPdf });
    await viewer.render(canvas,1,1,340);
    const first = pixels();
    await viewer.render(canvas,120,1,340);
    const last = pixels();
    check(viewer.count === 120 && last.some(ink) && last.some((v,i)=>v !== first[i]),
      'PV8', '长文直接跳到第 120 页并读取画布');
    const rendering = viewer.render(canvas,60,1,340);
    await viewer.close();
    check(!await rendering && hosts() === before, 'PV9', '关闭期间未完成渲染不能回写');
    const bad = PathUtils.join(root, 'invalid.pdf');
    await IOUtils.writeUTF8(bad, 'not a PDF');
    check(await reject(openPDFView(window,{sourcePath:bad})) && hosts() === before &&
      await reject(openPDFView(window,{...doc,sourceHash:'0'.repeat(64)})), 'PV10', '损坏及摘要不一致的源文件安全失败');
  }
  finally {
    await viewer?.close();
    dialog.close();
    dialog.remove();
  }
}
