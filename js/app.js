// Головний файл: книги (бібліотека), меню, завантаження PDF, експорт/імпорт, запуск
(function (App) {
  const state = App.state;
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

  const $ = (id) => document.getElementById(id);

  // ---------- Анотації поточної сторінки ----------

  App.loadAnnotations = async function () {
    const key = App.annKey();
    let saved = null;
    if (key) {
      try { saved = await App.storage.get('annotations', key); } catch (_) {}
    }
    // Користувач уже перегорнув далі — ці дані застаріли, не підставляємо їх
    if (key !== App.annKey()) return false;
    state.pageData = {
      strokes: saved && Array.isArray(saved.strokes) ? saved.strokes : [],
      notes: saved && Array.isArray(saved.notes) ? saved.notes : []
    };
    state.pageDataKey = key;
    state.history = [];
    App.translate.close();
    App.notes.reset();
    App.notes.render();
    return true;
  };

  App.saveAnnotations = async function () {
    if (!state.pageDataKey) return;
    try {
      await App.storage.put('annotations', state.pageDataKey, state.pageData);
    } catch (err) {
      console.error('Не вдалося зберегти нотатки', err);
    }
  };

  // ---------- Навігація ----------

  App.goToPage = async function (n) {
    if (!state.currentBook) return;
    const v = parseInt(n, 10);
    const page = App.clamp(Number.isFinite(v) ? v : 1, App.minPage(), App.maxPage());
    state.pages[state.currentBook] = page;
    App.saveSettings();
    $('page-input').value = String(page);
    if (!(await App.loadAnnotations())) return;
    if (App.toc.isOpen()) App.toc.render();
    await App.viewer.render(state.fitMode ? { fit: true } : { home: true });
  };

  // ---------- Зсув сторінок ----------
  // Записи прив'язані до номера сторінки книги. Коли зсув змінюється, перенумеровуємо їх,
  // щоб кожен запис лишився на тій самій сторінці PDF.
  App.setOffset = async function (newOffset) {
    const id = state.currentBook;
    if (!id) return;
    const old = App.currentOffset();
    const delta = newOffset - old;
    if (!delta) return;
    await App.saveAnnotations();
    App.notes.close();
    try {
      const all = await App.storage.getAll('annotations');
      const moved = Object.entries(all)
        .map(([k, v]) => ({ k, v, m: String(k).match(/^(.+):p:(-?\d+)$/) }))
        .filter((e) => e.m && e.m[1] === id);
      for (const e of moved) await App.storage.del('annotations', e.k);
      for (const e of moved) await App.storage.put('annotations', `${id}:p:${Number(e.m[2]) - delta}`, e.v);

      const words = await App.dictionary.getWords();
      for (const w of words) {
        if (w.book === id && Number.isFinite(w.page)) await App.storage.put('dictionary', w.id, { ...w, page: w.page - delta });
      }
    } catch (err) {
      console.error('Не вдалося перенумерувати записи', err);
    }
    const book = App.getBook(id);
    if (book && Array.isArray(book.toc)) {
      book.toc = book.toc.map((t) => ({ ...t, page: t.page - delta }));
      await saveBookMeta(book);
    }
    state.offsets[id] = newOffset;
    state.pages[id] = App.currentPage() - delta; // та сама сторінка PDF
    App.saveSettings();
    $('offset-input').value = String(newOffset);
    $('page-input').value = String(App.currentPage());
    await App.loadAnnotations();
    App.toc.render();
    await App.viewer.render(state.fitMode ? { fit: true } : {});
    if (App.dictionary.isOpen()) App.dictionary.render();
  };

  // ---------- Книги ----------

  function sortBooks() {
    state.books.sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0));
  }

  function saveBookMeta(book) {
    const { id, title, numPages, addedAt, totalPages, toc, scan } = book;
    return App.storage.put('books', id, { id, title, numPages, addedAt, totalPages, toc, scan }).catch(() => {});
  }
  App.saveBookMeta = saveBookMeta;

  function newBookId() {
    return `b_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  }

  function titleFromFile(name) {
    return (name || 'Книга').replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').trim() || 'Книга';
  }

  // Список книг зі сховища. Уперше — додаємо дві початкові книги.
  async function loadBooks() {
    let stored = {};
    try { stored = await App.storage.getAll('books'); } catch (_) {}
    const meta = stored.__meta__ || {};
    delete stored.__meta__;
    let books = Object.values(stored).filter((b) => b && b.id && b.title);

    if (!meta.seeded) {
      for (const d of App.DEFAULT_BOOKS) {
        if (!books.some((b) => b.id === d.id)) {
          books.push({ ...d });
          await App.storage.put('books', d.id, { ...d }).catch(() => {});
        }
      }
      await App.storage.put('books', '__meta__', { seeded: true }).catch(() => {});
    }

    let pdfKeys = [];
    try { pdfKeys = await App.storage.keys('pdfs'); } catch (_) {}
    // PDF без запису в списку (не мало б траплятися) — теж показуємо
    for (const k of pdfKeys) {
      if (!books.some((b) => b.id === k)) {
        const b = { id: k, title: 'Книга без назви', addedAt: Date.now() };
        books.push(b);
        saveBookMeta(b);
      }
    }
    books.forEach((b) => { b.hasPdf = pdfKeys.includes(b.id); });
    state.books = books;
    sortBooks();
  }

  // Відкриваємо лише PDF поточної книги — так не тримаємо в пам'яті iPad усі книги одразу
  async function ensureDoc(id) {
    for (const [key, doc] of Object.entries(state.pdfDocs)) {
      if (key !== id && doc) {
        try { doc.destroy(); } catch (_) {}
        delete state.pdfDocs[key];
      }
    }
    if (!id || state.pdfDocs[id]) return state.pdfDocs[id] || null;
    const book = App.getBook(id);
    if (!book || !book.hasPdf) return null;
    try {
      const buf = await App.storage.get('pdfs', id);
      if (!buf) return null;
      const doc = await openPdf(buf);
      if (state.currentBook !== id) { try { doc.destroy(); } catch (_) {} return null; }
      state.pdfDocs[id] = doc;
      if (book.numPages !== doc.numPages) {
        book.numPages = doc.numPages;
        saveBookMeta(book);
      }
      return doc;
    } catch (_) {
      return null;
    }
  }

  App.switchBook = switchBook;
  async function switchBook(id) {
    closeMenus();
    App.notes.close();
    state.currentBook = App.getBook(id) ? id : null;
    App.saveSettings();
    updateBookUI();
    $('offset-input').value = String(App.currentOffset());
    await ensureDoc(state.currentBook);
    if (state.currentBook !== (App.getBook(id) ? id : null)) return; // встигли перемкнути ще раз
    if (state.currentBook) {
      await App.toc.loadOutline(state.currentBook);
      state.pages[state.currentBook] = App.clamp(App.currentPage(), App.minPage(), App.maxPage());
    }
    App.toc.render();
    await App.loadAnnotations();
    await App.viewer.render({ fit: true });
    if (App.dictionary.isOpen()) App.dictionary.render();
  }

  function shortTitle(t, max) {
    return t.length > max ? `${t.slice(0, max - 1)}…` : t;
  }

  function bookStatus(b) {
    if (!b.hasPdf) return 'PDF не завантажено';
    return b.numPages ? `${b.numPages} стор.` : 'Збережено';
  }

  function updateBookUI() {
    const cur = App.getBook(state.currentBook);
    $('book-title').textContent = cur ? shortTitle(cur.title, 22) : 'Книги';
    $('btn-book').title = cur ? cur.title : 'Книги';

    const list = $('menu-book-list');
    list.innerHTML = '';
    if (!state.books.length) {
      const empty = document.createElement('div');
      empty.className = 'dd-empty';
      empty.textContent = 'Поки що немає жодної книги';
      list.appendChild(empty);
    }
    for (const b of state.books) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = `dd-item dd-book${b.id === state.currentBook ? ' dd-item-active' : ''}`;
      const check = document.createElement('span');
      check.className = 'dd-ico';
      if (b.id === state.currentBook) check.append(App.icon('check'));
      const text = document.createElement('span');
      text.className = 'dd-grow';
      const name = document.createElement('span');
      name.className = 'dd-book-name';
      name.textContent = b.title;
      const meta = document.createElement('span');
      meta.className = 'dd-book-meta';
      meta.textContent = bookStatus(b);
      text.append(name, meta);
      item.append(check, text);
      item.addEventListener('click', () => switchBook(b.id));
      list.appendChild(item);
    }
    renderLibrary();
  }

  // ---------- PDF-файли ----------

  function openPdf(buf) {
    // pdf.js «забирає» буфер собі, тому передаємо копію
    return pdfjsLib.getDocument({ data: new Uint8Array(buf.slice(0)) }).promise;
  }

  // Завантажити PDF у книгу: існуючу (замінити файл) або нову (bookId = null)
  async function storePdf(file, bookId) {
    const buf = await file.arrayBuffer();
    const doc = await openPdf(buf); // перевіряємо, що це справжній PDF
    let book = bookId ? App.getBook(bookId) : null;
    if (!book) {
      book = { id: newBookId(), title: titleFromFile(file.name), addedAt: Date.now() };
      state.books.push(book);
    }
    book.numPages = doc.numPages;
    try {
      await App.storage.put('pdfs', book.id, buf);
      book.hasPdf = true;
    } catch (err) {
      book.hasPdf = false;
      alert(`Не вдалося зберегти «${book.title}» у пам'яті браузера (можливо, бракує місця).`);
    }
    await saveBookMeta(book);
    try { doc.destroy(); } catch (_) {}
    // Старий відкритий документ цієї книги більше не актуальний
    if (state.pdfDocs[book.id]) {
      try { state.pdfDocs[book.id].destroy(); } catch (_) {}
      delete state.pdfDocs[book.id];
    }
    state.outlines[book.id] = null;
    App.translate.resetCache(book.id);
    return book;
  }

  async function handleFiles(fileList, bookId) {
    const files = Array.from(fileList || []).filter(Boolean);
    if (!files.length) return;
    closeMenus();
    let last = null;
    const failed = [];
    for (const file of files) {
      try {
        last = await storePdf(file, bookId);
      } catch (err) {
        failed.push(`${file.name}: ${err && err.message ? err.message : err}`);
      }
      bookId = null; // якщо обрано кілька файлів — решта стають новими книгами
    }
    sortBooks();
    updateBookUI();
    if (failed.length) alert(`Не вдалося відкрити:\n${failed.join('\n')}`);
    if (last) {
      closeModal();
      await switchBook(last.id);
    }
  }

  async function renameBook(id) {
    const book = App.getBook(id);
    if (!book) return;
    const title = prompt('Нова назва книги:', book.title);
    if (title == null || !title.trim()) return;
    book.title = title.trim();
    await saveBookMeta(book);
    updateBookUI();
    if (App.dictionary.isOpen()) App.dictionary.render();
  }

  // Видалити книгу: PDF, її записи й нотатки. Слова в словнику залишаються.
  async function deleteBook(id) {
    const book = App.getBook(id);
    if (!book) return;
    if (!confirm(`Видалити книгу «${book.title}»?\n\nРазом із PDF буде видалено записи пером, маркером і нотатки цієї книги. Слова у словнику залишаться.\n\nЯкщо записи ще потрібні — спершу зробіть «Експорт».`)) return;
    try {
      await App.storage.del('pdfs', id);
      await App.storage.del('books', id);
      const keys = await App.storage.keys('annotations');
      for (const k of keys) {
        if (String(k).startsWith(`${id}:p:`)) await App.storage.del('annotations', k);
      }
    } catch (err) {
      alert(`Не вдалося видалити: ${err && err.message ? err.message : err}`);
      return;
    }
    if (state.pdfDocs[id]) { try { state.pdfDocs[id].destroy(); } catch (_) {} delete state.pdfDocs[id]; }
    delete state.outlines[id];
    delete state.pages[id];
    delete state.offsets[id];
    App.translate.resetCache(id);
    state.books = state.books.filter((b) => b.id !== id);
    updateBookUI();
    if (state.currentBook === id) {
      await switchBook(state.books.length ? state.books[0].id : null);
    } else {
      App.saveSettings();
    }
  }

  // Стартова картка, коли PDF не відкрито
  App.renderEmptyState = function () {
    const cur = App.getBook(state.currentBook);
    if (cur) {
      $('empty-title').textContent = cur.title;
      $('empty-text').textContent = 'PDF цієї книги ще не завантажено. Оберіть файл — він збережеться в пам\'яті браузера разом із вашими записами.';
      $('empty-upload-current').classList.remove('hidden');
    } else {
      $('empty-title').textContent = 'Додайте PDF-підручник';
      $('empty-text').textContent = 'Завантажте PDF один раз — він збережеться в пам\'яті браузера на цьому iPad разом із вашими записами. Книг можна додавати скільки завгодно.';
      $('empty-upload-current').classList.add('hidden');
    }
  };

  // ---------- Вікно «Бібліотека і бекап» ----------

  function renderLibrary() {
    const list = $('library-list');
    list.innerHTML = '';
    if (!state.books.length) {
      const empty = document.createElement('p');
      empty.className = 'text-xs ui-muted text-center py-3';
      empty.textContent = 'Бібліотека порожня. Додайте першу книгу кнопкою нижче.';
      list.appendChild(empty);
      return;
    }
    for (const b of state.books) {
      const row = document.createElement('div');
      row.className = 'lib-row modal-row';

      const info = document.createElement('div');
      info.className = 'min-w-0 flex-1';
      const name = document.createElement('div');
      name.className = 'font-semibold truncate';
      name.textContent = b.title;
      const status = document.createElement('div');
      status.className = 'text-xs ui-muted';
      status.textContent = bookStatus(b);
      info.append(name, status);

      const actions = document.createElement('div');
      actions.className = 'flex items-center gap-1 shrink-0';

      const upload = document.createElement('label');
      upload.className = 'lib-btn btn-rose-grad cursor-pointer';
      upload.textContent = b.hasPdf ? 'Замінити PDF' : 'Обрати PDF';
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'application/pdf';
      input.className = 'hidden';
      input.addEventListener('change', (e) => { handleFiles([e.target.files[0]], b.id); e.target.value = ''; });
      upload.appendChild(input);

      const rename = document.createElement('button');
      rename.type = 'button';
      rename.className = 'lib-btn btn-outline';
      rename.append(App.icon('square-pen'));
      rename.title = 'Перейменувати';
      rename.addEventListener('click', () => renameBook(b.id));

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'lib-btn btn-outline';
      del.append(App.icon('trash-2'));
      del.title = 'Видалити книгу';
      del.addEventListener('click', () => deleteBook(b.id));

      actions.append(upload, rename, del);
      row.append(info, actions);
      list.appendChild(row);
    }
  }

  function openModal() {
    closeMenus();
    renderLibrary();
    $('library-modal').classList.remove('hidden');
    $('library-modal').classList.add('flex');
  }

  function closeModal() {
    $('library-modal').classList.add('hidden');
    $('library-modal').classList.remove('flex');
  }

  // ---------- Випадаючі меню ----------

  function closeMenus(except) {
    document.querySelectorAll('.dd.dd-open').forEach((dd) => {
      if (dd !== except) dd.classList.remove('dd-open');
    });
  }

  function setupDropdown(id) {
    const dd = $(id);
    dd.querySelector(':scope > button').addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = !dd.classList.contains('dd-open');
      closeMenus(dd);
      dd.classList.toggle('dd-open', willOpen);
    });
  }

  // ---------- Товщина пера і маркера ----------

  function updateWidthUI() {
    $('pen-width').value = state.penWidth;
    $('hl-width').value = state.hlWidth;
    $('pen-width-val').textContent = state.penWidth;
    $('hl-width-val').textContent = state.hlWidth;
    // Кружечок на кнопці: товщина й колір поточного інструмента
    const hl = state.tool === 'highlighter';
    const w = hl ? state.hlWidth : state.penWidth;
    const dot = $('width-dot');
    const size = Math.max(4, Math.min(22, hl ? w * 0.6 : w * 1.6));
    dot.style.width = dot.style.height = `${size}px`;
    dot.style.background = state.penColor;
    dot.style.opacity = hl ? 0.45 : 1;
    // Зразок лінії в меню
    const line = $('width-preview-line');
    line.style.height = `${w}px`;
    line.style.background = state.penColor;
    line.style.opacity = hl ? 0.35 : 1;
  }

  function setupWidth() {
    $('pen-width').addEventListener('input', (e) => {
      state.penWidth = Number(e.target.value);
      if (state.tool !== 'pen') App.selectTool('pen');
      updateWidthUI();
    });
    $('hl-width').addEventListener('input', (e) => {
      state.hlWidth = Number(e.target.value);
      if (state.tool !== 'highlighter') App.selectTool('highlighter');
      updateWidthUI();
    });
    $('pen-width').addEventListener('change', App.saveSettings);
    $('hl-width').addEventListener('change', App.saveSettings);
  }
  App.updateWidthUI = updateWidthUI;

  // ---------- Інструменти ----------

  const TOOL_HINTS = {
    pen: ['pencil', 'Перо — пишіть і малюйте'],
    highlighter: ['highlighter', 'Маркер — виділяйте текст; виділене слово перекладеться'],
    eraser: ['eraser', 'Гумка — проведіть по запису, щоб стерти'],
    note: ['sticky-note', 'Нотатка — торкніться місця на сторінці'],
    star: ['star', 'Зірочка — торкніться сторінки, щоб відмітити її'],
    heart: ['heart', 'Важливе — торкніться важливого місця на сторінці'],
    pan: ['hand', 'Рука — лише гортати сторінку, нічого не малюється']
  };
  let hintTimer = null;

  // Коротка підказка під панеллю
  // text — рядок або [іконка, текст]
  App.hint = function (text) {
    const el = $('tool-hint');
    if (Array.isArray(text)) App.setIconText(el, text[0], text[1]);
    else el.textContent = text;
    el.classList.add('tool-hint-show');
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => el.classList.remove('tool-hint-show'), 2200);
  };

  App.selectTool = function (tool, opts = {}) {
    state.tool = tool;
    if (opts.hint && TOOL_HINTS[tool]) App.hint(TOOL_HINTS[tool]);
    document.querySelectorAll('.tool-btn').forEach((btn) => {
      btn.classList.toggle('tool-active', btn.dataset.tool === tool);
    });
    // «Рука»: полотно не перехоплює дотики, будь-що (і Pencil теж) гортає сторінку
    $('ink-canvas').style.pointerEvents = tool === 'pan' ? 'none' : 'auto';
    updateWidthUI();
  };

  function updatePencilButton() {
    const btn = $('btn-pencil-only');
    btn.classList.toggle('dd-on', state.pencilOnly);
    btn.title = state.pencilOnly
      ? 'Пальцем — гортати й масштабувати, малює лише Pencil'
      : 'Малювати можна і Pencil, і пальцем';
  }

  function updateTranslateButton() {
    const btn = $('btn-translate');
    btn.classList.toggle('dd-on', state.translateOn);
    btn.title = state.translateOn
      ? 'Переклад увімкнено: виділіть слово маркером'
      : 'Переклад вимкнено';
  }

  // ---------- Експорт / імпорт ----------

  async function exportNotes() {
    const dump = await App.storage.getAll('annotations');
    dump.__dictionary__ = await App.dictionary.getWords();
    dump.__books__ = state.books.map(({ id, title, addedAt, numPages, totalPages, toc }) => ({ id, title, addedAt, numPages, totalPages, toc }));
    const blob = new Blob([JSON.stringify(dump, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `study-annotations-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function importNotes(file) {
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('неправильний формат');

      // Назви книг (самі PDF у бекап не входять — їх треба буде обрати заново)
      let newBooks = 0;
      if (Array.isArray(data.__books__)) {
        for (const b of data.__books__) {
          if (!b || typeof b.id !== 'string' || typeof b.title !== 'string') continue;
          const toc = Array.isArray(b.toc) ? b.toc.filter((t) => t && typeof t.label === 'string' && Number.isInteger(t.page)) : undefined;
          const existing = App.getBook(b.id);
          if (existing) {
            if (toc && toc.length && !(existing.toc && existing.toc.length)) {
              existing.toc = toc;
              await saveBookMeta(existing);
            }
            continue;
          }
          const book = { id: b.id, title: b.title, addedAt: b.addedAt || Date.now(), numPages: b.numPages, totalPages: b.totalPages, toc, hasPdf: false };
          state.books.push(book);
          await saveBookMeta(book);
          newBooks++;
        }
      }

      let count = 0;
      for (const [k, v] of Object.entries(data)) {
        const m = k.match(/^(.+):p:-?\d+$/);
        if (!m || !v || typeof v !== 'object') continue;
        // Старі бекапи без списку книг: відновлюємо початкові книги, якщо їх видалили
        if (!App.getBook(m[1])) {
          const d = App.DEFAULT_BOOKS.find((x) => x.id === m[1]);
          const book = d ? { ...d, hasPdf: false } : { id: m[1], title: 'Книга з бекапу', addedAt: Date.now(), hasPdf: false };
          state.books.push(book);
          await saveBookMeta(book);
          newBooks++;
        }
        await App.storage.put('annotations', k, {
          strokes: Array.isArray(v.strokes) ? v.strokes : [],
          notes: Array.isArray(v.notes) ? v.notes : []
        });
        count++;
      }
      const words = Array.isArray(data.__dictionary__) ? await App.dictionary.importWords(data.__dictionary__) : 0;
      sortBooks();
      updateBookUI();
      if (!state.currentBook && state.books.length) await switchBook(state.books[0].id);
      await App.loadAnnotations();
      App.ink.redraw();
      if (App.dictionary.isOpen()) App.dictionary.render();
      alert(`Імпортовано сторінок із записами: ${count}\nСлів у словник: ${words}${newBooks ? `\nДодано книг до бібліотеки: ${newBooks} (оберіть для них PDF)` : ''}`);
    } catch (err) {
      alert(`Не вдалося імпортувати файл: ${err.message}`);
    }
  }

  // ---------- Події ----------

  function bindUI() {
    setupDropdown('dd-book');
    setupDropdown('dd-more');
    setupDropdown('dd-width');
    setupWidth();
    // capture: true — меню закривається й тоді, коли торкаються сторінки
    // (перо зупиняє подію, і звичайний обробник її не отримував)
    document.addEventListener('pointerdown', (e) => {
      if (!e.target.closest('.dd')) closeMenus();
    }, true);

    $('btn-prev').addEventListener('click', () => App.goToPage(App.currentPage() - 1));
    $('btn-next').addEventListener('click', () => App.goToPage(App.currentPage() + 1));
    $('page-input').addEventListener('change', (e) => App.goToPage(e.target.value));

    document.querySelectorAll('.tool-btn').forEach((btn) => {
      btn.addEventListener('click', () => App.selectTool(btn.dataset.tool, { hint: true }));
    });

    $('color-picker').addEventListener('input', (e) => {
      state.penColor = e.target.value;
      updateWidthUI();
      App.saveSettings();
    });

    $('btn-pencil-only').addEventListener('click', () => {
      state.pencilOnly = !state.pencilOnly;
      updatePencilButton();
      App.saveSettings();
    });

    $('btn-translate').addEventListener('click', () => {
      state.translateOn = !state.translateOn;
      if (!state.translateOn) App.translate.close();
      updateTranslateButton();
      App.saveSettings();
    });

    $('btn-clear-page').addEventListener('click', () => {
      closeMenus();
      const count = state.pageData.strokes.length;
      if (!count) {
        alert('На цій сторінці немає записів пером чи маркером.\nЯкщо ви бачите тут напис, він є частиною самого PDF-файлу, і застосунок не може його стерти.');
        return;
      }
      if (!confirm(`Стерти всі записи пером і маркером на цій сторінці (${count})?\nНотатки залишаться. Повернути можна кнопкою ↶.`)) return;
      App.ink.clearPage();
      App.saveAnnotations();
    });

    $('btn-undo').addEventListener('click', () => {
      if (App.ink.undo()) App.saveAnnotations();
    });

    $('btn-fit').addEventListener('click', () => App.viewer.render({ fit: true }));
    $('btn-zoom-in').addEventListener('click', () => App.viewer.zoomBy(App.ZOOM.step));
    $('btn-zoom-out').addEventListener('click', () => App.viewer.zoomBy(-App.ZOOM.step));

    // Зміст і Словник — по черзі, щоб сторінці лишалося місце
    $('btn-toc').addEventListener('click', () => { App.dictionary.close(); App.toc.toggle(); });
    $('btn-dict').addEventListener('click', () => { App.toc.close(); App.dictionary.toggle(); });
    $('btn-close-toc').addEventListener('click', () => App.toc.close());
    $('toc-search').addEventListener('input', () => App.toc.render());

    $('offset-input').addEventListener('change', (e) => {
      if (!state.currentBook) return;
      App.setOffset(parseInt(e.target.value, 10) || 0);
    });

    $('btn-help').addEventListener('click', () => {
      closeMenus();
      $('help-modal').classList.remove('hidden');
      $('help-modal').classList.add('flex');
    });
    const closeHelp = () => { $('help-modal').classList.add('hidden'); $('help-modal').classList.remove('flex'); };
    $('btn-close-help').addEventListener('click', closeHelp);
    $('help-modal').addEventListener('click', (e) => { if (e.target === $('help-modal')) closeHelp(); });

    $('btn-library').addEventListener('click', openModal);
    $('btn-close-modal').addEventListener('click', closeModal);
    $('library-modal').addEventListener('click', (e) => { if (e.target === $('library-modal')) closeModal(); });

    const bindUpload = (id, getBookId) => {
      $(id).addEventListener('change', (e) => {
        handleFiles(e.target.files, getBookId());
        e.target.value = '';
      });
    };
    bindUpload('add-book-menu', () => null);
    bindUpload('add-book-modal', () => null);
    bindUpload('upload-new', () => null);
    bindUpload('upload-current', () => state.currentBook);

    $('btn-export-json').addEventListener('click', exportNotes);
    $('import-json').addEventListener('change', (e) => {
      importNotes(e.target.files[0]);
      e.target.value = '';
    });

    // Поворот iPad, Split View, зміна розміру вікна
    let resizeTimer = null;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        // Не перемальовуємо, коли відкрита клавіатура (друкуємо нотатку)
        const a = document.activeElement;
        if (a && (a.tagName === 'TEXTAREA' || a.tagName === 'INPUT')) return;
        App.viewer.render(state.fitMode ? { fit: true } : { home: true });
      }, 200);
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { closeMenus(); closeModal(); closeHelp(); App.notes.close(); }
      const a = document.activeElement;
      if (a && (a.tagName === 'TEXTAREA' || a.tagName === 'INPUT' || a.tagName === 'SELECT')) return;
      // Стрілки на клавіатурі гортають сторінки
      if (e.key === 'ArrowLeft') App.goToPage(App.currentPage() - 1);
      if (e.key === 'ArrowRight') App.goToPage(App.currentPage() + 1);
    });
  }

  // ---------- Запуск ----------

  async function init() {
    App.viewer.init();
    App.ink.init();
    App.notes.init();
    App.gestures.init();
    App.toc.init();
    App.dictionary.init();
    bindUI();

    $('color-picker').value = state.penColor;
    updatePencilButton();
    updateTranslateButton();
    App.selectTool('pen');

    const status = $('storage-status');
    try {
      await App.storage.open();
      const persisted = await App.storage.requestPersist();
      await loadBooks();
      status.textContent = persisted
        ? 'Локальне сховище готове.'
        : 'Локальне сховище готове. Порада: додайте сайт на «Екран Додому» і час від часу робіть експорт нотаток.';
    } catch (_) {
      state.books = App.DEFAULT_BOOKS.map((b) => ({ ...b, hasPdf: false }));
      status.textContent = 'Увага: локальне сховище недоступне у поточному режимі браузера.';
    }

    if (!App.getBook(state.currentBook)) {
      state.currentBook = (state.books.find((b) => b.hasPdf) || state.books[0] || {}).id || null;
    }
    // Повертаємося на книгу й сторінку, де зупинилися минулого разу
    await switchBook(state.currentBook);
  }

  init();
})(window.App);
