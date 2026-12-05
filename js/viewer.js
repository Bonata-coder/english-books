// Відображення сторінки PDF і масштаб
(function (App) {
  const state = App.state;
  // iPad не малює canvas більше ~16 млн пікселів (сторінка стає білою) — тримаємо запас
  const MAX_CANVAS_PIXELS = 12e6;
  // Яку частку екрана сторінку можна «відсунути» за край (вільне поле довкола неї)
  const SLACK = 0.5;
  // Відступ сторінки від верхньої панелі в початковому положенні
  const HOME_GAP = 16;

  const els = {};
  let renderSeq = 0;
  let renderTask = null;

  function init() {
    els.viewer = document.getElementById('viewer-scroll');
    els.stage = document.getElementById('page-stage');
    els.pad = document.getElementById('page-pad');
    els.pdfCanvas = document.getElementById('pdf-canvas');
    els.empty = document.getElementById('empty-state');
    els.pageTotal = document.getElementById('page-total');
    els.pageInput = document.getElementById('page-input');
    els.zoomLabel = document.getElementById('zoom-label');

    // Відкрили «Зміст» чи «Словник», повернули iPad — ширина області змінилась.
    // Перераховуємо поле й лишаємо сторінку там, де вона була відносно центру.
    els.viewer.addEventListener('scroll', rememberPlace, { passive: true });
    if (window.ResizeObserver) {
      new ResizeObserver(() => {
        if (els.stage.classList.contains('hidden') || !els.stage.offsetWidth) return;
        layoutPad(els.stage.offsetWidth, els.stage.offsetHeight);
        restorePlace();
      }).observe(els.viewer);
    }
  }

  // Де сторінка відносно центру області перегляду (по ширині) і її верху (по висоті)
  let place = null;
  let padFor = null; // розмір області, під який пораховано поле
  function rememberPlace() {
    if (!els.stage.offsetWidth) return;
    const v = els.viewer;
    // Браузер сам обрізав прокрутку через зміну розміру — це не рух користувача
    if (padFor && (padFor.w !== v.clientWidth || padFor.h !== v.clientHeight)) return;
    place = {
      cx: els.stage.offsetLeft + els.stage.offsetWidth / 2 - (v.scrollLeft + v.clientWidth / 2),
      top: els.stage.offsetTop - v.scrollTop
    };
  }
  function restorePlace() {
    if (!place) return home();
    const v = els.viewer;
    const p = place;
    v.scrollLeft = els.stage.offsetLeft + els.stage.offsetWidth / 2 - v.clientWidth / 2 - p.cx;
    v.scrollTop = els.stage.offsetTop - p.top;
    place = p;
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
      els.pad.classList.add('hidden');
      els.empty.classList.remove('hidden');
      if (App.renderEmptyState) App.renderEmptyState();
      setZoomLabel(state.scale);
      return;
    }
    els.empty.classList.add('hidden');
    els.stage.classList.remove('hidden');
    els.pad.classList.remove('hidden');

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
    layoutPad(cssW, cssH);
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
    } else if (opts.home || opts.fit) {
      home();
    }
    rememberPlace();
  }

  // Поле довкола сторінки: по половині екрана з кожного боку, щоб сторінку
  // можна було вільно рухати пальцем, навіть коли вона вся вміщується в екран.
  function layoutPad(w, h) {
    const vw = els.viewer.clientWidth;
    const vh = els.viewer.clientHeight;
    padFor = { w: vw, h: vh };
    const sx = Math.round(Math.max(vw * SLACK, (vw - w) / 2 + vw * SLACK * 0.5));
    const sy = Math.round(vh * SLACK);
    els.pad.style.width = `${w + 2 * sx}px`;
    els.pad.style.height = `${h + 2 * sy}px`;
    els.stage.style.left = `${sx}px`;
    els.stage.style.top = `${sy}px`;
  }

  // Початкове положення: сторінка по центру по ширині (або лівий край з відступом,
  // якщо вона ширша за екран), верх — трохи нижче панелі інструментів.
  function home() {
    const v = els.viewer;
    const left = els.stage.offsetLeft;
    const top = els.stage.offsetTop;
    const w = els.stage.offsetWidth;
    v.scrollLeft = w <= v.clientWidth - 2 * HOME_GAP
      ? left + w / 2 - v.clientWidth / 2
      : left - HOME_GAP;
    v.scrollTop = top - HOME_GAP;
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

  App.viewer = { init, render, zoomAt, zoomBy, setZoomLabel, home };
})(window.App);
