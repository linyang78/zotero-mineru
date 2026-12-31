async function openPDFView(window, doc) {
  const base = 'resource://zotero/reader/pdf/';
  const failure = () => new Error(tr('无法显示 PDF 原页，请在 Zotero 阅读器中核对。',
    'Cannot display this PDF. Check the original in the Zotero reader.'));
  async function bounded(work, ms = 10000) {
    let timer;
    const timeout = new Promise((_, reject) => { timer = window.setTimeout(() => reject(failure()), ms); });
    try { return await Promise.race([work,timeout]); }
    finally { window.clearTimeout(timer); }
  }
  if (!/^[a-z]:[\\/].+\.pdf$/i.test(doc?.sourcePath)) throw failure();
  const data = await bounded(IOUtils.read(doc.sourcePath)).catch(() => null);
  if (!data?.length || (doc.sourceHash && installerHash(data) !== doc.sourceHash)) throw failure();
  const frame = window.document.createElementNS('http://www.w3.org/1999/xhtml', 'iframe');
  frame.style.cssText = 'position:fixed; width:1px; height:1px; visibility:hidden; left:-2px';
  frame.className = 'mineru-pdf-host';
  frame.tabIndex = -1;
  frame.setAttribute('aria-hidden', 'true');
  window.document.documentElement.appendChild(frame);
  await Zotero.Promise.delay(0);
  const host = frame.contentWindow;
  let task, active, closed = false, sequence = 0;
  async function close() {
    if (closed) return;
    closed = true;
    active?.cancel();
    try { if (task) await bounded(task.destroy(), 1500); }
    catch {}
    finally { frame.remove(); }
  }
  try {
    const policy = host.document.createElement('meta');
    policy.httpEquiv = 'Content-Security-Policy';
    policy.content = "default-src 'none'; script-src resource: 'wasm-unsafe-eval'; connect-src resource:; font-src blob: data:; style-src 'unsafe-inline'";
    host.document.head.appendChild(policy);
    const load = name => new Promise((resolve, reject) => {
      const script = host.document.createElement('script');
      script.type = 'module';
      script.addEventListener('load', resolve, {once:true});
      script.addEventListener('error', reject, {once:true});
      script.src = base + 'build/' + name + '.mjs';
      host.document.head.appendChild(script);
    });
    await bounded(Promise.all([load('pdf'), load('pdf.worker')]), 5000);
    const lib = host.pdfjsLib;
    task = lib.getDocument({
      data: new host.Uint8Array(data),
      // The canvas belongs to Zotero's window, outside the iframe's font set.
      disableFontFace: true,
      isEvalSupported: false, enableXfa: false, disableAutoFetch: true, useWorkerFetch: false,
      cMapUrl: base + 'web/cmaps/', standardFontDataUrl: base + 'web/standard_fonts/',
      wasmUrl: base + 'web/wasm/'
    });
    const pdf = await bounded(task.promise);
    return {
      count: pdf.numPages, close,
      async render(canvas, number, zoom = 1, width = canvas.parentElement?.clientWidth || 640) {
        if (closed || !Number.isInteger(number) || number < 1 || number > pdf.numPages
            || !Number.isFinite(width * zoom) || width <= 0 || zoom <= 0) throw failure();
        const current = ++sequence;
        active?.cancel();
        let page, rendering;
        try {
          page = await bounded(pdf.getPage(number));
          if (closed || current !== sequence) return false;
          const css = page.getViewport({scale: width * zoom / page.getViewport({scale:1}).width});
          const ratio = Math.min(window.devicePixelRatio || 1, 8192 / Math.max(css.width,css.height),
            Math.sqrt(16777216 / (css.width * css.height)));
          const viewport = page.getViewport({scale: css.scale * ratio});
          canvas.style.width = css.width + 'px';
          canvas.style.height = css.height + 'px';
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          rendering = active = page.render({canvas, viewport, intent:'print', annotationMode:lib.AnnotationMode.DISABLE});
          await bounded(rendering.promise, 20000);
          return !closed && current === sequence;
        }
        catch {
          if (closed || current !== sequence) return false;
          rendering?.cancel();
          throw failure();
        }
        finally {
          if (active === rendering) active = null;
          page?.cleanup();
        }
      }
    };
  }
  catch {
    await close();
    throw failure();
  }
}
