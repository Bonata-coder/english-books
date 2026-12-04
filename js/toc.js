// Зміст: власні розділи користувача + вбудований зміст (закладки) з PDF або орієнтовний з config.js
(function (App) {
  const state = App.state;
  let drawer, list, search, note;

  function init() {
    document.getElementById('toc-add').addEventListener('click', addCurrent);
    drawer = document.getElementById('toc-drawer');
    list = document.getElementById('toc-list');
    search = document.getElementById('toc-search');
    note = document.getElementById('toc-note');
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

  function sectionTitle(text) {
    const h = document.createElement('div');
    h.className = 'toc-section';
    h.textContent = text;
    return h;
  }

  function makeRow(item, currentPage) {
    const row = document.createElement('div');
    row.className = `toc-row${item.page === currentPage ? ' toc-row-current' : ''}`;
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
      edit.textContent = '✎';
      edit.title = 'Перейменувати';
      edit.addEventListener('click', () => renameItem(item));
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'toc-act';
      del.textContent = '✕';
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

    if (!ownShown.length && !pdfShown.length) {
      const empty = document.createElement('div');
      empty.className = 'toc-empty';
      if (q) {
        empty.textContent = 'Нічого не знайдено.';
      } else {
        empty.innerHTML = '<b>У цьому PDF немає вбудованого змісту</b> (так буває зі сканованими книгами).<br><br>'
          + 'Складіть свій: відкрийте сторінку, де починається розділ, і натисніть <b>«＋ Додати розділ»</b> вгорі. '
          + 'Розділ з\'явиться тут, і до нього можна буде перейти одним дотиком.';
      }
      list.appendChild(empty);
    }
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

  App.toc = { init, loadOutline, render, toggle, close, isOpen };
})(window.App);
