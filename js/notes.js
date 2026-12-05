// Нотатки на сторінці.
// Кожна нотатка — це мітка рівно в тому місці, де її поставили. Торкання мітки відкриває
// вікно з текстом поруч із нею; кнопка «Зберегти» закриває вікно, і на сторінці лишається лише мітка.
// Зі «Словника» → «Нотатки» можна перейти прямо до мітки: сторінка прокрутиться до неї, мітка блимне.
(function (App) {
  const state = App.state;
  let layer;
  let openId = null;      // нотатка, відкрита зараз у вікні
  let draftIds = new Set(); // щойно створені нотатки: якщо їх закрити порожніми — прибираємо

  function init() {
    layer = document.getElementById('notes-layer');
  }

  // Види міток: нотатка (текст), зірочка (відмічена сторінка), сердечко (важливе місце).
  // До зірочки й сердечка текст можна дописати, але він необов'язковий.
  const KINDS = {
    note: { icon: 'sticky-note', name: 'Нотатка', del: 'Видалити' },
    star: { icon: 'star', name: 'Зірочка', del: 'Прибрати' },
    heart: { icon: 'heart', name: 'Важливе', del: 'Прибрати' }
  };
  const kindOf = (n) => (n && KINDS[n.kind] ? n.kind : 'note');

  function find(id) {
    return state.pageData.notes.find((n) => n.id === id) || null;
  }

  function add(pt, kind = 'note') {
    const note = {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      kind: KINDS[kind] ? kind : 'note',
      x: App.clamp(pt.x, 0, 1),
      y: App.clamp(pt.y, 0, 1),
      text: '',
      createdAt: Date.now()
    };
    state.pageData.notes.push(note);
    if (note.kind === 'note') {
      draftIds.add(note.id);
      open(note.id, { focus: true });
    } else {
      // Зірочка й сердечко ставляться одразу; вікно для тексту відкривається, але без клавіатури
      open(note.id);
      App.saveAnnotations();
      changed();
    }
  }

  // Мітки змінились — оновлюємо «Зміст» і «Словник», якщо вони відкриті
  function changed() {
    if (App.dictionary && App.dictionary.isOpen()) App.dictionary.render();
    if (App.toc && App.toc.isOpen()) App.toc.render();
  }

  function open(id, opts = {}) {
    if (openId && openId !== id) commit(openId);
    openId = id;
    render();
    if (opts.focus) {
      const ta = layer.querySelector('.sticky-note textarea');
      if (ta) ta.focus({ preventScroll: true });
    }
  }

  // Закрити вікно і зберегти. Порожня нова нотатка просто зникає.
  function commit(id) {
    const n = find(id);
    if (n && !(n.text || '').trim() && draftIds.has(id)) {
      state.pageData.notes = state.pageData.notes.filter((item) => item.id !== id);
    }
    draftIds.delete(id);
    if (openId === id) openId = null;
    App.saveAnnotations();
    changed();
  }

  function close() {
    if (!openId) return;
    commit(openId);
    render();
  }

  function remove(id) {
    state.pageData.notes = state.pageData.notes.filter((item) => item.id !== id);
    draftIds.delete(id);
    if (openId === id) openId = null;
    render();
    App.saveAnnotations();
    changed();
  }

  // Нова сторінка — забуваємо відкрите вікно
  function reset() {
    openId = null;
    draftIds = new Set();
  }

  function preview(text) {
    const t = (text || '').trim().replace(/\s+/g, ' ');
    return t.length > 60 ? `${t.slice(0, 60)}…` : t;
  }

  // Номер показуємо лише у звичайних нотаток (зірочки й сердечка — без номера)
  function noteNumber(n) {
    if (kindOf(n) !== 'note') return 0;
    return state.pageData.notes.filter((x) => kindOf(x) === 'note').indexOf(n) + 1;
  }

  function editorTitle(n) {
    const k = kindOf(n);
    const num = noteNumber(n);
    return `${KINDS[k].name}${num ? ` ${num}` : ''} · стор. ${App.currentPage()}`;
  }

  function makePin(n) {
    const k = kindOf(n);
    const pin = document.createElement('button');
    pin.type = 'button';
    pin.className = `note-pin note-pin-${k} pointer-events-auto${n.id === openId ? ' note-pin-open' : ''}`;
    pin.dataset.noteId = n.id;
    pin.style.left = `${n.x * 100}%`;
    pin.style.top = `${n.y * 100}%`;
    pin.title = preview(n.text) || (k === 'note' ? 'Порожня нотатка' : KINDS[k].name);
    pin.append(App.icon(KINDS[k].icon));
    const num = noteNumber(n);
    if (num) {
      const badge = document.createElement('span');
      badge.className = 'note-pin-num';
      badge.textContent = String(num);
      pin.append(badge);
    }
    pin.addEventListener('pointerdown', (e) => e.stopPropagation());
    pin.addEventListener('click', (e) => {
      e.stopPropagation();
      if (openId === n.id) close();
      else open(n.id);
    });
    return pin;
  }

  function makeEditor(n) {
    const k = kindOf(n);
    const box = document.createElement('div');
    box.className = `sticky-note sticky-${k} pointer-events-auto`;
    box.addEventListener('pointerdown', (e) => e.stopPropagation());

    const header = document.createElement('div');
    header.className = 'note-head';
    const title = document.createElement('span');
    title.prepend(App.icon(KINDS[k].icon));
    title.append(` ${editorTitle(n)}`);
    title.className = 'note-head-title';
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'ui-close note-x';
    x.append(App.icon('x'));
    x.title = 'Закрити (текст збережеться)';
    x.addEventListener('click', (ev) => { ev.stopPropagation(); close(); });
    header.append(title, x);

    const ta = document.createElement('textarea');
    ta.className = 'note-text';
    ta.rows = 4;
    ta.placeholder = k === 'note' ? 'Введіть текст нотатки…' : 'Коментар (необов\'язково)…';
    ta.rows = k === 'note' ? 4 : 2;
    ta.value = n.text || '';
    ta.addEventListener('input', () => {
      n.text = ta.value;
      App.saveAnnotations(); // на всяк випадок зберігаємо й під час набору
    });

    const footer = document.createElement('div');
    footer.className = 'note-foot';
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'note-btn note-btn-del';
    del.textContent = KINDS[k].del;
    del.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if ((n.text || '').trim() && !confirm(k === 'note' ? 'Видалити цю нотатку?' : 'Прибрати мітку разом із коментарем?')) return;
      remove(n.id);
    });
    const save = document.createElement('button');
    save.type = 'button';
    save.className = 'note-btn note-btn-save';
    save.textContent = 'Зберегти';
    save.addEventListener('click', (ev) => {
      ev.stopPropagation();
      n.text = ta.value;
      close();
    });
    footer.append(del, save);

    box.append(header, ta, footer);
    return box;
  }

  // Вікно ставимо поруч із міткою: праворуч-знизу, а біля країв сторінки — з іншого боку
  function placeEditor(box, n) {
    const W = layer.clientWidth || 1;
    const H = layer.clientHeight || 1;
    const bw = box.offsetWidth;
    const bh = box.offsetHeight;
    const px = n.x * W;
    const py = n.y * H;
    const left = App.clamp(px - 24, 6, Math.max(6, W - bw - 6));
    box.style.left = `${(left / W) * 100}%`;
    if (py + 22 + bh < H || py < bh + 22) {
      box.style.top = `${((py + 22) / H) * 100}%`;
      box.classList.add('note-below');
    } else {
      box.style.bottom = `${((H - py + 22) / H) * 100}%`;
      box.classList.add('note-above');
    }
  }

  function render() {
    if (!layer) return;
    layer.innerHTML = '';
    const notes = state.pageData.notes;
    if (openId && !find(openId)) openId = null;
    notes.forEach((n) => layer.appendChild(makePin(n)));
    if (openId) {
      const i = notes.findIndex((n) => n.id === openId);
      const box = makeEditor(notes[i]);
      layer.appendChild(box);
      placeEditor(box, notes[i]);
    }
  }

  // Перейти до нотатки: прокрутити сторінку до мітки, підсвітити її і відкрити текст
  function reveal(id) {
    const n = find(id);
    if (!n) return false;
    open(id);
    const pin = layer.querySelector(`.note-pin[data-note-id="${id}"]`);
    const viewer = document.getElementById('viewer-scroll');
    if (pin && viewer) {
      const vr = viewer.getBoundingClientRect();
      const pr = pin.getBoundingClientRect();
      viewer.scrollTop += (pr.top + pr.height / 2) - (vr.top + vr.height * 0.35);
      viewer.scrollLeft += (pr.left + pr.width / 2) - (vr.left + vr.width / 2);
      pin.classList.remove('note-pin-flash');
      void pin.offsetWidth; // перезапуск анімації
      pin.classList.add('note-pin-flash');
    }
    return true;
  }

  // Усі нотатки й мітки з усіх сторінок (для «Змісту» і «Словника»).
  // Порожні нотатки пропускаємо, а зірочки й сердечка показуємо й без тексту.
  async function collect() {
    let all = {};
    try { all = await App.storage.getAll('annotations'); } catch (_) {}
    if (state.pageDataKey) all[state.pageDataKey] = state.pageData; // поточна сторінка — з пам'яті
    const out = [];
    for (const [key, value] of Object.entries(all)) {
      const m = key.match(/^(.+):p:(-?\d+)$/);
      if (!m || !value || !Array.isArray(value.notes)) continue;
      for (const n of value.notes) {
        const kind = kindOf(n);
        const text = (n.text || '').trim();
        if (kind === 'note' && !text) continue;
        out.push({ id: n.id, kind, book: m[1], page: Number(m[2]), y: n.y || 0, text });
      }
    }
    return out.sort((a, b) => (a.book === b.book ? (a.page - b.page || a.y - b.y) : a.book.localeCompare(b.book)));
  }

  App.notes = { init, add, render, reveal, close, reset, collect, KINDS, isOpen: () => !!openId };
})(window.App);
