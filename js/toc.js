// Зміст: власні розділи користувача + вбудований зміст (закладки) з PDF або орієнтовний з config.js
(function (App) {
  const state = App.state;
  let drawer, list, search, note;

  let statusEl;
  let marksSeq = 0;

  function init() {
    document.getElementById('toc-add').addEventListener('click', addCurrent);
    document.getElementById('toc-auto').addEventListener('click', () => App.autoToc.auto());
    document.getElementById('toc-ocr').addEventListener('click', () => App.autoToc.fromCurrentPage());
    document.getElementById('toc-calibrate').addEventListener('click', calibrate);
    document.getElementById('toc-stop').addEventListener('click', () => {
      App.autoToc.stop();
      document.getElementById('toc-progress-text').textContent = 'Зупиняю після поточної сторінки…';
    });
    statusEl = document.getElementById('toc-status');
    drawer = document.getElementById('toc-drawer');
    list = document.getElementById('toc-list');
    search = document.getElementById('toc-search');
    note = document.getElementById('toc-note');
    document.getElementById('toc-auto-toggle').addEventListener('click', () => {
      state.tocAutoCollapsed = !state.tocAutoCollapsed;
      applyAutoCollapsed();
      App.saveSettings();
    });
    applyAutoCollapsed();
  }

  // Згорнути / розгорнути блок «Сканувати книгу» і «Зчитати надрукований зміст».
  // Смужка прогресу сканування лишається видимою, навіть коли блок згорнуто.
  function applyAutoCollapsed() {
    const collapsed = !!state.tocAutoCollapsed;
    drawer.classList.toggle('toc-auto-collapsed', collapsed);
    const btn = document.getElementById('toc-auto-toggle');
    btn.setAttribute('aria-expanded', String(!collapsed));
    btn.title = collapsed ? 'Показати сканування' : 'Сховати сканування';
  }

  async function resolvePage(doc, dest) {
    if (typeof dest === 'string') dest = await doc.getDestination(dest);
    if (!Array.isArray(dest) || dest[0] == null) return null;
    const ref = dest[0];
    if (typeof ref === 'object') return (await doc.getPageIndex(ref)) + 1;
    if (Number.isInteger(ref)) return ref + 1;
    return null;
  }

  async function loadOutline(book) {
    const doc = state.pdfDocs[book];
    if (!doc || state.outlines[book]) return;
    const items = [];
    try {
      const outline = await doc.getOutline();
      const walk = async (nodes, depth) => {
        for (const n of nodes || []) {
          let pdfPage = null;
          try { pdfPage = await resolvePage(doc, n.dest); } catch (_) {}
          if (pdfPage) items.push({ label: (n.title || '').trim() || '—', pdfPage, depth });
          if (depth < 2) await walk(n.items, depth + 1);
        }
      };
      await walk(outline, 0);
    } catch (_) { /* у PDF немає змісту */ }
    state.outlines[book] = items;
  }

  // Свої розділи користувача (зберігаються разом з описом книги)
  function customItems() {
    const book = App.getBook(state.currentBook);
    return book && Array.isArray(book.toc) ? book.toc : [];
  }

  function currentItems() {
    const offset = App.currentOffset();
    const own = customItems().map((i) => ({ ...i, depth: 0, own: true }));
    const outline = state.outlines[state.currentBook];
    if (outline && outline.length) {
      return {
        approx: false,
        own,
        items: outline.map((i) => ({ label: i.label, page: i.pdfPage - offset, depth: i.depth }))
      };
    }
    const fallback = App.FALLBACK_TOC[state.currentBook];
    return { approx: !!fallback, own, items: fallback ? fallback.map((i) => ({ ...i, depth: 0 })) : [] };
  }

  async function saveCustom(list) {
    const book = App.getBook(state.currentBook);
    if (!book) return;
    book.toc = list.slice().sort((a, b) => a.page - b.page || a.label.localeCompare(b.label));
    await App.saveBookMeta(book);
    render();
  }

  function addCurrent() {
    if (!state.currentBook) return;
    const page = App.currentPage();
    const label = prompt(`Назва розділу на сторінці ${page}:\n(наприклад: «Артикль», «Unit 5», «Вправа 4»)`, '');
    if (label == null || !label.trim()) return;
    saveCustom([...customItems(), { id: `t_${Date.now().toString(36)}`, label: label.trim(), page }]);
  }

  function renameItem(item) {
    const label = prompt('Нова назва розділу:', item.label);
    if (label == null || !label.trim()) return;
    saveCustom(customItems().map((i) => (i.id === item.id ? { ...i, label: label.trim() } : i)));
  }

  function deleteItem(item) {
    if (!confirm(`Прибрати розділ «${item.label}» зі змісту?`)) return;
    saveCustom(customItems().filter((i) => i.id !== item.id));
  }

  function setStatus(text) {
    statusEl.textContent = text || '';
    statusEl.classList.toggle('hidden', !text);
  }

  // Смужка прогресу сканування: {done, total, text} або null — сховати
  function setProgress(p) {
    const box = document.getElementById('toc-progress');
    box.classList.toggle('hidden', !p);
    if (!p) return;
    const pct = p.total ? Math.floor((p.done / p.total) * 100) : 0;
    document.getElementById('toc-progress-pct').textContent = `${pct}%`;
    document.getElementById('toc-bar-fill').style.width = `${pct}%`;
    document.getElementById('toc-progress-text').textContent = p.text || '';
  }

  function setBusy(on) {
    for (const id of ['toc-auto', 'toc-ocr', 'toc-add', 'toc-calibrate']) document.getElementById(id).disabled = on;
  }

  // «На цій сторінці надруковано 25» → зсув = сторінка PDF − 25
  async function calibrate() {
    if (!App.currentDoc()) return;
    const pdfPage = App.currentPdfPageNum();
    const ans = prompt(`Який номер сторінки надруковано на сторінці, яку ви зараз бачите?\n(у PDF це ${pdfPage}-та сторінка)`, '');
    if (ans == null) return;
    const printed = parseInt(ans, 10);
    if (!Number.isFinite(printed)) return;
    await App.setOffset(pdfPage - printed);
    setStatus(`Готово: тепер ця сторінка має номер ${printed}, як у книзі.`);
  }

  function sectionTitle(text) {
    const h = document.createElement('div');
    h.className = 'toc-section';
    h.textContent = text;
    return h;
  }

  function makeRow(item, currentPage) {
    const row = document.createElement('div');
    row.className = `toc-row${item.page === currentPage ? ' toc-row-current' : ''}`;
    row.dataset.page = String(item.page);
    row.style.paddingLeft = `${12 + item.depth * 14}px`;

    const go = document.createElement('button');
    go.type = 'button';
    go.className = 'toc-go';
    const label = document.createElement('span');
    label.className = 'toc-label';
    label.textContent = item.label;
    const page = document.createElement('span');
    page.className = 'toc-page';
    page.textContent = `стор. ${item.page}`;
    go.append(label, page);
    go.addEventListener('click', () => App.goToPage(item.page));
    row.appendChild(go);

    if (item.own) {
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'toc-act';
      edit.append(App.icon('square-pen'));
      edit.title = 'Перейменувати';
      edit.addEventListener('click', () => renameItem(item));
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'toc-act';
      del.append(App.icon('x'));
      del.title = 'Прибрати зі змісту';
      del.addEventListener('click', () => deleteItem(item));
      row.append(edit, del);
    }
    return row;
  }

  function render() {
    if (!list) return;
    const q = search.value.trim().toLowerCase();
    const { approx, own, items } = currentItems();
    const match = (item) => !q || item.label.toLowerCase().includes(q) || String(item.page) === q;
    const cur = App.currentPage();

    const book = App.getBook(state.currentBook);
    document.querySelector('#toc-drawer .toc-h').textContent = book ? book.title : 'Зміст книги';
    const addBtn = document.getElementById('toc-add');
    addBtn.disabled = !state.currentBook;
    document.getElementById('toc-add-page').textContent = String(cur);

    note.classList.toggle('hidden', !approx);
    note.textContent = approx ? 'Нижче — орієнтовний зміст: у цьому PDF немає вбудованого, тож сторінки можуть трохи не збігатися.' : '';

    list.innerHTML = '';
    if (!App.currentDoc()) {
      const empty = document.createElement('div');
      empty.className = 'toc-empty';
      empty.textContent = 'Спершу завантажте PDF цієї книги.';
      list.appendChild(empty);
      return;
    }

    const ownShown = own.filter(match);
    const pdfShown = items.filter(match);

    if (ownShown.length) {
      if (items.length) list.appendChild(sectionTitle('Мої розділи'));
      ownShown.forEach((i) => list.appendChild(makeRow(i, cur)));
    }
    if (pdfShown.length) {
      if (own.length) list.appendChild(sectionTitle(approx ? 'Орієнтовний зміст' : 'Зміст із PDF'));
      pdfShown.forEach((i) => list.appendChild(makeRow(i, cur)));
    }

    renderMarks(q, cur);

    if (!ownShown.length && !pdfShown.length) {
      const empty = document.createElement('div');
      empty.className = 'toc-empty';
      if (q) {
        empty.textContent = 'Нічого не знайдено.';
      } else {
        empty.innerHTML = '<b>У цьому PDF немає вбудованого змісту</b> (так буває зі сканованими книгами).<br><br>'
          + '<b><svg class="ic" aria-hidden="true"><use href="#i-sparkles"/></svg> Сканувати книгу</b> — застосунок пройде всі сторінки й для кожної додасть у зміст першу вправу (або заголовок).<br>'
          + '<b><svg class="ic" aria-hidden="true"><use href="#i-camera"/></svg> Зчитати надрукований зміст</b> — відкрийте сторінку «Зміст» книги і натисніть.<br>'
          + '<b><svg class="ic" aria-hidden="true"><use href="#i-plus"/></svg> Додати розділ</b> — додати поточну сторінку вручну.';
      }
      list.appendChild(empty);
    }
  }

  // ---------- Відмічені сторінки (зірочки) ----------
  // Мітки лежать разом зі сторінками в сховищі, тому дочитуємо їх окремо й домальовуємо:
  // розділ «Відмічені сторінки» вгорі і зірочку біля пунктів змісту на цих сторінках.
  async function renderMarks(q, cur) {
    const seq = ++marksSeq;
    const book = state.currentBook;
    const all = await App.notes.collect();
    if (seq !== marksSeq || book !== state.currentBook || !list) return;
    const stars = all.filter((n) => n.book === book && n.kind === 'star');
    const starPages = new Set(stars.map((n) => n.page));

    list.querySelectorAll('.toc-row[data-page]').forEach((row) => {
      if (!starPages.has(Number(row.dataset.page))) return;
      const label = row.querySelector('.toc-label');
      if (label && !label.querySelector('.toc-star')) {
        const s = document.createElement('span');
        s.className = 'toc-star';
        s.title = 'На цій сторінці є зірочка';
        s.append(App.icon('star'));
        label.prepend(s);
      }
    });

    const shown = stars.filter((n) => !q || n.text.toLowerCase().includes(q) || String(n.page) === q);
    if (!shown.length) return;
    const box = document.createElement('div');
    box.className = 'toc-marks';
    box.appendChild(sectionTitle(`Відмічені сторінки (${shown.length})`));
    for (const n of shown) {
      const row = document.createElement('div');
      row.className = `toc-row toc-mark-row${n.page === cur ? ' toc-row-current' : ''}`;
      row.style.paddingLeft = '12px';
      const go = document.createElement('button');
      go.type = 'button';
      go.className = 'toc-go';
      const label = document.createElement('span');
      label.className = 'toc-label';
      const s = document.createElement('span');
      s.className = 'toc-star';
      s.append(App.icon('star'));
      label.append(s, n.text || `Сторінка ${n.page}`);
      const page = document.createElement('span');
      page.className = 'toc-page';
      page.textContent = `стор. ${n.page}`;
      go.append(label, page);
      go.addEventListener('click', async () => {
        if (App.currentPage() !== n.page) await App.goToPage(n.page);
        requestAnimationFrame(() => App.notes.reveal(n.id));
      });
      row.appendChild(go);
      box.appendChild(row);
    }
    // Порожнє повідомлення «немає змісту» лишаємо нижче — відмічені сторінки йдуть першими
    list.prepend(box);
  }

  function toggle() {
    drawer.classList.toggle('hidden');
    render();
  }

  function isOpen() {
    return drawer && !drawer.classList.contains('hidden');
  }

  function close() {
    drawer.classList.add('hidden');
  }

  App.toc = { init, loadOutline, render, toggle, close, isOpen, setStatus, setBusy, setProgress, customItems, setCustom: saveCustom };
})(window.App);
