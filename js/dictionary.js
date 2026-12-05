// Панель «Словник»: збережені слова з перекладу + усі нотатки з усіх сторінок.
// Слова лежать в IndexedDB (сховище «dictionary»), нотатки — разом зі сторінками («annotations»).
(function (App) {
  const state = App.state;

  let drawer, list, search, tabWords, tabNotes;
  let mode = 'words';
  let renderSeq = 0;

  function init() {
    drawer = document.getElementById('dict-drawer');
    list = document.getElementById('dict-list');
    search = document.getElementById('dict-search');
    tabWords = document.getElementById('dict-tab-words');
    tabNotes = document.getElementById('dict-tab-notes');

    tabWords.addEventListener('click', () => setMode('words'));
    tabNotes.addEventListener('click', () => setMode('notes'));
    search.addEventListener('input', render);
    document.getElementById('btn-close-dict').addEventListener('click', close);
  }

  // ---------- Дані ----------

  async function getWords() {
    try {
      const all = await App.storage.getAll('dictionary');
      return Object.values(all).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    } catch (_) {
      return [];
    }
  }

  async function getPageNotes() {
    let all = {};
    try { all = await App.storage.getAll('annotations'); } catch (_) {}
    // Поточна сторінка — з пам'яті, щоб щойно надруковане теж було видно
    if (state.pageDataKey) all[state.pageDataKey] = state.pageData;
    const out = [];
    for (const [key, value] of Object.entries(all)) {
      const m = key.match(/^(.+):p:(-?\d+)$/);
      if (!m || !value || !Array.isArray(value.notes)) continue;
      for (const n of value.notes) {
        if ((n.text || '').trim()) out.push({ id: n.id, book: m[1], page: Number(m[2]), y: n.y || 0, text: n.text.trim() });
      }
    }
    return out.sort((a, b) => (a.book === b.book ? (a.page - b.page || a.y - b.y) : a.book.localeCompare(b.book)));
  }

  // Додати слово (якщо таке вже є — оновлюємо і піднімаємо нагору)
  async function add(entry) {
    const words = await getWords();
    const existing = words.find((w) => w.word.toLowerCase() === entry.word.toLowerCase());
    const item = Object.assign({}, existing || {}, entry, {
      id: existing ? existing.id : `w_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      book: state.currentBook,
      page: App.currentPage(),
      createdAt: Date.now()
    });
    await App.storage.put('dictionary', item.id, item);
    await updateCounts();
    if (isOpen()) render();
    return !existing;
  }

  async function remove(id) {
    await App.storage.del('dictionary', id);
    await updateCounts();
    render();
  }

  async function importWords(arr) {
    let count = 0;
    for (const w of arr || []) {
      if (!w || typeof w.word !== 'string' || !w.word.trim()) continue;
      const id = typeof w.id === 'string' ? w.id : `w_${Date.now()}_${count}`;
      await App.storage.put('dictionary', id, Object.assign({}, w, { id }));
      count++;
    }
    await updateCounts();
    return count;
  }

  // ---------- Відображення ----------

  async function updateCounts() {
    const [words, notes] = await Promise.all([getWords(), getPageNotes()]);
    tabWords.textContent = `Слова (${words.length})`;
    tabNotes.textContent = `Нотатки (${notes.length})`;
  }

  function setMode(m) {
    mode = m;
    tabWords.className = `dict-tab ${m === 'words' ? 'dict-tab-active' : ''}`;
    tabNotes.className = `dict-tab ${m === 'notes' ? 'dict-tab-active' : ''}`;
    search.placeholder = m === 'words' ? 'Пошук слова або перекладу…' : 'Пошук у нотатках…';
    render();
  }

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function shortTitle(book) {
    const t = App.bookTitle(book);
    return t.length > 26 ? `${t.slice(0, 25)}…` : t;
  }

  function pageLink(book, page, noteId) {
    if (!App.getBook(book)) return el('span', 'dict-link dict-link-off', `${shortTitle(book)} · стор. ${page}`);
    const link = el('button', 'dict-link', `${shortTitle(book)} · стор. ${page}`);
    if (noteId) link.prepend(App.icon('map-pin'), ' ');
    link.type = 'button';
    link.addEventListener('click', (e) => { e.stopPropagation(); goTo(book, page, noteId); });
    return link;
  }

  // Перейти на сторінку; для нотатки — ще й до її мітки на сторінці
  async function goTo(book, page, noteId) {
    if (!App.getBook(book)) return;
    if (book !== state.currentBook) await App.switchBook(book);
    const samePage = App.currentPage() === page && state.pageDataKey === App.annKey();
    if (!samePage) await App.goToPage(page);
    if (noteId) {
      // На вузькому екрані панель закриваємо, щоб мітку було видно
      if (window.innerWidth < 900) close();
      requestAnimationFrame(() => App.notes.reveal(noteId));
    }
  }

  function empty(text) {
    list.innerHTML = '';
    list.appendChild(el('div', 'dict-empty', text));
  }

  async function render() {
    if (!drawer) return;
    const seq = ++renderSeq;
    const q = search.value.trim().toLowerCase();
    const data = mode === 'words' ? await getWords() : await getPageNotes();
    if (seq !== renderSeq) return;
    await updateCounts();

    if (mode === 'words') {
      const items = data.filter((w) => !q
        || w.word.toLowerCase().includes(q)
        || (w.translations || []).some((t) => t.toLowerCase().includes(q)));
      if (!items.length) {
        return empty(q ? 'Нічого не знайдено.' : 'Поки що порожньо. Виділіть слово маркером і натисніть «+ У словник» у бульбашці перекладу.');
      }
      list.innerHTML = '';
      for (const w of items) {
        const row = el('div', 'dict-item');
        const top = el('div', 'dict-top');
        const head = el('div');
        head.append(el('span', 'dict-word', w.word));
        if (w.phonetic) head.append(el('span', 'dict-phon', ` ${w.phonetic}`));
        const del = el('button', 'ui-close dict-del');
        del.append(App.icon('x'));
        del.type = 'button';
        del.title = 'Видалити зі словника';
        del.addEventListener('click', () => {
          if (confirm(`Видалити «${w.word}» зі словника?`)) remove(w.id);
        });
        top.append(head, del);
        row.append(top);
        if (w.translations && w.translations.length) row.append(el('div', 'dict-tr', w.translations.join(', ')));
        if (w.definition) row.append(el('div', 'dict-def', w.definition));
        if (w.book && w.page) row.append(pageLink(w.book, w.page));
        list.appendChild(row);
      }
    } else {
      const items = data.filter((n) => !q || n.text.toLowerCase().includes(q));
      if (!items.length) {
        return empty(q ? 'Нічого не знайдено.' : 'Нотаток ще немає. Оберіть інструмент «Нотатка» і торкніться потрібного місця на сторінці.');
      }
      list.innerHTML = '';
      for (const n of items) {
        const row = el('div', 'dict-item dict-item-click');
        row.title = 'Показати нотатку на сторінці';
        row.append(el('div', 'dict-note', n.text), pageLink(n.book, n.page, n.id));
        row.addEventListener('click', () => goTo(n.book, n.page, n.id));
        list.appendChild(row);
      }
    }
  }

  function isOpen() {
    return drawer && !drawer.classList.contains('hidden');
  }

  function open() {
    drawer.classList.remove('hidden');
    setMode(mode);
  }

  function close() {
    drawer.classList.add('hidden');
  }

  function toggle() {
    if (isOpen()) close();
    else open();
  }

  App.dictionary = { init, add, getWords, importWords, render, open, close, toggle, isOpen, updateCounts };
})(window.App);
