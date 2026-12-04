// Прокрутка й масштаб пальцями + захист від долоні.
//
// Чому сторінка «ковзала»: раніше прокруткою керував сам Safari (touch-action: pan),
// і він рушив сторінку від долоні, що лежить на екрані, а іноді й від самого Pencil —
// режим малювання вмикався вже ПІСЛЯ того, як Safari почав прокрутку.
// Тепер браузерна прокрутка вимкнена повністю (touch-action: none), а пальці обробляємо тут:
//   • 1 палець — прокрутка, 2 пальці — масштаб;
//   • поки пише Pencil (і ще 0,7 с після) — дотики пальців/долоні ігноруються;
//   • великі плями дотику (долоня) ігноруються;
//   • якщо долоня встигла зсунути сторінку до того, як торкнувся Pencil, — зсув відкочується.
(function (App) {
  const state = App.state;
  const PEN_GRACE_MS = 700;
  const PALM_SIZE = 40;

  let viewer, stage;
  const pointers = new Map();
  let pan = null;
  let pinch = null;
  let gestureStartScroll = null;
  let lastPenTime = 0;

  function ignoredTarget(t) {
    return !!(t && t.closest && t.closest('.sticky-note, .note-pin, .translate-bubble, #empty-state'));
  }

  function isPalm(e) {
    return e.pointerType === 'touch' && ((e.width || 0) > PALM_SIZE || (e.height || 0) > PALM_SIZE);
  }

  function init() {
    viewer = document.getElementById('viewer-scroll');
    stage = document.getElementById('page-stage');

    viewer.addEventListener('pointerdown', onDown);
    viewer.addEventListener('pointermove', onMove);
    viewer.addEventListener('pointerup', onUp);
    viewer.addEventListener('pointercancel', onUp);

    // iOS Safari: блокуємо системну прокрутку, лупу, виділення та Scribble на сторінці.
    // Pointer-події при цьому продовжують приходити.
    const block = (e) => { if (!ignoredTarget(e.target)) e.preventDefault(); };
    viewer.addEventListener('touchstart', block, { passive: false });
    viewer.addEventListener('touchmove', block, { passive: false });
    viewer.addEventListener('dblclick', (e) => e.preventDefault());
  }

  function onDown(e) {
    if (ignoredTarget(e.target)) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.pointerType === 'touch') {
      if (App.ink.isPenActive()) return;
      if (Date.now() - lastPenTime < PEN_GRACE_MS) return;
      if (isPalm(e)) return;
    }
    track(e.pointerId, e.clientX, e.clientY);
  }

  function track(id, x, y) {
    if (pointers.size >= 2) return;
    pointers.set(id, { x, y });
    try { viewer.setPointerCapture(id); } catch (_) {}
    if (pointers.size === 1) {
      gestureStartScroll = { left: viewer.scrollLeft, top: viewer.scrollTop };
      startPan(id);
    } else if (pointers.size === 2) {
      pan = null;
      startPinch();
    }
  }

  function onMove(e) {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    p.x = e.clientX;
    p.y = e.clientY;
    if (pinch) updatePinch();
    else if (pan && pan.id === e.pointerId) {
      viewer.scrollLeft = pan.scrollLeft - (p.x - pan.x);
      viewer.scrollTop = pan.scrollTop - (p.y - pan.y);
    }
  }

  function onUp(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    try { viewer.releasePointerCapture(e.pointerId); } catch (_) {}
    if (pinch && pointers.size < 2) endPinch();
    if (pointers.size === 1) startPan(pointers.keys().next().value);
    if (pointers.size === 0) pan = null;
  }

  function startPan(id) {
    const p = pointers.get(id);
    pan = { id, x: p.x, y: p.y, scrollLeft: viewer.scrollLeft, scrollTop: viewer.scrollTop };
  }

  // ---------- Масштаб двома пальцями ----------

  function twoPoints() {
    const it = pointers.values();
    return [it.next().value, it.next().value];
  }

  function startPinch() {
    if (stage.classList.contains('hidden')) return;
    const [a, b] = twoPoints();
    const rect = stage.getBoundingClientRect();
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    pinch = {
      startDist: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
      startMid: mid,
      mid,
      rect,
      startScale: state.scale,
      ratio: 1
    };
    stage.style.transformOrigin = `${mid.x - rect.left}px ${mid.y - rect.top}px`;
  }

  function updatePinch() {
    const [a, b] = twoPoints();
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const target = App.clamp(pinch.startScale * (dist / pinch.startDist), App.ZOOM.min, App.ZOOM.max);
    pinch.ratio = target / pinch.startScale;
    pinch.mid = mid;
    const dx = mid.x - pinch.startMid.x;
    const dy = mid.y - pinch.startMid.y;
    stage.style.transform = `translate(${dx}px, ${dy}px) scale(${pinch.ratio})`;
    App.viewer.setZoomLabel(target);
  }

  function endPinch() {
    const p = pinch;
    pinch = null;
    const newScale = Number((p.startScale * p.ratio).toFixed(2));
    if (Math.abs(newScale - state.scale) < 0.02) {
      stage.style.transform = '';
      stage.style.transformOrigin = '';
      App.viewer.setZoomLabel(state.scale);
      return;
    }
    state.scale = App.clamp(newScale, App.ZOOM.min, App.ZOOM.max);
    state.fitMode = false;
    App.viewer.render({
      keepPoint: {
        fx: (p.startMid.x - p.rect.left) / p.rect.width,
        fy: (p.startMid.y - p.rect.top) / p.rect.height,
        clientX: p.mid.x,
        clientY: p.mid.y
      }
    });
  }

  // ---------- Зв'язок з пером ----------

  function notePen() {
    lastPenTime = Date.now();
  }

  // Pencil торкнувся сторінки: зупиняємо всі жести пальців і відкочуємо зсув від долоні
  function cancelForPen() {
    notePen();
    if (!pointers.size) return;
    if (pinch) {
      pinch = null;
      stage.style.transform = '';
      stage.style.transformOrigin = '';
      App.viewer.setZoomLabel(state.scale);
    }
    if (gestureStartScroll) {
      viewer.scrollLeft = gestureStartScroll.left;
      viewer.scrollTop = gestureStartScroll.top;
    }
    for (const id of pointers.keys()) {
      try { viewer.releasePointerCapture(id); } catch (_) {}
    }
    pointers.clear();
    pan = null;
  }

  // Режим «Будь-який дотик»: перший палець малював, з'явився другий — передаємо обидва в жест
  function adopt(id, x, y) {
    track(id, x, y);
  }

  App.gestures = { init, notePen, cancelForPen, adopt };
})(window.App);
