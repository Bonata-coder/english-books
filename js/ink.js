// Малювання: перо, маркер, гумка, скасування.
// Поточний штрих малюється на окремому "живому" полотні (live-canvas),
// тож під час письма не перемальовується вся сторінка — лінія йде без затримок.
(function (App) {
  const state = App.state;
  const PEN_WIDTH = 2.5;          // CSS-пікселі при масштабі, на якому малювали
  const HIGHLIGHTER_WIDTH = 16;
  const ERASER_RADIUS = 18;       // CSS-пікселі на екрані
  const MARK_TOOLS = new Set(['note', 'star', 'heart']); // інструменти, що ставлять мітку на сторінку

  let inkCanvas, liveCanvas, inkCtx, liveCtx;
  let cssW = 1, cssH = 1;

  let active = null;              // штрих, що малюється зараз
  let activePointerId = null;
  let activePointerType = null;
  let erasing = false;
  let erasedNow = [];
  let lastErasePt = null;
  let lastClient = { x: 0, y: 0 };

  function init() {
    inkCanvas = document.getElementById('ink-canvas');
    liveCanvas = document.getElementById('live-canvas');
    inkCtx = inkCanvas.getContext('2d');
    liveCtx = liveCanvas.getContext('2d');

    inkCanvas.addEventListener('pointerdown', onDown);
    inkCanvas.addEventListener('pointermove', onMove);
    inkCanvas.addEventListener('pointerup', onEnd);
    inkCanvas.addEventListener('pointercancel', onEnd);
    inkCanvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  function resize(w, h, ratio) {
    cssW = w;
    cssH = h;
    for (const c of [inkCanvas, liveCanvas]) {
      c.style.width = `${w}px`;
      c.style.height = `${h}px`;
      c.width = Math.floor(w * ratio);
      c.height = Math.floor(h * ratio);
    }
  }

  // ---------- Малювання штрихів ----------

  function widthPx(s, canvas) {
    // Нові штрихи зберігають товщину відносно ширини сторінки — при зумі вона масштабується разом зі сторінкою
    if (s.relWidth) return s.relWidth * canvas.width;
    // Старі штрихи (до оновлення) — як було раніше
    return (s.width || (s.tool === 'highlighter' ? HIGHLIGHTER_WIDTH : PEN_WIDTH)) * (window.devicePixelRatio || 1);
  }

  function drawStroke(ctx, canvas, s, isLive) {
    const pts = s.points;
    if (!pts || pts.length === 0) return;
    const W = canvas.width;
    const H = canvas.height;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = s.color;
    ctx.lineWidth = widthPx(s, canvas);
    if (s.tool === 'highlighter') {
      ctx.globalAlpha = 0.35;
      ctx.globalCompositeOperation = isLive ? 'source-over' : 'multiply';
    }

    ctx.beginPath();
    ctx.moveTo(pts[0].x * W, pts[0].y * H);
    if (pts.length === 1) {
      ctx.lineTo(pts[0].x * W + 0.01, pts[0].y * H);
    } else {
      // Згладжування: криві через середини відрізків — лінія виходить плавною, без «зубців»
      for (let i = 1; i < pts.length - 1; i++) {
        const mx = (pts[i].x + pts[i + 1].x) / 2;
        const my = (pts[i].y + pts[i + 1].y) / 2;
        ctx.quadraticCurveTo(pts[i].x * W, pts[i].y * H, mx * W, my * H);
      }
      const last = pts[pts.length - 1];
      ctx.lineTo(last.x * W, last.y * H);
    }
    ctx.stroke();
    ctx.restore();
  }

  function redraw() {
    inkCtx.clearRect(0, 0, inkCanvas.width, inkCanvas.height);
    for (const s of state.pageData.strokes) drawStroke(inkCtx, inkCanvas, s, false);
  }

  function drawLive() {
    liveCtx.clearRect(0, 0, liveCanvas.width, liveCanvas.height);
    if (active) drawStroke(liveCtx, liveCanvas, active, true);
  }

  // ---------- Гумка ----------

  function distToSegment(px, py, ax, ay, bx, by) {
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }

  // Половина товщини лінії на екрані: товсту лінію маркера стирає й дотик до її краю
  function halfWidthCss(s) {
    const w = s.relWidth ? s.relWidth * cssW : (s.width || (s.tool === 'highlighter' ? HIGHLIGHTER_WIDTH : PEN_WIDTH));
    return w / 2;
  }

  function strokeHit(s, pt) {
    const px = pt.x * cssW;
    const py = pt.y * cssH;
    const pts = s.points || [];
    const reach = ERASER_RADIUS + halfWidthCss(s);
    if (pts.length === 1) {
      return Math.hypot(px - pts[0].x * cssW, py - pts[0].y * cssH) < reach;
    }
    for (let i = 1; i < pts.length; i++) {
      // Перевіряємо відрізки, а не лише точки — швидкі лінії теж стираються
      if (distToSegment(px, py, pts[i - 1].x * cssW, pts[i - 1].y * cssH, pts[i].x * cssW, pts[i].y * cssH) < reach) {
        return true;
      }
    }
    return false;
  }

  // Швидкий рух гумкою: перевіряємо і проміжні точки між подіями, щоб нічого не «перестрибнути»
  function eraseTo(pt) {
    if (lastErasePt) {
      const dist = Math.hypot((pt.x - lastErasePt.x) * cssW, (pt.y - lastErasePt.y) * cssH);
      const steps = Math.floor(dist / (ERASER_RADIUS / 2));
      for (let i = 1; i <= steps; i++) {
        const t = i / (steps + 1);
        eraseAt({ x: lastErasePt.x + (pt.x - lastErasePt.x) * t, y: lastErasePt.y + (pt.y - lastErasePt.y) * t });
      }
    }
    eraseAt(pt);
    lastErasePt = pt;
  }

  function eraseAt(pt) {
    const strokes = state.pageData.strokes;
    let changed = false;
    for (let i = strokes.length - 1; i >= 0; i--) {
      if (strokeHit(strokes[i], pt)) {
        erasedNow.push({ stroke: strokes[i], index: i });
        strokes.splice(i, 1);
        changed = true;
      }
    }
    if (changed) redraw();
  }

  // ---------- Події пера ----------

  function posOf(e) {
    const rect = inkCanvas.getBoundingClientRect();
    return {
      x: App.clamp((e.clientX - rect.left) / rect.width, 0, 1),
      y: App.clamp((e.clientY - rect.top) / rect.height, 0, 1)
    };
  }

  // Хто може малювати: у режимі «Лише Pencil» — стилус і миша (миша не буває долонею)
  function canDraw(e) {
    if (state.tool === 'pan') return false;
    if (!state.pencilOnly) return true;
    if (MARK_TOOLS.has(state.tool)) return true; // нотатку й мітки можна поставити й пальцем
    return e.pointerType === 'pen' || e.pointerType === 'mouse';
  }

  function onDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    // Режим «Будь-який дотик»: другий палець під час малювання пальцем = жест масштабування
    if ((active || erasing) && activePointerType === 'touch' && e.pointerType === 'touch') {
      const firstId = activePointerId;
      abort();
      App.gestures.adopt(firstId, lastClient.x, lastClient.y);
      return; // подія піде далі до gestures.js
    }

    if (!canDraw(e)) return; // палець — віддаємо жестам (прокрутка/зум)
    if (active || erasing) return;

    e.preventDefault();
    e.stopPropagation();

    if (e.pointerType === 'pen') App.gestures.cancelForPen();
    App.translate.close();

    const pt = posOf(e);

    if (MARK_TOOLS.has(state.tool)) {
      App.notes.add(pt, state.tool);
      App.selectTool('pen');
      return;
    }

    // Відкрите вікно нотатки чи мітки: торкання сторінки лише закриває його (і зберігає),
    // без випадкової крапки пером. Писати можна з наступного дотику.
    if (App.notes.isOpen()) {
      App.notes.close();
      return;
    }

    try { inkCanvas.setPointerCapture(e.pointerId); } catch (_) {}
    activePointerId = e.pointerId;
    activePointerType = e.pointerType;
    lastClient = { x: e.clientX, y: e.clientY };

    if (state.tool === 'eraser') {
      erasing = true;
      erasedNow = [];
      lastErasePt = null;
      eraseTo(pt);
      return;
    }

    const baseWidth = state.tool === 'highlighter'
      ? (state.hlWidth || HIGHLIGHTER_WIDTH)
      : (state.penWidth || PEN_WIDTH);
    active = {
      tool: state.tool,
      color: state.penColor,
      width: baseWidth,
      relWidth: baseWidth / cssW,
      points: [pt]
    };
    drawLive();
  }

  function onMove(e) {
    if (e.pointerId !== activePointerId) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.pointerType === 'pen') App.gestures.notePen();
    lastClient = { x: e.clientX, y: e.clientY };

    // Coalesced events — усі проміжні точки стилуса (Pencil дає до 240 на секунду)
    let events = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    if (!events || events.length === 0) events = [e];

    for (const ev of events) {
      const pt = posOf(ev);
      if (erasing) eraseTo(pt);
      else if (active) active.points.push(pt);
    }
    if (active) drawLive();
  }

  function onEnd(e) {
    if (e.pointerId !== activePointerId) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.pointerType === 'pen') App.gestures.notePen();
    try { inkCanvas.releasePointerCapture(e.pointerId); } catch (_) {}

    if (active) {
      state.pageData.strokes.push(active);
      state.history.push({ type: 'add', stroke: active });
      drawStroke(inkCtx, inkCanvas, active, false);
      if (active.tool === 'highlighter') App.translate.onHighlight(active);
    } else if (erasing && erasedNow.length) {
      state.history.push({ type: 'erase', items: erasedNow });
    }
    reset();
    App.saveAnnotations();
  }

  function abort() {
    try { if (activePointerId !== null) inkCanvas.releasePointerCapture(activePointerId); } catch (_) {}
    if (erasing && erasedNow.length) {
      state.history.push({ type: 'erase', items: erasedNow });
      App.saveAnnotations();
    }
    reset();
  }

  function reset() {
    active = null;
    erasing = false;
    erasedNow = [];
    lastErasePt = null;
    activePointerId = null;
    activePointerType = null;
    drawLive();
  }

  // Скасування: і штрихів, і стирання
  function undo() {
    const h = state.history.pop();
    const strokes = state.pageData.strokes;
    if (!h) {
      // Історія порожня (сторінку щойно відкрили) — прибираємо останній штрих, як раніше
      if (!strokes.length) return false;
      strokes.pop();
    } else if (h.type === 'add') {
      const i = strokes.indexOf(h.stroke);
      if (i >= 0) strokes.splice(i, 1);
    } else if (h.type === 'erase') {
      for (let k = h.items.length - 1; k >= 0; k--) {
        const it = h.items[k];
        strokes.splice(Math.min(it.index, strokes.length), 0, it.stroke);
      }
    }
    redraw();
    return true;
  }

  // Прибрати всі штрихи сторінки (можна повернути кнопкою ↶, поки не перегорнули сторінку)
  function clearPage() {
    const strokes = state.pageData.strokes;
    if (!strokes.length) return 0;
    const items = strokes.map((stroke, index) => ({ stroke, index }));
    state.history.push({ type: 'erase', items });
    state.pageData.strokes = [];
    redraw();
    return items.length;
  }

  App.ink = {
    clearPage,
    init,
    resize,
    redraw,
    undo,
    isPenActive: () => (!!active || erasing) && activePointerType === 'pen'
  };
})(window.App);
