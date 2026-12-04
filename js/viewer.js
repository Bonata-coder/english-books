// Відображення сторінки PDF і масштаб
(function (App) {
  const state = App.state;
  // iPad не малює canvas більше ~16 млн пікселів (сторінка стає білою) — тримаємо запас
  const MAX_CANVAS_PIXELS = 12e6;

  const els = {};
  let renderSeq = 0;
  let renderTask = null;

  function init() {
    els.viewer = document.getElementById('viewer-scroll');
    els.stage = document.getElementById('page-stage');
    els.pdfCanvas = document.getElementById('pdf-canvas');
    els.empty = document.getElementById('empty-state');
    els.pageTotal = document.getElementById('page-total');
    els.pageInput = document.getElementById('page-input');
    els.zoomLabel = document.getElementById('zoom-label');
  }

  function setZoomLabel(v) {
    els.zoomLabel.textContent = `${Math.round(v * 100)}%`;
  }

  function computeFitScale(page) {
    const base = page.getViewport({ scale: 1 });
    const availWidth = Math.max(280, els.viewer.clientWidth - 32);
    const availHeight = Math.max(360, els.viewer.clientHeight - 32);
    const fit = Math.min(availWidth / base.width, (availHeight / base.height) * 1.15);
    return App.clamp(Number(fit.toFixed(2)), App.ZOOM.min, 2.2);
  }

  /**
   * opts.fit       — підігнати по екрану
   * opts.keepPoint — {fx, fy, clientX, clientY}: точка сторінки, що має лишитися під пальцями після зуму
   */
  async function render(opts = {}) {
    const seq = ++renderSeq;
    const maxP = App.maxPage();
    els.pageTotal.textContent = `/ ${maxP}`;
    els.pageInput.max = String(maxP);
    els.pageInput.min = String(App.minPage());
    els.pageInput.value = String(App.currentPage());

    const doc = App.currentDoc();
    if (!doc) {
      els.stage.classList.add('hidden');
      els.empty.classList.remove('hidden');
      if (App.renderEmptyState) App.renderEmptyState();
      setZoomLabel(state.scale);
      return;
    }
    els.empty.classList.add('hidden');
    els.stage.classList.remove('hidden');

    const pdfPageNum = App.currentPdfPageNum();
    const page = await doc.getPage(pdfPageNum);
    if (seq !== renderSeq) return;

    if (opts.fit) {
      state.scale = computeFitScale(page);
      state.fitMode = true;
    }

    const viewport = page.getViewport({ scale: state.scale });
    const cssW = Math.floor(viewport.width);
    const cssH = Math.floor(viewport.height);
    const dpr = window.devicePixelRatio || 1;
    const ratio = Math.min(dpr, Math.sqrt(MAX_CANVAS_PIXELS / (cssW * cssH)));

    // Малюємо в невидимий canvas, а потім одним махом показуємо — без білого блимання при зумі
    const off = document.createElement('canvas');
    off.width = Math.floor(cssW * ratio);
    off.height = Math.floor(cssH * ratio);

    if (renderTask) {
      try { renderTask.cancel(); } catch (_) {}
    }
    const task = page.render({
      canvasContext: off.getContext('2d'),
      viewport,
      transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : null
    });
    renderTask = task;
    try {
      await task.promise;
    } catch (err) {
      if (err && err.name === 'RenderingCancelledException') return;
      throw err;
    }
    if (seq !== renderSeq) return;

    const { stage, pdfCanvas } = els;
    stage.style.transform = '';
    stage.style.transformOrigin = '';
    stage.style.width = `${cssW}px`;
    stage.style.height = `${cssH}px`;
    pdfCanvas.style.width = `${cssW}px`;
    pdfCanvas.style.height = `${cssH}px`;
    pdfCanvas.width = off.width;
    pdfCanvas.height = off.height;
    pdfCanvas.getContext('2d').drawImage(off, 0, 0);

    App.ink.resize(cssW, cssH, ratio);
    App.ink.redraw();
    setZoomLabel(state.scale);

    if (opts.keepPoint) {
      const kp = opts.keepPoint;
      const r = stage.getBoundingClientRect();
      els.viewer.scrollLeft += (r.left + kp.fx * r.width) - kp.clientX;
      els.viewer.scrollTop += (r.top + kp.fy * r.height) - kp.clientY;
    }
  }

  // Зум відносно точки екрана (центр між пальцями або центр вікна)
  function zoomAt(newScale, clientX, clientY) {
    const r = els.stage.getBoundingClientRect();
    const fx = r.width ? App.clamp((clientX - r.left) / r.width, 0, 1) : 0.5;
    const fy = r.height ? App.clamp((clientY - r.top) / r.height, 0, 1) : 0;
    state.scale = App.clamp(Number(newScale.toFixed(2)), App.ZOOM.min, App.ZOOM.max);
    state.fitMode = false;
    return render({ keepPoint: { fx, fy, clientX, clientY } });
  }

  function zoomBy(delta) {
    const r = els.viewer.getBoundingClientRect();
    return zoomAt(state.scale + delta, r.left + r.width / 2, r.top + r.height / 2);
  }

  App.viewer = { init, render, zoomAt, zoomBy, setZoomLabel };
})(window.App);
